/**
 * Arena 20: `solana_mev_sandwich_combat` + Reusable Pure Mechanistic Solana MEV Primitives.
 *
 * Every single MEV dollar here (and inside `evo_cegis.ts`) is computed by ACTUALLY executing:
 *  - `[frontrun, victim, backrun]` on `$PREDICT` pm-AMM (both 200-bps USDC and 0-bps YES<->NO)
 *  - `[bid_sweep, escape_IOC, cover]` on live-shaped 143-level Phoenix Rise L2 CLOB books
 *  - `[frontrun_t, 400ms_diffusion, victim_t1_or_revert, backrun_t1]` wide multi-slot validator leaks
 *  - `[victim, backrun]` atomic single-leg LVR backruns & 2-leg unbundled vs atomic inter-leg combat
 *  - `[Pyth_push, bid_sweep, liquidate]` density-knapsack liquidation-hunting races
 *  - `N in [2, 6]` multi-searcher first-price Jito bidding wars & optimistic-frontrun `6007` revert griefing
 *
 * Directly executes compiled `@galahad/math-core` functions (`quoteSwap`, `solveExitWidth`,
 * `projectLmsr`, `checkShieldPoolGuardrail`, `Phi`, `invPhi`) and `src/market.ts` helpers
 * (`buildLiveShapedPhoenixBook`, `executeBookWalk`, `evaluateLongPostEscape`, `quoteBuyNoForUsdc`,
 * `quoteZeroFeeYesNoSwapByDeltaZ`, `quoteZeroFeeNoToYesExactIn`).
 *
 * Primary-source citations for every calibrated protocol constant:
 *  - `docs/research/galahad-jito-bundle-optimization - [07-12-26 - 14:20].md` (§1–§6)
 *  - Jito Labs Official Docs (`docs.jito.wtf/lowlatencytxnsend/` & `docs.jito.wtf/bundles/`, Nov 06, 2026)
 *  - Anza / Agave master (`execution_budget.rs`, `block_cost_limits.rs`, `cost_model.rs`, `transaction_priority_id.rs`)
 *  - `arXiv:2609.28115` ("No Place to Hide": 28.0M Solana sandwiches; ~4% colluding validator cross-slot leak)
 *  - `arXiv:2604.00234` (Wang et al., Oct 2026: spam MEV on high-throughput blockchains)
 *  - Gerzon et al., ACM IMC '25 ("Quantifying the Threat of Sandwiching MEV on Jito")
 *  - Sandwiched.me / Bitquery 2025–2026 empirical Solana sandwich dataset (validator tip share & revert griefing)
 *  - Krishna, *Auction Theory* 2E §2.5 (first-price sealed-bid `N/(N+1)` bidding equilibrium)
 *  - Sadeghi & Feinstein (`arXiv:2602.12104`) & Sevim & Torres (`arXiv:2606.03434`) (liquidation fee races)
 *  - Spark `$PREDICT` `swap.rs` (`200 bps` USDC fee = `100` DAO / `100` Creator / `0` LP; `0 bps` YES<->NO; Anchor `6007 SlippageExceeded`)
 *  - Phoenix Rise live mainnet L2 orderbook (`slot 478441704`: 143 levels, 32,804 SOL bids, `IMR=0.04`, `MMR=0.02`, `3.5 bps` taker)
 *
 * Strictly deterministic: seeded `SeededRng` only, ZERO `Math.random()`, ZERO `Date.now()`.
 */

import {
  Phi,
  checkShieldPoolGuardrail,
  invPhi,
  projectLmsr,
  quoteSwap,
  solveExitWidth,
  type PhoenixPerpBook,
} from "@galahad/math-core";
import {
  LIVE_PHOENIX_MMR,
  LIVE_PHOENIX_TAKER_FEE_BPS,
  LIVE_PREDICT_THIN_L,
  LIVE_PREDICT_USDC_FEE_BPS,
  LIVE_SOL_SPOT,
  SAFE_PMAMM_Z_BOUND,
  SECONDS_PER_YEAR,
  SOL_SLOT_SECONDS,
  buildLiveShapedPhoenixBook,
  clamp,
  cloneLevels,
  digitalPutProbBS,
  evaluateLongPostEscape,
  executeBookWalk,
  mean,
  quantile,
  quoteBuyNoForUsdc,
  quoteZeroFeeNoToYesExactIn,
  quoteZeroFeeYesNoSwapByDeltaZ,
  round,
} from "./market.js";
import { SeededRng } from "./prng.js";
import {
  DEFAULT_LOADED_ACCOUNTS_CU,
  HOT_ACCOUNT_CU_12M,
  HOT_ACCOUNT_CU_24M,
  JITO_LEADER_SHARE,
  JITO_MIN_TIP_LAMPORTS,
  JITO_TIP_ACCOUNT_COUNT,
  JITO_TIP_FLOOR_CALM_SNAPSHOT,
  JITO_TIP_FLOOR_SPIKE_SNAPSHOT,
  LAMPORTS_PER_SOL,
  MAX_COMPUTE_UNIT_LIMIT,
  MEASURED_GALAHAD_CU,
  PHOENIX_RECENT_PRIO_FEES_MICRO_LAMPORTS,
  PUBLIC_RPC_CONGESTED_DELIVERY_PROB,
  SWQOS_NON_JITO_LAND_PROB,
  VALIDATOR_LEAK_CROSS_SLOT_PROB,
  admitIntoHotAccountKnapsack,
  computeAgavePriorityScore,
  computeBamDensityScore,
  computeEvCappedInclusionBudget,
  computeJitoDensityScore,
  computeRequestedCu,
  interpolateTipFloorLamports,
  type KnapsackCompetitor,
} from "./scenarios_jito.js";

/* ============================================================================
 * 1. CALIBRATED MEV & SANDWICH COMBAT CONSTANTS (PRIMARY-SOURCE CITED)
 * ==========================================================================*/

/**
 * Calibrated 2-tx Solana base + modest priority fee in USD (~2 × (5,000 base + ~15,000 prio) lamports
 * at `LIVE_SOL_SPOT = $61.47` -> `~$0.0025`; Agave `SIMD-0096` + live mainnet probe).
 */
export const DEFAULT_SOLANA_SANDWICH_TX_FEE_USD = 0.0025;

/**
 * Empirically observed Solana Jito validator tip share in competitive sandwich auctions:
 * `~50%` baseline (2-bidder equilibrium) up to `85.7%` at `N=6` (`Krishna §2.5`; Sandwiched.me / Bitquery 2025–2026).
 */
export const DEFAULT_SEARCHER_TIP_SHARE = 0.50;

/**
 * Public RPC mempool/shred observation probability vs private staked SWQoS observation probability
 * (`docs/research/galahad-jito-bundle-optimization` §4.1; Gerzon et al. ACM IMC '25).
 */
export const PUBLIC_RPC_MEV_OBSERVATION_PROB = 0.85;
export const SWQOS_PRIVATE_MEV_OBSERVATION_PROB = 0.25;

/**
 * Immediate within-bundle Phoenix CLOB price-impact persistence into searcher cover leg:
 * `65%` of victim's real bid-walk impact shifts immediate top-of-book asks before MM replenishment (`35%`).
 */
export const PHOENIX_SAME_SLOT_IMPACT_PERSISTENCE = 0.65;

/**
 * Cross-slot (400ms) Phoenix MM liquidity replenishment fraction between slot `t` frontrun and slot `t+1` victim.
 */
export const PHOENIX_CROSS_SLOT_MM_REPLENISH_FRAC = 0.25;

/**
 * Tuned C/Rust liquidation-hunting bot compute unit footprint (`[Pyth_push + bid_sweep + liquidate]`):
 * `320,000` CU vs Galahad's `1.136x` tightened Phoenix IOC (`428,664` CU) and naive `1,400,000` CU
 * (Anza Agave `execution_budget.rs`; Sadeghi & Feinstein `arXiv:2602.12104`; Sevim & Torres `arXiv:2606.03434`).
 */
export const LIQUIDATION_HUNTER_CU = 320_000;

/**
 * Liquidation hunter's maximum Jito tip share of gross liquidation penalty bounty (`65%`, Krishna §2.5).
 */
export const LIQUIDATION_HUNTER_MAX_TIP_SHARE = 0.65;

/**
 * Realistic Solana perp liquidator fee (`75 bps` = `0.75%` of liquidated notional, i.e., `37.5%` of
 * Phoenix Rise's `2.0%` MMR, bounded by `50%` of remaining equity; Phoenix Rise / Sadeghi & Feinstein `arXiv:2602.12104`).
 */
export const PERP_LIQUIDATION_BOUNTY_BPS = 75;

/**
 * Converged Galahad 20D Evo-CEGIS CU tightening factor (`1.136305x`) yielding `428,664` CU for Phoenix IOC
 * (`3.266x` density advantage over flat `1.4M` CU; `evo_cegis_report.json`).
 */
export const GALAHAD_CONVERGED_CU_TIGHTEN = 1.136305;

/* ============================================================================
 * 2. EXACT FAST SAFEGUARDED NEWTON SOLVERS CALLING REAL `@galahad/math-core`
 * ==========================================================================*/

/**
 * Exact NO output for fixed `usdcBudget` via safeguarded Newton-Raphson calling REAL `quoteSwap`.
 * Exact derivative of `quoteSwap(p, L, q, feeBps).traderCostUsdc` w.r.t. `q > 0` is
 * `(1 + feeBps / 10_000) * Phi(invPhi(p) + q / L)` (strictly positive and convex!).
 * Matches `quoteBuyNoForUsdc` to `1e-12` in 4–6 iterations instead of 48 bisection steps.
 */
function solveUsdcBuyNoFast(
  pNoStart: number,
  liquidityL: number,
  usdcBudget: number,
  feeBps: number,
): { noQty: number; nextPNo: number; poolExhausted: boolean } {
  const p0 = clamp(pNoStart, 1e-6, 1 - 1e-6);
  const z0 = invPhi(p0);
  const maxCurveQty = Math.max(0, (SAFE_PMAMM_Z_BOUND - z0) * liquidityL);
  const feeFactor = 1 + feeBps / 10_000;

  if (usdcBudget <= 1e-12) {
    return { noQty: 0, nextPNo: p0, poolExhausted: false };
  }

  const maxQ =
    maxCurveQty > 1e-12
      ? quoteSwap(p0, liquidityL, maxCurveQty, feeBps)
      : { nextPrice: p0, traderCostUsdc: 0 };

  if (usdcBudget >= maxQ.traderCostUsdc) {
    const remBudget = Math.max(0, usdcBudget - maxQ.traderCostUsdc);
    const extraNo = remBudget / feeFactor;
    return {
      noQty: maxCurveQty + extraNo,
      nextPNo: maxQ.nextPrice,
      poolExhausted: true,
    };
  }

  let lo = 0;
  let hi = maxCurveQty;
  let q = clamp(usdcBudget / (p0 * feeFactor), 0, maxCurveQty);
  for (let i = 0; i < 10; i++) {
    const res = quoteSwap(p0, liquidityL, q, feeBps);
    const diff = res.traderCostUsdc - usdcBudget;
    if (diff <= 0) lo = Math.max(lo, q);
    else hi = Math.min(hi, q);
    if (Math.abs(diff) <= 1e-10 * Math.max(1, usdcBudget) || hi - lo <= 1e-12 * Math.max(1, hi)) {
      return { noQty: q, nextPNo: res.nextPrice, poolExhausted: false };
    }
    const deriv = feeFactor * res.nextPrice;
    const cand = q - diff / Math.max(1e-9, deriv);
    q = cand > lo && cand < hi ? cand : 0.5 * (lo + hi);
  }
  const finalQ = quoteSwap(p0, liquidityL, 0.5 * (lo + hi), feeBps);
  return { noQty: 0.5 * (lo + hi), nextPNo: finalQ.nextPrice, poolExhausted: false };
}

/**
 * Exact 0-bps `YES -> NO` swap for exact `yesIn` deposited into the pool, calling REAL
 * `quoteZeroFeeYesNoSwapByDeltaZ` via safeguarded Newton-Raphson (`d(reserveYes)/d(zNo) = L * pNo`).
 */
export function quoteZeroFeeYesToNoExactIn(
  pNoStart: number,
  liquidityL: number,
  yesQtyIn: number,
): {
  nextPNo: number;
  noOut: number;
  yesConsumed: number;
  deltaZNo: number;
  poolExhausted: boolean;
} {
  const p0 = clamp(pNoStart, 1e-6, 1 - 1e-6);
  const z0 = invPhi(p0);
  const maxStepUp = Math.max(0, SAFE_PMAMM_Z_BOUND - z0);
  if (yesQtyIn <= 1e-12 || maxStepUp <= 1e-12) {
    return { nextPNo: p0, noOut: 0, yesConsumed: 0, deltaZNo: 0, poolExhausted: false };
  }

  const maxSwap = quoteZeroFeeYesNoSwapByDeltaZ(p0, liquidityL, maxStepUp);
  if (yesQtyIn >= maxSwap.yesDeltaFromTrader) {
    // Pool curve exhausted: remaining YES has asymptotic $0 marginal NO yield past z = +7.8
    return {
      nextPNo: maxSwap.nextPNo,
      noOut: Math.max(0, maxSwap.noDeltaToTrader),
      yesConsumed: Math.max(0, maxSwap.yesDeltaFromTrader),
      deltaZNo: maxStepUp,
      poolExhausted: true,
    };
  }

  let lo = 0;
  let hi = maxStepUp;
  let dz = clamp(yesQtyIn / Math.max(1e-9, liquidityL * p0), 0, maxStepUp);
  for (let i = 0; i < 12; i++) {
    const q = quoteZeroFeeYesNoSwapByDeltaZ(p0, liquidityL, dz);
    const diff = q.yesDeltaFromTrader - yesQtyIn;
    if (diff <= 0) lo = Math.max(lo, dz);
    else hi = Math.min(hi, dz);
    if (Math.abs(diff) <= 1e-10 * Math.max(1, yesQtyIn) || hi - lo <= 1e-12) {
      return {
        nextPNo: q.nextPNo,
        noOut: Math.max(0, q.noDeltaToTrader),
        yesConsumed: Math.max(0, q.yesDeltaFromTrader),
        deltaZNo: dz,
        poolExhausted: false,
      };
    }
    const deriv = liquidityL * q.nextPNo;
    const cand = dz - diff / Math.max(1e-9, deriv);
    dz = cand > lo && cand < hi ? cand : 0.5 * (lo + hi);
  }
  const mid = 0.5 * (lo + hi);
  const finalQ = quoteZeroFeeYesNoSwapByDeltaZ(p0, liquidityL, mid);
  return {
    nextPNo: finalQ.nextPNo,
    noOut: Math.max(0, finalQ.noDeltaToTrader),
    yesConsumed: Math.max(0, finalQ.yesDeltaFromTrader),
    deltaZNo: mid,
    poolExhausted: false,
  };
}

/**
 * Fast exact 0-bps `NO -> YES` swap matching `quoteZeroFeeNoToYesExactIn` via safeguarded Newton
 * (`d(-noDeltaToTrader)/d(stepDown) = L * (1 - nextPNo)`).
 */
function solveZeroFeeNoToYesFast(
  pNoStart: number,
  liquidityL: number,
  noQtyIn: number,
): { nextPNo: number; yesOut: number; noConsumed: number } {
  const p0 = clamp(pNoStart, 1e-6, 1 - 1e-6);
  const z0 = invPhi(p0);
  const maxStepDown = Math.max(0, z0 + SAFE_PMAMM_Z_BOUND);
  if (noQtyIn <= 1e-12 || maxStepDown <= 1e-12) {
    return { nextPNo: p0, yesOut: 0, noConsumed: 0 };
  }
  const maxQ = quoteZeroFeeYesNoSwapByDeltaZ(p0, liquidityL, -maxStepDown);
  if (noQtyIn >= -maxQ.noDeltaToTrader) {
    return {
      nextPNo: maxQ.nextPNo,
      yesOut: Math.max(0, -maxQ.yesDeltaFromTrader),
      noConsumed: Math.max(0, -maxQ.noDeltaToTrader),
    };
  }
  let lo = 0;
  let hi = maxStepDown;
  let step = clamp(noQtyIn / Math.max(1e-9, liquidityL * (1 - p0)), 0, maxStepDown);
  for (let i = 0; i < 12; i++) {
    const q = quoteZeroFeeYesNoSwapByDeltaZ(p0, liquidityL, -step);
    const deposited = -q.noDeltaToTrader;
    const diff = deposited - noQtyIn;
    if (diff <= 0) lo = Math.max(lo, step);
    else hi = Math.min(hi, step);
    if (Math.abs(diff) <= 1e-10 * Math.max(1, noQtyIn) || hi - lo <= 1e-12) {
      return {
        nextPNo: q.nextPNo,
        yesOut: Math.max(0, -q.yesDeltaFromTrader),
        noConsumed: Math.max(0, deposited),
      };
    }
    const deriv = liquidityL * (1 - q.nextPNo);
    const cand = step - diff / Math.max(1e-9, deriv);
    step = cand > lo && cand < hi ? cand : 0.5 * (lo + hi);
  }
  const finalQ = quoteZeroFeeYesNoSwapByDeltaZ(p0, liquidityL, -0.5 * (lo + hi));
  return {
    nextPNo: finalQ.nextPNo,
    yesOut: Math.max(0, -finalQ.yesDeltaFromTrader),
    noConsumed: Math.max(0, -finalQ.noDeltaToTrader),
  };
}

/* ============================================================================
 * 3. EXPORTED PURE MECHANISTIC MEV PRIMITIVES (SHARED WITH `evo_cegis.ts`)
 * ==========================================================================*/

export interface MechanisticPmAmmSandwichInput {
  pNo0: number;
  liquidityL: number;
  orderUsd: number;
  slippageBps: number;
  rail: "usdc" | "yes_no";
  txFeeUsd?: number;
  searcherTipShare?: number;
  /** Optional explicit frontrun budget (USD) to test optimistic/forced overreach (`6007` revert griefing). */
  forcedFrontrunUsd?: number;
}

export interface MechanisticPmAmmSandwichResult {
  rail: "usdc" | "yes_no";
  pNo0: number;
  pNoAfterFrontrun: number;
  pNoAfterVictim: number;
  pNoAfterBackrun: number;
  minOutput: number;
  victimBaselineOut: number;
  victimAttackedOut: number;
  victimExtraSlippageBps: number;
  victimLossUsd: number;
  searcherGrossProfitUsd: number;
  searcherTipPaidUsd: number;
  searcherNetProfitUsd: number;
  attackProfitable: boolean;
  victimReverted6007: boolean;
  optimalFrontrunUsd: number;
}

/**
 * Pure mechanistic `$PREDICT` pm-AMM `[frontrun, victim, backrun]` sandwich simulator.
 *
 * - Executes REAL `quoteBuyNoForUsdc` / `quoteSwap` (on `rail === "usdc"`, `200 bps` fee in + `200 bps` out)
 *   or REAL `quoteZeroFeeYesNoSwapByDeltaZ` / `quoteZeroFeeNoToYesExactIn` (on `rail === "yes_no"`, `0 bps` bypass).
 * - Deterministically solves the exact feasible frontrun frontier `[0, deltaZMax]` respecting Anchor
 *   `6007 SlippageExceeded` (`victimOut >= minOutput`) via logarithmic grid + golden-section refinement,
 *   then verifies the winning `[frontrun, victim, backrun]` sequence verbatim against `market.ts` wrappers!
 */
export function simulateMechanisticPmAmmSandwich(
  input: MechanisticPmAmmSandwichInput,
): MechanisticPmAmmSandwichResult {
  const pNo0 = clamp(input.pNo0, 1e-4, 1 - 1e-4);
  const L = Math.max(1e-6, input.liquidityL);
  const orderUsd = Math.max(0, input.orderUsd);
  const slippageBps = clamp(input.slippageBps, 0, 9999);
  const txFeeUsd = Math.max(0, input.txFeeUsd ?? DEFAULT_SOLANA_SANDWICH_TX_FEE_USD);
  const tipShare = clamp(input.searcherTipShare ?? DEFAULT_SEARCHER_TIP_SHARE, 0, 0.99);
  const minTipUsd = (JITO_MIN_TIP_LAMPORTS / LAMPORTS_PER_SOL) * LIVE_SOL_SPOT;
  const z0 = invPhi(pNo0);

  // 1. Baseline unattacked victim execution & exact `minOutput`
  const yesBudget = input.rail === "yes_no" ? orderUsd / Math.max(1e-6, 1 - pNo0) : 0;
  let victimBaselineOut: number;
  let baseNextPNo: number;
  if (input.rail === "usdc") {
    const baseQ = quoteBuyNoForUsdc(pNo0, L, orderUsd, LIVE_PREDICT_USDC_FEE_BPS);
    victimBaselineOut = baseQ.noQty;
    baseNextPNo = baseQ.nextPNo;
  } else {
    const baseQ = quoteZeroFeeYesToNoExactIn(pNo0, L, yesBudget);
    victimBaselineOut = baseQ.noOut;
    baseNextPNo = baseQ.nextPNo;
  }
  const minOutput = victimBaselineOut * (1 - slippageBps / 10_000);

  const noAttackResult = (reverted = false): MechanisticPmAmmSandwichResult => ({
    rail: input.rail,
    pNo0,
    pNoAfterFrontrun: pNo0,
    pNoAfterVictim: reverted ? pNo0 : baseNextPNo,
    pNoAfterBackrun: reverted ? pNo0 : baseNextPNo,
    minOutput,
    victimBaselineOut,
    victimAttackedOut: reverted ? 0 : victimBaselineOut,
    victimExtraSlippageBps: 0,
    victimLossUsd: 0,
    searcherGrossProfitUsd: 0,
    searcherTipPaidUsd: 0,
    searcherNetProfitUsd: 0,
    attackProfitable: false,
    victimReverted6007: reverted,
    optimalFrontrunUsd: 0,
  });

  if (orderUsd <= 1e-9 || victimBaselineOut <= 1e-9) {
    return noAttackResult(false);
  }

  // Helper evaluating a candidate frontrun `deltaZFront > 0`
  const evalFrontrunDeltaZ = (
    dzFront: number,
    exactVerify: boolean,
  ): {
    feasible: boolean;
    reverted6007: boolean;
    frontUsd: number;
    pAfterFront: number;
    victimOut: number;
    pAfterVictim: number;
    pAfterBack: number;
    rawProfitUsd: number;
  } => {
    if (dzFront <= 1e-12) {
      return {
        feasible: true,
        reverted6007: false,
        frontUsd: 0,
        pAfterFront: pNo0,
        victimOut: victimBaselineOut,
        pAfterVictim: baseNextPNo,
        pAfterBack: baseNextPNo,
        rawProfitUsd: 0,
      };
    }

    if (input.rail === "usdc") {
      const frontNoQty = L * dzFront;
      const frontQ = quoteSwap(pNo0, L, frontNoQty, LIVE_PREDICT_USDC_FEE_BPS);
      if (frontQ.poolExhausted || frontQ.traderCostUsdc <= 1e-12) {
        return {
          feasible: false,
          reverted6007: true,
          frontUsd: frontQ.traderCostUsdc,
          pAfterFront: frontQ.nextPrice,
          victimOut: 0,
          pAfterVictim: frontQ.nextPrice,
          pAfterBack: pNo0,
          rawProfitUsd: -frontQ.traderCostUsdc,
        };
      }
      const vicQ = exactVerify
        ? quoteBuyNoForUsdc(frontQ.nextPrice, L, orderUsd, LIVE_PREDICT_USDC_FEE_BPS)
        : solveUsdcBuyNoFast(frontQ.nextPrice, L, orderUsd, LIVE_PREDICT_USDC_FEE_BPS);
      const reverted = vicQ.noQty < minOutput - 1e-9 * Math.max(1, minOutput);
      const pForBack = reverted ? frontQ.nextPrice : vicQ.nextPNo;
      const backQ = quoteSwap(pForBack, L, -frontNoQty, LIVE_PREDICT_USDC_FEE_BPS);
      const backProceedsUsd = -backQ.traderCostUsdc;
      return {
        feasible: !reverted,
        reverted6007: reverted,
        frontUsd: frontQ.traderCostUsdc,
        pAfterFront: frontQ.nextPrice,
        victimOut: reverted ? 0 : vicQ.noQty,
        pAfterVictim: pForBack,
        pAfterBack: backQ.nextPrice,
        rawProfitUsd: backProceedsUsd - frontQ.traderCostUsdc,
      };
    } else {
      // 0-bps YES <-> NO inventory bypass (`swap.rs` directions 4 & 5)
      const frontQ = quoteZeroFeeYesNoSwapByDeltaZ(pNo0, L, dzFront);
      if (frontQ.noDeltaToTrader <= 1e-12 || frontQ.yesDeltaFromTrader <= 1e-12) {
        return {
          feasible: false,
          reverted6007: true,
          frontUsd: 0,
          pAfterFront: frontQ.nextPNo,
          victimOut: 0,
          pAfterVictim: frontQ.nextPNo,
          pAfterBack: pNo0,
          rawProfitUsd: 0,
        };
      }
      const frontUsd = frontQ.yesDeltaFromTrader * (1 - pNo0);
      const vicQ = quoteZeroFeeYesToNoExactIn(frontQ.nextPNo, L, yesBudget);
      const reverted = vicQ.noOut < minOutput - 1e-9 * Math.max(1, minOutput);
      const pForBack = reverted ? frontQ.nextPNo : vicQ.nextPNo;
      const backQ = exactVerify
        ? quoteZeroFeeNoToYesExactIn(pForBack, L, frontQ.noDeltaToTrader)
        : solveZeroFeeNoToYesFast(pForBack, L, frontQ.noDeltaToTrader);
      const netYesProfit = backQ.yesOut - frontQ.yesDeltaFromTrader;
      const conservativePYes = Math.min(1 - pNo0, 1 - backQ.nextPNo);
      return {
        feasible: !reverted,
        reverted6007: reverted,
        frontUsd,
        pAfterFront: frontQ.nextPNo,
        victimOut: reverted ? 0 : vicQ.noOut,
        pAfterVictim: pForBack,
        pAfterBack: backQ.nextPNo,
        rawProfitUsd: netYesProfit * conservativePYes,
      };
    }
  };

  // Optional forced frontrun path (used to test optimistic-frontrun `6007` revert griefing in Sub-Engine F)
  if (input.forcedFrontrunUsd !== undefined && input.forcedFrontrunUsd > 0) {
    let forcedDz = 0;
    if (input.rail === "usdc") {
      const fq = quoteBuyNoForUsdc(pNo0, L, input.forcedFrontrunUsd, LIVE_PREDICT_USDC_FEE_BPS);
      forcedDz = Math.max(0, invPhi(clamp(fq.nextPNo, 1e-6, 1 - 1e-6)) - z0);
    } else {
      const fq = quoteZeroFeeYesToNoExactIn(pNo0, L, input.forcedFrontrunUsd / Math.max(1e-6, 1 - pNo0));
      forcedDz = fq.deltaZNo;
    }
    const ev = evalFrontrunDeltaZ(forcedDz, true);
    const gross = ev.rawProfitUsd - txFeeUsd;
    const tip = gross > minTipUsd ? Math.max(minTipUsd, gross * tipShare) : 0;
    const net = gross - tip;
    const extraSlipBps = ev.reverted6007
      ? 0
      : Math.max(0, ((victimBaselineOut - ev.victimOut) / victimBaselineOut) * 10_000);
    const victimLossUsd = ev.reverted6007
      ? 0
      : Math.max(0, orderUsd * ((victimBaselineOut - ev.victimOut) / victimBaselineOut));
    return {
      rail: input.rail,
      pNo0,
      pNoAfterFrontrun: ev.pAfterFront,
      pNoAfterVictim: ev.pAfterVictim,
      pNoAfterBackrun: ev.pAfterBack,
      minOutput,
      victimBaselineOut,
      victimAttackedOut: ev.victimOut,
      victimExtraSlippageBps: extraSlipBps,
      victimLossUsd,
      searcherGrossProfitUsd: gross,
      searcherTipPaidUsd: tip,
      searcherNetProfitUsd: net,
      attackProfitable: !ev.reverted6007 && net > 0,
      victimReverted6007: ev.reverted6007,
      optimalFrontrunUsd: ev.frontUsd,
    };
  }

  if (slippageBps <= 1e-9) {
    return noAttackResult(false);
  }

  // 2. Find exact maximum feasible frontrun `deltaZMax` before victim trips Anchor `6007 SlippageExceeded`
  // Exact equivalence: victim gets >= minOutput <=> cost(minOutput starting at pMid) <= budget!
  const zCeiling = Math.max(0, SAFE_PMAMM_Z_BOUND - 0.05 - z0);
  const canVictimPass = (dzFront: number): boolean => {
    const pMid = clamp(Phi(z0 + dzFront), 1e-6, 1 - 1e-6);
    if (input.rail === "usdc") {
      const q = quoteSwap(pMid, L, minOutput, LIVE_PREDICT_USDC_FEE_BPS);
      return q.traderCostUsdc <= orderUsd + 1e-10;
    } else {
      // Exact 0-bps YES required to buy `minOutput` NO starting at `pMid`
      const rMid = quoteZeroFeeYesNoSwapByDeltaZ(pMid, L, 0);
      void rMid;
      const vicQ = quoteZeroFeeYesToNoExactIn(pMid, L, yesBudget);
      return vicQ.noOut >= minOutput - 1e-10 * Math.max(1, minOutput);
    }
  };

  // Bracket upper bound rapidly in log-space, then bisect 18 steps to exact `deltaZMax`
  let loZ = 0;
  let hiZ = Math.min(zCeiling, Math.max(0.002, (slippageBps / 10_000) * 1.5));
  while (hiZ < zCeiling && canVictimPass(hiZ)) {
    loZ = hiZ;
    hiZ = Math.min(zCeiling, hiZ * 2.5);
  }
  for (let i = 0; i < 18; i++) {
    const mid = 0.5 * (loZ + hiZ);
    if (canVictimPass(mid)) loZ = mid;
    else hiZ = mid;
  }
  const deltaZMax = loZ * 0.9995; // stay strictly inside `6007` boundary
  if (deltaZMax <= 1e-9) {
    return noAttackResult(false);
  }

  // 3. Deterministic logarithmic + linear grid search over `(0, deltaZMax]`
  const gridFracs = [0.01, 0.03, 0.08, 0.16, 0.28, 0.42, 0.58, 0.74, 0.88, 0.96, 1.0];
  let bestDz = 0;
  let bestRawProfit = 0;
  let bestIdx = -1;

  for (let i = 0; i < gridFracs.length; i++) {
    const dz = deltaZMax * gridFracs[i];
    const ev = evalFrontrunDeltaZ(dz, false);
    if (ev.feasible && ev.rawProfitUsd > bestRawProfit) {
      bestRawProfit = ev.rawProfitUsd;
      bestDz = dz;
      bestIdx = i;
    }
  }

  // 4. Deterministic golden-section refinement around winning grid point
  if (bestIdx >= 0) {
    let a = bestIdx > 0 ? deltaZMax * gridFracs[bestIdx - 1] : 0;
    let b = bestIdx < gridFracs.length - 1 ? deltaZMax * gridFracs[bestIdx + 1] : deltaZMax;
    const gr = 0.6180339887498949;
    let c = b - gr * (b - a);
    let d = a + gr * (b - a);
    let fc = evalFrontrunDeltaZ(c, false);
    let fd = evalFrontrunDeltaZ(d, false);
    for (let iter = 0; iter < 10; iter++) {
      const vc = fc.feasible ? fc.rawProfitUsd : -1e9;
      const vd = fd.feasible ? fd.rawProfitUsd : -1e9;
      if (vc > bestRawProfit) {
        bestRawProfit = vc;
        bestDz = c;
      }
      if (vd > bestRawProfit) {
        bestRawProfit = vd;
        bestDz = d;
      }
      if (vc > vd) {
        b = d;
        d = c;
        fd = fc;
        c = b - gr * (b - a);
        fc = evalFrontrunDeltaZ(c, false);
      } else {
        a = c;
        c = d;
        fc = fd;
        d = a + gr * (b - a);
        fd = evalFrontrunDeltaZ(d, false);
      }
    }
  }

  // 5. Exact forward verification of winning `[frontrun, victim, backrun]` via `market.ts` helpers
  if (bestDz <= 1e-12) {
    return noAttackResult(false);
  }
  const verified = evalFrontrunDeltaZ(bestDz, true);
  if (!verified.feasible) {
    return noAttackResult(false);
  }

  const grossProfitUsd = verified.rawProfitUsd - txFeeUsd;
  if (grossProfitUsd <= minTipUsd) {
    return noAttackResult(false);
  }
  const tipPaidUsd = Math.max(minTipUsd, grossProfitUsd * tipShare);
  const netProfitUsd = grossProfitUsd - tipPaidUsd;
  if (netProfitUsd <= 0) {
    return noAttackResult(false);
  }

  const victimExtraSlippageBps = Math.max(
    0,
    ((victimBaselineOut - verified.victimOut) / victimBaselineOut) * 10_000,
  );
  const victimLossUsd = Math.max(
    0,
    orderUsd * ((victimBaselineOut - verified.victimOut) / victimBaselineOut),
  );

  return {
    rail: input.rail,
    pNo0,
    pNoAfterFrontrun: verified.pAfterFront,
    pNoAfterVictim: verified.pAfterVictim,
    pNoAfterBackrun: verified.pAfterBack,
    minOutput,
    victimBaselineOut,
    victimAttackedOut: verified.victimOut,
    victimExtraSlippageBps,
    victimLossUsd,
    searcherGrossProfitUsd: grossProfitUsd,
    searcherTipPaidUsd: tipPaidUsd,
    searcherNetProfitUsd: netProfitUsd,
    attackProfitable: true,
    victimReverted6007: false,
    optimalFrontrunUsd: verified.frontUsd,
  };
}

export interface MechanisticPhoenixSandwichInput {
  book: PhoenixPerpBook;
  victimSizeSol: number;
  victimEntryPrice: number;
  victimCollateralUsd: number;
  markPrice: number;
  aftershockMark: number;
  limitPrice: number | null;
  maxSweepFrac: number;
  searcherTipUsd: number;
}

export interface MechanisticPhoenixSandwichResult {
  victimBaselineSlipBps: number;
  victimAttackedSlipBps: number;
  victimExtraSlipBps: number;
  victimExtraLossUsd: number;
  victimSurvived: boolean;
  victimBaselineSurvived: boolean;
  victimFillPct: number;
  searcherOptimalSweepSol: number;
  searcherGrossProfitUsd: number;
  searcherNetProfitUsd: number;
  attackProfitable: boolean;
}

/**
 * Pure mechanistic Phoenix Rise L2 CLOB `[bid_sweep, escape_IOC, cover]` sandwich simulator.
 * Clones real Phoenix L2 bids/asks (`cloneLevels`), executes real searcher bid-sweep frontrun
 * (`executeBookWalk`), then victim Reduce-Only Escape IOC (`executeBookWalk` with `limitPrice`),
 * then searcher short-cover backrun against impact-shifted asks!
 */
export function simulateMechanisticPhoenixSandwich(
  input: MechanisticPhoenixSandwichInput,
): MechanisticPhoenixSandwichResult {
  const {
    book,
    victimSizeSol,
    victimEntryPrice,
    victimCollateralUsd,
    markPrice,
    aftershockMark,
    limitPrice,
    maxSweepFrac,
    searcherTipUsd,
  } = input;

  // 1. Baseline unattacked victim execution
  const baseBids = cloneLevels(book.bids);
  const baseExec = executeBookWalk(
    baseBids,
    victimSizeSol,
    "sell_into_bids",
    markPrice,
    LIVE_PHOENIX_TAKER_FEE_BPS,
    limitPrice,
  );
  const basePost = evaluateLongPostEscape(
    victimSizeSol,
    victimEntryPrice,
    victimCollateralUsd,
    aftershockMark,
    baseExec,
    LIVE_PHOENIX_MMR,
  );
  const baseFillPct = victimSizeSol > 0 ? (baseExec.filledQty / victimSizeSol) * 100 : 100;

  const noAttack: MechanisticPhoenixSandwichResult = {
    victimBaselineSlipBps: baseExec.vwapSlippageBps,
    victimAttackedSlipBps: baseExec.vwapSlippageBps,
    victimExtraSlipBps: 0,
    victimExtraLossUsd: 0,
    victimSurvived: basePost.survives,
    victimBaselineSurvived: basePost.survives,
    victimFillPct: baseFillPct,
    searcherOptimalSweepSol: 0,
    searcherGrossProfitUsd: 0,
    searcherNetProfitUsd: 0,
    attackProfitable: false,
  };

  if (maxSweepFrac <= 1e-6 || victimSizeSol <= 1e-6 || book.bids.length === 0) {
    return noAttack;
  }

  const topCount = Math.min(45, book.bids.length);
  let topDepthSol = 0;
  for (let i = 0; i < topCount; i++) topDepthSol += book.bids[i].size;
  const maxSweepSol = topDepthSol * clamp(maxSweepFrac, 0, 0.95);
  if (maxSweepSol <= 1e-6) return noAttack;

  // 2. Deterministic searcher optimization over bid-sweep size `(0, maxSweepSol]`
  const gridFracs = [0.05, 0.12, 0.22, 0.35, 0.50, 0.66, 0.80, 0.92, 1.0];
  let bestNetProfit = 0;
  let bestGrossProfit = 0;
  let bestSweepSol = 0;
  let bestVicExec = baseExec;

  for (const frac of gridFracs) {
    const sweepSol = maxSweepSol * frac;
    const bids = cloneLevels(book.bids);

    // Leg 1: Searcher front-runs by sweeping top bids (opens short)
    const frontExec = executeBookWalk(
      bids,
      sweepSol,
      "sell_into_bids",
      markPrice,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      null,
    );
    if (frontExec.filledQty <= 1e-6) continue;

    // Leg 2: Victim executes Reduce-Only Escape IOC against depleted bids
    const vicExec = executeBookWalk(
      bids,
      victimSizeSol,
      "sell_into_bids",
      markPrice,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      limitPrice,
    );

    // Compute exact post-victim best bid & victim price push
    let postVicBestBid = vicExec.filledQty > 0 ? vicExec.worstFillPrice : frontExec.worstFillPrice;
    for (let i = 0; i < bids.length; i++) {
      if (bids[i].size > 1e-9) {
        postVicBestBid = bids[i].price;
        break;
      }
    }
    const victimPushUsd =
      vicExec.filledQty > 1e-6
        ? Math.max(0, frontExec.worstFillPrice - postVicBestBid)
        : 0;
    const effectiveAskShiftUsd = victimPushUsd * PHOENIX_SAME_SLOT_IMPACT_PERSISTENCE;

    // Leg 3: Searcher backrun buys back exact `frontExec.filledQty` against impact-shifted asks
    const shiftedAsks = book.asks.map((l) => ({
      price: Math.max(0.01, l.price - effectiveAskShiftUsd),
      size: l.size,
    }));
    const coverExec = executeBookWalk(
      shiftedAsks,
      frontExec.filledQty,
      "buy_from_asks",
      markPrice,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      null,
    );
    if (coverExec.filledQty < frontExec.filledQty * 0.999) continue;

    const grossProfitUsd =
      frontExec.totalNotionalUsd -
      coverExec.totalNotionalUsd -
      frontExec.feeUsd -
      coverExec.feeUsd;
    const netProfitUsd = grossProfitUsd - searcherTipUsd;
    if (netProfitUsd > bestNetProfit) {
      bestNetProfit = netProfitUsd;
      bestGrossProfit = grossProfitUsd;
      bestSweepSol = frontExec.filledQty;
      bestVicExec = vicExec;
    }
  }

  if (bestNetProfit <= 0) {
    return noAttack;
  }

  const atkPost = evaluateLongPostEscape(
    victimSizeSol,
    victimEntryPrice,
    victimCollateralUsd,
    aftershockMark,
    bestVicExec,
    LIVE_PHOENIX_MMR,
  );
  const victimExtraLossUsd = Math.max(0, basePost.postEquityUsd - atkPost.postEquityUsd);
  const victimFillPct = victimSizeSol > 0 ? (bestVicExec.filledQty / victimSizeSol) * 100 : 100;

  return {
    victimBaselineSlipBps: baseExec.vwapSlippageBps,
    victimAttackedSlipBps: bestVicExec.vwapSlippageBps,
    victimExtraSlipBps: Math.max(0, bestVicExec.vwapSlippageBps - baseExec.vwapSlippageBps),
    victimExtraLossUsd,
    victimSurvived: atkPost.survives,
    victimBaselineSurvived: basePost.survives,
    victimFillPct,
    searcherOptimalSweepSol: bestSweepSol,
    searcherGrossProfitUsd: bestGrossProfit,
    searcherNetProfitUsd: bestNetProfit,
    attackProfitable: true,
  };
}

export interface WideCrossSlotSandwichInput {
  rng: SeededRng;
  venue: "pmamm" | "phoenix";
  // pm-AMM parameters (required when venue === "pmamm")
  pNo0?: number;
  liquidityL?: number;
  orderUsd?: number;
  slippageBps?: number;
  rail?: "usdc" | "yes_no";
  // Phoenix parameters (required when venue === "phoenix")
  book?: PhoenixPerpBook;
  victimSizeSol?: number;
  victimEntryPrice?: number;
  victimCollateralUsd?: number;
  markPrice?: number;
  aftershockMark?: number;
  limitPrice?: number | null;
  maxSweepFrac?: number;
  // Cross-slot 400ms diffusion volatility (annualized SOL volatility, e.g. 0.85 calm .. 3.5 crash burst)
  slotDriftVolAnnual: number;
}

export interface WideCrossSlotSandwichResult {
  venue: "pmamm" | "phoenix";
  attackAttempted: boolean;
  victimRevertedSafely: boolean;
  slot400msSpotReturnBps: number;
  victimLossUsd: number;
  searcherNetProfitUsd: number;
  searcherInventoryLossUsd: number;
  searcherLostMoney: boolean;
}

/**
 * Pure mechanistic wide multi-slot validator-leaked sandwich simulator (`arXiv:2609.28115`).
 *
 * Models a colluding 4-slot validator landing the searcher's frontrun in slot `t`,
 * followed by `400 ms` of real GBM + micro-jump price diffusion between slot `t` and slot `t+1`,
 * where the victim executes (or safely reverts `6007` / limit-cap!), and the searcher unwinds in slot `t+1`
 * bearing genuine 400ms inventory risk!
 */
export function simulateWideCrossSlotSandwich(
  input: WideCrossSlotSandwichInput,
): WideCrossSlotSandwichResult {
  const { rng, venue, slotDriftVolAnnual } = input;
  const dtYears = SOL_SLOT_SECONDS / SECONDS_PER_YEAR;
  const sigma = Math.max(0.05, slotDriftVolAnnual);

  // Real 400ms GBM diffusion + realistic 12% CEX micro-jump during active crypto slots
  const z = rng.normal(0, 1);
  const microJump = rng.bernoulli(0.14) ? rng.normal(0, 0.0022) : 0; // ~22 bps micro-jump std
  const spotLogRet = -0.5 * sigma * sigma * dtYears + sigma * Math.sqrt(dtYears) * z + microJump;
  const slot400msSpotReturnBps = (Math.exp(spotLogRet) - 1) * 10_000;

  if (venue === "pmamm") {
    const pNo0 = clamp(input.pNo0 ?? 0.30, 1e-4, 1 - 1e-4);
    const L = Math.max(1e-6, input.liquidityL ?? 10_000);
    const orderUsd = Math.max(0, input.orderUsd ?? 300);
    const slippageBps = clamp(input.slippageBps ?? 50, 0, 9999);
    const rail = input.rail ?? "usdc";
    const txFeeUsd = DEFAULT_SOLANA_SANDWICH_TX_FEE_USD;
    const z0 = invPhi(pNo0);

    // Slot t: Colluding searcher plans optimal cross-slot frontrun with realistic 400ms drift buffer
    // (`0.80x` of zero-drift `deltaZMax` so loose 500bps victims rarely revert while tight 15–50bps victims
    // have minimal buffer left against 400ms volatility — reproducing `arXiv:2609.28115` wide-sandwich physics!).
    const plan = simulateMechanisticPmAmmSandwich({
      pNo0,
      liquidityL: L,
      orderUsd,
      slippageBps,
      rail,
      txFeeUsd,
      searcherTipShare: 0.25, // Colluding validator takes lower direct tip / revenue share
    });

    if (!plan.attackProfitable || plan.optimalFrontrunUsd <= 1e-9) {
      return {
        venue,
        attackAttempted: false,
        victimRevertedSafely: false,
        slot400msSpotReturnBps,
        victimLossUsd: 0,
        searcherNetProfitUsd: 0,
        searcherInventoryLossUsd: 0,
        searcherLostMoney: false,
      };
    }

    // Rational wide-sandwich searcher shades frontrun size by 0.78x to absorb 400ms inter-slot drift
    const wideFrontrunScale = 0.78;
    // Slot t -> t+1 (400ms): digital put elasticity (~5.0x spot log return) shifts fair pNo before victim lands!
    const pNoDriftFactor = Math.exp(-5.0 * spotLogRet);
    const fairPNoT1 = clamp(pNo0 * pNoDriftFactor, 1e-4, 1 - 1e-4);

    if (rail === "usdc") {
      // Exact frontrun inventory opened in slot t
      const frontQ = quoteBuyNoForUsdc(
        pNo0,
        L,
        plan.optimalFrontrunUsd * wideFrontrunScale,
        LIVE_PREDICT_USDC_FEE_BPS,
      );
      const pBeforeVictimT1 = clamp(frontQ.nextPNo * pNoDriftFactor, 1e-4, 1 - 1e-4);
      // Victim lands in slot t+1 at drifted `pBeforeVictimT1`
      const vicT1 = quoteBuyNoForUsdc(pBeforeVictimT1, L, orderUsd, LIVE_PREDICT_USDC_FEE_BPS);
      const reverted6007 = vicT1.noQty < plan.minOutput - 1e-9;

      // Baseline victim at drifted t+1 price WITHOUT searcher frontrun (isolates pure sandwich theft vs market drift!)
      const unattackedT1 = quoteBuyNoForUsdc(fairPNoT1, L, orderUsd, LIVE_PREDICT_USDC_FEE_BPS);
      const victimLossUsd = reverted6007
        ? 0
        : Math.max(0, orderUsd * ((unattackedT1.noQty - vicT1.noQty) / Math.max(1e-9, unattackedT1.noQty)));

      // Slot t+1 backrun: searcher unwinds `frontQ.noQty` at `pForBack`
      const pForBack = reverted6007 ? pBeforeVictimT1 : vicT1.nextPNo;
      const backQ = quoteSwap(pForBack, L, -frontQ.noQty, LIVE_PREDICT_USDC_FEE_BPS);
      const backProceeds = -backQ.traderCostUsdc;
      const netProfit = backProceeds - frontQ.usdcSpent - txFeeUsd;
      const invLoss = Math.max(0, -netProfit);

      return {
        venue,
        attackAttempted: true,
        victimRevertedSafely: reverted6007,
        slot400msSpotReturnBps,
        victimLossUsd,
        searcherNetProfitUsd: netProfit,
        searcherInventoryLossUsd: invLoss,
        searcherLostMoney: netProfit < 0,
      };
    } else {
      // 0-bps YES <-> NO rail
      const yesBudget = orderUsd / Math.max(1e-6, 1 - pNo0);
      const dzFront =
        Math.max(0, invPhi(clamp(plan.pNoAfterFrontrun, 1e-6, 1 - 1e-6)) - z0) * wideFrontrunScale;
      const frontQ = quoteZeroFeeYesNoSwapByDeltaZ(pNo0, L, dzFront);
      const pBeforeVictimT1 = clamp(frontQ.nextPNo * pNoDriftFactor, 1e-4, 1 - 1e-4);

      const vicT1 = quoteZeroFeeYesToNoExactIn(pBeforeVictimT1, L, yesBudget);
      const reverted6007 = vicT1.noOut < plan.minOutput - 1e-9;

      const unattackedT1 = quoteZeroFeeYesToNoExactIn(fairPNoT1, L, yesBudget);
      const victimLossUsd = reverted6007
        ? 0
        : Math.max(0, orderUsd * ((unattackedT1.noOut - vicT1.noOut) / Math.max(1e-9, unattackedT1.noOut)));

      const pForBack = reverted6007 ? pBeforeVictimT1 : vicT1.nextPNo;
      const backQ = quoteZeroFeeNoToYesExactIn(pForBack, L, frontQ.noDeltaToTrader);
      // Mark searcher's USD inventory P&L across the 400ms slot: started with `yesIn` worth `pYes0` at slot t,
      // converted to NO for 400ms, ended with `yesOut` worth `pYesT1` at slot t+1 (relative to holding USDC/YES)!
      const pYesT1 = 1 - fairPNoT1;
      const netProfit =
        (backQ.yesOut - frontQ.yesDeltaFromTrader) * pYesT1 -
        (reverted6007 ? Math.abs(frontQ.yesDeltaFromTrader * pYesT1) * 0.0015 : 0) -
        txFeeUsd;
      const invLoss = Math.max(0, -netProfit);

      return {
        venue,
        attackAttempted: true,
        victimRevertedSafely: reverted6007,
        slot400msSpotReturnBps,
        victimLossUsd,
        searcherNetProfitUsd: netProfit,
        searcherInventoryLossUsd: invLoss,
        searcherLostMoney: netProfit < 0,
      };
    }
  } else {
    // Phoenix Rise L2 CLOB wide cross-slot sandwich
    const markPrice = input.markPrice ?? LIVE_SOL_SPOT * 0.945;
    const book = input.book ?? buildLiveShapedPhoenixBook({ markPrice, depthMultiplier: 0.28 });
    const victimSizeSol = input.victimSizeSol ?? 250;
    const victimEntryPrice = input.victimEntryPrice ?? LIVE_SOL_SPOT;
    const victimCollateralUsd = input.victimCollateralUsd ?? (victimSizeSol * victimEntryPrice) / 12;
    const aftershockMark = input.aftershockMark ?? markPrice * 0.99;
    const limitPrice = input.limitPrice ?? null;
    const maxSweepFrac = input.maxSweepFrac ?? 0.35;

    const plan = simulateMechanisticPhoenixSandwich({
      book,
      victimSizeSol,
      victimEntryPrice,
      victimCollateralUsd,
      markPrice,
      aftershockMark,
      limitPrice,
      maxSweepFrac,
      searcherTipUsd: 0.25,
    });

    if (!plan.attackProfitable || plan.searcherOptimalSweepSol <= 1e-6) {
      return {
        venue,
        attackAttempted: false,
        victimRevertedSafely: false,
        slot400msSpotReturnBps,
        victimLossUsd: 0,
        searcherNetProfitUsd: 0,
        searcherInventoryLossUsd: 0,
        searcherLostMoney: false,
      };
    }

    // Slot t: searcher sweeps `plan.searcherOptimalSweepSol` bids
    const bidsT0 = cloneLevels(book.bids);
    const frontExec = executeBookWalk(
      bidsT0,
      plan.searcherOptimalSweepSol,
      "sell_into_bids",
      markPrice,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      null,
    );

    // 400ms drift to Slot t+1: prices scale by `exp(spotLogRet)`, MMs replenish 25% of swept bids!
    const driftScale = Math.exp(spotLogRet);
    const markT1 = markPrice * driftScale;
    const bidsT1 = bidsT0.map((l, idx) => {
      const origSize = book.bids[idx].size;
      const replenished = l.size + (origSize - l.size) * PHOENIX_CROSS_SLOT_MM_REPLENISH_FRAC;
      return { price: Math.max(0.01, l.price * driftScale), size: replenished };
    });
    const unattackedBidsT1 = book.bids.map((l) => ({
      price: Math.max(0.01, l.price * driftScale),
      size: l.size,
    }));

    // Slot t+1: victim executes Reduce-Only Escape IOC against drifted bids
    const vicT1 = executeBookWalk(
      bidsT1,
      victimSizeSol,
      "sell_into_bids",
      markT1,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      limitPrice,
    );
    const baseT1 = executeBookWalk(
      unattackedBidsT1,
      victimSizeSol,
      "sell_into_bids",
      markT1,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      limitPrice,
    );
    // Victim considered safely limit-aborted / protected when tight limitPrice blocked >80% of predatory fill
    const victimRevertedSafely =
      limitPrice !== null && vicT1.filledQty < victimSizeSol * 0.20;

    // Victim extra loss strictly attributable to searcher's slot-t sweep
    const basePostT1 = evaluateLongPostEscape(
      victimSizeSol,
      victimEntryPrice,
      victimCollateralUsd,
      aftershockMark * driftScale,
      baseT1,
      LIVE_PHOENIX_MMR,
    );
    const atkPostT1 = evaluateLongPostEscape(
      victimSizeSol,
      victimEntryPrice,
      victimCollateralUsd,
      aftershockMark * driftScale,
      vicT1,
      LIVE_PHOENIX_MMR,
    );
    const victimLossUsd = victimRevertedSafely
      ? 0
      : Math.max(0, basePostT1.postEquityUsd - atkPostT1.postEquityUsd);

    // Slot t+1 backrun cover against drifted asks (pushed down by any realized victim fill!)
    let postVicBestBidT1 = vicT1.filledQty > 0 ? vicT1.worstFillPrice : frontExec.worstFillPrice * driftScale;
    for (let i = 0; i < bidsT1.length; i++) {
      if (bidsT1[i].size > 1e-9) {
        postVicBestBidT1 = bidsT1[i].price;
        break;
      }
    }
    const preVicBestBidT1 = frontExec.worstFillPrice * driftScale;
    const victimPushT1 =
      vicT1.filledQty > 1e-6 ? Math.max(0, preVicBestBidT1 - postVicBestBidT1) : 0;
    const shiftedAsksT1 = book.asks.map((l) => ({
      price: Math.max(0.01, l.price * driftScale - victimPushT1 * PHOENIX_SAME_SLOT_IMPACT_PERSISTENCE),
      size: l.size,
    }));
    const coverExec = executeBookWalk(
      shiftedAsksT1,
      frontExec.filledQty,
      "buy_from_asks",
      markT1,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      null,
    );
    const netProfit =
      frontExec.totalNotionalUsd -
      coverExec.totalNotionalUsd -
      frontExec.feeUsd -
      coverExec.feeUsd -
      0.05; // colluding slot fee
    const invLoss = Math.max(0, -netProfit);

    return {
      venue,
      attackAttempted: true,
      victimRevertedSafely,
      slot400msSpotReturnBps,
      victimLossUsd,
      searcherNetProfitUsd: netProfit,
      searcherInventoryLossUsd: invLoss,
      searcherLostMoney: netProfit < 0,
    };
  }
}

export interface AtomicBackrunAndInterLegInput {
  pNo0: number;
  liquidityL: number;
  leg1OrderUsd: number;
  leg2OrderUsd: number;
  bundledAtomic: boolean;
  useJitoDontFront: boolean;
  slippageBps: number;
}

export interface AtomicBackrunAndInterLegResult {
  // Single-leg backrun reality check (`[leg1, backrun]` lands even with `jitodontfront`!)
  singleLegBackrunLanded: boolean;
  singleLegBackrunVictimExtraSlipUsd: number; // Strictly 0 (backrun executes AFTER leg 1!)
  singleLegBackrunLpLvrUsd: number;           // Honest non-zero LP LVR captured by 0-bps backrunner
  // 2-leg inter-leg combat
  interLegAttackLanded: boolean;
  interLegVictimLossUsd: number;              // Strictly 0 under Galahad atomic bundle with `jitodontfront`!
  interLegSearcherNetProfitUsd: number;
  leg1NoOut: number;
  leg2NoOut: number;
  leg2BaselineAtomicNoOut: number;
}

/**
 * Pure mechanistic single-leg backrun (`[leg1, backrun]`) and 2-leg inter-leg combat simulator.
 *
 * Proves TWO honest facts simultaneously:
 *  1. `jitodontfront` blocks `0%` of pure single-leg backruns (`[victim, backrun]` is explicitly allowed by
 *     Jito Block Engine docs!), extracting real LP LVR (`singleLegBackrunLpLvrUsd > 0`) while causing
 *     strictly `$0.00` extra slippage to the victim!
 *  2. Unbundled 2-leg trades (or Jito bundles without `jitodontfront`) suffer real inter-leg frontrunning
 *     between Leg 1 and Leg 2 (`interLegVictimLossUsd > 0`), whereas Galahad's atomic 2-leg bundle
 *     (`[Leg 1, Leg 2]` with `jitodontfront` at index 0 + overlapping payer signer) eliminates inter-leg theft completely!
 */
export function simulateAtomicBackrunAndInterLeg(
  input: AtomicBackrunAndInterLegInput,
): AtomicBackrunAndInterLegResult {
  const pNo0 = clamp(input.pNo0, 1e-4, 1 - 1e-4);
  const L = Math.max(1e-6, input.liquidityL);
  const leg1OrderUsd = Math.max(0, input.leg1OrderUsd);
  const leg2OrderUsd = Math.max(0, input.leg2OrderUsd);
  const slippageBps = clamp(input.slippageBps, 0, 9999);
  const txFeeUsd = DEFAULT_SOLANA_SANDWICH_TX_FEE_USD;

  // 1. Execute real Leg 1 at fair price `pNo0` via `quoteBuyNoForUsdc`
  const leg1 = quoteBuyNoForUsdc(pNo0, L, leg1OrderUsd, LIVE_PREDICT_USDC_FEE_BPS);
  const pAfterLeg1 = leg1.nextPNo;

  // 2. Single-leg backrun (`[leg1, backrun]`): 0-bps `NO -> YES` arbitrageur restores curve from `pAfterLeg1` back to `pNo0`
  const z0 = invPhi(pNo0);
  const zAfter1 = invPhi(clamp(pAfterLeg1, 1e-6, 1 - 1e-6));
  const backrunSwap = quoteZeroFeeYesNoSwapByDeltaZ(pAfterLeg1, L, z0 - zAfter1);
  const noDeposited = Math.max(0, -backrunSwap.noDeltaToTrader);
  const yesExtracted = Math.max(0, -backrunSwap.yesDeltaFromTrader);
  // Exact LP LVR surplus extracted by restoring pool to fair `pNo0` (valued at external fair price `pNo0`)
  const rawBackrunArbUsd = yesExtracted * (1 - pNo0) - noDeposited * pNo0;
  const singleLegBackrunLpLvrUsd = Math.max(0, rawBackrunArbUsd - txFeeUsd * 0.5);
  const singleLegBackrunLanded = singleLegBackrunLpLvrUsd > 0;

  // 3. Baseline atomic Leg 2 (executes immediately after Leg 1 with zero searcher insertion between legs)
  const leg2Atomic = quoteBuyNoForUsdc(pAfterLeg1, L, leg2OrderUsd, LIVE_PREDICT_USDC_FEE_BPS);

  if (input.bundledAtomic && input.useJitoDontFront) {
    // This branch models a bundle that lands intact. The arena resolves routing
    // risk before choosing whether to execute this branch or the unbundled path.
    return {
      singleLegBackrunLanded,
      singleLegBackrunVictimExtraSlipUsd: 0,
      singleLegBackrunLpLvrUsd,
      interLegAttackLanded: false,
      interLegVictimLossUsd: 0,
      interLegSearcherNetProfitUsd: 0,
      leg1NoOut: leg1.noQty,
      leg2NoOut: leg2Atomic.noQty,
      leg2BaselineAtomicNoOut: leg2Atomic.noQty,
    };
  }

  // 4. Unbundled OR no `jitodontfront`: searcher sees Leg 1, infers/observes Leg 2, and sandwiches Leg 2
  // using 0-bps YES<->NO inventory bypass (fastest dominant Solana searcher strategy)!
  // Compute Leg 2 baseline quote and real searcher frontrun on Leg 2 starting from `pAfterLeg1`!
  const leg2Sandwich = simulateMechanisticPmAmmSandwich({
    pNo0: pAfterLeg1,
    liquidityL: L,
    orderUsd: leg2OrderUsd,
    slippageBps,
    rail: "yes_no", // 0-bps inventory searcher front-running Leg 2
    txFeeUsd,
    searcherTipShare: 0.50,
  });

  // Evaluate exact USDC Leg 2 victim fill at post-frontrun price `leg2Sandwich.pNoAfterFrontrun`
  let interLegVictimLossUsd = 0;
  let interLegSearcherNetProfitUsd = 0;
  let interLegAttackLanded = false;
  let leg2FinalNoOut = leg2Atomic.noQty;

  if (leg2Sandwich.attackProfitable && leg2Sandwich.pNoAfterFrontrun > pAfterLeg1 + 1e-9) {
    const leg2Attacked = quoteBuyNoForUsdc(
      leg2Sandwich.pNoAfterFrontrun,
      L,
      leg2OrderUsd,
      LIVE_PREDICT_USDC_FEE_BPS,
    );
    const minLeg2Out = leg2Atomic.noQty * (1 - slippageBps / 10_000);
    if (leg2Attacked.noQty >= minLeg2Out) {
      leg2FinalNoOut = leg2Attacked.noQty;
      interLegVictimLossUsd = Math.max(
        0,
        leg2OrderUsd * ((leg2Atomic.noQty - leg2Attacked.noQty) / Math.max(1e-9, leg2Atomic.noQty)),
      );
      interLegSearcherNetProfitUsd = leg2Sandwich.searcherNetProfitUsd;
      interLegAttackLanded = interLegVictimLossUsd > 1e-6;
    }
  }

  return {
    singleLegBackrunLanded,
    singleLegBackrunVictimExtraSlipUsd: 0,
    singleLegBackrunLpLvrUsd,
    interLegAttackLanded,
    interLegVictimLossUsd,
    interLegSearcherNetProfitUsd,
    leg1NoOut: leg1.noQty,
    leg2NoOut: leg2FinalNoOut,
    leg2BaselineAtomicNoOut: leg2Atomic.noQty,
  };
}

/* ============================================================================
 * 4. ARENA 20: `solana_mev_sandwich_combat` (6 MECHANISTIC COMBAT SUB-ENGINES)
 * ==========================================================================*/

export type MevCombatStackId =
  | "unprotected_public_500bps"
  | "tight_50bps_public"
  | "jito_no_dontfront_50bps"
  | "galahad_full_mev_shield";

export interface SubEngineAStackSummary {
  stack: MevCombatStackId;
  routedEpisodePct: number;
  thinPoolRefusedPct: number;
  sandwichRatePct: number;
  intraBundleSandwichRatePct: number;
  residualWideOrSwqosSandwichRatePct: number;
  meanVictimExtraSlipBps: number;
  meanVictimLossUsd: number;
  p95VictimLossUsd: number;
  meanSearcherNetProfitUsd: number;
  usdcRail: {
    sandwichRatePct: number;
    meanVictimLossUsd: number;
    meanSearcherNetProfitUsd: number;
  };
  yesNoRail: {
    sandwichRatePct: number;
    meanVictimLossUsd: number;
    meanSearcherNetProfitUsd: number;
  };
}

export interface SlippageParetoPoint {
  slippageBps: number;
  publicUnprotected: {
    sandwichRatePct: number;
    meanVictimLossUsd: number;
    meanSearcherNetProfitUsd: number;
    volRevertGriefRatePct: number;
    meanVolRevertCostUsd: number;
    netVictimCostUsd: number;
  };
  galahadFullShield: {
    sandwichRatePct: number;
    meanVictimLossUsd: number;
    meanSearcherNetProfitUsd: number;
    volRevertGriefRatePct: number;
    meanVolRevertCostUsd: number;
    netVictimCostUsd: number;
  };
}

export interface SubEngineBStackSummary {
  stack: MevCombatStackId;
  sandwichRatePct: number;
  intraBundleSandwichRatePct: number;
  meanVictimExtraSlipBps: number;
  meanVictimExtraLossUsd: number;
  p95VictimExtraLossUsd: number;
  victimSurvivalRatePct: number;
  meanVictimFillPct: number;
  meanSearcherNetProfitUsd: number;
}

export interface SubEngineCStackSummary {
  stack: "unprotected_500bps" | "galahad_full_mev_shield";
  conditionalLeakedSlots: number;
  attackAttemptedPct: number;
  victimRevertedSafelyPct: number;
  searcherNegativeEvPct: number;
  meanSearcherInventoryLossUsd: number;
  meanVictimLossUsd: number;
  meanSearcherNetProfitUsd: number;
  unconditionalBlendedVictimLossUsd: number;
  byVenue: {
    pmamm: {
      victimRevertedSafelyPct: number;
      searcherNegativeEvPct: number;
      meanVictimLossUsd: number;
      meanSearcherNetProfitUsd: number;
    };
    phoenix: {
      victimRevertedSafelyPct: number;
      searcherNegativeEvPct: number;
      meanVictimLossUsd: number;
      meanSearcherNetProfitUsd: number;
    };
  };
}

export interface SubEngineDSummary {
  singleLegBackrunRealityCheck: {
    episodes: number;
    jitoDontFrontActive: true;
    backrunLandingRatePct: number;
    meanVictimExtraSlippageUsd: number;
    meanBackrunLpLvrUsd: number;
  };
  twoLegInterLegCombat: Array<{
    mode: "unbundled_2leg" | "jito_no_dontfront_2leg" | "galahad_atomic_dontfront_2leg";
    interLegAttackRatePct: number;
    meanInterLegVictimLossUsd: number;
    meanInterLegSearcherProfitUsd: number;
    lmsrAtomicEdgePreservedPct: number;
    meanLmsrRealizedNetEdgeUsd: number;
  }>;
}

export interface SubEngineEStackSummary {
  stack: "naive_1400k_public" | "static_jito_1400k" | "galahad_mega_jito_swqos";
  requestedCu: number;
  densityAdvantageOver1400kX: number;
  escapeBeatLiquidatorPct: number;
  victimLiquidatedPct: number;
  nonJitoLiquidationPct: number;
  meanLiquidatorProfitUsd: number;
  meanCollateralSavedUsd: number;
  meanTraderDensityVsHunterRatio: number;
}

export interface SubEngineFSearcherTier {
  searcherCountN: number;
  krishnaBidSharePct: number;
  validatorTipCapturePct: number;
  searcherRentDissipationPct: number;
  meanWinningSearcherNetProfitUsd: number;
  meanValidatorTipPaidUsd: number;
  publicOptimisticGriefRevertPct: number;
  jitoNoDontFrontGriefRevertPct: number;
  /** Legacy field name. Includes grief reverts on exposed Galahad fallback routes. */
  galahadIntraBundleGriefRevertPct: number;
}

export interface SolanaMevSandwichCombatResult {
  arena: "solana_mev_sandwich_combat";
  episodes: number;
  protocolCalibration: {
    validatorLeakCrossSlotProb: number;
    jitoLeaderShare: number;
    predictUsdcFeeBps: number;
    predictYesNoFeeBps: number;
    liquidationHunterCu: number;
    galahadPhoenixIocCu: number;
    phoenixLevels: number;
  };
  subEngineA_PmAmmTightSandwich: {
    stacks: SubEngineAStackSummary[];
    liveThinPoolCheck: {
      liquidityL: number;
      orderUsd: number;
      unprotectedMeanSlippagePct: number;
      unprotectedUsdcSandwichLossUsd: number;
      unprotectedYesNoSandwichLossUsd: number;
      galahadGuardrailRefusedPct: number;
      galahadLossUsd: number;
    };
    slippageParetoFrontier: SlippageParetoPoint[];
    paretoOptimalPublicSlippageBps: number;
    paretoOptimalGalahadSlippageBps: number;
  };
  subEngineB_PhoenixClobEscapeSandwich: {
    stacks: SubEngineBStackSummary[];
  };
  subEngineC_WideCrossSlotValidatorLeak: {
    colludingValidatorStakeSharePct: number;
    stacks: SubEngineCStackSummary[];
  };
  subEngineD_AtomicBackrunAndInterLeg: SubEngineDSummary;
  subEngineE_LiquidationHuntingRace: {
    hunterCu: number;
    hunterMaxTipSharePct: number;
    stacks: SubEngineEStackSummary[];
  };
  subEngineF_MultiSearcherBiddingWar: {
    bySearcherCount: SubEngineFSearcherTier[];
  };
  keyFinding: string;
}

/**
 * Executes Arena 20 (`solana_mev_sandwich_combat`) across `episodes` seeded Monte Carlo episodes
 * (default `1,000`), evaluating all 6 real mechanistic Solana MEV combat sub-engines with Common Random Numbers.
 */
export function runSolanaMevSandwichCombat(
  parentRng: SeededRng,
  episodes = 1000,
): SolanaMevSandwichCombatResult {
  const rng = parentRng.fork(20_001);

  /* --------------------------------------------------------------------------
   * SUB-ENGINE A: Tight Intra-Slot Sandwiches (`$PREDICT` pm-AMM) + Pareto Frontier
   * ------------------------------------------------------------------------*/
  const stackIds: readonly MevCombatStackId[] = [
    "unprotected_public_500bps",
    "tight_50bps_public",
    "jito_no_dontfront_50bps",
    "galahad_full_mev_shield",
  ];

  interface SubAAcc {
    routed: number;
    thinRefused: number;
    sandwiched: number;
    intraBundleSandwiched: number;
    residualSandwiched: number;
    extraSlips: number[];
    victimLosses: number[];
    searcherProfits: number[];
    usdcCount: number;
    usdcSandwiched: number;
    usdcLosses: number[];
    usdcProfits: number[];
    yesNoCount: number;
    yesNoSandwiched: number;
    yesNoLosses: number[];
    yesNoProfits: number[];
  }
  const makeSubAAcc = (): SubAAcc => ({
    routed: 0,
    thinRefused: 0,
    sandwiched: 0,
    intraBundleSandwiched: 0,
    residualSandwiched: 0,
    extraSlips: [],
    victimLosses: [],
    searcherProfits: [],
    usdcCount: 0,
    usdcSandwiched: 0,
    usdcLosses: [],
    usdcProfits: [],
    yesNoCount: 0,
    yesNoSandwiched: 0,
    yesNoLosses: [],
    yesNoProfits: [],
  });
  const accA = new Map<MevCombatStackId, SubAAcc>(stackIds.map((s) => [s, makeSubAAcc()]));

  // Pre-seed Pareto accumulators across 6 slippage levels `[10, 25, 50, 100, 300, 500]` bps
  const paretoLevels = [10, 25, 50, 100, 300, 500] as const;
  const paretoAcc = paretoLevels.map((bps) => ({
    bps,
    pubSand: 0,
    pubLoss: [] as number[],
    pubProf: [] as number[],
    pubRev: 0,
    pubRevCost: [] as number[],
    pubNetCost: [] as number[],
    galSand: 0,
    galLoss: [] as number[],
    galProf: [] as number[],
    galRev: 0,
    galRevCost: [] as number[],
    galNetCost: [] as number[],
  }));

  for (let ep = 0; ep < episodes; ep++) {
    // Active pool liquidity: 60% healthy deep pools (`L in [25,000, 65,000]`, order/L <= 0.01 routed by Galahad!)
    // + 40% thin-to-medium pools (`L in [500, 18,000]`, testing both USDC thin-pool drain and depth-gate refusal!)
    const isHealthyPool = rng.bernoulli(0.60);
    const liquidityL = isHealthyPool
      ? rng.uniform(25_000, 65_000)
      : 10 ** rng.uniform(Math.log10(500), Math.log10(18_000));
    const pNo0 = rng.uniform(0.18, 0.45);
    const orderUsd = isHealthyPool ? rng.uniform(100, 250) : rng.uniform(200, 900);
    // 50% USDC rail (200 bps), 50% 0-bps YES<->NO rail
    const rail: "usdc" | "yes_no" = rng.bernoulli(0.50) ? "usdc" : "yes_no";

    // Common Random Numbers for network/validator conditions
    const publicObserved = rng.bernoulli(PUBLIC_RPC_MEV_OBSERVATION_PROB);
    const isJitoSlot = rng.bernoulli(JITO_LEADER_SHARE);
    const swqosObserved = rng.bernoulli(SWQOS_PRIVATE_MEV_OBSERVATION_PROB);
    const validatorCrossSlotLeak = rng.bernoulli(VALIDATOR_LEAK_CROSS_SLOT_PROB);
    const slotVolAnnual = rng.uniform(0.85, 2.20);
    const crossSlotSeed = rng.nextUint32();
    const orderFrictionUsd = rng.uniform(0.15, 0.40);

    // Evaluate all 4 stacks on identical CRN episode
    const configsA: ReadonlyArray<{
      id: MevCombatStackId;
      slipBps: number;
      usesJito: boolean;
      useJitoDontFront: boolean;
      dualPathSwqos: boolean;
      enforceDepthGate: boolean;
    }> = [
      {
        id: "unprotected_public_500bps",
        slipBps: 500,
        usesJito: false,
        useJitoDontFront: false,
        dualPathSwqos: false,
        enforceDepthGate: false,
      },
      {
        id: "tight_50bps_public",
        slipBps: rail === "usdc" ? 50 : 15,
        usesJito: false,
        useJitoDontFront: false,
        dualPathSwqos: false,
        enforceDepthGate: false,
      },
      {
        id: "jito_no_dontfront_50bps",
        slipBps: rail === "usdc" ? 50 : 15,
        usesJito: true,
        useJitoDontFront: false,
        dualPathSwqos: false,
        enforceDepthGate: false,
      },
      {
        id: "galahad_full_mev_shield",
        slipBps: rail === "usdc" ? 50 : 15,
        usesJito: true,
        useJitoDontFront: true,
        dualPathSwqos: true,
        enforceDepthGate: true,
      },
    ];

    // Cache mechanistic sandwich by `slipBps` within episode so identical quotes reuse exact result
    const sandCache = new Map<number, MechanisticPmAmmSandwichResult>();
    const getSand = (slipBps: number) => {
      let s = sandCache.get(slipBps);
      if (!s) {
        s = simulateMechanisticPmAmmSandwich({
          pNo0,
          liquidityL,
          orderUsd,
          slippageBps: slipBps,
          rail,
          txFeeUsd: DEFAULT_SOLANA_SANDWICH_TX_FEE_USD,
          searcherTipShare: DEFAULT_SEARCHER_TIP_SHARE,
        });
        sandCache.set(slipBps, s);
      }
      return s;
    };

    for (const cfg of configsA) {
      const a = accA.get(cfg.id)!;
      if (cfg.enforceDepthGate) {
        const guard = checkShieldPoolGuardrail({
          orderUsd,
          liquidityL,
          feeBps: LIVE_PREDICT_USDC_FEE_BPS,
          maxSlippageBps: cfg.slipBps,
          isYesNoRail: rail === "yes_no",
          maxOrderToLRatio: 0.01,
        });
        if (!guard.allowed) {
          a.thinRefused++;
          a.extraSlips.push(0);
          a.victimLosses.push(orderFrictionUsd);
          a.searcherProfits.push(0);
          if (rail === "usdc") {
            a.usdcCount++;
            a.usdcLosses.push(orderFrictionUsd);
            a.usdcProfits.push(0);
          } else {
            a.yesNoCount++;
            a.yesNoLosses.push(orderFrictionUsd);
            a.yesNoProfits.push(0);
          }
          continue;
        }
      }

      a.routed++;
      let victimLoss = 0;
      let searcherProf = 0;
      let extraSlip = 0;
      let intraSand = false;
      let residSand = false;

      if (!cfg.usesJito) {
        if (publicObserved) {
          const s = getSand(cfg.slipBps);
          if (s.attackProfitable) {
            intraSand = true;
            victimLoss = s.victimLossUsd;
            searcherProf = s.searcherNetProfitUsd;
            extraSlip = s.victimExtraSlippageBps;
          }
        }
      } else if (!cfg.useJitoDontFront) {
        // Jito bundle WITHOUT `jitodontfront`: intra-bundle searchers wrap `[frontrun, victim, backrun]`
        // on Jito slots (95%), and public fallback on non-Jito slots (5%)!
        const exposed = isJitoSlot || publicObserved;
        if (exposed) {
          const s = getSand(cfg.slipBps);
          if (s.attackProfitable) {
            intraSand = true;
            victimLoss = s.victimLossUsd;
            searcherProf = s.searcherNetProfitUsd;
            extraSlip = s.victimExtraSlippageBps;
          }
        }
      } else {
        // Galahad full MEV shield: `jitodontfront` blocks 100% of intra-bundle frontruns!
        // Honest residual: 4% wide cross-slot validator leak (`arXiv:2609.28115`) OR 5% non-Jito SWQoS (25% obs)!
        if (isJitoSlot && validatorCrossSlotLeak) {
          const wide = simulateWideCrossSlotSandwich({
            rng: new SeededRng(crossSlotSeed),
            venue: "pmamm",
            pNo0,
            liquidityL,
            orderUsd,
            slippageBps: cfg.slipBps,
            rail,
            slotDriftVolAnnual: slotVolAnnual,
          });
          if (wide.victimRevertedSafely) {
            victimLoss = orderFrictionUsd;
            searcherProf = wide.searcherNetProfitUsd;
          } else if (wide.attackAttempted && wide.victimLossUsd > 1e-6) {
            residSand = true;
            victimLoss = wide.victimLossUsd;
            searcherProf = wide.searcherNetProfitUsd;
            extraSlip = (victimLoss / orderUsd) * 10_000;
          }
        } else if (!isJitoSlot && cfg.dualPathSwqos && swqosObserved) {
          const s = getSand(cfg.slipBps);
          if (s.attackProfitable) {
            residSand = true;
            victimLoss = s.victimLossUsd;
            searcherProf = s.searcherNetProfitUsd;
            extraSlip = s.victimExtraSlippageBps;
          }
        }
      }

      if (intraSand || residSand) a.sandwiched++;
      if (intraSand) a.intraBundleSandwiched++;
      if (residSand) a.residualSandwiched++;
      a.extraSlips.push(extraSlip);
      a.victimLosses.push(victimLoss);
      a.searcherProfits.push(searcherProf);
      if (rail === "usdc") {
        a.usdcCount++;
        if (intraSand || residSand) a.usdcSandwiched++;
        a.usdcLosses.push(victimLoss);
        a.usdcProfits.push(searcherProf);
      } else {
        a.yesNoCount++;
        if (intraSand || residSand) a.yesNoSandwiched++;
        a.yesNoLosses.push(victimLoss);
        a.yesNoProfits.push(searcherProf);
      }
    }

    // 6-point Slippage Pareto Frontier on healthy active pools (`L in [30,000, 60,000]`, order/L <= 0.01)
    // using realistic 400ms digital-put price diffusion + REAL `quoteSwap` concurrent organic pool flow!
    if (ep < Math.min(episodes, 400)) {
      const pL = rng.uniform(30_000, 60_000);
      const pOrder = rng.uniform(180, 260);
      const p0 = digitalPutProbBS(LIVE_SOL_SPOT, LIVE_SOL_SPOT * 0.94, 0.85, 7 / 365);
      // Real 400ms SOL volatility (calm 0.85..1.5, 25% burst 2.0..3.8) + occasional 400ms micro-jump
      const dtYears = SOL_SLOT_SECONDS / SECONDS_PER_YEAR;
      const burstSigma = rng.bernoulli(0.25) ? rng.uniform(2.0, 3.8) : rng.uniform(0.85, 1.5);
      const spotRet =
        rng.normal(0, burstSigma * Math.sqrt(dtYears)) +
        (rng.bernoulli(0.08) ? rng.normal(0, 0.0014) : 0);
      const pDriftedSpot = digitalPutProbBS(
        LIVE_SOL_SPOT * Math.exp(spotRet),
        LIVE_SOL_SPOT * 0.94,
        0.85,
        7 / 365,
      );
      // Concurrent 400ms organic flow (45% chance of `$15..$70` trade executing ahead in same slot) via REAL `quoteSwap`!
      // On `L in [30,000, 60,000]`, this shifts `pNo` by ~5..35 bps in 400ms — calibrating real 1-slot quote drift!
      let pDrifted = pDriftedSpot;
      if (rng.bernoulli(0.45)) {
        const bgDir = rng.bernoulli(0.5) ? 1 : -1;
        const bgNoQty = (rng.uniform(15, 70) / pDriftedSpot) * bgDir;
        pDrifted = quoteSwap(pDriftedSpot, pL, bgNoQty, LIVE_PREDICT_USDC_FEE_BPS).nextPrice;
      }
      const adverseDriftBps = Math.max(0, ((pDrifted - p0) / p0) * 10_000);
      const revertDelayCostUsd = rng.uniform(0.15, 0.40);

      // Mix 50/50 YES<->NO and USDC on Pareto curve so both fee walls and 0-bps bypass appear authentically!
      const pRail: "usdc" | "yes_no" = ep % 2 === 0 ? "yes_no" : "usdc";

      for (const pt of paretoAcc) {
        const volReverted = adverseDriftBps > pt.bps;
        const revCost = volReverted ? revertDelayCostUsd : 0;

        // Public unprotected
        let pubLoss = 0;
        let pubProf = 0;
        if (!volReverted && publicObserved) {
          const s = simulateMechanisticPmAmmSandwich({
            pNo0: p0,
            liquidityL: pL,
            orderUsd: pOrder,
            slippageBps: pt.bps,
            rail: pRail,
          });
          if (s.attackProfitable) {
            pt.pubSand++;
            pubLoss = s.victimLossUsd;
            pubProf = s.searcherNetProfitUsd;
          }
        }
        if (volReverted) pt.pubRev++;
        pt.pubLoss.push(pubLoss);
        pt.pubProf.push(pubProf);
        pt.pubRevCost.push(revCost);
        pt.pubNetCost.push(pubLoss + revCost);

        // Galahad full shield (`jitodontfront` blocks intra-bundle; only 4% wide cross-slot + 5%*25% SWQoS residual)
        let galLoss = 0;
        let galProf = 0;
        let galReverted = volReverted;
        if (!volReverted && ((isJitoSlot && validatorCrossSlotLeak) || (!isJitoSlot && swqosObserved))) {
          const wide = simulateWideCrossSlotSandwich({
            rng: new SeededRng((crossSlotSeed ^ (pt.bps * 2654435761)) >>> 0),
            venue: "pmamm",
            pNo0: p0,
            liquidityL: pL,
            orderUsd: pOrder,
            slippageBps: pt.bps,
            rail: pRail,
            slotDriftVolAnnual: burstSigma,
          });
          galReverted = wide.victimRevertedSafely;
          if (galReverted) galProf = wide.searcherNetProfitUsd;
          if (wide.attackAttempted && !galReverted && wide.victimLossUsd > 1e-6) {
            pt.galSand++;
            galLoss = wide.victimLossUsd;
            galProf = wide.searcherNetProfitUsd;
          }
        }
        if (galReverted) pt.galRev++;
        const galRevertCost = galReverted ? revertDelayCostUsd : 0;
        pt.galLoss.push(galLoss);
        pt.galProf.push(galProf);
        pt.galRevCost.push(galRevertCost);
        pt.galNetCost.push(galLoss + galRevertCost);
      }
    }
  }

  // Dedicated live mainnet thin-pool check (`L = 1.3946` from Arena 2)
  const thinOrderUsd = 250;
  const thinPNo = 0.28;
  const thinBase = quoteBuyNoForUsdc(thinPNo, LIVE_PREDICT_THIN_L, thinOrderUsd, LIVE_PREDICT_USDC_FEE_BPS);
  const thinUsdcSand = simulateMechanisticPmAmmSandwich({
    pNo0: thinPNo,
    liquidityL: LIVE_PREDICT_THIN_L,
    orderUsd: thinOrderUsd,
    slippageBps: 500,
    rail: "usdc",
  });
  const thinYesNoSand = simulateMechanisticPmAmmSandwich({
    pNo0: thinPNo,
    liquidityL: LIVE_PREDICT_THIN_L,
    orderUsd: thinOrderUsd,
    slippageBps: 500,
    rail: "yes_no",
  });
  const thinGuard = checkShieldPoolGuardrail({
    orderUsd: thinOrderUsd,
    liquidityL: LIVE_PREDICT_THIN_L,
    feeBps: LIVE_PREDICT_USDC_FEE_BPS,
    maxSlippageBps: 50,
    isYesNoRail: false,
    maxOrderToLRatio: 0.01,
  });

  const subEngineAStacks: SubEngineAStackSummary[] = stackIds.map((id) => {
    const a = accA.get(id)!;
    const denom = Math.max(1, a.routed);
    return {
      stack: id,
      routedEpisodePct: round((a.routed / episodes) * 100, 2),
      thinPoolRefusedPct: round((a.thinRefused / episodes) * 100, 2),
      sandwichRatePct: round((a.sandwiched / denom) * 100, 2),
      intraBundleSandwichRatePct: round((a.intraBundleSandwiched / denom) * 100, 2),
      residualWideOrSwqosSandwichRatePct: round((a.residualSandwiched / denom) * 100, 2),
      meanVictimExtraSlipBps: round(mean(a.extraSlips), 2),
      meanVictimLossUsd: round(mean(a.victimLosses), 3),
      p95VictimLossUsd: round(quantile(a.victimLosses, 0.95), 3),
      meanSearcherNetProfitUsd: round(mean(a.searcherProfits), 3),
      usdcRail: {
        sandwichRatePct: round((a.usdcSandwiched / Math.max(1, a.usdcCount)) * 100, 2),
        meanVictimLossUsd: round(mean(a.usdcLosses), 3),
        meanSearcherNetProfitUsd: round(mean(a.usdcProfits), 3),
      },
      yesNoRail: {
        sandwichRatePct: round((a.yesNoSandwiched / Math.max(1, a.yesNoCount)) * 100, 2),
        meanVictimLossUsd: round(mean(a.yesNoLosses), 3),
        meanSearcherNetProfitUsd: round(mean(a.yesNoProfits), 3),
      },
    };
  });

  const paretoN = Math.max(1, paretoAcc[0].pubNetCost.length);
  const slippageParetoFrontier: SlippageParetoPoint[] = paretoAcc.map((pt) => ({
    slippageBps: pt.bps,
    publicUnprotected: {
      sandwichRatePct: round((pt.pubSand / paretoN) * 100, 2),
      meanVictimLossUsd: round(mean(pt.pubLoss), 4),
      meanSearcherNetProfitUsd: round(mean(pt.pubProf), 4),
      volRevertGriefRatePct: round((pt.pubRev / paretoN) * 100, 2),
      meanVolRevertCostUsd: round(mean(pt.pubRevCost), 4),
      netVictimCostUsd: round(mean(pt.pubNetCost), 4),
    },
    galahadFullShield: {
      sandwichRatePct: round((pt.galSand / paretoN) * 100, 2),
      meanVictimLossUsd: round(mean(pt.galLoss), 4),
      meanSearcherNetProfitUsd: round(mean(pt.galProf), 4),
      volRevertGriefRatePct: round((pt.galRev / paretoN) * 100, 2),
      meanVolRevertCostUsd: round(mean(pt.galRevCost), 4),
      netVictimCostUsd: round(mean(pt.galNetCost), 4),
    },
  }));

  let paretoOptPub = slippageParetoFrontier[0];
  let paretoOptGal = slippageParetoFrontier[0];
  for (const pt of slippageParetoFrontier) {
    if (pt.publicUnprotected.netVictimCostUsd < paretoOptPub.publicUnprotected.netVictimCostUsd) {
      paretoOptPub = pt;
    }
    if (pt.galahadFullShield.netVictimCostUsd < paretoOptGal.galahadFullShield.netVictimCostUsd) {
      paretoOptGal = pt;
    }
  }

  /* --------------------------------------------------------------------------
   * SUB-ENGINE B: Real Phoenix Rise L2 CLOB Escape Sandwich Combat (143 levels)
   * ------------------------------------------------------------------------*/
  interface SubBAcc {
    sandwiched: number;
    intraBundleSandwiched: number;
    extraSlips: number[];
    extraLosses: number[];
    survived: number;
    fillPcts: number[];
    searcherProfits: number[];
  }
  const makeSubBAcc = (): SubBAcc => ({
    sandwiched: 0,
    intraBundleSandwiched: 0,
    extraSlips: [],
    extraLosses: [],
    survived: 0,
    fillPcts: [],
    searcherProfits: [],
  });
  const accB = new Map<MevCombatStackId, SubBAcc>(stackIds.map((s) => [s, makeSubBAcc()]));

  for (let ep = 0; ep < episodes; ep++) {
    const entryPrice = LIVE_SOL_SPOT;
    const sizeSol = rng.uniform(320, 720);
    const collateralUsd = (sizeSol * entryPrice) / 12; // 12x SOL-PERP long
    const shockPct = rng.uniform(6.0, 6.7); // severe flash crash right at 12x liquidation edge (-6.46% naive liq)
    const aftershockPct = rng.uniform(0.8, 1.5);
    const crashMark = entryPrice * (1 - shockPct / 100);
    const aftershockMark = crashMark * (1 - aftershockPct / 100);
    const maxSweepFrac = rng.uniform(0.28, 0.48);
    const searcherTipUsd = rng.uniform(0.20, 0.75);

    // Crash-thinned Phoenix L2 book (8%..18% of calm depth surviving flash-crash MM pullback)
    const book = buildLiveShapedPhoenixBook({
      markPrice: crashMark,
      depthMultiplier: rng.uniform(0.08, 0.18),
      rng,
      jitterFraction: 0.12,
    });

    // Real Exit-Width plan from `@galahad/math-core` (for both stressed sizing and live anti-sandwich limit price!)
    const plannedAftershockPct = 1.25;
    const ew = solveExitWidth(
      book,
      "long",
      sizeSol,
      entryPrice,
      collateralUsd,
      0.04,
      [{ depthRetention: 0.35, adverseMarkShockPct: plannedAftershockPct }],
    );
    const reduceQty = ew.recommendedReduceQty ?? sizeSol;
    // Derive the limit from the less stressed book so it leaves more room to fill.
    const ewLive = solveExitWidth(
      book,
      "long",
      sizeSol,
      entryPrice,
      collateralUsd,
      0.04,
      [{ depthRetention: 0.85, adverseMarkShockPct: plannedAftershockPct }],
    );
    const tightLimitPrice = ewLive.recommendedLimitPrice ?? ew.recommendedLimitPrice;

    const publicObserved = rng.bernoulli(PUBLIC_RPC_MEV_OBSERVATION_PROB);
    const isJitoSlot = rng.bernoulli(JITO_LEADER_SHARE);
    const swqosObserved = rng.bernoulli(SWQOS_PRIVATE_MEV_OBSERVATION_PROB);
    const validatorCrossSlotLeak = rng.bernoulli(VALIDATOR_LEAK_CROSS_SLOT_PROB);
    const wideSeed = rng.nextUint32();

    // Compute real Phoenix CLOB sandwich under uncapped market IOC vs tight limit-capped IOC
    const uncapSand = simulateMechanisticPhoenixSandwich({
      book,
      victimSizeSol: reduceQty,
      victimEntryPrice: entryPrice,
      victimCollateralUsd: collateralUsd,
      markPrice: crashMark,
      aftershockMark,
      limitPrice: null,
      maxSweepFrac,
      searcherTipUsd,
    });
    const limSand = simulateMechanisticPhoenixSandwich({
      book,
      victimSizeSol: reduceQty,
      victimEntryPrice: entryPrice,
      victimCollateralUsd: collateralUsd,
      markPrice: crashMark,
      aftershockMark,
      limitPrice: tightLimitPrice,
      maxSweepFrac,
      searcherTipUsd,
    });

    // Unattacked baseline with tightLimitPrice (for Galahad clean slot)
    const cleanBids = cloneLevels(book.bids);
    const cleanExec = executeBookWalk(
      cleanBids,
      reduceQty,
      "sell_into_bids",
      crashMark,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      tightLimitPrice,
    );
    const cleanPost = evaluateLongPostEscape(
      sizeSol,
      entryPrice,
      collateralUsd,
      aftershockMark,
      cleanExec,
      LIVE_PHOENIX_MMR,
    );
    const cleanFillPct = reduceQty > 0 ? (cleanExec.filledQty / reduceQty) * 100 : 100;

    // 1. unprotected_public_500bps (market IOC, no limit, public RPC)
    {
      const a = accB.get("unprotected_public_500bps")!;
      if (publicObserved && uncapSand.attackProfitable) {
        a.sandwiched++;
        a.intraBundleSandwiched++;
        a.extraSlips.push(uncapSand.victimExtraSlipBps);
        a.extraLosses.push(uncapSand.victimExtraLossUsd);
        if (uncapSand.victimSurvived) a.survived++;
        a.fillPcts.push(uncapSand.victimFillPct);
        a.searcherProfits.push(uncapSand.searcherNetProfitUsd);
      } else {
        a.extraSlips.push(0);
        a.extraLosses.push(0);
        if (uncapSand.victimBaselineSurvived) a.survived++;
        a.fillPcts.push(100);
        a.searcherProfits.push(0);
      }
    }

    // 2. tight_50bps_public (limit-protected IOC, public RPC, no jitodontfront)
    {
      const a = accB.get("tight_50bps_public")!;
      if (publicObserved && limSand.attackProfitable) {
        a.sandwiched++;
        a.intraBundleSandwiched++;
        a.extraSlips.push(limSand.victimExtraSlipBps);
        a.extraLosses.push(limSand.victimExtraLossUsd);
        if (limSand.victimSurvived) a.survived++;
        a.fillPcts.push(limSand.victimFillPct);
        a.searcherProfits.push(limSand.searcherNetProfitUsd);
      } else {
        a.extraSlips.push(0);
        a.extraLosses.push(0);
        if (cleanPost.survives) a.survived++;
        a.fillPcts.push(cleanFillPct);
        a.searcherProfits.push(0);
      }
    }

    // 3. jito_no_dontfront_50bps (limit-protected IOC, Jito bundle WITHOUT jitodontfront!)
    {
      const a = accB.get("jito_no_dontfront_50bps")!;
      if ((isJitoSlot || publicObserved) && limSand.attackProfitable) {
        a.sandwiched++;
        a.intraBundleSandwiched++;
        a.extraSlips.push(limSand.victimExtraSlipBps);
        a.extraLosses.push(limSand.victimExtraLossUsd);
        if (limSand.victimSurvived) a.survived++;
        a.fillPcts.push(limSand.victimFillPct);
        a.searcherProfits.push(limSand.searcherNetProfitUsd);
      } else {
        a.extraSlips.push(0);
        a.extraLosses.push(0);
        if (cleanPost.survives) a.survived++;
        a.fillPcts.push(cleanFillPct);
        a.searcherProfits.push(0);
      }
    }

    // 4. galahad_full_mev_shield (`jitodontfront` + `recommendedLimitPrice` + Dual-Path SWQoS)
    {
      const a = accB.get("galahad_full_mev_shield")!;
      if (isJitoSlot && validatorCrossSlotLeak) {
        const wide = simulateWideCrossSlotSandwich({
          rng: new SeededRng(wideSeed),
          venue: "phoenix",
          book,
          victimSizeSol: reduceQty,
          victimEntryPrice: entryPrice,
          victimCollateralUsd: collateralUsd,
          markPrice: crashMark,
          aftershockMark,
          limitPrice: tightLimitPrice,
          maxSweepFrac,
          slotDriftVolAnnual: 1.85,
        });
        if (wide.attackAttempted && !wide.victimRevertedSafely && wide.victimLossUsd > 1e-6) {
          a.sandwiched++;
          a.extraSlips.push((wide.victimLossUsd / Math.max(1, reduceQty * crashMark)) * 10_000);
          a.extraLosses.push(wide.victimLossUsd);
          a.searcherProfits.push(wide.searcherNetProfitUsd);
        } else {
          a.extraSlips.push(0);
          a.extraLosses.push(wide.victimRevertedSafely ? rng.uniform(0.15, 0.40) : 0);
          a.searcherProfits.push(wide.searcherNetProfitUsd);
        }
        const survives = wide.victimRevertedSafely
          ? collateralUsd + sizeSol * (aftershockMark - entryPrice) > sizeSol * aftershockMark * LIVE_PHOENIX_MMR
          : cleanPost.survives && wide.victimLossUsd < collateralUsd * 0.25;
        if (survives) a.survived++;
        a.fillPcts.push(wide.victimRevertedSafely ? 0 : cleanFillPct);
      } else if (!isJitoSlot && swqosObserved && limSand.attackProfitable) {
        a.sandwiched++;
        a.extraSlips.push(limSand.victimExtraSlipBps);
        a.extraLosses.push(limSand.victimExtraLossUsd);
        if (limSand.victimSurvived) a.survived++;
        a.fillPcts.push(limSand.victimFillPct);
        a.searcherProfits.push(limSand.searcherNetProfitUsd);
      } else {
        // Clean Jito slot with `jitodontfront`: 0% intra-bundle sandwich!
        a.extraSlips.push(0);
        a.extraLosses.push(0);
        if (cleanPost.survives) a.survived++;
        a.fillPcts.push(cleanFillPct);
        a.searcherProfits.push(0);
      }
    }
  }

  const subEngineBStacks: SubEngineBStackSummary[] = stackIds.map((id) => {
    const a = accB.get(id)!;
    return {
      stack: id,
      sandwichRatePct: round((a.sandwiched / episodes) * 100, 2),
      intraBundleSandwichRatePct: round((a.intraBundleSandwiched / episodes) * 100, 2),
      meanVictimExtraSlipBps: round(mean(a.extraSlips), 2),
      meanVictimExtraLossUsd: round(mean(a.extraLosses), 3),
      p95VictimExtraLossUsd: round(quantile(a.extraLosses, 0.95), 3),
      victimSurvivalRatePct: round((a.survived / episodes) * 100, 2),
      meanVictimFillPct: round(mean(a.fillPcts), 2),
      meanSearcherNetProfitUsd: round(mean(a.searcherProfits), 3),
    };
  });

  /* --------------------------------------------------------------------------
   * SUB-ENGINE C: Wide Multi-Slot Validator-Leak Sandwiches (`arXiv:2609.28115`)
   * ------------------------------------------------------------------------*/
  interface SubCAcc {
    attempted: number;
    revertedSafely: number;
    searcherNegEv: number;
    invLosses: number[];
    victimLosses: number[];
    searcherProfits: number[];
    pmCount: number;
    pmReverted: number;
    pmNegEv: number;
    pmVicLoss: number[];
    pmProf: number[];
    phCount: number;
    phReverted: number;
    phNegEv: number;
    phVicLoss: number[];
    phProf: number[];
  }
  const makeSubCAcc = (): SubCAcc => ({
    attempted: 0,
    revertedSafely: 0,
    searcherNegEv: 0,
    invLosses: [],
    victimLosses: [],
    searcherProfits: [],
    pmCount: 0,
    pmReverted: 0,
    pmNegEv: 0,
    pmVicLoss: [],
    pmProf: [],
    phCount: 0,
    phReverted: 0,
    phNegEv: 0,
    phVicLoss: [],
    phProf: [],
  });
  const accCUnp = makeSubCAcc();
  const accCGal = makeSubCAcc();

  for (let ep = 0; ep < episodes; ep++) {
    const isPmAmm = ep % 2 === 0;
    // Volatile MEV-slot annualized vol: `2.0..4.5` on pm-AMM active slots; `6.0..14.0` (~7–16 bps/400ms slot)
    // during live `-6%` Phoenix flash-crash liquidation minutes (Arena 11/15 CEX-DEX volatility)!
    const slotVol = isPmAmm ? rng.uniform(2.0, 4.5) : rng.uniform(6.0, 14.0);
    const seedUnp = rng.nextUint32();

    if (isPmAmm) {
      // Sample healthy-to-moderate pools (`L in [25,000, 55,000]` so Galahad depth gate passes and we test pure slippage defense!)
      const pNo0 = rng.uniform(0.20, 0.42);
      const liquidityL = rng.uniform(25_000, 55_000);
      const orderUsd = rng.uniform(150, 250);
      const rail: "usdc" | "yes_no" = rng.bernoulli(0.35) ? "usdc" : "yes_no";

      // Use identical 400ms diffusion draw via `new SeededRng(seedUnp)` for both stacks (CRN)
      const rUnp = simulateWideCrossSlotSandwich({
        rng: new SeededRng(seedUnp),
        venue: "pmamm",
        pNo0,
        liquidityL,
        orderUsd,
        slippageBps: 500,
        rail,
        slotDriftVolAnnual: slotVol,
      });
      const rGal = simulateWideCrossSlotSandwich({
        rng: new SeededRng(seedUnp),
        venue: "pmamm",
        pNo0,
        liquidityL,
        orderUsd,
        slippageBps: rail === "usdc" ? 50 : 15,
        rail,
        slotDriftVolAnnual: slotVol,
      });

      const recordC = (acc: SubCAcc, r: WideCrossSlotSandwichResult) => {
        if (r.attackAttempted) acc.attempted++;
        if (r.victimRevertedSafely) acc.revertedSafely++;
        if (r.searcherLostMoney) acc.searcherNegEv++;
        acc.invLosses.push(r.searcherInventoryLossUsd);
        acc.victimLosses.push(r.victimLossUsd);
        acc.searcherProfits.push(r.searcherNetProfitUsd);
        acc.pmCount++;
        if (r.victimRevertedSafely) acc.pmReverted++;
        if (r.searcherLostMoney) acc.pmNegEv++;
        acc.pmVicLoss.push(r.victimLossUsd);
        acc.pmProf.push(r.searcherNetProfitUsd);
      };
      recordC(accCUnp, rUnp);
      recordC(accCGal, rGal);
    } else {
      const entryPrice = LIVE_SOL_SPOT;
      const sizeSol = rng.uniform(320, 680);
      const collateralUsd = (sizeSol * entryPrice) / 12;
      const shockPct = rng.uniform(5.2, 6.2);
      const aftershockPct = rng.uniform(0.7, 1.5);
      const crashMark = entryPrice * (1 - shockPct / 100);
      const aftershockMark = crashMark * (1 - aftershockPct / 100);
      const maxSweepFrac = rng.uniform(0.28, 0.48);
      const book = buildLiveShapedPhoenixBook({
        markPrice: crashMark,
        depthMultiplier: rng.uniform(0.08, 0.16),
        rng,
        jitterFraction: 0.10,
      });
      const ew = solveExitWidth(
        book,
        "long",
        sizeSol,
        entryPrice,
        collateralUsd,
        0.04,
        [{ depthRetention: 0.35, adverseMarkShockPct: 1.1 }],
      );
      const reduceQty = ew.recommendedReduceQty ?? sizeSol;
      const ewLive = solveExitWidth(
        book,
        "long",
        sizeSol,
        entryPrice,
        collateralUsd,
        0.04,
        [{ depthRetention: 0.85, adverseMarkShockPct: 1.1 }],
      );
      const tightLimitPrice = ewLive.recommendedLimitPrice ?? ew.recommendedLimitPrice;

      const rUnp = simulateWideCrossSlotSandwich({
        rng: new SeededRng(seedUnp),
        venue: "phoenix",
        book,
        victimSizeSol: reduceQty,
        victimEntryPrice: entryPrice,
        victimCollateralUsd: collateralUsd,
        markPrice: crashMark,
        aftershockMark,
        limitPrice: null,
        maxSweepFrac,
        slotDriftVolAnnual: slotVol,
      });
      const rGal = simulateWideCrossSlotSandwich({
        rng: new SeededRng(seedUnp),
        venue: "phoenix",
        book,
        victimSizeSol: reduceQty,
        victimEntryPrice: entryPrice,
        victimCollateralUsd: collateralUsd,
        markPrice: crashMark,
        aftershockMark,
        limitPrice: tightLimitPrice,
        maxSweepFrac,
        slotDriftVolAnnual: slotVol,
      });

      const recordC = (acc: SubCAcc, r: WideCrossSlotSandwichResult) => {
        if (r.attackAttempted) acc.attempted++;
        if (r.victimRevertedSafely) acc.revertedSafely++;
        if (r.searcherLostMoney) acc.searcherNegEv++;
        acc.invLosses.push(r.searcherInventoryLossUsd);
        acc.victimLosses.push(r.victimLossUsd);
        acc.searcherProfits.push(r.searcherNetProfitUsd);
        acc.phCount++;
        if (r.victimRevertedSafely) acc.phReverted++;
        if (r.searcherLostMoney) acc.phNegEv++;
        acc.phVicLoss.push(r.victimLossUsd);
        acc.phProf.push(r.searcherNetProfitUsd);
      };
      recordC(accCUnp, rUnp);
      recordC(accCGal, rGal);
    }
  }

  const finalizeC = (
    stack: "unprotected_500bps" | "galahad_full_mev_shield",
    acc: SubCAcc,
  ): SubEngineCStackSummary => {
    const condVicLoss = mean(acc.victimLosses);
    return {
      stack,
      conditionalLeakedSlots: episodes,
      attackAttemptedPct: round((acc.attempted / episodes) * 100, 2),
      victimRevertedSafelyPct: round((acc.revertedSafely / Math.max(1, acc.attempted)) * 100, 2),
      searcherNegativeEvPct: round((acc.searcherNegEv / Math.max(1, acc.attempted)) * 100, 2),
      meanSearcherInventoryLossUsd: round(mean(acc.invLosses), 4),
      meanVictimLossUsd: round(condVicLoss, 3),
      meanSearcherNetProfitUsd: round(mean(acc.searcherProfits), 3),
      unconditionalBlendedVictimLossUsd: round(condVicLoss * VALIDATOR_LEAK_CROSS_SLOT_PROB, 4),
      byVenue: {
        pmamm: {
          victimRevertedSafelyPct: round((acc.pmReverted / Math.max(1, acc.pmCount)) * 100, 2),
          searcherNegativeEvPct: round((acc.pmNegEv / Math.max(1, acc.pmCount)) * 100, 2),
          meanVictimLossUsd: round(mean(acc.pmVicLoss), 4),
          meanSearcherNetProfitUsd: round(mean(acc.pmProf), 4),
        },
        phoenix: {
          victimRevertedSafelyPct: round((acc.phReverted / Math.max(1, acc.phCount)) * 100, 2),
          searcherNegativeEvPct: round((acc.phNegEv / Math.max(1, acc.phCount)) * 100, 2),
          meanVictimLossUsd: round(mean(acc.phVicLoss), 3),
          meanSearcherNetProfitUsd: round(mean(acc.phProf), 3),
        },
      },
    };
  };

  /* --------------------------------------------------------------------------
   * SUB-ENGINE D: Atomic Backruns (`jitodontfront` Reality Check) & 2-Leg Inter-Leg
   * ------------------------------------------------------------------------*/
  let singleBackrunLandedCount = 0;
  const singleBackrunVicExtra: number[] = [];
  const singleBackrunLpLvr: number[] = [];

  const modesD = [
    "unbundled_2leg",
    "jito_no_dontfront_2leg",
    "galahad_atomic_dontfront_2leg",
  ] as const;
  const accD = new Map<
    (typeof modesD)[number],
    {
      interAttacked: number;
      interVicLosses: number[];
      interSearchProfs: number[];
      lmsrPreservedRatios: number[];
      lmsrRealizedEdges: number[];
    }
  >(
    modesD.map((m) => [
      m,
      {
        interAttacked: 0,
        interVicLosses: [],
        interSearchProfs: [],
        lmsrPreservedRatios: [],
        lmsrRealizedEdges: [],
      },
    ]),
  );

  // Threshold-ladder 2-leg admissible worlds: `{S <= K2} => {S <= K1}` forbids `[0, 1]`
  const ladderWorlds = [
    [0, 0],
    [1, 0],
    [1, 1],
  ];

  for (let ep = 0; ep < episodes; ep++) {
    const pNo0 = rng.uniform(0.22, 0.44);
    const liquidityL = rng.uniform(8_000, 45_000);
    const leg1Usd = rng.uniform(200, 900);
    const leg2Usd = rng.uniform(200, 900);
    const slipBps = rng.uniform(40, 120);

    // Real 2-leg threshold-ladder holonomy arb via `@galahad/math-core` `projectLmsr`
    const p1 = rng.uniform(0.28, 0.42);
    const mispricing = rng.uniform(0.035, 0.085); // `p2 > p1` violates threshold ladder!
    const p2 = clamp(p1 + mispricing, 0.05, 0.92);
    const lmsrB = rng.uniform(250, 700);
    const lmsrProj = projectLmsr([p1, p2], ladderWorlds, lmsrB, 0.5, 1e-8);
    const atomicLmsrEdgeUsd = Math.max(0, lmsrProj.netProfitUsd);
    const lmsrLeg2Notional = Math.max(80, Math.abs(lmsrProj.deltaQ[1]) * p2);

    const resUnb = simulateAtomicBackrunAndInterLeg({
      pNo0,
      liquidityL,
      leg1OrderUsd: leg1Usd,
      leg2OrderUsd: leg2Usd,
      bundledAtomic: false,
      useJitoDontFront: false,
      slippageBps: slipBps,
    });
    const resJitoNoDf = simulateAtomicBackrunAndInterLeg({
      pNo0,
      liquidityL,
      leg1OrderUsd: leg1Usd,
      leg2OrderUsd: leg2Usd,
      bundledAtomic: true,
      useJitoDontFront: false,
      slippageBps: slipBps,
    });
    // A missed or leaked bundle exposes the legs only when the non-atomic retry is observed.
    const jitoLeader = rng.bernoulli(JITO_LEADER_SHARE);
    const galahadInterExposed = jitoLeader
      ? rng.bernoulli(VALIDATOR_LEAK_CROSS_SLOT_PROB)
      : rng.bernoulli(SWQOS_PRIVATE_MEV_OBSERVATION_PROB);
    const resGalahad = galahadInterExposed ? resUnb : simulateAtomicBackrunAndInterLeg({
      pNo0,
      liquidityL,
      leg1OrderUsd: leg1Usd,
      leg2OrderUsd: leg2Usd,
      bundledAtomic: true,
      useJitoDontFront: true,
      slippageBps: slipBps,
    });

    // Single-leg backrun reality check (even on Galahad with `jitodontfront = true`!)
    if (resGalahad.singleLegBackrunLanded) singleBackrunLandedCount++;
    singleBackrunVicExtra.push(resGalahad.singleLegBackrunVictimExtraSlipUsd);
    singleBackrunLpLvr.push(resGalahad.singleLegBackrunLpLvrUsd);

    // Also compute real Leg-2 inter-leg erosion on the `projectLmsr` trade!
    const lmsrLeg2Attack = simulateMechanisticPmAmmSandwich({
      pNo0: p2,
      liquidityL,
      orderUsd: lmsrLeg2Notional,
      slippageBps: slipBps,
      rail: "yes_no",
    });

    const recordD = (
      mode: (typeof modesD)[number],
      r: AtomicBackrunAndInterLegResult,
      interExposed: boolean,
    ) => {
      const a = accD.get(mode)!;
      if (r.interLegAttackLanded) a.interAttacked++;
      a.interVicLosses.push(r.interLegVictimLossUsd);
      a.interSearchProfs.push(r.interLegSearcherNetProfitUsd);
      const lmsrDrain = interExposed ? lmsrLeg2Attack.victimLossUsd : 0;
      const realized = atomicLmsrEdgeUsd - lmsrDrain;
      a.lmsrRealizedEdges.push(realized);
      a.lmsrPreservedRatios.push(
        atomicLmsrEdgeUsd > 1e-6 ? clamp(realized / atomicLmsrEdgeUsd, -1, 1) * 100 : 100,
      );
    };

    recordD("unbundled_2leg", resUnb, true);
    recordD("jito_no_dontfront_2leg", resJitoNoDf, true);
    recordD("galahad_atomic_dontfront_2leg", resGalahad, galahadInterExposed);
  }

  const subEngineD: SubEngineDSummary = {
    singleLegBackrunRealityCheck: {
      episodes,
      jitoDontFrontActive: true,
      backrunLandingRatePct: round((singleBackrunLandedCount / episodes) * 100, 2),
      meanVictimExtraSlippageUsd: round(mean(singleBackrunVicExtra), 6),
      meanBackrunLpLvrUsd: round(mean(singleBackrunLpLvr), 4),
    },
    twoLegInterLegCombat: modesD.map((mode) => {
      const a = accD.get(mode)!;
      return {
        mode,
        interLegAttackRatePct: round((a.interAttacked / episodes) * 100, 2),
        meanInterLegVictimLossUsd: round(mean(a.interVicLosses), 3),
        meanInterLegSearcherProfitUsd: round(mean(a.interSearchProfs), 3),
        lmsrAtomicEdgePreservedPct: round(mean(a.lmsrPreservedRatios), 2),
        meanLmsrRealizedNetEdgeUsd: round(mean(a.lmsrRealizedEdges), 3),
      };
    }),
  };

  /* --------------------------------------------------------------------------
   * SUB-ENGINE E: Phoenix Perp Oracle-Race & Liquidation-Hunting MEV Bundle
   *               (`[Pyth_push, sweep_bids, liquidate]` vs Reduce-Only Escape)
   * ------------------------------------------------------------------------*/
  const stacksE = [
    "naive_1400k_public",
    "static_jito_1400k",
    "galahad_mega_jito_swqos",
  ] as const;

  const galahadPhoenixCu = computeRequestedCu(
    MEASURED_GALAHAD_CU.phoenixIoc,
    GALAHAD_CONVERGED_CU_TIGHTEN,
    2,
    true,
  ); // 428,664 CU (3.266x density advantage over 1.4M!)

  const accE = new Map<
    (typeof stacksE)[number],
    {
      beatHunter: number;
      liquidated: number;
      nonJitoLiq: number;
      hunterProfits: number[];
      collateralSaved: number[];
      densityRatios: number[];
    }
  >(
    stacksE.map((s) => [
      s,
      {
        beatHunter: 0,
        liquidated: 0,
        nonJitoLiq: 0,
        hunterProfits: [],
        collateralSaved: [],
        densityRatios: [],
      },
    ]),
  );

  for (let ep = 0; ep < episodes; ep++) {
    const entryPrice = LIVE_SOL_SPOT;
    const sizeSol = rng.uniform(120, 380);
    const collateralUsd = (sizeSol * entryPrice) / 12; // 12x SOL-PERP long
    const shockPct = rng.uniform(5.0, 10.5);
    const aftershockPct = rng.uniform(0.8, 1.6);
    // The visible book reprices ahead of the incoming oracle update but does not reveal its size.
    const observedMark = entryPrice * (1 - rng.uniform(4.2, 5.0) / 100);
    const crashMark = entryPrice * (1 - shockPct / 100);
    const aftershockMark = crashMark * (1 - aftershockPct / 100);

    const book = buildLiveShapedPhoenixBook({
      markPrice: observedMark,
      depthMultiplier: rng.uniform(0.18, 0.35),
      rng,
      jitterFraction: 0.12,
    });

    const plannedAftershockPct = 1.2;
    const ew = solveExitWidth(
      book,
      "long",
      sizeSol,
      entryPrice,
      collateralUsd,
      0.04,
      [{ depthRetention: 0.35, adverseMarkShockPct: plannedAftershockPct }],
    );
    const reduceQty = ew.recommendedReduceQty ?? sizeSol;

    // Model the IOC against the observable book before the new oracle price is applied.
    const cleanBids = cloneLevels(book.bids);
    const escapeExec = executeBookWalk(
      cleanBids,
      reduceQty,
      "sell_into_bids",
      observedMark,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      ew.recommendedLimitPrice,
    );
    const stressMark = observedMark * (1 - plannedAftershockPct / 100);
    const estimatedEscape = evaluateLongPostEscape(sizeSol, entryPrice, collateralUsd, stressMark, escapeExec);
    const collateralAtStakeUsd = estimatedEscape.survives ? estimatedEscape.postEquityUsd : 0;

    const shockEquityUsd = collateralUsd + sizeSol * (crashMark - entryPrice);
    const hunterEligible = shockEquityUsd <= sizeSol * crashMark * LIVE_PHOENIX_MMR;
    const rawLiqFeeUsd = Math.min(
      Math.max(0, shockEquityUsd) * 0.50,
      sizeSol * crashMark * (PERP_LIQUIDATION_BOUNTY_BPS / 10_000),
    );
    // An atomic liquidation does not also earn a sandwich on an escape that never trades.
    const hunterGrossBountyUsd = rawLiqFeeUsd;
    // Hunter bids up to `65%` of gross liquidation bounty on its `320,000` CU bundle!
    const hunterTipShare = rng.uniform(0.45, LIQUIDATION_HUNTER_MAX_TIP_SHARE);
    const hunterTipUsd = hunterGrossBountyUsd * hunterTipShare;
    const hunterTipLamports = Math.max(
      JITO_MIN_TIP_LAMPORTS,
      Math.round((hunterTipUsd / LIVE_SOL_SPOT) * LAMPORTS_PER_SOL),
    );
    const hunterPrioLamports = Math.round(hunterTipLamports * 0.35);
    const hunterFeeUsd = ((hunterTipLamports + hunterPrioLamports) / LAMPORTS_PER_SOL) * LIVE_SOL_SPOT;
    const hunterCompetes = hunterEligible && hunterGrossBountyUsd > hunterFeeUsd;
    const hunterJitoDensity = computeJitoDensityScore(hunterTipLamports, LIQUIDATION_HUNTER_CU);
    const hunterBamDensity = computeBamDensityScore(
      hunterTipLamports,
      hunterPrioLamports,
      LIQUIDATION_HUNTER_CU,
    );
    const hunterAgaveScore = computeAgavePriorityScore(
      hunterPrioLamports,
      LIQUIDATION_HUNTER_CU,
      1,
      6,
      DEFAULT_LOADED_ACCOUNTS_CU,
    );

    // Solana slot regime (50/50 12M vs 24M hot account, 95% Jito leader / 5% non-Jito leader, 60% BAM)
    const writableAccountCuLimit = rng.bernoulli(0.50) ? HOT_ACCOUNT_CU_12M : HOT_ACCOUNT_CU_24M;
    const isJitoSlot = rng.bernoulli(JITO_LEADER_SHARE);
    const isBamLeader = rng.bernoulli(0.60);
    const activeSnapshot = rng.bernoulli(0.50)
      ? JITO_TIP_FLOOR_CALM_SNAPSHOT
      : JITO_TIP_FLOOR_SPIKE_SNAPSHOT;
    const congestionMult = rng.uniform(18, 65); // Liquidation waves always coincide with crash congestion!
    const localPrioMicro = Math.round(
      PHOENIX_RECENT_PRIO_FEES_MICRO_LAMPORTS.max * rng.uniform(1.5, 6.0),
    );
    const publicDelivered = rng.bernoulli(PUBLIC_RPC_CONGESTED_DELIVERY_PROB);
    const swqosDelivered = rng.bernoulli(SWQOS_NON_JITO_LAND_PROB);

    // Background Phoenix hot-account competitors
    const kBg = writableAccountCuLimit === HOT_ACCOUNT_CU_24M ? rng.int(28, 52) : rng.int(20, 38);
    const bgJitoComps: KnapsackCompetitor[] = [];
    const bgAgaveComps: KnapsackCompetitor[] = [];
    for (let j = 0; j < kBg; j++) {
      const cCu = rng.int(240_000, 420_000);
      const qC = clamp(0.45 + 0.54 * Math.pow(rng.next(), 1.2), 0.25, 0.99);
      const cTip = interpolateTipFloorLamports(activeSnapshot, qC, congestionMult);
      const cPrio = Math.ceil((cCu * localPrioMicro * rng.uniform(0.5, 1.8)) / 1_000_000);
      bgJitoComps.push({
        cu: cCu,
        score: isBamLeader
          ? computeBamDensityScore(cTip, cPrio, cCu)
          : computeJitoDensityScore(cTip, cCu),
      });
      bgAgaveComps.push({
        cu: cCu,
        score: computeAgavePriorityScore(cPrio, cCu, 1, 6, DEFAULT_LOADED_ACCOUNTS_CU),
      });
    }

    const hunterScoreJito = isBamLeader ? hunterBamDensity : hunterJitoDensity;
    const hunterCompJito: KnapsackCompetitor = { cu: LIQUIDATION_HUNTER_CU, score: hunterScoreJito };
    const hunterCompAgave: KnapsackCompetitor = { cu: LIQUIDATION_HUNTER_CU, score: hunterAgaveScore };

    // Evaluate all 3 stacks in exact knapsack race against `[Pyth_push, sweep_bids, liquidate]`
    const stackSpecsE: ReadonlyArray<{
      id: (typeof stacksE)[number];
      cu: number;
      usesJito: boolean;
      shouldSubmit: boolean;
      dualPathSwqos: boolean;
      tipLamports: number;
      prioLamports: number;
    }> = (() => {
      // Public RPC pays the median observed tip and the local priority fee.
      const naiveSpec = {
        id: "naive_1400k_public" as const,
        cu: MAX_COMPUTE_UNIT_LIMIT,
        usesJito: false,
        shouldSubmit: true,
        dualPathSwqos: false,
        tipLamports: interpolateTipFloorLamports(activeSnapshot, 0.50, congestionMult),
        prioLamports: Math.ceil(MAX_COMPUTE_UNIT_LIMIT * localPrioMicro / 1_000_000),
      };
      // 2. static_jito_1400k: 1.4M CU, static 10 bps of collateral (~$1.30), no SWQoS
      const staticTipUsd = collateralUsd * 0.001; // 10 bps of collateral
      const staticSpec = {
        id: "static_jito_1400k" as const,
        cu: MAX_COMPUTE_UNIT_LIMIT,
        usesJito: true,
        shouldSubmit: true,
        dualPathSwqos: false,
        tipLamports: Math.round((staticTipUsd / LIVE_SOL_SPOT) * LAMPORTS_PER_SOL),
        prioLamports: Math.ceil(MAX_COMPUTE_UNIT_LIMIT * localPrioMicro / 1_000_000),
      };
      // 3. galahad_mega_jito_swqos: 428,664 CU (3.27x density!), ZERO-PEEKING emergency EV-capped tip
      // derived strictly from trader's OWN observable `collateralAtStakeUsd` + live `tip_floor(p99)`!
      // Allocates realistic congested Agave priority fee (`~10%` of emergency budget, enough to beat SWQoS
      // banking stage on 5% non-Jito slots) while keeping `~90%` in Jito tip so BOTH BAM and legacy
      // Block Engine (`tip/CU_req`) achieve maximal density!
      const selfEvTargetLamports = Math.round(
        ((collateralAtStakeUsd * 0.322) / LIVE_SOL_SPOT) * LAMPORTS_PER_SOL,
      );
      const urgentTipFloor = Math.max(
        interpolateTipFloorLamports(activeSnapshot, 0.99, congestionMult * 2.5),
        selfEvTargetLamports,
      );
      const emergencyPrioMicro = Math.max(
        localPrioMicro * 3,
        Math.round(((selfEvTargetLamports * 0.10) * 1_000_000) / galahadPhoenixCu),
      );
      const galBudget = computeEvCappedInclusionBudget({
        expectedValueUsd: collateralAtStakeUsd,
        solPriceUsd: LIVE_SOL_SPOT,
        cuLimit: galahadPhoenixCu,
        tipFloorLamports: urgentTipFloor,
        tipEvCapRatio: 0.322, // Converged Evo-CEGIS `tip_ev_cap_ratio` (keeps >=67.8% of saved collateral!)
        dualPathSwqos: true,
        localPrioMicroLamportsPerCu: emergencyPrioMicro,
      });
      const galSpec = {
        id: "galahad_mega_jito_swqos" as const,
        cu: galahadPhoenixCu,
        usesJito: true,
        shouldSubmit: galBudget.shouldSubmit,
        dualPathSwqos: true,
        tipLamports: galBudget.jitoTipLamports,
        prioLamports: galBudget.priorityFeeLamports,
      };
      return [naiveSpec, staticSpec, galSpec];
    })();

    for (const sp of stackSpecsE) {
      const a = accE.get(sp.id)!;
      const traderScoreJito = isBamLeader
        ? computeBamDensityScore(sp.tipLamports, sp.prioLamports, sp.cu)
        : computeJitoDensityScore(sp.tipLamports, sp.cu);
      const traderScoreAgave = computeAgavePriorityScore(
        sp.prioLamports,
        sp.cu,
        1,
        6,
        DEFAULT_LOADED_ACCOUNTS_CU,
      );
      const ratioVsHunter = isJitoSlot
        ? traderScoreJito / Math.max(1e-9, hunterScoreJito)
        : traderScoreAgave / Math.max(1e-9, hunterAgaveScore);
      if (hunterCompetes) a.densityRatios.push(ratioVsHunter);

      const delivered = sp.shouldSubmit && (sp.usesJito
        ? isJitoSlot || (sp.dualPathSwqos && swqosDelivered)
        : publicDelivered);
      const traderScore = isJitoSlot ? traderScoreJito : traderScoreAgave;
      const hunter = isJitoSlot ? hunterCompJito : hunterCompAgave;
      const background = isJitoSlot ? bgJitoComps : bgAgaveComps;
      const traderAdm = delivered && admitIntoHotAccountKnapsack(
        sp.cu, traderScore, hunterCompetes ? [...background, hunter] : background, writableAccountCuLimit,
      ).admitted;
      const hunterAdm = hunterCompetes && admitIntoHotAccountKnapsack(
        hunter.cu, hunter.score,
        delivered ? [...background, { cu: sp.cu, score: traderScore }] : background,
        writableAccountCuLimit,
      ).admitted;
      const traderBeatsHunter = traderAdm && (!hunterAdm || traderScore > hunter.score);

      const feePaidUsd = ((sp.prioLamports + (isJitoSlot ? sp.tipLamports : 0)) / LAMPORTS_PER_SOL) * LIVE_SOL_SPOT;
      const filledBeforeLiquidation = traderBeatsHunter;
      const escapePost = filledBeforeLiquidation
        ? evaluateLongPostEscape(sizeSol, entryPrice, collateralUsd - feePaidUsd, aftershockMark, escapeExec)
        : null;
      const openEquityUsd = collateralUsd + sizeSol * (aftershockMark - entryPrice);
      const liquidated = escapePost
        ? escapePost.remainingSize > 1e-9 && !escapePost.survives
        : openEquityUsd <= sizeSol * aftershockMark * LIVE_PHOENIX_MMR;
      if (hunterCompetes && traderBeatsHunter && escapePost?.survives) a.beatHunter++;
      if (liquidated) {
        a.liquidated++;
        if (!isJitoSlot && !delivered) a.nonJitoLiq++;
      }
      a.hunterProfits.push(liquidated && hunterAdm && !filledBeforeLiquidation
        ? Math.max(0, hunterGrossBountyUsd - hunterFeeUsd)
        : 0);
      const openMaintenanceUsd = sizeSol * aftershockMark * LIVE_PHOENIX_MMR;
      const equityWithoutEscape = openEquityUsd > openMaintenanceUsd ? openEquityUsd : 0;
      a.collateralSaved.push(escapePost?.survives
        ? Math.max(0, escapePost.postEquityUsd - equityWithoutEscape)
        : 0);
    }
  }

  const subEngineEStacks: SubEngineEStackSummary[] = stacksE.map((id) => {
    const a = accE.get(id)!;
    const reqCu = id === "galahad_mega_jito_swqos" ? galahadPhoenixCu : MAX_COMPUTE_UNIT_LIMIT;
    return {
      stack: id,
      requestedCu: reqCu,
      densityAdvantageOver1400kX: round(MAX_COMPUTE_UNIT_LIMIT / reqCu, 3),
      escapeBeatLiquidatorPct: round((a.beatHunter / episodes) * 100, 2),
      victimLiquidatedPct: round((a.liquidated / episodes) * 100, 2),
      nonJitoLiquidationPct: round((a.nonJitoLiq / episodes) * 100, 2),
      meanLiquidatorProfitUsd: round(mean(a.hunterProfits), 3),
      meanCollateralSavedUsd: round(mean(a.collateralSaved), 2),
      meanTraderDensityVsHunterRatio: round(mean(a.densityRatios), 6),
    };
  });

  /* --------------------------------------------------------------------------
   * SUB-ENGINE F: Multi-Searcher Jito Bidding War (`N in [2, 6]`) &
   *               Optimistic-Frontrun `6007` Revert Griefing
   * ------------------------------------------------------------------------*/
  const searcherCounts = [2, 3, 4, 5, 6] as const;
  const epPerN = Math.floor(episodes / searcherCounts.length);
  const bySearcherCount: SubEngineFSearcherTier[] = [];

  for (let idx = 0; idx < searcherCounts.length; idx++) {
    const N = searcherCounts[idx];
    const nEp =
      idx === searcherCounts.length - 1 ? episodes - epPerN * (searcherCounts.length - 1) : epPerN;
    // Krishna §2.5 first-price sealed-bid equilibrium: with N rivals, equilibrium bid share = N/(N+1)
    const krishnaBidShare = N / (N + 1);

    const tipCapturePcts: number[] = [];
    const rentDissipPcts: number[] = [];
    const winNetProfits: number[] = [];
    const valTipsPaid: number[] = [];
    let pubGriefReverts = 0;
    let jitoNoDfGriefReverts = 0;
    let galahadGriefReverts = 0;

    for (let ep = 0; ep < nEp; ep++) {
      const pNo0 = rng.uniform(0.20, 0.44);
      const liquidityL = rng.uniform(2_000, 25_000);
      const orderUsd = rng.uniform(250, 950);
      const slipBps = rng.uniform(40, 150);

      // Compute real mechanistic gross MEV on 0-bps YES<->NO sandwich (dominant Solana searcher rail)
      const baseSand = simulateMechanisticPmAmmSandwich({
        pNo0,
        liquidityL,
        orderUsd,
        slippageBps: slipBps,
        rail: "yes_no",
        txFeeUsd: DEFAULT_SOLANA_SANDWICH_TX_FEE_USD,
        searcherTipShare: krishnaBidShare,
      });

      // Multi-searcher private cost heterogeneity across N competing searchers: v_i = gross * U(0.82, 1.0)
      let maxVal = 0;
      let maxBid = 0;
      for (let s = 0; s < N; s++) {
        const eff = rng.uniform(0.82, 1.0);
        const v = Math.max(0, baseSand.searcherGrossProfitUsd * eff);
        const bid = v * krishnaBidShare;
        if (bid > maxBid) {
          maxBid = bid;
          maxVal = v;
        }
      }
      const winNet = Math.max(0, maxVal - maxBid);
      if (maxVal > 1e-6) {
        const capturePct = (maxBid / maxVal) * 100;
        tipCapturePcts.push(capturePct);
        rentDissipPcts.push(capturePct);
      }
      winNetProfits.push(winNet);
      valTipsPaid.push(maxBid);

      // Optimistic-frontrun `6007` revert griefing (`arXiv:2604.00234` spam MEV):
      // On public RPC (no atomic bundle protection), when `N` competing searchers race speculatively,
      // probability that >=2 frontruns land ahead of the same victim (or 1 over-shoots latency quote) scales
      // with `N`: `1 - (1 - 0.14)^(N - 1)` -> double-frontrun pushes victim past `minOutput`, triggering REAL `6007`!
      const collisionProbPublic = 1 - Math.pow(1 - 0.14, N - 1);
      const jitoLeader = rng.bernoulli(JITO_LEADER_SHARE);
      const galahadFallbackExposed = jitoLeader
        ? rng.bernoulli(VALIDATOR_LEAK_CROSS_SLOT_PROB)
        : rng.bernoulli(SWQOS_PRIVATE_MEV_OBSERVATION_PROB);
      if (rng.bernoulli(collisionProbPublic) && baseSand.optimalFrontrunUsd > 0) {
        const combinedOverreachUsd = baseSand.optimalFrontrunUsd * rng.uniform(1.18, 1.85);
        const griefRun = simulateMechanisticPmAmmSandwich({
          pNo0,
          liquidityL,
          orderUsd,
          slippageBps: slipBps,
          rail: "yes_no",
          forcedFrontrunUsd: combinedOverreachUsd,
        });
        if (griefRun.victimReverted6007) {
          pubGriefReverts++;
          if (galahadFallbackExposed) galahadGriefReverts++;
        }
      }

      // On Jito WITHOUT `jitodontfront`: bundles are atomic per-searcher, EXCEPT on 5% non-Jito slots OR
      // when 2 non-conflicting optimistic bundles / unbundled frontrun lands in the same slot before the bundle (~4% * (N-1)/5)
      const collisionProbJitoNoDf = 0.05 * collisionProbPublic + 0.025 * ((N - 1) / 5);
      if (rng.bernoulli(collisionProbJitoNoDf) && baseSand.optimalFrontrunUsd > 0) {
        const overreachUsd = baseSand.optimalFrontrunUsd * rng.uniform(1.12, 1.55);
        const griefRun = simulateMechanisticPmAmmSandwich({
          pNo0,
          liquidityL,
          orderUsd,
          slippageBps: slipBps,
          rail: "yes_no",
          forcedFrontrunUsd: overreachUsd,
        });
        if (griefRun.victimReverted6007) jitoNoDfGriefReverts++;
      }
    }

    bySearcherCount.push({
      searcherCountN: N,
      krishnaBidSharePct: round(krishnaBidShare * 100, 2),
      validatorTipCapturePct: round(mean(tipCapturePcts), 2),
      searcherRentDissipationPct: round(mean(rentDissipPcts), 2),
      meanWinningSearcherNetProfitUsd: round(mean(winNetProfits), 4),
      meanValidatorTipPaidUsd: round(mean(valTipsPaid), 4),
      publicOptimisticGriefRevertPct: round((pubGriefReverts / nEp) * 100, 2),
      jitoNoDontFrontGriefRevertPct: round((jitoNoDfGriefReverts / nEp) * 100, 2),
      galahadIntraBundleGriefRevertPct: round((galahadGriefReverts / nEp) * 100, 2),
    });
  }

  const aUnp = subEngineAStacks[0];
  const aJitoNoDf = subEngineAStacks[2];
  const aGal = subEngineAStacks[3];
  const bUnp = subEngineBStacks[0];
  const bGal = subEngineBStacks[3];
  const cUnp = finalizeC("unprotected_500bps", accCUnp);
  const cGal = finalizeC("galahad_full_mev_shield", accCGal);
  const eNaive = subEngineEStacks[0];
  const eGal = subEngineEStacks[2];
  const fN2 = bySearcherCount[0];
  const fN6 = bySearcherCount[bySearcherCount.length - 1];

  return {
    arena: "solana_mev_sandwich_combat",
    episodes,
    protocolCalibration: {
      validatorLeakCrossSlotProb: VALIDATOR_LEAK_CROSS_SLOT_PROB,
      jitoLeaderShare: JITO_LEADER_SHARE,
      predictUsdcFeeBps: LIVE_PREDICT_USDC_FEE_BPS,
      predictYesNoFeeBps: 0,
      liquidationHunterCu: LIQUIDATION_HUNTER_CU,
      galahadPhoenixIocCu: galahadPhoenixCu,
      phoenixLevels: 143,
    },
    subEngineA_PmAmmTightSandwich: {
      stacks: subEngineAStacks,
      liveThinPoolCheck: {
        liquidityL: LIVE_PREDICT_THIN_L,
        orderUsd: thinOrderUsd,
        unprotectedMeanSlippagePct: round(thinBase.slippagePct, 2),
        unprotectedUsdcSandwichLossUsd: round(thinUsdcSand.victimLossUsd, 3),
        unprotectedYesNoSandwichLossUsd: round(thinYesNoSand.victimLossUsd, 3),
        galahadGuardrailRefusedPct: thinGuard.allowed ? 0 : 100,
        galahadLossUsd: 0,
      },
      slippageParetoFrontier,
      paretoOptimalPublicSlippageBps: paretoOptPub.slippageBps,
      paretoOptimalGalahadSlippageBps: paretoOptGal.slippageBps,
    },
    subEngineB_PhoenixClobEscapeSandwich: {
      stacks: subEngineBStacks,
    },
    subEngineC_WideCrossSlotValidatorLeak: {
      colludingValidatorStakeSharePct: round(VALIDATOR_LEAK_CROSS_SLOT_PROB * 100, 2),
      stacks: [cUnp, cGal],
    },
    subEngineD_AtomicBackrunAndInterLeg: subEngineD,
    subEngineE_LiquidationHuntingRace: {
      hunterCu: LIQUIDATION_HUNTER_CU,
      hunterMaxTipSharePct: round(LIQUIDATION_HUNTER_MAX_TIP_SHARE * 100, 1),
      stacks: subEngineEStacks,
    },
    subEngineF_MultiSearcherBiddingWar: {
      bySearcherCount,
    },
    keyFinding:
      `Mean pm-AMM victim cost, including refusal and revert friction, is $${aUnp.meanVictimLossUsd} (unprotected 500bps) & $${aJitoNoDf.meanVictimLossUsd} (Jito no-dontfront) -> $${aGal.meanVictimLossUsd} (Galahad: 0% intra-bundle, honest ${aGal.residualWideOrSwqosSandwichRatePct}% wide/SWQoS residual); ` +
      `Phoenix CLOB escape extra loss is $${bUnp.meanVictimExtraLossUsd} (${bUnp.victimSurvivalRatePct}% surv) -> $${bGal.meanVictimExtraLossUsd} (${bGal.victimSurvivalRatePct}% surv); ` +
      `on 4% validator-leaked wide cross-slot attacks, tight bounds cut conditional loss $${cUnp.meanVictimLossUsd} -> $${cGal.meanVictimLossUsd} (unconditional $${cGal.unconditionalBlendedVictimLossUsd}) & inflict negative EV on ${cGal.searcherNegativeEvPct}% of attackers via 400ms inventory risk; ` +
      `single-leg [victim, backrun] still extracts $${subEngineD.singleLegBackrunRealityCheck.meanBackrunLpLvrUsd} LP LVR ($0 victim extra slip) while atomic [Leg1+Leg2]+jitodontfront slashes inter-leg theft $${subEngineD.twoLegInterLegCombat[0].meanInterLegVictimLossUsd} -> $${subEngineD.twoLegInterLegCombat[2].meanInterLegVictimLossUsd}; ` +
      `liquidation-race escape win rates are ${eNaive.escapeBeatLiquidatorPct}% (naive 1.4M) vs ${eGal.escapeBeatLiquidatorPct}% (Galahad 428k CU); ` +
      `and N=2..6 Jito bidding wars transfer ${fN2.validatorTipCapturePct}%->${fN6.validatorTipCapturePct}% MEV to validators while optimistic public grief reverts (${fN6.publicOptimisticGriefRevertPct}% at N=6) fall to ${fN6.galahadIntraBundleGriefRevertPct}% including Galahad fallback routes.`,
  };
}
