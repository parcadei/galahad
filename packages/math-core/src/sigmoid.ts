import type {
  ExitWidthResult,
  ExitWidthScenario,
  PhoenixPerpBook,
  SigmoidReplaySummary,
} from "../../shared-types/index.js";
import { finite, nonnegative, probability } from "./domain.js";
export function logit(p: number): number {
  return Math.log(probability(p)) - Math.log1p(-p);
}
export function martingaleLogitDrift(p: number, sigmaZ: number): number {
  nonnegative(sigmaZ);
  return probability(p) === 0.5 ? 0 : finite(-0.5 * sigmaZ ** 2 * (1 - 2 * p));
}
export function structuralVariance(
  p: number,
  tau: number,
  alphaWF: number,
  betaGM: number,
  spread: number,
  volume: number,
): number {
  const coefficient = nonnegative(alphaWF) * probability(p) * (1 - p);
  if (nonnegative(tau) === 0 && alphaWF > 0)
    throw new RangeError("Positive Wright-Fisher weight requires positive tau");
  return finite(
    (coefficient === 0 ? 0 : coefficient / tau) +
    nonnegative(betaGM) * nonnegative(spread) * nonnegative(volume)
  );
}
export function terminalBadDebt(
  collateral: number,
  signedQty: number,
  entry: number,
  settlement: 0 | 1,
): number {
  if (settlement !== 0 && settlement !== 1)
    throw new RangeError("Expected binary settlement");
  return Math.max(
    0,
    -(
      nonnegative(collateral) +
      finite(signedQty) * (settlement - probability(entry))
    ),
  );
}

// Project glidepath: tau is in steps, with a 40-step horizon and a 0.2 jump budget.
export function leverageCap(heldPrice: number, tau: number): number {
  const p = probability(heldPrice);
  const glide = 1 + 16 * p * (1 - p) * Math.min(1, nonnegative(tau) / 40);
  return Math.max(1, Math.min(glide, 0.9 * p / 0.2));
}

export interface StressPosition {
  collateral: number;
  signedQty: number;
  entry: number; // YES mark immediately before conversion or jump
  settlement: 0 | 1;
}

export interface StressAdlRound {
  capacities: number[]; // collectible positive PNL, in USD
  previous: number[];
  subgradient: number[];
  eta: number;
}

function settlementSummary(
  position: StressPosition, terminalEquity: number, spotFraction: 0 | 1,
  cap: number, haircutPct: number,
): SigmoidReplaySummary {
  const { collateral, signedQty, entry, settlement } = position;
  const naiveTerminalBadDebt = terminalBadDebt(collateral, signedQty, entry, settlement);
  const sigmoidTerminalBadDebt = Math.max(0, -terminalEquity);
  const steps = [entry, settlement].map((prob, t) => ({
    t, prob, logitZ: logit(Math.max(1e-9, Math.min(1 - 1e-9, prob))), wfVol: Math.sqrt(prob * (1 - prob)),
    naiveEquity: collateral + signedQty * (prob - entry),
    naiveBadDebt: t === 0 ? 0 : naiveTerminalBadDebt,
    naiveAdlHaircutPct: t === 0 ? 0 : haircutPct,
    sigmoidLeverageCap: cap,
    sigmoidSpotFraction: spotFraction,
    sigmoidEquity: t === 0 ? collateral : terminalEquity,
    sigmoidBadDebt: t === 0 ? 0 : sigmoidTerminalBadDebt,
    sigmoidAdlHaircutPct: t === 0 ? 0 : haircutPct,
  }));
  return {
    scenarioName: "Stress Replay Scenario", steps, naiveTerminalBadDebt,
    sigmoidTerminalBadDebt,
    adlRegretReductionPct: 0, // no realized markout losses supplied; no reduction claimed
  };
}

export function jumpBeforeFill(position: StressPosition, adl: StressAdlRound, tau = 40) {
  const { collateral, signedQty, entry, settlement } = position;
  const terminalDebt = terminalBadDebt(collateral, signedQty, entry, settlement);
  const uncoveredEndpointShortfall = terminalBadDebt(
    collateral, signedQty, entry, signedQty < 0 ? 1 : 0,
  );
  const capacity = adl.capacities.reduce((s, v) => s + nonnegative(v), 0);
  const collectible = Math.min(capacity, terminalDebt);
  const { online, queue } = compareAdlRound(
    adl.capacities, collectible, adl.previous, adl.subgradient, adl.eta,
  );
  return {
    ...settlementSummary(position, collateral + signedQty * (settlement - entry), 0,
      leverageCap(signedQty < 0 ? 1 - entry : entry, tau),
      capacity === 0 ? 0 : 100 * (collectible / capacity)),
    mode: "Pre-Conversion Instantaneous Jump Stress",
    uncoveredEndpointShortfall,
    uncollectibleDebtUsd: terminalDebt - collectible,
    onlineLearningHaircutsUsd: online,
    naiveQueueHaircutsUsd: queue,
  };
}

// A completed fill at the pre-resolution mark, not a fill at the jumped price.
// Pay for YES (long) or NO (short) tokens from collateral and retain unused cash.
export function postGlidepathExpiryResolution(position: StressPosition) {
  const { collateral, signedQty, entry, settlement } = position;
  const heldPrice = signedQty < 0 ? 1 - entry : entry;
  const heldOutcome = signedQty < 0 ? 1 - settlement : settlement;
  const notional = Math.abs(signedQty) * heldPrice;
  const spotCost = Math.min(collateral, notional);
  const spotQty = notional <= collateral ? Math.abs(signedQty) : collateral / heldPrice;
  const cash = collateral - spotCost;
  const terminalEquity = cash + spotQty * heldOutcome;
  return {
    ...settlementSummary(position, terminalEquity, 1, leverageCap(heldPrice, 0), 0),
    mode: "Post-Glidepath Expiry Resolution", spotQty, cash,
  };
}

export function solveExitWidth(
  book: PhoenixPerpBook,
  side: "long" | "short",
  positionSize: number,
  entryPrice: number,
  collateralUsd: number,
  targetBufferRatio: number,
  stresses: { depthRetention: number; adverseMarkShockPct: number }[],
): ExitWidthResult {
  const sign = side === "long" ? 1 : -1;
  if (side !== "long" && side !== "short") throw new RangeError("Invalid side");
  for (const value of [positionSize, entryPrice, book.markPrice])
    if (!(finite(value) > 0))
      throw new RangeError("Expected positive size and prices");
  nonnegative(collateralUsd);
  nonnegative(targetBufferRatio);
  const maintenance = probability(book.maintenanceMarginRatio),
    fee = probability(book.takerFeeBps / 10000);
  if (!stresses.length || maintenance === 1)
    throw new RangeError("Invalid margin or empty stress set");
  const levels = [...(side === "long" ? book.bids : book.asks)].sort(
    (a, b) => sign * (b.price - a.price),
  );
  for (const l of levels) {
    if (!(finite(l.price) > 0)) throw new RangeError("Invalid fill price");
    nonnegative(l.size);
  }
  // Headroom is (equity - maintenance) / remaining marked notional.
  const solutions = stresses.map((stress) => {
    const retention = probability(stress.depthRetention);
    const mark =
      book.markPrice *
      (1 - (sign * nonnegative(stress.adverseMarkShockPct)) / 100);
    if (!(mark > 0)) throw new RangeError("Stressed mark must be positive");
    const initialEquity =
      collateralUsd + sign * positionSize * (mark - entryPrice);
    const initialSurplus =
      initialEquity - (maintenance + targetBufferRatio) * mark * positionSize;
    let surplus = initialSurplus,
      qty = 0,
      notional = 0,
      first: number | null = surplus >= 0 ? 0 : null;
    let firstNotional = 0,
      last = surplus >= 0 ? 0 : -Infinity;
    for (const level of levels) {
      const size = Math.min(level.size * retention, positionSize - qty);
      const slope =
        sign * (level.price - mark) -
        fee * level.price +
        (maintenance + targetBufferRatio) * mark;
      const after = surplus + size * slope;
      if (first === null && after >= 0 && slope > 0) {
        const part = -surplus / slope;
        first = qty + part;
        firstNotional = notional + part * level.price;
      }
      if (after >= 0) last = qty + size;
      else if (surplus >= 0 && slope < 0) last = qty - surplus / slope;
      surplus = after;
      qty += size;
      notional += size * level.price;
      if (qty === positionSize) break;
    }
    const remaining = first === null ? null : (positionSize - first) * mark;
    const equity =
      first === null
        ? null
        : initialEquity +
          sign * (firstNotional - first * mark) -
          fee * firstNotional;
    const scenario: ExitWidthScenario = {
      ...stress,
      requiredReduceQty: first,
      survives: first !== null,
      avgFillPrice: first ? firstNotional / first : null,
      slippageUsd:
        first === null ? null : sign * (book.markPrice * first - firstNotional),
      postHeadroomRatio:
        remaining === null || remaining === 0 || equity === null
          ? null
          : equity / remaining - maintenance,
    };
    return { scenario, last };
  });
  const first = Math.max(
    ...solutions.map(({ scenario: s }) => s.requiredReduceQty ?? Infinity),
  );
  const recommendedReduceQty = solutions.every((s) => first <= s.last)
    ? first
    : null;
  let recommendedLimitPrice: number | null = null;
  if (recommendedReduceQty) {
    let remaining = recommendedReduceQty;
    const retention = Math.min(...stresses.map((s) => s.depthRetention));
    for (const level of levels) {
      remaining -= level.size * retention;
      if (remaining <= 0) {
        recommendedLimitPrice = level.price;
        break;
      }
    }
  }
  const naiveLiqPrice =
    (sign * positionSize * entryPrice - collateralUsd) /
    (positionSize * (sign - maintenance));
  return {
    side,
    positionSize,
    entryPrice,
    collateralUsd,
    naiveLiqPrice: Math.max(0, naiveLiqPrice),
    targetBufferRatio,
    recommendedReduceQty,
    recommendedLimitPrice,
    scenarios: solutions.map((s) => s.scenario),
  };
}

export function slippageAtRisk(slippages: number[], alpha: number): number {
  if (!slippages.length || !(probability(alpha) > 0 && alpha < 1))
    throw new RangeError("Invalid empirical quantile");
  return slippages.map(nonnegative).sort((a, b) => a - b)[
    Math.ceil(alpha * slippages.length) - 1
  ];
}
// Xi et al. Eq. 8 (variance rate); unlike the requested linear spread-volume feature.
export function hourlyStructuralVariance(
  p: number,
  tau: number,
  k: number,
  arrivalRate: number,
  spread: number,
): number {
  return structuralVariance(
    p,
    tau,
    1,
    nonnegative(k) / 4,
    nonnegative(spread) ** 2,
    arrivalRate,
  );
}

// Euclidean online mirror step on the next round's capped budget simplex.
// Supply the previous round's loss subgradient; do not use future markouts.
export function compareAdlRound(
  capacities: number[],
  budget: number,
  previous: number[],
  subgradient: number[],
  eta: number,
) {
  const n = capacities.length;
  if (!n || previous.length !== n || subgradient.length !== n)
    throw new RangeError("ADL dimension mismatch");
  const capacity = capacities.reduce((s, v) => s + nonnegative(v), 0);
  if (nonnegative(budget) > capacity)
    throw new RangeError("Haircut budget exceeds collectible capacity");
  nonnegative(eta);
  const proposals = previous.map(
    (v, i) => nonnegative(v) - eta * finite(subgradient[i]),
  );
  let lo = Math.min(...proposals.map((v, i) => v - capacities[i])),
    hi = Math.max(...proposals);
  const haircut = (v: number, i: number, threshold: number) =>
    Math.min(capacities[i], Math.max(0, v - threshold));
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (proposals.reduce((s, v, j) => s + haircut(v, j, mid), 0) > budget)
      lo = mid;
    else hi = mid;
  }
  let remaining = budget;
  const queue = capacities.map((v) => {
    const x = Math.min(v, remaining);
    remaining -= x;
    return x;
  });
  const online = proposals.map((v, i) =>
    budget === 0 ? 0 : haircut(v, i, (lo + hi) / 2),
  );
  return { queue, online };
}

export interface FundingAdjustedStrikeInput {
  entry: number;
  collateral: number;
  qty: number;
  mmr: number;
  funding8hBps: number;
  horizonDays: number;
  basisBps?: number;
  marginBufferPct?: number;
  currentK1?: number;
  side?: "long" | "short";
}

export interface FundingAdjustedStrikeResult {
  liq0: number;
  cumulativeFundingUsd: number;
  bleedPct: number;
  projectedCollateralUsd: number;
  projectedLiq: number;
  basisCushionUsd: number;
  marginBufferUsd: number;
  recommendedK1: number;
  deathZoneWidthUsd: number;
  headroomPctOfEntry: number;
  preTradeReject: boolean;
  restrikeUrgent: boolean;
}

// Pre-trade rejection threshold from Arena 10/12 funding-bleed stress tests.
const FUNDING_PRE_TRADE_REJECT_BLEED_PCT = 45;

/**
 * Computes funding- and basis-adjusted minimum safe Crash Shield strike `recommendedK1`,
 * matching Lean Theorem 3 (`funding_adjusted_strike_eliminates_death_zone`).
 *
 * Whenever realized cumulative funding stays `<= cumulativeFundingUsd` and adverse
 * mark-index basis stays `<= basisCushionUsd`, any perp liquidation guarantees
 * `S_index <= recommendedK1` (`noPayoff = 1`), emptying the silent death zone.
 */
export function fundingAdjustedStrike(
  input: FundingAdjustedStrikeInput,
): FundingAdjustedStrikeResult {
  const entry = finite(input.entry);
  const qty = finite(input.qty);
  if (!(entry > 0 && qty > 0)) {
    throw new RangeError("Expected positive entry price and position size");
  }
  const collateral = nonnegative(input.collateral);
  const mmr = probability(input.mmr);
  if (!(mmr < 1)) {
    throw new RangeError("Maintenance margin ratio must be strictly less than 1");
  }
  const funding8hBps = nonnegative(input.funding8hBps);
  const horizonDays = nonnegative(input.horizonDays);
  const basisBps = nonnegative(input.basisBps ?? 150);
  const marginBufferPct = nonnegative(input.marginBufferPct ?? 1.5);
  const side = input.side ?? "long";
  if (side !== "long" && side !== "short") {
    throw new RangeError("Invalid side");
  }
  const sign = side === "long" ? 1 : -1;

  const liq0 = Math.max(
    0,
    (sign * qty * entry - collateral) / (qty * (sign - mmr)),
  );
  const periods = horizonDays * 3; // 3 x 8h funding periods per day
  const cumulativeFundingUsd = finite(
    periods * (funding8hBps / 10_000) * qty * entry,
  );
  const bleedPct =
    collateral > 0
      ? (cumulativeFundingUsd / collateral) * 100
      : cumulativeFundingUsd > 0
        ? 100
        : 0;
  const projectedCollateralUsd = Math.max(0, collateral - cumulativeFundingUsd);
  const projectedLiq = Math.max(
    0,
    (sign * qty * entry - projectedCollateralUsd) / (qty * (sign - mmr)),
  );
  const basisCushionUsd = entry * (basisBps / 10_000);
  const marginBufferUsd = entry * (marginBufferPct / 100);

  const minimumBreakEvenStrike =
    side === "long"
      ? projectedLiq + basisCushionUsd
      : Math.max(0, projectedLiq - basisCushionUsd);
  const recommendedK1 =
    side === "long"
      ? minimumBreakEvenStrike + marginBufferUsd
      : Math.max(0, minimumBreakEvenStrike - marginBufferUsd);

  const refK1 =
    input.currentK1 !== undefined ? finite(input.currentK1) : liq0;
  const deathZoneWidthUsd =
    side === "long"
      ? Math.max(0, minimumBreakEvenStrike - refK1)
      : Math.max(0, refK1 - minimumBreakEvenStrike);
  const headroomPctOfEntry =
    side === "long"
      ? ((refK1 - minimumBreakEvenStrike) / entry) * 100
      : ((minimumBreakEvenStrike - refK1) / entry) * 100;

  const preTradeReject = bleedPct >= FUNDING_PRE_TRADE_REJECT_BLEED_PCT;
  const belowRecommendedStrike =
    input.currentK1 !== undefined &&
    (side === "long"
      ? refK1 + 1e-12 * entry < recommendedK1
      : refK1 - 1e-12 * entry > recommendedK1);
  const restrikeUrgent =
    preTradeReject || deathZoneWidthUsd > 0 || belowRecommendedStrike;

  return {
    liq0,
    cumulativeFundingUsd,
    bleedPct,
    projectedCollateralUsd,
    projectedLiq,
    basisCushionUsd,
    marginBufferUsd,
    recommendedK1,
    deathZoneWidthUsd,
    headroomPctOfEntry,
    preTradeReject,
    restrikeUrgent,
  };
}
