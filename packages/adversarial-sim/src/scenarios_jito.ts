/**
 * Arena 19: Jito Bundle, Compute-Budget Tightening, `jitodontfront` & Dual-Path SWQoS Optimization.
 *
 * Implements the primary-source Solana / Jito Block Engine / BAM protocol physics specified in:
 *   `docs/research/galahad-jito-bundle-optimization - [07-12-26 - 14:20].md` (Sections 3, 4.1, 5, 6).
 *
 * Every protocol constant cites its verified primary source:
 *  - Anza / Agave master (`execution_budget.rs`, `block_cost_limits.rs`, `cost_model.rs`,
 *    `programs/compute-budget/src/lib.rs`, `transaction_priority_id.rs`)
 *  - Jito Labs Official Docs (`docs.jito.wtf/lowlatencytxnsend/` & `docs.jito.wtf/bundles/`, Nov 06, 2026)
 *  - Live Mainnet Read-Only Probes (`2026-12-07T14:18–14:23Z`: `tip_floor`, all 9 Block Engines,
 *    `getRecentPrioritizationFees` on Phoenix Global Config & Jito Tip Account #1)
 *  - Academic literature: Krishna (2E §2.5), Milgrom (Thm 4.9), CLRS (§15.1),
 *    `arXiv:2609.28115` (validator-leak sandwiches), `arXiv:2609.35171`, `arXiv:2602.10798`.
 *
 * Strictly deterministic: seeded `SeededRng` only, ZERO `Math.random()`.
 */

import { LIVE_SOL_SPOT, clamp, mean, quantile, round } from "./market.js";
import { SeededRng } from "./prng.js";

/* ============================================================================
 * 1. VERIFIED SOLANA & JITO PROTOCOL CONSTANTS (PRIMARY-SOURCE CITED)
 * ==========================================================================*/

/** `agave/program-runtime/src/execution_budget.rs:22` — max CU per transaction. */
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;

/** `agave/programs/compute-budget/src/lib.rs:4` — exact CU cost per ComputeBudget ix. */
export const COMPUTE_BUDGET_IX_CU = 150;

/**
 * In-tx SystemProgram.transfer CU buffer (`docs/research/galahad-jito-bundle-optimization` §5.1).
 * Actual transfer uses ~150–450 CU; Agave builtin allocation ceiling is 3,000 CU (`SIMD-0170`).
 */
export const SYSTEM_TRANSFER_CU_BUFFER = 450;

/** `agave/cost-model/src/block_cost_limits.rs:24-26` + Solana `SIMD-0286` (Jul 29, 2026). */
export const MAX_BLOCK_UNITS = 100_000_000;

/** Legacy SIMD per-writable-account block CU cap (`docs/research/...` §1, §3.6). */
export const HOT_ACCOUNT_CU_12M = 12_000_000;

/** Current Agave master ungated `MAX_WRITABLE_ACCOUNT_UNITS` (`block_cost_limits.rs:31`). */
export const HOT_ACCOUNT_CU_24M = 24_000_000;

/** `agave/cost-model/src/block_cost_limits.rs:10-20` — signature & write-lock CU costs. */
export const SIGNATURE_COST_CU = 720;
export const WRITE_LOCK_COST_CU = 300;

/** `agave/cost-model/src/cost_model.rs:24,185-200` — `ceil(64 MiB / 32_768) * 8` default loaded-accounts CU. */
export const DEFAULT_LOADED_ACCOUNTS_CU = 16_384;

/** Base fee per Ed25519 signature (`50%` burn / `50%` leader); `SIMD-0096` sends `100%` priority fee to leader. */
export const BASE_FEE_LAMPORTS_PER_SIG = 5_000;
export const LEADER_BASE_FEE_LAMPORTS_PER_SIG = 2_500;

export const LAMPORTS_PER_SOL = 1_000_000_000;

/** `docs.jito.wtf/lowlatencytxnsend/` — minimum Jito bundle tip reserve price. */
export const JITO_MIN_TIP_LAMPORTS = 1_000;

/** `docs.jito.wtf/lowlatencytxnsend/` — max transactions in one atomic Jito bundle. */
export const JITO_MAX_BUNDLE_TXS = 5;

/** Live `POST /api/v1/getTipAccounts` (`2026-12-07T14:19Z`) — 8 verified mainnet tip PDAs. */
export const JITO_TIP_ACCOUNT_COUNT = 8;

/** Active Solana stake running Jito-Solana / BAM (`~95%` -> `~5%` non-Jito leader slots; §3.6). */
export const JITO_LEADER_SHARE = 0.95;

/** Solana SWQoS documentation — `80%` of leader QUIC TPU reserved for staked connections (`20%` unstaked). */
export const SWQOS_STAKED_TPU_SHARE = 0.80;

/**
 * Calibrated staked QUIC TPU packet delivery probability on non-Jito leader slots prior to
 * Agave `CostModel` knapsack ranking (`80%` staked lane vs `0.42` unstaked public RPC under congestion).
 */
export const SWQOS_NON_JITO_LAND_PROB = 0.94;
export const PUBLIC_RPC_CONGESTED_DELIVERY_PROB = 0.42;

/** `docs.jito.wtf/lowlatencytxnsend/` — recommended 70% priority fee / 30% Jito tip cap for dual-path `sendTransaction`. */
export const JITO_DUAL_PATH_PRIO_CAP_SHARE = 0.70;

/** `arXiv:2609.28115` — wide cross-slot / validator-leaked sandwich rate surviving intra-bundle `jitodontfront`. */
export const VALIDATOR_LEAK_CROSS_SLOT_PROB = 0.04;

/** Solana skipped-slot ("uncled block") probability creating uncle-bandit standalone tip burn risk (§4.1). */
export const UNCLED_SLOT_PROB_CALM = 0.02;
export const UNCLED_SLOT_PROB_CONGESTED = 0.06;

/** Solana deterministic leader schedule assigns 4 consecutive slots (`1,600 ms`) per validator turn. */
export const SOLANA_LEADER_TURN_SLOTS = 4;

export interface JitoTipFloorSnapshot {
  readonly p25Sol: number;
  readonly p50Sol: number;
  readonly p75Sol: number;
  readonly p95Sol: number;
  readonly p99Sol: number;
}

/**
 * Live `GET https://bundles.jito.wtf/api/v1/bundles/tip_floor` Snapshot 1 (`2026-12-07T14:18:38Z`).
 * Exhibits `609.38x` `p99/p50` heavy-tail skew (`1,641 -> 1,000,000` lamports).
 */
export const JITO_TIP_FLOOR_CALM_SNAPSHOT: JitoTipFloorSnapshot = {
  p25Sol: 1.354e-6,
  p50Sol: 1.641e-6,
  p75Sol: 6.554e-6,
  p95Sol: 4.3e-4,
  p99Sol: 1.0e-3,
};

/**
 * Live `GET https://bundles.jito.wtf/api/v1/bundles/tip_floor` Snapshot 2 (`2026-12-07T14:22:47Z`).
 * Captured 4m09s after Snapshot 1: `p75` surged `22.93x` (`6,554 -> 150,290` lamports).
 */
export const JITO_TIP_FLOOR_SPIKE_SNAPSHOT: JitoTipFloorSnapshot = {
  p25Sol: 1.073e-6,
  p50Sol: 1.1305e-6,
  p75Sol: 1.5029025e-4,
  p95Sol: 2.06e-4,
  p99Sol: 2.076e-4,
};

/**
 * Live mainnet-beta `getRecentPrioritizationFees` on Phoenix Global Config (`2zskx2iy...`, `2026-12-07T14:22Z`).
 * Units: micro-lamports per CU across non-zero slots (`52/150` non-zero).
 */
export const PHOENIX_RECENT_PRIO_FEES_MICRO_LAMPORTS = {
  p50: 2_054,
  p75: 4_043,
  p95: 10_015,
  max: 40_000,
} as const;

/**
 * Measured actual Galahad execution compute units (`docs/research/galahad-jito-bundle-optimization` §1 & §4.1).
 */
export const MEASURED_GALAHAD_CU = {
  phoenixIoc: 376_583,
  predict1LegSwap: 683_986,
  atomicShield1Tx: 1_060_569,
  rangeWeld2TxLeg0: 980_000,
  rangeWeld2TxLeg1: 789_643,
  rangeWeld2TxTotal: 1_769_643,
} as const;

/* ============================================================================
 * 2. SHARED PURE SOLANA/JITO INCLUSION PHYSICS (USED BY ARENA 19 & EVO-CEGIS)
 * ==========================================================================*/

/**
 * Log-space quantile interpolation of live `tip_floor` (preventing linear overshoot on the
 * `609x` heavy tail between `p75` and `p99`; §5.2 step 3).
 */
export function interpolateTipFloorLamports(
  snapshot: JitoTipFloorSnapshot,
  percentile: number,
  congestionMultiplier = 1.0,
): number {
  const q = clamp(percentile, 0.25, 0.99);
  const knots: ReadonlyArray<readonly [number, number]> = [
    [0.25, Math.max(1e-9, snapshot.p25Sol)],
    [0.50, Math.max(1e-9, snapshot.p50Sol)],
    [0.75, Math.max(1e-9, snapshot.p75Sol)],
    [0.95, Math.max(1e-9, snapshot.p95Sol)],
    [0.99, Math.max(1e-9, snapshot.p99Sol)],
  ];

  let sol = knots[knots.length - 1][1];
  for (let i = 0; i < knots.length - 1; i++) {
    const [q0, v0] = knots[i];
    const [q1, v1] = knots[i + 1];
    if (q <= q1) {
      const t = clamp((q - q0) / Math.max(1e-9, q1 - q0), 0, 1);
      sol = Math.exp(Math.log(v0) * (1 - t) + Math.log(v1) * t);
      break;
    }
  }
  const lamports = Math.ceil(sol * Math.max(1e-6, congestionMultiplier) * LAMPORTS_PER_SOL);
  return Math.max(JITO_MIN_TIP_LAMPORTS, lamports);
}

/**
 * Exact Compute-Budget requested CU limit (`§4.1 Eq. 1` + `agave/programs/compute-budget/src/lib.rs:4`).
 */
export function computeRequestedCu(
  simCu: number,
  cuTightenFactor: number,
  computeBudgetIxCount = 2,
  inTxTip = true,
): number {
  const overhead =
    COMPUTE_BUDGET_IX_CU * Math.max(0, computeBudgetIxCount) +
    (inTxTip ? SYSTEM_TRANSFER_CU_BUFFER : 0);
  return Math.min(
    MAX_COMPUTE_UNIT_LIMIT,
    Math.max(5_000, Math.ceil(cuTightenFactor * simCu + overhead)),
  );
}

export interface EvCappedInclusionBudget {
  shouldSubmit: boolean;
  evLamports: number;
  evCapLamports: number;
  tipFloorLamports: number;
  totalBudgetLamports: number;
  jitoTipLamports: number;
  priorityFeeLamports: number;
  microLamportsPerCu: number;
  tipPerCuLamports: number;
  bamTotalPerCuLamports: number;
}

/**
 * Krishna §2.5 first-price sealed-bid EV-capped tip & `70/30` Dual-Path Jito+SWQoS fee sizer (§4.1 & §5.2).
 * Caps the inclusion bid against estimated EV, not realized surplus.
 */
export function computeEvCappedInclusionBudget(params: {
  expectedValueUsd: number;
  solPriceUsd: number;
  cuLimit: number;
  tipFloorLamports: number;
  tipEvCapRatio: number;
  dualPathSwqos: boolean;
  localPrioMicroLamportsPerCu: number;
  maxTipLamportsHardCap?: number;
}): EvCappedInclusionBudget {
  const cuLimit = Math.max(1, Math.round(params.cuLimit));
  const evLamports = Math.max(
    0,
    Math.floor((Math.max(0, params.expectedValueUsd) / Math.max(1e-6, params.solPriceUsd)) * LAMPORTS_PER_SOL),
  );
  const kappa = clamp(params.tipEvCapRatio, 0.01, 0.99);
  const evCapLamports = Math.floor(evLamports * kappa);
  const hardCap = params.maxTipLamportsHardCap ?? Number.MAX_SAFE_INTEGER;

  if (evCapLamports < JITO_MIN_TIP_LAMPORTS) {
    return {
      shouldSubmit: false,
      evLamports,
      evCapLamports,
      tipFloorLamports: params.tipFloorLamports,
      totalBudgetLamports: 0,
      jitoTipLamports: 0,
      priorityFeeLamports: 0,
      microLamportsPerCu: 0,
      tipPerCuLamports: 0,
      bamTotalPerCuLamports: 0,
    };
  }

  const totalBudgetLamports = clamp(
    Math.min(params.tipFloorLamports, evCapLamports, hardCap),
    JITO_MIN_TIP_LAMPORTS,
    evCapLamports,
  );

  let priorityFeeLamports = 0;
  let microLamportsPerCu = 0;
  let jitoTipLamports = totalBudgetLamports;

  if (params.dualPathSwqos) {
    const targetPrioLamports = Math.ceil(
      (cuLimit * Math.max(0, params.localPrioMicroLamportsPerCu)) / 1_000_000,
    );
    const maxPrioCap = Math.floor(JITO_DUAL_PATH_PRIO_CAP_SHARE * totalBudgetLamports);
    // Keep at least JITO_MIN_TIP_LAMPORTS available for Jito tip
    priorityFeeLamports = clamp(
      targetPrioLamports,
      0,
      Math.max(0, Math.min(maxPrioCap, totalBudgetLamports - JITO_MIN_TIP_LAMPORTS)),
    );
    microLamportsPerCu = Math.floor((priorityFeeLamports * 1_000_000) / cuLimit);
    jitoTipLamports = Math.max(JITO_MIN_TIP_LAMPORTS, totalBudgetLamports - priorityFeeLamports);
  }

  const realizedTotal = jitoTipLamports + priorityFeeLamports;
  return {
    shouldSubmit: true,
    evLamports,
    evCapLamports,
    tipFloorLamports: params.tipFloorLamports,
    totalBudgetLamports: realizedTotal,
    jitoTipLamports,
    priorityFeeLamports,
    microLamportsPerCu,
    tipPerCuLamports: jitoTipLamports / cuLimit,
    bamTotalPerCuLamports: realizedTotal / cuLimit,
  };
}

/** `docs.jito.wtf/lowlatencytxnsend/` — Block Engine local auction density `tip / CU_req`. */
export function computeJitoDensityScore(tipLamports: number, cuReq: number): number {
  return tipLamports / Math.max(1, cuReq);
}

/** `docs.jito.wtf/bundles/` (BAM / DBI, Nov 06, 2026) — `(priority_fee + Jito_tip) / CU_req`. */
export function computeBamDensityScore(
  tipLamports: number,
  priorityFeeLamports: number,
  cuReq: number,
): number {
  return (tipLamports + priorityFeeLamports) / Math.max(1, cuReq);
}

/**
 * Exact Agave banking-stage scheduler priority score (`transaction_priority_id.rs:21-27` & `cost_model.rs`).
 * `Priority = floor((2500 * N_sig + priorityFeeLamports) * 10^6 / (CU_req + 720*N_sig + 300*N_wlock + C_loaded + 1))`.
 */
export function computeAgavePriorityScore(
  priorityFeeLamports: number,
  cuReq: number,
  numSigs = 1,
  numWriteLocks = 6,
  loadedAccountsCu = DEFAULT_LOADED_ACCOUNTS_CU,
): number {
  const leaderReward = LEADER_BASE_FEE_LAMPORTS_PER_SIG * numSigs + Math.max(0, priorityFeeLamports);
  const totalCost =
    Math.max(1, cuReq) +
    SIGNATURE_COST_CU * numSigs +
    WRITE_LOCK_COST_CU * numWriteLocks +
    loadedAccountsCu +
    1;
  return Math.floor((leaderReward * 1_000_000) / totalCost);
}

export interface KnapsackCompetitor {
  readonly cu: number;
  readonly score: number;
}

export interface KnapsackAdmissionResult {
  readonly admitted: boolean;
  readonly packedOutBySize: boolean;
  readonly rank: number;
  readonly cuUsedBeforeUser: number;
}

/**
 * Exact greedy density 0-1 knapsack admission for a hot writable Solana account (`W_acct in {12M, 24M}`).
 * Models both Jito local-state auction packing (`tip/CU_req`) and Agave banking-stage lock packing (`S_agave`).
 *
 * Notice the physical size trap: even when a bloated `1.4M CU` tx has competitive score, if remaining
 * hot-account capacity `W_acct - usedCu` drops below `1.4M`, it gets packed out while smaller `415k CU`
 * transactions slide cleanly into the remaining block budget!
 */
export function admitIntoHotAccountKnapsack(
  userCu: number,
  userScore: number,
  competitors: readonly KnapsackCompetitor[],
  accountCuLimit: number,
): KnapsackAdmissionResult {
  const entries: Array<{ isUser: boolean; cu: number; score: number }> = [
    { isUser: true, cu: userCu, score: userScore },
    ...competitors.map((c) => ({ isUser: false, cu: c.cu, score: c.score })),
  ];
  // Strictly deterministic descending density sort (tie-break: smaller CU packs earlier)
  entries.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.cu !== b.cu) return a.cu - b.cu;
    return a.isUser ? -1 : b.isUser ? 1 : 0;
  });

  let usedCu = 0;
  let userRank = entries.length;
  let cuUsedBeforeUser = 0;
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (item.isUser) {
      userRank = i + 1;
      cuUsedBeforeUser = usedCu;
      if (usedCu + item.cu <= accountCuLimit) {
        return {
          admitted: true,
          packedOutBySize: false,
          rank: userRank,
          cuUsedBeforeUser,
        };
      }
      const remaining = Math.max(0, accountCuLimit - usedCu);
      return {
        admitted: false,
        packedOutBySize: remaining >= 350_000 && remaining < item.cu,
        rank: userRank,
        cuUsedBeforeUser,
      };
    }
    if (usedCu + item.cu <= accountCuLimit) {
      usedCu += item.cu;
    }
  }
  return {
    admitted: false,
    packedOutBySize: false,
    rank: userRank,
    cuUsedBeforeUser,
  };
}

/* ============================================================================
 * 3. ARENA 19: `jito_bundle_fee_optimization` (1,000 SEEDED EPISODES)
 * ==========================================================================*/

export type JitoStackId =
  | "naive_1400k_public"
  | "static_jito_1400k"
  | "tightened_jito_only"
  | "galahad_mega_jito_swqos";

export type JitoExecutionMode =
  | "phoenix_ioc_escape"
  | "predict_phoenix_1tx_shield"
  | "range_weld_2tx_bundle";

export interface JitoStackMetrics {
  stack: JitoStackId;
  landingRatePct: number;
  slot0LandingRatePct: number;
  medianSlotLatency: number;
  meanSlotLatency: number;
  p95SlotLatency: number;
  medianLatencyMs: number;
  tipPerCuRankAdvantageX: number;
  phoenixIocRankAdvantageX: number;
  meanRequestedCu: number;
  sandwichLossRatePct: number;
  meanSandwichLossUsd: number;
  tipWarOverbidLossUsd: number;
  uncleBanditBurnedTipsPct: number;
  meanUncleBanditBurnUsd: number;
  oogRevertRatePct: number;
  nonJitoSlotMissRatePct: number;
  hotAccountPackOutRatePct: number;
  meanTotalFeeUsd: number;
  netExecutionEvUsd: number;
  p05ExecutionEvUsd: number;
}

export interface JitoHotAccountTierBreakdown {
  writableAccountCuLimit: number;
  episodeCount: number;
  byStack: Array<{
    stack: JitoStackId;
    landingRatePct: number;
    hotAccountPackOutRatePct: number;
    netExecutionEvUsd: number;
  }>;
}

export interface JitoModeBreakdown {
  mode: JitoExecutionMode;
  measuredActualCu: number;
  episodeCount: number;
  flat1400kTotalCu: number;
  galahadTightenedCu: number;
  rankAdvantageX: number;
  naiveLandingRatePct: number;
  galahadLandingRatePct: number;
}

export interface JitoBundleFeeOptimizationResult {
  arena: "jito_bundle_fee_optimization";
  episodes: number;
  protocolCalibration: {
    maxComputeUnitLimit: number;
    computeBudgetIxCu: number;
    hotAccountCuLimitsTested: [number, number];
    jitoMinTipLamports: number;
    jitoLeaderShare: number;
    jitoTipAccountCount: number;
    swqosStakedTpuShare: number;
    swqosNonJitoLandProb: number;
    tipFloorHeavyTailP99OverP50X: number;
    tipFloor5MinP75JumpX: number;
    validatorLeakCrossSlotProb: number;
  };
  stacks: JitoStackMetrics[];
  byHotAccountCap: JitoHotAccountTierBreakdown[];
  byExecutionMode: JitoModeBreakdown[];
  galahadVsNaiveEvGainUsd: number;
  galahadVsStaticJitoEvGainUsd: number;
  galahadVsTightenedJitoOnlyEvGainUsd: number;
  galahadLandingAdvantageOverTightenedPp: number;
  keyFinding: string;
}

interface StackPolicyConfig {
  readonly id: JitoStackId;
  readonly flat1400k: boolean;
  readonly cuTightenFactor: number;
  readonly usesJito: boolean;
  readonly dualPathSwqos: boolean;
  readonly useJitoDontFront: boolean;
  readonly tipAccountRotation: boolean;
  readonly inTxTip: boolean;
  readonly evCappedTip: boolean;
  readonly tipEvCapRatio: number;
  readonly baseTipPercentile: number;
  readonly urgentTipPercentile: number;
  readonly staticTipUsd: number;
  readonly staticPublicPrioMicroLamports: number;
  readonly maxExtraSlippageBps: number | null;
}

const ARENA19_STACKS: readonly StackPolicyConfig[] = [
  {
    // Current baseline (`phoenix.ts:524`, `predict.ts:190`, `rpc.ts:122-142`): flat 1.4M CU, 0 priority fee, public RPC
    id: "naive_1400k_public",
    flat1400k: true,
    cuTightenFactor: 1.0,
    usesJito: false,
    dualPathSwqos: false,
    useJitoDontFront: false,
    tipAccountRotation: false,
    inTxTip: false,
    evCappedTip: false,
    tipEvCapRatio: 0,
    baseTipPercentile: 0.25,
    urgentTipPercentile: 0.25,
    staticTipUsd: 0,
    staticPublicPrioMicroLamports: 0,
    maxExtraSlippageBps: null,
  },
  {
    // Flat 1.4M CU, static 10 bps of $512.25 collateral ($0.51 = 8.33M lamports) tip, single Tip Account #1,
    // unguarded standalone tip tx vulnerable to uncle-bandit, no jitodontfront, no EV shading cap on tip wars
    id: "static_jito_1400k",
    flat1400k: true,
    cuTightenFactor: 1.0,
    usesJito: true,
    dualPathSwqos: false,
    useJitoDontFront: false,
    tipAccountRotation: false,
    inTxTip: false,
    evCappedTip: false,
    tipEvCapRatio: 1.0,
    baseTipPercentile: 0.75,
    urgentTipPercentile: 0.95,
    staticTipUsd: 0.51, // 10 bps of $512.25 collateral (matching Arenas 13 & 18)
    staticPublicPrioMicroLamports: 0,
    maxExtraSlippageBps: null,
  },
  {
    // 1.10x CU tightening, jitodontfront, 8-account rotated in-tx tip, EV-capped tip (0.45x) — Jito-only (misses ~5% non-Jito slots)
    id: "tightened_jito_only",
    flat1400k: false,
    cuTightenFactor: 1.10,
    usesJito: true,
    dualPathSwqos: false,
    useJitoDontFront: true,
    tipAccountRotation: true,
    inTxTip: true,
    evCappedTip: true,
    tipEvCapRatio: 0.45,
    baseTipPercentile: 0.75,
    urgentTipPercentile: 0.90,
    staticTipUsd: 0,
    staticPublicPrioMicroLamports: 0,
    maxExtraSlippageBps: 50,
  },
  {
    // Full Galahad Mega stack: 1.12x CU tightening + jitodontfront + 8-acct rotated in-tx tip + EV-capped tip (0.40x) + Dual-Path Jito+SWQoS (70/30)
    id: "galahad_mega_jito_swqos",
    flat1400k: false,
    cuTightenFactor: 1.12,
    usesJito: true,
    dualPathSwqos: true,
    useJitoDontFront: true,
    tipAccountRotation: true,
    inTxTip: true,
    evCappedTip: true,
    tipEvCapRatio: 0.40,
    baseTipPercentile: 0.75,
    urgentTipPercentile: 0.92,
    staticTipUsd: 0,
    staticPublicPrioMicroLamports: 0,
    maxExtraSlippageBps: 50,
  },
];

interface StackAccumulator {
  landed: number;
  slot0Landed: number;
  latencies: number[];
  rankAdvantages: number[];
  phoenixIocRankAdvantages: number[];
  requestedCus: number[];
  sandwiched: number;
  sandwichLossesUsd: number[];
  tipWarOverbidsUsd: number[];
  uncleBanditBurns: number;
  uncleBanditBurnUsd: number[];
  oogReverts: number;
  nonJitoSlotMisses: number;
  hotAccountPackOuts: number;
  totalFeesUsd: number[];
  netEvsUsd: number[];
  byCap: Record<number, { count: number; landed: number; packOuts: number; evs: number[] }>;
}

function makeAcc(): StackAccumulator {
  return {
    landed: 0,
    slot0Landed: 0,
    latencies: [],
    rankAdvantages: [],
    phoenixIocRankAdvantages: [],
    requestedCus: [],
    sandwiched: 0,
    sandwichLossesUsd: [],
    tipWarOverbidsUsd: [],
    uncleBanditBurns: 0,
    uncleBanditBurnUsd: [],
    oogReverts: 0,
    nonJitoSlotMisses: 0,
    hotAccountPackOuts: 0,
    totalFeesUsd: [],
    netEvsUsd: [],
    byCap: {
      [HOT_ACCOUNT_CU_12M]: { count: 0, landed: 0, packOuts: 0, evs: [] },
      [HOT_ACCOUNT_CU_24M]: { count: 0, landed: 0, packOuts: 0, evs: [] },
    },
  };
}

/**
 * Runs Arena 19 (`jito_bundle_fee_optimization`) across `episodes` seeded Solana slot regimes.
 */
export function runJitoBundleFeeOptimization(
  parentRng: SeededRng,
  episodes = 1000,
): JitoBundleFeeOptimizationResult {
  const rng = parentRng.fork(19_001);
  const solPriceUsd = LIVE_SOL_SPOT;
  const referenceTradeNotionalUsd = 100 * solPriceUsd; // Same 100 SOL position as the wick arena.
  const maxDeadlineSlots = 4; // 1.6s time-critical escape / arb deadline

  const accByStack = new Map<JitoStackId, StackAccumulator>(
    ARENA19_STACKS.map((s) => [s.id, makeAcc()]),
  );

  const modeStats: Record<
    JitoExecutionMode,
    {
      measuredActualCu: number;
      flatCu: number;
      galahadCus: number[];
      count: number;
      naiveLanded: number;
      galahadLanded: number;
    }
  > = {
    phoenix_ioc_escape: {
      measuredActualCu: MEASURED_GALAHAD_CU.phoenixIoc,
      flatCu: MAX_COMPUTE_UNIT_LIMIT,
      galahadCus: [],
      count: 0,
      naiveLanded: 0,
      galahadLanded: 0,
    },
    predict_phoenix_1tx_shield: {
      measuredActualCu: MEASURED_GALAHAD_CU.atomicShield1Tx,
      flatCu: MAX_COMPUTE_UNIT_LIMIT,
      galahadCus: [],
      count: 0,
      naiveLanded: 0,
      galahadLanded: 0,
    },
    range_weld_2tx_bundle: {
      measuredActualCu: MEASURED_GALAHAD_CU.rangeWeld2TxTotal,
      flatCu: MAX_COMPUTE_UNIT_LIMIT * 2,
      galahadCus: [],
      count: 0,
      naiveLanded: 0,
      galahadLanded: 0,
    },
  };

  for (let ep = 0; ep < episodes; ep++) {
    // 1. Sample Galahad execution mode (50% Mode A Phoenix IOC, 35% Mode B 1-tx Shield, 15% Mode C 2-tx Range Weld)
    const modeRoll = rng.next();
    let mode: JitoExecutionMode;
    let txSimCus: number[];
    let numSigs: number;
    let numWriteLocks: number;
    let baseRealEvRange: [number, number];
    if (modeRoll < 0.50) {
      mode = "phoenix_ioc_escape";
      txSimCus = [MEASURED_GALAHAD_CU.phoenixIoc];
      numSigs = 1;
      numWriteLocks = 6;
      baseRealEvRange = [42, 175];
    } else if (modeRoll < 0.85) {
      mode = "predict_phoenix_1tx_shield";
      txSimCus = [MEASURED_GALAHAD_CU.atomicShield1Tx];
      numSigs = 1;
      numWriteLocks = 11;
      baseRealEvRange = [32, 145];
    } else {
      mode = "range_weld_2tx_bundle";
      txSimCus = [MEASURED_GALAHAD_CU.rangeWeld2TxLeg0, MEASURED_GALAHAD_CU.rangeWeld2TxLeg1];
      numSigs = 2;
      numWriteLocks = 14;
      baseRealEvRange = [55, 220];
    }
    const txCount = txSimCus.length;
    const flatTotalCu = MAX_COMPUTE_UNIT_LIMIT * txCount;

    // 2. Sample Solana hot-account cap (50% conservative 12M SIMD vs 50% current Agave 24M)
    const writableAccountCuLimit = rng.bernoulli(0.50) ? HOT_ACCOUNT_CU_12M : HOT_ACCOUNT_CU_24M;

    // 3. Sample congestion & live tip_floor heavy-tail regime (40% calm, 35% moderate, 25% crash burst)
    const regimeRoll = rng.next();
    const isCrashBurst = regimeRoll >= 0.75;
    const isModerate = regimeRoll >= 0.40 && !isCrashBurst;
    const activeSnapshot = rng.bernoulli(0.50)
      ? JITO_TIP_FLOOR_CALM_SNAPSHOT
      : JITO_TIP_FLOOR_SPIKE_SNAPSHOT;
    const congestionMult = isCrashBurst
      ? rng.uniform(25, 80)
      : isModerate
        ? rng.uniform(5, 20)
        : rng.uniform(1, 3);

    // Local writable-account priority fee (µ-lamports/CU) anchored to live Phoenix Global Config probe
    const localPrioMicroLamports = Math.round(
      (isCrashBurst
        ? PHOENIX_RECENT_PRIO_FEES_MICRO_LAMPORTS.max * rng.uniform(1.5, 8.0)
        : isModerate
          ? PHOENIX_RECENT_PRIO_FEES_MICRO_LAMPORTS.p95 * rng.uniform(1.0, 3.5)
          : PHOENIX_RECENT_PRIO_FEES_MICRO_LAMPORTS.p75 * rng.uniform(0.7, 1.5)),
    );

    // 4. Sample Fake-Trigger / Tip-War Trap (25%, Arena 13) vs Genuine High-Urgency Opportunity (75%)
    // The displayed opportunity can look equally good for real and spoofed triggers.
    const apparentEvUsd = rng.uniform(baseRealEvRange[0], baseRealEvRange[1]);
    const estimatedEvUsd = apparentEvUsd * rng.uniform(0.5, 1.2);
    const isFakeTrigger = rng.bernoulli(0.25);
    const trueEvUsd = isFakeTrigger ? rng.uniform(0.25, 2.20) : apparentEvUsd;

    // 5. Sample Non-Jito Leader Slot (`1 - JITO_LEADER_SHARE = 5%` base; 4-slot Solana leader turn!)
    const isNonJitoSlot0 = rng.bernoulli(1 - JITO_LEADER_SHARE);
    // Remaining slots in the non-Jito validator's 4-slot turn (`1..4` slots = `400..1600 ms` delay for Jito-only!)
    const nonJitoRemainingSlots = isNonJitoSlot0 ? rng.int(1, SOLANA_LEADER_TURN_SLOTS) : 0;

    // 6. Sample BAM/DBI vs legacy Block Engine leader on Jito slots (60% BAM `(prio+tip)/CU`, 40% legacy BE `tip/CU`)
    const isBamLeader = rng.bernoulli(0.60);

    // 7. Sample Skipped/Uncled Slot per slot attempt (uncle-bandit standalone tip burn risk)
    const pUncle = isCrashBurst
      ? UNCLED_SLOT_PROB_CONGESTED
      : isModerate
        ? 0.035
        : UNCLED_SLOT_PROB_CALM;
    // Include one slot after the execution deadline for a late tip replay.
    const slotsWithReplay = maxDeadlineSlots + 1;
    const slotUncled = Array.from({ length: slotsWithReplay }, () => rng.bernoulli(pUncle));

    // 8. Sample Orderbook Tree-Walk CU Drift (`Uniform(0.98, 1.07)` + 4% deep-walk tail up to `1.112`)
    const cuDriftRatio = rng.bernoulli(0.04) ? rng.uniform(1.075, 1.112) : rng.uniform(0.98, 1.07);

    // 9. Sample Hot-Account Market Competitors & Shared Tip-Account #1 Crowd
    const kMarketBase = isCrashBurst ? rng.int(30, 56) : isModerate ? rng.int(22, 42) : rng.int(12, 26);
    // Scale competitor count slightly when W_acct = 24M to model live peak burst pressure too
    const kMarket = writableAccountCuLimit === HOT_ACCOUNT_CU_24M ? Math.round(kMarketBase * 1.45) : kMarketBase;

    const marketJitoCompetitors: KnapsackCompetitor[] = [];
    const marketAgaveCompetitors: KnapsackCompetitor[] = [];

    for (let j = 0; j < kMarket; j++) {
      const compCu = rng.int(220_000, 440_000);
      // Heavy-tail competitor tip distribution matching live 609x skew + active MEV searchers
      const qComp = clamp(0.35 + 0.64 * Math.pow(rng.next(), 1.15), 0.25, 0.99);
      let compTip = interpolateTipFloorLamports(activeSnapshot, qComp, congestionMult);
      // During crash bursts or fake-trigger tip wars, searchers escalate bids (`50-200 bps` collateral races!)
      if (isCrashBurst && j < Math.max(16, Math.floor(kMarket * 0.55))) {
        compTip = Math.round(compTip * rng.uniform(2.5, 6.5));
      } else if (isFakeTrigger && j < Math.max(6, Math.floor(kMarket * 0.25))) {
        compTip = Math.round(compTip * rng.uniform(2.0, 5.0));
      }
      const compPrioMicro = Math.round(localPrioMicroLamports * rng.uniform(0.4, 2.2));
      const compPrioLamports = Math.ceil((compCu * compPrioMicro) / 1_000_000);
      marketJitoCompetitors.push({
        cu: compCu,
        score: isBamLeader
          ? computeBamDensityScore(compTip, compPrioLamports, compCu)
          : computeJitoDensityScore(compTip, compCu),
      });
      marketAgaveCompetitors.push({
        cu: compCu,
        score: computeAgavePriorityScore(compPrioLamports, compCu, 1, 6, DEFAULT_LOADED_ACCOUNTS_CU),
      });
    }

    // Shared Jito Tip Account #1 crowd (`tipAccountRotation = false` vs `8x` sharded rotation)
    const kTipTotal = isCrashBurst ? rng.int(85, 145) : isModerate ? rng.int(55, 95) : rng.int(25, 50);
    const tipAllCompetitors: KnapsackCompetitor[] = [];
    for (let j = 0; j < kTipTotal; j++) {
      const compCu = rng.int(240_000, 460_000);
      const qComp = clamp(0.40 + 0.59 * Math.pow(rng.next(), 1.15), 0.25, 0.99);
      let compTip = interpolateTipFloorLamports(activeSnapshot, qComp, congestionMult);
      if (isCrashBurst && j < Math.floor(kTipTotal * 0.50)) {
        compTip = Math.round(compTip * rng.uniform(2.0, 5.0));
      }
      tipAllCompetitors.push({
        cu: compCu,
        score: computeJitoDensityScore(compTip, compCu),
      });
    }
    const rotatedTipCount = Math.max(2, Math.ceil(kTipTotal / JITO_TIP_ACCOUNT_COUNT));
    const tipRotatedCompetitors = tipAllCompetitors.slice(0, rotatedTipCount);

    // 10. Sample Sandwich Searcher & Aftershock Latency Drift (`arXiv:2602.10798` + `arXiv:2609.28115`)
    const sandwichGrossMevUsd = isFakeTrigger
      ? rng.uniform(0.60, 3.20)
      : trueEvUsd * rng.uniform(0.22, 0.48);
    const publicObserved = rng.bernoulli(0.85);
    const swqosPrivateObserved = rng.bernoulli(0.25);
    const validatorCrossSlotLeak = rng.bernoulli(VALIDATOR_LEAK_CROSS_SLOT_PROB);
    const publicDeliverySlotDraws = Array.from({ length: slotsWithReplay }, () =>
      rng.bernoulli(isCrashBurst ? PUBLIC_RPC_CONGESTED_DELIVERY_PROB : isModerate ? 0.58 : 0.88),
    );
    const swqosDeliverySlotDraws = Array.from({ length: maxDeadlineSlots }, () =>
      rng.bernoulli(SWQOS_NON_JITO_LAND_PROB),
    );
    const aftershockDriftUsdPerSlot = isFakeTrigger
      ? rng.uniform(0.20, 1.20)
      : trueEvUsd * (isCrashBurst ? rng.uniform(0.18, 0.34) : rng.uniform(0.06, 0.14));

    const searcherTxCount = 2; // Frontrun and backrun each pay a signature and local priority fee.
    const searcherCu = searcherTxCount * MEASURED_GALAHAD_CU.phoenixIoc;
    const searcherFeesLamports = searcherTxCount * BASE_FEE_LAMPORTS_PER_SIG +
      Math.ceil(searcherCu * localPrioMicroLamports / 1_000_000);
    const searcherTipFloorLamports = interpolateTipFloorLamports(activeSnapshot, 0.75, congestionMult);

    modeStats[mode].count++;

    // 11. Evaluate ALL 4 Concrete Execution Stacks on the EXACT SAME Episode Draw (CRN)
    for (const cfg of ARENA19_STACKS) {
      const acc = accByStack.get(cfg.id)!;
      const capBucket = acc.byCap[writableAccountCuLimit];
      capBucket.count++;

      const cbIxCount = cfg.usesJito && !cfg.dualPathSwqos ? 1 : 2;
      const requestedTxCus = txSimCus.map((simCu) =>
        cfg.flat1400k
          ? MAX_COMPUTE_UNIT_LIMIT
          : computeRequestedCu(simCu, cfg.cuTightenFactor, cbIxCount, cfg.inTxTip),
      );
      const totalRequestedCu = requestedTxCus.reduce((s, c) => s + c, 0);
      const rankAdvX = flatTotalCu / totalRequestedCu;
      acc.rankAdvantages.push(rankAdvX);
      if (mode === "phoenix_ioc_escape") {
        acc.phoenixIocRankAdvantages.push(rankAdvX);
      }
      acc.requestedCus.push(totalRequestedCu);
      if (cfg.id === "galahad_mega_jito_swqos") {
        modeStats[mode].galahadCus.push(totalRequestedCu);
      }

      // Compute realized CU & OOG revert status on slot 0 attempt
      const realizedTxCus = txSimCus.map(
        (simCu) =>
          Math.ceil(simCu * cuDriftRatio) +
          COMPUTE_BUDGET_IX_CU * cbIxCount +
          (cfg.inTxTip ? SYSTEM_TRANSFER_CU_BUFFER : 0),
      );
      const initialOogRevert = realizedTxCus.some((realCu, idx) => realCu > requestedTxCus[idx]);

      // Size tip & priority fee
      const targetPercentile = isCrashBurst ? cfg.urgentTipPercentile : cfg.baseTipPercentile;
      const rawTipFloorLamports = interpolateTipFloorLamports(
        activeSnapshot,
        targetPercentile,
        congestionMult,
      );

      let shouldSubmit = true;
      let jitoTipLamports = 0;
      let priorityFeeLamports = 0;

      if (cfg.evCappedTip) {
        // EV-capped shaded first-price bid (Krishna §2.5 + Galahad §5.2)
        const budget = computeEvCappedInclusionBudget({
          expectedValueUsd: estimatedEvUsd,
          solPriceUsd,
          cuLimit: totalRequestedCu,
          tipFloorLamports: rawTipFloorLamports,
          tipEvCapRatio: cfg.tipEvCapRatio,
          dualPathSwqos: cfg.dualPathSwqos,
          localPrioMicroLamportsPerCu: localPrioMicroLamports,
        });
        shouldSubmit = budget.shouldSubmit;
        jitoTipLamports = budget.jitoTipLamports;
        priorityFeeLamports = budget.priorityFeeLamports;
      } else if (cfg.usesJito) {
        jitoTipLamports = Math.round((cfg.staticTipUsd / solPriceUsd) * LAMPORTS_PER_SOL);
      } else {
        // `naive_1400k_public`: zero Jito tip, flat minimal static priority fee
        jitoTipLamports = 0;
        priorityFeeLamports = Math.ceil((totalRequestedCu * cfg.staticPublicPrioMicroLamports) / 1_000_000);
      }

      const baseFeeLamports = BASE_FEE_LAMPORTS_PER_SIG * numSigs;
      const baseFeeUsd = (baseFeeLamports / LAMPORTS_PER_SOL) * solPriceUsd;

      let landed = false;
      let landedSlot = maxDeadlineSlots;
      let landedViaPath: "jito" | "swqos" | "public" | "none" = "none";
      let oogTriggered = false;
      let nonJitoMissedSlot0 = false;
      let hotAccountPackedOut = false;
      let uncleBanditBurnUsd = 0;
      let failedAttemptFeesUsd = 0;
      const tipUsd = (jitoTipLamports / LAMPORTS_PER_SOL) * solPriceUsd;
      // A separate transfer has its own signature and can execute without the trade.
      const standaloneTip = jitoTipLamports > 0 && !cfg.inTxTip;

      if (shouldSubmit) {
        for (let slot = 0; slot < maxDeadlineSlots; slot++) {
          const isNonJitoThisSlot = slot < nonJitoRemainingSlots;
          const retryCuScale = slot > 0 && oogTriggered ? 1.20 : 1.0;
          const activeCu = Math.min(flatTotalCu, Math.ceil(totalRequestedCu * retryCuScale));
          const isOogThisSlot = slot === 0 ? initialOogRevert : false;

          // Competition eases modestly (~15%/slot) on retry slots after the initial burst
          const slotDecay = Math.pow(0.85, slot);
          const jitoScore = isBamLeader
            ? computeBamDensityScore(jitoTipLamports, priorityFeeLamports, activeCu)
            : computeJitoDensityScore(jitoTipLamports, activeCu);
          const agaveScore = computeAgavePriorityScore(
            priorityFeeLamports,
            activeCu,
            numSigs,
            numWriteLocks,
            DEFAULT_LOADED_ACCOUNTS_CU,
          );

          const scaledJitoMarket =
            slot === 0
              ? marketJitoCompetitors
              : marketJitoCompetitors.map((c) => ({ cu: c.cu, score: c.score * slotDecay }));
          const scaledAgaveMarket =
            slot === 0
              ? marketAgaveCompetitors
              : marketAgaveCompetitors.map((c) => ({ cu: c.cu, score: c.score * slotDecay }));

          // Path A: Jito Block Engine / BAM (only available when slot leader runs Jito!)
          let jitoAdmitted = false;
          let jitoPackedOut = false;
          if (cfg.usesJito) {
            if (isNonJitoThisSlot) {
              if (slot === 0 && !cfg.dualPathSwqos) {
                nonJitoMissedSlot0 = true;
              }
            } else {
              const mktRes = admitIntoHotAccountKnapsack(
                activeCu,
                jitoScore,
                scaledJitoMarket,
                writableAccountCuLimit,
              );
              const tipPool = cfg.tipAccountRotation ? tipRotatedCompetitors : tipAllCompetitors;
              const tipRes = admitIntoHotAccountKnapsack(
                activeCu,
                computeJitoDensityScore(jitoTipLamports, activeCu),
                slot === 0 ? tipPool : tipPool.map((c) => ({ cu: c.cu, score: c.score * slotDecay })),
                writableAccountCuLimit,
              );
              jitoAdmitted = mktRes.admitted && tipRes.admitted;
              jitoPackedOut = mktRes.packedOutBySize || tipRes.packedOutBySize || !mktRes.admitted;
            }
          }

          // Path B: Staked SWQoS RPC (`dualPathSwqos`) OR Unstaked Public RPC (`naive_1400k_public`)
          let rpcAdmitted = false;
          let rpcPackedOut = false;
          if (cfg.dualPathSwqos) {
            // Dual-path races SWQoS simultaneously on non-Jito slots (or if Jito legacy BE missed)
            if (!jitoAdmitted && swqosDeliverySlotDraws[slot]) {
              const swRes = admitIntoHotAccountKnapsack(
                activeCu,
                agaveScore,
                scaledAgaveMarket,
                writableAccountCuLimit,
              );
              rpcAdmitted = swRes.admitted;
              rpcPackedOut = swRes.packedOutBySize || !swRes.admitted;
            }
          } else if (!cfg.usesJito) {
            if (publicDeliverySlotDraws[slot]) {
              const pubRes = admitIntoHotAccountKnapsack(
                activeCu,
                agaveScore,
                scaledAgaveMarket,
                writableAccountCuLimit,
              );
              rpcAdmitted = pubRes.admitted;
              rpcPackedOut = pubRes.packedOutBySize || !pubRes.admitted;
            }
          }

          if (slot === 0 && (jitoPackedOut || rpcPackedOut) && !jitoAdmitted && !rpcAdmitted) {
            hotAccountPackedOut = true;
          }

          const candidatePath: "jito" | "swqos" | "public" | "none" = jitoAdmitted
            ? "jito"
            : rpcAdmitted
              ? cfg.dualPathSwqos
                ? "swqos"
                : "public"
              : "none";

          if (candidatePath === "none") {
            continue;
          }

          if (slotUncled[slot]) {
            if (candidatePath === "jito" && standaloneTip && !isOogThisSlot) {
              const replaySlot = slotUncled.findIndex((skipped, idx) => idx > slot && !skipped);
              if (replaySlot !== -1 && publicDeliverySlotDraws[replaySlot]) {
                uncleBanditBurnUsd += tipUsd;
                failedAttemptFeesUsd += (BASE_FEE_LAMPORTS_PER_SIG / LAMPORTS_PER_SOL) * solPriceUsd;
              }
            }
            continue;
          }

          // A canonical unbundled revert charges fees. A failed atomic bundle does not.
          if (isOogThisSlot) {
            oogTriggered = true;
            if (candidatePath !== "jito") {
              failedAttemptFeesUsd += baseFeeUsd + (priorityFeeLamports / LAMPORTS_PER_SOL) * solPriceUsd;
            }
            continue;
          }

          // Clean landing!
          landed = true;
          landedSlot = slot;
          landedViaPath = candidatePath;
          break;
        }
      }

      if (oogTriggered) acc.oogReverts++;
      if (nonJitoMissedSlot0) acc.nonJitoSlotMisses++;
      if (hotAccountPackedOut) {
        acc.hotAccountPackOuts++;
        capBucket.packOuts++;
      }
      if (uncleBanditBurnUsd > 0) {
        acc.uncleBanditBurns++;
      }
      acc.uncleBanditBurnUsd.push(uncleBanditBurnUsd);

      // Compute fees paid, tip-war overbid, sandwich loss, latency drift, and net execution EV
      let totalFeeUsd = failedAttemptFeesUsd + uncleBanditBurnUsd;
      let sandwichLossUsd = 0;
      let tipWarOverbidUsd = 0;
      let netEvUsd = 0;

      if (landed) {
        acc.landed++;
        capBucket.landed++;
        if (landedSlot === 0) acc.slot0Landed++;
        acc.latencies.push(landedSlot);

        if (cfg.id === "naive_1400k_public") modeStats[mode].naiveLanded++;
        if (cfg.id === "galahad_mega_jito_swqos") modeStats[mode].galahadLanded++;

        const paidTip = landedViaPath === "jito" || cfg.inTxTip;
        const standaloneTipFeeUsd = landedViaPath === "jito" && standaloneTip
          ? (BASE_FEE_LAMPORTS_PER_SIG / LAMPORTS_PER_SOL) * solPriceUsd
          : 0;
        const landedPrioUsd = (priorityFeeLamports / LAMPORTS_PER_SOL) * solPriceUsd;
        totalFeeUsd += baseFeeUsd + (paidTip ? tipUsd : 0) + standaloneTipFeeUsd + landedPrioUsd;
        tipWarOverbidUsd = Math.max(0, totalFeeUsd - trueEvUsd);

        const victimBundleTxCount = txCount + Number(standaloneTip);
        const canWrapBundle = landedViaPath === "jito" && !cfg.useJitoDontFront &&
          victimBundleTxCount + searcherTxCount <= JITO_MAX_BUNDLE_TXS;
        const hasPriorCanonicalSlot = slotUncled.slice(0, landedSlot).includes(false);
        const hasCrossSlotLeak = landedViaPath === "jito" && validatorCrossSlotLeak && hasPriorCanonicalSlot;
        const exposed = canWrapBundle || hasCrossSlotLeak ||
          (landedViaPath === "public" && publicObserved) ||
          (landedViaPath === "swqos" && swqosPrivateObserved);

        if (exposed) {
          const attackTipLamports = canWrapBundle && !hasCrossSlotLeak
            ? Math.max(searcherTipFloorLamports, jitoTipLamports + JITO_MIN_TIP_LAMPORTS)
            : 0;
          const attackCostUsd = ((searcherFeesLamports + attackTipLamports) / LAMPORTS_PER_SOL) * solPriceUsd;
          const limitLossUsd = cfg.maxExtraSlippageBps === null
            ? Infinity
            : referenceTradeNotionalUsd * cfg.maxExtraSlippageBps / 10_000;
          const feasibleLossUsd = Math.min(sandwichGrossMevUsd, limitLossUsd);
          if (feasibleLossUsd > attackCostUsd) sandwichLossUsd = feasibleLossUsd;
        }

        if (sandwichLossUsd > 1e-6) acc.sandwiched++;

        const latencyDriftUsd = landedSlot * aftershockDriftUsdPerSlot;
        netEvUsd = trueEvUsd - latencyDriftUsd - sandwichLossUsd - totalFeeUsd;
      } else {
        // Missed deadline (failed to land within 4 slots / 1.6s): forfeit time-critical opportunity & pay missed-escape drift
        acc.latencies.push(maxDeadlineSlots);
        const missPenaltyUsd = isFakeTrigger ? 0 : aftershockDriftUsdPerSlot * 1.5;
        netEvUsd = -missPenaltyUsd - totalFeeUsd;
      }

      acc.sandwichLossesUsd.push(sandwichLossUsd);
      acc.tipWarOverbidsUsd.push(tipWarOverbidUsd);
      acc.totalFeesUsd.push(totalFeeUsd);
      acc.netEvsUsd.push(netEvUsd);
      capBucket.evs.push(netEvUsd);
    }
  }

  const stacks: JitoStackMetrics[] = ARENA19_STACKS.map((cfg) => {
    const a = accByStack.get(cfg.id)!;
    const medSlot = quantile(a.latencies, 0.50);
    return {
      stack: cfg.id,
      landingRatePct: round((a.landed / episodes) * 100, 2),
      slot0LandingRatePct: round((a.slot0Landed / episodes) * 100, 2),
      medianSlotLatency: round(medSlot, 2),
      meanSlotLatency: round(mean(a.latencies), 3),
      p95SlotLatency: round(quantile(a.latencies, 0.95), 2),
      medianLatencyMs: round(medSlot * 400, 1),
      tipPerCuRankAdvantageX: round(mean(a.rankAdvantages), 3),
      phoenixIocRankAdvantageX: round(mean(a.phoenixIocRankAdvantages), 3),
      meanRequestedCu: Math.round(mean(a.requestedCus)),
      sandwichLossRatePct: round((a.sandwiched / Math.max(1, a.landed)) * 100, 2),
      meanSandwichLossUsd: round(mean(a.sandwichLossesUsd), 3),
      tipWarOverbidLossUsd: round(mean(a.tipWarOverbidsUsd), 4),
      uncleBanditBurnedTipsPct: round((a.uncleBanditBurns / episodes) * 100, 2),
      meanUncleBanditBurnUsd: round(mean(a.uncleBanditBurnUsd), 4),
      oogRevertRatePct: round((a.oogReverts / episodes) * 100, 2),
      nonJitoSlotMissRatePct: round((a.nonJitoSlotMisses / episodes) * 100, 2),
      hotAccountPackOutRatePct: round((a.hotAccountPackOuts / episodes) * 100, 2),
      meanTotalFeeUsd: round(mean(a.totalFeesUsd), 4),
      netExecutionEvUsd: round(mean(a.netEvsUsd), 2),
      p05ExecutionEvUsd: round(quantile(a.netEvsUsd, 0.05), 2),
    };
  });

  const byHotAccountCap: JitoHotAccountTierBreakdown[] = [
    HOT_ACCOUNT_CU_12M,
    HOT_ACCOUNT_CU_24M,
  ].map((cap) => {
    const epCount = accByStack.get("naive_1400k_public")!.byCap[cap].count;
    return {
      writableAccountCuLimit: cap,
      episodeCount: epCount,
      byStack: ARENA19_STACKS.map((cfg) => {
        const b = accByStack.get(cfg.id)!.byCap[cap];
        return {
          stack: cfg.id,
          landingRatePct: round((b.landed / Math.max(1, b.count)) * 100, 2),
          hotAccountPackOutRatePct: round((b.packOuts / Math.max(1, b.count)) * 100, 2),
          netExecutionEvUsd: round(mean(b.evs), 2),
        };
      }),
    };
  });

  const byExecutionMode: JitoModeBreakdown[] = (
    ["phoenix_ioc_escape", "predict_phoenix_1tx_shield", "range_weld_2tx_bundle"] as const
  ).map((mode) => {
    const ms = modeStats[mode];
    const galahadCu = Math.round(mean(ms.galahadCus));
    return {
      mode,
      measuredActualCu: ms.measuredActualCu,
      episodeCount: ms.count,
      flat1400kTotalCu: ms.flatCu,
      galahadTightenedCu: galahadCu,
      rankAdvantageX: round(ms.flatCu / Math.max(1, galahadCu), 3),
      naiveLandingRatePct: round((ms.naiveLanded / Math.max(1, ms.count)) * 100, 2),
      galahadLandingRatePct: round((ms.galahadLanded / Math.max(1, ms.count)) * 100, 2),
    };
  });

  const sNaive = stacks[0];
  const sStatic = stacks[1];
  const sTight = stacks[2];
  const sMega = stacks[3];

  return {
    arena: "jito_bundle_fee_optimization",
    episodes,
    protocolCalibration: {
      maxComputeUnitLimit: MAX_COMPUTE_UNIT_LIMIT,
      computeBudgetIxCu: COMPUTE_BUDGET_IX_CU,
      hotAccountCuLimitsTested: [HOT_ACCOUNT_CU_12M, HOT_ACCOUNT_CU_24M],
      jitoMinTipLamports: JITO_MIN_TIP_LAMPORTS,
      jitoLeaderShare: JITO_LEADER_SHARE,
      jitoTipAccountCount: JITO_TIP_ACCOUNT_COUNT,
      swqosStakedTpuShare: SWQOS_STAKED_TPU_SHARE,
      swqosNonJitoLandProb: SWQOS_NON_JITO_LAND_PROB,
      tipFloorHeavyTailP99OverP50X: round(
        JITO_TIP_FLOOR_CALM_SNAPSHOT.p99Sol / JITO_TIP_FLOOR_CALM_SNAPSHOT.p50Sol,
        2,
      ),
      tipFloor5MinP75JumpX: round(
        JITO_TIP_FLOOR_SPIKE_SNAPSHOT.p75Sol / JITO_TIP_FLOOR_CALM_SNAPSHOT.p75Sol,
        2,
      ),
      validatorLeakCrossSlotProb: VALIDATOR_LEAK_CROSS_SLOT_PROB,
    },
    stacks,
    byHotAccountCap,
    byExecutionMode,
    galahadVsNaiveEvGainUsd: round(sMega.netExecutionEvUsd - sNaive.netExecutionEvUsd, 2),
    galahadVsStaticJitoEvGainUsd: round(sMega.netExecutionEvUsd - sStatic.netExecutionEvUsd, 2),
    galahadVsTightenedJitoOnlyEvGainUsd: round(sMega.netExecutionEvUsd - sTight.netExecutionEvUsd, 2),
    galahadLandingAdvantageOverTightenedPp: round(sMega.landingRatePct - sTight.landingRatePct, 2),
    keyFinding:
      `Arena 19 (Jito+CU+SWQoS across 12M/24M hot-account caps, 609x tip_floor tail, fake-trigger tip wars, uncled slots & 5% non-Jito leaders): ` +
      `naive_1400k_public lands ${sNaive.landingRatePct}% (${sNaive.sandwichLossRatePct}% sandwiched, EV $${sNaive.netExecutionEvUsd}); ` +
      `static_jito_1400k lands ${sStatic.landingRatePct}% (${sStatic.sandwichLossRatePct}% sandwiched, ${sStatic.uncleBanditBurnedTipsPct}% uncle-bandit burn, $${sStatic.tipWarOverbidLossUsd} tip overbid, EV $${sStatic.netExecutionEvUsd}); ` +
      `tightened_jito_only lands ${sTight.landingRatePct}% (${sTight.nonJitoSlotMissRatePct}% non-Jito slot-0 miss, ${sTight.tipPerCuRankAdvantageX}x rank, ${sTight.uncleBanditBurnedTipsPct}% uncle burn, EV $${sTight.netExecutionEvUsd}); ` +
      `galahad_mega_jito_swqos lands at ${sMega.landingRatePct}% landing (${sMega.slot0LandingRatePct}% slot-0), ${sMega.phoenixIocRankAdvantageX}x Phoenix IOC rank (${sMega.tipPerCuRankAdvantageX}x overall), ` +
      `${sMega.sandwichLossRatePct}% sandwiched, $${sMega.tipWarOverbidLossUsd} tip overbid, ${sMega.uncleBanditBurnedTipsPct}% uncle burn, and $${sMega.netExecutionEvUsd} net EV.`,
  };
}
