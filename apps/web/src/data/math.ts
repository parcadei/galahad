/**
 * Galahad client-side math — the single hot-swap point for packages/math-core.
 *
 * Every view imports numbers from here and nowhere else. The verified math-core package
 * is aliased in Vite and wrapped here only where a view-specific contract is needed.
 */
import type {
  BamotResult,
  KellyAllocationResult,
  KellyLegInput,
  RangeWeldResult,
} from '@galahad/shared-types';
import {
  Phi as corePhi,
  binaryRuinShield as coreBinaryRuinShield,
  independentKellyGrowth,
  invPhi as coreInvPhi,
  optimizeIndependentKelly,
  propagateBelief as corePropagateBelief,
  solveBamot,
  solveRangeWeld,
  type GridQuote,
} from '@galahad/math-core';

export * from './mathLab';

export const ENGINE = {
  id: 'math-core',
  label: 'Verified Galahad math-core',
  kelly: 'Tepelyan-Lam O(N) Kelly (adaptive quadrature)',
  bamot: 'BAMOT 31-State Simplex',
  seawall: 'Ghasemlu 64-Node HJB',
  holonomy: 'Sheaf H¹ + Kroer Frank-Wolfe',
  close: 'Interval-STL',
} as const;

/* ---------- Normal distribution ---------- */

export function normCdf(x: number) {
  return corePhi(x);
}

export function normInv(p: number): number {
  return coreInvPhi(Math.min(1, Math.max(0, p)));
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/* ---------- Vol smile + Black–Scholes ---------- */

export interface VolSmile {
  spot: number;
  atmVol: number; // annualised
  skew: number; // d vol / d ln(K/S)
  curvature: number;
  tYears: number;
}

export function smileVol(s: VolSmile, strike: number) {
  const m = Math.log(strike / s.spot);
  return Math.max(0.05, s.atmVol + s.skew * m + s.curvature * m * m);
}

export function bsCall(spot: number, strike: number, vol: number, t: number) {
  const sd = vol * Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + 0.5 * sd * sd) / sd;
  return spot * normCdf(d1) - strike * normCdf(d1 - sd);
}

/** Risk-neutral P(S_T > K) under the smile (Φ(d2) with skew correction omitted). */
export function digitalProb(s: VolSmile, strike: number) {
  const sd = smileVol(s, strike) * Math.sqrt(s.tYears);
  return normCdf((Math.log(s.spot / strike) - 0.5 * sd * sd) / sd);
}

/* ---------- BAMOT: model-free no-arbitrage band for a digital ---------- */

/**
 * Call-spread superhedge: any arbitrage-free P(S>K) lies in
 * [ (C_bid(K) − C_ask(K+Δ))/Δ , (C_ask(K−Δ) − C_bid(K))/Δ ]
 * where calls are quoted on a Δ-spaced listed strike grid with ± half-spread in vol.
 */
/** Listed-strike spacing the BAMOT call-spread grid actually uses at this spot. */
export const bamotGridStep = (spot: number, gridStep = 5) => Math.max(gridStep, spot / 16);

export function computeBamot(s: VolSmile, strike: number, livePrice: number, gridStep = 5, halfSpreadVol = 0.004): BamotResult | null {
  const step = bamotGridStep(s.spot, gridStep);
  // Include both sides of the digital discontinuity and the call-spread kinks.
  // Without the just-below state, mass at the strike creates a false lower bound.
  const anchors = [Math.max(0.001, strike - step), strike - 0.000001, strike, strike + step];
  const start = Math.max(0.001, s.spot - 15 * step);
  const support = Array.from({ length: 35 }, (_, i) => start + i * step).filter((k) => anchors.every((a) => Math.abs(a - k) > 0.0000001));
  const grid = [...support.slice(0, 27), ...anchors].sort((a, b) => a - b);
  const call = (k: number, side: 1 | -1) =>
    bsCall(s.spot, Math.max(0.001, k), Math.max(0.05, smileVol(s, Math.max(0.001, k)) + side * halfSpreadVol), s.tYears);
  const quoteAt = (k: number): GridQuote => {
    const bid = call(k, -1);
    const ask = call(k, 1);
    return {
      payoff: grid.map((price) => Math.max(0, price - k)),
      bid: Math.min(bid, ask),
      ask: Math.max(bid, ask),
    };
  };
  // Time the whole solve here so the displayed latency is measured, never a missing core field (NaN ms).
  const started = performance.now();
  try {
    const result = solveBamot(
      grid,
      s.spot,
      [quoteAt(strike - step), quoteAt(strike), quoteAt(strike + step)],
      strike,
      clamp(livePrice, 0, 1),
    );
    return { ...result, solveMs: performance.now() - started };
  } catch {
    // Never replace a failed constrained solve with an unconstrained quote.
    return null;
  }
}

/* ---------- Range Weld ---------- */

/**
 * Buys qty YES(S>K1) + qty NO(S>K2). Payouts: below K1 → qty, inside → 2·qty, above K2 → qty.
 * Both routes pay the fee on each USDC leg.
 */
export function computeRangeWeld(
  strikeLow: number,
  strikeHigh: number,
  yesLowAsk: number,
  noHighAsk: number,
  requestedFloor: number,
  budgetUsdc: number,
  feeBps = 200,
): RangeWeldResult {
  const qty = Math.max(0, requestedFloor);
  const lot = Math.max(0.0001, Math.min(1, qty || 1));
  const core = solveRangeWeld(
    strikeLow,
    strikeHigh,
    qty,
    { held: 0, ask: clamp(yesLowAsk, 0, 1), lot, available: qty, feeBps },
    { held: 0, ask: clamp(noHighAsk, 0, 1), lot, available: qty, feeBps },
  );
  return { ...core, feasible: core.feasible && core.totalCostUsdc <= budgetUsdc && qty > 0 };
}

/* ---------- Perp payoff + Catalyst Shield ---------- */

export interface PerpPosition {
  side: 'long' | 'short';
  size: number; // base units
  entry: number;
  collateral: number;
  mmr: number;
}

export function naiveLiqPrice(p: PerpPosition) {
  const { size: q, entry: e, collateral: c, mmr } = p;
  return p.side === 'long' ? (q * e - c) / (q * (1 - mmr)) : (q * e + c) / (q * (1 + mmr));
}

/** Terminal P&L of a perp at price x, floored at −collateral (liquidation). */
export function perpPnl(p: PerpPosition, x: number) {
  const liq = naiveLiqPrice(p);
  const raw = (p.side === 'long' ? 1 : -1) * p.size * (x - p.entry);
  const liquidated = p.side === 'long' ? x <= liq : x >= liq;
  return liquidated ? -p.collateral : Math.max(-p.collateral, raw);
}

/* ---------- KELLYVAULT ---------- */

export interface Bucket {
  id: string;
  label: string;
  marketProb: number;
  beliefProb: number;
}

/** Nested thresholds share one outcome. Propagate all beliefs but size only the selected binary bet. */
export function kellyAllocate(
  buckets: Bucket[],
  anchorMask: boolean[],
  anchorBelief: number,
  legs: KellyLegInput[],
  legMasks: boolean[][],
  bankrollUsd: number,
  fractionalKelly: number,
): KellyAllocationResult {
  const started = performance.now();
  const anchor = legMasks.findIndex(mask =>
    mask.length === anchorMask.length && mask.every((value, i) => value === anchorMask[i]));
  if (anchor < 0 || !legs[anchor]) throw new Error('Selected Kelly market is missing');
  const worlds = buckets.map((_, i) => legMasks.map(mask => Number(mask[i])));
  const { marginals } = corePropagateBelief(worlds, buckets.map(b => b.marketProb), anchor, anchorBelief);
  const yesPrice = legs[anchor].marketProb;
  const side = anchorBelief >= yesPrice ? 'YES' : 'NO';
  const price = side === 'YES' ? yesPrice : 1 - yesPrice;
  const belief = side === 'YES' ? anchorBelief : 1 - anchorBelief;

  // The single-leg stationary point bounds the search; retain at least 1% cash.
  const cap = Math.min(0.99, (belief - price) / (1 - price));
  const fraction = cap > 1e-12
    ? fractionalKelly * optimizeIndependentKelly([{ marketProb: price, beliefProb: belief }], 1 - cap).fractions[0]
    : 0;
  const growth = (q: number) => independentKellyGrowth(
    [{ marketProb: price, beliefProb: clamp(q, 1e-9, 1 - 1e-9) }], [fraction],
  ).growth;
  return {
    bankrollUsd, fractionalKelly,
    allocations: legs.map((leg, i) => ({
      id: leg.id, label: leg.label, venue: leg.venue, propagatedBelief: marginals[i],
      fraction: i === anchor ? fraction : 0, sizeUsd: i === anchor ? fraction * bankrollUsd : 0,
      side: i === anchor && fraction > 0 ? side : 'SKIP',
    })),
    expectedLogGrowth: growth(belief), growthLowerBound: growth(belief - 0.02), growthUpperBound: growth(belief + 0.02),
    klRuinMaxErrorPp: coreBinaryRuinShield(price, belief).klRuinMaxErrorPp ?? 0,
    solveMs: performance.now() - started,
  };
}

/* ---------- Trade desk: live ladder, Crash Shield, exit and funding guards (pure, DOGS-witnessed) ---------- */

/** R1: one quote per strike within the dominant expiry cohort — duplicate threshold pools keep the deepest (highest liquidityL). Sorted by strike. */
export function dedupeLadder<T extends { symbol?: string; strike?: number; liquidityL: number; expiryMs?: number }>(
  pools: readonly T[],
  symbol = 'SOL',
): Array<T & { strike: number }> {
  const matched: Array<T & { strike: number }> = [];
  for (const p of pools) {
    if (p.symbol !== symbol || p.strike == null || !Number.isFinite(p.strike)) continue;
    matched.push(p as T & { strike: number });
  }
  const dedupeByStrike = (items: ReadonlyArray<T & { strike: number }>) => {
    const byStrike = new Map<number, T & { strike: number }>();
    for (const p of items) {
      const prev = byStrike.get(p.strike);
      if (!prev || p.liquidityL > prev.liquidityL) byStrike.set(p.strike, p);
    }
    return [...byStrike.values()].sort((a, b) => a.strike - b.strike);
  };
  if (!matched.some((p) => p.expiryMs != null && Number.isFinite(p.expiryMs))) {
    return dedupeByStrike(matched);
  }
  const cohorts = new Map<number, Array<T & { strike: number }>>();
  for (const p of matched) {
    if (p.expiryMs == null || !Number.isFinite(p.expiryMs)) continue;
    const list = cohorts.get(p.expiryMs);
    if (list) list.push(p);
    else cohorts.set(p.expiryMs, [p]);
  }
  let best: { expiryMs: number; ladder: Array<T & { strike: number }>; totalL: number } | null = null;
  for (const [expiryMs, items] of cohorts) {
    const ladder = dedupeByStrike(items);
    const totalL = ladder.reduce((sum, p) => sum + p.liquidityL, 0);
    if (
      !best ||
      ladder.length > best.ladder.length ||
      (ladder.length === best.ladder.length && (totalL > best.totalL || (totalL === best.totalL && expiryMs < best.expiryMs)))
    ) {
      best = { expiryMs, ladder, totalL };
    }
  }
  return best ? best.ladder : [];
}

/** R1: snap the requested (K1, K2) to listed strikes, synchronously guaranteeing effK1 < effK2 (needs ≥ 2 strikes). */
export function effectiveStrikes(strikes: readonly number[], k1: number, k2: number) {
  const nearest = (v: number) => strikes.reduce((best, s) => (Math.abs(s - v) < Math.abs(best - v) ? s : best), strikes[0]);
  const idx1 = Math.max(0, Math.min(strikes.indexOf(nearest(k1)), strikes.length - 2));
  const effK1 = strikes[idx1];
  const effK2 = strikes.find((s) => s > effK1 && s >= k2) ?? strikes[idx1 + 1];
  return { effK1, effK2 };
}

/** R2: payoff x-domain spans spot and every listed strike with 22% margin, so a $62 ladder is never drawn on a $142 axis. */
export function payoffDomain(spot: number, strikes: readonly number[]): [number, number] {
  return [Math.max(1, Math.floor(Math.min(spot, strikes[0]) * 0.78)), Math.ceil(Math.max(spot, strikes[strikes.length - 1]) * 1.22)];
}

/** $PREDICT USDC route fee on the shield leg (100 DAO + 100 creator bps). */
export const SHIELD_FEE = 0.02;

/**
 * Crash Shield / Squeeze Shield:
 * - Long perp: `qty` $PREDICT NO on SOL ≥ K pays `qty` if SOL settles below K.
 * - Short perp: `qty` $PREDICT YES on SOL ≥ K pays `qty` if SOL settles at or above K.
 */
export function shieldedPnl(pos: PerpPosition, x: number, strike: number, qty: number, shieldPrice: number) {
  const pays = pos.side === 'short' ? x >= strike : x < strike;
  return perpPnl(pos, x) + (pays ? qty : 0) - qty * shieldPrice * (1 + SHIELD_FEE);
}

/** Worst settlement outcome across a price grid, with and without the shield. */
export function shieldWorstCase(pos: PerpPosition, xs: readonly number[], strike: number, qty: number, shieldPrice: number) {
  let withShield = Infinity;
  let without = Infinity;
  for (const x of xs) {
    withShield = Math.min(withShield, shieldedPnl(pos, x, strike, qty, shieldPrice));
    without = Math.min(without, perpPnl(pos, x));
  }
  return { withShield, without };
}

/** The listed strike whose shield gives the best (highest) worst case; ties go to the first strike in ladder order. */
export function bestShieldStrike(
  pos: PerpPosition,
  xs: readonly number[],
  ladder: ReadonlyArray<{ strike: number; priceNo: number; priceYes?: number }>,
  qty: number,
) {
  let best: { strike: number; worst: number } | null = null;
  for (const q of ladder) {
    const px = pos.side === 'short' ? (q.priceYes ?? Math.max(0, 1 - q.priceNo)) : q.priceNo;
    const worst = shieldWorstCase(pos, xs, q.strike, qty, px).withShield;
    if (!best || worst > best.worst + 1e-9) best = { strike: q.strike, worst };
  }
  return best;
}

/** Evenly spaced settlement grid over a domain (inclusive). */
export function priceGrid([lo, hi]: readonly [number, number], n = 288) {
  return Array.from({ length: n + 1 }, (_, i) => lo + ((hi - lo) * i) / n);
}

/**
 * Funding-Bleed Guard: cumulative funding a perp pays until the shield settles. A long pays positive funding.
 * Flags when it erodes > 45% of collateral or pushes the liquidation price up to (or past) the Shield floor.
 */
export function fundingBleed(pos: PerpPosition, fundingRateHourly: number, hours: number, shieldStrike: number | null, threshold = 0.45) {
  const notional = pos.size * pos.entry;
  const sign = pos.side === 'long' ? 1 : -1;
  const perHourUsd = sign * fundingRateHourly * notional;
  const totalUsd = Math.max(0, perHourUsd * Math.max(0, hours));
  const erodedPct = pos.collateral > 0 ? totalUsd / pos.collateral : Infinity;
  const left = Math.max(0, pos.collateral - totalUsd);
  const liqAfter = left > 0 ? naiveLiqPrice({ ...pos, collateral: left }) : pos.entry;
  const crossesFloor = shieldStrike != null && (pos.side === 'long' ? liqAfter >= shieldStrike : liqAfter <= shieldStrike);
  return { perHourUsd, totalUsd, erodedPct, liqAfter, crossesFloor, flagged: erodedPct > threshold || crossesFloor };
}

/** Dual-confirm (anti-whipsaw): act on a move only when Pyth and the Phoenix mark agree within `maxBps`. */
export function dualConfirm(pythPrice: number | null | undefined, phoenixMark: number | null | undefined, maxBps = 50) {
  if (!(pythPrice! > 0) || !(phoenixMark! > 0)) return { confirmed: false, gapBps: null as number | null };
  const gapBps = (Math.abs(pythPrice! - phoenixMark!) / phoenixMark!) * 1e4;
  return { confirmed: gapBps <= maxBps, gapBps };
}

/** Exit Safety: how many times over the retained book covers what you need to sell (or buy back) to get out. */
export function exitCover(levels: ReadonlyArray<{ size: number }>, retention: number, need: number) {
  const depth = levels.reduce((a, l) => a + Math.max(0, l.size) * retention, 0);
  const cover = need > 0 ? depth / need : Infinity;
  return { depth, cover, state: (cover >= 1.6 ? 'safe' : cover >= 1 ? 'watch' : 'danger') as 'safe' | 'watch' | 'danger' };
}

/** Thin-Pool Safety Guard: order contracts / pool depth L above 1% moves a pm-AMM price materially. */
export const thinPool = (qty: number, liquidityL: number, limit = 0.01) => {
  const ratio = liquidityL > 0 ? qty / liquidityL : Infinity;
  return { ratio, thin: ratio > limit };
};
