import { useEffect, useId, useMemo, useState } from 'react';
import type { PredictPool, SeawallState } from '@galahad/shared-types';
import { compareSlotLvr, feeGrid64, frozenLvr, quoteSwap } from '@galahad/math-core';
import { injectSniperBurst, useFeed, type Provenance } from '../data/adapter';
import { SEAWALL_DEFAULTS, pmAmmLp, pmAmmLvrOver } from '../data/math';
import { DEMO_ACCOUNT } from '../data/demo';
import { useApp, type TicketIntent } from '../store';
import { Icon, Info, Pill, Seg, Slider, Switch, fixed, lin, linePath, pct, usd, usdCompact, usdMark, useWidth } from '../ui';
import './lab.css';

const DAY = 86_400_000;
const POOL_LIFE_DAYS = 30;
const HISTORY_SLOTS = 150;
const MODEL_SIGMA_ANNUAL = 0.85;
const MODEL_SIGMA_PER_ROOT_SECOND = MODEL_SIGMA_ANNUAL / Math.sqrt(31_536_000);
const MODEL_LOG_BAND = 0.003;

type SwapQuoteState = { status: 'ok'; value: ReturnType<typeof quoteSwap> } | { status: 'unavailable'; reason: string };
type StressLvrState = { status: 'ok'; bpsPerDay: number } | { status: 'unavailable'; reason: string };

const REGIME: Record<SeawallState['regime'], { label: string; tone: 'safe' | 'watch' | 'danger' }> = {
  organic: { label: 'No bot rush right now', tone: 'safe' },
  elevated: { label: 'Busy flow', tone: 'watch' },
  toxic_sniper: { label: 'Bot rush', tone: 'danger' },
  settlement_alert: { label: 'Near close', tone: 'watch' },
};

/** Exact Ghasemlu 64-node HJB fee (bps) under an active sniper burst (π = 0.97, 400 ms slots). */
function computeBurstFeeBps(branchingRatio: number): number {
  const p = SEAWALL_DEFAULTS;
  const dt = 0.4;
  const burstPi = 0.97;
  const branching = Math.max(branchingRatio, p.alpha / p.beta);
  const feeModelVariance = ((p.sigmaAnnual * p.sigmaAnnual) / 365) * (1 + burstPi + branching);
  const feeNodes = Array.from({ length: 64 }, (_, i) => feeModelVariance * (0.5 + i / 63));
  const avgFee =
    feeGrid64(feeNodes, 86_400 / dt, p.organicTurnoverPerDay * (1 - burstPi), 1e4 / p.baseFeeBps, p.maxFeeBps / 1e4).reduce(
      (sum, value) => sum + value,
      0,
    ) / feeNodes.length;
  return Math.min(p.maxFeeBps, avgFee * 1e4);
}

interface ManualRushState {
  untilMs: number;
  startedAtMs: number;
  spikeBps: number;
  peakBps: number;
  caughtUp: boolean;
}

function BotFeeAreaChart({
  values,
  domainMax,
  tone,
  label,
}: {
  values: number[];
  domainMax: number;
  tone: 'safe' | 'watch' | 'danger';
  label: string;
}) {
  const gradId = useId().replace(/:/g, '');
  const [ref, w] = useWidth<HTMLDivElement>(420);
  const h = 92;
  const x = lin(0, HISTORY_SLOTS - 1, 2, w - 4);
  const y = lin(0, domainMax, h - 6, 8);
  const offset = HISTORY_SLOTS - values.length;

  const pts = values.map((v, i) => [x(offset + i), y(Math.max(0, Math.min(domainMax, v)))] as [number, number]);
  const strokeColor = tone === 'danger' ? 'var(--danger)' : tone === 'watch' ? 'var(--watch)' : 'var(--up)';
  const last = pts[pts.length - 1];
  const areaD = pts.length > 1 ? `${linePath(pts)}L${last[0].toFixed(1)},${h}L${pts[0][0].toFixed(1)},${h}Z` : '';

  return (
    <div ref={ref} className="fg-spark">
      <svg className="chart" width={w} height={h} role="img" aria-label={label}>
        <defs>
          <linearGradient id={`fg-fill-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.34" />
            <stop offset="68%" stopColor={strokeColor} stopOpacity="0.08" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
          </linearGradient>
          <filter id={`fg-glow-${gradId}`} x="-10%" y="-25%" width="120%" height="150%">
            <feGaussianBlur stdDeviation="2.4" />
          </filter>
        </defs>
        {pts.length > 1 && (
          <>
            <path d={areaD} fill={`url(#fg-fill-${gradId})`} />
            <path
              d={linePath(pts)}
              fill="none"
              stroke={strokeColor}
              strokeWidth={5}
              strokeOpacity={0.28}
              strokeLinejoin="round"
              filter={`url(#fg-glow-${gradId})`}
            />
            <path d={linePath(pts)} fill="none" stroke={strokeColor} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
            <circle cx={last[0]} cy={last[1]} r={7.5} fill={strokeColor} fillOpacity={0.2} />
            <circle cx={last[0]} cy={last[1]} r={3.5} fill={strokeColor} />
          </>
        )}
      </svg>
    </div>
  );
}

/* ====================================================================================
 * Anti-Bot Fee Guard (How it works): dynamic fee area chart & Solana fast-block protection
 * ==================================================================================== */

export function FlowGuard() {
  const { seawall: s, seawallHistory, sources } = useFeed();
  const [manualRush, setManualRush] = useState<ManualRushState | null>(null);

  const regime = REGIME[s.regime];
  const sim = sources.seawall === 'snapshot';
  const sol = s.nezlobinSolana400msLvrBpsPerDay;
  const eth = s.nezlobinEth12sLvrBpsPerDay;
  const maxLvr = Math.max(sol, eth, 1e-9);
  const rawLiveFeeBps = Math.min(SEAWALL_DEFAULTS.maxFeeBps, s.ghasemluOptimalFeeBps);

  const now = Date.now();
  const manualRushActive = manualRush !== null && manualRush.untilMs > now;
  const holdingInitialSpike = manualRushActive && !manualRush.caughtUp && rawLiveFeeBps < manualRush.spikeBps * 0.95;
  const effectiveFeeBps = holdingInitialSpike ? manualRush.spikeBps : rawLiveFeeBps;
  const capped = effectiveFeeBps >= SEAWALL_DEFAULTS.maxFeeBps - 1e-6;
  const liveFeeBps = capped ? SEAWALL_DEFAULTS.maxFeeBps : effectiveFeeBps;

  // Synchronously reflect the clicked burst on frame 0 (and during the Wonham ramp-up) so headline, chart, and banner match 100%.
  const fees = useMemo(() => {
    const base = seawallHistory.map((h) => h.ghasemluOptimalFeeBps);
    if (!manualRushActive) return base;
    if (!holdingInitialSpike) return base;
    const hasPostClickSample = seawallHistory.some((h) => h.timestampMs >= manualRush.startedAtMs);
    if (!hasPostClickSample) {
      return [...base, manualRush.spikeBps].slice(-HISTORY_SLOTS);
    }
    return seawallHistory.map((h) =>
      h.timestampMs >= manualRush.startedAtMs ? Math.max(h.ghasemluOptimalFeeBps, manualRush.spikeBps) : h.ghasemluOptimalFeeBps,
    );
  }, [seawallHistory, manualRushActive, holdingInitialSpike, manualRush]);

  const peakFee = Math.max(...fees, liveFeeBps);
  const recentWindowPeak = Math.max(...fees.slice(-18), liveFeeBps);
  const rushDetected = s.regime === 'toxic_sniper' || manualRushActive || liveFeeBps >= SEAWALL_DEFAULTS.baseFeeBps * 1.45;

  useEffect(() => {
    if (!manualRushActive || !manualRush) return;
    const reachedLive = rawLiveFeeBps >= manualRush.spikeBps * 0.95;
    const nextPeak = Math.max(manualRush.peakBps, rawLiveFeeBps);
    if ((reachedLive && !manualRush.caughtUp) || nextPeak > manualRush.peakBps) {
      setManualRush((prev) =>
        prev
          ? {
              ...prev,
              caughtUp: prev.caughtUp || reachedLive,
              peakBps: Math.max(prev.peakBps, rawLiveFeeBps),
            }
          : null,
      );
    }
  }, [manualRushActive, manualRush, rawLiveFeeBps]);

  useEffect(() => {
    if (!manualRush) return;
    const msLeft = Math.max(100, manualRush.untilMs - Date.now());
    const id = window.setTimeout(() => setManualRush(null), msLeft);
    return () => window.clearTimeout(id);
  }, [manualRush?.untilMs]);

  const handleTestBotRush = () => {
    injectSniperBurst();
    const spikeBps = Math.max(rawLiveFeeBps, computeBurstFeeBps(s.branchingRatio));
    const startedAtMs = Date.now();
    setManualRush({
      untilMs: startedAtMs + 8_000,
      startedAtMs,
      spikeBps,
      peakBps: spikeBps,
      caughtUp: false,
    });
  };

  const displayRushPeakBps = holdingInitialSpike
    ? liveFeeBps
    : Math.max(liveFeeBps, recentWindowPeak, manualRushActive ? manualRush.peakBps : 0);
  const feePctText = (liveFeeBps / 100).toFixed(2);
  const bannerPeakPctText = (displayRushPeakBps / 100).toFixed(2);
  const basePctText = (SEAWALL_DEFAULTS.baseFeeBps / 100).toFixed(2);
  const peakPctText = (peakFee / 100).toFixed(2);
  const maxPctText = (SEAWALL_DEFAULTS.maxFeeBps / 100).toFixed(2);

  const chartTone: 'safe' | 'watch' | 'danger' = rushDetected ? 'danger' : s.regime === 'organic' ? 'safe' : 'watch';

  const solDayPct = (sol / 100).toFixed(4);
  const ethDayPct = (eth / 100).toFixed(4);
  const ratioText = (eth / Math.max(sol, 1e-12)).toFixed(1);

  return (
    <section
      className="card flow"
      data-component="protect-bot-guard"
      data-beam={rushDetected ? 'gold' : 'emerald'}
      aria-label="Anti-bot fee guard"
    >
      <div className="card-h">
        <h2 className="lg">Anti-bot fee guard</h2>
        {sim ? <Pill tone="model">Simulated</Pill> : <Pill tone="live">Live</Pill>}
      </div>
      <p className="say">
        This live simulation runs at Solana&apos;s 400 ms block speed and fires sample bot rushes automatically. When fast bots pile in before news, Galahad raises the fee for a few seconds so bots pay instead of everyday traders.
      </p>
      <div className="fg-grid">
        <div className="group fg-meter">
          <div>
            <div className="row between">
              <span className="label">Trading fee now</span>
              <Pill tone={rushDetected ? 'danger' : regime.tone}>{rushDetected ? 'Bot rush' : regime.label}</Pill>
            </div>
            <div className="fg-fee num" title={`Current trading fee: ${feePctText}%`}>
              {feePctText}%
              <small>{capped ? ' (cap)' : ' trading fee'}</small>
            </div>

            {rushDetected && (
              <div className="fg-rush-badge" role="status">
                <span className="dot" data-tone="danger" />
                <span>
                  Bot rush detected. Fee spiked to <b className="num">{bannerPeakPctText}%</b> to protect the pool.
                </span>
              </div>
            )}
          </div>

          <div>
            <BotFeeAreaChart
              values={fees}
              domainMax={Math.max(105, peakFee * 1.15)}
              tone={chartTone}
              label={`Dynamic trading fee over the last 60 seconds, now ${feePctText}%`}
            />
            <div className="row between micro faint num">
              <span>−60 s</span>
              <span title={`Base ${basePctText}% · peak ${peakPctText}%`}>
                base {basePctText}% · peak {peakPctText}%
              </span>
              <span>now</span>
            </div>
          </div>

          <div className="row between">
            <button type="button" className="btn fg-rush-btn" data-size="sm" onClick={handleTestBotRush}>
              <span className="fg-bolt" aria-hidden="true">
                <Icon.Bolt />
              </span>
              Test a bot rush
            </button>
            <Info label="How the dynamic fee works" wide>
              <span>
                The pool watches how clustered incoming orders become (estimated informed-flow chance: {pct(s.wonhamToxicityProb, 1)}). Everyday orders pay around {basePctText}%; when bots pile in at once, the fee jumps temporarily up to {maxPctText}%.
              </span>
              <span className="micro faint num">
                Arrival rate {s.hawkesIntensity.toFixed(2)}/s · clustering {s.branchingRatio.toFixed(3)} · fee {feePctText}%
              </span>
            </Info>
          </div>
        </div>

        <div className="group fg-lvr">
          <div>
            <div className="row between">
              <span className="label">Fast-block protection</span>
              <span className="fg-ratio-tag num">{ratioText}× less</span>
            </div>
            <p className="micro muted" style={{ marginTop: 6 }}>
              Solana updates every 0.4 s, while Ethereum takes 12 s. Shorter blocks cut bot skim by {ratioText}× (<span className="num">{solDayPct}%/day</span> vs <span className="num">{ethDayPct}%/day</span>).
            </p>
          </div>

          <div className="fg-lvr-bars">
            {[
              { k: 'Solana · 400 ms', v: sol, tone: 'ours' },
              { k: 'Ethereum · 12 s', v: eth, tone: 'theirs' },
            ].map((r) => (
              <div className="lvr-row" key={r.k} title={`${(r.v / 100).toFixed(4)}%/day`}>
                <span className="muted">{r.k}</span>
                <div className="lvr-track">
                  <i data-tone={r.tone} style={{ width: `${Math.max(4, (r.v / maxLvr) * 100)}%` }} />
                </div>
                <b className="num">{(r.v / 100).toFixed(4)}%/d</b>
              </div>
            ))}
          </div>

          <div className="peg">
            <span className="micro">
              Faster blocks give bots less time to front-run stale prices between oracle updates.
            </span>
            <Info label="Why block speed cuts fast-trader leak">
              <span>Fast-trader skim scales with the square root of block time: Solana&apos;s 400 ms slots cut bot skim by roughly {ratioText}× compared to 12 s blocks.</span>
            </Info>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ====================================================================================
 * $PREDICT LP calculator (Portfolio)
 * ==================================================================================== */

function computeLpState(pool: PredictPool, mode: 'DEPOSIT' | 'WITHDRAW', amount: number, daysLeft: number, tauNow: number, subsidyOn: boolean) {
  const onchainPoolValue = pool.reserveYes * pool.priceYes + pool.reserveNo * pool.priceNo;
  const withdrawValue = Math.min(amount, onchainPoolValue);
  const share = mode === 'DEPOSIT' ? amount / (onchainPoolValue + amount) : onchainPoolValue > 0 ? Math.min(1, amount / onchainPoolValue) : 0;
  const frac = mode === 'DEPOSIT' ? share * (1 + amount / onchainPoolValue) : share;
  const whatIf = Math.abs(daysLeft - tauNow) > 0.15;
  const tau = whatIf ? daysLeft : tauNow;
  // H9: pool.liquidityL is already the current L_t; the model only re-scales it to the what-if τ (no second √(τ/30)).
  const model = pmAmmLp(pool.liquidityL, pool.priceYes, tau, tauNow);
  const safePoolPrice = Math.min(1 - 1e-9, Math.max(1e-9, pool.priceYes));
  const horizon = Math.min(7, tau);
  return {
    onchainPoolValue,
    withdrawValue,
    share,
    tokYes: pool.reserveYes * frac,
    tokNo: pool.reserveNo * frac,
    whatIf,
    tau,
    model,
    safePoolPrice,
    onePointMarkLvr: Math.abs(frozenLvr(safePoolPrice, Math.min(1 - 1e-9, safePoolPrice + 0.01), model.L)),
    subsidyFlow: subsidyOn ? amount * 0.004 : 0,
    horizon,
    // H9: bounded compounded mark drain (V ∝ √τ): never more than the stake.
    lvr7: pmAmmLvrOver(amount, tau, horizon),
    lvrLife: pmAmmLvrOver(amount, tau, tau),
  };
}

type LpState = ReturnType<typeof computeLpState>;

function buildLpIntent(mode: 'DEPOSIT' | 'WITHDRAW', pool: PredictPool, amount: number, lp: LpState, subsidyOn: boolean, onAmountChange: (v: number) => void): TicketIntent {
  const isDeposit = mode === 'DEPOSIT';
  const legAmt = isDeposit ? amount : lp.withdrawValue;
  const burnPct = lp.onchainPoolValue > 0 ? Math.min(1, amount / lp.onchainPoolValue) : 0;
  return {
    view: 'portfolio',
    title: `LP ${isDeposit ? 'deposit' : 'withdraw'} · ${pool.title}`,
    subtitle: isDeposit ? '$PREDICT pool · 2% fee (1% protocol + 1% creator + 0% depositors)' : `Burns ${pct(burnPct, 2)} of pool · est. ${usdMark(lp.withdrawValue)} returned`,
    legs: [{ venue: 'predict_pm_amm', program: 'lp', market: pool.title, side: mode, qty: legAmt, price: 1, notionalUsd: legAmt, mint: pool.yesMint }],
    amount: { label: isDeposit ? 'Deposit' : 'Withdraw', value: amount, max: DEMO_ACCOUNT.availableUsdc, onChange: onAmountChange },
    verb: isDeposit ? 'Deposit' : 'Withdraw',
    note: !isDeposit
      ? 'Withdrawal value is capped by the current on-chain pool reserves.'
      : subsidyOn
        ? 'Scenario: active LPs receive 0.40% of eligible turnover from the creator fee, vesting over 24 h.'
        : 'Active LPs receive none of the protocol swap fee.',
  };
}

const FAST_TRADER_LEAK_TIP =
  'Stale-quote arbitrage from fast traders between 400 ms Solana blocks. On Solana this daily leak is tiny compared to slower chains, and a creator rebate easily covers it.';

const EXPIRY_DECAY_TIP =
  'In a binary pool, one token approaches $1 and the other $0 as the question nears close, so passive pool value decays toward zero over time unless LPs withdraw before close or earn enough swap fees to offset it.';

function LpOutputPanel({
  live,
  mode,
  pool,
  amount,
  daysLeft,
  lp,
  stressLvrBps,
  subsidyOn,
}: {
  live: boolean;
  mode: 'DEPOSIT' | 'WITHDRAW';
  pool: PredictPool;
  amount: number;
  daysLeft: number;
  lp: LpState;
  stressLvrBps: number;
  subsidyOn: boolean;
}) {
  const horizonLabel = lp.horizon.toFixed(lp.horizon < 1 ? 1 : 0);
  const fastTraderDayUsd = amount * (stressLvrBps / 10_000);
  const rebateHorizonUsd = lp.subsidyFlow * lp.horizon;
  const estLeftAfterHorizon = Math.max(0, amount - lp.lvr7 + rebateHorizonUsd);
  return (
    <div className="group lp-out stack">
      <dl className="kv">
        <div>
          <dt>{live ? 'Pool value' : 'Pool value (snapshot)'}</dt>
          <dd>{usdMark(lp.onchainPoolValue)}</dd>
        </div>
        <div>
          <dt>{mode === 'DEPOSIT' ? 'Your share after deposit' : 'Share burned'}</dt>
          <dd>{pct(lp.share, 2)}</dd>
        </div>
        <div>
          <dt>{mode === 'DEPOSIT' ? 'Withdrawable YES / NO' : 'You receive YES / NO'}</dt>
          <dd>
            {fixed(lp.tokYes, 1)} / {fixed(lp.tokNo, 1)}
          </dd>
        </div>
        <div title="On $PREDICT, traders pay a 2% fee: 1% goes to the protocol and 1% to the market creator, so depositors earn 0%">
          <dt>Fees paid to depositors</dt>
          <dd>
            {usd(0)} <span className="faint">· 0% on $PREDICT</span>
          </dd>
        </div>
        {mode === 'DEPOSIT' ? (
          <>
            <div title="Only earned when a market creator shares 0.40%/day of their 1% swap fee back with active depositors (toggle Creator rebate on the left)">
              <dt>Creator rebate / day</dt>
              <dd className={subsidyOn ? 'up' : undefined}>
                {subsidyOn ? `+${usd(lp.subsidyFlow)}` : usd(0)}
              </dd>
            </div>
            <div title={FAST_TRADER_LEAK_TIP}>
              <dt className="lp-dt-info">
                <span>Fast-trader leak / day</span>
                <Info label="What is fast-trader leak?" wide>
                  <span>{FAST_TRADER_LEAK_TIP}</span>
                </Info>
              </dt>
              <dd className="down">
                −{usd(fastTraderDayUsd)} <span className="faint">· 400 ms slots</span>
              </dd>
            </div>
            <div title={EXPIRY_DECAY_TIP}>
              <dt className="lp-dt-info">
                <span>Expiry decay · next {horizonLabel} d</span>
                <Info label="What is expiry decay?" wide>
                  <span>{EXPIRY_DECAY_TIP}</span>
                </Info>
              </dt>
              <dd className="down">−{usd(lp.lvr7)}</dd>
            </div>
            <div data-total title="Estimated deposit left after next-horizon binary expiry decay plus any creator rebate">
              <dt>Est. left after {horizonLabel} d</dt>
              <dd>
                {usd(estLeftAfterHorizon)}
                {subsidyOn && <span className="up micro"> · +{usd(rebateHorizonUsd, 0)} rebate</span>}
              </dd>
            </div>
          </>
        ) : (
          <div data-total title="Capped by the current on-chain pool reserves">
            <dt>Est. returned</dt>
            <dd>{usdMark(lp.withdrawValue)}</dd>
          </div>
        )}
      </dl>
      <details>
        <summary className="disclosure micro">
          <span className="chev">›</span>
          Model rows
        </summary>
        <dl className="kv" style={{ marginTop: 6 }}>
          {mode === 'DEPOSIT' && (
            <div title={EXPIRY_DECAY_TIP}>
              <dt>Expiry decay · held {daysLeft.toFixed(1)} d to close</dt>
              <dd className="down">
                −{usd(lp.lvrLife)} <span className="faint">· {pct(lp.lvrLife / Math.max(amount, 1e-12), 0)} if not withdrawn</span>
              </dd>
            </div>
          )}
          <div>
            <dt>Depth now / at {lp.tau.toFixed(1)} d</dt>
            <dd>
              {fixed(pool.liquidityL, pool.liquidityL < 10 ? 2 : 0)} / {fixed(lp.model.L, lp.model.L < 10 ? 2 : 0)}
            </dd>
          </div>
          <div>
            <dt>Model pool value</dt>
            <dd>{usdMark(lp.model.value)}</dd>
          </div>
          <div>
            <dt>Drain on a 1% price move</dt>
            <dd className="down">{usd(lp.onePointMarkLvr * (amount / Math.max(lp.model.value, 1e-12)))}</dd>
          </div>
          <div>
            <dt>Reserves YES / NO</dt>
            <dd>
              {usdCompact(pool.reserveYes).slice(1)} / {usdCompact(pool.reserveNo).slice(1)}
            </dd>
          </div>
        </dl>
      </details>
    </div>
  );
}

export function LpCalculator({ pools, poolSource }: { pools: PredictPool[]; poolSource: Provenance }) {
  const { setIntent, poolId } = useApp();
  const [address, setAddress] = useState(() => (pools.find((p) => p.address === poolId) ?? pools.find((p) => p.strike != null) ?? pools[0]).address);
  const [mode, setMode] = useState<'DEPOSIT' | 'WITHDRAW'>('DEPOSIT');
  const [amount, setAmount] = useState(5_000);
  const [quoteQty, setQuoteQty] = useState(() => Math.max(0.01, Math.min(0.1, (pools[0]?.liquidityL ?? 1) * 0.1)));
  const [subsidyOn, setSubsidyOn] = useState(false);

  const pool = pools.find((p) => p.address === address) ?? pools[0];
  // τ_now: the pool account's current time to expiry — the depth L_t it reports was read at this τ.
  const tauNow = Math.max(0.1, (pool.expiryMs - Date.now()) / DAY);
  const tauMax = Math.max(POOL_LIFE_DAYS, Math.ceil(tauNow));
  const [daysLeft, setDaysLeft] = useState(() => Math.round(tauNow * 10) / 10);
  // A new pool starts at its own actual τ, never at the previous pool's what-if.
  useEffect(() => setDaysLeft(Math.round(Math.max(0.1, (pool.expiryMs - Date.now()) / DAY) * 10) / 10), [pool.address, pool.expiryMs]);

  const lp = computeLpState(pool, mode, amount, daysLeft, tauNow, subsidyOn);
  // Republish only when the user's inputs change — the pool's prices tick every slot.
  useEffect(() => {
    setIntent(buildLpIntent(mode, pool, amount, lp, subsidyOn, setAmount));
  }, [setIntent, mode, amount, Math.round(lp.withdrawValue * 100), Math.round(lp.onchainPoolValue * 100), pool.title, pool.yesMint, subsidyOn]);
  useEffect(() => () => setIntent(null), [setIntent]);

  const swapQuote = useMemo<SwapQuoteState>(() => {
    try {
      return { status: 'ok', value: quoteSwap(lp.safePoolPrice, pool.liquidityL, quoteQty, pool.feeBps) };
    } catch (error) {
      return { status: 'unavailable', reason: error instanceof Error ? error.message : 'quote outside the pool domain' };
    }
  }, [lp.safePoolPrice, pool.liquidityL, quoteQty, pool.feeBps]);

  const modelValue = lp.model.value;
  const poolModelExposure = Math.min(amount, Math.max(modelValue, 0));
  const stressLvr = useMemo<StressLvrState>(() => {
    if (!(modelValue > 0 && poolModelExposure > 0)) return { status: 'unavailable', reason: 'pool model has no positive exposure' };
    try {
      const result = compareSlotLvr(MODEL_SIGMA_PER_ROOT_SECOND, MODEL_LOG_BAND, poolModelExposure, modelValue);
      return { status: 'ok', bpsPerDay: result.solana400msBpsPerDay };
    } catch (error) {
      return { status: 'unavailable', reason: error instanceof Error ? error.message : 'slot drag model unresolved' };
    }
  }, [modelValue, poolModelExposure]);

  const stressLvrBps = stressLvr.status === 'ok' ? stressLvr.bpsPerDay : 0;
  const netStressBps = (subsidyOn ? 40 : 0) - stressLvrBps;
  const live = poolSource === 'live';

  return (
    <section className="card lp" data-tour="portfolio-lp" data-component="portfolio-lp" aria-label="$PREDICT LP calculator">
      <div className="card-h">
        <h2 className="lg">$PREDICT LP calculator</h2>
        {live ? <Pill tone="live">Live pool</Pill> : <Pill tone="model">Snapshot pool</Pill>}
      </div>
      <p className="say">
        Traders pay a 2% fee: 1% goes to the protocol and 1% goes to the market creator, so 0% goes to depositors. Near closing time, fast traders can also profit from stale prices.
      </p>
      <div className="note lp-why" data-tone={subsidyOn ? 'success' : 'danger'} role="status">
        <span className="dot" data-tone={subsidyOn ? 'success' : 'danger'} />
        <span>
          {subsidyOn ? (
            <>
              <b>Creator rebate active (+0.40%/day):</b> Covers Solana's 400 ms fast-trader leak and cushions 7-day expiry decay. Binary pools still decay toward close, so LPs normally withdraw before settlement.
            </>
          ) : (
            <>
              <b>Why this shows a loss:</b> $PREDICT sends 0% of trading fees to depositors today, leaving LPs to absorb both fast-trader leaks and binary expiry decay. Toggle <b>Creator rebate</b> below to model sharing the 1% creator fee.
            </>
          )}
        </span>
      </div>
      <div className="lp-grid">
        <div className="stack">
          <div className="row between">
            <Seg size="sm" label="LP action" value={mode} onChange={setMode} options={[{ value: 'DEPOSIT', label: 'Deposit' }, { value: 'WITHDRAW', label: 'Withdraw' }]} />
            <span className="num micro faint">
              {pool.address.slice(0, 4)}…{pool.address.slice(-4)} · slot {pool.slot.toLocaleString('en-US')}
            </span>
          </div>
          <label className="field">
            <span className="field-top">Pool</span>
            <select className="select" value={pool.address} onChange={(e) => setAddress(e.target.value)}>
              {pools.map((p) => (
                <option key={p.address} value={p.address}>
                  {p.title} · YES {Math.round(p.priceYes * 100)}¢
                </option>
              ))}
            </select>
          </label>
          <Slider label={mode === 'DEPOSIT' ? 'Deposit (USDC)' : 'Withdraw (USDC value)'} value={amount} min={100} max={50_000} step={100} onChange={setAmount} display={usd(amount, 0)} />
          <Slider
            label="Days until the question closes"
            value={daysLeft}
            min={0.1}
            max={tauMax}
            step={0.1}
            onChange={setDaysLeft}
            display={`${daysLeft.toFixed(1)} days`}
            hint={lp.whatIf ? `What-if · actually closes in ${tauNow.toFixed(1)} days (depth ×${lp.model.runoff.toFixed(3)})` : 'Depth thins as the close nears.'}
          />
          <div className="row between">
            <Switch on={subsidyOn} onChange={setSubsidyOn}>
              <span>Creator rebate to LPs</span>
            </Switch>
            <span className="row" style={{ gap: 4 }}>
              <Pill tone="scen">Scenario</Pill>
              <Info label="About the creator rebate" wide>
                <span>
                  On a Galahad-created ladder the creator could pass 0.40% of its 1.00% fee to active LPs. The rebate vests over 24 hours, so liquidity parked just before a big trade (just-in-time) can't farm it.
                </span>
                <span className="micro muted">
                  {stressLvr.status === 'ok'
                    ? `400 ms model · ${pct(MODEL_SIGMA_ANNUAL, 0)} vol, 0.30% band: leak ${(stressLvrBps / 100).toFixed(3)}%/day vs rebate ${subsidyOn ? '0.400' : '0.000'}%/day at 1× turnover; net ${netStressBps >= 0 ? '+' : ''}${(netStressBps / 100).toFixed(3)}%/day.`
                    : `400 ms LP stress unavailable: ${stressLvr.reason}.`}
                </span>
                <span className="micro faint">These daily figures model fast-trader losses only. The remaining-life rows separately show expiry value runoff, not a daily loss rate.</span>
              </Info>
            </span>
          </div>
          <details>
            <summary className="disclosure">
              <span className="chev">›</span>
              Verified swap quote
            </summary>
            <div style={{ paddingTop: 10 }}>
              <Slider label="Buy YES" value={quoteQty} min={0.01} max={Math.max(0.01, pool.liquidityL * 10)} step={0.01} onChange={setQuoteQty} display={`${quoteQty.toFixed(2)} YES`} hint="Includes the 2% fee." />
              <p className="small" style={{ marginTop: 6 }}>
                {swapQuote.status === 'ok' ? (
                  <>
                    Costs <b className="strong num">{usd(swapQuote.value.traderCostUsdc)}</b> · fee {usd(swapQuote.value.externalFeeUsdc)} · price moves to {pct(swapQuote.value.nextPrice, 1)}
                  </>
                ) : (
                  <span className="warn">Unavailable: {swapQuote.reason}</span>
                )}
              </p>
            </div>
          </details>
        </div>

        <LpOutputPanel
          live={live}
          mode={mode}
          pool={pool}
          amount={amount}
          daysLeft={daysLeft}
          lp={lp}
          stressLvrBps={stressLvrBps}
          subsidyOn={subsidyOn}
        />
      </div>
    </section>
  );
}
