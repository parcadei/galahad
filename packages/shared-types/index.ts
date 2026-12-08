/**
 * Galahad Shared Data Contracts (zero runtime dependencies).
 * Shared across packages/math-core, packages/solana-bus, apps/web, and lean receipt bridge.
 */

export type VenueSource =
  | 'predict_pm_amm'
  | 'phoenix_rise'
  | 'pyth_solana_rpc'
  | 'pyth_hermes'
  | 'drift'
  | 'polymarket'
  | 'kalshi'
  | 'deribit';

export type FreshnessStatus = 'fresh' | 'stale' | 'unavailable';

export interface FeedHealth {
  source: VenueSource;
  status: FreshnessStatus;
  slot?: number;
  timestampMs: number;
  latencyMs?: number;
  detail?: string;
}

export interface OraclePrice {
  symbol: 'SOL/USD' | 'BTC/USD' | 'ETH/USD';
  price: number;
  confidence: number;
  publishTimeMs: number;
  slot?: number;
  source: VenueSource;
  freshness: FreshnessStatus;
}

export interface PredictPool {
  address: string;
  title: string;
  symbol?: 'SOL' | 'BTC' | 'ETH' | 'MACRO' | 'OTHER';
  strike?: number;
  expiryMs: number;
  yesMint: string;
  noMint: string;
  collateralMint: string;
  reserveYes: number;
  reserveNo: number;
  liquidityL: number;
  priceYes: number;
  priceNo: number;
  feeBps: number; // Note: 200 bps (2%) USDC fee goes to DAO + creator, NOT LPs
  isDynamic: boolean;
  slot: number;
  fetchedAtMs: number;
}

export interface OrderbookLevel {
  price: number;
  size: number;
}

export interface PhoenixPerpBook {
  market: string;
  symbol: 'SOL-PERP' | 'BTC-PERP';
  slot: number;
  fetchedAtMs: number;
  markPrice: number;
  indexPrice: number;
  fundingRateHourly: number;
  maintenanceMarginRatio: number;
  initialMarginRatio: number;
  takerFeeBps: number;
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
  freshness: FreshnessStatus;
}

export interface CrossVenueQuote {
  id: string;
  venue: VenueSource;
  title: string;
  symbol?: 'SOL' | 'BTC' | 'ETH' | 'MACRO';
  strike?: number;
  expiryMs: number;
  bidYes: number;
  askYes: number;
  midYes: number;
  volume24hUsd?: number;
  url?: string;
  fetchedAtMs: number;
}

/* --- Math Core Output Types --- */

export interface BamotResult {
  strike: number;
  feasible: boolean;
  pMin: number;
  pMax: number;
  livePrice: number;
  wedgePp: number; // positive => livePrice outside [pMin, pMax]
  direction: 'buy_yes_short_perp' | 'buy_no_long_perp' | 'inside_no_arb';
  dualSuperhedgeDelta: number;
  dualConstantLambda0: number;
  infeasibilityCertificate?: number[];
  solveMs: number;
}

export interface RangeWeldResult {
  strikeLow: number;
  strikeHigh: number;
  requestedFloor: number;
  feasible: boolean;
  qtyYesLow: number;
  qtyNoHigh: number;
  totalCostUsdc: number;
  payoutBelow: number;
  payoutInside: number;
  payoutAbove: number;
  usdcAlternativeCost: number;
  separateLegsCost: number;
  edgeVsSeparateUsdc: number;
  uncoveredOutcome?: 'below' | 'inside' | 'above';
}

export interface ExitWidthScenario {
  depthRetention: number; // e.g. 1.0, 0.7, 0.5, 0.3
  adverseMarkShockPct: number;
  requiredReduceQty: number | null; // null => infeasible under this stress
  avgFillPrice: number | null;
  slippageUsd: number | null;
  postHeadroomRatio: number | null;
  survives: boolean;
}

export interface ExitWidthResult {
  side: 'long' | 'short';
  positionSize: number;
  entryPrice: number;
  collateralUsd: number;
  naiveLiqPrice: number;
  targetBufferRatio: number;
  recommendedReduceQty: number | null;
  recommendedLimitPrice: number | null;
  scenarios: ExitWidthScenario[];
}

export interface HolonomyCycle {
  id: string;
  nodeIds: string[];
  labels: string[];
  relation: 'threshold_ladder' | 'mutual_exclusion' | 'partition' | 'borromean_3way';
  coboundaryEnergy: number; // E_{H^1} = ||delta_0 p||^2
  bregmanProfitUsd: number; // Guaranteed risk-free profit = D_R(mu* || theta) - fees
  minPayoffAcrossStates: number;
  trades: Array<{ marketId: string; side: 'YES' | 'NO'; qty: number; price: number }>;
}

export interface ParlayComparison {
  legTitles: string[];
  rawLegProbs: number[];
  prelecDebiasedProbs: number[];
  naiveIndependencePrice: number;
  sportsbookMarkupPrice: number;
  apmmCoherentPrice: number;
  savingsPct: number;
  prelecWarning: boolean;
}

export interface SeawallState {
  timestampMs: number;
  hawkesIntensity: number;
  branchingRatio: number; // alpha / beta
  wonhamToxicityProb: number; // pi_toxic in [0, 1]
  regime: 'organic' | 'elevated' | 'toxic_sniper' | 'settlement_alert';
  ghasemluOptimalFeeBps: number;
  feysGammaCheck: { impliedGamma: number; target2PhiOverSigma2: number; aligned: boolean };
  nezlobinSolana400msLvrBpsPerDay: number;
  nezlobinEth12sLvrBpsPerDay: number;
}

export interface ProofOfCloseReceipt {
  strike: number;
  samples: Array<{ timestampMs: number; price: number; confidence: number; missing?: boolean }>;
  rhoLower: number;
  rhoUpper: number;
  verdict: 'YES' | 'NO' | 'INDETERMINATE';
  decisiveSampleIndex: number | null;
  ruleHash: string;
}

export interface SigmoidReplayStep {
  t: number;
  prob: number;
  logitZ: number;
  wfVol: number;
  naiveEquity: number;
  naiveBadDebt: number;
  naiveAdlHaircutPct: number;
  sigmoidLeverageCap: number;
  sigmoidSpotFraction: number;
  sigmoidEquity: number;
  sigmoidBadDebt: number; // Always 0.0
  sigmoidAdlHaircutPct: number;
}

export interface SigmoidReplaySummary {
  scenarioName: string;
  steps: SigmoidReplayStep[];
  naiveTerminalBadDebt: number;
  sigmoidTerminalBadDebt: number;
  adlRegretReductionPct: number;
}

export interface KellyLegInput {
  id: string;
  label: string;
  venue: VenueSource;
  marketProb: number;
  beliefProb: number;
  correlationGroup: number;
}

export interface KellyAllocationResult {
  bankrollUsd: number;
  fractionalKelly: number;
  allocations: Array<{
    id: string;
    label: string;
    venue: VenueSource;
    propagatedBelief: number;
    fraction: number;
    sizeUsd: number;
    side: 'YES' | 'NO' | 'LONG' | 'SHORT' | 'SKIP';
  }>;
  expectedLogGrowth: number;
  growthLowerBound: number;
  growthUpperBound: number;
  klRuinMaxErrorPp: number;
  solveMs: number;
}

export interface LeanTheoremReceipt {
  name: string;
  module: string;
  statementSummary: string;
  axioms: string[];
  verified: boolean;
}

export interface LeanAuditReceipt {
  toolchain: string;
  compiledAtUtc: string;
  warningAsError: boolean;
  zeroSorry: boolean;
  zeroCustomAxioms: boolean;
  zeroNativeDecide: boolean;
  theoremCount: number;
  theorems: LeanTheoremReceipt[];
}

export interface TxSimulationResult {
  ok: boolean;
  cluster: 'mainnet-beta' | 'devnet';
  serializedBase64?: string;
  unitsConsumed?: number;
  estimatedFeeLamports?: number;
  atasToCreate: string[];
  logs: string[];
  error?: string;
  explorerSignature?: string;
}

/* --- Jito Bundle & Priority-Fee Optimizer Contracts --- */

export interface JitoTipFloor {
  time: string;
  p25Sol: number;
  p50Sol: number;
  p75Sol: number;
  p95Sol: number;
  p99Sol: number;
  ema50Sol: number;
  fetchedAtMs: number;
  status: FreshnessStatus;
  detail?: string;
}

export interface LocalPriorityFeeStats {
  accounts: string[];
  totalSlots: number;
  nonZeroSlots: number;
  p50MicroLamports: number;
  p75MicroLamports: number;
  p95MicroLamports: number;
  maxMicroLamports: number;
  fetchedAtMs: number;
  status: FreshnessStatus;
  detail?: string;
}

export interface JitoTelemetrySnapshot {
  tipFloor: JitoTipFloor;
  tipAccounts: readonly string[];
  dontFrontPubkey: string;
  regions: Record<string, string>;
  phoenixPriorityFees: LocalPriorityFeeStats;
  health: {
    tipFloor: FreshnessStatus;
    priorityFees: FreshnessStatus;
    timestampMs: number;
    detail?: string;
  };
}

export interface JitoBundlePlanRequest {
  kind: 'predictSwap';
  payer: string;
  leg: {
    market: string;
    direction: 'usdcToYes' | 'usdcToNo' | 'yesToUsdc' | 'noToUsdc' | 'yesToNo' | 'noToYes';
    amountIn: string | number;
    minOutput: string | number;
  };
  lookupTables?: string[];
  expectedValueLamports: number;
  evCapRatio?: number;
  tipPercentile?: number;
  tightenFactor?: number;
  dualPathSwqos?: boolean;
  useJitoDontFront?: boolean;
  tipAccountIndex?: number;
  maxTipLamportsHardCap?: number;
}

export interface JitoBundlePlanResult {
  ok: boolean;
  broadcastDisabled: true;
  cluster: 'mainnet-beta';
  abortedByEvCap: boolean;
  abortReason?: string;
  pass1UnitsConsumed?: number;
  naiveCuLimit: number;
  tightCuLimit: number;
  tightenFactor: number;
  rankBoostVsMax: number;
  priorityFeeSavingsPct: number;
  expectedValueLamports: number;
  evCapRatio: number;
  tipPercentile: number;
  budgetLamports: number;
  jitoTipLamports: number;
  priorityFeeLamports: number;
  computeUnitPriceMicroLamports: number;
  baseFeeLamports: number;
  totalFeeLamports: number;
  tipPerCuEfficiency: number;
  dualPathSwqos: boolean;
  dontFrontInjected: boolean;
  dontFrontPubkey?: string;
  tipAccount: string;
  inTxTipEmbedded: boolean;
  altTipGuardPassed: boolean;
  bundleTxCount: number;
  txBytes?: number;
  maxPacketBytes: number;
  serializedBase64?: string;
  setupTransactionsBase64?: string[];
  atasToCreate: string[];
  tipFloor: JitoTipFloor;
  localPriorityFees: LocalPriorityFeeStats;
  pass2Simulation?: TxSimulationResult;
  logs: string[];
  error?: string;
}
