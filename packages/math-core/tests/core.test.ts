import { describe, expect, it } from "vitest";
import * as m from "../src/index.js";
import type { PhoenixPerpBook } from "../src/index.js";

describe("Gaussian pm-AMM", () => {
  it.each([1e-12, 1e-9, 0.1, 0.5, 0.99, 1 - 1e-9, 1 - 1e-12])(
    "round trips %s",
    (p) => {
      expect(Math.abs(m.Phi(m.invPhi(p)) - p)).toBeLessThan(1e-13);
      const { reserveYes: x, reserveNo: y } = m.reserves(p, 3);
      expect(y - x).toBeCloseTo(3 * m.invPhi(p), 13);
      expect(x * p + y * (1 - p)).toBeCloseTo(m.poolValue(p, 3), 13);
    },
  );
  it("keeps both swap fees outside reserves", () => {
    const p = 0.3,
      L = 20,
      qty = 2,
      a = m.quoteSwap(p, L, qty),
      b = m.quoteSwap(a.nextPrice, L, -qty);
    const before = m.reserves(p, L);
    expect(a.reserveYes - before.reserveYes).toBeCloseTo(a.curveUsdc - qty, 13);
    expect(a.reserveNo - before.reserveNo).toBeCloseTo(a.curveUsdc, 13);
    expect(a.traderCostUsdc + b.traderCostUsdc).toBeCloseTo(
      a.externalFeeUsdc + b.externalFeeUsdc,
      13,
    );
    expect(b.reserveYes).toBeCloseTo(before.reserveYes, 13);
    expect(m.frozenLvr(p, 0.7, L)).toBeGreaterThan(0);
    expect(m.dynamicLiquidity(L, 9, 10)).toBe(0);
  });
  it.each([NaN, Infinity, -Infinity])("rejects nonfinite input", (v) =>
    expect(() => m.Phi(v)).toThrow(),
  );
});
describe("single-maturity markets", () => {
  const grid = Array.from({ length: 31 }, (_, i) => i);
  it("bounds the digital using the martingale mean", () => {
    const s = m.solveBamot(grid, 5, [], 10, 0.6);
    expect(s.pMin).toBeCloseTo(0);
    expect(s.pMax).toBeCloseTo(0.5);
  });
  it("certifies inconsistent quotes", () => {
    expect(
      m.solveBamot(grid, 5, [{ payoff: grid, bid: 10, ask: 1 }], 10, 0.6)
        .infeasibilityCertificate,
    ).toBeDefined();
  });
  const leg = { held: 1, ask: 0.4, lot: 1, available: 4, feeBps: 200 };
  it("buys the minimum missing lots including fees", () => {
    const r = m.solveRangeWeld(1, 2, 2.5, leg, leg);
    expect(r.qtyYesLow).toBe(2);
    expect(r.payoutInside).toBe(6);
    expect(r.totalCostUsdc).toBeCloseTo(1.632);
  });
  it("names the uncovered outcome", () =>
    expect(
      m.solveRangeWeld(1, 2, 5, leg, { ...leg, available: 0 }).uncoveredOutcome,
    ).toBe("below"));
});
describe("projection and calibration", () => {
  const worlds = m.admissibleWorlds(
    3,
    (w) => w.reduce((a, b) => a + b, 0) === 1,
  );
  it("detects a pairwise-feasible but jointly infeasible price", () => {
    const r = m.projectLmsr([0.45, 0.45, 0.45], worlds, 1, 0);
    expect(r.minPayoff).toBeGreaterThan(0);
    expect(r.mu[0]).toBeCloseTo(1 / 3);
    expect(r.minPayoff).toBeCloseTo(r.divergence, 13);
    expect(
      m.projectLmsr([0.45, 0.45, 0.45], worlds, 1, 1).minPayoff,
    ).toBeLessThan(0);
  });
  it("inverts the one-parameter weighting curve", () =>
    expect(m.prelecDebias(Math.exp(-Math.sqrt(2)), 0.5)).toBeCloseTo(
      Math.exp(-2),
    ));
});
describe("sigmoid and executable exits", () => {
  const book: PhoenixPerpBook = {
    market: "fixture",
    symbol: "SOL-PERP",
    slot: 1,
    fetchedAtMs: 0,
    markPrice: 100,
    indexPrice: 100,
    fundingRateHourly: 0,
    maintenanceMarginRatio: 0.05,
    initialMarginRatio: 0.1,
    takerFeeBps: 10,
    freshness: "fresh",
    bids: [
      { price: 100, size: 2 },
      { price: 99, size: 10 },
    ],
    asks: [{ price: 101, size: 12 }],
  };
  it("preserves the settlement jump shortfall", () =>
    expect(m.terminalBadDebt(1, 5 / 0.8, 0.8, 0)).toBe(4));
  it("handles expiry without 0/0", () => {
    expect(() => m.structuralVariance(0.5, 0, 1, 0, 0, 0)).toThrow(/positive tau/);
    expect(() => m.structuralVariance(0, 0, 1, 0, 0, 0)).toThrow(/positive tau/);
    expect(m.structuralVariance(0, 0, 0, 0, 0, 0)).toBe(0);
    expect(m.martingaleLogitDrift(0.5, Number.MAX_VALUE)).toBe(0);
    expect(() => m.martingaleLogitDrift(0.4, Number.MAX_VALUE)).toThrow(RangeError);
    expect(m.slippageAtRisk([5, 2, 9], 0.6)).toBe(5);
  });
  it.each([0, 0.3, 0.5, 0.7, 1])(
    "stresses real book structure with retention %s",
    (r) => {
      const s = m.solveExitWidth(book, "long", 10, 100, 95, 0.05, [
        { depthRetention: r, adverseMarkShockPct: 0 },
      ]);
      if (r === 0) expect(s.recommendedReduceQty).toBeNull();
      else expect(s.scenarios[0].postHeadroomRatio).toBeCloseTo(0.05, 12);
    },
  );
  it("floors long liquidation and leaves headroom undefined on a solvent full close", () => {
    const stress = [{ depthRetention: 1, adverseMarkShockPct: 0 }];
    expect(m.solveExitWidth(book, "long", 1, 100, 500, 0, stress).naiveLiqPrice).toBe(0);
    const exit = m.solveExitWidth({ ...book, takerFeeBps: 0 }, "long", 1, 100, 0, 0, stress);
    expect(exit.scenarios[0]).toMatchObject({ requiredReduceQty: 1, survives: true, postHeadroomRatio: null });
  });
  it("empty depth cannot rescue a short", () =>
    expect(
      m.solveExitWidth({ ...book, asks: [] }, "short", 10, 100, 10, 0.1, [
        { depthRetention: 1, adverseMarkShockPct: 10 },
      ]).recommendedReduceQty,
    ).toBeNull());
});
describe("seawall", () => {
  const s = { timestampMs: 1, price: 11, confidence: 1 };
  it("separates touch, strict above, and possible crossing", () => {
    expect(m.evaluateProofOfClose(12, [s]).verdict).toBe("NO");
    expect(m.evaluateProofOfClose(10, [s]).verdict).toBe("INDETERMINATE");
    expect(m.evaluateProofOfClose(9, [s]).verdict).toBe("YES");
  });
  it("widens missing samples, preserving known disproof", () => {
    expect(m.evaluateProofOfClose(1, []).rhoLower).toBe(-Infinity);
    expect(
      m.evaluateProofOfClose(12, [s, { ...s, missing: true }]).verdict,
    ).toBe("NO");
    expect(m.evaluateProofOfClose(9, [{ ...s, missing: true }]).rhoUpper).toBe(
      Infinity,
    );
  });
  it("accepts fractional prices and rejects nonfinite radii", () => {
    expect(m.evaluateProofOfClose(1, [{ ...s, price: 0.5 }]).rhoLower).toBe(-1.5);
    expect(() =>
      m.evaluateProofOfClose(1, [{ ...s, confidence: Infinity }]),
    ).toThrow();
  });
  it("updates after decay and audits inventory penalty", () => {
    expect(m.hawkesIntensity(3, 1, 2, 1, Math.log(2), 1)).toBeCloseTo(4);
    expect(m.feysAudit(0.5, 1, 4, 0).aligned).toBe(true);
  });
});
describe("Kelly", () => {
  it("recovers the single-leg Kelly fraction", () => {
    const r = m.optimizeIndependentKelly(
      [{ marketProb: 0.5, beliefProb: 0.55 }],
      0.2,
    );
    expect(r.fractions[0]).toBeCloseTo(0.1, 7);
    expect(r.growth).toBeCloseTo(m.binaryKl(0.55, 0.5), 12);
  });
  it("computes the directional break-even threshold", () => {
    const result = m.binaryRuinShield(0.5, 0.6);
    const p = result.breakEvenBelief!;
    expect(p * Math.log(1.2) + (1 - p) * Math.log(0.8)).toBeCloseTo(0, 15);
    expect(() => m.binaryKl(0.5, NaN)).toThrow();
  });
});

it("computes slot-clock loss with the renewal rate, not just severity", () => {
  const noFee = m.compareSlotLvr(0.001, 0, 1, 10);
  expect(noFee.solana400msBpsPerDay).toBeCloseTo(43.2, 11);
  expect(noFee.ethereum12sBpsPerDay).toBeCloseTo(43.2, 11);
  const fee = m.compareSlotLvr(0.001, 0.001, 1, 10);
  expect(fee.solana400msBpsPerDay).toBeLessThan(fee.ethereum12sBpsPerDay);
});
it("sums lower-order shares before normalizing the parlay book", () => {
  const quotes = m.lopmmQuote(
    2,
    [
      { legs: [0], shares: [0, Math.log(2)] },
      { legs: [0, 1], shares: [0, 0, 0, Math.log(3)] },
    ],
    1,
  );
  expect(quotes[3]).toBeCloseTo(0.6, 14);
  expect(quotes.reduce((s, v) => s + v, 0)).toBeCloseTo(1);
});

it("compares the HJB pointwise optimum with a dense reward scan", () => {
  const variance = 0.04,
    lambda = 1,
    nu = 0.3,
    alpha = 25;
  const reward = (f: number) =>
    nu * f * Math.exp(-alpha * f) -
    variance / 8 / (1 + Math.sqrt((2 * lambda) / variance) * f);
  const f = m.optimalFee(variance, lambda, nu, alpha, 0.2);
  for (let i = 0; i <= 2000; i++)
    expect(reward(f)).toBeGreaterThanOrEqual(reward(i / 10000) - 1e-14);
  expect(m.optimalFee(variance, lambda, nu, alpha, 0.001)).toBe(0.001);
});
it("updates a supported joint belief without inventing impossible worlds", () => {
  const r = m.propagateBelief(
    [
      [0, 0],
      [1, 1],
    ],
    [0.7, 0.3],
    1,
    0.8,
  );
  expect(r.marginals).toEqual([0.8, 0.8]);
  expect(() => m.propagateBelief([[0, 0]], [1], 0, 0.8)).toThrow();
});
it("bounds growth under fully correlated binary outcomes", () => {
  const r = m.factorGrowthBounds(
    [0.5, 0.5],
    [0.1, 0.1],
    [{ weight: 1, beliefs: [0.6, 0.6] }],
  );
  const exact = 0.6 * Math.log(1.2) + 0.4 * Math.log(0.8);
  expect(r.growthLowerBound).toBeCloseTo(exact, 13);
  expect(r.growthUpperBound).toBeGreaterThan(exact);
});
it("normalizes tiny observation likelihoods without underflow", () => {
  expect(
    m.particleToxicity([
      { toxic: true, priorWeight: 1, logLikelihood: -1000 },
      { toxic: false, priorWeight: 1, logLikelihood: -1000 },
    ]),
  ).toBe(0.5);
  expect(m.wonhamCoefficients(1, 0.5, 0.3, 0, 1, 0.1)).toEqual({
    transitionDrift: -0.3,
    innovationGain: 0,
  });
});

it("separates feasible ladder slack from inconsistent triple marginals", () => {
  const ladder = { relation: "threshold_ladder" as const, legs: [0, 1] };
  expect(m.constraintCoboundary([0.8, 0.3], [ladder]).energy).toBe(0);
  expect(m.constraintCoboundary([0.3, 0.8], [ladder]).energy).toBeCloseTo(0.25);
  const r = m.constraintCoboundary(
    [0.8, 0.8, 0.8],
    [
      {
        relation: "borromean_3way",
        legs: [0, 1, 2],
        forbiddenPatterns: [[1, 1, 1]],
      },
    ],
  );
  expect(r.energy).toBeCloseTo(0.16);
  expect(r.worlds.length).toBe(7);
  for (const [i, j] of [
    [0, 1],
    [1, 2],
    [2, 0],
  ])
    expect(new Set(r.worlds.map((w) => 2 * w[i] + w[j])).size).toBe(4);
});

it("keeps the online and queue ADL budgets collectible", () => {
  const { queue, online } = m.compareAdlRound(
    [1, 1],
    1,
    [0.5, 0.5],
    [1, 0],
    0.1,
  );
  expect(queue).toEqual([1, 0]);
  expect(online[0]).toBeCloseTo(0.45);
  expect(online[1]).toBeCloseTo(0.55);
  expect(() => m.compareAdlRound([0], 1, [0], [0], 1)).toThrow();
});
it("recovers the analytic backward Riccati solution for constant unbalanced flow", () => {
  const tiers = [
    { side: 1 as const, lot: 1, h1: 1, h2: 0, intensity: () => 1 },
  ];
  const result = m.riccatiSkew(tiers, 2, 1, 0, 1e-10);
  expect(result.a).toBeCloseTo(4);
  expect(result.b).toBeCloseTo(4);
  expect(m.classifyFlow(0.1, true, 0.3, 0.8)).toBe("settlement_alert");
});

it("integrates growth and marginal growth at 99% investment", () => {
  for (const fractions of [[0.99], [0.66, 0.22, 0.11]]) {
    const legs = fractions.map((_, i) => ({
      marketProb: [0.5, 0.08, 0.7][i], beliefProb: [0.995, 0.3, 0.6][i],
    }));
    const gradient = fractions.map(() => 0);
    let growth = 0;
    for (let mask = 0; mask < 2 ** legs.length; mask++) {
      let mass = 1;
      const returns = legs.map(({ marketProb, beliefProb }, i) => {
        const win = (mask >> i) & 1;
        mass *= win ? beliefProb : 1 - beliefProb;
        return win / marketProb - 1;
      });
      const wealth = fractions.reduce((w, f, i) => w + f * returns[i], 1);
      growth += mass * Math.log(wealth);
      returns.forEach((v, i) => gradient[i] += mass * v / wealth);
    }
    const result = m.independentKellyGrowth(legs, fractions);
    expect(Math.abs(result.growth - growth)).toBeLessThan(1e-10);
    gradient.forEach((v, i) => expect(Math.abs(result.gradient[i] - v)).toBeLessThan(1e-10));
  }
});

it("gates LMSR trades on the least profitable world after fees", () => {
  const worlds = [[0, 1], [1, 0]];
  const prices = [0.6, 0.7];
  const base = m.projectLmsr(prices, worlds, 1, 0);
  const fee = base.grossBregmanEdgeUsd / 2;
  const r = m.projectLmsr(prices, worlds, 1, fee);
  const cost = prices.reduce((s, p, i) => s + Math.log1p(p * Math.expm1(r.deltaQ[i])), 0);
  const payoffs = worlds.map(w => r.trades.reduce((s, t) => s + t.signedQty * w[t.leg], -cost - fee));
  expect(Math.min(...payoffs)).toBeGreaterThan(0);
  expect(r.netProfitUsd).toBeCloseTo(Math.min(...payoffs), 13);
  expect(r.bregmanProfitUsd).toBe(r.netProfitUsd);
  for (const fees of [base.minPayoffAcrossStates, base.grossBregmanEdgeUsd + 1]) {
    const eaten = m.projectLmsr(prices, worlds, 1, fees);
    expect(eaten.netProfitUsd).toBeLessThanOrEqual(0);
    expect(eaten.trades).toEqual([]);
    expect(eaten.feeEaten).toBe(true);
  }
});

it.each([1, -1])("separates completed spot conversion from an unfilled jump (%i)", sign => {
  const entry = 0.25, qty = sign * 16, collateral = 2;
  const settlement = sign > 0 ? 0 : 1;
  const position = { collateral, signedQty: qty, entry, settlement } as const;
  const adl = { capacities: [1, 2], previous: [0, 0], subgradient: [0, 0], eta: 1 };
  const jump = m.jumpBeforeFill(position, adl);
  const loss = Math.abs(qty) * (sign > 0 ? entry : 1 - entry) - collateral;
  expect(jump.uncoveredEndpointShortfall).toBe(loss);
  expect(jump.sigmoidTerminalBadDebt).toBe(loss);
  expect(jump.uncollectibleDebtUsd).toBe(Math.max(0, loss - 3));
  expect(jump.onlineLearningHaircutsUsd.reduce((a, b) => a+b)).toBeCloseTo(Math.min(3, loss), 13);
  expect(jump.naiveQueueHaircutsUsd).toEqual([1, Math.min(loss - 1, 2)]);
  const spot = m.postGlidepathExpiryResolution(position);
  expect(spot.sigmoidTerminalBadDebt).toBe(0);
  expect(spot.steps[0].sigmoidLeverageCap).toBe(1);
  expect(spot.steps[0].sigmoidSpotFraction).toBe(1);
  expect(spot.scenarioName).toBe("Stress Replay Scenario");
});

it("does not recommend a loose projection solely because divergence exceeds fees", () => {
  const r = m.projectLmsr([0.3, 0.8], [[0, 1], [1, 0]], 1, 0.001, 10);
  expect(r.grossBregmanEdgeUsd).toBeGreaterThan(0.001);
  expect(r.netProfitUsd).toBeLessThan(0);
  expect(r.trades).toEqual([]);
});
