/**
 * Galahad Big-Brain Cartel & Dark-Strategy Counter-Defenses (`@galahad/math-core`).
 *
 * Pure, deterministic, side-effect-free implementations of all 5 primary-source-verified
 * counter-defense modules derived in:
 *   `docs/research/galahad-dark-strategies-and-cartel-redteam - [07-12-26 - 20:50].md`
 *
 * Modules:
 *   1. Anti-Stop-Hunt Minimax Jitter & Cross-Asset Escape
 *      (`computeRandomizedEscapeBand`, `evaluateCrossAssetEscape`)
 *   2. BTC Lead-Lag & MM Quote-Pull Liquidity Haircut
 *      (`computeLeadLagLiquidityHaircut`)
 *   3. Clayton Copula Contagion & USDC Depeg Collateral Guard
 *      (`sampleClaytonConditional`, `evaluateCopulaContagionAndDepeg`)
 *   4. Anti-Pin Split-Strike Laddered OTM `$PREDICT` Shield
 *      (`buildLadderedOtmShield`)
 *   5. Dynamic Collateral-Anchored Funding-Rate Squeeze Guard
 *      (`evaluateFundingSqueezeGuard`)
 *
 * HARD INVARIANTS:
 *   - Zero `Math.random()`, zero `any`, zero silent `NaN`/`Infinity`.
 *   - Every numerical constant cites its primary source.
 *   - All inputs are explicitly validated; invalid domains throw `RangeError`.
 */

import { finite, interior, nonnegative, probability } from "./domain.js";
import {
  DEFAULT_CENTER_STRIKE_FRAC_OF_LIQ,
  DEFAULT_DELEV_BLEED_PCT,
  DEFAULT_HIGH_APR_THRESHOLD,
  DEFAULT_MAX_ORACLE_DIVERGENCE_RATIO,
  DEFAULT_MINIMAX_MAX_FRAC,
  DEFAULT_MINIMAX_MIN_FRAC,
  DEFAULT_POOL_LIQUIDITY_L,
  DEFAULT_SHIELD_COVERAGE_RATIO,
  DEFAULT_SOL_SIGMA_ANNUAL,
  DEFAULT_SPLIT_SPREAD_PCT,
  DEFAULT_UNWIND_BLEED_PCT,
  FUNDING_ESCAPE_ANCHOR_HEADROOM_FRAC,
  HOURS_PER_YEAR,
  PROB_INTERIOR_EPS,
  SHIELD_USDC_MAX_SLIPPAGE_BPS,
  SUSTAINED_HIGH_APR_MIN_HOURS,
  clamp,
  digitalOptionFairPriceBs,
  fnv1a32,
  minOneFinite,
  mixUint32,
  nonNegativeInt,
  parseSaltUint32,
  positiveFinite,
  positiveInt,
  validateFeeBps,
  validateMmr,
} from "./guard_utils.js";
import {
  checkShieldPoolGuardrail,
  quoteSwap,
  type ShieldPoolGuardrailResult,
} from "./pmamm.js";

export { fnv1a32 };

export type CartelDefenseSide = "long" | "short";
export type ShieldSwapDirection = "usdcToNo" | "usdcToYes";

function validateSide(raw?: CartelDefenseSide): CartelDefenseSide {
  const side = raw ?? "long";
  if (side !== "long" && side !== "short") {
    throw new RangeError('side must be "long" or "short"');
  }
  return side;
}

/**
 * Exact perpetual liquidation price matching `sigmoid.ts` (`solveExitWidth`,
 * `fundingAdjustedStrike`) and `blindspot_guards.ts` (`evaluateSymmetricShortDefense`):
 *   - Long:  `max(0, (sizeSol * entryPrice - collateralUsd) / (sizeSol * (1 - mmr)))`
 *   - Short: `max(0, (sizeSol * entryPrice + collateralUsd) / (sizeSol * (1 + mmr)))`
 *            (`= entryPrice * (1 + 1/L) / (1 + mmr)` when `collateralUsd = sizeSol * entryPrice / L`).
 */
function computePerpLiqPrice(
  sizeSol: number,
  entryPrice: number,
  collateralUsd: number,
  mmr: number,
  side: CartelDefenseSide,
): number {
  if (side === "long") {
    return Math.max(0, (sizeSol * entryPrice - collateralUsd) / (sizeSol * (1 - mmr)));
  }
  return Math.max(0, (sizeSol * entryPrice + collateralUsd) / (sizeSol * (1 + mmr)));
}

// ---------------------------------------------------------------------------
// Module-Specific Constants (Every Magic Number Cited)
// ---------------------------------------------------------------------------

/** Systemic BTC 2s return cascade trigger (`-60 bps`, `§1.2` & `§7.2`). */
const DEFAULT_BTC_CASCADE_THRESHOLD = -0.006;
/** Systemic SOL 5s velocity cascade trigger (`-1.5%`, `§1.2`). */
const DEFAULT_SOL_VELOCITY_THRESHOLD_PCT = -1.5;
/** Dwell persistence slots (`2 x 400ms = 800ms`) for localized wicks (`arXiv:2606.03548` Müller et al.). */
const DEFAULT_DWELL_SLOTS_REQUIRED = 2;
/** Localized-dip 3-slice TWAP weights (`[40%, 35%, 25%]`, `§1.2` & `§7.2`). */
const LOCALIZED_TWAP_SLICES: readonly number[] = Object.freeze([0.4, 0.35, 0.25]);
/** Recovery abort multiplier (`+40 bps` above trigger) to stop remaining TWAP slices on whipsaw snap-back. */
const DEFAULT_TWAP_ABORT_RECOVERY_MULT = 1.004;

/** Base Phoenix L2 bid retention before lead-lag shock (`§2.2`, Cont–Kukanov–Stoikov 2014). */
const DEFAULT_BASE_DEPTH_RETENTION = 0.65;
/** Floor depth retention during extreme 92% quote-pull (`§2.2`, `arXiv:2604.21993` Xu et al.). */
const DEFAULT_MIN_DEPTH_RETENTION = 0.08;
/** BTC 2s shock deadzone (`25 bps`, `§2.2`). */
const DEFAULT_BTC_SHOCK_DEADZONE = 0.0025;
/** Exponential sensitivity to excess negative BTC 2s impulse (`§2.2`, yields `0.35x` at `-1.0%` BTC). */
const DEFAULT_BTC_SENSITIVITY = 140;
/** Crumbling-quote cancellation weight (`§2.2`, `arXiv:2604.21993`). */
const DEFAULT_CANCEL_WEIGHT = 0.6;
/** Effective depth retention threshold triggering pre-emptive deleverage (`§2.2`). */
const DEFAULT_PREEMPTIVE_THRESHOLD = 0.3;
/** Minimum pre-emptive trim fraction at threshold (`35%`, scaling to `100%` at `minRetention`, `§2.2`). */
const PREEMPTIVE_TRIM_MIN_FRAC = 0.35;

/** Emergency USDC collateral depeg unwind trigger (`-150 bps`, ahead of `arXiv:2601.18991` breakdown). */
const USDC_EMERGENCY_DEPEG_THRESHOLD = 0.985;
/** Lower clamp on USDC price when computing Shield notional gross-up factor. */
const USDC_GROSS_UP_PRICE_FLOOR = 0.5;
/** Factor-Kelly base cash floor (`5%`, `kelly.ts`) and contagion adder (`+30%` at `lambda_L = 1`, `§3.2`). */
const KELLY_BASE_CASH_FLOOR = 0.05;
const KELLY_CONTAGION_CASH_ADDER = 0.3;
/** Contagion regime triggers (`lambda_L >= 0.80` or annualized SOL vol `>= 110%`, `§3.2`). */
const CONTAGION_LAMBDA_THRESHOLD = 0.8;
const CONTAGION_ANNUAL_VOL_THRESHOLD = 1.1;
/** Maximum sleeve leverage under systemic contagion (`<= 6x`, `§3.2`). */
const CONTAGION_MAX_LEVERAGE = 6;

/** Default horizon in days for `$PREDICT` Shield ladder (`7d`, `§0` & `§4.2`). */
const DEFAULT_HORIZON_DAYS = 7;
/** Anti-starvation gate: max ratio of live pm-AMM NO price to Black-Scholes fair price (`§4.2`, `arXiv:2611.41626`). */
const DEFAULT_MAX_FAIR_PRICE_MULTIPLE = 1.45;
/** Thin-pool order-to-L cap matching `pmamm.ts` `checkShieldPoolGuardrail` (`0.01`). */
const DEFAULT_MAX_ORDER_TO_L_RATIO = 0.01;
/** De-leveraged perp fallback cap when `$PREDICT` pools are starved (`5x`, `§4.2`). */
const STARVATION_FALLBACK_MAX_LEVERAGE = 5;

// ---------------------------------------------------------------------------
// Module 1: Anti-Stop-Hunt Minimax Jitter & Cross-Asset Escape
// ---------------------------------------------------------------------------

export interface RandomizedEscapeBandInput {
  entryPrice: number;
  liqPrice: number;
  /** Private 32-bit FNV-1a / uint32 hash (or non-empty salt string) derived from wallet+market+openSlot. */
  positionSaltHash: number | string;
  /** Lower bound of minimax trigger band as fraction of liquidation distance `|entryPrice - liqPrice|` (default `0.28`). */
  minFrac?: number;
  /** Upper bound of minimax trigger band as fraction of liquidation distance `|entryPrice - liqPrice|` (default `0.52`). */
  maxFrac?: number;
  /** Position direction: `"long"` (downside band below entry, default) or `"short"` (upside band above entry). */
  side?: CartelDefenseSide;
}

export interface RandomizedEscapeBandResult {
  triggerFracOfLiq: number;
  triggerPrice: number;
  bandMinPrice: number;
  bandMaxPrice: number;
}

/**
 * Module 1A — Minimax Mixed-Strategy Jittered Escape Band.
 *
 * Defeats coordinated whale stop-hunting (D1) by eliminating the publicly inferable
 * deterministic stop cluster and spreading trigger hazard continuously over
 * `[minFrac, maxFrac]` of liquidation distance using a private per-position uint32 hash.
 *
 * Primary Sources:
 *   - Osborne & Rubinstein, *A Course in Game Theory*, p. 53 (minimax mixed strategies)
 *   - Mas-Colell, Whinston & Green, *Microeconomic Theory*, Def. 7.E.1, p. 243
 *   - Brunnermeier & Pedersen (2005), *JF* 60(4), 1825–1863 (predatory trading)
 *   - Taleb, *Dynamic Hedging*, p. 212 ("mined markets" / stop-loss cleanup)
 *   - `FALSIFIES` guardrail: analytical minimax randomization instead of slow online bandits
 *     (`AGY-h100-r2-t2-3-blackwell-hedge-anchor-live`, `T < 2M` sample floor).
 */
export function computeRandomizedEscapeBand(
  input: RandomizedEscapeBandInput,
): RandomizedEscapeBandResult {
  const side = validateSide(input.side);
  const entryPrice = positiveFinite(input.entryPrice, "entryPrice");
  const liqPrice = positiveFinite(input.liqPrice, "liqPrice");
  if (side === "long" && !(liqPrice < entryPrice)) {
    throw new RangeError("liqPrice must be strictly less than entryPrice for long escape band");
  }
  if (side === "short" && !(liqPrice > entryPrice)) {
    throw new RangeError("liqPrice must be strictly greater than entryPrice for short escape band");
  }

  const minFrac = interior(input.minFrac ?? DEFAULT_MINIMAX_MIN_FRAC);
  const maxFrac = interior(input.maxFrac ?? DEFAULT_MINIMAX_MAX_FRAC);
  if (!(minFrac <= maxFrac)) {
    throw new RangeError("minFrac must be <= maxFrac");
  }

  const saltUint32 = parseSaltUint32(input.positionSaltHash, "positionSaltHash");

  const uniform01 = mixUint32(saltUint32) / 0xffffffff;
  const triggerFracOfLiq = minFrac + uniform01 * (maxFrac - minFrac);

  if (side === "long") {
    const liqSpan = entryPrice - liqPrice;
    // Higher fraction of liq distance -> lower price (closer to liqPrice).
    const triggerPrice = entryPrice - triggerFracOfLiq * liqSpan;
    const bandMinPrice = entryPrice - maxFrac * liqSpan;
    const bandMaxPrice = entryPrice - minFrac * liqSpan;

    return {
      triggerFracOfLiq,
      triggerPrice,
      bandMinPrice,
      bandMaxPrice,
    };
  }

  const liqSpan = liqPrice - entryPrice;
  // Short upside escape band lies strictly above entry toward shortLiqPrice:
  // entryPrice < bandMinPrice <= triggerPrice <= bandMaxPrice < liqPrice.
  const triggerPrice = entryPrice + triggerFracOfLiq * liqSpan;
  const bandMinPrice = entryPrice + minFrac * liqSpan;
  const bandMaxPrice = entryPrice + maxFrac * liqSpan;

  return {
    triggerFracOfLiq,
    triggerPrice,
    bandMinPrice,
    bandMaxPrice,
  };
}

export interface CrossAssetEscapeInput {
  /** Local execution venue (Phoenix) SOL mark/spot price in USD. */
  spotSol: number;
  /** Position entry price in USD. */
  entryPrice: number;
  /** Active escape trigger price in USD (from `computeRandomizedEscapeBand` or `evaluateFundingSqueezeGuard`). */
  triggerPrice: number;
  /** Global cross-venue Pyth SOL/USD oracle price in USD. */
  pythSol: number;
  /** Trailing 2-second BTC return as decimal fraction (e.g. `-0.006` for long; `+0.006` for short). */
  btcReturn2s: number;
  /** Trailing 5-second SOL price velocity in percentage points (e.g. `-1.5` for long; `+1.5` for short). */
  solVelocity5sPct: number;
  /**
   * Count of consecutive 400ms slots breaching `triggerPrice`
   * (`spotSol <= triggerPrice` for `"long"`, `spotSol >= triggerPrice` for `"short"`).
   */
  consecutiveSlotsBelow: number;
  /** Systemic BTC 2s cascade threshold bypassing dwell (default `-0.006` for long; `+abs(threshold)` for short). */
  btcCascadeThreshold?: number;
  /** Systemic SOL 5s velocity threshold in % bypassing dwell (default `-1.5` for long; `+abs(threshold)` for short). */
  solVelocityThreshold?: number;
  /** Required consecutive breach slots for localized non-systemic moves (default `2` = `800ms`). */
  dwellSlotsRequired?: number;
  /** Max relative divergence `|spotSol - pythSol| / pythSol` for dual-oracle confirmation (default `0.005`). */
  maxOracleDivergenceRatio?: number;
  /** Recovery abort multiplier (`>= 1`, default `1.004`): long aborts above `trigger * mult`, short aborts below `trigger / mult`. */
  twapAbortRecoveryMult?: number;
  /**
   * Optional hard liquidation-safety boundary price; breach forces immediate `full_flatten`
   * (`spotSol <= hardSafetyFloorPrice` for `"long"`, `spotSol >= hardSafetyFloorPrice` for `"short"`).
   */
  hardSafetyFloorPrice?: number;
  /** Position direction: `"long"` (default) or `"short"`. */
  side?: CartelDefenseSide;
}

export type CrossAssetEscapeAction = "hold" | "sliced_twap" | "full_flatten";

export interface CrossAssetEscapeResult {
  action: CrossAssetEscapeAction;
  slices: readonly number[];
  abortRecoveryPrice: number;
  dualOracleConfirmed: boolean;
  oracleDivergenceRatio: number;
  systemicCascade: boolean;
  dwellSatisfied: boolean;
  bypassedDwell: boolean;
  reason: string;
}

/**
 * Module 1B — Dual-Oracle Anti-Spoof & Cross-Asset Systemic Cascade Escape Router.
 *
 * Enforces dual-oracle confirmation (`|spotSol - pythSol| / pythSol <= 0.005` OR both
 * below `triggerPrice`) plus a 2-slot (`800ms`) dwell persistence gate for localized
 * single-venue wicks (`arXiv:2606.03548`), while immediately bypassing dwell for a
 * `100%` Reduce-Only `full_flatten` whenever a genuine systemic BTC/SOL cascade fires.
 * Confirmed slow localized breaches route to a 3-slice TWAP (`[0.40, 0.35, 0.25]`) that
 * aborts remaining slices if spot recovers above `triggerPrice * 1.004`.
 *
 * Primary Sources:
 *   - Müller, Moumeni & Messaoudi (`arXiv:2606.03548`, Jun 2026) — dwell-time manipulation cost
 *   - Brunnermeier & Pedersen (2005); Carlin, Lobo & Viswanathan (2007) — predatory stop runs
 *   - `docs/research/galahad-dark-strategies-and-cartel-redteam - [07-12-26 - 20:50].md` §1.2 & §7.2
 */
export function evaluateCrossAssetEscape(
  input: CrossAssetEscapeInput,
): CrossAssetEscapeResult {
  const side = validateSide(input.side);
  const spotSol = positiveFinite(input.spotSol, "spotSol");
  positiveFinite(input.entryPrice, "entryPrice");
  const triggerPrice = positiveFinite(input.triggerPrice, "triggerPrice");
  const pythSol = positiveFinite(input.pythSol, "pythSol");
  const btcReturn2s = finite(input.btcReturn2s);
  const solVelocity5sPct = finite(input.solVelocity5sPct);

  const consecutiveSlotsBelow = nonNegativeInt(input.consecutiveSlotsBelow, "consecutiveSlotsBelow");

  const rawBtcCascadeThreshold = finite(
    input.btcCascadeThreshold ??
      (side === "long" ? DEFAULT_BTC_CASCADE_THRESHOLD : Math.abs(DEFAULT_BTC_CASCADE_THRESHOLD)),
  );
  if (side === "long" && rawBtcCascadeThreshold > 0) {
    throw new RangeError("btcCascadeThreshold must be <= 0");
  }
  const btcCascadeThreshold =
    side === "long" ? rawBtcCascadeThreshold : Math.abs(rawBtcCascadeThreshold);

  const rawSolVelocityThreshold = finite(
    input.solVelocityThreshold ??
      (side === "long"
        ? DEFAULT_SOL_VELOCITY_THRESHOLD_PCT
        : Math.abs(DEFAULT_SOL_VELOCITY_THRESHOLD_PCT)),
  );
  if (side === "long" && rawSolVelocityThreshold > 0) {
    throw new RangeError("solVelocityThreshold must be <= 0");
  }
  const solVelocityThreshold =
    side === "long" ? rawSolVelocityThreshold : Math.abs(rawSolVelocityThreshold);

  const dwellSlotsRequired = positiveInt(input.dwellSlotsRequired ?? DEFAULT_DWELL_SLOTS_REQUIRED, "dwellSlotsRequired");
  const maxOracleDivergenceRatio = probability(input.maxOracleDivergenceRatio ?? DEFAULT_MAX_ORACLE_DIVERGENCE_RATIO);
  const twapAbortRecoveryMult = minOneFinite(input.twapAbortRecoveryMult ?? DEFAULT_TWAP_ABORT_RECOVERY_MULT, "twapAbortRecoveryMult");

  const hardSafetyFloorPrice = input.hardSafetyFloorPrice === undefined
    ? undefined
    : positiveFinite(input.hardSafetyFloorPrice, "hardSafetyFloorPrice");

  const oracleDivergenceRatio = Math.abs(spotSol - pythSol) / pythSol;
  const priceBreached = side === "long" ? spotSol <= triggerPrice : spotSol >= triggerPrice;
  const pythBreached = side === "long" ? pythSol <= triggerPrice : pythSol >= triggerPrice;
  const dualOracleConfirmed =
    oracleDivergenceRatio <= maxOracleDivergenceRatio ||
    (priceBreached && pythBreached);
  const systemicCascade =
    side === "long"
      ? btcReturn2s <= btcCascadeThreshold || solVelocity5sPct <= solVelocityThreshold
      : btcReturn2s >= btcCascadeThreshold || solVelocity5sPct >= solVelocityThreshold;
  const dwellSatisfied = consecutiveSlotsBelow >= dwellSlotsRequired;
  const abortRecoveryPrice =
    side === "long"
      ? triggerPrice * twapAbortRecoveryMult
      : triggerPrice / twapAbortRecoveryMult;

  const outcome = (
    action: CrossAssetEscapeAction,
    slices: readonly number[],
    reason: string,
    bypassedDwell = false,
  ): CrossAssetEscapeResult => ({
    action,
    slices,
    abortRecoveryPrice,
    dualOracleConfirmed,
    oracleDivergenceRatio,
    systemicCascade,
    dwellSatisfied,
    bypassedDwell,
    reason,
  });

  const hardSafetyBreached =
    hardSafetyFloorPrice !== undefined &&
    (side === "long" ? spotSol <= hardSafetyFloorPrice : spotSol >= hardSafetyFloorPrice);
  if (hardSafetyBreached) {
    return outcome(
      "full_flatten",
      [1],
      side === "long" ? "hard_safety_floor_breach" : "hard_safety_ceiling_breach",
      !dwellSatisfied,
    );
  }
  if (!priceBreached) {
    return outcome("hold", [], side === "long" ? "spot_above_trigger" : "spot_below_trigger");
  }
  if (systemicCascade) return outcome("full_flatten", [1], "systemic_cross_asset_cascade", !dwellSatisfied);
  if (!dualOracleConfirmed) return outcome("hold", [], "unconfirmed_single_venue_spoof_wick");
  if (!dwellSatisfied) return outcome("hold", [], "awaiting_dwell_slot_confirmation");
  return outcome("sliced_twap", [...LOCALIZED_TWAP_SLICES], "confirmed_localized_breach_sliced_twap");
}

// ---------------------------------------------------------------------------
// Module 2: BTC Lead-Lag & MM Quote-Pull Liquidity Haircut
// ---------------------------------------------------------------------------

export interface LeadLagLiquidityHaircutInput {
  /** Trailing 2-second BTC return as decimal fraction (e.g. `-0.012` for long crash; `+0.012` for short rally). */
  btcReturn2s: number;
  /** Observed fraction of resting liquidity canceled on the exit side (bids for long, asks for short; clamped to `[0, 1]`). */
  bookCancelRate: number;
  /** Baseline trusted depth retention in calm conditions (default `0.65`). */
  baseRetention?: number;
  /** Hard lower floor on effective depth retention (default `0.08`). */
  minRetention?: number;
  /** Adverse BTC return deadzone before exponential haircut engages (default `0.0025`). */
  btcShockDeadzone?: number;
  /** Exponential haircut sensitivity to excess adverse BTC impulse (default `140`). */
  btcSensitivity?: number;
  /** Linear haircut weight on clamped cancellation rate (default `0.60`). */
  cancelWeight?: number;
  /** Retention threshold at or below which pre-emptive deleveraging fires (default `0.30`). */
  preemptiveThreshold?: number;
  /** Position direction: `"long"` (default, bid erosion on BTC drops) or `"short"` (ask erosion on BTC rallies). */
  side?: CartelDefenseSide;
}

export interface LeadLagLiquidityHaircutResult {
  effectiveDepthRetention: number;
  impactMultiplierVsFullBook: number;
  shouldPreemptivelyDeleverage: boolean;
  recommendedPreemptiveTrimFrac: number;
  adverseMarkShockPct: number;
}

/**
 * Module 2 — BTC Lead-Lag & Crumbling-Quote Liquidity Haircut.
 *
 * Discounts visible Phoenix L2 bid depth ahead of synchronized MM-cartel / propAMM
 * cancel waves triggered by external CEX BTC impulses (`400ms–2000ms` lead-lag):
 *   `r_D^eff = max(minRetention, baseRetention * exp(-btcSensitivity * max(0, -btcReturn2s - btcShockDeadzone)) * (1 - cancelWeight * clamp(bookCancelRate, 0, 1)))`
 *
 * Primary Sources:
 *   - Cont, Kukanov & Stoikov (2014), *JFEC* 12(1), 47–88 (inverse-depth OFI price impact)
 *   - Xu et al. (`arXiv:2604.21993`, Apr 2026) — "When Quotes Crumble" transient LOB erosion
 *   - Solmaz, Heimbach & Milionis (`arXiv:2609.38056`, Sep 2026) — Solana propAMM CEX repricing
 *   - Brunnermeier & Pedersen (2009), *RFS* 22(6); Chen (`arXiv:2604.23315`, Apr 2026)
 */
export function computeLeadLagLiquidityHaircut(
  input: LeadLagLiquidityHaircutInput,
): LeadLagLiquidityHaircutResult {
  const side = validateSide(input.side);
  const btcReturn2s = finite(input.btcReturn2s);
  const clampedCancelRate = clamp(nonnegative(input.bookCancelRate), 0, 1);

  const baseRetention = positiveFinite(
    input.baseRetention ?? DEFAULT_BASE_DEPTH_RETENTION,
    "baseRetention",
  );
  if (baseRetention > 1) {
    throw new RangeError("baseRetention must be in (0, 1]");
  }

  const minRetention = positiveFinite(
    input.minRetention ?? DEFAULT_MIN_DEPTH_RETENTION,
    "minRetention",
  );
  if (minRetention > baseRetention) {
    throw new RangeError("minRetention must be <= baseRetention");
  }

  const btcShockDeadzone = nonnegative(
    input.btcShockDeadzone ?? DEFAULT_BTC_SHOCK_DEADZONE,
  );
  const btcSensitivity = nonnegative(
    input.btcSensitivity ?? DEFAULT_BTC_SENSITIVITY,
  );
  const cancelWeight = probability(input.cancelWeight ?? DEFAULT_CANCEL_WEIGHT);
  const preemptiveThreshold = probability(
    input.preemptiveThreshold ?? DEFAULT_PREEMPTIVE_THRESHOLD,
  );

  // Adverse BTC shock: negative BTC crash erodes long bids; positive BTC rally erodes short asks.
  const adverseBtcMove = side === "long" ? -btcReturn2s : btcReturn2s;
  const excessBtcShock = Math.max(0, adverseBtcMove - btcShockDeadzone);
  const btcDecay = Math.exp(-btcSensitivity * excessBtcShock);
  const cancelRetention = 1 - cancelWeight * clampedCancelRate;

  const effectiveDepthRetention = Math.max(
    minRetention,
    Math.min(1, baseRetention * btcDecay * cancelRetention),
  );
  const impactMultiplierVsFullBook = 1 / effectiveDepthRetention;
  const shouldPreemptivelyDeleverage =
    effectiveDepthRetention <= preemptiveThreshold;

  let recommendedPreemptiveTrimFrac = 0;
  if (shouldPreemptivelyDeleverage) {
    const span = preemptiveThreshold - minRetention;
    const severity =
      span > 0
        ? clamp((preemptiveThreshold - effectiveDepthRetention) / span, 0, 1)
        : 1;
    recommendedPreemptiveTrimFrac =
      PREEMPTIVE_TRIM_MIN_FRAC + (1 - PREEMPTIVE_TRIM_MIN_FRAC) * severity;
  }

  const adverseMarkShockPct = Math.max(1.5, 1.8 * Math.max(0, adverseBtcMove) * 100);

  return {
    effectiveDepthRetention,
    impactMultiplierVsFullBook,
    shouldPreemptivelyDeleverage,
    recommendedPreemptiveTrimFrac,
    adverseMarkShockPct,
  };
}

// ---------------------------------------------------------------------------
// Module 3: Clayton Copula Contagion & USDC Depeg Collateral Guard
// ---------------------------------------------------------------------------

/**
 * Exact closed-form Clayton copula lower-tail dependence coefficient:
 * `lambda_L(theta) = 2^(-1 / theta)` for `theta > 0`.
 *
 * Primary Sources: Clayton (1978, *Biometrika*); Nelsen (2006); McNeil, Frey & Embrechts (2015).
 */
export function claytonLowerTailDependence(theta: number): number {
  const t = positiveFinite(theta, "theta");
  return Math.pow(2, -1 / t);
}

/**
 * Module 3A — Exact Closed-Form Conditional Inverse Sampler of the Clayton Copula.
 *
 * Given marginal uniform `u1` and independent uniform `v` with dependence parameter
 * `theta > 0`, returns:
 *   `u2 = (u1^(-theta) * (v^(-theta / (theta + 1)) - 1) + 1)^(-1 / theta)`
 * evaluated in overflow-safe log-space and strictly clamped to `[1e-9, 1 - 1e-9]`.
 *
 * Primary Sources:
 *   - Clayton (1978), *Biometrika* 65(1), 141–151
 *   - Nelsen (2006), *An Introduction to Copulas*, §4.2
 *   - Siburg (`arXiv:2610.35325`, Oct 2026) — Gaussian zero-tail-dependence failure
 */
export function sampleClaytonConditional(
  u1: number,
  v: number,
  theta: number,
): number {
  const cu1 = clamp(probability(u1), PROB_INTERIOR_EPS, 1 - PROB_INTERIOR_EPS);
  const cv = clamp(probability(v), PROB_INTERIOR_EPS, 1 - PROB_INTERIOR_EPS);
  const t = positiveFinite(theta, "theta");

  // Overflow-safe log-space evaluation:
  //   a = -t * ln(u1) > 0,  b = -(t / (t + 1)) * ln(v) > 0
  //   x = ln(e^a * (e^b - 1)) = a + ln(e^b - 1)
  //   u2 = exp(-(1 / t) * ln(e^x + 1))
  const a = -t * Math.log(cu1);
  const b = -(t / (t + 1)) * Math.log(cv);
  const logExpm1B =
    b <= 50 ? Math.log(Math.expm1(b)) : b + Math.log1p(-Math.exp(-b));
  const x = a + logExpm1B;
  const logOnePlusExpX =
    x > 0 ? x + Math.log1p(Math.exp(-x)) : Math.log1p(Math.exp(x));
  const rawU2 = Math.exp(-logOnePlusExpX / t);

  return clamp(finite(rawU2), PROB_INTERIOR_EPS, 1 - PROB_INTERIOR_EPS);
}

export interface CopulaContagionDepegInput {
  /** Nominal USDC collateral posted in USD-par terms. */
  collateralUsd: number;
  /** Perp position size in SOL. */
  sizeSol: number;
  /** Perp entry price in USD. */
  entryPrice: number;
  /** Current perp mark price in USD. */
  markPrice: number;
  /** Maintenance margin ratio (default `0.02`). */
  mmr?: number;
  /** Live Pyth USDC/USD price (e.g. `1.0` calm, `0.877` SVB depeg). */
  usdcPriceUsd: number;
  /** Live Pyth USDC/USD 1-sigma confidence interval in USD (default `0`). */
  usdcConfUsd?: number;
  /** Estimated lower-tail dependence coefficient `lambda_L in [0, 1]`. */
  estimatedTailDepLambdaL: number;
  /** Rolling annualized SOL volatility as decimal (e.g. `0.82` calm, `1.35` crisis). */
  rollingSolVolAnnual: number;
  /** Target calm-regime sleeve leverage (e.g. `13`). */
  baseLeverage: number;
  /** Position direction: `"long"` (default) or `"short"` (exact short liquidation & headroom geometry). */
  side?: CartelDefenseSide;
}

export interface CopulaContagionDepegResult {
  usdcHaircutFactor: number;
  effectiveCollateralUsd: number;
  nominalLiqPrice: number;
  effectiveLiqPrice: number;
  headroomLossPct: number;
  liqShiftPctOfMark: number;
  shieldGrossUpFactor: number;
  emergencyDepegUnwind: boolean;
  dynamicFactorKellyCashFloor: number;
  contagionLeverageCap: number;
  contagionRegimeTriggered: boolean;
}

/**
 * Module 3B — Cross-Market Lower-Tail Contagion & Stablecoin Depeg Collateral Guard.
 *
 * Applies a 2-sigma Pyth confidence haircut to USDC collateral (`M_eff`), computes
 * the exact shifted liquidation price and headroom loss, grosses up USDC-settled
 * `$PREDICT` Shield sizing (`1 / max(0.5, min(1, usdcPriceUsd))`), raises the
 * `optimizeFactorKelly` cash floor (`0.05 + 0.30 * lambda_L`), caps sleeve leverage
 * to `<= 6x` during tail contagion or vol spikes, and triggers emergency depeg unwind
 * whenever `usdcPriceUsd < 0.985`.
 *
 * Primary Sources:
 *   - Sankaewtong et al. (`arXiv:2606.07442`, Jun 2026) — SVB USDC `$0.877` depeg contagion
 *   - Li & Xu (`arXiv:2611.41377`, Nov 2026) — `$686.8M` DeFi oracle-par depeg losses
 *   - Mohanty & Krishnamachari (`arXiv:2601.18991`, May 2026) — nonlinear peg breakdown threshold
 *   - Chen et al. (`arXiv:2611.41694`, Nov 2026); Calafiore et al. (`arXiv:2611.10607`, Nov 2026)
 */
export function evaluateCopulaContagionAndDepeg(
  input: CopulaContagionDepegInput,
): CopulaContagionDepegResult {
  const side = validateSide(input.side);
  const collateralUsd = nonnegative(input.collateralUsd);
  const sizeSol = positiveFinite(input.sizeSol, "sizeSol");
  const entryPrice = positiveFinite(input.entryPrice, "entryPrice");
  const markPrice = positiveFinite(input.markPrice, "markPrice");

  const mmr = validateMmr(input.mmr);
  const usdcPriceUsd = positiveFinite(input.usdcPriceUsd, "usdcPriceUsd");
  const usdcConfUsd = nonnegative(input.usdcConfUsd ?? 0);

  const rawLambdaL = finite(input.estimatedTailDepLambdaL);
  if (rawLambdaL < -1e-12 || rawLambdaL > 1 + 1e-12) {
    throw new RangeError("estimatedTailDepLambdaL must be in [0, 1]");
  }
  const clampedLambdaL = clamp(rawLambdaL, 0, 1);

  const rollingSolVolAnnual = nonnegative(input.rollingSolVolAnnual);
  const baseLeverage = minOneFinite(input.baseLeverage, "baseLeverage");

  const usdcHaircutFactor = Math.min(1, Math.max(0, usdcPriceUsd - 2 * usdcConfUsd));
  const effectiveCollateralUsd = collateralUsd * usdcHaircutFactor;

  const nominalLiqPrice = computePerpLiqPrice(
    sizeSol,
    entryPrice,
    collateralUsd,
    mmr,
    side,
  );
  const effectiveLiqPrice = computePerpLiqPrice(
    sizeSol,
    entryPrice,
    effectiveCollateralUsd,
    mmr,
    side,
  );

  // Depeg shrinks headroom symmetrically: pulls long liq UP toward mark, pulls short liq DOWN toward mark.
  const nominalHeadroomUsd =
    side === "long"
      ? Math.max(0, markPrice - nominalLiqPrice)
      : Math.max(0, nominalLiqPrice - markPrice);
  const effectiveHeadroomUsd =
    side === "long"
      ? Math.max(0, markPrice - effectiveLiqPrice)
      : Math.max(0, effectiveLiqPrice - markPrice);
  const adverseLiqShiftUsd =
    side === "long"
      ? effectiveLiqPrice - nominalLiqPrice
      : nominalLiqPrice - effectiveLiqPrice;
  const headroomLossPct =
    nominalHeadroomUsd > 0
      ? clamp(
          ((nominalHeadroomUsd - effectiveHeadroomUsd) / nominalHeadroomUsd) * 100,
          0,
          100,
        )
      : adverseLiqShiftUsd > 0
        ? 100
        : 0;
  const liqShiftPctOfMark = (adverseLiqShiftUsd / markPrice) * 100;

  const shieldGrossUpFactor =
    1 / Math.max(USDC_GROSS_UP_PRICE_FLOOR, Math.min(1, usdcPriceUsd));
  const emergencyDepegUnwind = usdcPriceUsd < USDC_EMERGENCY_DEPEG_THRESHOLD;

  const dynamicFactorKellyCashFloor =
    KELLY_BASE_CASH_FLOOR + KELLY_CONTAGION_CASH_ADDER * clampedLambdaL;

  const contagionRegimeTriggered =
    clampedLambdaL >= CONTAGION_LAMBDA_THRESHOLD ||
    rollingSolVolAnnual >= CONTAGION_ANNUAL_VOL_THRESHOLD;
  const contagionLeverageCap = contagionRegimeTriggered
    ? Math.min(baseLeverage, CONTAGION_MAX_LEVERAGE)
    : baseLeverage;

  return {
    usdcHaircutFactor,
    effectiveCollateralUsd,
    nominalLiqPrice,
    effectiveLiqPrice,
    headroomLossPct,
    liqShiftPctOfMark,
    shieldGrossUpFactor,
    emergencyDepegUnwind,
    dynamicFactorKellyCashFloor,
    contagionLeverageCap,
    contagionRegimeTriggered,
  };
}

// ---------------------------------------------------------------------------
// Module 4: Anti-Pin Split-Strike Laddered OTM `$PREDICT` Shield
// ---------------------------------------------------------------------------

/**
 * Exact Black-Scholes binary put (`$PREDICT` NO paying `$1` iff `S_T <= K`) fair price:
 *   `p_NO = Phi(-d2)` where `d2 = (ln(S/K) - 0.5 * sigma^2 * tau) / (sigma * sqrt(tau))`.
 *
 * Uses `Phi` from `pmamm.ts` and clamps strictly to interior `(1e-9, 1 - 1e-9)`.
 */
export function digitalPutFairPriceBs(
  spotPrice: number,
  strikePrice: number,
  sigmaAnnual: number,
  tauYears: number,
): number {
  return digitalOptionFairPriceBs(spotPrice, strikePrice, sigmaAnnual, tauYears, "put");
}

export interface LadderedOtmShieldInput {
  spotPrice: number;
  liqPrice: number;
  collateralUsd: number;
  /** Fraction of collateral insured by the OTM Shield ladder (default `0.49`). */
  coverageRatio?: number;
  /** Center OTM strike offset as multiple of liquidation distance (default `1.32`). */
  centerStrikeFracOfLiq?: number;
  /** Symmetric relative split spread around `K_center` (default `0.015` => `K_center * (1 +/- 0.015)`). */
  splitSpreadPct?: number;
  /** Annualized SOL volatility for Black-Scholes fair binary pricing (default `0.82`). */
  sigmaAnnual?: number;
  /** Option horizon in days (default `7`). */
  horizonDays?: number;
  /** Per-pool Gaussian pm-AMM liquidity parameter `L` (default `50_000`). */
  poolLiquidityL?: number;
  /** `$PREDICT` USDC swap fee in bps (default `200`). */
  feeBps?: number;
  /** Optional observed live NO market prices `[pNo_K1, pNo_K2]` for starvation detection (`"long"`). */
  liveNoPrices?: readonly [number, number];
  /** Optional observed live YES market prices `[pYes_K1, pYes_K2]` for starvation detection (`"short"`). */
  liveYesPrices?: readonly [number, number];
  /** Max allowed `liveOptionPrice / fairBsPrice` before triggering starvation gate (default `1.45`). */
  maxFairPriceMultiple?: number;
  /** Max allowed `legOrderUsd / poolLiquidityL` matching `checkShieldPoolGuardrail` (default `0.01`). */
  maxOrderToLRatio?: number;
  /** Position direction: `"long"` (default, OTM NO floor ladder) or `"short"` (OTM YES ceiling ladder). */
  side?: CartelDefenseSide;
}

export interface ShieldLadderLeg {
  index: 0 | 1;
  direction: ShieldSwapDirection;
  strikePrice: number;
  weight: number;
  coverageShares: number;
  fairBsPrice: number;
  /** Live market price of the purchased shield token (`NO` for long, `YES` for short). */
  liveOptionPrice: number;
  /** Live NO price (`liveOptionPrice` for long, `1 - liveOptionPrice` for short). */
  liveNoPrice: number;
  /** Live YES price (`1 - liveOptionPrice` for long, `liveOptionPrice` for short). */
  liveYesPrice: number;
  fairPriceMultiple: number;
  costUsd: number;
  /** Post-swap price of the purchased shield token (`NO` for long, `YES` for short). */
  postSwapOptionPrice: number;
  /** Post-swap NO price (`postSwapOptionPrice` for long, `1 - postSwapOptionPrice` for short). */
  postSwapNoPrice: number;
  /** Post-swap YES price (`1 - postSwapOptionPrice` for long, `postSwapOptionPrice` for short). */
  postSwapYesPrice: number;
  orderToLRatio: number;
  starved: boolean;
  starvationReasons: string[];
  guardrail: ShieldPoolGuardrailResult;
}

export interface LadderedOtmShieldResult {
  side: CartelDefenseSide;
  direction: ShieldSwapDirection;
  centerStrikePrice: number;
  legs: [ShieldLadderLeg, ShieldLadderLeg];
  totalCoverageUsd: number;
  singleStrikeCostUsd: number;
  ladderedCostUsd: number;
  costSavingsUsd: number;
  costSavingsPct: number;
  pinRiskSmoothingWidthUsd: number;
  maxSingleStrikeCliffUsd: number;
  starvationTriggered: boolean;
  fallbackMaxLeverage: number | null;
}

/**
 * Module 4 — Anti-Pin 50/50 Split-Strike Laddered OTM `$PREDICT` Shield.
 *
 * Replaces the single binary strike discontinuity at `K_center` with two 50/50 OTM
 * legs straddling the liquidation corridor, priced using REAL `quoteSwap` and `Phi`
 * from `pmamm.ts`:
 *   - `"long"` (default): OTM `$PREDICT NO` floor ladder (`direction = "usdcToNo"`),
 *     `K_center = S * (1 - c * d_liq)`, `K_1 = K_center * (1 + s)`, `K_2 = K_center * (1 - s)`.
 *   - `"short"`: OTM `$PREDICT YES` ceiling ladder (`direction = "usdcToYes"`),
 *     `K_center = S * (1 + c * d_liq)`, `K_1 = K_center * (1 - s)`, `K_2 = K_center * (1 + s)`.
 *
 * Halves per-pool pm-AMM quadratic curve impact (cheaper than single-strike!), halves
 * binary expiration pin cliff, and enforces the Shield-Starvation Gate
 * (`liveOptionPrice / fairBsPrice > maxFairPriceMultiple` OR
 * `legOrderUsd / poolLiquidityL > maxOrderToLRatio` => `fallbackMaxLeverage = 5`).
 *
 * Primary Sources:
 *   - Taleb, *Dynamic Hedging*, Ch. 17, pp. 165–173 (binary pin risk & call-spread smoothing)
 *   - Avellaneda & Lipkin (2003), *QF* 3(6), 417–425 (dealer delta-hedging pinning force)
 *   - Li, Chaliasos & Xu (`arXiv:2611.41626`, Nov 2026) — rare-event prediction-market scarcity
 *   - `pmamm.ts` `quoteSwap` & `checkShieldPoolGuardrail` (Lean Theorem 5)
 */
export function buildLadderedOtmShield(
  input: LadderedOtmShieldInput,
): LadderedOtmShieldResult {
  const side = validateSide(input.side);
  const spotPrice = positiveFinite(input.spotPrice, "spotPrice");
  const liqPrice = positiveFinite(input.liqPrice, "liqPrice");
  if (side === "long" && !(liqPrice < spotPrice)) {
    throw new RangeError("liqPrice must be strictly less than spotPrice");
  }
  if (side === "short" && !(liqPrice > spotPrice)) {
    throw new RangeError("liqPrice must be strictly greater than spotPrice for short OTM shield");
  }
  const collateralUsd = positiveFinite(input.collateralUsd, "collateralUsd");
  const coverageRatio = positiveFinite(
    input.coverageRatio ?? DEFAULT_SHIELD_COVERAGE_RATIO,
    "coverageRatio",
  );
  const centerStrikeFracOfLiq = positiveFinite(
    input.centerStrikeFracOfLiq ?? DEFAULT_CENTER_STRIKE_FRAC_OF_LIQ,
    "centerStrikeFracOfLiq",
  );
  const splitSpreadPct = interior(input.splitSpreadPct ?? DEFAULT_SPLIT_SPREAD_PCT);
  const sigmaAnnual = positiveFinite(
    input.sigmaAnnual ?? DEFAULT_SOL_SIGMA_ANNUAL,
    "sigmaAnnual",
  );
  const horizonDays = positiveFinite(
    input.horizonDays ?? DEFAULT_HORIZON_DAYS,
    "horizonDays",
  );
  const poolLiquidityL = positiveFinite(
    input.poolLiquidityL ?? DEFAULT_POOL_LIQUIDITY_L,
    "poolLiquidityL",
  );
  const feeBps = validateFeeBps(input.feeBps);
  const maxFairPriceMultiple = minOneFinite(
    input.maxFairPriceMultiple ?? DEFAULT_MAX_FAIR_PRICE_MULTIPLE,
    "maxFairPriceMultiple",
  );
  const maxOrderToLRatio = positiveFinite(
    input.maxOrderToLRatio ?? DEFAULT_MAX_ORDER_TO_L_RATIO,
    "maxOrderToLRatio",
  );

  if (input.liveNoPrices !== undefined && input.liveYesPrices !== undefined) {
    throw new RangeError("Specify only one of liveNoPrices or liveYesPrices");
  }
  if (side === "long" && input.liveYesPrices !== undefined) {
    throw new RangeError('liveYesPrices is only valid for side "short"; use liveNoPrices for side "long"');
  }
  if (side === "short" && input.liveNoPrices !== undefined) {
    throw new RangeError('liveNoPrices is only valid for side "long"; use liveYesPrices for side "short"');
  }

  const livePrices = side === "long" ? input.liveNoPrices : input.liveYesPrices;
  const livePricesLabel = side === "long" ? "liveNoPrices" : "liveYesPrices";
  if (livePrices !== undefined) {
    if (livePrices.length !== 2) {
      throw new RangeError(`${livePricesLabel} must contain exactly 2 interior probabilities`);
    }
    interior(livePrices[0]);
    interior(livePrices[1]);
  }

  const direction: ShieldSwapDirection = side === "long" ? "usdcToNo" : "usdcToYes";
  const optionKind: "put" | "call" = side === "long" ? "put" : "call";

  let centerStrikePrice: number;
  let strikeK1: number;
  let strikeK2: number;
  if (side === "long") {
    const dLiq = (spotPrice - liqPrice) / spotPrice;
    centerStrikePrice = spotPrice * (1 - centerStrikeFracOfLiq * dLiq);
    if (!(centerStrikePrice > 0)) {
      throw new RangeError(
        "Computed centerStrikePrice must be positive (reduce centerStrikeFracOfLiq or raise liqPrice)",
      );
    }
    strikeK1 = centerStrikePrice * (1 + splitSpreadPct);
    strikeK2 = centerStrikePrice * (1 - splitSpreadPct);
  } else {
    const dLiq = (liqPrice - spotPrice) / spotPrice;
    centerStrikePrice = spotPrice * (1 + centerStrikeFracOfLiq * dLiq);
    // Leg 0 is closer to spot/liq (higher YES prob); Leg 1 is deeper OTM ceiling (lower YES prob).
    strikeK1 = centerStrikePrice * (1 - splitSpreadPct);
    strikeK2 = centerStrikePrice * (1 + splitSpreadPct);
  }

  const tauYears = horizonDays / 365;
  const totalCoverageUsd = collateralUsd * coverageRatio;

  const fairCenterOption = digitalOptionFairPriceBs(
    spotPrice,
    centerStrikePrice,
    sigmaAnnual,
    tauYears,
    optionKind,
  );
  const singleStartPrice = livePrices
    ? clamp(
        0.5 * (livePrices[0] + livePrices[1]),
        PROB_INTERIOR_EPS,
        1 - PROB_INTERIOR_EPS,
      )
    : fairCenterOption;
  const singleQuote = quoteSwap(
    singleStartPrice,
    poolLiquidityL,
    totalCoverageUsd,
    feeBps,
  );
  const singleStrikeCostUsd = singleQuote.traderCostUsdc;

  const strikes: readonly [number, number] = [strikeK1, strikeK2];
  const legShares = 0.5 * totalCoverageUsd;

  const builtLegs = strikes.map((strikePrice, idx) => {
    const legIndex = idx as 0 | 1;
    const fairBsPrice = digitalOptionFairPriceBs(
      spotPrice,
      strikePrice,
      sigmaAnnual,
      tauYears,
      optionKind,
    );
    const liveOptionPrice = livePrices ? livePrices[legIndex] : fairBsPrice;
    const quote = quoteSwap(liveOptionPrice, poolLiquidityL, legShares, feeBps);
    const costUsd = quote.traderCostUsdc;
    const fairPriceMultiple = liveOptionPrice / fairBsPrice;
    const orderToLRatio = costUsd / poolLiquidityL;

    const guardrail = checkShieldPoolGuardrail({
      orderUsd: costUsd,
      liquidityL: poolLiquidityL,
      feeBps,
      maxSlippageBps: SHIELD_USDC_MAX_SLIPPAGE_BPS,
      isYesNoRail: false,
      maxOrderToLRatio,
    });

    const starvationReasons: string[] = [];
    if (fairPriceMultiple > maxFairPriceMultiple) {
      starvationReasons.push(
        side === "long"
          ? "live_no_price_exceeds_fair_bs_multiple"
          : "live_yes_price_exceeds_fair_bs_multiple",
      );
    }
    if (orderToLRatio > maxOrderToLRatio) {
      starvationReasons.push("leg_order_to_L_ratio_exceeds_limit");
    }

    const liveNoPrice = side === "long" ? liveOptionPrice : 1 - liveOptionPrice;
    const liveYesPrice = side === "short" ? liveOptionPrice : 1 - liveOptionPrice;
    const postSwapOptionPrice = quote.nextPrice;
    const postSwapNoPrice = side === "long" ? quote.nextPrice : 1 - quote.nextPrice;
    const postSwapYesPrice = side === "short" ? quote.nextPrice : 1 - quote.nextPrice;

    return {
      index: legIndex,
      direction,
      strikePrice,
      weight: 0.5,
      coverageShares: legShares,
      fairBsPrice,
      liveOptionPrice,
      liveNoPrice,
      liveYesPrice,
      fairPriceMultiple,
      costUsd,
      postSwapOptionPrice,
      postSwapNoPrice,
      postSwapYesPrice,
      orderToLRatio,
      starved: starvationReasons.length > 0,
      starvationReasons,
      guardrail,
    };
  }) as [ShieldLadderLeg, ShieldLadderLeg];

  const ladderedCostUsd = builtLegs[0].costUsd + builtLegs[1].costUsd;
  const costSavingsUsd = singleStrikeCostUsd - ladderedCostUsd;
  const costSavingsPct =
    singleStrikeCostUsd > 0 ? (costSavingsUsd / singleStrikeCostUsd) * 100 : 0;
  const pinRiskSmoothingWidthUsd = Math.abs(strikeK1 - strikeK2);
  const maxSingleStrikeCliffUsd = legShares;
  const starvationTriggered = builtLegs[0].starved || builtLegs[1].starved;
  const fallbackMaxLeverage = starvationTriggered
    ? STARVATION_FALLBACK_MAX_LEVERAGE
    : null;

  return {
    side,
    direction,
    centerStrikePrice,
    legs: builtLegs,
    totalCoverageUsd,
    singleStrikeCostUsd,
    ladderedCostUsd,
    costSavingsUsd,
    costSavingsPct,
    pinRiskSmoothingWidthUsd,
    maxSingleStrikeCliffUsd,
    starvationTriggered,
    fallbackMaxLeverage,
  };
}

// ---------------------------------------------------------------------------
// Module 5: Dynamic Collateral-Anchored Funding-Rate Squeeze Guard
// ---------------------------------------------------------------------------

export interface FundingSqueezeGuardInput {
  entryPrice: number;
  initialLiqPrice: number;
  baseEscapePrice: number;
  collateralUsd: number;
  sizeSol: number;
  /**
   * Live hourly funding rate as decimal fraction (standard perp sign convention:
   * positive => longs pay shorts; negative => shorts pay longs).
   */
  currentHourlyFundingRate: number;
  /** Elapsed holding duration in hours. */
  hoursHeld: number;
  /** Remaining hours until paired Shield / position horizon expiry. */
  hoursToExpiry: number;
  /** Consecutive hours where adverse annualized funding exceeded `highAprThreshold` (default `0`). */
  sustainedHighAprHours?: number;
  /** Cumulative/projected funding bleed fraction triggering `deleverage_50` (default `0.18`). */
  delevBleedPct?: number;
  /** Cumulative/projected funding bleed fraction triggering `unwind_100` (default `0.30`). */
  unwindBleedPct?: number;
  /** Annualized adverse funding APR decimal threshold for sustained squeeze detection (default `1.20` = `120%` APR). */
  highAprThreshold?: number;
  /** Maintenance margin ratio (default `0.02`). */
  mmr?: number;
  /** Position direction: `"long"` (default, pays positive funding) or `"short"` (pays negative funding). */
  side?: CartelDefenseSide;
}

export type FundingSqueezeAction = "ok" | "deleverage_50" | "unwind_100";

export interface FundingSqueezeGuardResult {
  accruedFundingUsd: number;
  remainingProjectedFundingUsd: number;
  accruedBleedPct: number;
  projectedTotalBleedPct: number;
  liveLiqPrice: number;
  anchoredEscapePrice: number;
  annualizedFundingApr: number;
  action: FundingSqueezeAction;
  reason: string;
}

/**
 * Module 5 — Dynamic Collateral-Anchored Funding-Rate Squeeze Guard.
 *
 * Tracks realized and projected perpetual funding bleed, computes live drifted
 * `liveLiqPrice(t)`, and dynamically raises:
 *   `anchoredEscapePrice(t) = max(baseEscapePrice, liveLiqPrice(t) + 0.55 * (entryPrice - initialLiqPrice))`
 * so a `20x–30x` funding-rate squeeze can NEVER collide `P_liq(t)` through `P_esc`.
 *
 * Primary Sources:
 *   - Ackerer, Hugonnier & Jermann (2024); He et al. (2022) — perpetual funding mechanics
 *   - Marsh (`arXiv:2607.13832`, Jul 2026) — self-authored funding-rate distortion
 *   - Zeng & Liu (`arXiv:2607.11888`, Apr 2026) — perp PnL & funding exposure decomposition
 *   - Taleb, *Dynamic Hedging*, p. 64 ("An Absorbing Barrier Called the 'Squeeze'")
 *   - `docs/research/galahad-dark-strategies-and-cartel-redteam - [07-12-26 - 20:50].md` §5.2 & §7.2
 */
export function evaluateFundingSqueezeGuard(
  input: FundingSqueezeGuardInput,
): FundingSqueezeGuardResult {
  const side = validateSide(input.side);
  const entryPrice = positiveFinite(input.entryPrice, "entryPrice");
  const initialLiqPrice = positiveFinite(input.initialLiqPrice, "initialLiqPrice");
  if (side === "long" && !(initialLiqPrice < entryPrice)) {
    throw new RangeError("initialLiqPrice must be strictly less than entryPrice");
  }
  if (side === "short" && !(initialLiqPrice > entryPrice)) {
    throw new RangeError("initialLiqPrice must be strictly greater than entryPrice for short funding guard");
  }
  const baseEscapePrice = positiveFinite(input.baseEscapePrice, "baseEscapePrice");
  const collateralUsd = positiveFinite(input.collateralUsd, "collateralUsd");
  const sizeSol = positiveFinite(input.sizeSol, "sizeSol");
  const currentHourlyFundingRate = finite(input.currentHourlyFundingRate);
  const hoursHeld = nonnegative(input.hoursHeld);
  const hoursToExpiry = nonnegative(input.hoursToExpiry);
  const sustainedHighAprHours = nonnegative(input.sustainedHighAprHours ?? 0);
  const delevBleedPct = nonnegative(input.delevBleedPct ?? DEFAULT_DELEV_BLEED_PCT);
  const unwindBleedPct = nonnegative(input.unwindBleedPct ?? DEFAULT_UNWIND_BLEED_PCT);
  if (!(delevBleedPct <= unwindBleedPct)) {
    throw new RangeError("delevBleedPct must be <= unwindBleedPct");
  }
  const highAprThreshold = nonnegative(
    input.highAprThreshold ?? DEFAULT_HIGH_APR_THRESHOLD,
  );
  const mmr = validateMmr(input.mmr);

  // Standard perp convention: longs pay when funding > 0; shorts pay when funding < 0.
  const payRateHourly =
    side === "short" ? -currentHourlyFundingRate : currentHourlyFundingRate;
  const notionalUsd = sizeSol * entryPrice;
  const accruedFundingUsd = notionalUsd * payRateHourly * hoursHeld;
  const remainingProjectedFundingUsd =
    notionalUsd * payRateHourly * hoursToExpiry;
  const projectedTotalFundingUsd = accruedFundingUsd + remainingProjectedFundingUsd;

  // Adverse funding drains collateral; favorable funding credits (zero bleed).
  const accruedDrainUsd = Math.max(0, accruedFundingUsd);
  const accruedBleedPct = accruedDrainUsd / collateralUsd;
  const projectedTotalBleedPct = Math.max(0, projectedTotalFundingUsd) / collateralUsd;

  // Exact Phoenix margin-erosion liquidation drift:
  //   Long  (§5.1 eq. 185): P_liq(t) = P_liq0 + accruedDrainUsd / (Q_0 * (1 - mmr))
  //   Short (B2 parity):    P_liq(t) = max(0, P_liq0 - accruedDrainUsd / (Q_0 * (1 + mmr)))
  const liveLiqPrice =
    side === "long"
      ? initialLiqPrice + accruedDrainUsd / (sizeSol * (1 - mmr))
      : Math.max(0, initialLiqPrice - accruedDrainUsd / (sizeSol * (1 + mmr)));

  // Collateral-anchored dynamic Escape trigger (§5.2 eq. 200 & B2 parity):
  // strictly forbids P_liq(t) from ever overtaking P_esc(t) from below (long) or above (short).
  const liqSpan =
    side === "long" ? entryPrice - initialLiqPrice : initialLiqPrice - entryPrice;
  const headroomAnchorUsd = FUNDING_ESCAPE_ANCHOR_HEADROOM_FRAC * liqSpan;
  const anchoredEscapePrice =
    side === "long"
      ? Math.max(baseEscapePrice, liveLiqPrice + headroomAnchorUsd)
      : Math.min(baseEscapePrice, Math.max(0, liveLiqPrice - headroomAnchorUsd));

  const annualizedFundingApr = payRateHourly * HOURS_PER_YEAR;
  const collidedWithStaticEscape =
    accruedDrainUsd > 0 &&
    (side === "long"
      ? initialLiqPrice < baseEscapePrice && liveLiqPrice >= baseEscapePrice
      : initialLiqPrice > baseEscapePrice && liveLiqPrice <= baseEscapePrice);

  let action: FundingSqueezeAction = "ok";
  let reason = "funding_within_safe_bounds";

  if (accruedBleedPct >= unwindBleedPct) {
    action = "unwind_100";
    reason = "accrued_funding_bleed_exceeds_unwind_threshold";
  } else if (projectedTotalBleedPct >= unwindBleedPct) {
    action = "unwind_100";
    reason = "projected_funding_bleed_exceeds_unwind_threshold";
  } else if (collidedWithStaticEscape) {
    action = "unwind_100";
    reason = "funding_drift_collided_with_static_escape";
  } else if (accruedBleedPct >= delevBleedPct) {
    action = "deleverage_50";
    reason = "accrued_funding_bleed_exceeds_deleverage_threshold";
  } else if (projectedTotalBleedPct >= delevBleedPct) {
    action = "deleverage_50";
    reason = "projected_funding_bleed_exceeds_deleverage_threshold";
  } else if (
    annualizedFundingApr >= highAprThreshold &&
    sustainedHighAprHours >= SUSTAINED_HIGH_APR_MIN_HOURS
  ) {
    action = "deleverage_50";
    reason = "sustained_high_funding_apr";
  }

  return {
    accruedFundingUsd,
    remainingProjectedFundingUsd,
    accruedBleedPct,
    projectedTotalBleedPct,
    liveLiqPrice,
    anchoredEscapePrice,
    annualizedFundingApr,
    action,
    reason,
  };
}

// ---------------------------------------------------------------------------
// Module 6: Wash-Proof EV-Capped Jito & Dual-Path SWQoS Inclusion Budget (§6.2)
// ---------------------------------------------------------------------------

/** Minimum Jito bundle reserve tip in lamports (`docs.jito.wtf/lowlatencytxnsend/`). */
const JITO_MIN_TIP_LAMPORTS = 1_000;
/** Default wash-bid ceiling relative to trailing `p50` EMA (`25x`, `§6.2`). */
const DEFAULT_JITO_WASH_CLAMP_MULT = 25;
/** Default Krishna §2.5 EV surplus cap (`20%` of protected Escape value, `§6.2`). */
const DEFAULT_JITO_EV_CAP_RATIO = 0.2;
/** Dual-path SWQoS priority-fee share cap (`70%` prio / `30%` Jito, `docs.jito.wtf/lowlatencytxnsend/`). */
const JITO_DUAL_PATH_PRIO_SHARE = 0.7;
/** Solana max transaction compute unit limit (`agave/program-runtime/src/execution_budget.rs:22`). */
const SOLANA_MAX_TX_CU = 1_400_000;
/** Exact lamports per SOL. */
const LAMPORTS_PER_SOL = 1_000_000_000;

export interface WashProofJitoBudgetInput {
  /** Economic value protected by landing this transaction (USD, e.g. margin saved). */
  expectedValueUsd: number;
  /** Live SOL/USD spot price. */
  solPriceUsd: number;
  /** Tightened requested CU limit (`1.09x-1.136x` simulated CU, e.g. `411_226`). */
  cuLimit: number;
  /** Raw observed Jito `tip_floor` quantile in lamports (potentially wash-spoofed `5x-50x`). */
  observedTipFloorLamports: number;
  /** Trailing `p50` EMA tip floor in lamports (anchor against shill/wash spikes). */
  ema50TipLamports: number;
  /** Local writable-account `getRecentPrioritizationFees` in micro-lamports/CU. */
  localPrioMicroLamportsPerCu: number;
  /** Max wash-spike multiplier vs `ema50TipLamports` (default `25`). */
  washClampMult?: number;
  /** Max fraction of `expectedValueUsd` allowed for total inclusion fee (default `0.20`). */
  tipEvCapRatio?: number;
  /** Enable Dual-Path SWQoS (`70%` priority fee / `30%` Jito tip, default `true`). */
  dualPathSwqos?: boolean;
  /** Optional hard lamport ceiling. */
  maxTipLamportsHardCap?: number;
  /** Tight `minOutput` slippage ceiling in bps (`15` calm / `50` USDC & Escape IOC, default `50`). */
  maxSlippageBps?: number;
}

export interface WashProofJitoBudgetResult {
  shouldSubmit: boolean;
  washClamped: boolean;
  sanitizedTipFloorLamports: number;
  evCapLamports: number;
  totalBudgetLamports: number;
  jitoTipLamports: number;
  priorityFeeLamports: number;
  microLamportsPerCu: number;
  bamDensityLamportsPerCu: number;
  cuDensityMultVs1400k: number;
  enforceJitoDontFront: true;
  maxSlippageBps: number;
}

/**
 * Module 6 — Wash-Proof EV-Capped Jito & Dual-Path SWQoS Inclusion Budget.
 *
 * Sanitizes observed `tip_floor(q)` against `5x-50x` validator-searcher wash-bidding
 * rings (`min(tip_floor, 25 * ema50)`), enforces a strict Krishna §2.5 EV-surplus cap
 * (`total <= kappa_EV * V_saved`), sizes `70/30` Dual-Path SWQoS priority + Jito split,
 * and reports the tight-CU BAM density advantage over `1,400,000 CU` hot-account spam.
 *
 * Primary Sources:
 *   - Krishna, *Auction Theory* (2E), §2.5 & §11.1.2 (reserve/EV caps vs bidding rings)
 *   - Milgrom, *Putting Auction Theory to Work*, §3.3.8 & p. 340 (shill bidding)
 *   - Wang et al. (`arXiv:2604.00234`, Oct 2026) — `24M` CU hot-account spam MEV
 *   - Heimbach et al. (`arXiv:2609.28115`, Sep 2026) — `4%` wide cross-slot validator leaks
 *   - `docs.jito.wtf/lowlatencytxnsend/` & `docs.jito.wtf/bundles/` (BAM density)
 */
export function computeWashProofJitoBudget(
  input: WashProofJitoBudgetInput,
): WashProofJitoBudgetResult {
  const expectedValueUsd = nonnegative(input.expectedValueUsd);
  const solPriceUsd = positiveFinite(input.solPriceUsd, "solPriceUsd");
  const cuLimit = positiveFinite(input.cuLimit, "cuLimit");
  const observedTipFloorLamports = nonnegative(input.observedTipFloorLamports);
  const ema50TipLamports = nonnegative(input.ema50TipLamports);
  const localPrioMicroLamportsPerCu = nonnegative(input.localPrioMicroLamportsPerCu);
  const washClampMult = positiveFinite(
    input.washClampMult ?? DEFAULT_JITO_WASH_CLAMP_MULT,
    "washClampMult",
  );
  const tipEvCapRatio = interior(input.tipEvCapRatio ?? DEFAULT_JITO_EV_CAP_RATIO);
  const dualPathSwqos = input.dualPathSwqos ?? true;
  const hardCap =
    input.maxTipLamportsHardCap === undefined
      ? Number.MAX_SAFE_INTEGER
      : positiveFinite(input.maxTipLamportsHardCap, "maxTipLamportsHardCap");
  const maxSlippageBps = nonnegative(input.maxSlippageBps ?? SHIELD_USDC_MAX_SLIPPAGE_BPS);

  const washCeiling = Math.max(
    JITO_MIN_TIP_LAMPORTS,
    Math.ceil(washClampMult * Math.max(JITO_MIN_TIP_LAMPORTS, ema50TipLamports)),
  );
  const sanitizedTipFloorLamports = Math.min(observedTipFloorLamports, washCeiling);
  const washClamped = observedTipFloorLamports > washCeiling;

  const evLamports = Math.floor((expectedValueUsd / solPriceUsd) * LAMPORTS_PER_SOL);
  const evCapLamports = Math.floor(evLamports * tipEvCapRatio);
  const cuDensityMultVs1400k = SOLANA_MAX_TX_CU / cuLimit;

  if (evCapLamports < JITO_MIN_TIP_LAMPORTS) {
    return {
      shouldSubmit: false,
      washClamped,
      sanitizedTipFloorLamports,
      evCapLamports,
      totalBudgetLamports: 0,
      jitoTipLamports: 0,
      priorityFeeLamports: 0,
      microLamportsPerCu: 0,
      bamDensityLamportsPerCu: 0,
      cuDensityMultVs1400k,
      enforceJitoDontFront: true,
      maxSlippageBps,
    };
  }

  const totalBudgetLamports = clamp(
    Math.min(sanitizedTipFloorLamports, evCapLamports, hardCap),
    JITO_MIN_TIP_LAMPORTS,
    evCapLamports,
  );

  let priorityFeeLamports = 0;
  let microLamportsPerCu = 0;
  let jitoTipLamports = totalBudgetLamports;

  if (dualPathSwqos) {
    const targetPrio = Math.ceil((cuLimit * localPrioMicroLamportsPerCu) / 1_000_000);
    const maxPrio = Math.floor(JITO_DUAL_PATH_PRIO_SHARE * totalBudgetLamports);
    priorityFeeLamports = clamp(
      targetPrio,
      0,
      Math.max(0, Math.min(maxPrio, totalBudgetLamports - JITO_MIN_TIP_LAMPORTS)),
    );
    microLamportsPerCu = Math.floor((priorityFeeLamports * 1_000_000) / cuLimit);
    jitoTipLamports = Math.max(JITO_MIN_TIP_LAMPORTS, totalBudgetLamports - priorityFeeLamports);
  }

  const realizedTotal = jitoTipLamports + priorityFeeLamports;
  return {
    shouldSubmit: true,
    washClamped,
    sanitizedTipFloorLamports,
    evCapLamports,
    totalBudgetLamports: realizedTotal,
    jitoTipLamports,
    priorityFeeLamports,
    microLamportsPerCu,
    bamDensityLamportsPerCu: realizedTotal / cuLimit,
    cuDensityMultVs1400k,
    enforceJitoDontFront: true,
    maxSlippageBps,
  };
}

// ---------------------------------------------------------------------------
// Module 7: Unified Coupled Cartel Defense Coordinator (Round 2 -> Round 3 v3)
// ---------------------------------------------------------------------------

/** Live full Phoenix L2 bid depth reference (`32,804 SOL * $61.47 = $2,016,462`, `§0`). */
const DEFAULT_PHOENIX_BID_DEPTH_USD = 2_016_462;
/** Cont–Kukanov calibrated base impact coefficient across convex 143-level Phoenix book (`~36 bps` calm). */
const COUPLED_BOOK_IMPACT_COEFF = 0.06;
/** Crowded-exit nonlinear amplification slope when effective depth crumbles below `0.35` (`§2.1`). */
const CROWDED_CRASH_IMPACT_SLOPE = 2.6;
/** SOL-led 5s velocity deadzone (`75 bps`) and exponential liquidity decay sensitivity (`45`). */
const SOL_LED_VEL_DEADZONE = 0.0075;
const SOL_LED_DECAY_SENSITIVITY = 45;
/** Joint sub-threshold collateral bleed triggers (closes Round-2 funding+depeg seam). */
const JOINT_PREEMPTIVE_BLEED_THRESHOLD = 0.14;
const JOINT_PROJECTED_PREEMPTIVE_BLEED_THRESHOLD = 0.18;
const JOINT_UNWIND_BLEED_THRESHOLD = 0.28;
/** USDC effective 2-sigma haircut thresholds (catches stealth `$0.986` + wide Pyth conf). */
const USDC_HAIRCUT_PREEMPTIVE_FLOOR = 0.98;
const USDC_HAIRCUT_UNWIND_FLOOR = 0.968;
/** Severe crumbling-depth threshold escalating directly to same-slot full_flatten. */
const SEVERE_CRUMBLING_DEPTH_THRESHOLD = 0.22;
/** Early active-cancel crumbling-quote detector (`>= 55%` bid cancel while spot drops `>= 1%`, `arXiv:2604.21993`). */
const EARLY_CRUMBLING_CANCEL_RATE = 0.55;
const EARLY_CRUMBLING_DROP_MULT = 0.99;
/** Post-trim minimum safe headroom above `postTrimLiqPrice` before escalating partial trim to full_flatten (`2.5%`). */
const POST_TRIM_MIN_HEADROOM_BUFFER = 0.025;
/** Basis inversion full-flatten trigger (`-180 bps` under funding/depth stress with headroom `< 3.5%`, `§5.2`). */
const BASIS_INVERSION_UNWIND_BPS = -180;
const BASIS_INVERSION_HEADROOM_FLOOR = 0.035;
/** Minimum dynamic safety-floor buffer above `coupledLiqPrice` before adding `estimatedSlippageFrac`. */
const BASE_HARD_SAFETY_FLOOR_BUFFER = 0.018;

export interface UnifiedCartelDefenseInput {
  /** Initial position margin `M_0` in USD (used for joint collateral erosion ratio). */
  initialCollateralUsd: number;
  /** Current nominal USDC collateral before USDC depeg haircut (e.g. `M_0 + realizedPnl - accruedFunding`). */
  nominalCollateralUsd: number;
  /** Cumulative positive funding drained so far in USD (default `0`). */
  accruedFundingUsd?: number;
  /** Current open long perp position size in SOL. */
  sizeSol: number;
  /** Position entry price in USD. */
  entryPrice: number;
  /** Current Phoenix SOL-PERP mark/spot price in USD. */
  spotSol: number;
  /** Global Pyth SOL/USD index price in USD. */
  pythSol: number;
  /** Private minimax escape trigger price from `computeRandomizedEscapeBand`. */
  baseTriggerPrice: number;
  /** Trailing 2-second BTC return as decimal (e.g. `-0.008` = `-0.8%`). */
  btcReturn2s: number;
  /** Trailing 5-second SOL price velocity in percentage points (e.g. `-1.8` = `-1.8%`). */
  solVelocity5sPct: number;
  /** Observed fraction of Phoenix resting bids canceled (`[0, 1]`). */
  bookCancelRate: number;
  /** Consecutive 400ms slots with `spotSol <= coupledEscapePrice`. */
  consecutiveSlotsBelow: number;
  /** Live Pyth USDC/USD price. */
  usdcPriceUsd: number;
  /** Live Pyth USDC/USD 1-sigma confidence interval in USD (default `0`). */
  usdcConfUsd?: number;
  /** Live hourly funding rate as decimal (e.g. `0.000125` = `10x`). */
  currentHourlyFundingRate: number;
  /** Elapsed holding duration in hours. */
  hoursHeld: number;
  /** Remaining hours to horizon/Shield expiry. */
  hoursToExpiry: number;
  /** Consecutive hours with annualized funding >= 120% APR (default `0`). */
  sustainedHighAprHours?: number;
  /** Rolling empirical Clayton lower-tail dependence `lambda_L in [0, 1]`. */
  estimatedTailDepLambdaL: number;
  /** Rolling annualized SOL volatility as decimal (e.g. `0.82`). */
  rollingSolVolAnnual: number;
  /** Target calm-regime leverage (e.g. `13`). */
  baseLeverage: number;
  /** Observed/estimated cross-slot wide-leak bid sweep fraction (`[0, 1]`, default `0`). */
  wideLeakSweepFrac?: number;
  /** Explicit Phoenix mark-index basis in bps (defaults to `(spotSol - pythSol) / pythSol * 10_000`). */
  markIndexBasisBps?: number;
  /** Reference crowded-exit Phoenix depth in USD (default `2_016_462`). */
  referenceBookDepthUsd?: number;
  /** Maintenance margin ratio (default `0.02`). */
  mmr?: number;
  /** Position direction: `"long"` (default) or `"short"`. */
  side?: CartelDefenseSide;
}

export type UnifiedCartelDefenseAction =
  | "hold"
  | "preemptive_trim"
  | "sliced_twap"
  | "full_flatten";

export interface UnifiedCartelDefenseResult {
  action: UnifiedCartelDefenseAction;
  trimFraction: number;
  slices: readonly number[];
  abortRecoveryPrice: number;
  preemptiveTriggered: boolean;
  coupledCollateralUsd: number;
  jointCollateralBleedPct: number;
  projectedJointBleedPct: number;
  coupledLiqPrice: number;
  coupledEscapePrice: number;
  hardSafetyFloorPrice: number | null;
  coupledDepthRetention: number;
  estimatedSlippageFrac: number;
  liveHeadroomPct: number;
  recommendedLeverageCap: number;
  dynamicFactorKellyCashFloor: number;
  shieldGrossUpFactor: number;
  reason: string;
}

function parseUnifiedCartelInput(input: UnifiedCartelDefenseInput) {
  const side = validateSide(input.side);
  const spotSol = positiveFinite(input.spotSol, "spotSol");
  const pythSol = positiveFinite(input.pythSol, "pythSol");
  return {
    side,
    initialCollateralUsd: positiveFinite(input.initialCollateralUsd, "initialCollateralUsd"),
    nominalCollateralUsd: nonnegative(input.nominalCollateralUsd),
    accruedFundingUsd: nonnegative(input.accruedFundingUsd ?? 0),
    sizeSol: positiveFinite(input.sizeSol, "sizeSol"),
    entryPrice: positiveFinite(input.entryPrice, "entryPrice"),
    spotSol,
    pythSol,
    baseTriggerPrice: positiveFinite(input.baseTriggerPrice, "baseTriggerPrice"),
    btcReturn2s: finite(input.btcReturn2s),
    solVelocity5sPct: finite(input.solVelocity5sPct),
    bookCancelRate: clamp(nonnegative(input.bookCancelRate), 0, 1),
    consecutiveSlotsBelow: nonNegativeInt(input.consecutiveSlotsBelow, "consecutiveSlotsBelow"),
    usdcPriceUsd: positiveFinite(input.usdcPriceUsd, "usdcPriceUsd"),
    usdcConfUsd: nonnegative(input.usdcConfUsd ?? 0),
    currentHourlyFundingRate: finite(input.currentHourlyFundingRate),
    hoursHeld: nonnegative(input.hoursHeld),
    hoursToExpiry: nonnegative(input.hoursToExpiry),
    sustainedHighAprHours: nonnegative(input.sustainedHighAprHours ?? 0),
    estimatedTailDepLambdaL: clamp(finite(input.estimatedTailDepLambdaL), 0, 1),
    rollingSolVolAnnual: nonnegative(input.rollingSolVolAnnual),
    baseLeverage: minOneFinite(input.baseLeverage, "baseLeverage"),
    wideLeakSweepFrac: clamp(nonnegative(input.wideLeakSweepFrac ?? 0), 0, 1),
    markIndexBasisBps: finite(input.markIndexBasisBps ?? ((spotSol - pythSol) / pythSol) * 10_000),
    referenceBookDepthUsd: positiveFinite(input.referenceBookDepthUsd ?? DEFAULT_PHOENIX_BID_DEPTH_USD, "referenceBookDepthUsd"),
    mmr: validateMmr(input.mmr),
  };
}

type ParsedUnifiedCartelInput = ReturnType<typeof parseUnifiedCartelInput>;

function computeCoupledDepthAndSlippage(
  p: ParsedUnifiedCartelInput,
  safeInitLiqForFunding: number,
  coupledLiqPrice: number,
  jointCollateralBleedPct: number,
  fundingAnchoredEscape: number,
) {
  // Bidirectional BTC + SOL-Led Crumbling-Quote Haircut (calls REAL Module 2!)
  const leadLag = computeLeadLagLiquidityHaircut({
    btcReturn2s: p.btcReturn2s,
    bookCancelRate: p.bookCancelRate,
    side: p.side,
  });
  const adverseSolVelPct = p.side === "long" ? -p.solVelocity5sPct : p.solVelocity5sPct;
  const excessSolVelMove = Math.max(0, adverseSolVelPct / 100 - SOL_LED_VEL_DEADZONE);
  const solLedDepth =
    DEFAULT_BASE_DEPTH_RETENTION *
    Math.exp(-SOL_LED_DECAY_SENSITIVITY * excessSolVelMove) *
    (1 - DEFAULT_CANCEL_WEIGHT * p.bookCancelRate);
  let coupledDepthRetention = clamp(
    Math.min(leadLag.effectiveDepthRetention, solLedDepth) * (1 - 0.5 * p.wideLeakSweepFrac),
    DEFAULT_MIN_DEPTH_RETENTION,
    1,
  );
  // Active crumbling-quote wave (`>= 55%` resting quotes canceled while spot already moved `>= 1%` adversely):
  // detects quote-pull onset while ~35%-55% of resting depth is still available for same-slot exit!
  const earlyCrumblePriceHit =
    p.side === "long"
      ? p.spotSol <= p.entryPrice * EARLY_CRUMBLING_DROP_MULT
      : p.spotSol >= p.entryPrice * (2 - EARLY_CRUMBLING_DROP_MULT);
  if (p.bookCancelRate >= EARLY_CRUMBLING_CANCEL_RATE && earlyCrumblePriceHit) {
    coupledDepthRetention = Math.min(coupledDepthRetention, 0.28);
  }

  // Cont–Kukanov Slippage-Adjusted Coupled Escape & Hard Safety Boundary
  const notionalUsd = p.sizeSol * p.spotSol;
  const crowdMult =
    coupledDepthRetention < 0.35
      ? 1 + CROWDED_CRASH_IMPACT_SLOPE * ((0.35 - coupledDepthRetention) / (0.35 - DEFAULT_MIN_DEPTH_RETENTION))
      : 1;
  const estimatedSlippageFrac = clamp(
    ((notionalUsd / (coupledDepthRetention * p.referenceBookDepthUsd)) * COUPLED_BOOK_IMPACT_COEFF) * crowdMult,
    0.002,
    0.045,
  );
  const liqSpan =
    p.side === "long"
      ? Math.max(0.01 * p.entryPrice, p.entryPrice - safeInitLiqForFunding)
      : Math.max(0.01 * p.entryPrice, safeInitLiqForFunding - p.entryPrice);
  // Only add thin-book slippage offset to escape trigger when liquidity or collateral is stressed,
  // preserving calm minimax randomization against D1 stop-hunters.
  const stressSlippageOffset =
    coupledDepthRetention < 0.35 || jointCollateralBleedPct >= 0.08 ? p.entryPrice * estimatedSlippageFrac : 0;
  const coupledEscapePrice =
    coupledLiqPrice > 0
      ? p.side === "long"
        ? Math.max(
            p.baseTriggerPrice,
            fundingAnchoredEscape,
            coupledLiqPrice + FUNDING_ESCAPE_ANCHOR_HEADROOM_FRAC * liqSpan + stressSlippageOffset,
          )
        : Math.min(
            p.baseTriggerPrice,
            fundingAnchoredEscape,
            Math.max(0, coupledLiqPrice - FUNDING_ESCAPE_ANCHOR_HEADROOM_FRAC * liqSpan - stressSlippageOffset),
          )
      : p.baseTriggerPrice;
  const hardSafetyFloorPrice =
    coupledLiqPrice > 0
      ? p.side === "long"
        ? coupledLiqPrice * (1 + BASE_HARD_SAFETY_FLOOR_BUFFER + estimatedSlippageFrac)
        : Math.max(0, coupledLiqPrice * (1 - BASE_HARD_SAFETY_FLOOR_BUFFER - estimatedSlippageFrac))
      : null;
  const liveHeadroomPct =
    coupledLiqPrice > 0
      ? p.side === "long"
        ? (p.spotSol - coupledLiqPrice) / p.spotSol
        : (coupledLiqPrice - p.spotSol) / p.spotSol
      : 1;

  return { coupledDepthRetention, estimatedSlippageFrac, coupledEscapePrice, hardSafetyFloorPrice, liveHeadroomPct };
}

/**
 * Exact analytical Post-Trim Self-Liquidation Barrier:
 * Verifies that executing a partial trim `alpha in (0, 1)` at stressed fill
 * (`spotSol * (1 -/+ alpha * slip)`) will NOT move the remaining position's liquidation
 * price into the immediate danger zone (`2.5% + slip` from spot).
 */
function wouldPartialTrimRiskSelfLiquidation(
  alpha: number,
  sizeSol: number,
  spotSol: number,
  entryPrice: number,
  coupledCollateralUsd: number,
  mmr: number,
  estimatedSlippageFrac: number,
  side: CartelDefenseSide,
): boolean {
  if (alpha >= 1 - 1e-9 || alpha <= 0) return false;
  const rem = sizeSol * (1 - alpha);
  if (rem <= 1e-12) return false;
  const slip = clamp(alpha * estimatedSlippageFrac, 0, 0.2);
  const estFill = side === "long" ? spotSol * (1 - slip) : spotSol * (1 + slip);
  const realizedPnl =
    side === "long"
      ? sizeSol * alpha * (estFill - entryPrice)
      : sizeSol * alpha * (entryPrice - estFill);
  const postCol = coupledCollateralUsd + realizedPnl;
  if (postCol <= 0) return true;
  const postLiq = computePerpLiqPrice(rem, entryPrice, postCol, mmr, side);
  return side === "long"
    ? postLiq >= spotSol * (1 - POST_TRIM_MIN_HEADROOM_BUFFER - estimatedSlippageFrac)
    : postLiq <= spotSol * (1 + POST_TRIM_MIN_HEADROOM_BUFFER + estimatedSlippageFrac);
}

function checkPriority1Flatten(
  p: ParsedUnifiedCartelInput,
  depeg: CopulaContagionDepegResult,
  funding: FundingSqueezeGuardResult,
  crossAsset: CrossAssetEscapeResult,
  metrics: {
    jointCollateralBleedPct: number;
    coupledDepthRetention: number;
    coupledEscapePrice: number;
    liveHeadroomPct: number;
  },
): { reason: string; preemptiveTriggered: boolean } | null {
  const { jointCollateralBleedPct, coupledDepthRetention, coupledEscapePrice, liveHeadroomPct } = metrics;
  if (depeg.emergencyDepegUnwind || depeg.usdcHaircutFactor < USDC_HAIRCUT_UNWIND_FLOOR) {
    return { reason: "coupled_usdc_depeg_or_confidence_unwind", preemptiveTriggered: true };
  }
  if (jointCollateralBleedPct >= JOINT_UNWIND_BLEED_THRESHOLD || funding.action === "unwind_100") {
    return { reason: "coupled_joint_collateral_bleed_unwind", preemptiveTriggered: true };
  }
  // Basis inversion only unwinds when paired with funding/bleed/liquidity stress or persistence,
  // so transient 1-2 slot single-venue spoof wicks in calm depth remain safely rejected by Module 1B!
  const basisUnderStress =
    jointCollateralBleedPct >= 0.08 ||
    funding.annualizedFundingApr >= 0.8 ||
    coupledDepthRetention <= 0.35 ||
    p.consecutiveSlotsBelow >= 4;
  const adverseBasisBreached =
    p.side === "long"
      ? p.markIndexBasisBps <= BASIS_INVERSION_UNWIND_BPS
      : p.markIndexBasisBps >= -BASIS_INVERSION_UNWIND_BPS;
  if (adverseBasisBreached && liveHeadroomPct < BASIS_INVERSION_HEADROOM_FLOOR && basisUnderStress) {
    return { reason: "coupled_basis_inversion_headroom_unwind", preemptiveTriggered: true };
  }
  const severeCrumbleTrigger =
    p.side === "long"
      ? p.spotSol <= coupledEscapePrice || p.solVelocity5sPct <= -1.15 || p.btcReturn2s <= -0.005
      : p.spotSol >= coupledEscapePrice || p.solVelocity5sPct >= 1.15 || p.btcReturn2s >= 0.005;
  if (coupledDepthRetention <= SEVERE_CRUMBLING_DEPTH_THRESHOLD && severeCrumbleTrigger) {
    return { reason: "coupled_severe_crumbling_depth_preemptive_flatten", preemptiveTriggered: true };
  }
  const preemptiveDepth = coupledDepthRetention <= DEFAULT_PREEMPTIVE_THRESHOLD;
  if (crossAsset.action === "full_flatten") {
    return { reason: `coupled_${crossAsset.reason}`, preemptiveTriggered: preemptiveDepth };
  }
  const twapEscalated = coupledDepthRetention <= 0.35 || liveHeadroomPct < 0.032 || jointCollateralBleedPct >= 0.1;
  if (crossAsset.action === "sliced_twap" && twapEscalated) {
    return { reason: "coupled_twap_escalated_thin_book_or_compressed_headroom", preemptiveTriggered: preemptiveDepth };
  }
  return null;
}

function selectPreemptiveTrim(
  coupledDepthRetention: number,
  jointCollateralBleedPct: number,
  projectedJointBleedPct: number,
  fundingAction: FundingSqueezeAction,
  usdcHaircutFactor: number,
): { trimFrac: number; reason: string } | null {
  if (coupledDepthRetention <= DEFAULT_PREEMPTIVE_THRESHOLD) {
    const span = DEFAULT_PREEMPTIVE_THRESHOLD - DEFAULT_MIN_DEPTH_RETENTION;
    const severity = clamp((DEFAULT_PREEMPTIVE_THRESHOLD - coupledDepthRetention) / Math.max(1e-6, span), 0, 1);
    const trimFrac = clamp(Math.max(0.55, 0.55 + 0.45 * severity), 0.55, 1);
    return { trimFrac, reason: "coupled_lead_lag_or_sol_led_crumbling_preemptive_trim" };
  }
  if (
    jointCollateralBleedPct >= JOINT_PREEMPTIVE_BLEED_THRESHOLD ||
    projectedJointBleedPct >= JOINT_PROJECTED_PREEMPTIVE_BLEED_THRESHOLD ||
    fundingAction === "deleverage_50" ||
    usdcHaircutFactor < USDC_HAIRCUT_PREEMPTIVE_FLOOR
  ) {
    return { trimFrac: 0.5, reason: "coupled_subthreshold_funding_depeg_preemptive_deleverage" };
  }
  return null;
}

/**
 * Module 7 — Unified Coupled Cartel Defense Coordinator (Round 2 -> Round 3 `v3` Upgrade).
 *
 * Closes the 4 multi-vector seams discovered by the 10-Gene Apex Cartel against `v2`:
 *   1. **Joint Depeg + Funding Collateral Coupling:** Evaluates `M_joint = M_nom * h_USDC`
 *      directly inside `evaluateCopulaContagionAndDepeg` + `evaluateFundingSqueezeGuard`,
 *      eliminating stealth sub-threshold compounding (e.g. `10.9x` funding + `$0.980` USDC +
 *      `$0.004` Pyth conf slipping under both independent thresholds).
 *   2. **Bidirectional BTC + SOL-Led Crumbling-Quote Haircut:** Extends BTC lead-lag decay
 *      with SOL-led 5s cliff decay (`2026-02-06` / `2024-08-05` real tape phenomenon) and
 *      wide-leak sweep penalty so SOL-led cliffs trigger same-slot pre-emptive action before
 *      Phoenix depth hits `10%`.
 *   3. **Cont–Kukanov Slippage-Adjusted `coupledEscapePrice` & `hardSafetyFloorPrice`:**
 *      Adds `estimatedSlippageFrac` into both escape re-anchoring and the hard safety floor,
 *      eliminating `book_slippage_exhausted` liquidations on thin `10%-20%` books.
 *   4. **Crumbling-Book TWAP Escalation (Preserving Calm D1 Anti-Whipsaw):** Keeps full
 *      dual-oracle + 2-slot dwell + abortable `[40%, 35%, 25%]` TWAP in calm liquidity,
 *      while escalating immediately to same-slot `full_flatten` when liquidity crumbles
 *      (`r_D^coupled <= 0.22`), headroom compresses (`< 3.2%`), or basis inverts (`<= -180 bps`).
 */
export function evaluateUnifiedCartelDefense(
  input: UnifiedCartelDefenseInput,
): UnifiedCartelDefenseResult {
  const p = parseUnifiedCartelInput(input);

  // 1. Joint Depeg + Funding Collateral Coupling (calls REAL Module 3 & Module 5!)
  const depeg = evaluateCopulaContagionAndDepeg({
    collateralUsd: p.nominalCollateralUsd,
    sizeSol: p.sizeSol,
    entryPrice: p.entryPrice,
    markPrice: p.spotSol,
    mmr: p.mmr,
    usdcPriceUsd: p.usdcPriceUsd,
    usdcConfUsd: p.usdcConfUsd,
    estimatedTailDepLambdaL: p.estimatedTailDepLambdaL,
    rollingSolVolAnnual: p.rollingSolVolAnnual,
    baseLeverage: p.baseLeverage,
    side: p.side,
  });

  const coupledCollateralUsd = depeg.effectiveCollateralUsd;
  const coupledLiqPrice = depeg.effectiveLiqPrice;
  const jointCollateralBleedPct = clamp(1 - coupledCollateralUsd / p.initialCollateralUsd, 0, 1);

  // Compute safe initial liquidation anchor strictly on the adverse side of entryPrice for Module 5
  const rawInitLiq = computePerpLiqPrice(
    p.sizeSol,
    p.entryPrice,
    p.initialCollateralUsd,
    p.mmr,
    p.side,
  );
  const safeInitLiqForFunding =
    p.side === "long"
      ? clamp(rawInitLiq > 0 ? rawInitLiq : p.entryPrice * 0.5, 1e-4, p.entryPrice * 0.995)
      : Math.max(rawInitLiq, p.entryPrice * 1.005);
  const funding = evaluateFundingSqueezeGuard({
    entryPrice: p.entryPrice,
    initialLiqPrice: safeInitLiqForFunding,
    baseEscapePrice: p.baseTriggerPrice,
    collateralUsd: p.initialCollateralUsd,
    sizeSol: p.sizeSol,
    currentHourlyFundingRate: p.currentHourlyFundingRate,
    hoursHeld: p.hoursHeld,
    hoursToExpiry: p.hoursToExpiry,
    sustainedHighAprHours: p.sustainedHighAprHours,
    mmr: p.mmr,
    side: p.side,
  });

  const remainingFundingDrainPct = Math.max(0, funding.remainingProjectedFundingUsd) / p.initialCollateralUsd;
  const totalRealizedFundingPct = Math.max(funding.accruedBleedPct, p.accruedFundingUsd / p.initialCollateralUsd);
  const projectedJointBleedPct = clamp(
    Math.max(jointCollateralBleedPct, totalRealizedFundingPct) + remainingFundingDrainPct,
    0,
    1,
  );

  // 2–3. Coupled Depth Haircut & Cont–Kukanov Slippage-Adjusted Thresholds
  const { coupledDepthRetention, estimatedSlippageFrac, coupledEscapePrice, hardSafetyFloorPrice, liveHeadroomPct } =
    computeCoupledDepthAndSlippage(p, safeInitLiqForFunding, coupledLiqPrice, jointCollateralBleedPct, funding.anchoredEscapePrice);

  // 4. Cross-Asset Escape Classification (calls REAL Module 1B!)
  const crossAsset = evaluateCrossAssetEscape({
    spotSol: p.spotSol,
    entryPrice: p.entryPrice,
    triggerPrice: coupledEscapePrice,
    pythSol: p.pythSol,
    btcReturn2s: p.btcReturn2s,
    solVelocity5sPct: p.solVelocity5sPct,
    consecutiveSlotsBelow: p.consecutiveSlotsBelow,
    hardSafetyFloorPrice: hardSafetyFloorPrice ?? undefined,
    side: p.side,
  });

  const baseOut = {
    abortRecoveryPrice: crossAsset.abortRecoveryPrice,
    coupledCollateralUsd,
    jointCollateralBleedPct,
    projectedJointBleedPct,
    coupledLiqPrice,
    coupledEscapePrice,
    hardSafetyFloorPrice,
    coupledDepthRetention,
    estimatedSlippageFrac,
    liveHeadroomPct,
    recommendedLeverageCap: depeg.contagionLeverageCap,
    dynamicFactorKellyCashFloor: depeg.dynamicFactorKellyCashFloor,
    shieldGrossUpFactor: depeg.shieldGrossUpFactor,
  };
  const decide = (
    action: UnifiedCartelDefenseAction,
    trimFraction: number,
    slices: readonly number[],
    preemptiveTriggered: boolean,
    reason: string,
  ): UnifiedCartelDefenseResult => ({ ...baseOut, action, trimFraction, slices, preemptiveTriggered, reason });
  const flatten = (reason: string, preemptiveTriggered: boolean) =>
    decide("full_flatten", 1, [1], preemptiveTriggered, reason);
  const risksSelfLiq = (alpha: number) =>
    wouldPartialTrimRiskSelfLiquidation(
      alpha,
      p.sizeSol,
      p.spotSol,
      p.entryPrice,
      coupledCollateralUsd,
      p.mmr,
      estimatedSlippageFrac,
      p.side,
    );

  // Priority 1: Coupled Full Flatten
  const p1 = checkPriority1Flatten(p, depeg, funding, crossAsset, {
    jointCollateralBleedPct,
    coupledDepthRetention,
    coupledEscapePrice,
    liveHeadroomPct,
  });
  if (p1) return flatten(p1.reason, p1.preemptiveTriggered);

  // Priority 2: Same-Slot Pre-Emptive Trim (Crumbling Depth OR Sub-Threshold Joint Bleed)
  const p2 = selectPreemptiveTrim(
    coupledDepthRetention,
    jointCollateralBleedPct,
    projectedJointBleedPct,
    funding.action,
    depeg.usdcHaircutFactor,
  );
  if (p2) {
    return risksSelfLiq(p2.trimFrac)
      ? flatten("coupled_post_trim_self_liquidation_guard_flatten", true)
      : decide("preemptive_trim", p2.trimFrac, [p2.trimFrac], true, p2.reason);
  }

  // Priority 3: Calm Localized Confirmed Breach -> Abortable 3-Slice TWAP (Preserves D1 Anti-Whipsaw!)
  if (crossAsset.action === "sliced_twap") {
    const firstSlice = crossAsset.slices[0] ?? 0.4;
    return risksSelfLiq(firstSlice)
      ? flatten("coupled_twap_post_trim_self_liquidation_guard_flatten", false)
      : decide("sliced_twap", firstSlice, crossAsset.slices, false, `coupled_${crossAsset.reason}`);
  }

  // Priority 4: Hold (Calm OR Unconfirmed Single-Venue Stop-Hunt Wick)
  return decide("hold", 0, [], false, `coupled_${crossAsset.reason}`);
}
