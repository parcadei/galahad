/**
 * Galahad v4 Blind-Spot Counter-Defenses (`@galahad/math-core`).
 *
 * Pure, deterministic, side-effect-free production modules closing the 5 operational,
 * structural, and cross-regime blind spots exposed against `galahad_v3` in the
 * Blind-Spot Crucible (`B1–B7`):
 *   1. `computeFleetCapacityAndStagger`  (B1 — Anti-Self-Herding Protocol OI Cap & Risk-Ranked Stagger)
 *   2. `evaluateSymmetricShortDefense`   (B2 — Full Short-Side Parity: Upside Escape + OTM YES Ladder + Neg Funding)
 *   3. `evaluateOracleDesyncFailsafe`    (B3 — Stale/Diverged Pyth Deadlock Failsafe vs 1-Slot Spoof Guard)
 *   4. `planResidualEscapeSweep`         (B4 — Closed-Loop Partial-Fill Re-Quote + Strict `reduceOnly` Idempotency)
 *   5. `evaluateChopCooldownHysteresis`  (B7 — Anti-Whipsaw Oscillating Chop Cooldown & Leverage Step-Down)
 *
 * HARD INVARIANTS:
 *   - Zero `Math.random()`, zero `any`, zero silent `NaN`/`Infinity`.
 *   - Every numerical constant cites its primary source or measured microstructure law.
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

// ---------------------------------------------------------------------------
// Guard-Specific Constants (Every Magic Number Cited)
// ---------------------------------------------------------------------------

/** Safe protocol share of crash-trusted Phoenix bid depth (35%, Cont–Kukanov convex impact cliff). */
const DEFAULT_MAX_FLEET_SHARE_OF_TRUSTED_BOOK = 0.35;
/** Default maximum deterministic stagger slots across 400ms Solana slots (6 slots = 2.4s). */
const DEFAULT_MAX_STAGGER_SLOTS = 6;
/** Solana deterministic slot duration in ms (400ms, Agave consensus clock). */
const SOLANA_SLOT_MS = 400;
/** Default calm-regime champion leverage cap (`evolved_champion`: 13x). */
const DEFAULT_CALM_LEVERAGE_CAP = 13;
/** Crowding ratio threshold above which leverage cap begins throttling (20% of trusted book). */
const CROWDING_THROTTLE_START = 0.2;
/** Urgent distress headroom ratio threshold receiving priority slot 0 exit (`<= 1.35`). */
const URGENT_HEADROOM_THRESHOLD = 1.35;
/** Cushioned headroom ratio threshold receiving full `1..maxStaggerSlots` spread (`> 1.80`). */
const CUSHIONED_HEADROOM_THRESHOLD = 1.8;

/** Default Pyth staleness ceiling (`2,500 ms` ~= 6.25 Solana slots, Pyth Hermes pull-oracle SLA). */
const DEFAULT_MAX_PYTH_AGE_MS = 2_500;
/** Default Pyth 1-sigma confidence blowout ceiling (`1.5%` of price). */
const DEFAULT_MAX_PYTH_CONF_RATIO = 0.015;
/** Default Phoenix-local emergency liquidation proximity (`1.8%` from `liveLiqPrice`). */
const DEFAULT_EMERGENCY_LIQ_PROXIMITY_PCT = 0.018;
/** Minimum consecutive Phoenix breach slots required when Pyth is stale/untrustworthy (`2` slots = 800ms, anti-1-slot-spoof). */
const DEFAULT_MIN_BREACH_SLOTS_WHEN_STALE = 2;
/** Consecutive Phoenix breach slots required to override fresh Pyth on persistent local basis blowout (`4` slots = 1.6s, strictly above D1 1–3 slot spoof window). */
const DEFAULT_PERSISTENT_BASIS_BLOWOUT_SLOTS = 4;

/** Default partial-fill residual sweep slippage schedule (`50 -> 120 -> 250 -> 400 bps`, B4). */
const DEFAULT_BASE_SWEEP_SLIPPAGE_BPS = 50;
const DEFAULT_MAX_SWEEP_SLIPPAGE_BPS = 400;
/** Emergency marketable IOC trigger proximity (`1.5%` from `liveLiqPrice`). */
const DEFAULT_SWEEP_EMERGENCY_LIQ_PROXIMITY_PCT = 0.015;
/** Residual quantity below which close is considered dust-complete (`1e-6 SOL`). */
const RESIDUAL_DUST_SOL = 1e-6;

/** Default calm Escape trigger fraction of liq distance (`0.36`, `evolved_champion`). */
const DEFAULT_CHOP_BASE_TRIGGER_FRAC = 0.36;
/** Widened chop-regime Escape trigger ceiling (`0.52` of liq distance, pushes trigger outside `+-2.5%` chop). */
const CHOP_WIDENED_TRIGGER_FRAC = 0.52;
/** Kaufman Efficiency / Realization Ratio threshold confirming clean directional trend breakout (`>= 0.65`). */
const CHOP_TREND_BREAKOUT_REALIZATION_RATIO = 0.65;
/** Severe oscillating-chop realization ceiling (`<= 0.25` net progress per unit churn). */
const CHOP_SEVERE_OSCILLATION_REALIZATION_RATIO = 0.25;
/** Exponential cooldown hours by chop tier (`0h -> 2h -> 6h -> 16h`). */
const CHOP_COOLDOWN_TIERS_HOURS: readonly number[] = Object.freeze([0, 2, 6, 16]);
/** Automatic leverage step-down caps by chop tier (`13x -> 8x -> 5x -> 3x`). */
const CHOP_LEVERAGE_TIERS: readonly number[] = Object.freeze([13, 8, 5, 3]);

/**
 * Exact Black-Scholes binary call (`$PREDICT` YES paying `$1` iff `S_T >= K`) fair price:
 *   `p_YES = Phi(d2)` where `d2 = (ln(S/K) - 0.5 * sigma^2 * tau) / (sigma * sqrt(tau))`.
 * Uses compiled `Phi` from `pmamm.ts`, strictly interior in `(1e-9, 1 - 1e-9)`.
 */
export function digitalCallFairPriceBs(
  spotPrice: number,
  strikePrice: number,
  sigmaAnnual: number,
  tauYears: number,
): number {
  return digitalOptionFairPriceBs(spotPrice, strikePrice, sigmaAnnual, tauYears, "call");
}

// ---------------------------------------------------------------------------
// Guard 1 (B1): Anti-Self-Herding Protocol OI Cap & Risk-Ranked Multi-Slot Stagger
// ---------------------------------------------------------------------------

export interface FleetCapacityAndStaggerInput {
  /** Crash-trusted resting bid depth on Phoenix L2 in SOL (e.g. `11_481` SOL at 35% retention). */
  bookTrustedBidDepthSol: number;
  /** Current aggregate Galahad protocol fleet open interest on this market in SOL. */
  totalGalahadFleetOiSol: number;
  /** Size of the single vault requesting admission or exit slot assignment in SOL. */
  singleVaultSizeSol: number;
  /** Vault headroom ratio (`(mark - liq) / (entry - liq)` or `equity / maintenance`, `<= 1.35` urgent, `> 1.80` cushioned). */
  vaultHeadroomRatio: number;
  /** Private per-vault uint32 or non-empty string hash for deterministic slot staggering. */
  vaultSaltHash: number | string;
  /** Max allowed Galahad fleet share of crash-trusted bid book (default `0.35`). */
  maxFleetShareOfTrustedBook?: number;
  /** Max stagger offset slots beyond priority slot `0` (default `6`, i.e. slots `0..6`). */
  maxStaggerSlots?: number;
}

export type FleetStaggerPriorityTier =
  | "urgent_slot_0"
  | "moderate_inner_stagger"
  | "cushioned_full_stagger";

export interface FleetCapacityAndStaggerResult {
  safeProtocolOiCapSol: number;
  remainingCapacitySol: number;
  crowdingRatio: number;
  postAdmissionCrowdingRatio: number;
  admitNewVault: boolean;
  recommendedLeverageCap: number;
  assignedExitSlotOffset: number;
  assignedSlotDelayMs: number;
  priorityTier: FleetStaggerPriorityTier;
  reason: string;
}

/**
 * Guard 1 (B1) — Anti-Self-Herding Protocol OI Cap & Risk-Ranked Multi-Slot Stagger.
 *
 * Prevents Galahad's own vault fleet from creating a synchronized single-slot fire-sale
 * stampede on Phoenix L2 when a cross-asset cascade fires simultaneously across `N` vaults:
 *   1. Enforces hard protocol OI capacity ceiling `safeProtocolOiCapSol = bookTrustedBidDepthSol * 0.35`.
 *   2. Smoothly throttles new vault leverage (`13x -> 8x -> 5x -> 3x`) as `crowdingRatio` exceeds `0.20`.
 *   3. Risk-ranks exit slots: distressed vaults (`headroomRatio <= 1.35`) get priority slot `0`,
 *      moderate vaults (`1.35 < headroomRatio <= 1.80`) stagger across inner slots, and cushioned
 *      vaults (`headroomRatio > 1.80`) stagger deterministically across `1..maxStaggerSlots` so MMs
 *      can replenish depth between 400ms slots.
 */
export function computeFleetCapacityAndStagger(
  input: FleetCapacityAndStaggerInput,
): FleetCapacityAndStaggerResult {
  const bookTrustedBidDepthSol = positiveFinite(
    input.bookTrustedBidDepthSol,
    "bookTrustedBidDepthSol",
  );
  const totalGalahadFleetOiSol = nonnegative(input.totalGalahadFleetOiSol);
  const singleVaultSizeSol = positiveFinite(
    input.singleVaultSizeSol,
    "singleVaultSizeSol",
  );
  const vaultHeadroomRatio = finite(input.vaultHeadroomRatio);
  const saltUint32 = parseSaltUint32(input.vaultSaltHash, "vaultSaltHash");

  const maxFleetShareOfTrustedBook = positiveFinite(
    input.maxFleetShareOfTrustedBook ?? DEFAULT_MAX_FLEET_SHARE_OF_TRUSTED_BOOK,
    "maxFleetShareOfTrustedBook",
  );
  if (maxFleetShareOfTrustedBook > 1) {
    throw new RangeError("maxFleetShareOfTrustedBook must be in (0, 1]");
  }

  const maxStaggerSlots = positiveInt(input.maxStaggerSlots ?? DEFAULT_MAX_STAGGER_SLOTS, "maxStaggerSlots");

  const safeProtocolOiCapSol = bookTrustedBidDepthSol * maxFleetShareOfTrustedBook;
  const remainingCapacitySol = Math.max(0, safeProtocolOiCapSol - totalGalahadFleetOiSol);
  const crowdingRatio = totalGalahadFleetOiSol / Math.max(1e-9, bookTrustedBidDepthSol);
  const postAdmissionCrowdingRatio =
    (totalGalahadFleetOiSol + singleVaultSizeSol) / Math.max(1e-9, bookTrustedBidDepthSol);
  const admitNewVault = totalGalahadFleetOiSol + singleVaultSizeSol <= safeProtocolOiCapSol;

  // Smooth monotone leverage throttle: 13x (<=0.20) -> 8x (0.35) -> 5x (0.60) -> 3x (>=1.00)
  let recommendedLeverageCap: number;
  if (crowdingRatio <= CROWDING_THROTTLE_START) {
    recommendedLeverageCap = DEFAULT_CALM_LEVERAGE_CAP;
  } else if (crowdingRatio <= 0.35) {
    const t = (crowdingRatio - CROWDING_THROTTLE_START) / (0.35 - CROWDING_THROTTLE_START);
    recommendedLeverageCap = 13 - 5 * t;
  } else if (crowdingRatio <= 0.6) {
    const t = (crowdingRatio - 0.35) / (0.6 - 0.35);
    recommendedLeverageCap = 8 - 3 * t;
  } else if (crowdingRatio <= 1.0) {
    const t = (crowdingRatio - 0.6) / (1.0 - 0.6);
    recommendedLeverageCap = 5 - 2 * t;
  } else {
    recommendedLeverageCap = 3;
  }

  const mixed = mixUint32(saltUint32);
  let assignedExitSlotOffset: number;
  let priorityTier: FleetStaggerPriorityTier;
  if (vaultHeadroomRatio <= URGENT_HEADROOM_THRESHOLD) {
    assignedExitSlotOffset = 0;
    priorityTier = "urgent_slot_0";
  } else if (vaultHeadroomRatio <= CUSHIONED_HEADROOM_THRESHOLD) {
    const innerMax = Math.max(1, Math.ceil(maxStaggerSlots / 2));
    assignedExitSlotOffset = 1 + (mixed % innerMax);
    priorityTier = "moderate_inner_stagger";
  } else {
    assignedExitSlotOffset = 1 + (mixed % maxStaggerSlots);
    priorityTier = "cushioned_full_stagger";
  }

  const reason = !admitNewVault
    ? "fleet_oi_exceeds_safe_protocol_cap"
    : crowdingRatio > CROWDING_THROTTLE_START
      ? "admitted_with_crowding_leverage_throttle"
      : "admitted_within_safe_book_capacity";

  return {
    safeProtocolOiCapSol,
    remainingCapacitySol,
    crowdingRatio,
    postAdmissionCrowdingRatio,
    admitNewVault,
    recommendedLeverageCap,
    assignedExitSlotOffset,
    assignedSlotDelayMs: assignedExitSlotOffset * SOLANA_SLOT_MS,
    priorityTier,
    reason,
  };
}

// ---------------------------------------------------------------------------
// Guard 2 (B2): Full Short-Side Parity (Upside Escape + Laddered OTM YES Shield + Neg Funding)
// ---------------------------------------------------------------------------

export interface SymmetricShortDefenseInput {
  entryPrice: number;
  currentSpot: number;
  pythSpot: number;
  collateralUsd: number;
  leverage: number;
  /** Hourly perp funding rate (negative means shorts pay longs!). */
  currentHourlyFundingRate: number;
  hoursHeld: number;
  hoursToExpiry: number;
  positionSaltHash: number | string;
  mmr?: number;
  sigmaAnnual?: number;
  poolLiquidityL?: number;
  feeBps?: number;
  coverageRatio?: number;
  centerStrikeFracOfLiq?: number;
  splitSpreadPct?: number;
  sustainedNegativeAprHours?: number;
}

export type SymmetricShortAction = "hold" | "deleverage_50" | "full_flatten";

export interface ShortYesShieldLeg {
  index: 0 | 1;
  strikePrice: number;
  weight: number;
  coverageShares: number;
  fairYesBsPrice: number;
  costUsd: number;
  postSwapYesPrice: number;
  orderToLRatio: number;
  guardrail: ShieldPoolGuardrailResult;
}

export interface SymmetricShortDefenseResult {
  sizeSol: number;
  initialShortLiqPrice: number;
  liveShortLiqPrice: number;
  accruedShortFundingUsd: number;
  remainingProjectedShortFundingUsd: number;
  accruedBleedPct: number;
  projectedTotalBleedPct: number;
  annualizedShortFundingCostApr: number;
  triggerFracOfLiq: number;
  baseEscapeTriggerPrice: number;
  anchoredEscapeTriggerPrice: number;
  escapeBandMinPrice: number;
  escapeBandMaxPrice: number;
  dualOracleConfirmed: boolean;
  oracleDivergenceRatio: number;
  centerYesStrikePrice: number;
  yesShieldLegs: [ShortYesShieldLeg, ShortYesShieldLeg];
  totalYesShieldCoverageUsd: number;
  singleStrikeYesCostUsd: number;
  ladderedYesCostUsd: number;
  yesShieldCostSavingsUsd: number;
  action: SymmetricShortAction;
  reason: string;
}

/**
 * Guard 2 (B2) — Full Short-Side Parity (`Upside Escape + Laddered OTM YES Shield + Neg-Funding Guard`).
 *
 * Implements exact asymmetric short-perp liquidation math:
 *   `P_liq_short_0 = entry * (1 + 1 / L) / (1 + mmr)`
 * adjusted live for negative-funding collateral drain (which pulls `P_liq_short(t)` downward
 * toward `entry`), pairs it with a private minimax upside Escape band in `[0.28, 0.52]` of
 * `(P_liq_short - entry)`, prices a 50/50 split-strike OTM `YES` Shield ladder centered at
 * `entry + 1.32 * (P_liq_short - entry)` (`K_1 = 0.985 * K_c`, `K_2 = 1.015 * K_c`) using real
 * `Phi` + `quoteSwap`, and enforces the negative-funding squeeze guard.
 */
export function evaluateSymmetricShortDefense(
  input: SymmetricShortDefenseInput,
): SymmetricShortDefenseResult {
  const entryPrice = positiveFinite(input.entryPrice, "entryPrice");
  const currentSpot = positiveFinite(input.currentSpot, "currentSpot");
  const pythSpot = positiveFinite(input.pythSpot, "pythSpot");
  const collateralUsd = positiveFinite(input.collateralUsd, "collateralUsd");
  const leverage = minOneFinite(input.leverage, "leverage");
  const currentHourlyFundingRate = finite(input.currentHourlyFundingRate);
  const hoursHeld = nonnegative(input.hoursHeld);
  const hoursToExpiry = nonnegative(input.hoursToExpiry);
  const saltUint32 = parseSaltUint32(input.positionSaltHash, "positionSaltHash");

  const mmr = validateMmr(input.mmr);
  const sigmaAnnual = positiveFinite(input.sigmaAnnual ?? DEFAULT_SOL_SIGMA_ANNUAL, "sigmaAnnual");
  const poolLiquidityL = positiveFinite(input.poolLiquidityL ?? DEFAULT_POOL_LIQUIDITY_L, "poolLiquidityL");
  const feeBps = validateFeeBps(input.feeBps);
  const coverageRatio = positiveFinite(input.coverageRatio ?? DEFAULT_SHIELD_COVERAGE_RATIO, "coverageRatio");
  const centerStrikeFracOfLiq = positiveFinite(
    input.centerStrikeFracOfLiq ?? DEFAULT_CENTER_STRIKE_FRAC_OF_LIQ,
    "centerStrikeFracOfLiq",
  );
  const splitSpreadPct = interior(input.splitSpreadPct ?? DEFAULT_SPLIT_SPREAD_PCT);
  const sustainedNegativeAprHours = nonnegative(input.sustainedNegativeAprHours ?? 0);

  // 1. Exact asymmetric short liquidation geometry & negative-funding drift
  const sizeSol = (collateralUsd * leverage) / entryPrice;
  const notionalUsd = collateralUsd * leverage;
  const initialShortLiqPrice = (entryPrice * (1 + 1 / leverage)) / (1 + mmr);
  if (!(initialShortLiqPrice > entryPrice)) {
    throw new RangeError(
      "Leverage and mmr yield initialShortLiqPrice <= entryPrice (already under-margined)",
    );
  }

  // Negative funding rate drains shorts; positive funding credits shorts (zero bleed).
  const shortPayRateHourly = -currentHourlyFundingRate;
  const accruedShortFundingUsd = notionalUsd * shortPayRateHourly * hoursHeld;
  const remainingProjectedShortFundingUsd =
    notionalUsd * shortPayRateHourly * hoursToExpiry;
  const accruedDrainUsd = Math.max(0, accruedShortFundingUsd);
  const projectedTotalDrainUsd = Math.max(
    0,
    accruedShortFundingUsd + remainingProjectedShortFundingUsd,
  );
  const accruedBleedPct = accruedDrainUsd / collateralUsd;
  const projectedTotalBleedPct = projectedTotalDrainUsd / collateralUsd;
  const annualizedShortFundingCostApr = Math.max(0, shortPayRateHourly) * HOURS_PER_YEAR;

  const effectiveCollateralUsd = Math.max(0, collateralUsd - accruedDrainUsd);
  const liveShortLiqPrice =
    (sizeSol * entryPrice + effectiveCollateralUsd) / (sizeSol * (1 + mmr));

  // 2. Minimax randomized upside Escape band [0.28, 0.52] of (P_liq_short - entry)
  const liqSpan = initialShortLiqPrice - entryPrice;
  const uniform01 = mixUint32(saltUint32) / 0xffffffff;
  const triggerFracOfLiq =
    DEFAULT_MINIMAX_MIN_FRAC + uniform01 * (DEFAULT_MINIMAX_MAX_FRAC - DEFAULT_MINIMAX_MIN_FRAC);
  const baseEscapeTriggerPrice = entryPrice + triggerFracOfLiq * liqSpan;
  const escapeBandMinPrice = entryPrice + DEFAULT_MINIMAX_MIN_FRAC * liqSpan;
  const escapeBandMaxPrice = entryPrice + DEFAULT_MINIMAX_MAX_FRAC * liqSpan;

  // Dynamic collateral-anchored upside Escape (drifts down with negative-funding liq drift!)
  const anchoredEscapeTriggerPrice = Math.min(
    baseEscapeTriggerPrice,
    Math.max(
      entryPrice * 1.001,
      liveShortLiqPrice - FUNDING_ESCAPE_ANCHOR_HEADROOM_FRAC * liqSpan,
    ),
  );

  // 3. Laddered OTM `YES` Shield (50/50 split at K_1 = 0.985*K_c, K_2 = 1.015*K_c) via real Phi + quoteSwap
  const centerYesStrikePrice = entryPrice + centerStrikeFracOfLiq * liqSpan;
  const strikeK1 = centerYesStrikePrice * (1 - splitSpreadPct);
  const strikeK2 = centerYesStrikePrice * (1 + splitSpreadPct);
  const tauYears = Math.max(1 / 365, hoursToExpiry / HOURS_PER_YEAR);
  const totalYesShieldCoverageUsd = collateralUsd * coverageRatio;
  const legShares = 0.5 * totalYesShieldCoverageUsd;

  const fairCenterYes = digitalCallFairPriceBs(
    entryPrice,
    centerYesStrikePrice,
    sigmaAnnual,
    tauYears,
  );
  const singleYesQuote = quoteSwap(
    fairCenterYes,
    poolLiquidityL,
    totalYesShieldCoverageUsd,
    feeBps,
  );
  const singleStrikeYesCostUsd = singleYesQuote.traderCostUsdc;

  const strikes: readonly [number, number] = [strikeK1, strikeK2];
  const yesShieldLegs = strikes.map((strikePrice, idx) => {
    const legIndex = idx as 0 | 1;
    const fairYesBsPrice = digitalCallFairPriceBs(
      entryPrice,
      strikePrice,
      sigmaAnnual,
      tauYears,
    );
    const quote = quoteSwap(fairYesBsPrice, poolLiquidityL, legShares, feeBps);
    const costUsd = quote.traderCostUsdc;
    const orderToLRatio = costUsd / poolLiquidityL;
    const guardrail = checkShieldPoolGuardrail({
      orderUsd: costUsd,
      liquidityL: poolLiquidityL,
      feeBps,
      maxSlippageBps: SHIELD_USDC_MAX_SLIPPAGE_BPS,
      isYesNoRail: false,
    });
    return {
      index: legIndex,
      strikePrice,
      weight: 0.5,
      coverageShares: legShares,
      fairYesBsPrice,
      costUsd,
      postSwapYesPrice: quote.nextPrice,
      orderToLRatio,
      guardrail,
    };
  }) as [ShortYesShieldLeg, ShortYesShieldLeg];

  const ladderedYesCostUsd = yesShieldLegs[0].costUsd + yesShieldLegs[1].costUsd;
  const yesShieldCostSavingsUsd = singleStrikeYesCostUsd - ladderedYesCostUsd;

  // 4. Upside Escape + Negative Funding Squeeze Decision
  const oracleDivergenceRatio = Math.abs(currentSpot - pythSpot) / pythSpot;
  const upsideBreached = currentSpot >= anchoredEscapeTriggerPrice;
  const dualOracleConfirmed =
    oracleDivergenceRatio <= DEFAULT_MAX_ORACLE_DIVERGENCE_RATIO ||
    (currentSpot >= anchoredEscapeTriggerPrice && pythSpot >= anchoredEscapeTriggerPrice);
  const liqProximityPct = (liveShortLiqPrice - currentSpot) / currentSpot;

  let action: SymmetricShortAction = "hold";
  let reason = "short_within_safe_bounds";

  if (liqProximityPct <= DEFAULT_EMERGENCY_LIQ_PROXIMITY_PCT) {
    action = "full_flatten";
    reason = "short_emergency_liq_proximity_flatten";
  } else if (
    accruedBleedPct >= DEFAULT_UNWIND_BLEED_PCT ||
    projectedTotalBleedPct >= DEFAULT_UNWIND_BLEED_PCT ||
    (accruedDrainUsd > 0 && liveShortLiqPrice <= baseEscapeTriggerPrice)
  ) {
    action = "full_flatten";
    reason = "negative_funding_squeeze_full_flatten";
  } else if (upsideBreached && dualOracleConfirmed) {
    action = "full_flatten";
    reason = "short_upside_escape_triggered";
  } else if (
    accruedBleedPct >= DEFAULT_DELEV_BLEED_PCT ||
    projectedTotalBleedPct >= DEFAULT_DELEV_BLEED_PCT ||
    (annualizedShortFundingCostApr >= DEFAULT_HIGH_APR_THRESHOLD &&
      sustainedNegativeAprHours >= SUSTAINED_HIGH_APR_MIN_HOURS)
  ) {
    action = "deleverage_50";
    reason = "negative_funding_squeeze_deleverage_50";
  } else if (upsideBreached) {
    action = "hold";
    reason = "short_unconfirmed_single_venue_upside_wick";
  }

  return {
    sizeSol,
    initialShortLiqPrice,
    liveShortLiqPrice,
    accruedShortFundingUsd,
    remainingProjectedShortFundingUsd,
    accruedBleedPct,
    projectedTotalBleedPct,
    annualizedShortFundingCostApr,
    triggerFracOfLiq,
    baseEscapeTriggerPrice,
    anchoredEscapeTriggerPrice,
    escapeBandMinPrice,
    escapeBandMaxPrice,
    dualOracleConfirmed,
    oracleDivergenceRatio,
    centerYesStrikePrice,
    yesShieldLegs,
    totalYesShieldCoverageUsd,
    singleStrikeYesCostUsd,
    ladderedYesCostUsd,
    yesShieldCostSavingsUsd,
    action,
    reason,
  };
}

// ---------------------------------------------------------------------------
// Guard 3 (B3): Oracle Freeze & Mark-vs-Pyth Basis Blowout Failsafe
// ---------------------------------------------------------------------------

export interface OracleDesyncFailsafeInput {
  side: "long" | "short";
  phoenixMark: number;
  pythPrice: number;
  pythAgeMs: number;
  pythConfUsd: number;
  liveLiqPrice: number;
  triggerPrice: number;
  consecutivePhoenixBreachSlots: number;
  maxPythAgeMs?: number;
  maxPythConfRatio?: number;
  emergencyLiqProximityPct?: number;
}

export type OracleDesyncFailsafeAction =
  | "hold"
  | "confirmed_escape"
  | "force_escape"
  | "emergency_flatten";

export interface OracleDesyncFailsafeResult {
  action: OracleDesyncFailsafeAction;
  pythTrustworthy: boolean;
  pythStale: boolean;
  pythConfBlowout: boolean;
  pythConfRatio: number;
  oracleDivergenceRatio: number;
  dualOracleConfirmed: boolean;
  phoenixBreachedTrigger: boolean;
  liqProximityPct: number;
  inEmergencyLiqZone: boolean;
  overridePyth: boolean;
  reason: string;
}

/**
 * Guard 3 (B3) — Oracle Desync & Stale-Pyth Deadlock Failsafe.
 *
 * Fixes the real `galahad_v3` deadlock where `|phoenixMark - pythPrice| / pythPrice > 0.5%`
 * causes `dualOracleConfirmed = false` -> stuck in `hold` while Phoenix liquidates on local mark!
 *   - Marks Pyth untrustworthy if `pythAgeMs > 2_500ms` OR `pythConfUsd / pythPrice > 1.5%`.
 *   - If `!pythTrustworthy` AND Phoenix breached trigger for `>= 2` consecutive slots (anti-1-slot-spoof)
 *     -> `force_escape`.
 *   - If Phoenix local mark is within `1.8%` of `liveLiqPrice` (regardless of Pyth!) -> immediate
 *     `emergency_flatten` (Phoenix liquidates on Phoenix mark, never on stale Pyth).
 *   - If Pyth is fresh & tight, a 1-slot localized Phoenix spoof wick stays strictly blocked (`hold`),
 *     while a persistent `>= 4`-slot venue basis dislocation fails safe to `force_escape`.
 */
export function evaluateOracleDesyncFailsafe(
  input: OracleDesyncFailsafeInput,
): OracleDesyncFailsafeResult {
  if (input.side !== "long" && input.side !== "short") {
    throw new RangeError('side must be "long" or "short"');
  }
  const phoenixMark = positiveFinite(input.phoenixMark, "phoenixMark");
  const pythPrice = positiveFinite(input.pythPrice, "pythPrice");
  const pythAgeMs = nonnegative(input.pythAgeMs);
  const pythConfUsd = nonnegative(input.pythConfUsd);
  const liveLiqPrice = nonnegative(input.liveLiqPrice);
  const triggerPrice = positiveFinite(input.triggerPrice, "triggerPrice");
  const consecutivePhoenixBreachSlots = nonNegativeInt(
    input.consecutivePhoenixBreachSlots,
    "consecutivePhoenixBreachSlots",
  );
  const maxPythAgeMs = positiveFinite(input.maxPythAgeMs ?? DEFAULT_MAX_PYTH_AGE_MS, "maxPythAgeMs");
  const maxPythConfRatio = positiveFinite(input.maxPythConfRatio ?? DEFAULT_MAX_PYTH_CONF_RATIO, "maxPythConfRatio");
  const emergencyLiqProximityPct = positiveFinite(
    input.emergencyLiqProximityPct ?? DEFAULT_EMERGENCY_LIQ_PROXIMITY_PCT,
    "emergencyLiqProximityPct",
  );

  const pythConfRatio = pythConfUsd / pythPrice;
  const pythStale = pythAgeMs > maxPythAgeMs;
  const pythConfBlowout = pythConfRatio > maxPythConfRatio;
  const pythTrustworthy = !pythStale && !pythConfBlowout;

  const oracleDivergenceRatio = Math.abs(phoenixMark - pythPrice) / pythPrice;
  const phoenixBreachedTrigger =
    input.side === "long" ? phoenixMark <= triggerPrice : phoenixMark >= triggerPrice;
  const pythBreachedTrigger =
    input.side === "long" ? pythPrice <= triggerPrice : pythPrice >= triggerPrice;
  const dualOracleConfirmed =
    pythTrustworthy &&
    (oracleDivergenceRatio <= DEFAULT_MAX_ORACLE_DIVERGENCE_RATIO ||
      (phoenixBreachedTrigger && pythBreachedTrigger));

  const liqProximityPct =
    input.side === "long"
      ? (phoenixMark - liveLiqPrice) / phoenixMark
      : (liveLiqPrice - phoenixMark) / phoenixMark;
  const inEmergencyLiqZone = liqProximityPct <= emergencyLiqProximityPct;

  const outcome = (
    action: OracleDesyncFailsafeAction,
    overridePyth: boolean,
    reason: string,
  ): OracleDesyncFailsafeResult => ({
    pythTrustworthy,
    pythStale,
    pythConfBlowout,
    pythConfRatio,
    oracleDivergenceRatio,
    dualOracleConfirmed,
    phoenixBreachedTrigger,
    liqProximityPct,
    inEmergencyLiqZone,
    action,
    overridePyth,
    reason,
  });

  // Priority 1: Phoenix local mark within emergency liquidation zone -> immediate flatten regardless of Pyth!
  if (inEmergencyLiqZone) return outcome("emergency_flatten", !dualOracleConfirmed, "phoenix_mark_within_emergency_liq_proximity");
  if (!phoenixBreachedTrigger) return outcome("hold", false, "phoenix_mark_not_breached");

  // Priority 2: Pyth stale or confidence blown out + Phoenix persisted >= 2 slots (anti-1-slot-spoof)
  if (!pythTrustworthy) {
    if (consecutivePhoenixBreachSlots < DEFAULT_MIN_BREACH_SLOTS_WHEN_STALE) {
      return outcome("hold", false, "pyth_untrustworthy_awaiting_2_slot_anti_spoof_dwell");
    }
    const reason = pythStale && pythConfBlowout
      ? "pyth_stale_and_conf_blowout_phoenix_persisted"
      : pythStale ? "pyth_stale_phoenix_persisted" : "pyth_conf_blowout_phoenix_persisted";
    return outcome("force_escape", true, reason);
  }

  // Priority 3: Pyth trustworthy & agrees with Phoenix
  if (dualOracleConfirmed) {
    return consecutivePhoenixBreachSlots >= DEFAULT_MIN_BREACH_SLOTS_WHEN_STALE
      ? outcome("confirmed_escape", false, "dual_oracle_confirmed_escape")
      : outcome("hold", false, "dual_oracle_awaiting_dwell_slot");
  }

  // Priority 4: Pyth trustworthy & disagrees -> block 1-3 slot localized spoofs, failsafe on >= 4-slot basis blowout
  return consecutivePhoenixBreachSlots >= DEFAULT_PERSISTENT_BASIS_BLOWOUT_SLOTS
    ? outcome("force_escape", true, "persistent_phoenix_basis_blowout_failsafe")
    : outcome("hold", false, "blocked_localized_phoenix_spoof_wick");
}

// ---------------------------------------------------------------------------
// Guard 4 (B4): Closed-Loop Partial-Fill Residual Re-Quote + Strict `reduceOnly` Idempotency
// ---------------------------------------------------------------------------

export interface ResidualEscapeSweepInput {
  targetCloseSol: number;
  filledSoFarSol: number;
  currentMark: number;
  liveLiqPrice: number;
  side: "long" | "short";
  attemptNumber: number;
  baseSlippageBps?: number;
  maxSlippageBps?: number;
  prevOrderIdempotencyKey: string;
}

export interface ResidualEscapeSweepResult {
  needsSweep: boolean;
  remainingSol: number;
  orderSide: "sell" | "buy";
  orderType: "none" | "limit_ioc" | "marketable_ioc";
  reduceOnly: true;
  slippageBps: number;
  limitPrice: number;
  isEmergencyMarketableIoc: boolean;
  liqProximityPct: number;
  attemptNumber: number;
  attemptIdempotencyKey: string;
  cancelPreviousOrderFirst: boolean;
  reason: string;
}

/**
 * Guard 4 (B4) — Closed-Loop Partial-Fill Residual Re-Quote & Strict `reduceOnly` Idempotency.
 *
 * Eliminates orphaned residual positions after partial IOC fills and eliminates double-execution
 * position-flips under RPC retries (`BlockhashNotFound`, Jito London `429`):
 *   - Escalates limit slippage geometrically across attempts (`50 -> 120 -> 250 -> 400 bps`) and
 *     jumps straight to `400 bps` marketable IOC when within `1.5%` of `liveLiqPrice`.
 *   - Enforces `reduceOnly: true` unconditionally and issues a unique deterministic
 *     `attemptIdempotencyKey` per retry so a late-landing prior order can NEVER flip the position.
 */
export function planResidualEscapeSweep(
  input: ResidualEscapeSweepInput,
): ResidualEscapeSweepResult {
  const targetCloseSol = positiveFinite(input.targetCloseSol, "targetCloseSol");
  const filledSoFarSol = nonnegative(input.filledSoFarSol);
  const currentMark = positiveFinite(input.currentMark, "currentMark");
  const liveLiqPrice = nonnegative(input.liveLiqPrice);
  if (input.side !== "long" && input.side !== "short") {
    throw new RangeError('side must be "long" or "short"');
  }
  const attemptNumber = positiveInt(input.attemptNumber, "attemptNumber");
  const baseSlippageBps = nonnegative(
    input.baseSlippageBps ?? DEFAULT_BASE_SWEEP_SLIPPAGE_BPS,
  );
  const maxSlippageBps = nonnegative(
    input.maxSlippageBps ?? DEFAULT_MAX_SWEEP_SLIPPAGE_BPS,
  );
  if (maxSlippageBps < baseSlippageBps || maxSlippageBps >= 10_000) {
    throw new RangeError(
      "maxSlippageBps must be >= baseSlippageBps and strictly less than 10000",
    );
  }
  if (
    typeof input.prevOrderIdempotencyKey !== "string" ||
    input.prevOrderIdempotencyKey.trim().length === 0
  ) {
    throw new RangeError("prevOrderIdempotencyKey must be a non-empty string");
  }

  const orderSide: "sell" | "buy" = input.side === "long" ? "sell" : "buy";
  const remainingSol = Math.max(0, targetCloseSol - filledSoFarSol);
  const liqProximityPct =
    input.side === "long"
      ? (currentMark - liveLiqPrice) / currentMark
      : (liveLiqPrice - currentMark) / currentMark;

  if (remainingSol <= RESIDUAL_DUST_SOL) {
    const doneHash = fnv1a32(`${input.prevOrderIdempotencyKey}|done|${attemptNumber}`)
      .toString(16)
      .padStart(8, "0");
    return {
      needsSweep: false,
      remainingSol: 0,
      orderSide,
      orderType: "none",
      reduceOnly: true,
      slippageBps: 0,
      limitPrice: currentMark,
      isEmergencyMarketableIoc: false,
      liqProximityPct,
      attemptNumber,
      attemptIdempotencyKey: `${input.prevOrderIdempotencyKey}:done:${doneHash}`,
      cancelPreviousOrderFirst: false,
      reason: "target_close_already_filled",
    };
  }

  const isEmergencyMarketableIoc =
    liqProximityPct < DEFAULT_SWEEP_EMERGENCY_LIQ_PROXIMITY_PCT;

  // Attempt schedule: attempt 1 -> 1.0x (50 bps), attempt 2 -> 2.4x (120 bps),
  // attempt 3 -> 5.0x (250 bps), attempt 4+ -> geometric cap at maxSlippageBps (400 bps).
  let attemptSlippageBps: number;
  if (attemptNumber === 1) {
    attemptSlippageBps = baseSlippageBps;
  } else if (attemptNumber === 2) {
    attemptSlippageBps = Math.round(baseSlippageBps * 2.4);
  } else if (attemptNumber === 3) {
    attemptSlippageBps = Math.round(baseSlippageBps * 5.0);
  } else {
    attemptSlippageBps = Math.round(baseSlippageBps * Math.pow(2.2, attemptNumber - 1));
  }

  // Smooth proximity escalation between 3.0% and 1.5% headroom; full maxSlippageBps below 1.5%
  let slippageBps: number;
  if (isEmergencyMarketableIoc) {
    slippageBps = maxSlippageBps;
  } else {
    const proxUrgency = clamp(
      (0.03 - liqProximityPct) / (0.03 - DEFAULT_SWEEP_EMERGENCY_LIQ_PROXIMITY_PCT),
      0,
      1,
    );
    const proximitySlippageBps = Math.round(
      baseSlippageBps + (maxSlippageBps - baseSlippageBps) * proxUrgency,
    );
    slippageBps = clamp(
      Math.max(attemptSlippageBps, proximitySlippageBps),
      baseSlippageBps,
      maxSlippageBps,
    );
  }

  const limitPrice =
    input.side === "long"
      ? currentMark * (1 - slippageBps / 10_000)
      : currentMark * (1 + slippageBps / 10_000);

  const keyDigest = fnv1a32(
    `${input.prevOrderIdempotencyKey}|a=${attemptNumber}|rem=${remainingSol.toFixed(6)}|bps=${slippageBps}`,
  )
    .toString(16)
    .padStart(8, "0");
  const attemptIdempotencyKey = `${input.prevOrderIdempotencyKey}:a${attemptNumber}:${keyDigest}`;

  return {
    needsSweep: true,
    remainingSol,
    orderSide,
    orderType: isEmergencyMarketableIoc ? "marketable_ioc" : "limit_ioc",
    reduceOnly: true,
    slippageBps,
    limitPrice,
    isEmergencyMarketableIoc,
    liqProximityPct,
    attemptNumber,
    attemptIdempotencyKey,
    cancelPreviousOrderFirst: attemptNumber > 1,
    reason: isEmergencyMarketableIoc
      ? "emergency_liq_proximity_marketable_ioc_sweep"
      : `residual_sweep_attempt_${attemptNumber}_escalated_limit_ioc`,
  };
}

// ---------------------------------------------------------------------------
// Guard 5 (B7): Anti-Whipsaw Oscillating Chop Cooldown & Leverage Step-Down
// ---------------------------------------------------------------------------

export interface ChopCooldownHysteresisInput {
  /** Number of whipsaw Escape stopouts experienced in the trailing 24 hours. */
  recentStopouts24h: number;
  /** Hours elapsed since the most recent Escape stopout. */
  hoursSinceLastStopout: number;
  /** Calm-regime base sleeve leverage (e.g. `13`). */
  baseLeverage: number;
  /** Trailing 24h directional efficiency `|netReturn24h| / sum(|intradayMoves24h|) in [0, 1]`. */
  realizationRatio24h: number;
  /** Calm-regime Escape trigger fraction of liq distance (default `0.36`). */
  baseTriggerFracOfLiq?: number;
}

export interface ChopCooldownHysteresisResult {
  chopRegimeActive: boolean;
  trendBreakoutConfirmed: boolean;
  canReenter: boolean;
  stepDownTier: 0 | 1 | 2 | 3;
  requiredCooldownHours: number;
  remainingCooldownHours: number;
  recommendedLeverage: number;
  recommendedTriggerFracOfLiq: number;
  reason: string;
}

/**
 * Guard 5 (B7) — Anti-Whipsaw Oscillating Chop Cooldown & Leverage Step-Down Hysteresis.
 *
 * Defeats "death by a thousand cuts" oscillating `+-2.5%` chop regimes where an unguarded
 * high-leverage vault is repeatedly stopped out and immediately re-entered:
 *   - After `>= 2` stopouts in 24h without a confirmed directional breakout (`realizationRatio24h < 0.65`),
 *     enforces exponential cooldown (`0h -> 2h -> 6h -> 16h`), automatic leverage step-down
 *     (`13x -> 8x -> 5x -> 3x`), and widens Escape trigger from `0.36 -> 0.52` of liquidation distance
 *     so subsequent oscillations inside the chop band cannot farm fees off the vault.
 */
export function evaluateChopCooldownHysteresis(
  input: ChopCooldownHysteresisInput,
): ChopCooldownHysteresisResult {
  const recentStopouts24h = nonNegativeInt(input.recentStopouts24h, "recentStopouts24h");
  const hoursSinceLastStopout = nonnegative(input.hoursSinceLastStopout);
  const baseLeverage = minOneFinite(input.baseLeverage, "baseLeverage");
  const realizationRatio24h = probability(input.realizationRatio24h);
  const baseTriggerFracOfLiq = interior(
    input.baseTriggerFracOfLiq ?? DEFAULT_CHOP_BASE_TRIGGER_FRAC,
  );

  const trendBreakoutConfirmed =
    realizationRatio24h >= CHOP_TREND_BREAKOUT_REALIZATION_RATIO;

  // Map recentStopouts24h -> hysteresis tier 0..3 when no directional breakout is confirmed.
  let rawTier: 0 | 1 | 2 | 3 = 0;
  if (recentStopouts24h >= 4) rawTier = 3;
  else if (recentStopouts24h === 3) rawTier = 2;
  else if (recentStopouts24h === 2) rawTier = 1;
  else rawTier = 0;

  // If a genuine directional breakout is confirmed, release chop hysteresis by 1 tier
  // (and allow immediate re-entry at <= 2 prior stops) so the vault does not miss trend recovery.
  const effectiveTier = (
    trendBreakoutConfirmed ? Math.max(0, rawTier - 1) : rawTier
  ) as 0 | 1 | 2 | 3;
  const chopRegimeActive = recentStopouts24h >= 2 && !trendBreakoutConfirmed;

  const requiredCooldownHours = trendBreakoutConfirmed && recentStopouts24h <= 2
    ? 0
    : CHOP_COOLDOWN_TIERS_HOURS[effectiveTier];
  const remainingCooldownHours = Math.max(
    0,
    requiredCooldownHours - hoursSinceLastStopout,
  );
  const canReenter = hoursSinceLastStopout >= requiredCooldownHours;

  const tierLevCap = CHOP_LEVERAGE_TIERS[effectiveTier];
  const recommendedLeverage =
    effectiveTier === 0 ? baseLeverage : Math.min(baseLeverage, tierLevCap);

  // Widen Escape trigger toward 0.52 of liq distance in chop (immediately 0.52 under severe chop
  // realizationRatio24h <= 0.25 or tier 3, progressive 0.36 -> 0.46 -> 0.50 -> 0.52 otherwise).
  const targetMaxTrigger = Math.max(baseTriggerFracOfLiq, CHOP_WIDENED_TRIGGER_FRAC);
  let recommendedTriggerFracOfLiq = baseTriggerFracOfLiq;
  if (chopRegimeActive) {
    if (
      realizationRatio24h <= CHOP_SEVERE_OSCILLATION_REALIZATION_RATIO ||
      effectiveTier === 3
    ) {
      recommendedTriggerFracOfLiq = targetMaxTrigger;
    } else if (effectiveTier === 2) {
      recommendedTriggerFracOfLiq =
        baseTriggerFracOfLiq + 0.85 * (targetMaxTrigger - baseTriggerFracOfLiq);
    } else {
      recommendedTriggerFracOfLiq =
        baseTriggerFracOfLiq + 0.65 * (targetMaxTrigger - baseTriggerFracOfLiq);
    }
  }

  let reason = "normal_regime_reentry_allowed";
  if (chopRegimeActive && !canReenter) {
    reason = `chop_cooldown_active_tier_${effectiveTier}`;
  } else if (chopRegimeActive && canReenter) {
    reason = `chop_cooldown_elapsed_stepdown_tier_${effectiveTier}`;
  } else if (trendBreakoutConfirmed && recentStopouts24h >= 2) {
    reason = "trend_breakout_confirmed_hysteresis_relaxed";
  }

  return {
    chopRegimeActive,
    trendBreakoutConfirmed,
    canReenter,
    stepDownTier: effectiveTier,
    requiredCooldownHours,
    remainingCooldownHours,
    recommendedLeverage,
    recommendedTriggerFracOfLiq,
    reason,
  };
}
