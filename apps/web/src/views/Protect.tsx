import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useFeed } from '../data/adapter';
import {
  SHIELD_FEE,
  bestShieldStrike,
  exitCover,
  naiveLiqPrice,
  payoffDomain,
  priceGrid,
  shieldWorstCase,
  type PerpPosition,
} from '../data/math';
import { useApp } from '../store';
import { Icon, Info, Pill, Seg, fixed, usd } from '../ui';
import { DEFAULT_MARGIN, buildLiveLadder, sUsd, type TradeQuote } from './trade/tradeUtils';
import './lab.css';

const LEV_OPTIONS = [5, 10, 12, 15].map((v) => ({ value: v, label: `${v}×` }));
const SAFE_MIN_COVER = 1.6;
const EXIT_RETENTION = 0.2;

interface ProtectShieldModel {
  entry: number;
  spot: number;
  ladder: TradeQuote[];
  xs: number[];
  margin: number;
  pos: PerpPosition;
  liq: number;
  best: ReturnType<typeof bestShieldStrike>;
  activeQuote: TradeQuote | undefined;
  activeWorst: { withShield: number; without: number };
  activeSaved: number;
  isLive: boolean;
}

function useProtectShieldModel(lev: number): ProtectShieldModel {
  const { snapshot, sources } = useFeed();
  const { book, pools, oracles } = snapshot;
  const entry = book.markPrice;
  const entryKey = Math.round(entry * 20);
  const sol = oracles.find((o) => o.symbol === 'SOL/USD');
  const spot = sources.oracles === 'live' && sol?.freshness === 'fresh' ? sol.price : entry;
  const livePools = sources.pools === 'live';
  const ladder = useMemo(() => livePools ? buildLiveLadder(pools, 'live') : [], [pools, livePools]);
  const strikes = ladder.map((q) => q.strike);
  const xDomain = useMemo(
    () => payoffDomain(spot, strikes),
    [entryKey, Math.round(spot * 20), strikes.join(',')],
  );
  const xs = useMemo(() => priceGrid(xDomain), [xDomain[0], xDomain[1]]);

  const margin = DEFAULT_MARGIN;
  const pos: PerpPosition = useMemo(
    () => ({
      side: 'long',
      size: entry > 0 ? (margin * lev) / entry : 0,
      entry,
      collateral: margin,
      mmr: book.maintenanceMarginRatio,
    }),
    [entry, lev, margin, book.maintenanceMarginRatio],
  );
  const liq = naiveLiqPrice(pos);

  // Match Trade's default strike selection: best listed floor strictly above wipe-out when one exists.
  const best = useMemo(() => {
    const strictlyAbove = ladder.filter((q) => q.strike > liq);
    const aboveOrAt = strictlyAbove.length > 0 ? strictlyAbove : ladder.filter((q) => q.strike >= liq);
    return bestShieldStrike(pos, xs, aboveOrAt.length > 0 ? aboveOrAt : ladder, margin);
  }, [ladder, xs, pos, margin, liq]);

  const activeQuote = useMemo(() => {
    const targetStrike = best?.strike ?? ladder[0]?.strike;
    return ladder.find((q) => q.strike === targetStrike) ?? ladder[0];
  }, [ladder, best]);

  const activeWorst = useMemo(() => {
    if (!activeQuote) return { withShield: -margin, without: -margin };
    return shieldWorstCase(pos, xs, activeQuote.strike, margin, activeQuote.priceNo);
  }, [pos, xs, activeQuote, margin]);

  const activeSaved = activeWorst.withShield - activeWorst.without;
  const isLive = sources.book === 'live' && book.freshness === 'fresh' && entry > 0 && ladder.length > 0;

  return {
    entry,
    spot,
    ladder,
    xs,
    margin,
    pos,
    liq,
    best,
    activeQuote,
    activeWorst,
    activeSaved,
    isLive,
  };
}

function CrashShieldStatusBanner({
  lev,
  model,
  shieldOn,
  onViewTrade,
  onTurnOnShield,
}: {
  lev: number;
  model: ProtectShieldModel;
  shieldOn: boolean;
  onViewTrade: () => void;
  onTurnOnShield: () => void;
}) {
  const floorStrike = model.activeQuote?.strike ?? model.liq;
  const floorLabel = fixed(floorStrike, floorStrike % 1 ? 1 : 0);
  const aboveLiq = model.entry - model.liq;

  return (
    <section
      className="card prot protect-banner"
      data-component="protect-shield-banner"
      data-off={shieldOn ? undefined : ''}
      role="status"
      aria-label="Crash Shield status"
    >
      <span className="shield-ic protect-banner-ic" aria-hidden="true">
        {shieldOn ? <Icon.ShieldFill /> : <Icon.Danger />}
      </span>
      <div className="protect-banner-copy">
        <div className="protect-banner-title-row">
          <h2 className="protect-banner-title num">
            {!model.isLive ? (
              shieldOn ? 'Crash Shield on' : 'Crash Shield off'
            ) : shieldOn ? (
              <>
                Crash Shield on · worst case <span className="nw">{sUsd(model.activeWorst.withShield)}</span>
              </>
            ) : (
              <>
                Crash Shield off · worst case <span className="nw">{sUsd(model.activeWorst.without)}</span>
              </>
            )}
          </h2>
          {model.isLive && shieldOn && model.activeSaved > 0 ? (
            <Pill tone="safe">
              <span className="num">Saves {usd(model.activeSaved, 0)}</span>
            </Pill>
          ) : !shieldOn ? (
            <Pill tone="watch">Unshielded {lev}×</Pill>
          ) : null}
        </div>
        <p className="protect-banner-sub num">
          {!model.isLive ? (
            'Live floor estimates unavailable.'
          ) : shieldOn ? (
            model.activeSaved > 0 ? (
              <>
                Saves <b className="strong nw">{usd(model.activeSaved, 0)}</b> vs{' '}
                <b className="strong nw">{sUsd(model.activeWorst.without)}</b> unshielded · Floor{' '}
                <b className="strong nw">${floorLabel}</b>
                {aboveLiq > 0 && (
                  <span className="protect-banner-extra">
                    {' '}
                    · SOL ${fixed(model.entry)}, ${fixed(aboveLiq)} above wipe-out
                  </span>
                )}
              </>
            ) : (
              <>
                {floorStrike <= model.liq ? (
                  <>
                    Floor <b className="strong nw">${floorLabel}</b> sits below your ${fixed(model.liq)} wipe-out ·{' '}
                    <span className="nw">{sUsd(model.activeWorst.without)}</span> unshielded
                  </>
                ) : (
                  <>
                    Floor <b className="strong nw">${floorLabel}</b> costs more than it saves at {lev}× ·{' '}
                    <span className="nw">{sUsd(model.activeWorst.withShield)}</span> with shield
                  </>
                )}
              </>
            )
          ) : (
            <>
              A drop to <b className="strong nw">${fixed(model.liq)}</b> loses{' '}
              <b className="strong nw">{usd(Math.abs(model.activeWorst.without), 0)}</b> on your {lev}× long · Floor{' '}
              <b className="strong nw">${floorLabel}</b> caps it at{' '}
              <b className="strong nw">{sUsd(model.activeWorst.withShield)}</b>
            </>
          )}
        </p>
      </div>
      <div className="protect-banner-act">
        {shieldOn ? (
          <button
            type="button"
            className="btn"
            data-variant="primary"
            onClick={onViewTrade}
          >
            View floor on Trade
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            data-variant="primary"
            onClick={onTurnOnShield}
          >
            Turn on Crash Shield
          </button>
        )}
      </div>
    </section>
  );
}

function CrashShieldFloors({
  lev,
  onLevChange,
  model,
}: {
  lev: number;
  onLevChange: (v: number) => void;
  model: ProtectShieldModel;
}) {
  const { setShieldOn, setView, showToast } = useApp();
  const { ladder, pos, xs, margin, liq, best, spot, isLive } = model;

  const rows = useMemo(() => {
    return [...ladder]
      .sort((a, b) => b.strike - a.strike)
      .map((q) => {
        const wc = shieldWorstCase(pos, xs, q.strike, margin, q.priceNo);
        const ticketCost = margin * q.priceNo * (1 + SHIELD_FEE);
        const belowCloseOut = q.strike <= liq;
        const saved = wc.withShield - wc.without;
        const isBest = !belowCloseOut && best != null && q.strike === best.strike && saved > 0;
        const withoutLoss = Math.abs(wc.without);
        const withLoss = Math.abs(Math.min(0, wc.withShield));
        const lossScale = Math.max(withoutLoss, withLoss, 1);
        const withoutPct = Math.min(100, (withoutLoss / lossScale) * 100);
        const withPct = Math.min(100, (withLoss / lossScale) * 100);
        const savedPct = saved > 0 ? Math.max(0, withoutPct - withPct) : 0;
        return {
          strike: q.strike,
          priceNo: q.priceNo,
          worstWithout: wc.without,
          worstWith: wc.withShield,
          withoutPct,
          withPct,
          savedPct,
          saved,
          ticketCost,
          belowCloseOut,
          aboveSpot: q.strike > spot,
          isBest,
        };
      });
  }, [ladder, pos, xs, margin, liq, best, spot]);

  const validRows = rows.filter((r) => !r.belowCloseOut);
  const belowRows = rows.filter((r) => r.belowCloseOut);

  const handleUseFloor = (strike: number) => {
    const label = fixed(strike, strike % 1 ? 1 : 0);
    try {
      localStorage.setItem('galahad.floor', String(strike));
      localStorage.setItem('galahad.lev', String(lev));
    } catch {
      // Ignore storage errors in private browsing.
    }
    setShieldOn(true);
    setView('trade');
    showToast(`Applied $${label} Crash Shield floor (${lev}×) on Trade`);
  };

  if (!isLive) {
    return (
      <section className="card fl-card" data-component="protect-floors">
        <h2 className="lg">Crash Shield floors</h2>
        <p className="say">Waiting for live floor markets and a fresh Phoenix mark.</p>
      </section>
    );
  }

  return (
    <section
      className="card fl-card"
      data-component="protect-floors"
      data-beam="emerald"
      aria-label="Crash Shield floors compared"
    >
      <div className="card-h">
        <h2 className="lg">Crash Shield floors compared</h2>
        <Pill tone="live">Live markets</Pill>
      </div>
      <p className="say">
        Your max loss if SOL crashes, with and without a shield. &apos;With shield&apos; already includes what the shield costs.
      </p>

      <div className="fl-toolbar">
        <span className="row" style={{ gap: 8 }}>
          <span className="micro muted fl-lev-lbl">Leverage</span>
          <Seg size="sm" label="Position leverage" value={lev} onChange={onLevChange} options={LEV_OPTIONS} />
        </span>
        <span className="micro faint num">Wipe-out ${fixed(liq, 2)}</span>
      </div>

      <div className="fl-head" aria-hidden="true">
        <span>Floor</span>
        <span>Max loss: Without vs With shield</span>
        <span className="fl-head-r">Protection</span>
        <span className="fl-head-r">Shield cost (included)</span>
      </div>

      <div className="fl-list">
        {validRows.map((r) => {
          const strikeText = fixed(r.strike, r.strike % 1 ? 1 : 0);
          return (
            <button
              type="button"
              className="fl-row fl-row-btn"
              data-best={r.isBest || undefined}
              key={r.strike}
              aria-label={`Use $${strikeText} Crash Shield floor on Trade`}
              onClick={() => handleUseFloor(r.strike)}
            >
              <div className="fl-strike">
                <div className="fl-strike-top">
                  <span className="fl-k num">${strikeText}</span>
                  {r.isBest && <span className="fl-best-tag">BEST</span>}
                </div>
                {r.aboveSpot ? (
                  <span className="micro faint">Above today&apos;s price</span>
                ) : !r.isBest ? (
                  <span className="micro faint">Valid floor</span>
                ) : null}
              </div>

              <div className="fl-bars">
                <div className="fl-bar-line">
                  <span className="fl-bar-lbl">Without shield</span>
                  <div className="fl-bar-track">
                    <i data-tone="without" style={{ width: `${Math.max(4, r.withoutPct)}%` }} />
                  </div>
                  <span className="fl-bar-val num down">{sUsd(r.worstWithout)}</span>
                </div>
                <div className="fl-bar-line">
                  <span className="fl-bar-lbl strong">With shield</span>
                  {r.saved > 0 ? (
                    <div className="fl-bar-track fl-bar-split">
                      {r.withPct > 0.5 && <i data-tone="loss" style={{ flex: `${r.withPct} 1 0` }} />}
                      {r.savedPct > 0.5 && (
                        <i data-tone="saved" style={{ flex: `${r.savedPct} 1 0` }} title={`Saves ${usd(r.saved, 0)}`} />
                      )}
                    </div>
                  ) : (
                    <div className="fl-bar-track">
                      <i data-tone="warn" style={{ width: `${Math.max(4, r.withPct)}%` }} />
                    </div>
                  )}
                  <span className={`fl-bar-val num ${r.saved > 0 ? 'fl-bar-val-loss' : 'warn'}`}>{sUsd(r.worstWith)}</span>
                </div>
              </div>

              <div className="fl-save-col">
                {r.saved > 0 ? (
                  <span className="fl-save-pill num">Saves {usd(r.saved, 0)}</span>
                ) : (
                  <span className="fl-warn-pill num">Costs +{usd(Math.abs(r.saved), 0)}</span>
                )}
              </div>

              <div className="fl-cost-col">
                <b className="num">{usd(r.ticketCost, 0)}</b>
                <span className="micro faint num">NO @ {Math.round(r.priceNo * 100)}¢</span>
                <span className="fl-use-cue micro">Use on Trade →</span>
              </div>
            </button>
          );
        })}

        {belowRows.length > 0 && (
          <div className="fl-divider" role="separator">
            <span className="fl-divider-line" aria-hidden="true" />
            <span className="fl-divider-lbl num">Wipe-out line · ${fixed(liq, 2)}</span>
            <span className="fl-divider-line" aria-hidden="true" />
          </div>
        )}

        {belowRows.map((r) => (
          <div className="fl-row fl-dim" key={r.strike}>
            <div className="fl-strike">
              <span className="fl-k num muted">${fixed(r.strike, r.strike % 1 ? 1 : 0)}</span>
              <span className="micro faint">Too low</span>
            </div>

            <div className="fl-below-msg">
              <span className="fl-below-text micro muted num">⚠ Below ${fixed(liq, 2)} wipe-out · won&apos;t protect</span>
            </div>

            <div className="fl-save-col">
              <span className="micro faint fl-wiped-txt">Wiped out before shield pays</span>
            </div>

            <div className="fl-cost-col">
              <span className="num muted">{usd(r.ticketCost, 0)}</span>
              <span className="micro faint num">NO @ {Math.round(r.priceNo * 100)}¢</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ExitSafetySummary({ lev, onViewExitBook }: { lev: number; onViewExitBook: () => void }) {
  const { snapshot, sources } = useFeed();
  const { book } = snapshot;
  const needSol = book.markPrice > 0 ? (DEFAULT_MARGIN * lev) / book.markPrice : 1;
  const cover = useMemo(() => exitCover(book.bids, EXIT_RETENTION, needSol), [book.bids, needSol]);
  const finiteCover = Number.isFinite(cover.cover) ? cover.cover : 0;
  const scaleMax = Math.max(8, Math.ceil(finiteCover * 1.15));
  const fillPct = Math.min(100, Math.max(4, (finiteCover / scaleMax) * 100));
  const minMarkPct = Math.min(96, Math.max(2, (SAFE_MIN_COVER / scaleMax) * 100));
  const stateLabel = cover.state === 'safe' ? 'Safe' : cover.state === 'watch' ? 'Watch' : 'Thin';
  const maxSol = Math.max(cover.depth, needSol, 1);
  const depthBarPct = Math.min(100, Math.max(4, (cover.depth / maxSol) * 100));
  const sizeBarPct = Math.min(100, Math.max(4, (needSol / maxSol) * 100));

  if (sources.book !== 'live' || book.freshness !== 'fresh' || book.markPrice <= 0) {
    return (
      <section className="card ex-card" data-component="protect-exit">
        <h2 className="lg">Exit safety</h2>
        <p className="say">Waiting for a fresh Phoenix order book.</p>
      </section>
    );
  }

  return (
    <section
      className="card ex-card"
      data-component="protect-exit"
      data-beam={cover.state === 'safe' ? 'emerald' : 'gold'}
      aria-label="Exit safety"
    >
      <div className="card-h">
        <div className="row wrap" style={{ gap: 8 }}>
          <h2 className="lg">Exit safety</h2>
          <Pill tone={cover.state}>
            <span className="num">{`${finiteCover.toFixed(1)}× cover · ${stateLabel}`}</span>
          </Pill>
        </div>
        <Pill tone="live">Live order book</Pill>
      </div>

      <div className="ex-hero num" data-tone={cover.state}>
        {finiteCover.toFixed(1)}×
        <small>trusted depth over your size</small>
      </div>

      <p className="say">
        Even if 80% of visible buy orders vanish in a sudden drop, the remaining order book covers your exit{' '}
        <b className="num">{finiteCover.toFixed(1)}×</b> over.
      </p>

      <div className="ex-gauge" style={{ '--mark': `${minMarkPct}%` } as CSSProperties}>
        <div
          className="ex-gauge-track"
          role="meter"
          aria-label={`Exit safety cover ${finiteCover.toFixed(1)} times position size, ${stateLabel}`}
          aria-valuemin={0}
          aria-valuemax={scaleMax}
          aria-valuenow={Number(finiteCover.toFixed(1))}
        >
          <i className="ex-gauge-fill" data-tone={cover.state} style={{ width: `${fillPct}%` }} />
          <span className="ex-gauge-tick" aria-hidden="true" />
        </div>
        <div className="ex-gauge-axis">
          <span className="micro faint num">0×</span>
          <span className="ex-notch ex-gauge-min">
            <span className="ex-notch-tip" aria-hidden="true" />
            <span className="micro num">1.6× safe minimum</span>
          </span>
          <span className="micro faint num">{scaleMax}×</span>
        </div>
      </div>

      <div className="group ex-depth">
        <div className="ex-cmp-row">
          <div className="row between">
            <span className="micro muted">Trusted buy depth (20% kept)</span>
            <b className="micro num">{fixed(cover.depth, 0)} SOL</b>
          </div>
          <div className="ex-cmp-track" aria-hidden="true">
            <i data-tone="depth" style={{ width: `${depthBarPct}%` }} />
          </div>
        </div>
        <div className="ex-cmp-row">
          <div className="row between">
            <span className="micro muted">Your {lev}× position</span>
            <b className="micro num">{fixed(needSol, 0)} SOL</b>
          </div>
          <div className="ex-cmp-track" aria-hidden="true">
            <i data-tone="size" style={{ width: `${sizeBarPct}%` }} />
          </div>
        </div>
        <div className="ex-zones micro muted" aria-hidden="true">
          <span>
            <i data-tone="danger" />
            Thin &lt;1×
          </span>
          <span>
            <i data-tone="watch" />
            Watch 1–1.6×
          </span>
          <span>
            <i data-tone="safe" />
            Safe ≥1.6×
          </span>
        </div>
      </div>

      <div className="ex-foot">
        <span className="micro faint num">
          {fixed(cover.depth, 0)} SOL depth · your {fixed(needSol, 0)} SOL
        </span>
        <button type="button" className="btn" data-size="sm" onClick={onViewExitBook}>
          <Icon.Exit />
          View exit book on Trade
        </button>
      </div>
    </section>
  );
}

function UsdcPegWatch() {
  const { snapshot, sources } = useFeed();
  const { book, oracles } = snapshot;
  const pyth = oracles.find((o) => o.symbol === 'SOL/USD');
  const isLive = sources.oracles === 'live' && sources.book === 'live' &&
    pyth?.freshness === 'fresh' && book.freshness === 'fresh';
  const ratio = isLive && pyth.price > 0 && book.markPrice > 0 ? pyth.price / book.markPrice : NaN;
  const peg = Number.isFinite(ratio) && ratio > 0 ? ratio : null;
  const pegOff = peg !== null && Math.abs(1 - peg) > 0.005;

  return (
    <section className="card protect-peg-card">
      <div className="card-h">
        <h2 className="lg">USDC peg watch</h2>
        <Info label="About the USDC peg watch">
          Pyth SOL/USD divided by the Phoenix SOL-PERP mark estimates the price of 1 USDC in dollars.
          A gap of more than 0.5% from $1 triggers a warning. This is not a direct USDC quote: differences between spot and perpetual prices can move the estimate.
        </Info>
      </div>
      <div className="row wrap">
        <Pill tone={peg === null ? 'model' : pegOff ? 'danger' : 'safe'}>
          {peg === null ? 'USDC peg · no data' : pegOff ? 'USDC depeg warning' : 'USDC on peg'}
        </Pill>
        {peg !== null && <span className="num strong">${fixed(peg, 4)}</span>}
      </div>
      <p className="micro muted">
        {peg === null
          ? 'Waiting for live Pyth SOL/USD and Phoenix SOL-PERP prices.'
          : pegOff
            ? 'Implied USDC estimate is more than 0.5% away from $1.00.'
            : 'Implied 1 USDC from live Pyth SOL/USD ÷ Phoenix SOL-PERP · warns past ±0.5%.'}
      </p>
    </section>
  );
}

export function Protect() {
  const { setTicketSlot, shieldOn, setShieldOn, setView, showToast } = useApp();
  const [lev, setLev] = useState(12);
  const shieldModel = useProtectShieldModel(lev);

  useEffect(() => {
    setTicketSlot(null);
  }, [setTicketSlot]);

  const handleTurnOnShield = () => {
    setShieldOn(true);
    const floor = shieldModel.isLive ? shieldModel.activeQuote?.strike : undefined;
    const floorText = floor != null ? ` · Floor $${fixed(floor, floor % 1 ? 1 : 0)}` : '';
    showToast(`Crash Shield on${floorText}`);
  };

  return (
    <div className="protect-page protect-stack" data-component="protect-view">
      <header className="view-title protect-head">
        <div className="protect-head-row">
          <h1>Protect</h1>
          <p>Live Crash Shield floors, Phoenix exit depth, and USDC peg watch.</p>
        </div>
      </header>

      <CrashShieldStatusBanner
        lev={lev}
        model={shieldModel}
        shieldOn={shieldOn}
        onViewTrade={() => setView('trade')}
        onTurnOnShield={handleTurnOnShield}
      />

      <div className="protect-bento">
        <CrashShieldFloors lev={lev} onLevChange={setLev} model={shieldModel} />
        <div className="protect-side-col">
          <ExitSafetySummary lev={lev} onViewExitBook={() => setView('trade')} />
          <UsdcPegWatch />
          <section className="card protect-learn-card">
            <div className="card-h"><h2 className="lg">How Galahad works</h2></div>
            <p className="say">Explore interactive labs: broken odds scanner, anti-bot fee guard, overnight crash replay, fair settlement, and formal Lean proofs.</p>
            <button type="button" className="btn" data-size="sm" data-action="open-learn" onClick={() => setView('learn')}>
              Open interactive labs →
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
