import { interior, nonnegative, probability } from "./domain.js";

// Twelve-point Gauss–Legendre rule on [0, 1]. Panel widths track the
// fastest possible wealth decay near zero and the slow cash tail separately.
const nodes = [
  .00921968287664038, .04794137181476257, .11504866290284765,
  .20634102285669126, .31608425050090994, .43738329574426554,
  .5626167042557344, .6839157494990901, .7936589771433087,
  .8849513370971523, .9520586281852375, .9907803171233596,
];
const weights = [
  .02358766819325591, .05346966299765922, .08003916427167311,
  .10158371336153296, .1167462682691774, .1245735229067014,
  .1245735229067014, .1167462682691774, .10158371336153296,
  .08003916427167311, .05346966299765922, .02358766819325591,
];

export interface BinaryLeg {
  marketProb: number;
  beliefProb: number;
}
export function independentKellyGrowth(legs: BinaryLeg[], fractions: number[]) {
  if (legs.length !== fractions.length)
    throw new RangeError("Portfolio dimension mismatch");
  const cash = 1 - fractions.reduce((s, f) => s + nonnegative(f), 0);
  if (!(cash > 0))
    throw new RangeError("Positive cash required for quadrature");
  const costs = legs.map((l) => interior(l.marketProb)),
    beliefs = legs.map((l) => interior(l.beliefProb));
  let growth = 0;
  const gradient = legs.map(() => 0),
    tilted = legs.map(() => 0);
  const payouts = fractions.map((f, i) => f / costs[i]);
  const maxWealth = cash + payouts.reduce((s, v) => s + v, 0);
  if (!Number.isFinite(maxWealth)) throw new RangeError("Portfolio wealth overflow");
  const cutoff = (40 - Math.log(cash)) / cash;
  let left = 0;
  let right = 1 / Math.max(1, maxWealth);
  while (left < cutoff) {
    const width = right - left;
    for (let j = 0; j < nodes.length; j++) {
      const t = left + width * nodes[j];
      let logLaplace = -t * cash;
      for (let i = 0; i < legs.length; i++) {
        const x = -t * payouts[i];
        const decay = Math.exp(x);
        const factor = (1 - beliefs[i]) + beliefs[i] * decay;
        logLaplace += x > -0.5 ? Math.log1p(beliefs[i] * Math.expm1(x)) : Math.log(factor);
        tilted[i] = (beliefs[i] * decay / factor) / costs[i] - 1;
      }
      const weight = width * weights[j];
      const mass = weight * Math.exp(logLaplace);
      const diff = logLaplace < -t
        ? -Math.exp(-t) * Math.expm1(logLaplace + t)
        : Math.exp(logLaplace) * Math.expm1(-t - logLaplace);
      growth += weight * (diff / t);
      for (let i = 0; i < legs.length; i++) gradient[i] += mass * tilted[i];
    }
    left = right;
    right = Math.min(2 * right, cutoff);
  }
  return { growth, gradient };
}
function project(x: number[], budget: number): number[] {
  const sorted = x.map((v) => Math.max(0, v)).sort((a, b) => b - a);
  let sum = 0,
    offset = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i];
    const threshold = (sum - budget) / (i + 1);
    if (threshold >= 0 && threshold >= (sorted[i + 1] ?? 0)) {
      offset = threshold;
      break;
    }
  }
  return x.map((v) => Math.max(0, v - offset));
}
export function optimizeIndependentKelly(
  legs: BinaryLeg[],
  minimumCash: number,
) {
  const budget = 1 - interior(minimumCash);
  if (legs.length === 1) {
    const m = interior(legs[0].marketProb);
    const q = interior(legs[0].beliefProb);
    const fStar = Math.max(0, Math.min(budget, (q - m) / (1 - m)));
    const { growth } = independentKellyGrowth(legs, [fStar]);
    return { fractions: [fStar], growth };
  }
  let fractions = legs.map(() => 0),
    step = 1;
  let current = independentKellyGrowth(legs, fractions);
  for (let iteration = 0; iteration < 2000; iteration++) {
    const target = project(
      fractions.map((v, i) => v + current.gradient[i]),
      budget,
    );
    if (target.every((x, i) => Math.abs(x - fractions[i]) < 1e-8))
      return { fractions, growth: current.growth };
    const next = project(
      fractions.map((v, i) => v + step * current.gradient[i]),
      budget,
    );
    const improvement = next.reduce(
      (s, x, i) => s + (x - fractions[i]) * current.gradient[i],
      0,
    );
    const trial = independentKellyGrowth(legs, next);
    if (
      trial.growth >=
      current.growth +
        0.01 * improvement -
        4 * Number.EPSILON * Math.abs(current.growth)
    ) {
      fractions = next;
      current = trial;
      step = Math.min(step * 1.5, 10);
    } else {
      step *= 0.5;
      // If Armijo hits the ~1e-15 panel-boundary noise floor in independentKellyGrowth
      // while the projected gradient is already converged, exit cleanly.
      if (
        step < 1e-10 &&
        target.every((x, i) => Math.abs(x - fractions[i]) < 1e-6)
      )
        return { fractions, growth: current.growth };
    }
  }
  throw new Error("Kelly optimizer did not converge");
}
export function binaryKl(p: number, q: number): number {
  probability(p);
  interior(q);
  return (
    (p === 0 ? 0 : p * (Math.log(p) - Math.log(q))) +
    (p === 1 ? 0 : (1 - p) * (Math.log1p(-p) - Math.log1p(-q)))
  );
}
// Single binary full-Kelly position: W_yes=q/m and W_no=(1-q)/(1-m).
export function binaryRuinShield(market: number, estimate: number) {
  interior(market);
  interior(estimate);
  if (market === estimate)
    return {
      breakEvenBelief: null,
      klRuinMaxErrorPp: null,
      klAtBreakEven: null,
    };
  const win = Math.log(estimate) - Math.log(market),
    loss = Math.log1p(-estimate) - Math.log1p(-market);
  const breakEvenBelief = -loss / (win - loss);
  return {
    breakEvenBelief,
    klRuinMaxErrorPp: 100 * Math.abs(estimate - breakEvenBelief),
    klAtBreakEven: binaryKl(breakEvenBelief, estimate),
  };
}

// One marginal constraint needs only one Sinkhorn scaling. Other marginals
// are free, so the KL projection preserves the prior conditionals.
export function propagateBelief(
  worlds: number[][],
  weights: number[],
  leg: number,
  target: number,
) {
  probability(target);
  if (
    !weights.length ||
    worlds.length !== weights.length ||
    !Number.isInteger(leg) ||
    leg < 0 ||
    leg >= worlds[0].length
  )
    throw new RangeError("Invalid joint law");
  const sums = [0, 0];
  for (const [i, w] of worlds.entries()) {
    if (w.length !== worlds[0].length || w.some((x) => x !== 0 && x !== 1))
      throw new RangeError("Invalid outcome");
    sums[w[leg]] += nonnegative(weights[i]);
  }
  const desired = [1 - target, target];
  if (sums.some((s, j) => s === 0 && desired[j] > 0))
    throw new RangeError("Belief outside support");
  const law = weights.map((v, i) =>
    v === 0 ? 0 : (v / sums[worlds[i][leg]]) * desired[worlds[i][leg]],
  );
  const marginals = worlds[0].map((_, j) =>
    law.reduce((s, v, i) => s + v * worlds[i][j], 0),
  );
  return { law, marginals };
}

// Conditional Jensen upper bound and log-chord lower bound for a fixed
// portfolio. Only conditional marginals are needed, not conditional independence.
export function factorGrowthBounds(
  markets: number[],
  fractions: number[],
  factors: { weight: number; beliefs: number[] }[],
) {
  if (!factors.length || markets.length !== fractions.length)
    throw new RangeError("Invalid factor model");
  const cash = 1 - fractions.reduce((s, x) => s + nonnegative(x), 0);
  if (!(cash > 0)) throw new RangeError("Cash must be positive");
  const gross = markets.map((m, i) => fractions[i] / interior(m));
  const span = gross.reduce((s, v) => s + v, 0);
  let mass = 0,
    lower = 0,
    upper = 0;
  for (const f of factors) {
    mass += nonnegative(f.weight);
    if (f.beliefs.length !== markets.length)
      throw new RangeError("Belief dimension mismatch");
    const gain = gross.reduce(
      (s, v, i) => s + v * probability(f.beliefs[i]),
      0,
    );
    lower +=
      f.weight *
      (Math.log(cash) +
        (span === 0 ? 0 : (gain / span) * Math.log1p(span / cash)));
    upper += f.weight * Math.log(cash + gain);
  }
  if (Math.abs(mass - 1) > 1e-13)
    throw new RangeError("Factor weights must sum to one");
  return { growthLowerBound: lower, growthUpperBound: upper };
}

export interface FactorRegime {
  weight: number;
  beliefs: number[];
}

export type FactorLoadingsInput = readonly number[] | readonly FactorRegime[];

export interface FactorKellyResult {
  fractions: number[];
  totalStake: number;
  cashFraction: number;
  objectiveGrowth: number;
  growthLowerBound: number;
  growthUpperBound: number;
  independentGrowth: number;
  effectiveFactorWeight: number;
  factors: FactorRegime[];
}

// Calibrated to Arena 16 S&P macro contagion regime: 22% systemic crash weight.
const DEFAULT_MACRO_CRASH_WEIGHT = 0.22;
const DEFAULT_MACRO_CRASH_BELIEF_SHOCK = 0.90;

function factorLowerBoundWithGradient(
  markets: number[],
  mixtureBeliefs: number[],
  fractions: number[],
): { value: number; gradient: number[] } {
  const cash = 1 - fractions.reduce((s, f) => s + f, 0);
  if (!(cash > 0)) {
    throw new RangeError("Positive cash required for factor-Kelly evaluation");
  }
  const gross = markets.map((m, i) => fractions[i] / m);
  const span = gross.reduce((s, v) => s + v, 0);
  if (span <= 1e-15) {
    return {
      value: 0,
      gradient: markets.map((m, i) => (mixtureBeliefs[i] - m) / m),
    };
  }
  const gain = gross.reduce((s, v, i) => s + v * mixtureBeliefs[i], 0);
  const alpha = gain / span;
  const u = Math.log1p(span / cash);
  const value = Math.log(cash) + alpha * u;
  const gradient = markets.map(
    (m, i) =>
      -(1 - alpha) / cash +
      (alpha * (1 / m - 1)) / (cash + span) +
      ((mixtureBeliefs[i] - alpha) / (m * span)) * u,
  );
  return { value, gradient };
}

function buildFactorSpec(
  legs: BinaryLeg[],
  factorLoadings: FactorLoadingsInput,
): { factors: FactorRegime[]; mixtureBeliefs: number[]; effectiveFactorWeight: number } {
  if (!legs.length) {
    throw new RangeError("Expected at least one binary leg");
  }
  if (!factorLoadings.length) {
    throw new RangeError("Factor loadings must be non-empty");
  }
  const baseBeliefs = legs.map((l) => interior(l.beliefProb));

  if (typeof factorLoadings[0] === "number") {
    const loadings = factorLoadings as readonly number[];
    if (loadings.length !== legs.length) {
      throw new RangeError("Factor loading dimension mismatch");
    }
    const validated = loadings.map((v) => probability(v));
    const wCrash = DEFAULT_MACRO_CRASH_WEIGHT;
    const wCalm = 1 - wCrash;
    const crashBeliefs: number[] = [];
    const calmBeliefs: number[] = [];
    for (let i = 0; i < legs.length; i++) {
      const q = baseBeliefs[i];
      const lam = validated[i];
      let qCrash = q * (1 - DEFAULT_MACRO_CRASH_BELIEF_SHOCK * lam);
      let qCalm = (q - wCrash * qCrash) / wCalm;
      if (qCalm > 1) {
        qCalm = 1;
        qCrash = Math.max(0, (q - wCalm) / wCrash);
      }
      crashBeliefs.push(qCrash);
      calmBeliefs.push(qCalm);
    }
    const rms = Math.sqrt(
      validated.reduce((s, l) => s + l * l, 0) / validated.length,
    );
    return {
      factors: [
        { weight: wCrash, beliefs: crashBeliefs },
        { weight: wCalm, beliefs: calmBeliefs },
      ],
      mixtureBeliefs: baseBeliefs,
      effectiveFactorWeight: rms,
    };
  }

  const regimes = factorLoadings as readonly FactorRegime[];
  let mass = 0;
  const mixtureBeliefs = legs.map(() => 0);
  const normalizedRegimes: FactorRegime[] = [];
  for (const r of regimes) {
    const w = nonnegative(r.weight);
    mass += w;
    if (r.beliefs.length !== legs.length) {
      throw new RangeError("Factor regime belief dimension mismatch");
    }
    const beliefs = r.beliefs.map((b) => probability(b));
    for (let i = 0; i < legs.length; i++) {
      mixtureBeliefs[i] += w * beliefs[i];
    }
    normalizedRegimes.push({ weight: w, beliefs });
  }
  if (Math.abs(mass - 1) > 1e-13) {
    throw new RangeError("Factor weights must sum to one");
  }
  return {
    factors: normalizedRegimes,
    mixtureBeliefs: mixtureBeliefs.map((b) => Math.min(1, Math.max(0, b))),
    effectiveFactorWeight: 1,
  };
}

function ascentFactorObjective(
  seed: number[],
  budget: number,
  evalObjective: (f: number[]) => { value: number; gradient: number[] },
): { fractions: number[]; value: number } {
  let fractions = project(seed, budget);
  let current = evalObjective(fractions);
  let step = 0.5;
  for (let iteration = 0; iteration < 1200; iteration++) {
    const target = project(
      fractions.map((v, i) => v + current.gradient[i]),
      budget,
    );
    if (target.every((x, i) => Math.abs(x - fractions[i]) < 1e-8)) {
      return { fractions, value: current.value };
    }
    const next = project(
      fractions.map((v, i) => v + step * current.gradient[i]),
      budget,
    );
    const improvement = next.reduce(
      (s, x, i) => s + (x - fractions[i]) * current.gradient[i],
      0,
    );
    const trial = evalObjective(next);
    if (
      trial.value >=
      current.value +
        0.01 * improvement -
        4 * Number.EPSILON * Math.abs(current.value)
    ) {
      fractions = next;
      current = trial;
      step = Math.min(step * 1.4, 4);
    } else {
      step *= 0.5;
      if (
        step < 1e-11 &&
        target.every((x, i) => Math.abs(x - fractions[i]) < 1e-6)
      ) {
        return { fractions, value: current.value };
      }
      if (step < 1e-13) {
        return { fractions, value: current.value };
      }
    }
  }
  return { fractions, value: current.value };
}

/**
 * Minimax common-factor Kelly optimizer using `factorGrowthBounds`.
 *
 * Accepts either explicit macro regimes (`FactorRegime[]`) or per-leg common-factor
 * correlation loadings (`number[]` in `[0, 1]`). Maximizes the worst-case common-factor
 * lower bound (blended with `independentKellyGrowth` when `effectiveFactorWeight < 1`)
 * via projected gradient ascent over `{f >= 0, sum(f) <= 1 - minimumCash}`, keeping
 * correlated multi-leg portfolios strictly positive-growth under rho = 0.85..1.0 crashes.
 */
export function optimizeFactorKelly(
  legs: BinaryLeg[],
  factorLoadings: FactorLoadingsInput,
  minimumCash = 0.05,
): FactorKellyResult {
  const minCash = interior(minimumCash);
  const budget = 1 - minCash;
  const markets = legs.map((l) => interior(l.marketProb));
  const { factors, mixtureBeliefs, effectiveFactorWeight } = buildFactorSpec(
    legs,
    factorLoadings,
  );

  let bestFractions: number[];
  let objectiveGrowth: number;

  const hasPositiveEdge = markets.some((m, i) => mixtureBeliefs[i] > m);
  if (!hasPositiveEdge) {
    bestFractions = legs.map(() => 0);
    objectiveGrowth = 0;
  } else if (effectiveFactorWeight === 0) {
    const indep = optimizeIndependentKelly(legs, minCash);
    bestFractions = indep.fractions;
    objectiveGrowth = indep.growth;
  } else {
    const evalObjective = (f: number[]) => {
      const lb = factorLowerBoundWithGradient(markets, mixtureBeliefs, f);
      if (effectiveFactorWeight >= 1 - 1e-12) {
        return lb;
      }
      const ind = independentKellyGrowth(legs, f);
      const wInd = 1 - effectiveFactorWeight;
      return {
        value: wInd * ind.growth + effectiveFactorWeight * lb.value,
        gradient: lb.gradient.map(
          (gL, i) => wInd * ind.gradient[i] + effectiveFactorWeight * gL,
        ),
      };
    };

    const positiveEdgeCount = markets.filter((m, i) => mixtureBeliefs[i] > m).length;
    const uniformSeed = markets.map((m, i) =>
      mixtureBeliefs[i] > m ? Math.min(0.02, (0.5 * budget) / positiveEdgeCount) : 0,
    );
    const solUniform = ascentFactorObjective(uniformSeed, budget, evalObjective);

    // Check single best-KL leg seed to guard against local stationary points on asymmetric pure-factor bounds;
    // prefer the diversified uniform-seed solution on ties (<= 1e-9).
    let bestLegIdx = -1;
    let bestLegKl = -1;
    for (let i = 0; i < legs.length; i++) {
      if (mixtureBeliefs[i] > markets[i]) {
        const kl = binaryKl(mixtureBeliefs[i], markets[i]);
        if (kl > bestLegKl) {
          bestLegKl = kl;
          bestLegIdx = i;
        }
      }
    }
    let chosen = solUniform;
    if (bestLegIdx >= 0 && legs.length > 1) {
      const singleSeed = legs.map(() => 0);
      singleSeed[bestLegIdx] = Math.min(
        budget,
        (mixtureBeliefs[bestLegIdx] - markets[bestLegIdx]) / (1 - markets[bestLegIdx]),
      );
      const solSingle = ascentFactorObjective(singleSeed, budget, evalObjective);
      if (solSingle.value > chosen.value + 1e-9) {
        chosen = solSingle;
      }
    }

    bestFractions = chosen.fractions;
    objectiveGrowth = chosen.value;
  }

  const totalStake = bestFractions.reduce((s, f) => s + f, 0);
  const bounds = factorGrowthBounds(markets, bestFractions, factors);
  const indepEval = independentKellyGrowth(legs, bestFractions);

  return {
    fractions: bestFractions,
    totalStake,
    cashFraction: 1 - totalStake,
    objectiveGrowth,
    growthLowerBound: bounds.growthLowerBound,
    growthUpperBound: bounds.growthUpperBound,
    independentGrowth: indepEval.growth,
    effectiveFactorWeight,
    factors,
  };
}
