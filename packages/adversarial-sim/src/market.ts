/**
 * Realistic 400ms-slot Solana market primitives wrapping REAL compiled `@galahad/math-core` functions.
 *
 * All baseline market parameters cite live mainnet observations recorded in:
 * - docs/specs/galahad-solana-bus-spec - [07-12-26 - 03:52].md
 * - docs/research/galahad-money-model-and-anti-ontology-walkarounds - [07-12-26 - 04:16].md
 */

import {
  Phi,
  invPhi,
  phi,
  poolValue,
  quoteSwap,
  reserves,
  type OrderbookLevel,
  type PhoenixPerpBook,
} from "@galahad/math-core";
import { SeededRng } from "./prng.js";

/* --- Verified Live Mainnet Market Constants --- */

/** Solana deterministic slot time (0.4 s) vs Ethereum (12.0 s). */
export const SOL_SLOT_SECONDS = 0.4;
export const ETH_SLOT_SECONDS = 12.0;
export const SECONDS_PER_YEAR = 31_536_000;
export const SLOTS_PER_DAY = Math.round(86_400 / SOL_SLOT_SECONDS); // 216,000 slots/day

/** Live Phoenix Rise SOL-PERP observations (slot 478441704, 2026-12-07). */
export const LIVE_SOL_SPOT = 61.47;
export const LIVE_PHOENIX_LEVELS = 143;
export const LIVE_PHOENIX_CUMULATIVE_BIDS_SOL = 32_804;
export const LIVE_PHOENIX_IMR = 0.04; // 25x entry max leverage
export const LIVE_PHOENIX_MMR = 0.02; // 5,000 bps maintenance factor * IMR
export const LIVE_PHOENIX_TAKER_FEE_BPS = 3.5;

/** Live Spark $PREDICT pm-AMM protocol constants (`swap.rs`). */
export const LIVE_PREDICT_USDC_FEE_BPS = 200; // 100 DAO / 100 Creator / 0 LP
export const LIVE_PREDICT_DAO_FEE_BPS = 100;
export const LIVE_PREDICT_CREATOR_FEE_BPS = 100;
export const LIVE_PREDICT_LP_PROTOCOL_FEE_BPS = 0;
export const LIVE_PREDICT_YES_NO_FEE_BPS = 0; // direct directions 4 & 5
export const LIVE_PREDICT_THIN_L = 1.3946;

/** Safe interior z-bound where Phi(z) remains strictly in (0, 1) in IEEE-754 FP64. */
export const SAFE_PMAMM_Z_BOUND = 7.8;

/* --- Statistics Helpers --- */

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function round(x: number, digits = 6): number {
  if (!Number.isFinite(x)) {
    throw new RangeError(`Non-finite metric value: ${String(x)}`);
  }
  const scale = 10 ** digits;
  const v = Math.round(x * scale) / scale;
  return Object.is(v, -0) ? 0 : v;
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

export function std(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const m = mean(values);
  let sumSq = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - m;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / (values.length - 1));
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function assertAllFinite(obj: unknown, path = "root"): void {
  if (typeof obj === "number") {
    if (!Number.isFinite(obj)) {
      throw new Error(`Non-finite number at ${path}: ${String(obj)}`);
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      assertAllFinite(obj[i], `${path}[${i}]`);
    }
    return;
  }
  if (obj !== null && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      assertAllFinite(v, `${path}.${k}`);
    }
  }
}

/* --- Phoenix Rise L2 Orderbook Environment --- */

export interface BookBuildOptions {
  markPrice?: number;
  indexPrice?: number;
  slot?: number;
  levels?: number;
  cumulativeBidsSol?: number;
  depthMultiplier?: number;
  fundingRateHourly?: number;
  rng?: SeededRng;
  jitterFraction?: number;
}

/**
 * Builds a live-shaped Phoenix Rise SOL-PERP orderbook calibrated to mainnet observations:
 * 143 levels, $0.01 top spread, convex depth profile totaling 32,804 SOL bids across ~10.9% span.
 */
export function buildLiveShapedPhoenixBook(
  opts: BookBuildOptions = {},
): PhoenixPerpBook {
  const markPrice = opts.markPrice ?? LIVE_SOL_SPOT;
  const indexPrice = opts.indexPrice ?? markPrice;
  const slot = opts.slot ?? 478_441_704;
  const numLevels = opts.levels ?? LIVE_PHOENIX_LEVELS;
  const targetBidsSol =
    (opts.cumulativeBidsSol ?? LIVE_PHOENIX_CUMULATIVE_BIDS_SOL) *
    (opts.depthMultiplier ?? 1.0);
  const jitterFraction = opts.jitterFraction ?? 0.0;
  const rng = opts.rng;

  // Compute raw convex level weights: realistic thin top-of-book growing deeper into book
  const rawWeights: number[] = [];
  let weightSum = 0;
  for (let i = 0; i < numLevels; i++) {
    // Top levels carry ~35 SOL at baseline; deep backstop walls carry ~420 SOL
    let w = 1.0 + 0.14 * i + 0.00055 * i * i;
    if (rng && jitterFraction > 0) {
      w *= 1 + rng.uniform(-jitterFraction, jitterFraction);
    }
    rawWeights.push(w);
    weightSum += w;
  }

  // Price offset schedule (relative to LIVE_SOL_SPOT so it scales naturally with markPrice)
  const priceScale = markPrice / LIVE_SOL_SPOT;
  const bids: OrderbookLevel[] = [];
  const asks: OrderbookLevel[] = [];
  let cumOffset = 0;
  for (let i = 0; i < numLevels; i++) {
    const tick =
      i < 20 ? 0.01 : i < 60 ? 0.02 : i < 110 ? 0.05 : 0.1;
    cumOffset += tick * priceScale;
    const size = (rawWeights[i] / weightSum) * targetBidsSol;
    const bidPrice = Math.max(0.01, markPrice - cumOffset);
    const askPrice = markPrice + cumOffset;
    bids.push({ price: bidPrice, size });
    asks.push({ price: askPrice, size });
  }

  return {
    market: "PhoenixRiseSOLPERPMainnetSim",
    symbol: "SOL-PERP",
    slot,
    fetchedAtMs: 1_796_615_616_000,
    markPrice,
    indexPrice,
    fundingRateHourly: opts.fundingRateHourly ?? 0.0000125,
    maintenanceMarginRatio: LIVE_PHOENIX_MMR,
    initialMarginRatio: LIVE_PHOENIX_IMR,
    takerFeeBps: LIVE_PHOENIX_TAKER_FEE_BPS,
    bids,
    asks,
    freshness: "fresh",
  };
}

export function cloneLevels(levels: readonly OrderbookLevel[]): OrderbookLevel[] {
  return levels.map((l) => ({ price: l.price, size: l.size }));
}

export interface BookExecutionResult {
  filledQty: number;
  unfilledQty: number;
  avgFillPrice: number;
  worstFillPrice: number;
  totalNotionalUsd: number;
  feeUsd: number;
  vwapSlippageBps: number;
  levelsConsumed: number;
}

/**
 * Executes a sell (long reduce-only) or buy (short reduce-only) market/IOC order against mutable L2 levels.
 * Mutates `levels` in place so sequential crowded traders or front-running searchers consume real depth!
 */
export function executeBookWalk(
  levels: OrderbookLevel[],
  qty: number,
  side: "sell_into_bids" | "buy_from_asks",
  benchmarkMarkPrice: number,
  takerFeeBps = LIVE_PHOENIX_TAKER_FEE_BPS,
  limitPrice: number | null = null,
): BookExecutionResult {
  let remaining = Math.max(0, qty);
  let filled = 0;
  let notional = 0;
  let worstPrice = benchmarkMarkPrice;
  let levelsConsumed = 0;

  for (let i = 0; i < levels.length && remaining > 1e-12; i++) {
    const lvl = levels[i];
    if (lvl.size <= 1e-12) continue;
    if (limitPrice !== null) {
      if (side === "sell_into_bids" && lvl.price < limitPrice - 1e-12) break;
      if (side === "buy_from_asks" && lvl.price > limitPrice + 1e-12) break;
    }
    const take = Math.min(remaining, lvl.size);
    lvl.size -= take;
    remaining -= take;
    filled += take;
    notional += take * lvl.price;
    worstPrice = lvl.price;
    levelsConsumed++;
  }

  const avgFillPrice = filled > 0 ? notional / filled : benchmarkMarkPrice;
  const feeUsd = notional * (takerFeeBps / 10_000);
  const rawSlip =
    filled > 0
      ? side === "sell_into_bids"
        ? (benchmarkMarkPrice - avgFillPrice) / benchmarkMarkPrice
        : (avgFillPrice - benchmarkMarkPrice) / benchmarkMarkPrice
      : 0;

  return {
    filledQty: filled,
    unfilledQty: Math.max(0, qty - filled),
    avgFillPrice,
    worstFillPrice: worstPrice,
    totalNotionalUsd: notional,
    feeUsd,
    vwapSlippageBps: rawSlip * 10_000,
    levelsConsumed,
  };
}

/**
 * Compute perp equity, maintenance margin requirement, and survival after a partial/full reduce-only fill.
 */
export function evaluateLongPostEscape(
  initialSize: number,
  entryPrice: number,
  collateralUsd: number,
  markPrice: number,
  exec: BookExecutionResult,
  mmr = LIVE_PHOENIX_MMR,
): {
  remainingSize: number;
  postEquityUsd: number;
  postHeadroomRatio: number;
  survives: boolean;
} {
  const remainingSize = Math.max(0, initialSize - exec.filledQty);
  const realizedPnl = exec.totalNotionalUsd - exec.filledQty * entryPrice - exec.feeUsd;
  const unrealizedPnl = remainingSize * (markPrice - entryPrice);
  const postEquityUsd = collateralUsd + realizedPnl + unrealizedPnl;
  if (remainingSize <= 1e-9) {
    return {
      remainingSize: 0,
      postEquityUsd,
      postHeadroomRatio: postEquityUsd > 0 ? 1.0 : -1.0,
      survives: postEquityUsd > 0,
    };
  }
  const remNotional = remainingSize * markPrice;
  const maintenance = mmr * remNotional;
  const survives = postEquityUsd > maintenance;
  const postHeadroomRatio = (postEquityUsd - maintenance) / remNotional;
  return { remainingSize, postEquityUsd, postHeadroomRatio, survives };
}

/* --- SOL Jump-Diffusion & Wick-Rebound Price Processes --- */

export type PathRegime = "normal" | "crash_stay" | "wick_rebound";

export interface SimulatedSolPath {
  regime: PathRegime;
  entryPrice: number;
  minPrice: number;
  maxPrice: number;
  terminalPrice: number;
  triggerPrice: number | null;
  triggerStep: number | null;
  minStep: number;
  prices: number[];
}

/**
 * Generates a realistic SOL price path over `horizonDays` (default 7d) with hourly/sub-hourly granularity
 * plus embedded 400ms-scale flash-crash jumps and optional mean-reverting wick recovery.
 */
export function simulateSolPath(
  rng: SeededRng,
  regime: PathRegime,
  entryPrice = LIVE_SOL_SPOT,
  horizonDays = 7,
  stepsPerDay = 24,
  escapeTriggerDropPct = 4.0,
): SimulatedSolPath {
  const totalSteps = horizonDays * stepsPerDay;
  const dtYears = 1 / (365 * stepsPerDay);
  const sigma = rng.uniform(0.75, 0.90); // SOL annualized vol 75%-90%
  const drift = -0.5 * sigma * sigma;

  const prices: number[] = [entryPrice];
  let spot = entryPrice;

  // Schedule synthetic shock/wick window for adversarial regimes
  const shockStep =
    regime === "normal"
      ? -1
      : rng.int(Math.floor(totalSteps * 0.15), Math.floor(totalSteps * 0.65));
  const crashDropPct =
    regime === "crash_stay"
      ? rng.uniform(0.09, 0.24)
      : regime === "wick_rebound"
        ? rng.uniform(0.085, 0.15)
        : 0;
  const reboundSteps = regime === "wick_rebound" ? rng.int(2, 8) : 0;

  let minPrice = entryPrice;
  let maxPrice = entryPrice;
  let minStep = 0;
  let triggerPrice: number | null = null;
  let triggerStep: number | null = null;
  const triggerThreshold = entryPrice * (1 - escapeTriggerDropPct / 100);
  let preWickPrice = entryPrice;

  for (let step = 1; step <= totalSteps; step++) {
    const z = rng.normal(0, 1);
    let logRet = drift * dtYears + sigma * Math.sqrt(dtYears) * z;

    // Background small Poisson jumps in normal crypto trading (approx 1.5/week)
    if (regime === "normal" && rng.bernoulli(1.5 / totalSteps)) {
      logRet += rng.normal(-0.015, 0.04);
    }

    if (step === shockStep) {
      preWickPrice = spot;
      // Instantaneous flash crash jump down below entry/liquidation
      const targetSpot = Math.min(spot, entryPrice) * (1 - crashDropPct);
      spot = Math.max(1.0, targetSpot);
    } else if (
      regime === "wick_rebound" &&
      step > shockStep &&
      step <= shockStep + reboundSteps
    ) {
      // Mean-reverting V-shaped wick recovery back above entry/strike
      const frac = (step - shockStep) / reboundSteps;
      const reboundTarget = Math.max(preWickPrice, entryPrice * rng.uniform(1.005, 1.05));
      const base = spot + (reboundTarget - spot) * (0.45 + 0.55 * frac);
      spot = Math.max(1.0, base * Math.exp(0.35 * sigma * Math.sqrt(dtYears) * z));
    } else {
      spot = Math.max(1.0, spot * Math.exp(logRet));
    }

    // For crash_stay ensure terminal stays genuinely crashed (avoiding accidental full rebound)
    if (regime === "crash_stay" && step > shockStep) {
      const cap = entryPrice * (1 - 0.55 * crashDropPct);
      if (spot > cap) {
        spot = cap * (1 - rng.uniform(0.0, 0.015));
      }
    }

    // For wick_rebound gently anchor terminal above strike after rebound completes
    if (
      regime === "wick_rebound" &&
      step === totalSteps &&
      spot <= entryPrice * 0.945
    ) {
      spot = entryPrice * rng.uniform(0.985, 1.04);
    }

    prices.push(spot);
    if (spot < minPrice) {
      minPrice = spot;
      minStep = step;
    }
    if (spot > maxPrice) {
      maxPrice = spot;
    }
    if (triggerStep === null && spot <= triggerThreshold) {
      // Realistic execution trigger: if jump gapped past threshold, trigger fills at gap/intermediate mark
      triggerStep = step;
      triggerPrice =
        step === shockStep
          ? Math.max(spot, triggerThreshold * (1 - rng.uniform(0.002, 0.012)))
          : spot;
    }
  }

  return {
    regime,
    entryPrice,
    minPrice,
    maxPrice,
    terminalPrice: prices[prices.length - 1],
    triggerPrice,
    triggerStep,
    minStep,
    prices,
  };
}

/* --- Black-Scholes Digital Put Pricing (using REAL @galahad/math-core Phi) --- */

/** Risk-neutral probability P(S_T <= K) under lognormal diffusion, using math-core's Phi. */
export function digitalPutProbBS(
  spot: number,
  strike: number,
  sigmaAnnual: number,
  tauYears: number,
): number {
  const sd = Math.max(1e-6, sigmaAnnual * Math.sqrt(Math.max(1e-9, tauYears)));
  const d2 = (Math.log(spot / strike) - 0.5 * sd * sd) / sd;
  return clamp(Phi(-d2), 1e-4, 1 - 1e-4);
}

/* --- $PREDICT pm-AMM Helpers Wrapping REAL `@galahad/math-core` --- */

export interface PmAmmNoBuyQuote {
  noQty: number;
  nextPNo: number;
  nextPYes: number;
  usdcSpent: number;
  curveUsdc: number;
  externalFeeUsdc: number;
  avgPriceNo: number;
  slippagePct: number;
  poolExhausted: boolean;
  rawQuoteSwapThrew: boolean;
}

/**
 * Computes exact NO tokens purchased for a given `usdcBudget` on `$PREDICT` pm-AMM by
 * solving against REAL `quoteSwap(pNo, L, noQty, feeBps)` via monotone bisection.
 *
 * Also probes whether raw uncapped `quoteSwap` throws `RangeError` at `Phi(nextZ) == 1`
 * on thin pools (like live mainnet L = 1.3946) — a real edge case we surface explicitly.
 */
export function quoteBuyNoForUsdc(
  pNoStart: number,
  liquidityL: number,
  usdcBudget: number,
  feeBps = LIVE_PREDICT_USDC_FEE_BPS,
): PmAmmNoBuyQuote {
  const p0 = clamp(pNoStart, 1e-6, 1 - 1e-6);
  const z0 = invPhi(p0);
  const maxCurveQty = Math.max(0, (SAFE_PMAMM_Z_BOUND - z0) * liquidityL);

  // Probe whether naive quoteSwap at naiveQty = usdcBudget / p0 throws on thin pools
  const naiveQty = usdcBudget / p0;
  let rawQuoteSwapThrew = false;
  try {
    quoteSwap(p0, liquidityL, naiveQty, feeBps);
  } catch {
    rawQuoteSwapThrew = true;
  }

  // Evaluate max cost reachable inside SAFE_PMAMM_Z_BOUND via real quoteSwap
  const maxQuote =
    maxCurveQty > 1e-12
      ? quoteSwap(p0, liquidityL, maxCurveQty, feeBps)
      : {
          nextPrice: p0,
          curveUsdc: 0,
          externalFeeUsdc: 0,
          traderCostUsdc: 0,
        };

  if (usdcBudget >= maxQuote.traderCostUsdc) {
    // Pool curve exhausted: remaining budget buys complete-set NO at asymptotic $1.00 + fee
    const remBudget = Math.max(0, usdcBudget - maxQuote.traderCostUsdc);
    const feeFactor = 1 + feeBps / 10_000;
    const extraNoQty = remBudget / feeFactor;
    const extraCurveUsdc = extraNoQty;
    const extraFeeUsdc = remBudget - extraCurveUsdc;
    const totalNoQty = maxCurveQty + extraNoQty;
    const avgPriceNo = totalNoQty > 0 ? usdcBudget / totalNoQty : 1;
    return {
      noQty: totalNoQty,
      nextPNo: maxQuote.nextPrice,
      nextPYes: 1 - maxQuote.nextPrice,
      usdcSpent: usdcBudget,
      curveUsdc: maxQuote.curveUsdc + extraCurveUsdc,
      externalFeeUsdc: maxQuote.externalFeeUsdc + extraFeeUsdc,
      avgPriceNo,
      slippagePct: ((avgPriceNo - p0) / p0) * 100,
      poolExhausted: true,
      rawQuoteSwapThrew,
    };
  }

  // Strictly monotone bisection calling REAL quoteSwap
  let lo = 0;
  let hi = maxCurveQty;
  for (let i = 0; i < 48; i++) {
    const mid = 0.5 * (lo + hi);
    const q = quoteSwap(p0, liquidityL, mid, feeBps);
    if (q.traderCostUsdc <= usdcBudget) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const finalQ = quoteSwap(p0, liquidityL, lo, feeBps);
  const avgPriceNo = lo > 0 ? finalQ.traderCostUsdc / lo : p0;
  return {
    noQty: lo,
    nextPNo: finalQ.nextPrice,
    nextPYes: 1 - finalQ.nextPrice,
    usdcSpent: finalQ.traderCostUsdc,
    curveUsdc: finalQ.curveUsdc,
    externalFeeUsdc: finalQ.externalFeeUsdc,
    avgPriceNo,
    slippagePct: ((avgPriceNo - p0) / p0) * 100,
    poolExhausted: false,
    rawQuoteSwapThrew,
  };
}

/**
 * Exact 0-bps direct YES <-> NO swap along the Gaussian pm-AMM invariant using REAL `reserves`, `Phi`, `invPhi`.
 * Moves z_YES by `deltaZ`:
 * - `deltaZ < 0`: trader deposits YES (`deltaYesIn > 0`) and receives NO (`deltaNoOut > 0`) — pushes pNo UP!
 * - `deltaZ > 0`: trader deposits NO (`deltaNoIn > 0`) and receives YES (`deltaYesOut > 0`) — pushes pNo DOWN!
 */
export function quoteZeroFeeYesNoSwapByDeltaZ(
  pNoStart: number,
  liquidityL: number,
  deltaZNo: number,
): {
  nextPNo: number;
  yesDeltaFromTrader: number; // >0 means trader pays YES in; <0 means trader receives YES out
  noDeltaToTrader: number; // >0 means trader receives NO out; <0 means trader pays NO in
} {
  const pNo0 = clamp(pNoStart, 1e-6, 1 - 1e-6);
  const pYes0 = 1 - pNo0;
  const zNo0 = invPhi(pNo0);
  const zNo1 = clamp(zNo0 + deltaZNo, -SAFE_PMAMM_Z_BOUND, SAFE_PMAMM_Z_BOUND);
  const pNo1 = clamp(Phi(zNo1), 1e-12, 1 - 1e-12);
  const pYes1 = 1 - pNo1;

  const r0 = reserves(pYes0, liquidityL);
  const r1 = reserves(pYes1, liquidityL);

  // When pNo increases (deltaZNo > 0), pYes decreases: pool gains YES, pool loses NO
  const yesDeltaFromTrader = r1.reserveYes - r0.reserveYes;
  const noDeltaToTrader = r0.reserveNo - r1.reserveNo;

  return {
    nextPNo: pNo1,
    yesDeltaFromTrader,
    noDeltaToTrader,
  };
}

/**
 * Given `noQtyIn` NO tokens deposited back into the pool at 0 bps (`NO -> YES`),
 * solves via bisection for the exact `deltaZNo < 0` that returns `noQtyIn` to the pool's NO reserve,
 * and returns the exact YES tokens received by the trader!
 */
export function quoteZeroFeeNoToYesExactIn(
  pNoStart: number,
  liquidityL: number,
  noQtyIn: number,
): {
  nextPNo: number;
  yesOut: number;
  noConsumed: number;
} {
  const pNo0 = clamp(pNoStart, 1e-6, 1 - 1e-6);
  const zNo0 = invPhi(pNo0);
  const maxStepDown = zNo0 - -SAFE_PMAMM_Z_BOUND;
  if (noQtyIn <= 1e-12 || maxStepDown <= 1e-12) {
    return { nextPNo: pNo0, yesOut: 0, noConsumed: 0 };
  }

  let lo = 0;
  let hi = maxStepDown;
  for (let i = 0; i < 48; i++) {
    const mid = 0.5 * (lo + hi);
    const q = quoteZeroFeeYesNoSwapByDeltaZ(pNo0, liquidityL, -mid);
    // noDeltaToTrader is negative; -noDeltaToTrader is NO deposited into pool
    if (-q.noDeltaToTrader <= noQtyIn) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const finalQ = quoteZeroFeeYesNoSwapByDeltaZ(pNo0, liquidityL, -lo);
  return {
    nextPNo: finalQ.nextPNo,
    yesOut: Math.max(0, -finalQ.yesDeltaFromTrader),
    noConsumed: Math.max(0, -finalQ.noDeltaToTrader),
  };
}

/** Convenience wrapper returning pm-AMM pool value (USD) at (p, L). */
export function pmAmmPoolUsd(p: number, L: number): number {
  return poolValue(clamp(p, 1e-6, 1 - 1e-6), L);
}

export { phi };
