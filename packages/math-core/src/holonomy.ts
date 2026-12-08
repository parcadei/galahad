import { finite, interior, nonnegative, probability } from "./domain.js";
import { binaryKl } from "./kelly.js";
import { logit } from "./sigmoid.js";

export function prelecDebias(p: number, gamma: number): number {
  if (!(finite(gamma) > 0)) throw new RangeError("Gamma must be positive");
  return Math.exp(-((-Math.log(probability(p))) ** (1 / gamma)));
}
export function admissibleWorlds(
  k: number,
  admissible: (world: number[]) => boolean,
): number[][] {
  if (!Number.isInteger(k) || k < 1 || k > 12)
    throw new RangeError("Expected 1..12 binary legs");
  const worlds: number[][] = [];
  for (let mask = 0; mask < 2 ** k; mask++) {
    const world = Array.from({ length: k }, (_, i) => (mask >> i) & 1);
    if (admissible(world)) worlds.push(world);
  }
  if (!worlds.length) throw new RangeError("No admissible worlds");
  return worlds;
}
// Independent binary LMSRs of common liquidity b. Return the actual iterate's
// world-wise profit and FW gap, not the optimum's guarantee for an unfinished iterate.
export function projectLmsr(
  prices: number[],
  worlds: number[][],
  liquidity: number,
  fees: number,
  tolerance = 1e-10,
) {
  const theta = prices.map((p) => logit(interior(p)));
  if (!worlds.length || !(finite(liquidity) > 0) || !(finite(tolerance) > 0))
    throw new RangeError("Invalid projection domain");
  nonnegative(fees);
  for (const w of worlds)
    if (w.length !== prices.length || w.some((v) => v !== 0 && v !== 1))
      throw new RangeError("Invalid world");
  const alpha = worlds.map(() => 1 / worlds.length);
  let mu = prices.map(
    (_, i) => worlds.reduce((s, w) => s + w[i], 0) / worlds.length,
  );
  if (mu.some((v) => v === 0 || v === 1))
    throw new RangeError("Forced coordinates require an infinite LMSR trade");
  for (let iteration = 0; iteration < 50000; iteration++) {
    const gradient = mu.map((v, i) => logit(v) - theta[i]);
    const score = (w: number[]) =>
      w.reduce((s, v, i) => s + v * gradient[i], 0);
    const scores = worlds.map(score);
    let toward = 0, away = alpha.findIndex(weight => weight > 0);
    for (let j = 0; j < worlds.length; j++) {
      if (scores[j] < scores[toward]) toward = j;
      if (alpha[j] > 0 && scores[j] > scores[away]) away = j;
    }
    const gap = liquidity * (score(mu) - scores[toward]);
    if (gap <= tolerance) {
      const deltaQ = gradient.map((g) => liquidity * g);
      const cost = mu.reduce(
        (s, v, i) => s + liquidity * (Math.log1p(-prices[i]) - Math.log1p(-v)),
        0,
      );
      const minPayoffAcrossStates = Math.min(
        ...worlds.map((w) => w.reduce((s, v, i) => s + v * deltaQ[i], 0) - cost),
      );
      const netProfitUsd = minPayoffAcrossStates - fees;
      const grossBregmanEdgeUsd =
        liquidity * mu.reduce((s, v, i) => s + binaryKl(v, prices[i]), 0);
      return {
        mu,
        deltaQ,
        gap,
        minPayoff: netProfitUsd,
        divergence: grossBregmanEdgeUsd,
        grossBregmanEdgeUsd,
        minPayoffAcrossStates,
        netProfitUsd,
        bregmanProfitUsd: netProfitUsd,
        feeEaten: fees > 0 && netProfitUsd <= 0 && minPayoffAcrossStates > 0,
        trades: netProfitUsd > 0
          ? deltaQ.flatMap((signedQty, leg) => signedQty === 0 ? [] : [{ leg, signedQty }])
          : [],
      };
    }
    // Pairwise FW transfers mass directly off the worst active vertex.
    const d = worlds[toward].map((v, i) => v - worlds[away][i]);
    const derivative = (step: number) => d.reduce((sum, v, i) => {
      if (v === 0) return sum;
      const p = Math.max(0, Math.min(1, mu[i] + step * v));
      return sum + v * (logit(p) - theta[i]);
    }, 0);
    let step = alpha[away];
    if (derivative(step) > 0) {
      let lo = 0, hi = step;
      for (let j = 0; j < 54; j++) {
        const mid = (lo + hi) / 2;
        if (derivative(mid) < 0) lo = mid;
        else hi = mid;
      }
      step = (lo + hi) / 2;
    }
    alpha[away] -= step;
    alpha[toward] += step;
    mu = mu.map((v, i) => v + step * d[i]);
  }
  throw new Error("FW gap exceeds tolerance");
}

// Eqs. 6–7 of LOPMM. A sparse block omitted by the caller has zero shares.
// The paper's quadratic bound is on loss under low-order flow, not quote time.
export function lopmmQuote(
  legCount: number,
  blocks: { legs: number[]; shares: number[] }[],
  liquidity: number,
) {
  if (!(finite(liquidity) > 0))
    throw new RangeError("Liquidity must be positive");
  const worlds = admissibleWorlds(legCount, () => true);
  for (const b of blocks) {
    if (
      !b.legs.length ||
      new Set(b.legs).size !== b.legs.length ||
      b.legs.some((i) => !Number.isInteger(i) || i < 0 || i >= legCount) ||
      b.shares.length !== 2 ** b.legs.length
    )
      throw new RangeError("Invalid parameter block");
    b.shares.forEach(finite);
  }
  const logits = worlds.map(
    (w) =>
      blocks.reduce(
        (s, b) =>
          s +
          b.shares[b.legs.reduce((mask, leg, j) => mask + (w[leg] << j), 0)],
        0,
      ) / liquidity,
  );
  const peak = Math.max(...logits),
    weights = logits.map((v) => Math.exp(v - peak));
  const total = weights.reduce((s, v) => s + v, 0);
  return weights.map((v) => v / total);
}

export type MarketConstraint =
  | {
      relation: "threshold_ladder" | "mutual_exclusion" | "partition";
      legs: number[];
    }
  | {
      relation: "borromean_3way";
      legs: [number, number, number];
      forbiddenPatterns: number[][];
    };

// An inequality cannot be represented by a homogeneous linear coboundary on
// prices alone. Lift each a·p <= b to a·p - b + slack = 0 with slack >= 0.
export function constraintCoboundary(
  prices: number[],
  constraints: MarketConstraint[],
) {
  prices.forEach(probability);
  const rules: { a: number[]; b: number; equality: boolean }[] = [];
  for (const c of constraints) {
    const legs = c.legs;
    if (
      legs.length < 2 ||
      new Set(legs).size !== legs.length ||
      legs.some((i) => !Number.isInteger(i) || i < 0 || i >= prices.length)
    )
      throw new RangeError("Invalid constraint scope");
    const row = () => prices.map(() => 0);
    if (c.relation === "threshold_ladder") {
      for (let j = 1; j < legs.length; j++) {
        const a = row();
        a[legs[j]] = 1;
        a[legs[j - 1]] = -1;
        rules.push({ a, b: 0, equality: false });
      }
    } else if (c.relation === "borromean_3way") {
      if (legs.length !== 3 || !c.forbiddenPatterns.length)
        throw new RangeError("Expected explicit triple relation");
      const forbidden = new Set(c.forbiddenPatterns.map(pattern => pattern.join("")));
      const simplex = ["110", "101", "011", "111"].every(key => forbidden.has(key));
      if (simplex) {
        const a = row();
        for (const i of legs) a[i] = 1;
        rules.push({ a, b: 1, equality: forbidden.has("000") });
      }
      for (const pattern of c.forbiddenPatterns) {
        if (pattern.length !== 3 || pattern.some((x) => x !== 0 && x !== 1))
          throw new RangeError("Invalid forbidden pattern");
        if (simplex && pattern.every(v => v === 0)) continue; // already the lower simplex facet
        const a = row();
        legs.forEach((i, j) => (a[i] = 2 * pattern[j] - 1));
        rules.push({
          a,
          b: pattern.reduce((s, v) => s + v, 0) - 1,
          equality: false,
        });
      }
    } else {
      const a = row();
      for (const i of legs) a[i] = 1;
      rules.push({ a, b: 1, equality: c.relation === "partition" });
    }
  }
  const value = (a: number[], p: number[]) =>
    a.reduce((s, v, i) => s + v * p[i], 0);
  const lifted = [...prices, 1];
  for (const r of rules)
    if (!r.equality) lifted.push(Math.max(0, r.b - value(r.a, prices)));
  let slack = prices.length + 1;
  const delta0 = rules.map((r) => {
    const row = lifted.map(() => 0);
    r.a.forEach((x, i) => (row[i] = x));
    row[prices.length] = -r.b;
    if (!r.equality) row[slack++] = 1;
    return row;
  });
  const energy = delta0.reduce((s, row) => s + value(row, lifted) ** 2, 0);
  const worlds = admissibleWorlds(prices.length, (w) =>
    rules.every((r) =>
      r.equality ? value(r.a, w) === r.b : value(r.a, w) <= r.b,
    ),
  );
  return { delta0, lifted, energy, worlds };
}
