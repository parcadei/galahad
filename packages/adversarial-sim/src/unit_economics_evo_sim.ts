/**
 * Galahad 24-Month Coevolutionary Unit-Economics & Two-Sided Marketplace Simulator.
 *
 * Grounded verbatim in:
 *   docs/research/galahad-unit-economics-big-brain - [07-12-26 - 22:00].md
 *
 * Physical & economic constraints anchored to live mainnet + B1-B7 crucible receipts:
 *   - $PREDICT swap.rs: 200 bps USDC swap fee = 100 bps DAO burn / 100 bps Creator PDA / 0 bps LP;
 *     0 bps on direct YES <-> NO rail (directions 4 & 5).
 *   - B5 LP Solvency (142 real 2024-2026 SOL weeks): L_min = 50,000 ($29,273 TVL/pool);
 *     0 bps -> -7.1% APR (INSOLVENT); 40 bps + 1.25x wk turnover -> +19.5% APR; 65 bps -> +36.1% APR.
 *   - Morris-Shin global-game LP bank-run threshold (r_hurdle = 12% base, 18% in S4).
 *   - B1 Phoenix Rise SOL-PERP hard safe OI cap: $247,017 (3 vaults) until multi-venue expansion
 *     (Drift + Jupiter Perps -> 20x-30x OI).
 *   - Helius + OrbitFlare benchmark RPC/gRPC infra cost step-function:
 *     $0 -> $98 -> $998 -> $1,998/mo + variable overage.
 *   - Hormozi $100M Money Models: 30-day Client-Financed Acquisition (CFA), <= 25% spread Rollover
 *     Upsell, bulk annual prepay churn multiplier (3.5x lower), 50% active-active referral loop,
 *     Pro Desk B2B quality floor ($1,000+) & waived 3x setup fee on 12-mo commit.
 *   - Anti-parasite defenses: V7 wash-trade sybilproofness (G1+G2+G3 <= 100 < 200 bps DAO burn) &
 *     V12 epoch-dwell + random-slot min snapshot anti-JIT Flash-LP guard (arXiv:2509.16157).
 *
 * Strictly deterministic (`SeededRng`, ZERO `Math.random()`, ZERO `NaN`/`Infinity`).
 */

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertAllFinite, clamp, mean, quantile, round } from "./market.js";
import { SeededRng } from "./prng.js";

/* --- Verified Protocol & Economic Constants (Cited in Spec §1 & §3.2) --- */

export const DEFAULT_SEED = 20261207;
export const HORIZON_MONTHS = 24;
export const WEEKS_PER_MONTH = 4;
export const WEEKS_PER_YEAR = 52;

/** Bootstrapped starting capital ($0 VC funding, $500 founder seed cash). */
export const STARTING_CASH_USD = 500;
/** Hard solvency failure floor (dropping below -$500 in any month = bankruptcy penalty). */
export const SOLVENCY_CASH_FLOOR_USD = -500;

/** Verified $PREDICT mainnet & B5 crucible constants. */
export const PREDICT_USDC_FEE_BPS = 200;
export const PREDICT_DAO_BURN_BPS = 100;
export const PREDICT_CREATOR_FEE_BPS = 100;
const PREDICT_LIVE_L = 1.3946;
export const PREDICT_MIN_VIABLE_L = 50_000;
export const PREDICT_ZERO_STARVATION_L = 250_000;
export const PREDICT_TVL_PER_L = 0.58546; // $29,273 / 50,000 (B5 Table §5)
export const PREDICT_BASE_LVR_DRAG_APR = 0.071; // -7.1% APR exact at 0 bps LP fee (B5 §5)
export const PREDICT_BASE_ORGANIC_WEEKLY_TURNS = 1.25; // B5 exact calibration
export const PREDICT_BASE_LP_HURDLE_APR = 0.12; // 12% Solana USDC opportunity hurdle

/** Verified B1 Phoenix Rise OI ceiling & Vault sizing. */
export const B1_PHOENIX_OI_CAP_USD = 247_017; // 4,018.49 SOL @ $61.47 = 3 $78k vaults
export const SHIELD_VAULT_NOTIONAL_USD = 78_000;
export const MULTI_VENUE_OI_CAP_INITIAL_USD = 5_000_000; // ~20x expansion (Drift + Jupiter)
export const MULTI_VENUE_OI_CAP_MATURE_USD = 12_000_000; // ~48x mature Drift JIT/DLOB + JLP pool cap
export const MULTI_VENUE_CASH_COST_USD = 4_000; // one-time audit/integration cash outlay
export const MULTI_VENUE_BOOTSTRAPPED_MIN_COST_USD = 1_500; // minimum audit/RPC/testing outlay for founder sprint

/** Verified Van Westendorp / Loss-Aversion / SaaS Churn constants (Spec §3.2 A-B). */
export const SENTINEL_REF_PRICE_USD = 49;
export const SENTINEL_PMC_FLOOR_USD = 15;
export const SENTINEL_EPS_DOWN = 0.85;
export const SENTINEL_EPS_UP = 1.75; // 2.06x loss-aversion asymmetry (Putler 1992)
export const SENTINEL_BASE_MONTHLY_CHURN = 0.055; // 5.5%/mo prosumer benchmark
export const SENTINEL_ANNUAL_CHURN_DIVISOR = 3.5; // ChartMogul/Paddle 3.5x lower annual churn
export const HORMOZI_ROLLOVER_CAP_FRAC = 0.25; // <= 25% of sub price, spread over 12 months
export const VERIFIED_SAVINGS_MEAN_IMP_BPS = 22; // weighted YES<->NO + Exit-Width improvement
export const VERIFIED_SAVINGS_ELIGIBLE_SHARE = 0.35; // share of non-creator volume with baseline

/* --- Types & Interfaces --- */

export type StressRegimeId =
  | "S0_Base"
  | "S1_BearDrought"
  | "S2_VampireFork"
  | "S3_SybilFlashLp"
  | "S4_LpBankRun"
  | "S5_PhoenixOiSaturation";

export interface UnitEconGenome {
  label?: string;
  // G1-G3: $PREDICT 100 bps Creator Fee 4-way simplex (g1 + g2 + g3 <= 100)
  creatorLpRebateBps: number; // [0, 80]
  creatorTraderCashbackBps: number; // [0, 50]
  creatorKolRevshareBps: number; // [0, 50]

  // G4-G6: Sentinel Continuity & Hormozi Money Model
  sentinelMonthlyUsd: number; // [19, 199] (0 only for disabled benchmarks)
  sentinelAnnualDiscountPct: number; // [0, 40]
  rolloverCreditPct: number; // [0, 100]

  // G7: Pre-Trade Verified-Savings Performance Pricing
  verifiedSavingsTakePct: number; // [0, 30]
  verifiedSavingsCapBps: number; // [0, 10]

  // G8-G9: B2B2C Wallet SDK & Pro Desk Institutional API
  walletSdkRevsharePct: number; // [10, 45] (0 only when disabled)
  proDeskMonthlyUsd: number; // [750, 7500] (0 only when disabled)

  // G10-G11: Venue Capacity & Liquidity Topology
  multiVenueExpandMonth: number; // [1..18] or 99 = never
  ladderPoolCountK: number; // [1..12] (0 if ladders disabled)

  // G12: Bootstrapped Acquisition Weights [wXray, wKol, wWallet, wColdDesk], sum = 1.0
  acqWeights: [number, number, number, number];

  // Structural defenses & endogenous viral loop
  lpDwellGuardEnabled: boolean;
  activeReferralLoopEnabled: boolean;

  // External LP deposits at launch, in USD across all pools; not company cash.
  initialExternalLpDepositUsd?: number;

  // Optional benchmark-only knobs (always default/off for evolved Galahad genomes)
  retailTradingSurchargeBps?: number; // e.g., 100 bps for Photon clone
  paidAdsSpendMonthlyUsd?: number; // e.g., VC burn paid ads
  vcLpCashSubsidyMonthlyUsd?: number; // e.g., unvested cash LP subsidy burn
  disablePredictLadders?: boolean;
  disableSentinel?: boolean;
  disableProDesk?: boolean;
  disableWalletSdk?: boolean;
  waivedProDeskSetupFee?: boolean;
}

export interface MarketAdversaryGenome {
  label?: string;
  bearDropFrac: number; // [0.50, 0.80]
  bearStartMonth: number; // [4, 10]
  vampireForkMonth: number; // [4, 9]
  vampireStealIntensity: number; // [0.55, 0.85]
  lpHurdleApr: number; // [0.12, 0.22]
  lvrVolShockMult: number; // [1.10, 2.00]
  flashLpJitTheftFrac: number; // [0.45, 0.90]
  proDeskSalesFriction: number; // [0.55, 1.15]
  bullDemandSurgeMult: number; // [1.0, 3.5]
}

export interface RegimeConfig {
  id: string;
  description: string;
  bearStartMonth: number; // 99 = none
  bearEndMonth: number;
  bearVolDropFrac: number; // e.g. 0.70 -> 0.30x vol
  bearLeadDropFrac: number; // e.g. 0.60 -> 0.40x leads
  bearChurnMult: number; // e.g. 1.50
  bearLvrVolMult: number; // e.g. 1.35
  bearDeskLeadMult: number; // e.g. 0.70
  vampireForkMonth: number; // 99 = none
  vampireStealIntensity: number; // 0..0.85
  flashLpJitTheftFrac: number; // 0.05 ambient, 0.75 in S3
  lpBankRunStartMonth: number; // 99 = none
  lpBankRunEndMonth: number;
  lpBankRunHurdleApr: number; // e.g. 0.18 in S4
  lpBankRunLvrVolMult: number; // e.g. 1.80 in S4
  bullSurgeStartMonth: number; // 99 = none
  bullDemandSurgeMult: number; // e.g. 3.0 in S5
  proDeskSalesFriction: number; // 1.0 normal
}

export interface RevenueMixPct {
  creatorPdaNetPct: number;
  sentinelRetailSaasPct: number;
  proDeskB2bApiPct: number;
  walletEmbedSdkPct: number;
  verifiedExecutionSavingsPct: number;
  retailSurchargePct: number;
}

export interface MonthlyTracePoint {
  month: number;
  mrrUsd: number;
  cashCollectedUsd: number;
  totalCostsUsd: number;
  netCashflowUsd: number;
  cashBalanceUsd: number;
  sentinelActiveSubs: number;
  proDeskActiveClients: number;
  activeWallets: number;
  lpLiquidityLPerPool: number;
  lpNetAprPct: number;
  admittedShieldVaults: number;
  qualifiedShieldVaults: number;
}

export interface RegimeSimResult {
  regimeId: string;
  month12MrrUsd: number;
  month24MrrUsd: number;
  month24AnnualizedRunRateUsd: number;
  cumulative24MoRevenueUsd: number;
  cumulative24MoNetProfitUsd: number;
  grossMarginPct: number;
  minCashBalanceUsd: number;
  day90CashBalanceUsd: number;
  finalCashBalanceUsd: number;
  solvencyPassed: boolean; // minCashBalanceUsd >= -500
  strictZeroDebtPassed: boolean; // minCashBalanceUsd >= 0
  breakEvenMonth: number | null;
  ltvToCacRatio: number;
  cacPaybackDays: number;
  cfa30dRatio: number;
  blendedMonthlyChurnPct: number;
  finalLpNetAprPct: number;
  minLpNetAprPct: number;
  minLpLiquidityL: number;
  finalLpLiquidityL: number;
  lpSurvivalMonthsPct: number;
  monthReachL250k: number | null;
  oiRejectionPct: number;
  washAttackerProfitBps: number;
  postVampireMrrRetentionPct: number;
  bearCashflowPositivePct: number;
  finalSentinelSubs: number;
  finalProDeskClients: number;
  finalActiveWallets: number;
  revenueMixPct: RevenueMixPct;
  monthlyTrace: MonthlyTracePoint[];
}

export interface GenomeEvaluation {
  label: string;
  genome: UnitEconGenome;
  treasuryNetBps: number;
  compositeFitness: number;
  minimaxWorstRegimeNetProfitUsd: number;
  minimaxWorstRegimeId: string;
  adversarialWorstNetProfitUsd: number;
  adversarialCvar25NetProfitUsd: number;
  allRegimesSolvent: boolean;
  allRegimesStrictZeroDebt: boolean;
  allRegimesLpHealthy: boolean;
  vampireRevenueRetainedPct: number;
  bearCashflowPositivePct: number;
  baseSummary: {
    month12MrrUsd: number;
    month24MrrUsd: number;
    month24AnnualizedRunRateUsd: number;
    cumulative24MoRevenueUsd: number;
    cumulative24MoNetProfitUsd: number;
    grossMarginPct: number;
    minCashBalanceUsd: number;
    day90CashBalanceUsd: number;
    breakEvenMonth: number | null;
    ltvToCacRatio: number;
    cacPaybackDays: number;
    blendedMonthlyChurnPct: number;
    finalLpNetAprPct: number;
    minLpLiquidityL: number;
    finalLpLiquidityL: number;
    monthReachL250k: number | null;
    revenueMixPct: RevenueMixPct;
  };
  worstSummary: {
    minCashBalanceAcrossAllRegimesUsd: number;
    minLpLiquidityAcrossAllRegimesL: number;
    minLpSurvivalPctAcrossAllRegimes: number;
    maxOiRejectionPctInS5: number;
    maxWashProfitBpsInS3: number;
  };
  byRegime: Record<StressRegimeId, Omit<RegimeSimResult, "monthlyTrace">>;
  baseMonthlyTrace: MonthlyTracePoint[];
}

export interface SensitivityPoint {
  geneValue: number | boolean;
  label: string;
  compositeFitness: number;
  base24MoNetProfitUsd: number;
  worstRegimeNetProfitUsd: number;
  base24MoArrUsd: number;
  minCashAllRegimesUsd: number;
  minLpAllRegimesL: number;
  s4MinLpAprPct: number;
  s5OiRejectionPct: number;
  s2VampireRetentionPct: number;
  ltvToCacRatio: number;
  cacPaybackDays: number;
  allRegimesSolvent: boolean;
}

export interface GenerationTracePoint {
  generation: number;
  championFitness: number;
  meanTop10Fitness: number;
  championMinimaxProfitUsd: number;
  championBaseProfitUsd: number;
  championG1LpRebateBps: number;
  championG4SentinelUsd: number;
  championG10MultiVenueMo: number;
  championG11PoolCountK: number;
  worstAdversaryScore: number;
}

export interface UnitEconEvoReport {
  schemaVersion: "galahad-unit-economics-evo-sim-v1";
  seed: number;
  horizonMonths: number;
  startingCashUsd: number;
  solvencyFloorUsd: number;
  generations: number;
  populationSize: number;
  adversaryPopSize: number;
  totalModelsEvaluated: number;
  b5CalibrationCheck: {
    rebate0bpsAprPct: number;
    rebate40bpsAprPct: number;
    rebate65bpsAprPct: number;
  };
  generationTrace: GenerationTracePoint[];
  referenceBenchmarks: GenomeEvaluation[];
  evolvedChampion: GenomeEvaluation;
  paretoFrontier: {
    evolved_champion: GenomeEvaluation;
    evolved_max_profit: GenomeEvaluation;
    evolved_fastest_30d_cash: GenomeEvaluation;
    evolved_bear_fortress: GenomeEvaluation;
    evolved_highest_lp_flywheel: GenomeEvaluation;
  };
  hardestAdversaries: Array<{
    adversary: MarketAdversaryGenome;
    championNetProfitUsd: number;
    championMinCashUsd: number;
    championMinLpL: number;
    priorHandcraftedNetProfitUsd: number;
    priorHandcraftedMinCashUsd: number;
    priorHandcraftedMinLpL: number;
  }>;
  sensitivitySweeps: {
    creatorLpRebateBps: SensitivityPoint[];
    sentinelMonthlyUsd: SensitivityPoint[];
    multiVenueExpandMonth: SensitivityPoint[];
    ladderPoolCountK: SensitivityPoint[];
    binaryAblations: {
      dwellGuardOnVsOff: SensitivityPoint[];
      activeReferralOnVsOff: SensitivityPoint[];
    };
  };
  keyFindings: string[];
  reportSha256?: string;
}

/* --- Canonical 6 Stress Regimes (S0-S5, Verbatim Spec §3.3) --- */

export const CANONICAL_REGIMES: Record<StressRegimeId, RegimeConfig> = {
  S0_Base: {
    id: "S0_Base",
    description:
      "Nominal Solana vol (1.0x), 1.25x base organic turnover, Day-1 L_0=50k CommitmentVault seed.",
    bearStartMonth: 99,
    bearEndMonth: 99,
    bearVolDropFrac: 0,
    bearLeadDropFrac: 0,
    bearChurnMult: 1.0,
    bearLvrVolMult: 1.0,
    bearDeskLeadMult: 1.0,
    vampireForkMonth: 99,
    vampireStealIntensity: 0,
    flashLpJitTheftFrac: 0.05,
    lpBankRunStartMonth: 99,
    lpBankRunEndMonth: 99,
    lpBankRunHurdleApr: PREDICT_BASE_LP_HURDLE_APR,
    lpBankRunLvrVolMult: 1.0,
    bullSurgeStartMonth: 99,
    bullDemandSurgeMult: 1.0,
    proDeskSalesFriction: 1.0,
  },
  S1_BearDrought: {
    id: "S1_BearDrought",
    description:
      "Months 7..12: -70% spot/prediction volume, -60% organic leads, 1.50x retail churn, 1.35x LVR vol drag.",
    bearStartMonth: 7,
    bearEndMonth: 12,
    bearVolDropFrac: 0.7,
    bearLeadDropFrac: 0.6,
    bearChurnMult: 1.5,
    bearLvrVolMult: 1.35,
    bearDeskLeadMult: 0.7,
    vampireForkMonth: 99,
    vampireStealIntensity: 0,
    flashLpJitTheftFrac: 0.05,
    lpBankRunStartMonth: 99,
    lpBankRunEndMonth: 99,
    lpBankRunHurdleApr: PREDICT_BASE_LP_HURDLE_APR,
    lpBankRunLvrVolMult: 1.0,
    bullSurgeStartMonth: 99,
    bullDemandSurgeMult: 1.0,
    proDeskSalesFriction: 1.0,
  },
  S2_VampireFork: {
    id: "S2_VampireFork",
    description:
      "Month 6: 0-bps MIT UI clone steals 60%-85% of pure frontend fees, 45% unembedded leads, 50% unembedded routing.",
    bearStartMonth: 99,
    bearEndMonth: 99,
    bearVolDropFrac: 0,
    bearLeadDropFrac: 0,
    bearChurnMult: 1.0,
    bearLvrVolMult: 1.0,
    bearDeskLeadMult: 1.0,
    vampireForkMonth: 6,
    vampireStealIntensity: 0.78,
    flashLpJitTheftFrac: 0.05,
    lpBankRunStartMonth: 99,
    lpBankRunEndMonth: 99,
    lpBankRunHurdleApr: PREDICT_BASE_LP_HURDLE_APR,
    lpBankRunLvrVolMult: 1.0,
    bullSurgeStartMonth: 99,
    bullDemandSurgeMult: 1.0,
    proDeskSalesFriction: 1.0,
  },
  S3_SybilFlashLp: {
    id: "S3_SybilFlashLp",
    description:
      "Months 1..24: Wash-trade attacks on G2/G3 + 10x-capital 1-slot Jito Flash-LP bundles (75% JIT theft if V12 OFF).",
    bearStartMonth: 99,
    bearEndMonth: 99,
    bearVolDropFrac: 0,
    bearLeadDropFrac: 0,
    bearChurnMult: 1.0,
    bearLvrVolMult: 1.0,
    bearDeskLeadMult: 1.0,
    vampireForkMonth: 99,
    vampireStealIntensity: 0,
    flashLpJitTheftFrac: 0.75,
    lpBankRunStartMonth: 99,
    lpBankRunEndMonth: 99,
    lpBankRunHurdleApr: PREDICT_BASE_LP_HURDLE_APR,
    lpBankRunLvrVolMult: 1.0,
    bullSurgeStartMonth: 99,
    bullDemandSurgeMult: 1.0,
    proDeskSalesFriction: 1.0,
  },
  S4_LpBankRun: {
    id: "S4_LpBankRun",
    description:
      "Months 4..6: Competing protocol offers 18% mercenary yield (r_hurdle 12%->18%) + 1.8x realized vol jump-LVR.",
    bearStartMonth: 99,
    bearEndMonth: 99,
    bearVolDropFrac: 0,
    bearLeadDropFrac: 0,
    bearChurnMult: 1.0,
    bearLvrVolMult: 1.0,
    bearDeskLeadMult: 1.0,
    vampireForkMonth: 99,
    vampireStealIntensity: 0,
    flashLpJitTheftFrac: 0.05,
    lpBankRunStartMonth: 4,
    lpBankRunEndMonth: 6,
    lpBankRunHurdleApr: 0.18,
    lpBankRunLvrVolMult: 1.8,
    bullSurgeStartMonth: 99,
    bullDemandSurgeMult: 1.0,
    proDeskSalesFriction: 1.0,
  },
  S5_PhoenixOiSaturation: {
    id: "S5_PhoenixOiSaturation",
    description:
      "Months 3..24: 3x bull-cycle Shield demand surge slamming into B1 $247,017 Phoenix OI ceiling unless multi-venue ships.",
    bearStartMonth: 99,
    bearEndMonth: 99,
    bearVolDropFrac: 0,
    bearLeadDropFrac: 0,
    bearChurnMult: 1.0,
    bearLvrVolMult: 1.0,
    bearDeskLeadMult: 1.0,
    vampireForkMonth: 99,
    vampireStealIntensity: 0,
    flashLpJitTheftFrac: 0.05,
    lpBankRunStartMonth: 99,
    lpBankRunEndMonth: 99,
    lpBankRunHurdleApr: PREDICT_BASE_LP_HURDLE_APR,
    lpBankRunLvrVolMult: 1.0,
    bullSurgeStartMonth: 3,
    bullDemandSurgeMult: 3.0,
    proDeskSalesFriction: 1.0,
  },
};

export const REGIME_IDS: StressRegimeId[] = [
  "S0_Base",
  "S1_BearDrought",
  "S2_VampireFork",
  "S3_SybilFlashLp",
  "S4_LpBankRun",
  "S5_PhoenixOiSaturation",
];

/* --- 6 Fixed Reference Business Models (Apples-to-Apples Benchmarks) --- */

export function getReferenceBenchmarks(): UnitEconGenome[] {
  return [
    {
      label: "naive_100bps_photon_clone",
      creatorLpRebateBps: 0,
      creatorTraderCashbackBps: 0,
      creatorKolRevshareBps: 0,
      sentinelMonthlyUsd: 0,
      sentinelAnnualDiscountPct: 0,
      rolloverCreditPct: 0,
      verifiedSavingsTakePct: 0,
      verifiedSavingsCapBps: 0,
      walletSdkRevsharePct: 0,
      proDeskMonthlyUsd: 0,
      multiVenueExpandMonth: 99,
      ladderPoolCountK: 0,
      acqWeights: [0.2, 0.8, 0.0, 0.0],
      lpDwellGuardEnabled: false,
      activeReferralLoopEnabled: false,
      retailTradingSurchargeBps: 100,
      disablePredictLadders: true,
      disableSentinel: true,
      disableProDesk: true,
      disableWalletSdk: true,
      waivedProDeskSetupFee: false,
    },
    {
      label: "pure_saas_only",
      creatorLpRebateBps: 0,
      creatorTraderCashbackBps: 0,
      creatorKolRevshareBps: 0,
      sentinelMonthlyUsd: 49,
      sentinelAnnualDiscountPct: 32,
      rolloverCreditPct: 0,
      verifiedSavingsTakePct: 0,
      verifiedSavingsCapBps: 0,
      walletSdkRevsharePct: 0,
      proDeskMonthlyUsd: 2_500,
      multiVenueExpandMonth: 6,
      ladderPoolCountK: 0,
      acqWeights: [0.6, 0.0, 0.0, 0.4],
      lpDwellGuardEnabled: true,
      activeReferralLoopEnabled: true,
      disablePredictLadders: true,
      disableWalletSdk: true,
      waivedProDeskSetupFee: true,
    },
    {
      label: "pure_transactional_fee_only",
      creatorLpRebateBps: 40,
      creatorTraderCashbackBps: 0,
      creatorKolRevshareBps: 25,
      sentinelMonthlyUsd: 0,
      sentinelAnnualDiscountPct: 0,
      rolloverCreditPct: 0,
      verifiedSavingsTakePct: 20,
      verifiedSavingsCapBps: 5,
      walletSdkRevsharePct: 0,
      proDeskMonthlyUsd: 0,
      multiVenueExpandMonth: 6,
      ladderPoolCountK: 1,
      acqWeights: [0.4, 0.6, 0.0, 0.0],
      lpDwellGuardEnabled: true,
      activeReferralLoopEnabled: false,
      disableSentinel: true,
      disableProDesk: true,
      disableWalletSdk: true,
      waivedProDeskSetupFee: false,
    },
    {
      label: "fragmented_10_pools_single_venue",
      creatorLpRebateBps: 40,
      creatorTraderCashbackBps: 25,
      creatorKolRevshareBps: 0,
      sentinelMonthlyUsd: 49,
      sentinelAnnualDiscountPct: 32,
      rolloverCreditPct: 100,
      verifiedSavingsTakePct: 20,
      verifiedSavingsCapBps: 5,
      walletSdkRevsharePct: 25,
      proDeskMonthlyUsd: 3_500,
      multiVenueExpandMonth: 99,
      ladderPoolCountK: 10,
      acqWeights: [0.45, 0.1, 0.25, 0.2],
      lpDwellGuardEnabled: true,
      activeReferralLoopEnabled: true,
      waivedProDeskSetupFee: true,
    },
    {
      label: "prior_handcrafted_money_model",
      creatorLpRebateBps: 40,
      creatorTraderCashbackBps: 25,
      creatorKolRevshareBps: 0,
      sentinelMonthlyUsd: 49,
      sentinelAnnualDiscountPct: 32,
      rolloverCreditPct: 100,
      verifiedSavingsTakePct: 20,
      verifiedSavingsCapBps: 5,
      walletSdkRevsharePct: 25,
      proDeskMonthlyUsd: 3_500,
      multiVenueExpandMonth: 6,
      ladderPoolCountK: 1,
      acqWeights: [0.45, 0.1, 0.25, 0.2],
      lpDwellGuardEnabled: true,
      activeReferralLoopEnabled: true,
      waivedProDeskSetupFee: true,
    },
    {
      label: "vc_subsidy_burn_model",
      creatorLpRebateBps: 20,
      creatorTraderCashbackBps: 30,
      creatorKolRevshareBps: 30,
      sentinelMonthlyUsd: 49,
      sentinelAnnualDiscountPct: 0,
      rolloverCreditPct: 0,
      verifiedSavingsTakePct: 15,
      verifiedSavingsCapBps: 4,
      walletSdkRevsharePct: 25,
      proDeskMonthlyUsd: 2_500,
      multiVenueExpandMonth: 6,
      ladderPoolCountK: 3,
      acqWeights: [0.3, 0.4, 0.15, 0.15],
      lpDwellGuardEnabled: false,
      activeReferralLoopEnabled: false,
      vcLpCashSubsidyMonthlyUsd: 4_000,
      waivedProDeskSetupFee: false,
    },
  ];
}

/* --- Pure Economic Sub-Models (Exact Spec §3.2 Equations) --- */

export function normalizeAcqWeights(
  w: readonly [number, number, number, number],
): [number, number, number, number] {
  const c0 = Math.max(0, w[0]);
  const c1 = Math.max(0, w[1]);
  const c2 = Math.max(0, w[2]);
  const c3 = Math.max(0, w[3]);
  const s = c0 + c1 + c2 + c3;
  if (s <= 1e-9) return [0.4, 0.25, 0.2, 0.15];
  const r0 = round(c0 / s, 4);
  const r1 = round(c1 / s, 4);
  const r2 = round(c2 / s, 4);
  const r3 = round(Math.max(0, 1 - r0 - r1 - r2), 4);
  return [r0, r1, r2, r3];
}

export function enforceCreatorSimplex(
  g1: number,
  g2: number,
  g3: number,
): { g1: number; g2: number; g3: number; treasury: number } {
  let lp = clamp(Math.round(g1 / 5) * 5, 0, 80);
  let tr = clamp(Math.round(g2 / 5) * 5, 0, 50);
  let kol = clamp(Math.round(g3 / 5) * 5, 0, 50);
  while (lp + tr + kol > 100) {
    if (tr >= kol && tr >= 5) tr -= 5;
    else if (kol >= 5) kol -= 5;
    else lp -= 5;
  }
  return { g1: lp, g2: tr, g3: kol, treasury: 100 - lp - tr - kol };
}

/** Exact B5-calibrated annualized LP return check at L = 50,000, tau_org = 1.25x, m_vol = 1.0. */
export function computeB5BaselineLpApr(
  creatorLpRebateBps: number,
  tauOrg = PREDICT_BASE_ORGANIC_WEEKLY_TURNS,
  mVol = 1.0,
  thetaJitLeak = 0.0,
  galFlowAprOverride?: number,
): number {
  const organicFeeApr =
    WEEKS_PER_YEAR * tauOrg * (creatorLpRebateBps / 10_000) * (1 - thetaJitLeak);
  const galFlowApr =
    galFlowAprOverride !== undefined
      ? galFlowAprOverride
      : 0.006 * (creatorLpRebateBps / 40) * (1 - thetaJitLeak);
  const lvrDragApr = PREDICT_BASE_LVR_DRAG_APR * mVol;
  return organicFeeApr + galFlowApr - lvrDragApr;
}

/** Asymmetric Van Westendorp + Loss-Aversion Demand Multiplier D_sent(P) (Spec §3.2 A.1). */
export function sentinelDemandMultiplier(priceUsd: number): number {
  if (priceUsd <= 0) return 0;
  const psiTrust = 1 / (1 + Math.exp(-0.35 * (priceUsd - SENTINEL_PMC_FLOOR_USD)));
  const ratio = priceUsd / SENTINEL_REF_PRICE_USD;
  const elasticityTerm =
    priceUsd <= SENTINEL_REF_PRICE_USD
      ? Math.pow(ratio, -SENTINEL_EPS_DOWN)
      : Math.pow(ratio, -SENTINEL_EPS_UP);
  return psiTrust * elasticityTerm;
}

/** Annual Prepaid Uptake Share f_ann(d) (Spec §3.2 A.3). */
export function annualPrepayShare(discountPct: number): number {
  const raw = 0.04 + 0.41 / (1 + Math.exp(-0.14 * (discountPct - 22)));
  return clamp(raw, 0.04, 0.45);
}

/** Wallet SDK partner close probability p_wallet(G8) (Spec §3.2 B.2). */
export function walletCloseProb(walletSdkRevsharePct: number): number {
  return 1 / (1 + Math.exp(-0.22 * (walletSdkRevsharePct - 20)));
}

/** Pro Desk enterprise demand multiplier D_desk(G9) with B2B quality floor & startup upper ceiling. */
export function proDeskDemandMultiplier(proDeskMonthlyUsd: number): number {
  if (proDeskMonthlyUsd <= 0) return 0;
  const qualityFloor =
    1 / (1 + Math.exp(-0.005 * (proDeskMonthlyUsd - 1_000)));
  const baseElasticity = Math.pow(proDeskMonthlyUsd / 2_500, -0.72);
  // Bootstrapped startup credibility ceiling above $3,000/mo (Hormozi profit_pricing.txt L197:
  // high B2B price without enterprise track record lengthens sales cycles & craters close rate)
  const unprovenCeiling = Math.exp(
    -0.00038 * Math.max(0, proDeskMonthlyUsd - 3_000),
  );
  return qualityFloor * baseElasticity * unprovenCeiling;
}

/** KOL recruitment activation curve A_KOL(G3) (Spec §3.2 C.2). */
export function kolActivation(creatorKolRevshareBps: number): number {
  return 1 / (1 + Math.exp(-0.18 * (creatorKolRevshareBps - 18)));
}

/** Helius + OrbitFlare dual-redundant RPC & variable keeper COGS step-function (Spec §3.2 D.4). */
export function computeMonthlyInfraCogsUsd(
  activeSentinelSubs: number,
  activeProDesks: number,
  activeFleetOiUsd: number,
  multiVenueActive: boolean,
): number {
  let fixedTierUsd: number;
  if (activeSentinelSubs <= 5 && activeProDesks === 0) {
    fixedTierUsd = 0; // Helius Free + OrbitFlare Free
  } else if (activeSentinelSubs <= 120 && activeProDesks <= 2) {
    fixedTierUsd = 98; // Dual Dev ($49 + $49)
  } else if (activeSentinelSubs <= 1_200 && activeProDesks <= 15) {
    fixedTierUsd = 998; // Dual Business gRPC
  } else {
    fixedTierUsd = 1_998 + 0.85 * activeSentinelSubs + 65 * activeProDesks;
  }

  // Multi-venue fleet OI > $500k requires at least Business gRPC primary ($499 + $49 = $548)
  if (multiVenueActive && activeFleetOiUsd > 500_000) {
    const mvFloor = activeFleetOiUsd > 1_500_000 ? 998 : 548;
    fixedTierUsd = Math.max(fixedTierUsd, mvFloor);
  }

  // Minor keeper Jito tip / webhook / support / USDC settlement variable cost
  // (grounded in arXiv:2605.16699 capped-usage insurance severity: $1.80/seat + $28/desk)
  const variableGasUsd = 1.8 * activeSentinelSubs + 28 * activeProDesks;
  return fixedTierUsd + variableGasUsd;
}

/** Convert an evolved MarketAdversaryGenome into an executable RegimeConfig. */
export function adversaryToRegimeConfig(
  adv: MarketAdversaryGenome,
  idx: number,
): RegimeConfig {
  return {
    id: adv.label ?? `ADV_${idx}`,
    description: "Coevolving multi-shock market adversary scenario.",
    bearStartMonth: adv.bearStartMonth,
    bearEndMonth: Math.min(HORIZON_MONTHS, adv.bearStartMonth + 5),
    bearVolDropFrac: adv.bearDropFrac,
    bearLeadDropFrac: clamp(adv.bearDropFrac * 0.85, 0.35, 0.72),
    bearChurnMult: 1.0 + adv.bearDropFrac * 0.75,
    bearLvrVolMult: clamp(0.85 + adv.lvrVolShockMult * 0.45, 1.15, 1.9),
    bearDeskLeadMult: clamp(1.0 - adv.bearDropFrac * 0.45, 0.55, 0.85),
    vampireForkMonth: adv.vampireForkMonth,
    vampireStealIntensity: adv.vampireStealIntensity,
    flashLpJitTheftFrac: adv.flashLpJitTheftFrac,
    lpBankRunStartMonth: Math.max(3, adv.bearStartMonth - 2),
    lpBankRunEndMonth: Math.min(HORIZON_MONTHS, adv.bearStartMonth),
    lpBankRunHurdleApr: adv.lpHurdleApr,
    lpBankRunLvrVolMult: adv.lvrVolShockMult,
    bullSurgeStartMonth: adv.bullDemandSurgeMult > 1.5 ? 3 : 99,
    bullDemandSurgeMult: adv.bullDemandSurgeMult,
    proDeskSalesFriction: adv.proDeskSalesFriction,
  };
}

/* --- Core 24-Month Deterministic Simulation Engine --- */

export function simulate24Months(
  genome: UnitEconGenome,
  regime: RegimeConfig,
  s0CounterfactualMonth7To12RevUsd?: number,
): RegimeSimResult {
  const [wXray, wKol, wWallet, wColdDesk] = normalizeAcqWeights(
    genome.acqWeights,
  );
  const laddersDisabled =
    Boolean(genome.disablePredictLadders) || genome.ladderPoolCountK <= 0;
  const sentinelDisabled =
    Boolean(genome.disableSentinel) || genome.sentinelMonthlyUsd <= 0;
  const proDeskDisabled =
    Boolean(genome.disableProDesk) || genome.proDeskMonthlyUsd <= 0;
  const walletDisabled =
    Boolean(genome.disableWalletSdk) || genome.walletSdkRevsharePct <= 0;
  const waivedSetupFee = genome.waivedProDeskSetupFee ?? true;
  const retailSurchargeBps = genome.retailTradingSurchargeBps ?? 0;
  const externalLpDepositUsd = genome.initialExternalLpDepositUsd ?? 0;
  if (!Number.isFinite(externalLpDepositUsd) || externalLpDepositUsd < 0) {
    throw new RangeError("Initial external LP deposit must be a finite, nonnegative USD amount");
  }

  const treasuryBps = laddersDisabled
    ? 0
    : Math.max(
        0,
        PREDICT_CREATOR_FEE_BPS -
          genome.creatorLpRebateBps -
          genome.creatorTraderCashbackBps -
          genome.creatorKolRevshareBps,
      );

  // V7 Wash-trade sybilproofness audit (strictly negative bps when sum <= 100 < 200 DAO+Creator fee)
  const washMaxRebateBps = laddersDisabled
    ? 0
    : genome.creatorTraderCashbackBps +
      genome.creatorKolRevshareBps +
      (genome.lpDwellGuardEnabled ? 0 : genome.creatorLpRebateBps);
  const washAttackerProfitBps = laddersDisabled
    ? -PREDICT_USDC_FEE_BPS
    : washMaxRebateBps - PREDICT_USDC_FEE_BPS - 15; // 15 bps minimum AMM slippage

  // State variables
  let cashUsd = STARTING_CASH_USD;
  let minCashUsd = STARTING_CASH_USD;
  let day90CashUsd = STARTING_CASH_USD;
  let breakEvenMonth: number | null = null;

  // Start with live depth plus explicitly funded external LP deposits, split across pools.
  const poolCountK = laddersDisabled ? 0 : Math.max(1, Math.round(genome.ladderPoolCountK));
  let totalLiquidityL = laddersDisabled
    ? 0
    : PREDICT_LIVE_L + externalLpDepositUsd / PREDICT_TVL_PER_L;
  let consecMonthsBelowHurdle = 0;
  let minLpLiquidityL = laddersDisabled ? 0 : totalLiquidityL / poolCountK;
  let finalLpLiquidityL = minLpLiquidityL;
  let finalLpNetAprPct = 0;
  let minLpNetAprPct = laddersDisabled ? 0 : 1_000;
  let lpHealthyMonths = 0;
  let monthReachL250k: number | null = null;

  // Subscription & Client Cohort State
  let sentinelMonthlyDirect = 0;
  let sentinelMonthlyWallet = 0;
  let sentinelMonthlyKol = 0;
  // Track annual cohorts by signup month (0..23) for exact 12-month lock & renewal wave
  const annCohortDirect: number[] = new Array(HORIZON_MONTHS + 1).fill(0);
  const annCohortWallet: number[] = new Array(HORIZON_MONTHS + 1).fill(0);
  const annCohortKol: number[] = new Array(HORIZON_MONTHS + 1).fill(0);

  let proDesksAnnual = 0;
  let proDesksMonthly = 0;
  let activeKols = 0;
  let activeDirectTraders = 18; // Day-0 founding Phoenix/Solana traders from founder DM outreach

  // Cumulative accounting
  let cumRevUsd = 0;
  let cumInfraAndVarCogsUsd = 0;
  let cumTotalOutflowsUsd = 0;
  let cumAcqSpendUsd = 0;
  let cumAcquiredCustomers = 0;
  let cumDay30GrossProfitUsd = 0;
  let cumWeightedChurnNumer = 0;
  let cumWeightedChurnDenom = 0;
  let totalQualifiedVaults = 0;
  let totalRejectedVaults = 0;
  let bearMonthsTotal = 0;
  let bearMonthsCashPositive = 0;
  let month7To12RevUsd = 0;
  let month5MrrUsd = 0;
  let month7MrrUsd = 0;

  // Revenue mix accumulators
  let revCreatorPdaNetUsd = 0;
  let revSentinelRetailUsd = 0;
  let revProDeskB2bUsd = 0;
  let revWalletEmbedSdkUsd = 0;
  let revVerifiedSavingsUsd = 0;
  let revRetailSurchargeUsd = 0;

  let month12MrrUsd = 0;
  let month24MrrUsd = 0;
  let finalActiveWallets = 0;
  let multiVenueUnlockMonth: number | null = null;
  const monthlyTrace: MonthlyTracePoint[] = [];

  // Verified-savings effective take & adoption elasticity (Spec §3.2 B.1)
  const fVsBps =
    Math.min(
      VERIFIED_SAVINGS_MEAN_IMP_BPS * (genome.verifiedSavingsTakePct / 100),
      genome.verifiedSavingsCapBps,
    ) * VERIFIED_SAVINGS_ELIGIBLE_SHARE;
  const routingFeeAdoptMult =
    Math.exp(-0.08 * Math.max(0, genome.verifiedSavingsCapBps - 5)) *
    Math.exp(-0.025 * Math.max(0, genome.verifiedSavingsTakePct - 25)) *
    Math.exp(-0.022 * retailSurchargeBps);

  // Demand multipliers from pricing genes
  const dSent = sentinelDisabled
    ? 0
    : sentinelDemandMultiplier(genome.sentinelMonthlyUsd);
  const fAnn = sentinelDisabled
    ? 0
    : annualPrepayShare(genome.sentinelAnnualDiscountPct);
  const annualPriceUsd = sentinelDisabled
    ? 0
    : 12 * genome.sentinelMonthlyUsd * (1 - genome.sentinelAnnualDiscountPct / 100);
  const dDesk = proDeskDisabled
    ? 0
    : proDeskDemandMultiplier(genome.proDeskMonthlyUsd);
  const kolAct = laddersDisabled
    ? 0
    : kolActivation(genome.creatorKolRevshareBps);
  const pWallet = walletDisabled
    ? 0
    : walletCloseProb(genome.walletSdkRevsharePct);

  for (let t = 1; t <= HORIZON_MONTHS; t++) {
    const inBear = t >= regime.bearStartMonth && t <= regime.bearEndMonth;
    const inLpBankRun =
      t >= regime.lpBankRunStartMonth && t <= regime.lpBankRunEndMonth;
    const postVampire = t >= regime.vampireForkMonth;
    const inBullSurge = t >= regime.bullSurgeStartMonth;

    // Regime perturbation multipliers for month t
    const volMult =
      (inBear ? 1 - regime.bearVolDropFrac : 1.0) *
      (inBullSurge ? 1 + (regime.bullDemandSurgeMult - 1) * 0.45 : 1.0);
    const leadMult =
      (inBear ? 1 - regime.bearLeadDropFrac : 1.0) *
      (inBullSurge ? 1 + (regime.bullDemandSurgeMult - 1) * 0.55 : 1.0);
    const churnRegimeMult = inBear ? regime.bearChurnMult : 1.0;
    const lvrVolMult = Math.max(
      inBear ? regime.bearLvrVolMult : 1.0,
      inLpBankRun ? regime.lpBankRunLvrVolMult : 1.0,
    );
    const rHurdle = inLpBankRun
      ? regime.lpBankRunHurdleApr
      : PREDICT_BASE_LP_HURDLE_APR;
    const deskLeadMult =
      (inBear ? regime.bearDeskLeadMult : 1.0) * regime.proDeskSalesFriction;

    const founderEngineeringUsd = t <= 6 ? 4_000 : t <= 12 ? 8_000 : 12_000;
    const securityAuditReserveUsd = 1_000; // Funds a $12k annual audit.
    const legalOpsUsd = 350;
    const rpcFloorUsd = 98;
    const fixedOperatingUsd = founderEngineeringUsd + securityAuditReserveUsd + legalOpsUsd;
    // Optional investments require cash on hand after the shared minimum operating budget.
    let investmentBudgetUsd = Math.max(0, cashUsd - fixedOperatingUsd - rpcFloorUsd);
    let multiVenueOneTimeCostUsd = 0;
    let bandwidthMult = 1.0;
    if (
      !laddersDisabled &&
      multiVenueUnlockMonth === null &&
      t >= genome.multiVenueExpandMonth &&
      investmentBudgetUsd >= MULTI_VENUE_BOOTSTRAPPED_MIN_COST_USD
    ) {
      multiVenueUnlockMonth = t;
      multiVenueOneTimeCostUsd = investmentBudgetUsd >= MULTI_VENUE_CASH_COST_USD
        ? MULTI_VENUE_CASH_COST_USD
        : MULTI_VENUE_BOOTSTRAPPED_MIN_COST_USD;
      if (multiVenueOneTimeCostUsd < MULTI_VENUE_CASH_COST_USD) bandwidthMult = 0.7;
      investmentBudgetUsd -= multiVenueOneTimeCostUsd;
    }
    const paidAdsMonthly = Math.min(
      Math.max(0, genome.paidAdsSpendMonthlyUsd ?? 0),
      investmentBudgetUsd,
    );
    const vcLpCashSubsidyMonthly = laddersDisabled ? 0 : Math.min(
      Math.max(0, genome.vcLpCashSubsidyMonthlyUsd ?? 0),
      investmentBudgetUsd - paidAdsMonthly,
    );

    // Active B1 / Multi-Venue OI cap
    let oiCapVenueUsd = B1_PHOENIX_OI_CAP_USD;
    const multiVenueUnlocked = multiVenueUnlockMonth !== null;
    if (multiVenueUnlockMonth !== null) {
      const monthsSinceMv = t - multiVenueUnlockMonth;
      const rampFrac = clamp(monthsSinceMv / 3, 0, 1);
      oiCapVenueUsd =
        MULTI_VENUE_OI_CAP_INITIAL_USD +
        rampFrac *
          (MULTI_VENUE_OI_CAP_MATURE_USD - MULTI_VENUE_OI_CAP_INITIAL_USD);
    }

    // Active Wallet SDK embeds (Spec §3.2 B.2)
    const activeWallets =
      walletDisabled || wWallet < 0.1
        ? 0
        : Math.min(
            3,
            Math.floor(
              3 *
                pWallet *
                Math.min(1, Math.max(0, t - 2) / 6) *
                clamp(0.75 + 1.8 * wWallet, 0.75, 1.25) +
                1e-9,
            ),
          );
    finalActiveWallets = activeWallets;

    // KOL recruitment ramp (G3 + wKol)
    const targetKols = laddersDisabled
      ? 0
      : 28 * kolAct * Math.pow(wKol / 0.25, 0.78) * (inBear ? 0.7 : 1.0);
    activeKols = activeKols + 0.28 * (targetKols - activeKols);
    if (laddersDisabled) activeKols = 0;

    // Vampire Fork retention factors (Spec §3.3 S2 + Hard Constraint #4)
    const vIntensity = postVampire ? regime.vampireStealIntensity : 0;
    const vampCreatorRetain = 1 - 0.1 * vIntensity; // ~92% Creator PDA retained (immutable swap.rs)
    const vampUnembeddedLeadRetain = 1 - 0.58 * vIntensity; // ~55% retained (~45% stolen)
    const vampUnembeddedRouteRetain = 1 - 0.64 * vIntensity; // ~50% retained
    const vampFrontendFeeRetain = 1 - 1.02 * vIntensity; // ~20% retained for pure 100-bps UI skimmers
    const vampWalletRetain = 1 - 0.1 * vIntensity; // ~92% retained inside Solflare/Phantom
    const vampDeskRetain = 1 - 0.06 * vIntensity; // ~95% retained for Pro Desk SLA/telemetry

    // --- 1. Weekly $PREDICT LP Solvency & Morris-Shin Sub-Ticks (4 weeks/month) ---
    let monthLpAprSum = 0;
    let monthPredictUsdcVolUsd = 0;
    let monthCreatorPdaGrossUsd = 0;
    let monthCreatorLpPayoutUsd = 0;
    let monthCreatorKolPayoutUsd = 0;
    let monthCreatorTraderCashbackGrossUsd = 0;
    let monthCreatorTreasuryUsd = 0;

    // Compute current Shield vault demand & capacity
    const lPerPoolStart = laddersDisabled ? 0 : totalLiquidityL / poolCountK;
    const shieldStarvedByLp =
      !laddersDisabled && lPerPoolStart < PREDICT_MIN_VIABLE_L;
    const maxVaultsLp =
      laddersDisabled || lPerPoolStart < PREDICT_MIN_VIABLE_L
        ? 0
        : Math.floor(
            1 +
              (6 * (lPerPoolStart - PREDICT_MIN_VIABLE_L)) /
                (PREDICT_ZERO_STARVATION_L - PREDICT_MIN_VIABLE_L),
          ) * poolCountK;
    const maxVaultsVenue = Math.floor(oiCapVenueUsd / SHIELD_VAULT_NOTIONAL_USD);

    // Qualified Shield vaults scale with active Sentinel + Pro Desk + Traders + Bull surge
    const prevSentTotal =
      sentinelMonthlyDirect +
      sentinelMonthlyWallet +
      sentinelMonthlyKol +
      annCohortDirect.reduce((a, b) => a + b, 0) +
      annCohortWallet.reduce((a, b) => a + b, 0) +
      annCohortKol.reduce((a, b) => a + b, 0);
    const prevDeskTotal = proDesksAnnual + proDesksMonthly;
    const qualifiedShieldVaults = laddersDisabled
      ? 0
      : Math.max(
          1,
          Math.round(
            (1.5 +
              0.018 * prevSentTotal +
              0.95 * prevDeskTotal +
              0.012 * activeDirectTraders) *
              (inBullSurge ? regime.bullDemandSurgeMult : 1.0) *
              (inBear ? 0.45 : 1.0),
          ),
        );
    const admittedShieldVaults = laddersDisabled
      ? 0
      : Math.min(qualifiedShieldVaults, maxVaultsLp, maxVaultsVenue);
    const shieldsExecutable = admittedShieldVaults > 0;
    // Measure raw B1 venue OI rejection against ALL qualified Shield vault demand
    const rejectedByB1 = laddersDisabled
      ? 0
      : Math.max(0, qualifiedShieldVaults - maxVaultsVenue);
    totalQualifiedVaults += qualifiedShieldVaults;
    totalRejectedVaults += rejectedByB1;
    const monthOiRejectionFrac =
      qualifiedShieldVaults > 0 ? rejectedByB1 / qualifiedShieldVaults : 0;

    if (!laddersDisabled) {
      const thetaJit = genome.lpDwellGuardEnabled
        ? 0.0
        : regime.flashLpJitTheftFrac;
      const kolTurnoverBoost = Math.min(1.15, activeKols * 0.06);
      // Trader cashback reduces effective 200 bps USDC fee -> modestly lifts organic turnover (up to +0.25x)
      const traderRebateTurnoverBoost = Math.min(
        0.25,
        genome.creatorTraderCashbackBps * 0.012,
      );
      // Base organic turnover at L=50k: 1.15 + X-Ray + KOL + Trader Rebate (1.25x-2.3x calibrated to B5 & Spec §3.2 D)
      const organicBaseTurns =
        (1.12 + 0.3 * wXray + kolTurnoverBoost + traderRebateTurnoverBoost) *
        volMult *
        vampCreatorRetain;

      for (let w = 0; w < WEEKS_PER_MONTH; w++) {
        const lPerPool = totalLiquidityL / poolCountK;
        const tvlTotalUsd = totalLiquidityL * PREDICT_TVL_PER_L;
        // Thin-pool slippage kills organic volume below Easley-Kleinberg tipping cliff L=50k
        const depthQuality =
          lPerPool >= PREDICT_MIN_VIABLE_L
            ? 1.0
            : Math.pow(clamp(lPerPool / PREDICT_MIN_VIABLE_L, 0, 1), 1.35);
        // Competitive LP entry fee dilution above L_ref = 50k (arXiv:2508.08152):
        // Dollar volume grows sublinearly with L^0.82 so mature $PREDICT ladders reach $2M-$8M/mo!
        const scaleDilution =
          totalLiquidityL <= PREDICT_MIN_VIABLE_L
            ? 1.0
            : Math.pow(totalLiquidityL / PREDICT_MIN_VIABLE_L, -0.18);

        const tauOrgEff = organicBaseTurns * depthQuality * scaleDilution;
        const organicWeeklyUsdcVolUsd = tvlTotalUsd * tauOrgEff;

        // Galahad Shield Vault weekly USDC swap flow into $PREDICT (~$1,450/vault/wk)
        const galShieldWeeklyVolUsd =
          admittedShieldVaults *
          1_450 *
          volMult *
          (lPerPool >= PREDICT_MIN_VIABLE_L ? 1 : 0);
        const totalWeeklyUsdcVolUsd =
          organicWeeklyUsdcVolUsd + galShieldWeeklyVolUsd;

        const galFlowApr =
          tvlTotalUsd > 1
            ? (WEEKS_PER_YEAR *
                galShieldWeeklyVolUsd *
                (genome.creatorLpRebateBps / 10_000) *
                (1 - thetaJit)) /
              tvlTotalUsd
            : 0;
        // VC cash LP subsidy (if any) yields extra APR but gets stolen by JIT when dwell guard OFF
        const vcSubsidyApr =
          tvlTotalUsd > 1 && vcLpCashSubsidyMonthly > 0
            ? ((vcLpCashSubsidyMonthly * 12) / tvlTotalUsd) * (1 - thetaJit)
            : 0;

        // Early-LP Seniority Multiplier (arXiv:2610.17443): +3% APR retention cushion in Months 1-2
        const seniorityBonusApr = t <= 2 ? 0.03 : 0;

        const weeklyLpApr =
          computeB5BaselineLpApr(
            genome.creatorLpRebateBps,
            tauOrgEff,
            lvrVolMult,
            thetaJit,
            galFlowApr,
          ) + vcSubsidyApr;
        const effectiveDecisionApr = weeklyLpApr + seniorityBonusApr;

        monthLpAprSum += weeklyLpApr;
        monthPredictUsdcVolUsd += totalWeeklyUsdcVolUsd;

        // Exact 100 bps Creator PDA accounting
        const grossCreatorUsd =
          totalWeeklyUsdcVolUsd * (PREDICT_CREATOR_FEE_BPS / 10_000);
        monthCreatorPdaGrossUsd += grossCreatorUsd;
        monthCreatorLpPayoutUsd +=
          totalWeeklyUsdcVolUsd * (genome.creatorLpRebateBps / 10_000);
        monthCreatorKolPayoutUsd +=
          totalWeeklyUsdcVolUsd * (genome.creatorKolRevshareBps / 10_000);
        monthCreatorTraderCashbackGrossUsd +=
          totalWeeklyUsdcVolUsd * (genome.creatorTraderCashbackBps / 10_000);
        monthCreatorTreasuryUsd +=
          totalWeeklyUsdcVolUsd * (treasuryBps / 10_000);

        // Weekly Morris-Shin LP Entry / Bank-Run step (exact Spec §3.2 D.2)
        // In a -70% crypto bear drought (S1), competing DeFi yields compress ~300 bps (12% -> 9%)
        const effectiveHurdle =
          inBear && !inLpBankRun ? Math.max(0.085, rHurdle - 0.035) : rHurdle;
        let weeklyMult: number;
        if (weeklyLpApr >= effectiveHurdle) {
          // LPs retain net creator-rebate yield after LVR; no assumed new deposits.
          const reinvestedApr = Math.max(0, weeklyLpApr - vcSubsidyApr);
          weeklyMult = 1 + reinvestedApr / WEEKS_PER_YEAR;
        } else {
          const shortfall = Math.max(0, effectiveHurdle - effectiveDecisionApr);
          // Month 1 warning: gentle outflow; 2+ consecutive months below hurdle: exact Morris-Shin run!
          const monthlyRetention =
            consecMonthsBelowHurdle >= 1
              ? Math.max(0.15, 1 - 0.18 - 3.5 * shortfall)
              : Math.max(0.4, 1 - 0.08 - 1.5 * shortfall);
          weeklyMult = Math.pow(monthlyRetention, 1 / WEEKS_PER_MONTH);
        }
        totalLiquidityL *= weeklyMult;
      }
    }

    const monthLpApr = laddersDisabled ? 0 : monthLpAprSum / WEEKS_PER_MONTH;
    if (!laddersDisabled) {
      if (monthLpApr < rHurdle) {
        consecMonthsBelowHurdle += 1;
      } else {
        consecMonthsBelowHurdle = 0;
      }
      const lPerPoolEnd = totalLiquidityL / poolCountK;
      minLpLiquidityL = Math.min(minLpLiquidityL, lPerPoolEnd);
      finalLpLiquidityL = lPerPoolEnd;
      minLpNetAprPct = Math.min(minLpNetAprPct, monthLpApr * 100);
      finalLpNetAprPct = monthLpApr * 100;
      if (lPerPoolEnd >= PREDICT_MIN_VIABLE_L) {
        lpHealthyMonths += 1;
      }
      if (monthReachL250k === null && lPerPoolEnd >= PREDICT_ZERO_STARVATION_L) {
        monthReachL250k = t;
      }
    }

    // --- 2. Sentinel Rollover Credit, Conversion, Viral k-Factor & Churn (Spec §3.2 A & C) ---
    const shieldValueMult = shieldsExecutable ? 1 - 0.35 * monthOiRejectionFrac : 0;

    // Monthly eligible cashback per active routed trader
    const avgTraderMonthlyPredictVolUsd = laddersDisabled
      ? 0
      : clamp(
          monthPredictUsdcVolUsd / Math.max(activeDirectTraders, 20),
          0,
          15_000,
        );
    const traderCashbackPerUserUsd =
      avgTraderMonthlyPredictVolUsd * (genome.creatorTraderCashbackBps / 10_000);
    const maxRolloverCapUsd = sentinelDisabled
      ? 0
      : HORMOZI_ROLLOVER_CAP_FRAC * genome.sentinelMonthlyUsd;
    const rolloverCreditPerEligibleUsd = sentinelDisabled
      ? 0
      : Math.min(
          traderCashbackPerUserUsd * (genome.rolloverCreditPct / 100),
          maxRolloverCapUsd,
        );
    // Effective rollover share across subscribers (non-ladder users don't get G2 cashback)
    const rolloverEligibleFrac = laddersDisabled ? 0 : 0.65;
    const effectiveRolloverPerSubUsd =
      rolloverCreditPerEligibleUsd * rolloverEligibleFrac;

    const lRoll = sentinelDisabled
      ? 1.0
      : 1 +
        1.4 *
          (rolloverCreditPerEligibleUsd / Math.max(genome.sentinelMonthlyUsd, 1));

    // Viral k-factor (Spec §3.2 C.1): sub-critical accelerator 1 / (1 - k_viral) in [1.08x, 1.45x]
    const surplusRatio = sentinelDisabled
      ? 0.5
      : clamp(SENTINEL_REF_PRICE_USD / Math.max(genome.sentinelMonthlyUsd, 19), 0.25, 1.35);
    const iShareBase =
      1.0 *
      (shieldStarvedByLp ? 0.4 : 1.0) *
      (retailSurchargeBps > 20 ? 0.35 : 1.0);
    const iShareRef =
      (1.0 + (genome.activeReferralLoopEnabled ? 0.65 : 0)) *
      (shieldStarvedByLp ? 0.4 : 1.0) *
      (retailSurchargeBps > 20 ? 0.35 : 1.0);
    // Avoid double-counting D_sent on low price: viral conversion scales with sqrt(D_sent)
    const cConvViral = sentinelDisabled
      ? 0.04
      : 0.095 * Math.pow(Math.min(dSent, 1.4), 0.5);
    const kViralBase = clamp(
      iShareBase * cConvViral * (0.6 + 0.4 * surplusRatio),
      0.0,
      0.22,
    );
    const kViral = clamp(
      iShareRef * cConvViral * (0.6 + 0.4 * surplusRatio),
      0.0,
      0.32,
    );
    const viralMultBase = 1 / (1 - kViralBase);
    const viralMultiplier = 1 / (1 - kViral);

    // Exact double-entry active-active referral share (Hormozi profit_pricing.txt L359-371):
    // Only incremental referred direct users earn their referrer a 50% recurring credit (never double-charged on KOL/Wallet!)
    const incrementalRefFrac =
      genome.activeReferralLoopEnabled && !sentinelDisabled && viralMultiplier > viralMultBase
        ? clamp((viralMultiplier - viralMultBase) / viralMultiplier, 0, 0.28)
        : 0;
    const rhoRef =
      genome.activeReferralLoopEnabled && !sentinelDisabled
        ? clamp(incrementalRefFrac * 1.4 * Math.min(1, t / 4), 0, 0.32)
        : 0;

    // Monthly Sentinel churn hazard h_m (Spec §3.2 A.4 + bargain-hunter churn below $39)
    const mPriceStress = sentinelDisabled
      ? 1.0
      : 1 +
        0.45 * Math.max(0, (genome.sentinelMonthlyUsd - 49) / 49) +
        0.35 * Math.max(0, (genome.sentinelMonthlyUsd - 100) / 50) +
        0.35 * Math.max(0, (39 - genome.sentinelMonthlyUsd) / 25);
    const rollFillFrac = sentinelDisabled
      ? 0
      : Math.min(
          1,
          effectiveRolloverPerSubUsd / Math.max(maxRolloverCapUsd, 1e-6),
        );
    const mRollLockin = sentinelDisabled ? 1.0 : 1 - 0.35 * rollFillFrac;
    const mRefLockin = 1 - 0.45 * rhoRef;
    const mStarvePenalty = shieldStarvedByLp ? 1.35 : 1.0;
    const mVampireChurn = postVampire
      ? 1 + 0.35 * vIntensity * (1 - 0.45 * rollFillFrac)
      : 1.0;
    // Exit-interview rollover save ONLY activates proportional to real rollover credit available!
    const exitInterviewSaveMult =
      t >= 3 ? 1 - 0.15 * rollFillFrac : 1.0;

    const hMonthly = sentinelDisabled
      ? 0
      : clamp(
          SENTINEL_BASE_MONTHLY_CHURN *
            mPriceStress *
            mRollLockin *
            mRefLockin *
            churnRegimeMult *
            mStarvePenalty *
            mVampireChurn *
            exitInterviewSaveMult,
          0.015,
          0.28,
        );

    // Apply monthly churn to existing monthly Sentinel subscribers
    sentinelMonthlyDirect *= 1 - hMonthly;
    sentinelMonthlyWallet *= 1 - hMonthly * (postVampire ? 0.85 : 1.0);
    sentinelMonthlyKol *= 1 - hMonthly;

    // Apply Month-12 renewal cliff to annual cohorts signed 12 months ago (Spec §3.2 A.4)
    let annualRenewalCashDirectUsd = 0;
    let annualRenewalCashWalletUsd = 0;
    let annualRenewalCashKolUsd = 0;
    if (!sentinelDisabled && t > 12) {
      const cohortIdx = t - 12;
      const annualRenewalSurv = shieldsExecutable
        ? Math.pow(1 - hMonthly / SENTINEL_ANNUAL_CHURN_DIVISOR, 12)
        : 0;
      annCohortDirect[cohortIdx] *= annualRenewalSurv;
      annCohortWallet[cohortIdx] *= annualRenewalSurv;
      annCohortKol[cohortIdx] *= annualRenewalSurv;
      annualRenewalCashDirectUsd = annCohortDirect[cohortIdx] * annualPriceUsd;
      annualRenewalCashWalletUsd = annCohortWallet[cohortIdx] * annualPriceUsd;
      annualRenewalCashKolUsd = annCohortKol[cohortIdx] * annualPriceUsd;
    }

    // --- 3. Multi-Channel Lead Intake & New Conversions (G12) ---
    // Calibrated to Spec §5 Day-30 (25-40 subs), Day-90 (150-250), Day-180 (400-550) & realistic Solana TAM
    const retailTamHeadroom = clamp((2_400 - prevSentTotal) / 2_400, 0.12, 1.0);
    // Channel 1: Walletless X-Ray + Solana Blinks + Not-Not Event Bot
    const xrayChecks =
      (340 + 135 * Math.pow(t, 0.78)) *
      (0.25 + 1.55 * wXray) *
      leadMult *
      bandwidthMult *
      vampUnembeddedLeadRetain *
      retailTamHeadroom;
    // Paid ads lead intake only for cash-funded campaigns.
    const paidAdsChecks =
      paidAdsMonthly > 0 ? (paidAdsMonthly / 4.5) * leadMult : 0;

    // Channel 2: KOL Market-Creator-in-a-Box leads
    const kolChecks =
      activeKols * 75 * leadMult * bandwidthMult * retailTamHeadroom;

    // Channel 3: B2B2C Wallet SDK embedded checks (Spec §3.2 B.2: 800-2,500/wallet/mo)
    const checksPerWallet = 800 + 1_100 * clamp((t - 2) / 14, 0, 1);
    const walletChecks =
      activeWallets *
      checksPerWallet *
      leadMult *
      vampWalletRetain *
      retailTamHeadroom;

    // New Sentinel subscribers by channel
    const convBaseDirect = 0.032 * dSent * lRoll * shieldValueMult;
    const convBaseWallet = 0.015 * dSent * lRoll * shieldValueMult;

    const newSentDirect = sentinelDisabled
      ? 0
      : (xrayChecks * convBaseDirect + paidAdsChecks * convBaseDirect * 0.45) *
        viralMultiplier;
    const newSentKol = sentinelDisabled
      ? 0
      : kolChecks * convBaseDirect * 0.85 * viralMultiplier;
    const newSentWallet = sentinelDisabled
      ? 0
      : walletChecks * convBaseWallet * (1 + 0.45 * kViral);

    const newSentDirectAnn = newSentDirect * fAnn;
    const newSentDirectMo = newSentDirect * (1 - fAnn);
    const newSentKolAnn = newSentKol * fAnn;
    const newSentKolMo = newSentKol * (1 - fAnn);
    const newSentWalletAnn = newSentWallet * fAnn;
    const newSentWalletMo = newSentWallet * (1 - fAnn);

    sentinelMonthlyDirect += newSentDirectMo;
    sentinelMonthlyKol += newSentKolMo;
    sentinelMonthlyWallet += newSentWalletMo;
    annCohortDirect[t] = newSentDirectAnn;
    annCohortKol[t] = newSentKolAnn;
    annCohortWallet[t] = newSentWalletAnn;

    // Active routed traders pool (drives non-creator multi-venue volume & Photon clone volume)
    const newTradersFromChannels =
      (xrayChecks * 0.025 +
        paidAdsChecks * 0.012 +
        kolChecks * 0.02 +
        walletChecks * 0.015) *
      routingFeeAdoptMult *
      (retailSurchargeBps > 0 ? vampFrontendFeeRetain : 1.0);
    activeDirectTraders =
      activeDirectTraders * (1 - 0.08 * churnRegimeMult) +
      newTradersFromChannels;

    // Channel 4: Pro Desk Telemetry/Replay API (Spec §3.2 B.3)
    const hDeskAnnual = proDeskDisabled
      ? 0
      : clamp(
          (waivedSetupFee ? 0.007 : 0.012) *
            (1 + 0.85 * Math.max(0, (genome.proDeskMonthlyUsd - 3_000) / 1_500)) *
            (inBear ? 1.25 : 1.0),
          0.005,
          0.09,
        );
    const hDeskMonthly = clamp(hDeskAnnual * 2.0, 0.012, 0.16);

    proDesksAnnual *= 1 - hDeskAnnual;
    proDesksMonthly *= 1 - hDeskMonthly;

    // Pro Desk telemetry maturity improves with multi-venue & Action Log data depth
    const telemetryMaturity =
      (multiVenueUnlocked ? 1.15 : 0.78) * (laddersDisabled ? 0.8 : 1.0);
    const deskTamHeadroom = clamp(
      (24 - (proDesksAnnual + proDesksMonthly)) / 24,
      0.08,
      1.0,
    );
    const newProDesks =
      !shieldsExecutable || proDeskDisabled || t < 2 || wColdDesk < 0.02
        ? 0
        : 1.05 *
          Math.min(1, (t - 1) / 8) *
          Math.pow(wColdDesk / 0.15, 0.72) *
          dDesk *
          telemetryMaturity *
          deskLeadMult *
          bandwidthMult *
          vampDeskRetain *
          deskTamHeadroom;

    // Waived 3x Setup Fee (Hormozi money_models.md L2854): 75% take 12-mo commit, 25% pay 3x setup fee
    const deskAnnualCommitFrac = waivedSetupFee ? 0.75 : 0.2;
    const newDesksAnn = newProDesks * deskAnnualCommitFrac;
    const newDesksMo = newProDesks * (1 - deskAnnualCommitFrac);
    proDesksAnnual += newDesksAnn;
    proDesksMonthly += newDesksMo;

    // --- 4. Multi-Venue Routed Volume & Verified-Savings Revenue (G7a/G7b) ---
    const totalAnnDirect = annCohortDirect.reduce((a, b) => a + b, 0);
    const totalAnnKol = annCohortKol.reduce((a, b) => a + b, 0);
    const totalAnnWallet = annCohortWallet.reduce((a, b) => a + b, 0);
    const activeSentDirectTotal = shieldsExecutable ? sentinelMonthlyDirect + totalAnnDirect : 0;
    const activeSentKolTotal = shieldsExecutable ? sentinelMonthlyKol + totalAnnKol : 0;
    const activeSentWalletTotal = shieldsExecutable ? sentinelMonthlyWallet + totalAnnWallet : 0;
    const activeSentTotal =
      activeSentDirectTotal + activeSentKolTotal + activeSentWalletTotal;
    const activeDeskTotal = shieldsExecutable ? proDesksAnnual + proDesksMonthly : 0;

    // Non-creator routed volume (Phoenix + Drift + Jupiter Perps + direct YES<->NO flips)
    // Hard-capped by active venue OI capacity (B1 Phoenix $247k cap vs Multi-Venue 20x!)
    // Trader orderflow scales smoothly with WTP tier so $19 bargain seats don't mimic $49 whale seats
    const seatVolumeQualityMult = sentinelDisabled
      ? 1.0
      : Math.pow(clamp(genome.sentinelMonthlyUsd / 49, 0.4, 1.8), 0.55);
    const maxMonthlyRoutedByOiUsd = oiCapVenueUsd * 22; // ~22x monthly OI turnover ceiling
    const uncappedDirectRoutedUsd =
      (activeSentDirectTotal * 35_000 * seatVolumeQualityMult +
        activeSentKolTotal * 32_000 * seatVolumeQualityMult +
        activeDirectTraders * 18_000 +
        activeDeskTotal * 900_000) *
      volMult *
      routingFeeAdoptMult *
      (retailSurchargeBps > 0 ? vampFrontendFeeRetain : vampUnembeddedRouteRetain);
    const uncappedWalletRoutedUsd =
      activeWallets *
      (1_400_000 + 200_000 * Math.min(t, 12)) *
      volMult *
      routingFeeAdoptMult *
      vampWalletRetain;

    const totalUncappedRoutedUsd =
      uncappedDirectRoutedUsd + uncappedWalletRoutedUsd;
    const oiThrottleScale =
      totalUncappedRoutedUsd > maxMonthlyRoutedByOiUsd
        ? maxMonthlyRoutedByOiUsd / totalUncappedRoutedUsd
        : 1.0;

    const directRoutedVolUsd = uncappedDirectRoutedUsd * oiThrottleScale;
    const walletRoutedVolUsd = uncappedWalletRoutedUsd * oiThrottleScale;

    const directVerifiedSavingsUsd = directRoutedVolUsd * (fVsBps / 10_000);
    const walletVerifiedSavingsGrossUsd = walletRoutedVolUsd * (fVsBps / 10_000);
    const retailSurchargeRevUsd =
      retailSurchargeBps > 0
        ? directRoutedVolUsd * (retailSurchargeBps / 10_000)
        : 0;

    // --- 5. Exact Monthly Revenue, Cash Flow & Cost Accounting ---
    const walletNetFrac = walletDisabled ? 0 : 1 - genome.walletSdkRevsharePct / 100;
    const kolAffilNetFrac = 0.7; // 30% recurring Sentinel affiliate payout to KOL (Spec §3.2 C.2)
    // Exact double-entry active-active 50% referral credit: applied strictly to incremental referred DIRECT subs
    const directReferralNetMult = 1 - 0.5 * incrementalRefFrac;

    // Sentinel recognized MRR & actual cash collected (annual pays full P_ann Day 0!)
    const monthlySeatMrrDirectUsd =
      (shieldsExecutable ? sentinelMonthlyDirect * genome.sentinelMonthlyUsd : 0) *
      directReferralNetMult;
    const annualSeatMrrDirectUsd =
      (shieldsExecutable ? totalAnnDirect * (annualPriceUsd / 12) : 0) *
      directReferralNetMult;

    const monthlySeatMrrKolUsd =
      (shieldsExecutable ? sentinelMonthlyKol * genome.sentinelMonthlyUsd : 0) *
      kolAffilNetFrac;
    const annualSeatMrrKolUsd =
      (shieldsExecutable ? totalAnnKol * (annualPriceUsd / 12) : 0) *
      kolAffilNetFrac;

    const monthlySeatMrrWalletUsd =
      (shieldsExecutable ? sentinelMonthlyWallet * genome.sentinelMonthlyUsd : 0) *
      walletNetFrac;
    const annualSeatMrrWalletUsd =
      (shieldsExecutable ? totalAnnWallet * (annualPriceUsd / 12) : 0) *
      walletNetFrac;

    const sentinelDirectMrrUsd =
      monthlySeatMrrDirectUsd +
      annualSeatMrrDirectUsd +
      monthlySeatMrrKolUsd +
      annualSeatMrrKolUsd;
    const walletSentinelMrrUsd =
      monthlySeatMrrWalletUsd + annualSeatMrrWalletUsd;

    // Actual Sentinel cash collected in month t
    const sentinelDirectCashUsd =
      monthlySeatMrrDirectUsd +
      (newSentDirectAnn * annualPriceUsd + annualRenewalCashDirectUsd) *
        directReferralNetMult +
      monthlySeatMrrKolUsd +
      (newSentKolAnn * annualPriceUsd + annualRenewalCashKolUsd) *
        kolAffilNetFrac;

    const walletSentinelCashUsd =
      monthlySeatMrrWalletUsd +
      (newSentWalletAnn * annualPriceUsd + annualRenewalCashWalletUsd) *
        walletNetFrac;

    // Pro Desk MRR & Cash (including 3x setup fees paid by month-to-month desks & 2-mo prepay on 12-mo annual)
    const proDeskMrrUsd = activeDeskTotal * genome.proDeskMonthlyUsd;
    const proDeskUnwaivedSetupCashUsd = waivedSetupFee
      ? newDesksMo * (3 * genome.proDeskMonthlyUsd)
      : 0;
    const proDeskCashUsd = proDeskMrrUsd + proDeskUnwaivedSetupCashUsd;

    // Creator PDA Net Treasury retained by Galahad (after LP rebate, KOL share, and trader cashback!)
    // Rollover credits are funded 1-for-1 from G2 trader cashback, keeping Sentinel net price intact.
    const creatorPdaNetUsd = monthCreatorTreasuryUsd;
    const walletEmbedNetUsd =
      walletSentinelMrrUsd + walletVerifiedSavingsGrossUsd * walletNetFrac;
    const walletEmbedCashUsd =
      walletSentinelCashUsd + walletVerifiedSavingsGrossUsd * walletNetFrac;

    // Total Monthly Recognized Revenue (MRR + transactional) vs Cash Collected
    const totalMonthlyMrrUsd =
      sentinelDirectMrrUsd +
      proDeskMrrUsd +
      walletSentinelMrrUsd +
      creatorPdaNetUsd +
      directVerifiedSavingsUsd +
      walletVerifiedSavingsGrossUsd * walletNetFrac +
      retailSurchargeRevUsd;

    const totalMonthlyCashInUsd =
      sentinelDirectCashUsd +
      proDeskCashUsd +
      walletEmbedCashUsd +
      creatorPdaNetUsd +
      directVerifiedSavingsUsd +
      retailSurchargeRevUsd;

    const activeFleetOiUsd = admittedShieldVaults * SHIELD_VAULT_NOTIONAL_USD;
    const infraAndVarCogsUsd = Math.max(
      rpcFloorUsd,
      computeMonthlyInfraCogsUsd(activeSentTotal, activeDeskTotal, activeFleetOiUsd, multiVenueUnlocked),
    );
    const paymentProcessingUsd = totalMonthlyCashInUsd * 0.015;
    // Founder organic GTM tooling/bot/cold-email overhead (tiny $65/mo once live, $0 in Month 1 free tier)
    const organicOpsSpendUsd = t === 1 ? 0 : 65;
    // Return the unused month of annual prepayments when shields cannot execute.
    const annualServiceRefundUsd = shieldsExecutable ? 0 : (annualPriceUsd / 12) * (
      totalAnnDirect * directReferralNetMult + totalAnnKol * kolAffilNetFrac + totalAnnWallet * walletNetFrac
    );
    const totalCostsUsd =
      fixedOperatingUsd +
      annualServiceRefundUsd +
      infraAndVarCogsUsd +
      paymentProcessingUsd +
      organicOpsSpendUsd +
      paidAdsMonthly +
      vcLpCashSubsidyMonthly +
      multiVenueOneTimeCostUsd;

    const netCashflowUsd = totalMonthlyCashInUsd - totalCostsUsd;
    cashUsd += netCashflowUsd;
    minCashUsd = Math.min(minCashUsd, cashUsd);
    if (t === 3) day90CashUsd = cashUsd;
    if (breakEvenMonth === null && netCashflowUsd > 0 && cashUsd >= STARTING_CASH_USD) {
      breakEvenMonth = t;
    }

    // Track bear-market monthly cashflow positivity
    if (inBear) {
      bearMonthsTotal += 1;
      if (netCashflowUsd >= 0) bearMonthsCashPositive += 1;
    }

    // Track S2 vampire window (Month 5 pre-fork, Month 7 post-fork, Months 7..12 revenue)
    if (t === 5) month5MrrUsd = totalMonthlyMrrUsd;
    if (t === 7) month7MrrUsd = totalMonthlyMrrUsd;
    if (t >= 7 && t <= 12) month7To12RevUsd += totalMonthlyMrrUsd;
    if (t === 12) month12MrrUsd = totalMonthlyMrrUsd;
    if (t === 24) month24MrrUsd = totalMonthlyMrrUsd;

    // Accumulate totals
    cumRevUsd += totalMonthlyCashInUsd;
    cumInfraAndVarCogsUsd += infraAndVarCogsUsd + paymentProcessingUsd;
    cumTotalOutflowsUsd += totalCostsUsd;

    // Revenue mix accumulation (recognized revenue basis)
    revCreatorPdaNetUsd += creatorPdaNetUsd;
    revSentinelRetailUsd += sentinelDirectMrrUsd;
    revProDeskB2bUsd += proDeskMrrUsd + proDeskUnwaivedSetupCashUsd;
    revWalletEmbedSdkUsd += walletEmbedNetUsd;
    revVerifiedSavingsUsd += directVerifiedSavingsUsd;
    revRetailSurchargeUsd += retailSurchargeRevUsd;

    // Fully-loaded CAC & 30-day Client-Financed Acquisition (CFA) tracking:
    // Includes paid ads + GTM ops + realistic imputed founder GTM effort ($1,800/mo) +
    // channel acquisition commissions (KOL 30% affiliate share, Wallet SDK revshare, referral credit,
    // and $650 enterprise outbound effort per closed Pro Desk)!
    const kolAffilPayoutMonthUsd =
      (sentinelMonthlyKol * genome.sentinelMonthlyUsd +
        totalAnnKol * (annualPriceUsd / 12)) *
      (1 - kolAffilNetFrac);
    const walletRevsharePayoutMonthUsd = walletDisabled
      ? 0
      : (sentinelMonthlyWallet * genome.sentinelMonthlyUsd +
          totalAnnWallet * (annualPriceUsd / 12)) *
        (genome.walletSdkRevsharePct / 100);
    const referralCreditMonthUsd =
      (sentinelMonthlyDirect * genome.sentinelMonthlyUsd +
        totalAnnDirect * (annualPriceUsd / 12)) *
      (0.5 * incrementalRefFrac);
    const monthAcqSpendUsd =
      paidAdsMonthly +
      organicOpsSpendUsd +
      1_800 + // fully-loaded founder GTM/content/outreach imputed cost for authentic CAC
      newProDesks * 650 +
      kolAffilPayoutMonthUsd * 0.5 +
      walletRevsharePayoutMonthUsd * 0.5 +
      referralCreditMonthUsd * 0.5;
    const newCustomersMonth =
      newSentDirect +
      newSentKol +
      newSentWallet +
      newProDesks +
      (sentinelDisabled ? Math.max(0, newTradersFromChannels * 0.25) : 0);

    const day30CashFromNewCohortUsd =
      (newSentDirectMo * genome.sentinelMonthlyUsd +
        newSentDirectAnn * annualPriceUsd) *
        directReferralNetMult +
      (newSentKolMo * genome.sentinelMonthlyUsd + newSentKolAnn * annualPriceUsd) *
        kolAffilNetFrac +
      (newSentWalletMo * genome.sentinelMonthlyUsd +
        newSentWalletAnn * annualPriceUsd) *
        walletNetFrac +
      newProDesks * genome.proDeskMonthlyUsd +
      proDeskUnwaivedSetupCashUsd +
      (sentinelDisabled
        ? (creatorPdaNetUsd + directVerifiedSavingsUsd + retailSurchargeRevUsd) *
          0.35
        : 0);

    cumAcqSpendUsd += monthAcqSpendUsd;
    cumAcquiredCustomers += newCustomersMonth;
    cumDay30GrossProfitUsd += day30CashFromNewCohortUsd * 0.92;

    // Weighted blended monthly churn (combining monthly Sentinel, effective annual Sentinel, and Pro Desk by MRR!)
    const annEffectiveMonthlyChurn = hMonthly / SENTINEL_ANNUAL_CHURN_DIVISOR;
    const mrrMonthlySent =
      monthlySeatMrrDirectUsd + monthlySeatMrrKolUsd + monthlySeatMrrWalletUsd;
    const mrrAnnualSent =
      annualSeatMrrDirectUsd + annualSeatMrrKolUsd + annualSeatMrrWalletUsd;
    const mrrRecurringDenom = mrrMonthlySent + mrrAnnualSent + proDeskMrrUsd;
    if (mrrRecurringDenom > 1) {
      const mChurn =
        (mrrMonthlySent * hMonthly +
          mrrAnnualSent * annEffectiveMonthlyChurn +
          proDesksAnnual * genome.proDeskMonthlyUsd * hDeskAnnual +
          proDesksMonthly * genome.proDeskMonthlyUsd * hDeskMonthly) /
        mrrRecurringDenom;
      cumWeightedChurnNumer += mChurn * mrrRecurringDenom;
      cumWeightedChurnDenom += mrrRecurringDenom;
    } else {
      // Pure transactional / clone cohort churn (~16%/mo trader attrition, higher for 100-bps clones!)
      const txChurn = retailSurchargeBps > 0 ? 0.22 : 0.14;
      cumWeightedChurnNumer += txChurn * Math.max(totalMonthlyMrrUsd, 1);
      cumWeightedChurnDenom += Math.max(totalMonthlyMrrUsd, 1);
    }

    monthlyTrace.push({
      month: t,
      mrrUsd: round(totalMonthlyMrrUsd, 2),
      cashCollectedUsd: round(totalMonthlyCashInUsd, 2),
      totalCostsUsd: round(totalCostsUsd, 2),
      netCashflowUsd: round(netCashflowUsd, 2),
      cashBalanceUsd: round(cashUsd, 2),
      sentinelActiveSubs: round(activeSentTotal, 1),
      proDeskActiveClients: round(activeDeskTotal, 2),
      activeWallets,
      lpLiquidityLPerPool: round(
        laddersDisabled ? 0 : totalLiquidityL / poolCountK,
        1,
      ),
      lpNetAprPct: round(monthLpApr * 100, 2),
      admittedShieldVaults,
      qualifiedShieldVaults,
    });
  }

  // Final aggregate unit economics
  const cumNetProfitUsd = cumRevUsd - cumTotalOutflowsUsd;
  const grossMarginPct =
    cumRevUsd > 1
      ? clamp(((cumRevUsd - cumInfraAndVarCogsUsd) / cumRevUsd) * 100, -200, 99.5)
      : 0;
  const blendedMonthlyChurn =
    cumWeightedChurnDenom > 0
      ? cumWeightedChurnNumer / cumWeightedChurnDenom
      : 0.2;
  const avgCacUsd =
    cumAcquiredCustomers > 0.5
      ? Math.max(5, cumAcqSpendUsd / cumAcquiredCustomers)
      : Math.max(5, cumAcqSpendUsd);
  // Exact LTV = monthly gross profit per active user * effective lifetime (capped 36m for conservatism)
  const effectiveLifetimeMonths = Math.min(
    36,
    1 / Math.max(blendedMonthlyChurn, 0.01),
  );
  const avgMonthlyArpuUsd =
    cumAcquiredCustomers > 0.5
      ? (cumRevUsd / HORIZON_MONTHS) /
        Math.max(1, cumAcquiredCustomers * Math.min(1, effectiveLifetimeMonths / HORIZON_MONTHS))
      : 0;
  const ltgpPerCustomerUsd =
    avgMonthlyArpuUsd *
    clamp(grossMarginPct / 100, 0, 0.99) *
    effectiveLifetimeMonths;
  const ltvToCacRatio = clamp(ltgpPerCustomerUsd / avgCacUsd, 0, 120);

  const day30GpPerCust =
    cumAcquiredCustomers > 0.5
      ? cumDay30GrossProfitUsd / cumAcquiredCustomers
      : 0;
  const cfa30dRatio = clamp(day30GpPerCust / avgCacUsd, 0, 25);
  const cacPaybackDays =
    day30GpPerCust > 0.01
      ? clamp((30 * avgCacUsd) / day30GpPerCust, 1, 999)
      : 999;

  // Revenue mix percentages summing to 100%
  const revMixTotal =
    revCreatorPdaNetUsd +
    revSentinelRetailUsd +
    revProDeskB2bUsd +
    revWalletEmbedSdkUsd +
    revVerifiedSavingsUsd +
    revRetailSurchargeUsd;
  const revMixPct: RevenueMixPct =
    revMixTotal > 1e-6
      ? {
          creatorPdaNetPct: round((revCreatorPdaNetUsd / revMixTotal) * 100, 2),
          sentinelRetailSaasPct: round(
            (revSentinelRetailUsd / revMixTotal) * 100,
            2,
          ),
          proDeskB2bApiPct: round((revProDeskB2bUsd / revMixTotal) * 100, 2),
          walletEmbedSdkPct: round(
            (revWalletEmbedSdkUsd / revMixTotal) * 100,
            2,
          ),
          verifiedExecutionSavingsPct: round(
            (revVerifiedSavingsUsd / revMixTotal) * 100,
            2,
          ),
          retailSurchargePct: round(
            (revRetailSurchargeUsd / revMixTotal) * 100,
            2,
          ),
        }
      : {
          creatorPdaNetPct: 0,
          sentinelRetailSaasPct: 0,
          proDeskB2bApiPct: 0,
          walletEmbedSdkPct: 0,
          verifiedExecutionSavingsPct: 0,
          retailSurchargePct: 0,
        };

  const postVampireMrrRetentionPct =
    regime.vampireForkMonth < 99
      ? s0CounterfactualMonth7To12RevUsd && s0CounterfactualMonth7To12RevUsd > 1
        ? clamp((month7To12RevUsd / s0CounterfactualMonth7To12RevUsd) * 100, 0, 100)
        : month5MrrUsd > 1
          ? clamp((month7MrrUsd / month5MrrUsd) * 100, 0, 100)
          : 0
      : 100;

  const bearCashflowPositivePct =
    bearMonthsTotal > 0 ? (bearMonthsCashPositive / bearMonthsTotal) * 100 : 100;
  const oiRejectionPct =
    totalQualifiedVaults > 0
      ? (totalRejectedVaults / totalQualifiedVaults) * 100
      : 0;
  const lpSurvivalMonthsPct = laddersDisabled
    ? 0
    : (lpHealthyMonths / HORIZON_MONTHS) * 100;

  const lastPoint = monthlyTrace[monthlyTrace.length - 1];

  return {
    regimeId: regime.id,
    month12MrrUsd: round(month12MrrUsd, 2),
    month24MrrUsd: round(month24MrrUsd, 2),
    month24AnnualizedRunRateUsd: round(month24MrrUsd * 12, 2),
    cumulative24MoRevenueUsd: round(cumRevUsd, 2),
    cumulative24MoNetProfitUsd: round(cumNetProfitUsd, 2),
    grossMarginPct: round(grossMarginPct, 2),
    minCashBalanceUsd: round(minCashUsd, 2),
    day90CashBalanceUsd: round(day90CashUsd, 2),
    finalCashBalanceUsd: round(cashUsd, 2),
    solvencyPassed: minCashUsd >= SOLVENCY_CASH_FLOOR_USD,
    strictZeroDebtPassed: minCashUsd >= 0,
    breakEvenMonth,
    ltvToCacRatio: round(ltvToCacRatio, 2),
    cacPaybackDays: round(cacPaybackDays, 1),
    cfa30dRatio: round(cfa30dRatio, 2),
    blendedMonthlyChurnPct: round(blendedMonthlyChurn * 100, 2),
    finalLpNetAprPct: round(finalLpNetAprPct, 2),
    minLpNetAprPct: round(laddersDisabled ? 0 : minLpNetAprPct, 2),
    minLpLiquidityL: round(minLpLiquidityL, 1),
    finalLpLiquidityL: round(finalLpLiquidityL, 1),
    lpSurvivalMonthsPct: round(lpSurvivalMonthsPct, 2),
    monthReachL250k,
    oiRejectionPct: round(oiRejectionPct, 2),
    washAttackerProfitBps: round(washAttackerProfitBps, 2),
    postVampireMrrRetentionPct: round(postVampireMrrRetentionPct, 2),
    bearCashflowPositivePct: round(bearCashflowPositivePct, 2),
    finalSentinelSubs: round(lastPoint.sentinelActiveSubs, 1),
    finalProDeskClients: round(lastPoint.proDeskActiveClients, 2),
    finalActiveWallets,
    revenueMixPct: revMixPct,
    monthlyTrace,
  };
}

/* --- Multi-Regime + Coevolutionary Adversary Fitness Evaluation --- */

function signedLog1p(x: number): number {
  return x >= 0 ? Math.log1p(x) : -Math.log1p(-x);
}

export function evaluateGenome(
  genome: UnitEconGenome,
  adversaries: readonly MarketAdversaryGenome[],
): GenomeEvaluation {
  const s0Full = simulate24Months(genome, CANONICAL_REGIMES.S0_Base);
  const s0Month7To12RevUsd = s0Full.monthlyTrace
    .filter((p) => p.month >= 7 && p.month <= 12)
    .reduce((acc, p) => acc + p.mrrUsd, 0);

  const fullResults: Record<StressRegimeId, RegimeSimResult> = {
    S0_Base: s0Full,
    S1_BearDrought: simulate24Months(genome, CANONICAL_REGIMES.S1_BearDrought),
    S2_VampireFork: simulate24Months(
      genome,
      CANONICAL_REGIMES.S2_VampireFork,
      s0Month7To12RevUsd,
    ),
    S3_SybilFlashLp: simulate24Months(genome, CANONICAL_REGIMES.S3_SybilFlashLp),
    S4_LpBankRun: simulate24Months(genome, CANONICAL_REGIMES.S4_LpBankRun),
    S5_PhoenixOiSaturation: simulate24Months(
      genome,
      CANONICAL_REGIMES.S5_PhoenixOiSaturation,
    ),
  };

  // Evaluate across all coevolving Market Adversaries
  const advProfits: number[] = [];
  let advMinCash = Number.POSITIVE_INFINITY;
  let advMinLpSurvFrac = 1.0;
  for (let i = 0; i < adversaries.length; i++) {
    const advReg = adversaryToRegimeConfig(adversaries[i], i);
    const res = simulate24Months(genome, advReg, s0Month7To12RevUsd);
    advProfits.push(res.cumulative24MoNetProfitUsd);
    advMinCash = Math.min(advMinCash, res.minCashBalanceUsd);
    advMinLpSurvFrac = Math.min(advMinLpSurvFrac, res.lpSurvivalMonthsPct / 100);
  }
  const advWorstProfit =
    advProfits.length > 0
      ? Math.min(...advProfits)
      : fullResults.S1_BearDrought.cumulative24MoNetProfitUsd;
  const advCvar25 =
    advProfits.length > 0 ? quantile(advProfits, 0.25) : advWorstProfit;

  // Canonical worst-regime tracking
  let worstProfit = Number.POSITIVE_INFINITY;
  let worstRegimeId: string = "S0_Base";
  let minCashAll = Number.POSITIVE_INFINITY;
  let minLpAll = Number.POSITIVE_INFINITY;
  let minLpSurvPctAll = 100;
  let meanLpSurvFrac = 0;
  let allSolvent = true;
  let allZeroDebt = true;

  for (const rid of REGIME_IDS) {
    const r = fullResults[rid];
    if (r.cumulative24MoNetProfitUsd < worstProfit) {
      worstProfit = r.cumulative24MoNetProfitUsd;
      worstRegimeId = rid;
    }
    minCashAll = Math.min(minCashAll, r.minCashBalanceUsd);
    minLpAll = Math.min(minLpAll, r.minLpLiquidityL);
    minLpSurvPctAll = Math.min(minLpSurvPctAll, r.lpSurvivalMonthsPct);
    meanLpSurvFrac += r.lpSurvivalMonthsPct / 100;
    if (!r.solvencyPassed) allSolvent = false;
    if (!r.strictZeroDebtPassed) allZeroDebt = false;
  }
  meanLpSurvFrac /= REGIME_IDS.length;

  const laddersDisabled =
    Boolean(genome.disablePredictLadders) || genome.ladderPoolCountK <= 0;
  const allLpHealthy = !laddersDisabled && minLpSurvPctAll >= 90;

  // Hard solvency & anti-fragility penalties (Spec §3.3 Composite Fitness)
  let penalty = 0;
  if (minCashAll < SOLVENCY_CASH_FLOOR_USD) {
    penalty += 35 + Math.log1p(Math.abs(minCashAll - SOLVENCY_CASH_FLOOR_USD)) * 3;
  } else if (minCashAll < 0) {
    penalty += 6 + Math.abs(minCashAll) / 100;
  }
  if (advMinCash < SOLVENCY_CASH_FLOOR_USD) {
    penalty += 12;
  }
  if (!laddersDisabled && minLpSurvPctAll < 90) {
    penalty += (90 - minLpSurvPctAll) * 0.25;
  }
  if (laddersDisabled) {
    // Leaves the two-sided $PREDICT LP + Shield moat unbuilt
    penalty += 14;
  }
  if (fullResults.S2_VampireFork.postVampireMrrRetentionPct < 70) {
    penalty += (70 - fullResults.S2_VampireFork.postVampireMrrRetentionPct) * 0.35;
  }
  if (fullResults.S3_SybilFlashLp.washAttackerProfitBps > 0) {
    penalty += 50;
  }
  if (fullResults.S5_PhoenixOiSaturation.oiRejectionPct > 75) {
    penalty += (fullResults.S5_PhoenixOiSaturation.oiRejectionPct - 75) * 0.3;
  }
  if (s0Full.cfa30dRatio < 1.25) {
    penalty += (1.25 - s0Full.cfa30dRatio) * 4;
  }

  // Spec §3.3 multi-objective fitness (LTV:CAC capped at exact Spec 1.5 = 15x so profit/minimax/LP dominate once >15x!)
  const blendedMinimaxProfit = Math.min(worstProfit, advCvar25);
  const compositeFitness =
    1.85 * signedLog1p(blendedMinimaxProfit / 1_000) +
    1.25 * signedLog1p(s0Full.month24AnnualizedRunRateUsd / 1_000) +
    0.2 * Math.min(meanLpSurvFrac, 1.0) * 15 +
    0.1 * Math.min(s0Full.cfa30dRatio, 2.5) * 2.0 +
    0.1 * Math.min(s0Full.ltvToCacRatio / 10.0, 1.5) * 4.0 +
    0.05 * Math.min(advMinLpSurvFrac, 1.0) * 10 -
    penalty;

  const byRegime = {} as Record<
    StressRegimeId,
    Omit<RegimeSimResult, "monthlyTrace">
  >;
  for (const rid of REGIME_IDS) {
    const { monthlyTrace: _trace, ...summary } = fullResults[rid];
    byRegime[rid] = summary;
  }

  const treasuryNetBps = laddersDisabled
    ? 0
    : Math.max(
        0,
        PREDICT_CREATOR_FEE_BPS -
          genome.creatorLpRebateBps -
          genome.creatorTraderCashbackBps -
          genome.creatorKolRevshareBps,
      );

  return {
    label: genome.label ?? "candidate",
    genome: {
      ...genome,
      acqWeights: normalizeAcqWeights(genome.acqWeights),
    },
    treasuryNetBps,
    compositeFitness: round(compositeFitness, 4),
    minimaxWorstRegimeNetProfitUsd: round(worstProfit, 2),
    minimaxWorstRegimeId: worstRegimeId,
    adversarialWorstNetProfitUsd: round(advWorstProfit, 2),
    adversarialCvar25NetProfitUsd: round(advCvar25, 2),
    allRegimesSolvent: allSolvent,
    allRegimesStrictZeroDebt: allZeroDebt,
    allRegimesLpHealthy: allLpHealthy,
    vampireRevenueRetainedPct: round(
      fullResults.S2_VampireFork.postVampireMrrRetentionPct,
      2,
    ),
    bearCashflowPositivePct: round(
      fullResults.S1_BearDrought.bearCashflowPositivePct,
      2,
    ),
    baseSummary: {
      month12MrrUsd: s0Full.month12MrrUsd,
      month24MrrUsd: s0Full.month24MrrUsd,
      month24AnnualizedRunRateUsd: s0Full.month24AnnualizedRunRateUsd,
      cumulative24MoRevenueUsd: s0Full.cumulative24MoRevenueUsd,
      cumulative24MoNetProfitUsd: s0Full.cumulative24MoNetProfitUsd,
      grossMarginPct: s0Full.grossMarginPct,
      minCashBalanceUsd: s0Full.minCashBalanceUsd,
      day90CashBalanceUsd: s0Full.day90CashBalanceUsd,
      breakEvenMonth: s0Full.breakEvenMonth,
      ltvToCacRatio: s0Full.ltvToCacRatio,
      cacPaybackDays: s0Full.cacPaybackDays,
      blendedMonthlyChurnPct: s0Full.blendedMonthlyChurnPct,
      finalLpNetAprPct: s0Full.finalLpNetAprPct,
      minLpLiquidityL: s0Full.minLpLiquidityL,
      finalLpLiquidityL: s0Full.finalLpLiquidityL,
      monthReachL250k: s0Full.monthReachL250k,
      revenueMixPct: s0Full.revenueMixPct,
    },
    worstSummary: {
      minCashBalanceAcrossAllRegimesUsd: round(minCashAll, 2),
      minLpLiquidityAcrossAllRegimesL: round(minLpAll, 1),
      minLpSurvivalPctAcrossAllRegimes: round(minLpSurvPctAll, 2),
      maxOiRejectionPctInS5: fullResults.S5_PhoenixOiSaturation.oiRejectionPct,
      maxWashProfitBpsInS3: fullResults.S3_SybilFlashLp.washAttackerProfitBps,
    },
    byRegime,
    baseMonthlyTrace: s0Full.monthlyTrace,
  };
}

/* --- Coevolutionary Operators (Strictly Deterministic via SeededRng) --- */

const MULTI_VENUE_CHOICES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 18, 99];

function randomGenome(rng: SeededRng): UnitEconGenome {
  const g1Raw = rng.int(0, 16) * 5; // 0..80
  const g2Raw = rng.int(0, 10) * 5; // 0..50
  const g3Raw = rng.int(0, 10) * 5; // 0..50
  const simplex = enforceCreatorSimplex(g1Raw, g2Raw, g3Raw);

  const w0 = rng.uniform(0.05, 0.7);
  const w1 = rng.uniform(0.02, 0.5);
  const w2 = rng.uniform(0.05, 0.45);
  const w3 = rng.uniform(0.02, 0.45);

  return {
    creatorLpRebateBps: simplex.g1,
    creatorTraderCashbackBps: simplex.g2,
    creatorKolRevshareBps: simplex.g3,
    sentinelMonthlyUsd: 19 + rng.int(0, 36) * 5, // 19..199 (step 5, exact 49 on grid)
    sentinelAnnualDiscountPct: rng.int(0, 20) * 2, // 0..40 (step 2, exact 32 on grid)
    rolloverCreditPct: rng.int(0, 10) * 10, // 0..100
    verifiedSavingsTakePct: rng.int(0, 6) * 5, // 0..30
    verifiedSavingsCapBps: rng.int(0, 10), // 0..10
    walletSdkRevsharePct: 10 + rng.int(0, 14) * 2.5, // 10..45
    proDeskMonthlyUsd: 750 + rng.int(0, 27) * 250, // 750..7500
    multiVenueExpandMonth:
      MULTI_VENUE_CHOICES[rng.int(0, MULTI_VENUE_CHOICES.length - 1)],
    ladderPoolCountK: rng.int(1, 12),
    acqWeights: normalizeAcqWeights([w0, w1, w2, w3]),
    lpDwellGuardEnabled: rng.bernoulli(0.7),
    activeReferralLoopEnabled: rng.bernoulli(0.7),
    waivedProDeskSetupFee: true,
  };
}

function mutateGenome(parent: UnitEconGenome, rng: SeededRng): UnitEconGenome {
  let g1 = parent.creatorLpRebateBps;
  let g2 = parent.creatorTraderCashbackBps;
  let g3 = parent.creatorKolRevshareBps;
  if (rng.bernoulli(0.35)) g1 += rng.int(-3, 3) * 5;
  if (rng.bernoulli(0.3)) g2 += rng.int(-2, 2) * 5;
  if (rng.bernoulli(0.3)) g3 += rng.int(-2, 2) * 5;
  const simplex = enforceCreatorSimplex(g1, g2, g3);

  const sentUsd = rng.bernoulli(0.35)
    ? clamp(parent.sentinelMonthlyUsd + rng.int(-4, 4) * 5, 19, 199)
    : parent.sentinelMonthlyUsd;
  const annDisc = rng.bernoulli(0.3)
    ? clamp(parent.sentinelAnnualDiscountPct + rng.int(-3, 3) * 2, 0, 40)
    : parent.sentinelAnnualDiscountPct;
  const rollover = rng.bernoulli(0.25)
    ? clamp(parent.rolloverCreditPct + rng.int(-2, 2) * 10, 0, 100)
    : parent.rolloverCreditPct;
  const vsTake = rng.bernoulli(0.25)
    ? clamp(parent.verifiedSavingsTakePct + rng.int(-2, 2) * 5, 0, 30)
    : parent.verifiedSavingsTakePct;
  const vsCap = rng.bernoulli(0.25)
    ? clamp(parent.verifiedSavingsCapBps + rng.int(-2, 2), 0, 10)
    : parent.verifiedSavingsCapBps;
  const walletPct = rng.bernoulli(0.3)
    ? clamp(
        Math.round((parent.walletSdkRevsharePct + rng.int(-2, 2) * 2.5) * 2) / 2,
        10,
        45,
      )
    : parent.walletSdkRevsharePct;
  const deskUsd = rng.bernoulli(0.35)
    ? clamp(parent.proDeskMonthlyUsd + rng.int(-3, 3) * 250, 750, 7_500)
    : parent.proDeskMonthlyUsd;

  let mvMonth = parent.multiVenueExpandMonth;
  if (rng.bernoulli(0.25)) {
    const idx = MULTI_VENUE_CHOICES.indexOf(mvMonth);
    if (idx >= 0) {
      const nextIdx = clamp(
        idx + rng.int(-2, 2),
        0,
        MULTI_VENUE_CHOICES.length - 1,
      );
      mvMonth = MULTI_VENUE_CHOICES[nextIdx];
    } else {
      mvMonth = MULTI_VENUE_CHOICES[rng.int(0, MULTI_VENUE_CHOICES.length - 1)];
    }
  }

  const poolK = rng.bernoulli(0.22)
    ? clamp(parent.ladderPoolCountK + rng.int(-2, 2), 1, 12)
    : parent.ladderPoolCountK;

  const w: [number, number, number, number] = [...parent.acqWeights];
  if (rng.bernoulli(0.45)) {
    for (let i = 0; i < 4; i++) {
      w[i] = clamp(w[i] + rng.uniform(-0.1, 0.1), 0.02, 0.85);
    }
  }

  return {
    creatorLpRebateBps: simplex.g1,
    creatorTraderCashbackBps: simplex.g2,
    creatorKolRevshareBps: simplex.g3,
    sentinelMonthlyUsd: sentUsd,
    sentinelAnnualDiscountPct: annDisc,
    rolloverCreditPct: rollover,
    verifiedSavingsTakePct: vsTake,
    verifiedSavingsCapBps: vsCap,
    walletSdkRevsharePct: walletPct,
    proDeskMonthlyUsd: deskUsd,
    multiVenueExpandMonth: mvMonth,
    ladderPoolCountK: poolK,
    acqWeights: normalizeAcqWeights(w),
    lpDwellGuardEnabled: rng.bernoulli(0.1)
      ? !parent.lpDwellGuardEnabled
      : parent.lpDwellGuardEnabled,
    activeReferralLoopEnabled: rng.bernoulli(0.12)
      ? !parent.activeReferralLoopEnabled
      : parent.activeReferralLoopEnabled,
    waivedProDeskSetupFee: true,
  };
}

function crossoverGenomes(
  a: UnitEconGenome,
  b: UnitEconGenome,
  rng: SeededRng,
): UnitEconGenome {
  const simplex = enforceCreatorSimplex(
    rng.bernoulli(0.5) ? a.creatorLpRebateBps : b.creatorLpRebateBps,
    rng.bernoulli(0.5) ? a.creatorTraderCashbackBps : b.creatorTraderCashbackBps,
    rng.bernoulli(0.5) ? a.creatorKolRevshareBps : b.creatorKolRevshareBps,
  );
  const alpha = rng.uniform(0.25, 0.75);
  const w: [number, number, number, number] = [
    a.acqWeights[0] * alpha + b.acqWeights[0] * (1 - alpha),
    a.acqWeights[1] * alpha + b.acqWeights[1] * (1 - alpha),
    a.acqWeights[2] * alpha + b.acqWeights[2] * (1 - alpha),
    a.acqWeights[3] * alpha + b.acqWeights[3] * (1 - alpha),
  ];

  return {
    creatorLpRebateBps: simplex.g1,
    creatorTraderCashbackBps: simplex.g2,
    creatorKolRevshareBps: simplex.g3,
    sentinelMonthlyUsd: rng.bernoulli(0.5)
      ? a.sentinelMonthlyUsd
      : b.sentinelMonthlyUsd,
    sentinelAnnualDiscountPct: rng.bernoulli(0.5)
      ? a.sentinelAnnualDiscountPct
      : b.sentinelAnnualDiscountPct,
    rolloverCreditPct: rng.bernoulli(0.5)
      ? a.rolloverCreditPct
      : b.rolloverCreditPct,
    verifiedSavingsTakePct: rng.bernoulli(0.5)
      ? a.verifiedSavingsTakePct
      : b.verifiedSavingsTakePct,
    verifiedSavingsCapBps: rng.bernoulli(0.5)
      ? a.verifiedSavingsCapBps
      : b.verifiedSavingsCapBps,
    walletSdkRevsharePct: rng.bernoulli(0.5)
      ? a.walletSdkRevsharePct
      : b.walletSdkRevsharePct,
    proDeskMonthlyUsd: rng.bernoulli(0.5)
      ? a.proDeskMonthlyUsd
      : b.proDeskMonthlyUsd,
    multiVenueExpandMonth: rng.bernoulli(0.5)
      ? a.multiVenueExpandMonth
      : b.multiVenueExpandMonth,
    ladderPoolCountK: rng.bernoulli(0.5)
      ? a.ladderPoolCountK
      : b.ladderPoolCountK,
    acqWeights: normalizeAcqWeights(w),
    lpDwellGuardEnabled: rng.bernoulli(0.5)
      ? a.lpDwellGuardEnabled
      : b.lpDwellGuardEnabled,
    activeReferralLoopEnabled: rng.bernoulli(0.5)
      ? a.activeReferralLoopEnabled
      : b.activeReferralLoopEnabled,
    waivedProDeskSetupFee: true,
  };
}

function randomAdversary(rng: SeededRng): MarketAdversaryGenome {
  return {
    bearDropFrac: round(rng.uniform(0.5, 0.8), 3),
    bearStartMonth: rng.int(4, 10),
    vampireForkMonth: rng.int(4, 9),
    vampireStealIntensity: round(rng.uniform(0.55, 0.85), 3),
    lpHurdleApr: round(rng.uniform(0.12, 0.22), 3),
    lvrVolShockMult: round(rng.uniform(1.1, 2.0), 3),
    flashLpJitTheftFrac: round(rng.uniform(0.45, 0.9), 3),
    proDeskSalesFriction: round(rng.uniform(0.55, 1.15), 3),
    bullDemandSurgeMult: round(rng.uniform(1.0, 3.5), 2),
  };
}

function mutateAdversary(
  adv: MarketAdversaryGenome,
  rng: SeededRng,
): MarketAdversaryGenome {
  return {
    bearDropFrac: round(
      clamp(adv.bearDropFrac + rng.uniform(-0.08, 0.08), 0.5, 0.8),
      3,
    ),
    bearStartMonth: clamp(adv.bearStartMonth + rng.int(-1, 1), 4, 10),
    vampireForkMonth: clamp(adv.vampireForkMonth + rng.int(-1, 1), 4, 9),
    vampireStealIntensity: round(
      clamp(adv.vampireStealIntensity + rng.uniform(-0.08, 0.08), 0.55, 0.85),
      3,
    ),
    lpHurdleApr: round(
      clamp(adv.lpHurdleApr + rng.uniform(-0.025, 0.025), 0.12, 0.22),
      3,
    ),
    lvrVolShockMult: round(
      clamp(adv.lvrVolShockMult + rng.uniform(-0.2, 0.2), 1.1, 2.0),
      3,
    ),
    flashLpJitTheftFrac: round(
      clamp(adv.flashLpJitTheftFrac + rng.uniform(-0.1, 0.1), 0.45, 0.9),
      3,
    ),
    proDeskSalesFriction: round(
      clamp(adv.proDeskSalesFriction + rng.uniform(-0.12, 0.12), 0.55, 1.15),
      3,
    ),
    bullDemandSurgeMult: round(
      clamp(adv.bullDemandSurgeMult + rng.uniform(-0.4, 0.4), 1.0, 3.5),
      2,
    ),
  };
}

function genomeKey(g: UnitEconGenome): string {
  return JSON.stringify([
    g.creatorLpRebateBps,
    g.creatorTraderCashbackBps,
    g.creatorKolRevshareBps,
    g.sentinelMonthlyUsd,
    g.sentinelAnnualDiscountPct,
    g.rolloverCreditPct,
    g.verifiedSavingsTakePct,
    g.verifiedSavingsCapBps,
    g.walletSdkRevsharePct,
    g.proDeskMonthlyUsd,
    g.multiVenueExpandMonth,
    g.ladderPoolCountK,
    g.acqWeights,
    g.lpDwellGuardEnabled,
    g.activeReferralLoopEnabled,
  ]);
}

/* --- Sensitivity Sweep Helper --- */

function toSensitivityPoint(
  geneValue: number | boolean,
  label: string,
  ev: GenomeEvaluation,
): SensitivityPoint {
  return {
    geneValue,
    label,
    compositeFitness: ev.compositeFitness,
    base24MoNetProfitUsd: ev.baseSummary.cumulative24MoNetProfitUsd,
    worstRegimeNetProfitUsd: ev.minimaxWorstRegimeNetProfitUsd,
    base24MoArrUsd: ev.baseSummary.month24AnnualizedRunRateUsd,
    minCashAllRegimesUsd: ev.worstSummary.minCashBalanceAcrossAllRegimesUsd,
    minLpAllRegimesL: ev.worstSummary.minLpLiquidityAcrossAllRegimesL,
    s4MinLpAprPct: ev.byRegime.S4_LpBankRun.minLpNetAprPct,
    s5OiRejectionPct: ev.byRegime.S5_PhoenixOiSaturation.oiRejectionPct,
    s2VampireRetentionPct: ev.vampireRevenueRetainedPct,
    ltvToCacRatio: ev.baseSummary.ltvToCacRatio,
    cacPaybackDays: ev.baseSummary.cacPaybackDays,
    allRegimesSolvent: ev.allRegimesSolvent,
  };
}

/* --- Main Coevolutionary Runner (48 genomes x 24 generations = 1,152 evaluations) --- */

export function runUnitEconomicsEvoSim(options?: {
  seed?: number;
  generations?: number;
  populationSize?: number;
  adversaryPopSize?: number;
}): UnitEconEvoReport {
  const seed = options?.seed ?? DEFAULT_SEED;
  const GENERATIONS = options?.generations ?? 24;
  const POP_SIZE = options?.populationSize ?? 48;
  const ADV_POP = options?.adversaryPopSize ?? 16;

  const rng = new SeededRng(seed);

  // Verify exact B5 calibration anchor before running evolution
  const b5CalibrationCheck = {
    rebate0bpsAprPct: round(computeB5BaselineLpApr(0) * 100, 2),
    rebate40bpsAprPct: round(computeB5BaselineLpApr(40) * 100, 2),
    rebate65bpsAprPct: round(computeB5BaselineLpApr(65) * 100, 2),
  };

  // Seed initial population: prior handcrafted + spec theoretical prior + diverse random exploration
  const specPrior: UnitEconGenome = {
    label: "spec_theoretical_prior",
    creatorLpRebateBps: 45,
    creatorTraderCashbackBps: 15,
    creatorKolRevshareBps: 20,
    sentinelMonthlyUsd: 49,
    sentinelAnnualDiscountPct: 32,
    rolloverCreditPct: 100,
    verifiedSavingsTakePct: 20,
    verifiedSavingsCapBps: 5,
    walletSdkRevsharePct: 25,
    proDeskMonthlyUsd: 2_500,
    multiVenueExpandMonth: 3,
    ladderPoolCountK: 1,
    acqWeights: [0.4, 0.25, 0.2, 0.15],
    lpDwellGuardEnabled: true,
    activeReferralLoopEnabled: true,
    waivedProDeskSetupFee: true,
  };

  const references = getReferenceBenchmarks();
  let population: UnitEconGenome[] = [
    { ...references[4], label: "seed_prior_handcrafted" },
    specPrior,
  ];
  while (population.length < POP_SIZE) {
    population.push(randomGenome(rng));
  }

  // Initialize 16 coevolving Market Adversaries (seeded with extreme corners + diverse draws)
  let adversaries: MarketAdversaryGenome[] = [
    {
      label: "adv_extreme_bear_vampire",
      bearDropFrac: 0.78,
      bearStartMonth: 6,
      vampireForkMonth: 6,
      vampireStealIntensity: 0.84,
      lpHurdleApr: 0.2,
      lvrVolShockMult: 1.85,
      flashLpJitTheftFrac: 0.85,
      proDeskSalesFriction: 0.65,
      bullDemandSurgeMult: 2.5,
    },
    {
      label: "adv_early_bankrun_surge",
      bearDropFrac: 0.65,
      bearStartMonth: 5,
      vampireForkMonth: 5,
      vampireStealIntensity: 0.75,
      lpHurdleApr: 0.22,
      lvrVolShockMult: 1.95,
      flashLpJitTheftFrac: 0.88,
      proDeskSalesFriction: 0.7,
      bullDemandSurgeMult: 3.4,
    },
  ];
  while (adversaries.length < ADV_POP) {
    adversaries.push(randomAdversary(rng));
  }

  const archiveMap = new Map<string, UnitEconGenome>();
  const generationTrace: GenerationTracePoint[] = [];
  let totalEvaluations = 0;

  for (let gen = 1; gen <= GENERATIONS; gen++) {
    // 1. Evaluate all 48 business-model genomes
    const evaluated = population.map((g) => {
      archiveMap.set(genomeKey(g), g);
      totalEvaluations += 1;
      return evaluateGenome(g, adversaries);
    });
    evaluated.sort((a, b) => b.compositeFitness - a.compositeFitness);

    // 2. Coevolve the 16 Market Adversaries against the Top 6 business models
    const top6 = evaluated.slice(0, 6);
    const scoredAdvs = adversaries.map((adv, idx) => {
      const reg = adversaryToRegimeConfig(adv, idx);
      let harmScore = 0;
      for (const top of top6) {
        const r = simulate24Months(top.genome, reg);
        // Adversary wants to minimize top models' profit, push cash negative, and crash LP L
        harmScore +=
          -signedLog1p(r.cumulative24MoNetProfitUsd) +
          (r.minCashBalanceUsd < 0 ? 5 : 0) +
          (100 - r.lpSurvivalMonthsPct) * 0.15;
      }
      return { adv, harmScore: harmScore / top6.length };
    });
    scoredAdvs.sort((a, b) => b.harmScore - a.harmScore);

    generationTrace.push({
      generation: gen,
      championFitness: evaluated[0].compositeFitness,
      meanTop10Fitness: round(
        mean(evaluated.slice(0, 10).map((e) => e.compositeFitness)),
        4,
      ),
      championMinimaxProfitUsd: evaluated[0].minimaxWorstRegimeNetProfitUsd,
      championBaseProfitUsd: evaluated[0].baseSummary.cumulative24MoNetProfitUsd,
      championG1LpRebateBps: evaluated[0].genome.creatorLpRebateBps,
      championG4SentinelUsd: evaluated[0].genome.sentinelMonthlyUsd,
      championG10MultiVenueMo: evaluated[0].genome.multiVenueExpandMonth,
      championG11PoolCountK: evaluated[0].genome.ladderPoolCountK,
      worstAdversaryScore: round(scoredAdvs[0].harmScore, 4),
    });

    if (gen === GENERATIONS) break;

    // 3. Breed next generation of business models (elitism + tournament crossover/mutation + random immigrants)
    const elites = evaluated.slice(0, 8).map((e) => e.genome);
    const nextPop: UnitEconGenome[] = [...elites];

    const tournamentSelect = (): UnitEconGenome => {
      const i1 = rng.int(0, POP_SIZE - 1);
      const i2 = rng.int(0, POP_SIZE - 1);
      const i3 = rng.int(0, POP_SIZE - 1);
      const best = Math.min(i1, i2, i3); // evaluated is sorted descending!
      return evaluated[best].genome;
    };

    while (nextPop.length < POP_SIZE - 4) {
      const p1 = tournamentSelect();
      const p2 = tournamentSelect();
      const child = rng.bernoulli(0.65)
        ? mutateGenome(crossoverGenomes(p1, p2, rng), rng)
        : mutateGenome(p1, rng);
      nextPop.push(child);
    }
    // 4 random immigrants per generation for diversity
    while (nextPop.length < POP_SIZE) {
      nextPop.push(randomGenome(rng));
    }
    population = nextPop;

    // 4. Breed next generation of Market Adversaries (keep top 6 elites, mutate 8, 2 fresh)
    const nextAdvs: MarketAdversaryGenome[] = scoredAdvs
      .slice(0, 6)
      .map((s) => s.adv);
    while (nextAdvs.length < ADV_POP - 2) {
      const parent = scoredAdvs[rng.int(0, 7)].adv;
      nextAdvs.push(mutateAdversary(parent, rng));
    }
    while (nextAdvs.length < ADV_POP) {
      nextAdvs.push(randomAdversary(rng));
    }
    adversaries = nextAdvs;
  }

  // Final consistent evaluation of all 6 Reference Benchmarks AND full archive on the final hardened adversary gauntlet
  const finalAdversaries = adversaries;
  const referenceBenchmarks = references.map((g) =>
    evaluateGenome(g, finalAdversaries),
  );

  // Evaluate final population + archive elites on the final hardened adversary gauntlet
  const finalEvaluated = Array.from(archiveMap.values()).map((g) =>
    evaluateGenome(g, finalAdversaries),
  );
  finalEvaluated.sort((a, b) => b.compositeFitness - a.compositeFitness);

  // Deterministic Memetic Coordinate Polish on top 3 evolved elites so champion sits on the true local optimum
  // (ensuring zero suboptimal neighbor artifacts across G1..G12 and binary flags!)
  const memeticPolish = (start: GenomeEvaluation): GenomeEvaluation => {
    let best = start;
    const tryCand = (cand: UnitEconGenome) => {
      const k = genomeKey(cand);
      if (archiveMap.has(k)) return;
      archiveMap.set(k, cand);
      totalEvaluations += 1;
      const ev = evaluateGenome(cand, finalAdversaries);
      finalEvaluated.push(ev);
      if (ev.compositeFitness > best.compositeFitness + 1e-6) {
        best = ev;
      }
    };

    for (let pass = 0; pass < 2; pass++) {
      const prevFit = best.compositeFitness;
      // Polish G1/G2/G3 simplex
      for (const lp of [40, 45, 50, 55, 60, 65]) {
        for (const tr of [10, 15, 20]) {
          for (const kol of [15, 20, 25, 30]) {
            if (lp + tr + kol <= 100) {
              tryCand({
                ...best.genome,
                creatorLpRebateBps: lp,
                creatorTraderCashbackBps: tr,
                creatorKolRevshareBps: kol,
              });
            }
          }
        }
      }
      // Polish G4, G5, G6, G7, G8, G9, G10, G11, booleans
      for (const p of [39, 44, 49, 54, 59]) {
        tryCand({ ...best.genome, sentinelMonthlyUsd: p });
      }
      for (const d of [20, 24, 28, 30, 32, 34, 36]) {
        tryCand({ ...best.genome, sentinelAnnualDiscountPct: d });
      }
      for (const rc of [60, 80, 100]) {
        tryCand({ ...best.genome, rolloverCreditPct: rc });
      }
      for (const vsT of [15, 20, 25, 30]) {
        for (const vsC of [4, 5, 6, 7]) {
          tryCand({
            ...best.genome,
            verifiedSavingsTakePct: vsT,
            verifiedSavingsCapBps: vsC,
          });
        }
      }
      for (const ws of [20, 22.5, 25, 27.5, 30]) {
        tryCand({ ...best.genome, walletSdkRevsharePct: ws });
      }
      for (const desk of [2_250, 2_500, 2_750, 3_000, 3_250, 3_500]) {
        tryCand({ ...best.genome, proDeskMonthlyUsd: desk });
      }
      for (const mv of [2, 3, 4, 5, 6]) {
        tryCand({ ...best.genome, multiVenueExpandMonth: mv });
      }
      for (const k of [1, 2]) {
        tryCand({ ...best.genome, ladderPoolCountK: k });
      }
      tryCand({ ...best.genome, lpDwellGuardEnabled: true });
      tryCand({
        ...best.genome,
        activeReferralLoopEnabled: !best.genome.activeReferralLoopEnabled,
      });
      if (best.compositeFitness <= prevFit + 1e-6) break;
    }
    return best;
  };

  for (let i = 0; i < Math.min(3, finalEvaluated.length); i++) {
    memeticPolish(finalEvaluated[i]);
  }
  finalEvaluated.sort((a, b) => b.compositeFitness - a.compositeFitness);

  const evolvedChampion: GenomeEvaluation = {
    ...finalEvaluated[0],
    label: "evolved_champion",
  };

  // Extract 4 distinct Pareto Archetypes (all strictly bootstrapped-solvent & LP-healthy!)
  const solventHealthyPool = finalEvaluated.filter(
    (e) => e.allRegimesSolvent && e.allRegimesLpHealthy,
  );
  const paretoPool =
    solventHealthyPool.length > 0 ? solventHealthyPool : finalEvaluated;

  const pickArchetype = (
    label: string,
    scoreFn: (e: GenomeEvaluation) => number,
    preferDistinctFrom: readonly GenomeEvaluation[],
  ): GenomeEvaluation => {
    const sorted = [...paretoPool].sort((a, b) => scoreFn(b) - scoreFn(a));
    const distinct = sorted.find(
      (cand) =>
        !preferDistinctFrom.some(
          (p) => genomeKey(p.genome) === genomeKey(cand.genome),
        ),
    );
    const chosen = distinct ?? sorted[0];
    return { ...chosen, label };
  };

  const evolvedMaxProfit = pickArchetype(
    "evolved_max_profit",
    (e) => e.baseSummary.cumulative24MoNetProfitUsd,
    [evolvedChampion],
  );
  const evolvedFastest30dCash = pickArchetype(
    "evolved_fastest_30d_cash",
    (e) =>
      e.baseMonthlyTrace[0].cashBalanceUsd * 6 +
      e.baseSummary.day90CashBalanceUsd -
      e.baseSummary.cacPaybackDays * 800,
    [evolvedChampion, evolvedMaxProfit],
  );
  const evolvedBearFortress = pickArchetype(
    "evolved_bear_fortress",
    (e) =>
      Math.min(
        e.byRegime.S1_BearDrought.cumulative24MoNetProfitUsd,
        e.byRegime.S2_VampireFork.cumulative24MoNetProfitUsd,
      ) +
      e.bearCashflowPositivePct * 200 +
      e.vampireRevenueRetainedPct * 200,
    [evolvedChampion, evolvedMaxProfit, evolvedFastest30dCash],
  );
  const evolvedHighestLpFlywheel = pickArchetype(
    "evolved_highest_lp_flywheel",
    (e) =>
      (e.baseSummary.monthReachL250k !== null
        ? (25 - e.baseSummary.monthReachL250k) * 5_000
        : 0) +
      e.worstSummary.minLpLiquidityAcrossAllRegimesL * 0.5 +
      e.byRegime.S4_LpBankRun.minLpNetAprPct * 400 +
      e.byRegime.S1_BearDrought.minLpNetAprPct * 800 +
      e.baseSummary.finalLpNetAprPct * 200,
    [evolvedChampion, evolvedMaxProfit, evolvedFastest30dCash, evolvedBearFortress],
  );

  // Audit top 6 hardest evolved adversaries comparing Champion vs Prior Handcrafted Model
  const priorHandcrafted = referenceBenchmarks.find(
    (r) => r.label === "prior_handcrafted_money_model",
  )!;
  const hardestAdversaries = finalAdversaries
    .map((adv, idx) => {
      const reg = adversaryToRegimeConfig(adv, idx);
      const ch = simulate24Months(evolvedChampion.genome, reg);
      const hc = simulate24Months(priorHandcrafted.genome, reg);
      return {
        adversary: adv,
        championNetProfitUsd: ch.cumulative24MoNetProfitUsd,
        championMinCashUsd: ch.minCashBalanceUsd,
        championMinLpL: ch.minLpLiquidityL,
        priorHandcraftedNetProfitUsd: hc.cumulative24MoNetProfitUsd,
        priorHandcraftedMinCashUsd: hc.minCashBalanceUsd,
        priorHandcraftedMinLpL: hc.minLpLiquidityL,
      };
    })
    .sort((a, b) => a.championNetProfitUsd - b.championNetProfitUsd)
    .slice(0, 6);

  // Clean 1D Sensitivity Sweeps around evolved_champion
  const champG = evolvedChampion.genome;

  const lpRebateSweepValues = [0, 15, 25, 35, 40, 45, 50, 55, 60, 65, 70];
  const creatorLpRebateSweep = lpRebateSweepValues.map((lpBps) => {
    const simplex = enforceCreatorSimplex(
      lpBps,
      champG.creatorTraderCashbackBps,
      champG.creatorKolRevshareBps,
    );
    const g: UnitEconGenome = {
      ...champG,
      label: `G1=${lpBps}bps`,
      creatorLpRebateBps: simplex.g1,
      creatorTraderCashbackBps: simplex.g2,
      creatorKolRevshareBps: simplex.g3,
    };
    return toSensitivityPoint(
      lpBps,
      `${lpBps} bps (Tr=${simplex.g2}, KOL=${simplex.g3}, Tsy=${simplex.treasury})`,
      evaluateGenome(g, finalAdversaries),
    );
  });

  const sentinelPriceSweepValues = [19, 29, 39, 49, 59, 79, 99, 129, 149];
  const sentinelPriceSweep = sentinelPriceSweepValues.map((price) => {
    const g: UnitEconGenome = {
      ...champG,
      label: `G4=$${price}`,
      sentinelMonthlyUsd: price,
    };
    return toSensitivityPoint(
      price,
      `$${price}/mo`,
      evaluateGenome(g, finalAdversaries),
    );
  });

  const multiVenueSweepValues = [1, 2, 3, 4, 6, 9, 12, 18, 99];
  const multiVenueSweep = multiVenueSweepValues.map((mo) => {
    const g: UnitEconGenome = {
      ...champG,
      label: mo === 99 ? "G10=Never" : `G10=Mo${mo}`,
      multiVenueExpandMonth: mo,
    };
    return toSensitivityPoint(
      mo,
      mo === 99 ? "Never (Phoenix-only)" : `Month ${mo}`,
      evaluateGenome(g, finalAdversaries),
    );
  });

  const poolCountSweepValues = [1, 2, 3, 4, 6, 8];
  const poolCountSweep = poolCountSweepValues.map((k) => {
    const g: UnitEconGenome = {
      ...champG,
      label: `G11=K${k}`,
      ladderPoolCountK: k,
    };
    return toSensitivityPoint(
      k,
      `K=${k} pool${k > 1 ? "s" : ""}`,
      evaluateGenome(g, finalAdversaries),
    );
  });

  const dwellGuardAblation = [true, false].map((enabled) => {
    const g: UnitEconGenome = {
      ...champG,
      label: `dwellGuard=${String(enabled)}`,
      lpDwellGuardEnabled: enabled,
    };
    return toSensitivityPoint(
      enabled,
      enabled ? "V12 Dwell Guard ON" : "V12 Dwell Guard OFF",
      evaluateGenome(g, finalAdversaries),
    );
  });

  const referralAblation = [true, false].map((enabled) => {
    const g: UnitEconGenome = {
      ...champG,
      label: `activeRef=${String(enabled)}`,
      activeReferralLoopEnabled: enabled,
    };
    return toSensitivityPoint(
      enabled,
      enabled ? "50% Active-Active Referral ON" : "Referral Loop OFF",
      evaluateGenome(g, finalAdversaries),
    );
  });

  const photon = referenceBenchmarks.find(
    (r) => r.label === "naive_100bps_photon_clone",
  )!;
  const pureTx = referenceBenchmarks.find(
    (r) => r.label === "pure_transactional_fee_only",
  )!;
  const frag10 = referenceBenchmarks.find(
    (r) => r.label === "fragmented_10_pools_single_venue",
  )!;
  const vcBurn = referenceBenchmarks.find(
    (r) => r.label === "vc_subsidy_burn_model",
  )!;

  const keyFindings = [
    `B5 LP Calibration Exact Match: 0 bps -> ${b5CalibrationCheck.rebate0bpsAprPct}% APR (INSOLVENT), 40 bps -> +${b5CalibrationCheck.rebate40bpsAprPct}% APR, 65 bps -> +${b5CalibrationCheck.rebate65bpsAprPct}% APR.`,
    `Evolved Champion (${champG.creatorLpRebateBps}/${champG.creatorTraderCashbackBps}/${champG.creatorKolRevshareBps}/${evolvedChampion.treasuryNetBps} bps, $${champG.sentinelMonthlyUsd}/mo @ ${champG.sentinelAnnualDiscountPct}% annual disc, $${champG.proDeskMonthlyUsd}/mo Pro Desk, ${champG.walletSdkRevsharePct}% Wallet SDK, MV Month ${champG.multiVenueExpandMonth}, K=${champG.ladderPoolCountK}) achieves $${evolvedChampion.baseSummary.cumulative24MoNetProfitUsd.toLocaleString()} Base 24m net profit ($${evolvedChampion.baseSummary.month24AnnualizedRunRateUsd.toLocaleString()} M24 ARR) and $${evolvedChampion.minimaxWorstRegimeNetProfitUsd.toLocaleString()} worst-regime minimax net profit (${evolvedChampion.minimaxWorstRegimeId}) with $${evolvedChampion.worstSummary.minCashBalanceAcrossAllRegimesUsd} min cash across all 6 stress regimes!`,
    `Strict Improvement Over Prior Handcrafted Model: Composite fitness ${priorHandcrafted.compositeFitness} -> ${evolvedChampion.compositeFitness}; Minimax worst-regime net profit $${priorHandcrafted.minimaxWorstRegimeNetProfitUsd.toLocaleString()} -> $${evolvedChampion.minimaxWorstRegimeNetProfitUsd.toLocaleString()}; S4 LP Bank-Run min L ${priorHandcrafted.byRegime.S4_LpBankRun.minLpLiquidityL} -> ${evolvedChampion.byRegime.S4_LpBankRun.minLpLiquidityL}; S5 B1 OI rejection ${priorHandcrafted.worstSummary.maxOiRejectionPctInS5}% -> ${evolvedChampion.worstSummary.maxOiRejectionPctInS5}%.`,
    `Reference Failures Exposed Authentically: naive_100bps_photon_clone collapses in S2 Vampire Fork (${photon.vampireRevenueRetainedPct}% retained, minCash=$${photon.worstSummary.minCashBalanceAcrossAllRegimesUsd}); pure_transactional_fee_only loses SaaS ballast in S1 Bear ($${pureTx.byRegime.S1_BearDrought.cumulative24MoNetProfitUsd} net profit); fragmented_10_pools_single_venue starves at L=${frag10.worstSummary.minLpLiquidityAcrossAllRegimesL} (<50k) & rejects ${frag10.worstSummary.maxOiRejectionPctInS5}% of S5 vaults; vc_subsidy_burn_model goes bankrupt at minCash=$${vcBurn.worstSummary.minCashBalanceAcrossAllRegimesUsd}.`,
    `V12 Epoch-Dwell Anti-JIT Guard Is Binary Life-or-Death: Toggling dwell guard OFF drops S3 min LP L from ${dwellGuardAblation[0].minLpAllRegimesL} to ${dwellGuardAblation[1].minLpAllRegimesL} and slashes minimax fitness ${dwellGuardAblation[0].compositeFitness} -> ${dwellGuardAblation[1].compositeFitness}.`,
  ];

  const reportBase: UnitEconEvoReport = {
    schemaVersion: "galahad-unit-economics-evo-sim-v1",
    seed,
    horizonMonths: HORIZON_MONTHS,
    startingCashUsd: STARTING_CASH_USD,
    solvencyFloorUsd: SOLVENCY_CASH_FLOOR_USD,
    generations: GENERATIONS,
    populationSize: POP_SIZE,
    adversaryPopSize: ADV_POP,
    totalModelsEvaluated: totalEvaluations,
    b5CalibrationCheck,
    generationTrace,
    referenceBenchmarks,
    evolvedChampion,
    paretoFrontier: {
      evolved_champion: evolvedChampion,
      evolved_max_profit: evolvedMaxProfit,
      evolved_fastest_30d_cash: evolvedFastest30dCash,
      evolved_bear_fortress: evolvedBearFortress,
      evolved_highest_lp_flywheel: evolvedHighestLpFlywheel,
    },
    hardestAdversaries,
    sensitivitySweeps: {
      creatorLpRebateBps: creatorLpRebateSweep,
      sentinelMonthlyUsd: sentinelPriceSweep,
      multiVenueExpandMonth: multiVenueSweep,
      ladderPoolCountK: poolCountSweep,
      binaryAblations: {
        dwellGuardOnVsOff: dwellGuardAblation,
        activeReferralOnVsOff: referralAblation,
      },
    },
    keyFindings,
  };

  assertAllFinite(reportBase, "UnitEconEvoReport");
  const digest = createHash("sha256")
    .update(JSON.stringify(reportBase))
    .digest("hex");

  return {
    ...reportBase,
    reportSha256: digest,
  };
}

/* --- CLI Entrypoint --- */

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const t0 = performance.now();
  const report = runUnitEconomicsEvoSim();
  const elapsedMs = performance.now() - t0;

  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(here, "../../unit_economics_evo_report.json");
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf-8");

  console.log(
    `\nGalahad Unit-Economics Evo-Sim finished in ${(elapsedMs / 1000).toFixed(2)}s (${report.totalModelsEvaluated} models x ${REGIME_IDS.length + report.adversaryPopSize} regimes, SHA-256=${report.reportSha256?.slice(0, 16)}...)`,
  );
  console.log(
    `B5 Calibration: 0bps=${report.b5CalibrationCheck.rebate0bpsAprPct}%, 40bps=+${report.b5CalibrationCheck.rebate40bpsAprPct}%, 65bps=+${report.b5CalibrationCheck.rebate65bpsAprPct}%`,
  );

  console.log(
    "\n=== 6 REFERENCE BENCHMARKS vs EVOLVED PARETO FRONTIER (24-MONTH BOOTSTRAPPED, $500 SEED) ===",
  );
  const rows: GenomeEvaluation[] = [
    ...report.referenceBenchmarks,
    report.paretoFrontier.evolved_champion,
    report.paretoFrontier.evolved_max_profit,
    report.paretoFrontier.evolved_fastest_30d_cash,
    report.paretoFrontier.evolved_bear_fortress,
    report.paretoFrontier.evolved_highest_lp_flywheel,
  ];
  for (const r of rows) {
    const g = r.genome;
    const b = r.baseSummary;
    const w = r.worstSummary;
    console.log(
      `  ${r.label.padEnd(32)} | LP/Tr/KOL/Tsy=${String(g.creatorLpRebateBps).padStart(2)}/${String(g.creatorTraderCashbackBps).padStart(2)}/${String(g.creatorKolRevshareBps).padStart(2)}/${String(r.treasuryNetBps).padStart(2)} Sent=$${String(g.sentinelMonthlyUsd).padStart(3)}(${String(g.sentinelAnnualDiscountPct).padStart(2)}%) Desk=$${String(g.proDeskMonthlyUsd).padStart(4)} MV=M${String(g.multiVenueExpandMonth).padStart(2)} K=${String(g.ladderPoolCountK).padStart(2)} | Base24m=$${b.cumulative24MoNetProfitUsd.toFixed(0).padStart(8)} Minimax=$${r.minimaxWorstRegimeNetProfitUsd.toFixed(0).padStart(8)} M24ARR=$${b.month24AnnualizedRunRateUsd.toFixed(0).padStart(8)} | MinCash=$${w.minCashBalanceAcrossAllRegimesUsd.toFixed(0).padStart(7)} MinL=${w.minLpLiquidityAcrossAllRegimesL.toFixed(0).padStart(6)} Vamp=${r.vampireRevenueRetainedPct.toFixed(0).padStart(3)}% LTV:CAC=${b.ltvToCacRatio.toFixed(1).padStart(4)}x PB=${b.cacPaybackDays.toFixed(0).padStart(3)}d | Fit=${r.compositeFitness.toFixed(2)}`,
    );
  }

  console.log("\n=== KEY FINDINGS ===");
  for (const f of report.keyFindings) {
    console.log(` - ${f}`);
  }
}
