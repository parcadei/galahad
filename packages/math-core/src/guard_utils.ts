/**
 * Shared internal validation, deterministic hashing, and Black-Scholes binary
 * helpers for `cartel_defenses.ts` and `blindspot_guards.ts` (`@galahad/math-core`).
 *
 * HARD INVARIANTS:
 *   - Pure, deterministic, side-effect-free (zero `Math.random()`, zero `any`).
 *   - Every numerical constant cites its primary source.
 */

import { finite, nonnegative, probability } from "./domain.js";
import { Phi } from "./pmamm.js";

// ---------------------------------------------------------------------------
// Shared Guard Constants (Long & Short Symmetry)
// ---------------------------------------------------------------------------

/** Minimax uniform trigger band bounds as fraction of liquidation distance (`§1.2`, Osborne–Rubinstein p. 53). */
export const DEFAULT_MINIMAX_MIN_FRAC = 0.28;
export const DEFAULT_MINIMAX_MAX_FRAC = 0.52;
/** Dual-oracle anti-spoof relative divergence ceiling (`50 bps`, `§1.2`). */
export const DEFAULT_MAX_ORACLE_DIVERGENCE_RATIO = 0.005;
/** Strict interior probability clamp for Clayton copula & Black-Scholes binary pricing (`§3.1`). */
export const PROB_INTERIOR_EPS = 1e-9;
/** Default Phoenix SOL-PERP maintenance margin ratio (`LIVE_PHOENIX_MMR = 0.02`, `§0`). */
export const DEFAULT_PHOENIX_MMR = 0.02;
/** Default `evolved_champion` OTM `$PREDICT` Shield ladder parameters (`§0` & `§4.2`). */
export const DEFAULT_SHIELD_COVERAGE_RATIO = 0.49;
export const DEFAULT_CENTER_STRIKE_FRAC_OF_LIQ = 1.32;
export const DEFAULT_SPLIT_SPREAD_PCT = 0.015;
export const DEFAULT_SOL_SIGMA_ANNUAL = 0.82;
export const DEFAULT_POOL_LIQUIDITY_L = 50_000;
export const DEFAULT_PREDICT_FEE_BPS = 200;
/** Max slippage bps passed into `checkShieldPoolGuardrail` for USDC Shield rails (`50 bps`, Lean Thm 5). */
export const SHIELD_USDC_MAX_SLIPPAGE_BPS = 50;
/** Headroom anchoring fraction preserving `P_esc(t)` separation from `P_liq(t)` under funding drift (`§5.2`). */
export const FUNDING_ESCAPE_ANCHOR_HEADROOM_FRAC = 0.55;
/** Hours per year (`24 * 365`) for exact hourly-to-APR funding annualization (`§5.1`). */
export const HOURS_PER_YEAR = 8_760;
/** Sustained high-APR duration required before firing 50% deleverage (`3h`, `§5.2`). */
export const SUSTAINED_HIGH_APR_MIN_HOURS = 3;
/** Default funding-squeeze deleverage, unwind, and high-APR thresholds (`§5.2`). */
export const DEFAULT_DELEV_BLEED_PCT = 0.18;
export const DEFAULT_UNWIND_BLEED_PCT = 0.3;
export const DEFAULT_HIGH_APR_THRESHOLD = 1.2;

// ---------------------------------------------------------------------------
// Validation & Deterministic Hashing Helpers
// ---------------------------------------------------------------------------

export function positiveFinite(x: number, label: string): number {
  if (!(finite(x) > 0)) {
    throw new RangeError(`${label} must be a positive finite number`);
  }
  return x;
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function nonNegativeInt(x: number, label: string): number {
  if (!Number.isInteger(x) || x < 0) {
    throw new RangeError(`${label} must be a non-negative integer`);
  }
  return x;
}

export function positiveInt(x: number, label: string): number {
  if (!Number.isInteger(x) || x < 1) {
    throw new RangeError(`${label} must be an integer >= 1`);
  }
  return x;
}

export function minOneFinite(x: number, label: string): number {
  const v = finite(x);
  if (!(v >= 1)) {
    throw new RangeError(`${label} must be >= 1`);
  }
  return v;
}

export function validateMmr(raw?: number): number {
  const mmr = probability(raw ?? DEFAULT_PHOENIX_MMR);
  if (!(mmr < 1)) {
    throw new RangeError("mmr must be strictly less than 1");
  }
  return mmr;
}

export function validateFeeBps(raw?: number): number {
  const feeBps = nonnegative(raw ?? DEFAULT_PREDICT_FEE_BPS);
  if (!(feeBps < 10_000)) {
    throw new RangeError("feeBps must be strictly less than 10000");
  }
  return feeBps;
}

/**
 * Deterministic 32-bit FNV-1a hash (`0x811c9dc5` offset basis, `0x01000193` prime).
 * Used to derive private per-position `positionSaltHash` values from
 * `wallet + market + openSlot` without `Math.random()`.
 */
export function fnv1a32(input: string): number {
  if (typeof input !== "string" || input.length === 0) {
    throw new RangeError("fnv1a32 requires a non-empty string");
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Bijective 32-bit avalanche finalizer (MurmurHash3 `fmix32`).
 * Guarantees uniform spread over `[0, 2^32 - 1]` even for sequential integer salts,
 * while remaining strictly deterministic and 1-to-1 on uint32.
 */
export function mixUint32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function parseSaltUint32(salt: number | string, label: string): number {
  if (typeof salt === "string") {
    return fnv1a32(salt);
  }
  if (!Number.isInteger(salt) || salt < 0 || salt > 0xffffffff) {
    throw new RangeError(`${label} must be an unsigned 32-bit integer or non-empty string`);
  }
  return salt >>> 0;
}

/**
 * Exact Black-Scholes binary option fair price (`call`: `Phi(d2)`, `put`: `Phi(-d2)`),
 * where `d2 = (ln(S/K) - 0.5 * sigma^2 * tau) / (sigma * sqrt(tau))`,
 * clamped strictly to `(1e-9, 1 - 1e-9)`.
 */
export function digitalOptionFairPriceBs(
  spotPrice: number,
  strikePrice: number,
  sigmaAnnual: number,
  tauYears: number,
  kind: "call" | "put",
): number {
  const s = positiveFinite(spotPrice, "spotPrice");
  const k = positiveFinite(strikePrice, "strikePrice");
  const sigma = positiveFinite(sigmaAnnual, "sigmaAnnual");
  const tau = positiveFinite(tauYears, "tauYears");
  const volRootT = sigma * Math.sqrt(tau);
  const d2 = (Math.log(s / k) - 0.5 * sigma * sigma * tau) / volRootT;
  return clamp(Phi(kind === "call" ? d2 : -d2), PROB_INTERIOR_EPS, 1 - PROB_INTERIOR_EPS);
}
