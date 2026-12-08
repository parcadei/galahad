import type { BamotResult, RangeWeldResult } from "../../shared-types/index.js";
import { finite, nonnegative, probability } from "./domain.js";

const tol = 1e-11;
const dot = (a: number[], b: number[]) =>
  a.reduce((sum, x, i) => sum + x * b[i], 0);

// Max c'x, Ax <= b, x >= 0. The slack columns make A full row rank.
function revisedSimplex(A: number[][], b: number[], c: number[]) {
  const m = b.length,
    n = c.length,
    columns = n + 2 * m;
  const col = (i: number, j: number) =>
    j < n ? A[i][j] : j === n + i ? 1 : j === n + m + i ? -1 : 0;
  const basis = b.map((rhs, i) => n + i + (rhs < 0 ? m : 0));
  const inverse = b.map((rhs, i) =>
    b.map((_, j) => (i === j ? Math.sign(rhs) || 1 : 0)),
  );
  const direction = (j: number) =>
    inverse.map((row) => row.reduce((s, x, i) => s + x * col(i, j), 0));
  function pivot(i: number, j: number, d: number[]) {
    const row = inverse[i].map((x) => x / d[i]);
    for (let k = 0; k < m; k++)
      if (k !== i) {
        for (let h = 0; h < m; h++) inverse[k][h] -= d[k] * row[h];
      }
    inverse[i] = row;
    basis[i] = j;
  }
  function optimize(phaseOne: boolean, objective: number[]) {
    const cost = (j: number) =>
      phaseOne ? -(j >= n + m ? 1 : 0) : (objective[j] ?? 0);
    for (let iter = 0; iter < 10000; iter++) {
      const rhs = inverse.map((row) => dot(row, b));
      const dual = b.map((_, h) =>
        basis.reduce((s, j, i) => s + cost(j) * inverse[i][h], 0),
      );
      let j = 0;
      for (; j < (phaseOne ? columns : n + m); j++) {
        if (
          !basis.includes(j) &&
          cost(j) - dual.reduce((s, v, i) => s + v * col(i, j), 0) > tol
        )
          break;
      }
      if (j === (phaseOne ? columns : n + m))
        return { value: dot(dual, b), dual };
      const d = direction(j);
      let leaving = -1,
        ratio = Infinity;
      for (let i = 0; i < m; i++)
        if (d[i] > tol) {
          const r = Math.max(0, rhs[i]) / d[i];
          if (r < ratio || (r === ratio && basis[i] < basis[leaving])) {
            ratio = r;
            leaving = i;
          }
        }
      if (leaving < 0) throw new Error("Unbounded LP");
      pivot(leaving, j, d);
    }
    throw new Error("Simplex iteration limit");
  }
  const phase = optimize(true, c);
  if (phase.value < -tol) return { certificate: phase.dual } as const;
  for (let i = 0; i < m; i++)
    if (basis[i] >= n + m) {
      const j = b.findIndex(
        (_, h) => !basis.includes(n + h) && Math.abs(inverse[i][h]) > tol,
      );
      if (j < 0) throw new Error("Singular basis");
      pivot(i, n + j, direction(n + j));
    }
  return {
    upper: optimize(false, c),
    negativeLower: optimize(
      false,
      c.map((x) => -x),
    ),
  } as const;
}

export interface GridQuote {
  payoff: number[];
  bid: number;
  ask: number;
}
// One maturity: normalized terminal law, martingale mean, quoted payoff bounds.
// Certificate rows: +mass,-mass,+mean,-mean, then +payoff,-payoff per quote.
export function solveBamot(
  grid: number[],
  spot: number,
  quotes: GridQuote[],
  strike: number,
  livePrice: number,
): BamotResult & { dualQuotePositions: number[] } {
  const start = performance.now();
  probability(livePrice);
  finite(strike);
  finite(spot);
  if (
    grid.length !== 31 ||
    grid.some((s, i) => finite(s) < 0 || (i > 0 && s <= grid[i - 1]))
  )
    throw new RangeError("Expected 31 increasing grid prices");
  const A: number[][] = [],
    b: number[] = [];
  function band(row: number[], low: number, high: number) {
    A.push(
      row,
      row.map((x) => -x),
    );
    b.push(finite(high), -finite(low));
  }
  band(
    grid.map(() => 1),
    1,
    1,
  );
  band(grid, spot, spot);
  for (const q of quotes) {
    if (q.payoff.length !== grid.length)
      throw new RangeError("Payoff dimension mismatch");
    band(q.payoff.map(finite), q.bid, q.ask);
  }
  const lp = revisedSimplex(
    A,
    b,
    grid.map((x) => Number(x >= strike)),
  );
  const base = { strike, livePrice, solveMs: performance.now() - start };
  if (lp.certificate)
    return {
      ...base,
      feasible: false,
      pMin: 0,
      pMax: 0,
      wedgePp: 0,
      direction: "inside_no_arb",
      dualConstantLambda0: 0,
      dualSuperhedgeDelta: 0,
      dualQuotePositions: [],
      infeasibilityCertificate: lp.certificate,
    };
  const pMin = -lp.negativeLower.value,
    pMax = lp.upper.value,
    y = livePrice < pMin ? lp.negativeLower.dual.map(v => -v) : lp.upper.dual;
  return {
    ...base,
    feasible: true,
    pMin,
    pMax,
    wedgePp: 100 * Math.max(0, pMin - livePrice, livePrice - pMax),
    direction:
      livePrice < pMin
        ? "buy_yes_short_perp"
        : livePrice > pMax
          ? "buy_no_long_perp"
          : "inside_no_arb",
    dualConstantLambda0: y[0] - y[1],
    dualSuperhedgeDelta: y[2] - y[3],
    dualQuotePositions: quotes.map((_, i) => y[4 + 2 * i] - y[5 + 2 * i]),
  };
}

interface Leg {
  held: number;
  ask: number;
  lot: number;
  available: number;
  feeBps: number;
}
export function solveRangeWeld(
  strikeLow: number,
  strikeHigh: number,
  requestedFloor: number,
  yes: Leg,
  no: Leg,
): RangeWeldResult {
  if (finite(strikeLow) >= finite(strikeHigh))
    throw new RangeError("Strikes must increase");
  nonnegative(requestedFloor);
  for (const leg of [yes, no]) {
    nonnegative(leg.held);
    probability(leg.ask);
    probability(leg.feeBps / 10000);
    nonnegative(leg.available);
    if (!(finite(leg.lot) > 0)) throw new RangeError("Lot must be positive");
  }
  const need = (leg: Leg, held: number) =>
    Math.ceil(Math.max(0, requestedFloor - held) / leg.lot) * leg.lot;
  const unit = (leg: Leg) => leg.ask * (1 + leg.feeBps / 10000);
  const executable = (leg: Leg) =>
    Math.min(
      need(leg, leg.held),
      Math.floor(leg.available / leg.lot) * leg.lot,
    );
  const qtyYesLow = executable(yes),
    qtyNoHigh = executable(no);
  const payoutAbove = yes.held + qtyYesLow,
    payoutBelow = no.held + qtyNoHigh;
  const uncoveredOutcome =
    qtyYesLow < need(yes, yes.held)
      ? "above"
      : qtyNoHigh < need(no, no.held)
        ? "below"
        : undefined;
  const totalCostUsdc = uncoveredOutcome
    ? Infinity
    : qtyYesLow * unit(yes) + qtyNoHigh * unit(no);
  const separateLegsCost =
    need(yes, 0) > yes.available || need(no, 0) > no.available
      ? Infinity
      : need(yes, 0) * unit(yes) + need(no, 0) * unit(no);
  return {
    strikeLow,
    strikeHigh,
    requestedFloor,
    qtyYesLow,
    qtyNoHigh,
    totalCostUsdc: uncoveredOutcome ? 0 : finite(totalCostUsdc),
    payoutAbove,
    payoutBelow,
    payoutInside: payoutAbove + payoutBelow,
    feasible: !uncoveredOutcome,
    uncoveredOutcome,
    usdcAlternativeCost: Math.max(
      0,
      requestedFloor - Math.min(yes.held, no.held),
    ),
    separateLegsCost: Number.isFinite(separateLegsCost) ? separateLegsCost : 0,
    edgeVsSeparateUsdc: Number.isFinite(separateLegsCost) && Number.isFinite(totalCostUsdc)
      ? separateLegsCost - totalCostUsdc : 0,
  };
}
