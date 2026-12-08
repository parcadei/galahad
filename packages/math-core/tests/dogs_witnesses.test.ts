import { expect, it } from "vitest";
import * as m from "../src/index.js";

const exclusions = [[1,1,0], [1,0,1], [0,1,1], [1,1,1]];
const ladder = (w: number[]) => w.every((v, i) => i === 0 || v <= w[i - 1]);
const exclusive = (w: number[]) => w.reduce((sum, v) => sum + v, 0) <= 1;
const projections = [
  { name: "Borromean", prices: [.4,.4,.4], b: 1000, allowed: exclusive },
  { name: "exclusion", prices: [.6,.6], b: 2000, allowed: exclusive },
  { name: "two-way ladder", prices: [.4,.6], b: 2000, allowed: ladder },
  { name: "three-way ladder", prices: [.3,.5,.7], b: 2000, allowed: ladder },
  { name: "loop-160", prices: [.30,.50,.45], b: 2000, allowed: (w: number[]) => ladder(w) && w[1] === w[2] },
];
// Warm up V8 JIT before timing; under parallel CPU load, cold/jittered runs were observed at 6.08 ms.
m.projectLmsr([.4, .4, .4], m.admissibleWorlds(3, exclusive), 1000, 0);

it.each(projections)("certifies $name within 25 ms", ({prices, b, allowed}) => {
  const worlds = m.admissibleWorlds(prices.length, allowed);
  const start = performance.now();
  const result = m.projectLmsr(prices, worlds, b, 0);
  const elapsed = performance.now() - start;
  expect(elapsed).toBeLessThan(25);
  expect(result.gap).toBeLessThanOrEqual(1e-10);
  expect(result.minPayoffAcrossStates).toBeGreaterThan(0);
  expect(result.grossBregmanEdgeUsd - result.minPayoffAcrossStates).toBeCloseTo(result.gap, 10);
});
it.each([
  { prices: [.4,.4,.4], forbiddenPatterns: exclusions, energy: .04 },
  { prices: [.41,.55,.11], forbiddenPatterns: [...exclusions, [0,0,0]], energy: .0049 },
  { prices: [.2,.2,.2], forbiddenPatterns: [...exclusions, [0,0,0]], energy: .16 },
  { prices: [.2,.2,.2], forbiddenPatterns: exclusions, energy: 0 },
])("enforces the appropriate simplex facet at $prices", ({prices, forbiddenPatterns, energy}) => {
  const result = m.constraintCoboundary(prices, [{ relation: "borromean_3way", legs: [0,1,2], forbiddenPatterns }]);
  expect(result.energy).toBeCloseTo(energy, 14);
});

const grid = Array.from({length: 31}, (_, i) => i);
it("returns the active BAMOT subhedge when YES is cheap", () => {
  const result = m.solveBamot(grid, 20, [], 10, .1);
  expect(result.direction).toBe("buy_yes_short_perp");
  expect(result.dualSuperhedgeDelta).toBeCloseTo(1 / 21);
  expect(result.dualConstantLambda0 + 20 * result.dualSuperhedgeDelta).toBeCloseTo(result.pMin);
  expect(result.solveMs).toBeGreaterThan(0);
});
it("returns finite scalars with an infeasibility certificate", () => {
  const result = m.solveBamot(grid, 31, [], 10, .1);
  expect(result).toMatchObject({feasible: false, pMin: 0, pMax: 0, wedgePp: 0, dualSuperhedgeDelta: 0, dualConstantLambda0: 0});
  expect(Number.isFinite(result.solveMs)).toBe(true);
  expect(result.solveMs).toBeGreaterThanOrEqual(0);
  expect(result.infeasibilityCertificate?.every(Number.isFinite)).toBe(true);
});
it.each([0, 2])("does not report savings against unavailable separate legs (held %s)", held => {
  const leg = { held, ask: .6, lot: 1, feeBps: 0, available: 0 };
  expect(m.solveRangeWeld(1, 2, 2, leg, leg)).toMatchObject({
    feasible: held === 2, totalCostUsdc: 0, separateLegsCost: 0, edgeVsSeparateUsdc: 0,
  });
});
it.each([0,1] as const)("serializes finite settlement logits at %s", settlement => {
  const r = m.postGlidepathExpiryResolution({collateral: 1, signedQty: 1, entry: 1 - settlement, settlement});
  expect(r.steps.every(s => Number.isFinite(s.logitZ))).toBe(true);
  expect(r.steps[1].logitZ).toBe(m.logit(settlement ? 1 - 1e-9 : 1e-9));
});
it("keeps subnormal market odds in log space", () => {
  expect(m.binaryKl(.5, Number.MIN_VALUE)).toBeCloseTo(371.5268887801307, 11);
  const r = m.binaryRuinShield(Number.MIN_VALUE, .5);
  expect(r.breakEvenBelief).toBeCloseTo(Math.LN2 / -Math.log(Number.MIN_VALUE), 14);
  expect(Number.isFinite(r.klAtBreakEven)).toBe(true);
});
it("rejects derived liquidity, slot LVR and Feys overflow", () => {
  expect(() => m.dynamicLiquidity(Number.MAX_VALUE, 4, 0)).toThrow(RangeError);
  expect(() => m.compareSlotLvr(Number.MAX_VALUE, 0, 1, 1)).toThrow(RangeError);
  expect(() => m.feysAudit(1, 1, Number.MIN_VALUE, 0)).toThrow(RangeError);
});
it("distinguishes a sub-tick close from a confidence interval straddling strike", () => {
  const s = {timestampMs: 0, price: 100.0000004, confidence: 0};
  expect(m.evaluateProofOfClose(100, [s]).verdict).toBe("YES");
  expect(m.evaluateProofOfClose(100, [{...s, price: 100, confidence: 4e-7}]).verdict).toBe("INDETERMINATE");
  for (const strike of [0, -1]) expect(() => m.evaluateProofOfClose(strike, [s])).toThrow(RangeError);
  expect(() => m.evaluateProofOfClose(100, [{...s, confidence: -1}])).toThrow(RangeError);
  expect(m.evaluateProofOfClose(100, [{...s, missing: true, price: NaN, confidence: Infinity}]).samples)
    .toEqual([{timestampMs: 0, price: 0, confidence: 0, missing: true}]);
});
it.each([.6,.75,.9])("scales annual volatility %s to 400 ms before optimizing fees", sigma => {
  const fee = m.ghasemluOptimalFee(sigma, .003, 1, .003);
  expect(fee).toBe(m.optimalFee(sigma ** 2 * .4 / 31_536_000, 1, .003, 1 / .003, .1));
  expect(fee * 10000).toBeGreaterThanOrEqual(10);
  expect(fee * 10000).toBeLessThanOrEqual(150);
});
it("prices thin live mainnet pm-AMM curve exhaustion cleanly instead of throwing", () => {
  const buy = m.quoteSwap(0.3, 1.3946, 200, 200);
  expect(buy.poolExhausted).toBe(true);
  expect(buy.residualQty).toBeGreaterThan(180);
  expect(Number.isFinite(buy.traderCostUsdc)).toBe(true);
  expect(buy.nextPrice).toBeLessThan(1);
  expect(buy.nextPrice).toBeGreaterThan(0.999999);
  const sell = m.quoteSwap(0.3, 1.3946, -200, 200);
  expect(sell.poolExhausted).toBe(true);
  expect(sell.residualQty).toBeLessThan(-180);
  expect(Number.isFinite(sell.traderCostUsdc)).toBe(true);
  expect(sell.nextPrice).toBeGreaterThan(0);
  expect(sell.nextPrice).toBeLessThan(1e-6);
});
it("resolves compareSlotLvr cleanly at $PREDICT 200 bps fee on Solana 400ms slots", () => {
  const sigma = 0.8 / Math.sqrt(31_536_000);
  const lvr = m.compareSlotLvr(sigma, 0.02, 1000, 2000);
  expect(Number.isFinite(lvr.solana400msBpsPerDay)).toBe(true);
  expect(Number.isFinite(lvr.ethereum12sBpsPerDay)).toBe(true);
  expect(lvr.solana400msBpsPerDay).toBeGreaterThan(0);
  expect(lvr.ethereum12sBpsPerDay / lvr.solana400msBpsPerDay).toBeGreaterThan(5.0);
});
it("converges optimizeIndependentKelly on small-edge low-prob single and multi-leg bets", () => {
  const single = m.optimizeIndependentKelly([{ marketProb: 0.25, beliefProb: 0.26 }], 0.02);
  expect(single.fractions[0]).toBeCloseTo((0.26 - 0.25) / 0.75, 12);
  const multi = m.optimizeIndependentKelly(
    [{ marketProb: 0.25, beliefProb: 0.26 }, { marketProb: 0.30, beliefProb: 0.31 }],
    0.02,
  );
  expect(multi.fractions.every((f) => Number.isFinite(f) && f > 0)).toBe(true);
  expect(multi.growth).toBeGreaterThan(0);
});
