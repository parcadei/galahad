import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { PredictPool } from '@galahad/shared-types';
import { factorGrowthBounds } from '@galahad/math-core';
import { useFeed } from '../data/adapter';
import { dedupeLadder, kellyAllocate, thinPool, type Bucket } from '../data/math';
import { ATA_RENT_SOL, LAMPORTS } from '../components/ticket/ticketCosts';
import { DEMO_ACCOUNT } from '../data/demo';
import {
  categorizePool,
  computeProfileStats,
  formatShortPoolTitle,
  type SharePayload,
} from '../data/history';
import { shortAddr } from '../data/wallet';
import { useApp } from '../store';
import { Icon, Info, Pill, Switch, fixed, pct, usd } from '../ui';
import { ParlayBuilder } from './ArbParlays';
import './predict.css';

const FK = 0.5; // half-size scaling factor; kept internal, never shown as jargon
const CATEGORIES = ['All', 'Crypto', 'Macro', 'World', 'Science', 'Politics'] as const;
type PoolCategory = (typeof CATEGORIES)[number];
// Derived from adapterSim.ts localPreview() for one $PREDICT leg + one new token ATA:
// units = 450 + 61_400 (predict_pm_amm CU) + 24_100 (ATA create CU) = 85_950; fee = 5_000 + ceil(units * 1.15 * 0.05)
const PREDICT_SINGLE_LEG_FEE_LAMPORTS = 9_943;

const cents = (p: number) => `${Math.round(p * 100)}¢`;
const mult = (p: number) => `${(1 / Math.max(0.01, p)).toFixed(2)}×`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const daysParen = (ms: number) => {
  if (ms <= 0) return 'settled';
  const d = ms / 86_400_000;
  if (d < 1) {
    const h = Math.max(1, Math.round(d * 24));
    return `${h} ${h === 1 ? 'hour' : 'hours'}`;
  }
  const rounded = Math.round(d);
  return `${rounded} ${rounded === 1 ? 'day' : 'days'}`;
};

const countdownShort = (ms: number) => {
  if (ms <= 0) return 'Settled';
  const totalH = Math.max(1, Math.round(ms / 3_600_000));
  const d = Math.floor(totalH / 24);
  const h = totalH % 24;
  if (d === 0) return `${h}h`;
  return d < 30 ? `${d}d ${h}h` : `${d}d`;
};

const countdownCloses = (ms: number) => {
  if (ms <= 0) return 'Settled';
  return `Closes in ${countdownShort(ms)}`;
};

const closeDateShort = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

const ladderDateShort = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const assetOf = (title: string): string | null => {
  const m = title.match(/\b(SOL|BTC|ETH)\b/);
  return m ? m[1] : null;
};

/** Size one $PREDICT pool at the user's belief. Pools on a threshold ladder propagate the belief across their strikes. */
function sizePool(pool: PredictPool, pools: readonly PredictPool[], belief: number, bankroll: number) {
  const ladder = pool.symbol && pool.strike != null ? dedupeLadder(pools, pool.symbol) : [];
  const onLadder = ladder.length >= 2 && ladder.some((p) => p.address === pool.address);
  try {
    if (onLadder) {
      const ks = ladder.map((p) => p.strike);
      const above = ladder.map((p) => p.priceYes);
      const raw = [1 - above[0], ...above.map((a, i) => a - (above[i + 1] ?? 0))].map((v) => Math.max(0.002, v));
      const z = raw.reduce((a, b) => a + b, 0);
      const buckets: Bucket[] = raw.map((v, i) => ({
        id: `b${i}`,
        label: i === 0 ? `< ${ks[0]}` : i === ks.length ? `≥ ${ks[i - 1]}` : `${ks[i - 1]}–${ks[i]}`,
        marketProb: v / z,
        beliefProb: v / z,
      }));
      const maskAbove = (k: number) => buckets.map((_, i) => i > 0 && ks[i - 1] >= k);
      const legs = ladder.map((p) => ({
        id: p.address,
        label: p.title,
        venue: 'predict_pm_amm' as const,
        marketProb: p.priceYes,
        beliefProb: p.priceYes,
        correlationGroup: 1,
      }));
      return kellyAllocate(buckets, maskAbove(pool.strike!), belief, legs, ladder.map((p) => maskAbove(p.strike)), bankroll, FK);
    }
    const buckets: Bucket[] = [
      { id: 'no', label: 'NO', marketProb: 1 - pool.priceYes, beliefProb: 1 - pool.priceYes },
      { id: 'yes', label: 'YES', marketProb: pool.priceYes, beliefProb: pool.priceYes },
    ];
    return kellyAllocate(
      buckets,
      [false, true],
      belief,
      [{ id: pool.address, label: pool.title, venue: 'predict_pm_amm', marketProb: pool.priceYes, beliefProb: pool.priceYes, correlationGroup: 1 }],
      [[false, true]],
      bankroll,
      FK,
    );
  } catch {
    return null;
  }
}

/** Macro-crash scenario haircut, further constrained by the verified factor growth bound. */
export function tailSafeFraction(price: number, belief: number, fraction: number) {
  // Five-asset, ρ=0.85 macro-crash scenario uses the specified 0.35× single-leg cap.
  const cap = fraction * 0.35;
  const lower = (f: number) =>
    factorGrowthBounds([price], [f], [
      { weight: 0.75, beliefs: [belief] },
      { weight: 0.25, beliefs: [Math.max(0.005, price - (belief - price))] },
    ]).growthLowerBound;
  try {
    if (cap <= 0 || lower(cap) >= 0) return cap;
    let lo = 0;
    let hi = cap;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (lower(mid) >= 0) lo = mid;
      else hi = mid;
    }
    return lo;
  } catch {
    return 0;
  }
}

/* ---------- 12-Segment Polar Semicircle Arc Gauge (Scrawl #1 fix) ---------- */

const ARC_CX = 110;
const ARC_CY = 104;
const ARC_R = 80;
const ARC_SW = 11;
const ARC_SEGS = 12;
const ARC_INSET = (5.0 * Math.PI) / 180; // leaves crisp breathing gap with round caps (strokeWidth=11 at r=80)

function polar(cx: number, cy: number, r: number, theta: number): [number, number] {
  return [cx + r * Math.cos(theta), cy - r * Math.sin(theta)];
}

function arcPath(cx: number, cy: number, r: number, t0: number, t1: number): string {
  const [x0, y0] = polar(cx, cy, r, t0);
  const [x1, y1] = polar(cx, cy, r, t1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function mixHex(a: string, b: string, t: number): string {
  const hex = (i: number) =>
    Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(1)}${hex(3)}${hex(5)}`;
}

function PredictArcGauge({
  marketSideProb,
  beliefSide,
  side,
}: {
  marketSideProb: number;
  beliefSide: number;
  side: 'YES' | 'NO';
}) {
  const glowId = useId();
  const bridgeClipId = useId();
  const isYes = side === 'YES';
  const fill = clamp(marketSideProb, 0.01, 0.99);
  const your = clamp(beliefSide, 0.01, 0.99);
  const cStart = isYes ? '#36B874' : '#E56B78';
  const cEnd = isYes ? '#8EE8B6' : '#FFA486';
  const positiveEdge = your >= fill;
  const bridgeTone: 'pos' | 'neg' = isYes ? (positiveEdge ? 'pos' : 'neg') : positiveEdge ? 'neg' : 'pos';

  const span = Math.PI / ARC_SEGS;
  const capRad = ARC_SW / 2 / ARC_R;
  const hasEdgeArc = Math.abs(your - fill) >= 0.008;
  const mTheta = Math.PI * (1 - fill);
  const bTheta = Math.PI * (1 - your);
  const edgeStart = Math.max(mTheta, bTheta);
  const edgeEnd = Math.min(mTheta, bTheta);

  const segments = Array.from({ length: ARC_SEGS }, (_, i) => {
    const a0 = Math.PI - i * span - ARC_INSET;
    const a1 = Math.PI - (i + 1) * span + ARC_INSET;
    const part = clamp(fill * ARC_SEGS - i, 0, 1);
    const activeEnd = a0 - (a0 - a1) * part;
    const pillHi = a0 + capRad;
    const pillLo = a1 - capRad;
    const overlapsBridge = hasEdgeArc && Math.min(pillHi, edgeStart) > Math.max(pillLo, edgeEnd) + 0.002;
    return {
      i,
      trackD: arcPath(ARC_CX, ARC_CY, ARC_R, a0, a1),
      activeD: part > 0.04 ? arcPath(ARC_CX, ARC_CY, ARC_R, a0, activeEnd) : null,
      overlapsBridge,
      color: mixHex(cStart, cEnd, i / (ARC_SEGS - 1)),
    };
  });

  // Exact radial wedge [edgeStart -> edgeEnd] so clipped bridge segments terminate flush at the needle with zero overshoot.
  const clipR = ARC_R + ARC_SW + 14;
  const [wx0, wy0] = polar(ARC_CX, ARC_CY, clipR, edgeStart);
  const [wx1, wy1] = polar(ARC_CX, ARC_CY, clipR, edgeEnd);
  const bridgeWedgeD = hasEdgeArc
    ? `M${ARC_CX} ${ARC_CY}L${wx0.toFixed(2)} ${wy0.toFixed(2)}A${clipR} ${clipR} 0 0 1 ${wx1.toFixed(2)} ${wy1.toFixed(2)}Z`
    : null;

  const [nx0, ny0] = polar(ARC_CX, ARC_CY, ARC_R - ARC_SW / 2 - 7, bTheta);
  const [nx1, ny1] = polar(ARC_CX, ARC_CY, ARC_R + ARC_SW / 2 + 7, bTheta);
  const needleD = `M${nx0.toFixed(2)} ${ny0.toFixed(2)}L${nx1.toFixed(2)} ${ny1.toFixed(2)}`;

  const marketPct = Math.round(fill * 100);
  const yourPct = Math.round(your * 100);

  const bridgeLayer =
    bridgeWedgeD && (
      <g clipPath={`url(#${bridgeClipId})`}>
        {segments.map(
          (seg) =>
            seg.overlapsBridge && (
              <path
                key={`br-${seg.i}`}
                className="predict-arc-bridge"
                data-tone={bridgeTone}
                d={seg.trackD}
                fill="none"
                strokeWidth={ARC_SW}
                strokeLinecap="round"
              />
            ),
        )}
      </g>
    );

  return (
    <div className="predict-arc-wrap" data-component="predict-arc">
      <div className="predict-arc">
        <svg
          viewBox="-12 -12 244 148"
          overflow="visible"
          role="img"
          aria-label={`Market ${side} ${marketPct} percent, your odds ${yourPct} percent`}
        >
          <defs>
            <filter id={glowId} filterUnits="userSpaceOnUse" x={-12} y={-12} width={244} height={148}>
              <feGaussianBlur stdDeviation="2.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            {bridgeWedgeD && (
              <clipPath id={bridgeClipId}>
                <path d={bridgeWedgeD} />
              </clipPath>
            )}
          </defs>

          {/* 12 pill-rounded track segments */}
          {segments.map((seg) => (
            <path
              key={`tr-${seg.i}`}
              className="predict-arc-track"
              d={seg.trackD}
              fill="none"
              strokeWidth={ARC_SW}
              strokeLinecap="round"
            />
          ))}

          {/* Per-segment opaque edge bridge behind active fill when user odds >= market */}
          {positiveEdge && bridgeLayer}

          {/* Active market fill segments */}
          <g filter={`url(#${glowId})`}>
            {segments.map(
              (seg) =>
                seg.activeD && (
                  <path
                    key={`act-${seg.i}`}
                    d={seg.activeD}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth={ARC_SW}
                    strokeLinecap="round"
                  />
                ),
            )}
          </g>

          {/* Per-segment opaque edge bridge over active fill when user odds < market */}
          {!positiveEdge && bridgeLayer}

          {/* Crisp white radial needle at Your odds with 2px card-coloured halo */}
          <path d={needleD} stroke="var(--panel)" strokeWidth={7} strokeLinecap="round" />
          <path d={needleD} stroke="var(--ink)" strokeWidth={3} strokeLinecap="round" />
        </svg>

        <div className="predict-arc-center">
          <div className="predict-arc-big num">{marketPct}¢</div>
          <div className="predict-arc-sub">
            {isYes ? '↗ YES' : '↘ NO'} · Market {marketPct}%
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Interactive Horizontal Split Odds Bar (strictly monotonic YES 0% -> 100%) ---------- */

function SplitOddsBar({
  marketYesProb,
  beliefYes,
  side,
  onSetBelief,
}: {
  marketYesProb: number;
  beliefYes: number;
  side: 'YES' | 'NO';
  onSetBelief: (nextYesBelief: number) => void;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const marketYesPct = Math.round(clamp(marketYesProb, 0.01, 0.99) * 100);
  const marketNoPct = 100 - marketYesPct;
  const yourYesPct = Math.round(clamp(beliefYes, 0.01, 0.99) * 100);
  const yourNoPct = 100 - yourYesPct;
  const diff = Math.abs(yourYesPct - marketYesPct);
  const isYesEdge = yourYesPct > marketYesPct;
  const isNoEdge = yourYesPct < marketYesPct;
  const edgeLeft = Math.min(marketYesPct, yourYesPct);
  const edgeWidth = diff;
  const edgeHatchTone: 'pos' | 'neg' = isNoEdge ? 'neg' : 'pos';
  const needlePct = clamp(beliefYes, 0.01, 0.99) * 100;

  const updateFromClientX = (clientX: number) => {
    const el = barRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return;
    const raw = clamp(Math.round(((clientX - r.left) / r.width) * 100), 1, 99);
    onSetBelief(raw / 100);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    updateFromClientX(e.clientX);
  };

  return (
    <div className="oddsbar-block" data-component="predict-oddsbar" data-side={side}>
      <div className="oddsbar-anchor-track">
        <div
          className="oddsbar-you-anchor num"
          style={{ '--needle': `${needlePct}%` } as CSSProperties}
        >
          <i className="odds-swatch-you" aria-hidden="true" />
          {diff === 0 ? (
            <span className="muted">Matches market</span>
          ) : isYesEdge ? (
            <span className="up">
              Your YES <b>{yourYesPct}%</b> · +{diff}% above market
            </span>
          ) : (
            <span className="down">
              Your NO <b>{yourNoPct}%</b> · +{diff}% above market
            </span>
          )}
        </div>
      </div>
      <div
        className="oddsbar-drag"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        title="Drag along the bar to adjust your odds"
      >
        <div ref={barRef} className="oddsbar" aria-hidden="true">
          <i className="oddsbar-fill" style={{ width: `${marketYesPct}%` }} />
          {edgeWidth > 0 && (
            <i
              className="oddsbar-edge"
              data-edge={edgeHatchTone}
              style={{ left: `${edgeLeft}%`, width: `${edgeWidth}%` }}
            />
          )}
          <i className="oddsbar-tick" style={{ left: `${needlePct}%` }} />
        </div>
      </div>
      <div className="oddsbar-legend num">
        <span>
          <i className="odds-swatch-mkt" aria-hidden="true" />
          Market YES <b>{marketYesPct}¢</b>
        </span>
        <span className="faint">NO {marketNoPct}¢</span>
      </div>
      <div className="oddsbar-cue num">
        ← below {marketYesPct}% bets NO · above {marketYesPct}% bets YES →
      </div>
    </div>
  );
}

/* ---------- Predict View ---------- */

export function Predict() {
  const feed = useFeed();
  const {
    poolId,
    setPoolId,
    setIntent,
    setTicketSlot,
    openProofs,
    refBelief,
    clearRefBelief,
    openShare,
    deskMode,
    prefs,
    history,
    wallet,
    showToast,
  } = useApp();

  const pools = feed.snapshot.pools;
  const live = feed.sources.pools === 'live';
  const now = Date.now();
  const featuredDefault =
    pools.find((p) => /^will sol be above \$67/i.test(p.title)) ?? pools.find((p) => p.symbol === 'SOL') ?? pools[0];
  const pool = pools.find((p) => p.address === poolId) ?? featuredDefault;

  useEffect(() => {
    if (pool && poolId !== pool.address) setPoolId(pool.address);
  }, [pool?.address, poolId, setPoolId]);

  const [beliefs, setBeliefs] = useState<Record<string, number>>({});
  const [tailSafe, setTailSafe] = useState(true);
  const [stakeOverride, setStakeOverride] = useState<number | null>(null);
  const [staged, setStaged] = useState<'bet' | 'parlay'>('bet');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<PoolCategory>('All');
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDialogElement>(null);
  const pickerSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const picker = pickerRef.current;
    if (!picker) return;
    if (!pickerOpen) {
      picker.close();
      return;
    }

    if (!picker.open) picker.showModal();
    if (window.innerWidth > 760) {
      const frame = requestAnimationFrame(() => pickerSearchRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
  }, [pickerOpen]);

  const marketP = pool?.priceYes ?? 0;
  const belief = pool
    ? beliefs[pool.address] ?? Math.max(0.01, Math.min(0.95, Math.round((marketP + 0.08) * 100) / 100))
    : 0.5;
  // Within half a percentage point of market (the 1% slider step), treat as zero edge so displayed "Market X% → You X%" never recommends a phantom sub-cent bet.
  const sizingBelief = Math.abs(belief - marketP) < 0.005 ? marketP : belief;
  const bankroll = DEMO_ACCOUNT.availableUsdc;
  const kelly = useMemo(
    () => (pool ? sizePool(pool, pools, sizingBelief, bankroll) : null),
    [pool?.address, Math.round(marketP * 1000), sizingBelief, pools.length],
  );
  const anchor = kelly?.allocations.find((a) => a.id === pool?.address);
  const side: 'YES' | 'NO' = sizingBelief >= marketP ? 'YES' : 'NO';
  const price = side === 'YES' ? marketP : 1 - marketP;
  const beliefSide = side === 'YES' ? sizingBelief : 1 - sizingBelief;
  const fullFraction = anchor?.fraction ?? 0;
  const safeFraction = useMemo(
    () => (tailSafe ? tailSafeFraction(price, beliefSide, fullFraction) : fullFraction),
    [tailSafe, price, beliefSide, fullFraction],
  );
  const recommended = safeFraction * bankroll;
  const margin = kelly?.klRuinMaxErrorPp ?? 0;
  const stake = stakeOverride ?? recommended;

  // Preserve an explicit manual stake when comparing YES vs NO; only reset when switching pools or toggling the crash cap.
  useEffect(() => setStakeOverride(null), [pool?.address, tailSafe]);

  /* ---------- ticket: the sized bet (or the parlay when the user put one in) ---------- */
  useEffect(() => {
    if (staged !== 'bet') return;
    if (!pool || price <= 0) {
      setIntent(null);
      return;
    }
    setIntent({
      view: 'predict',
      title: `Buy ${side} · ${pool.title}`,
      subtitle: `${cents(price)} each · pays $1 per share if ${side} · ${live ? 'live market' : 'snapshot market'}`,
      legs: [
        {
          venue: 'predict_pm_amm',
          program: 'predict_pm_amm',
          market: pool.title,
          side: `BUY ${side}`,
          qty: stake / price,
          price,
          notionalUsd: stake,
          mint: side === 'YES' ? pool.yesMint : pool.noMint,
          poolAddress: live ? pool.address : undefined,
        },
      ],
      amount: { label: 'Stake', value: stake, max: bankroll, onChange: setStakeOverride },
      verb: `Buy ${side} · ${usd(stake, 0)}`,
    });
  }, [staged, pool?.address, side, Math.round(stake * 100), Math.round(price * 1000), live, setIntent]);
  useEffect(() => () => setIntent(null), [setIntent]);

  // Live counts per category
  const categoryCounts = useMemo(() => {
    const counts: Record<PoolCategory, number> = {
      All: pools.length,
      Crypto: 0,
      Macro: 0,
      World: 0,
      Science: 0,
      Politics: 0,
    };
    for (const p of pools) {
      counts[categorizePool(p.title)] += 1;
    }
    return counts;
  }, [pools]);

  // Live SOL ladder strikes (descending, capped at 5 strikes when more exist)
  const solLadder = useMemo(() => {
    const deduped = dedupeLadder(pools, 'SOL');
    return deduped.slice().sort((a, b) => b.strike - a.strike).slice(0, 5);
  }, [pools]);

  const solSpot = feed.snapshot.oracles.find((o) => o.symbol === 'SOL/USD')?.price ?? feed.snapshot.book.markPrice;

  // Identify top-liquidity "Hot" pools cleanly from live liquidityL
  const hotAddresses = useMemo(() => {
    const top = [...pools]
      .sort((a, b) => b.liquidityL - a.liquidityL)
      .slice(0, 4)
      .map((p) => p.address);
    return new Set(top);
  }, [pools]);

  const visibleCategories = CATEGORIES.filter((cat) => cat === 'All' || categoryCounts[cat] > 0);
  const activeCategory: PoolCategory = category !== 'All' && categoryCounts[category] === 0 ? 'All' : category;

  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const filtered = pools.filter((p) => {
    if (activeCategory !== 'All' && categorizePool(p.title) !== activeCategory) return false;
    return words.every((word) =>
      (p.title.toLowerCase().match(/[a-z0-9]+/g) ?? []).some((token) => token.startsWith(word)),
    );
  });
  const sorted = [...filtered].sort(
    (a, b) => Number(b.address === pool?.address) - Number(a.address === pool?.address) || a.expiryMs - b.expiryMs,
  );

  if (!pool) {
    return (
      <div className="desk">
        <div className="desk-main">
          <section className="card">
            <p className="small">No $PREDICT markets in the current feed.</p>
          </section>
        </div>
        <aside className="desk-col">
          <div ref={setTicketSlot} className="ticket-slot" />
        </aside>
      </div>
    );
  }

  const set = (v: number) => setBeliefs((prev) => ({ ...prev, [pool.address]: clamp(Math.round(v * 100) / 100, 0.01, 0.99) }));

  const openPicker = (filter = activeCategory) => {
    setCategory(filter);
    setQuery('');
    setPickerOpen(true);
  };

  const selectPool = (address: string) => {
    setPoolId(address);
    setStaged('bet');
  };

  const handleAgreeReferral = () => {
    if (refBelief === null) return;
    set(refBelief);
    setStaged('bet');
    clearRefBelief();
    showToast(`Matched shared odds (${Math.round(refBelief * 100)}%)`);
  };

  const handleFadeReferral = () => {
    if (refBelief === null) return;
    const dir = refBelief >= marketP ? -1 : 1;
    const lo = dir === -1 && marketP <= 0.08 ? Math.max(0.01, +(marketP / 2).toFixed(2)) : 0.08;
    const hi = dir === 1 && marketP >= 0.92 ? Math.min(0.99, +((1 + marketP) / 2).toFixed(2)) : 0.92;
    const fadeBelief = Math.max(lo, Math.min(hi, +(marketP + dir * 0.1).toFixed(2)));
    const fadeSide: 'YES' | 'NO' = fadeBelief >= marketP ? 'YES' : 'NO';
    const fadeSidePct = Math.round((fadeSide === 'NO' ? 1 - fadeBelief : fadeBelief) * 100);
    set(fadeBelief);
    setStaged('bet');
    clearRefBelief();
    showToast(`Faded shared call · your ${fadeSide} odds set to ${fadeSidePct}%`);
  };

  const handleOpenShare = () => {
    const stats = computeProfileStats(history);
    const handle = wallet && wallet.kind !== 'demo' ? shortAddr(wallet.address) : 'Guest';
    const effectiveStake = Math.max(1, stake);
    const payout = effectiveStake / Math.max(0.01, price);
    const profit = Math.max(0, payout - effectiveStake);
    const payload: SharePayload = {
      kind: 'predict',
      title: pool.title,
      side,
      entryCents: Math.round(price * 100),
      yourOddsPct: Math.round(beliefSide * 100),
      stakeUsd: effectiveStake,
      bankrollPct: +Math.min(100, (effectiveStake / bankroll) * 100).toFixed(1),
      payoutIfWinUsd: payout,
      profitIfWinUsd: profit,
      multiplier: 1 / Math.max(0.01, price),
      roomWrongPts: recommended >= 1 ? margin : 0,
      strike: pool.strike,
      spotPrice: pool.symbol === 'SOL' ? solSpot : undefined,
      slot: pool.slot || feed.snapshot.book.slot,
      poolAddress: pool.address,
      mode: deskMode,
      handle,
      tierLabel: stats.tierLabel,
    };
    openShare(payload);
  };

  const stepYourOdds = (deltaPts: number) => {
    const nextSide = clamp(Math.round(beliefSide * 100) + deltaPts, 1, 99) / 100;
    set(side === 'YES' ? nextSide : 1 - nextSide);
    setStaged('bet');
  };

  const stepStake = (deltaUsd: number) => {
    const next = clamp(Math.round(stake + deltaUsd), 10, bankroll);
    setStakeOverride(next);
    setStaged('bet');
  };

  const marketSidePct = Math.round((side === 'NO' ? 1 - marketP : marketP) * 100);
  const yourSidePct = Math.round((side === 'NO' ? 1 - belief : belief) * 100);
  const heroShort = formatShortPoolTitle(pool.title);
  const heroCategory = categorizePool(pool.title);
  const heroAsset = assetOf(pool.title);
  const heroHot = hotAddresses.has(pool.address);
  const overTwoPctWarn = prefs.warnOverTwoPct && stake / bankroll > 0.05;
  const winProfit = stake > 0 ? stake / price - stake : 0;
  const feeRate = pool.feeBps / 10_000;
  const feePctLabel = (pool.feeBps / 100).toFixed(0);
  const maxLossUsd =
    stake > 0
      ? stake * (1 + feeRate) + ATA_RENT_SOL * solSpot + (PREDICT_SINGLE_LEG_FEE_LAMPORTS / LAMPORTS) * solSpot
      : 0;
  const poolThin = stake > 0 && price > 0 ? thinPool(stake / price, pool.liquidityL).thin : false;

  // Related markets for Mobile Detail view (other SOL strikes if on ladder, else same-category pools)
  const onSolLadder = solLadder.some((p) => p.address === pool.address);
  const mobileRelated = onSolLadder
    ? solLadder.filter((p) => p.address !== pool.address)
    : pools.filter((p) => p.address !== pool.address && categorizePool(p.title) === heroCategory).slice(0, 4);

  return (
    <div className="predict-desk">
      {/* Compact Dojo Obsidian Top Bar: Title + Category Filter Tabs + Live Markets Badge */}
      <header className="predict-topbar">
        <h1 className="predict-h1">Predict</h1>

        <div className="predict-cats-bar">
          <div className="predict-cats" role="group" aria-label="Browse by category">
            {visibleCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                className="predict-cat-btn"
                aria-haspopup="dialog"
                aria-pressed={activeCategory === cat}
                onClick={() => openPicker(cat)}
              >
                <span>{cat}</span>
                <span className="predict-cat-ct">{categoryCounts[cat]}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="predict-topbar-meta">
          <button type="button" className="btn predict-browse-btn" data-size="sm" data-action="open-market-picker" onClick={() => openPicker('All')}>
            <Icon.Search />
            <span>Browse {pools.length} markets</span>
          </button>
          {live ? (
            <Pill tone="live">{pools.length} live markets · mainnet</Pill>
          ) : (
            <Pill tone="model">{pools.length} snapshot markets · simulated</Pill>
          )}
        </div>
      </header>

      {refBelief !== null && (
        <section className="ref-banner" role="region" aria-label="Shared call referral">
          <div className="ref-banner-copy">
            <Pill tone="up">Shared call</Pill>
            <span>
              Shared call: someone set odds to <b className="num">{Math.round(refBelief * 100)}%</b>. Slide Your odds to agree or fade.
            </span>
          </div>
          <div className="ref-banner-acts">
            <button type="button" className="btn" data-size="sm" onClick={handleAgreeReferral}>
              Agree
            </button>
            <button type="button" className="btn" data-size="sm" onClick={handleFadeReferral}>
              Fade
            </button>
            <button type="button" className="icon-btn" data-size="sm" aria-label="Dismiss shared call" onClick={clearRefBelief}>
              <Icon.Close />
            </button>
          </div>
        </section>
      )}

      <div className="mobile-predict-bar" aria-label="Mobile market navigation">
        <button type="button" className="btn predict-browse-btn" data-action="mobile-browse" onClick={() => openPicker('All')}>
          <Icon.Search />
          <span>All {pools.length} markets</span>
        </button>
      </div>

      <div className="predict-bento">
        {/* Col 1 — Featured Market Card */}
        <section className="card pool-hero" data-component="predict-hero" data-beam="emerald" aria-label="Selected market">
          <div className="pool-hero-top">
            <div className="pool-hero-pills">
              <span className="pool-tag">{heroCategory}</span>
              {heroAsset && (
                <span className="pool-tag" data-tone="asset">
                  {heroAsset}
                </span>
              )}
              {heroHot && (
                <span className="pool-tag" data-tone="hot">
                  Hot
                </span>
              )}
              <span className="pool-tag num">{countdownShort(pool.expiryMs - now)}</span>
              {live ? <Pill tone="live">Live</Pill> : <Pill tone="model">Snapshot</Pill>}
            </div>
            <div className="pool-hero-right">
              <button type="button" className="btn pool-switch-btn" data-size="sm" data-action="switch-market" onClick={() => openPicker()}>
                Switch
              </button>
              <button type="button" className="btn pool-share-btn" data-size="sm" onClick={handleOpenShare}>
                <Icon.Share />
                <span>Share</span>
              </button>
            </div>
          </div>

          <div className="pool-titles">
            {heroShort !== pool.title ? (
              <>
                <p className="q-short">{heroShort}</p>
                <h2 className="q q-sub">{pool.title}</h2>
              </>
            ) : (
              <h2 className="q">{pool.title}</h2>
            )}
          </div>

          <PredictArcGauge marketSideProb={price} beliefSide={beliefSide} side={side} />

          <SplitOddsBar
            marketYesProb={marketP}
            beliefYes={belief}
            side={side}
            onSetBelief={(v) => {
              set(v);
              setStaged('bet');
            }}
          />

          <div className="yn" role="group" aria-label="Prices">
            <button
              type="button"
              className="yn-tile"
              data-side="YES"
              aria-pressed={side === 'YES'}
              onClick={() => {
                set(Math.min(0.99, marketP + Math.max(0.08, Math.abs(belief - marketP))));
                setStaged('bet');
              }}
              data-sel={side === 'YES' || undefined}
            >
              <span className="yn-tile-top">
                <span className="k">↗ YES</span>
                <span className="yn-mult num">
                  {mult(pool.priceYes)}
                  <span className="yn-mult-word"> payout</span>
                </span>
              </span>
              <span className="c num">
                {Math.round(pool.priceYes * 100)}
                <small>¢</small>
              </span>
              <span className="yn-tile-sub">pays $1 if it happens</span>
            </button>
            <button
              type="button"
              className="yn-tile"
              data-side="NO"
              aria-pressed={side === 'NO'}
              onClick={() => {
                set(Math.max(0.01, marketP - Math.max(0.08, Math.abs(belief - marketP))));
                setStaged('bet');
              }}
              data-sel={side === 'NO' || undefined}
            >
              <span className="yn-tile-top">
                <span className="k">↘ NO</span>
                <span className="yn-mult num">
                  {mult(pool.priceNo)}
                  <span className="yn-mult-word"> payout</span>
                </span>
              </span>
              <span className="c num">
                {Math.round(pool.priceNo * 100)}
                <small>¢</small>
              </span>
              <span className="yn-tile-sub">pays $1 if it doesn't</span>
            </button>
          </div>

          {/* Dedicated mobile steppers (visible <= 760px) */}
          <div className="mobile-steppers" aria-label="Quick mobile adjusters">
            <div className="mobile-stepper">
              <div className="mobile-stepper-val">
                <span>Your odds</span>
                <b className="num">{Math.round(beliefSide * 100)}%</b>
              </div>
              <div className="mobile-stepper-btns">
                <button type="button" aria-label="Lower your odds" onClick={() => stepYourOdds(-1)}>
                  −
                </button>
                <button type="button" aria-label="Raise your odds" onClick={() => stepYourOdds(1)}>
                  +
                </button>
              </div>
            </div>
            <div className="mobile-stepper">
              <div className="mobile-stepper-val">
                <span>Stake</span>
                <b className="num">{usd(stake, 0)}</b>
              </div>
              <div className="mobile-stepper-btns">
                <button type="button" aria-label="Lower stake by $10" onClick={() => stepStake(-10)}>
                  −
                </button>
                <button type="button" aria-label="Raise stake by $10" onClick={() => stepStake(10)}>
                  +
                </button>
              </div>
            </div>
          </div>

          <div
            className="pool-meta num"
            title={`$PREDICT USDC swap fee: 1% DAO, 1% creator, 0% pool · L=${fixed(pool.liquidityL, pool.liquidityL < 10 ? 2 : 0)}`}
          >
            <span>
              Closes {closeDateShort(pool.expiryMs)} ({daysParen(pool.expiryMs - now)})
            </span>
            <span>{feePctLabel}% buy fee</span>
            <span>Switching sides free</span>
          </div>
        </section>

        {/* Col 2 — Unified Bet Size & Order Column */}
        <div className="predict-col-bet">
          <section className="card sizing" data-tour="predict-sizing" data-component="predict-sizing" aria-label="Smart sizing">
            <div className="card-h sizing-head">
              <h2>What do you think the odds are?</h2>
              {overTwoPctWarn && (
                <Pill tone="watch" title="Above 5% of bankroll">
                  &gt;5% bankroll
                </Pill>
              )}
            </div>

            <div className="sizing-body">
              <div className="belief" style={{ '--m': `${((marketP - 0.01) / 0.98) * 100}%` } as CSSProperties}>
                <input
                  type="range"
                  min={0.01}
                  max={0.99}
                  step={0.01}
                  value={belief}
                  aria-label="Your odds"
                  aria-valuetext={`Market ${side} ${marketSidePct}%, your ${side} ${yourSidePct}%. Recommended stake ${usd(recommended, 0)}.`}
                  style={{ '--pct': `${((belief - 0.01) / 0.98) * 100}%` } as CSSProperties}
                  onChange={(e) => {
                    set(Number(e.target.value));
                    setStaged('bet');
                  }}
                />
                <i className="belief-mkt" aria-hidden="true" />
              </div>

              <div className="belief-ticks">
                <span>
                  Market {side} <b className="num">{marketSidePct}%</b>
                </span>
                <span className="arrow" aria-hidden="true">
                  →
                </span>
                <span>
                  Your {side} <b className="num">{yourSidePct}%</b>
                </span>
              </div>

              <div className="stake">
                <div className="stake-main">
                  <div className="small">Recommended stake</div>
                  <div className="amt num">{usd(recommended, 0)}</div>
                </div>
                <div className="of">
                  {recommended >= 1 ? (
                    <>
                      <span className="stake-of-line">
                        <b className="num">{pct(recommended / bankroll, 1)}</b> of {usd(bankroll, 0)}{' '}
                        {deskMode === 'sim' ? 'play' : 'limit'}
                      </span>
                      <span className="stake-of-line">
                        {poolThin ? (
                          <span className="warn">Small market · lower stake</span>
                        ) : (
                          <>
                            on <b>{side}</b> at {cents(price)}
                          </>
                        )}
                      </span>
                      {stakeOverride !== null && Math.abs(stakeOverride - recommended) >= 1 && (
                        <button type="button" className="link-btn micro stake-reset-btn" onClick={() => setStakeOverride(null)}>
                          Use recommended {usd(recommended, 0)}
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="stake-of-empty">
                      Matches market odds
                      <br />
                      {poolThin ? <span className="warn">Small market · lower stake</span> : 'Adjust odds or set stake'}
                    </span>
                  )}
                </div>
              </div>

              <div className="facts">
                <div title="How far off your odds can be before this bet stops growing your bankroll">
                  <span className="sizing-fact-head">
                    <span>Room to be wrong</span>
                    <Info label="About room to be wrong">
                      <span>
                        How far off your estimated odds can be before this bet stops growing your bankroll over time. Larger room means more cushion for forecast error.
                      </span>
                    </Info>
                  </span>
                  <b className={`num ${margin >= 3 ? 'up' : margin >= 1.5 ? 'warn' : 'down'}`}>
                    {recommended >= 1 ? `±${margin.toFixed(1)}%` : '—'}
                  </b>
                  <span className="micro faint">{recommended >= 1 ? 'odds cushion' : 'at market odds'}</span>
                </div>
                <div>
                  <span className="sizing-fact-head">
                    <span>
                      If {side} wins {stakeOverride !== null ? <span className="faint num">({usd(stake, 0)})</span> : null}
                    </span>
                  </span>
                  <b className="num up">+{usd(winProfit, 0)}</b>
                  <span className="micro faint">before {feePctLabel}% fee</span>
                </div>
                <div>
                  <span className="sizing-fact-head">
                    <span>Most you can lose</span>
                  </span>
                  <b className="num">{maxLossUsd > 0 ? `−${usd(maxLossUsd, 2)}` : '$0'}</b>
                  <span className="micro faint">Can't be wiped out early</span>
                </div>
              </div>

              <div className="row between tail">
                <Switch on={tailSafe} onChange={setTailSafe}>
                  <span className="strong">Shrink stake if other bets move together</span>
                </Switch>
                <Info label="About correlated bet sizing" wide>
                  <span>
                    Crypto bets can fail together in a crash. This five-asset scenario assumes 0.85 tail correlation and caps the stake at 35% of single-leg sizing, then checks non-negative growth under an adverse factor mixture. It is a scenario estimate, not a guarantee against loss.
                  </span>
                  <span className="micro faint">
                    Factor-model growth bound on top of half-size staking{fullFraction > 0 ? ` · uncapped ${usd(fullFraction * bankroll, 0)}` : ''}.{' '}
                    <button type="button" className="link-btn" onClick={() => openProofs('PmAmmKelly')}>
                      See the proofs
                    </button>
                  </span>
                </Info>
              </div>
              {staged === 'parlay' && (
                <button type="button" className="link-btn micro" onClick={() => setStaged('bet')}>
                  Put this bet back in the ticket
                </button>
              )}
            </div>
          </section>

          <div ref={setTicketSlot} className="ticket-slot" />
        </div>

        {/* Col 3 — Compact SOL Strike Ladder + Parlay Column */}
        <div className="predict-col-side">
          {solLadder.length >= 2 && (
            <section className="card sol-ladder-card" aria-label="SOL strike ladder">
              <div className="card-h">
                <h2>SOL · {ladderDateShort(solLadder[0].expiryMs)} strikes</h2>
                <span className="micro muted">YES price</span>
              </div>
              <div className="sol-ladder-list">
                {solLadder.map((lp, idx) => {
                  const next = solLadder[idx + 1];
                  const spotBelowThis = next && solSpot < lp.strike && solSpot >= next.strike;
                  const spotAboveTop = idx === 0 && solSpot >= lp.strike;
                  const spotBelowBottom = idx === solLadder.length - 1 && solSpot < lp.strike;
                  const active = lp.address === pool.address;
                  return (
                    <div key={lp.address}>
                      {spotAboveTop && <div className="ladder-spot-divider num">SOL now {usd(solSpot, 2)}</div>}
                      <button
                        type="button"
                        className="ladder-row"
                        aria-pressed={active}
                        aria-label={`SOL above $${lp.strike}, YES ${Math.round(lp.priceYes * 100)} cents`}
                        onClick={() => selectPool(lp.address)}
                      >
                        <span className="ladder-strike num">SOL &gt; ${lp.strike}</span>
                        <span className="ladder-bar" aria-hidden="true">
                          <i style={{ width: `${Math.max(4, Math.round(lp.priceYes * 100))}%` }} />
                        </span>
                        <span className="ladder-yes num">↗ {cents(lp.priceYes)}</span>
                      </button>
                      {(spotBelowThis || spotBelowBottom) && (
                        <div className="ladder-spot-divider num">SOL now {usd(solSpot, 2)}</div>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="micro faint sol-ladder-foot">
                {solLadder.length} strikes live · pick one to load it
              </p>
            </section>
          )}

          <ParlayBuilder staged={staged === 'parlay'} onStage={(on) => setStaged(on ? 'parlay' : 'bet')} />
        </div>

        {/* Mobile Related Strikes / Pools Strip (visible <= 760px) */}
        {mobileRelated.length > 0 && (
          <section className="card mobile-related-card" aria-label={onSolLadder ? 'Other SOL strikes' : `More in ${heroCategory}`}>
            <div className="card-h">
              <h2>{onSolLadder ? 'Other SOL strikes' : `More in ${heroCategory}`}</h2>
              <span className="micro muted">↗ YES price</span>
            </div>
            <div className="mobile-related-grid">
              {mobileRelated.map((rp) => (
                <button
                  key={rp.address}
                  type="button"
                  className="mobile-strike-pill"
                  onClick={() => {
                    selectPool(rp.address);
                    window.scrollTo({ top: 0 });
                  }}
                >
                  <span className="ellipsis">
                    {onSolLadder && rp.strike != null ? `SOL > $${rp.strike}` : formatShortPoolTitle(rp.title)}
                  </span>
                  <span className="up num">↗ {cents(rp.priceYes)}</span>
                </button>
              ))}
            </div>
          </section>
        )}

      </div>

      <dialog
        ref={pickerRef}
        className="modal market-picker-modal"
        data-component="predict-pools"
        aria-labelledby="market-picker-title"
        onClick={(e) => {
          if (e.target === pickerRef.current) setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      >
        <div className="mp-grab" aria-hidden="true" />
        <div className="mp-head">
          <div>
            <h2 id="market-picker-title">{live ? `${pools.length} live markets` : `${pools.length} snapshot markets`}</h2>
            <p>Streamed live from Solana&apos;s $PREDICT. Pick any market to load it above.</p>
          </div>
          <button type="button" className="icon-btn mp-close" aria-label="Close market picker" onClick={() => setPickerOpen(false)}>
            <Icon.Close />
          </button>
        </div>
        <div className="mp-controls">
          <div className="predict-cats" role="tablist" aria-label="Market categories">
            {visibleCategories.map((cat, index) => (
              <button
                key={cat}
                id={`market-category-${cat}`}
                type="button"
                role="tab"
                className="predict-cat-btn"
                aria-selected={activeCategory === cat}
                aria-controls="market-picker-results"
                tabIndex={activeCategory === cat ? 0 : -1}
                onClick={() => setCategory(cat)}
                onKeyDown={(e) => {
                  const last = visibleCategories.length - 1;
                  let next: number;
                  switch (e.key) {
                    case 'ArrowLeft': next = index === 0 ? last : index - 1; break;
                    case 'ArrowRight': next = index === last ? 0 : index + 1; break;
                    case 'Home': next = 0; break;
                    case 'End': next = last; break;
                    default: return;
                  }
                  e.preventDefault();
                  const nextCategory = visibleCategories[next];
                  setCategory(nextCategory);
                  document.getElementById(`market-category-${nextCategory}`)?.focus();
                }}
              >
                <span>{cat}</span>
                <span className="predict-cat-ct">{categoryCounts[cat]}</span>
              </button>
            ))}
          </div>
          <input
            ref={pickerSearchRef}
            className="text-input pool-filter"
            placeholder="Search markets…"
            aria-label="Filter markets"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="mp-body" id="market-picker-results" role="tabpanel" aria-labelledby={`market-category-${activeCategory}`}>
          <ul className="pools" aria-label="Markets">
            {sorted.map((p) => {
              const active = p.address === pool.address;
              const pShort = formatShortPoolTitle(p.title);
              const pCat = categorizePool(p.title);
              const pAsset = assetOf(p.title);
              const yesPct = Math.round(p.priceYes * 100);
              const noPct = Math.round(p.priceNo * 100);
              return (
                <li key={p.address}>
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      selectPool(p.address);
                      setPickerOpen(false);
                    }}
                  >
                    <span className="pool-card-top">
                      <span className="pool-card-tags">
                        <span className="pool-mini-tag">{pCat}</span>
                        {pAsset && <span className="pool-mini-tag">{pAsset}</span>}
                      </span>
                      {active ? (
                        <span className="pool-mini-tag" data-tone="selected">
                          Selected
                        </span>
                      ) : (
                        <span className="num">{countdownCloses(p.expiryMs - now)}</span>
                      )}
                    </span>

                    <span className="pt" title={p.title}>
                      {pShort}
                      {pShort !== p.title && <span className="sr"> ({p.title})</span>}
                    </span>

                    <span className="pool-mini-split" aria-hidden="true">
                      <i className="ms-y" style={{ flex: Math.max(4, yesPct) }} />
                      <i className="ms-n" style={{ flex: Math.max(4, noPct) }} />
                    </span>

                    <span className="pool-card-foot num">
                      <span className="pool-card-yes">↗ YES {yesPct}¢</span>
                      <span className="pool-card-no">↘ NO {noPct}¢</span>
                    </span>
                  </button>
                </li>
              );
            })}
            {!sorted.length && (
              <li className="pools-empty">
                <p className="small">
                  No market matches {query ? `“${query}”` : `the ${activeCategory} category`}.
                </p>
                <button
                  type="button"
                  className="btn"
                  data-size="sm"
                  onClick={() => {
                    setQuery('');
                    setCategory('All');
                  }}
                >
                  Reset filters
                </button>
              </li>
            )}
          </ul>
        </div>
      </dialog>
    </div>
  );
}
