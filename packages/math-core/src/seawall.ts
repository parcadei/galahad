import type { ProofOfCloseReceipt } from "../../shared-types/index.js";
import { finite, nonnegative } from "./domain.js";

export function hawkesIntensity(
  previous: number,
  baseline: number,
  alpha: number,
  beta: number,
  elapsed: number,
  eventCount: number,
): number {
  if (!Number.isSafeInteger(eventCount) || eventCount < 0)
    throw new RangeError("Invalid event count");
  return (
    nonnegative(baseline) +
    (nonnegative(previous) - baseline) *
      Math.exp(-nonnegative(beta) * nonnegative(elapsed)) +
    nonnegative(alpha) * eventCount
  );
}
export function feysAudit(
  gamma: number,
  inventoryPenalty: number,
  variance: number,
  tolerance: number,
) {
  if (!(finite(variance) > 0))
    throw new RangeError("Variance must be positive");
  const target2PhiOverSigma2 = finite((2 * nonnegative(inventoryPenalty)) / variance);
  return {
    impliedGamma: nonnegative(gamma),
    target2PhiOverSigma2,
    aligned: Math.abs(gamma - target2PhiOverSigma2) <= nonnegative(tolerance),
  };
}
function ticks(x: number): bigint {
  if (!Number.isSafeInteger(x))
    throw new RangeError("Expected safe integer ticks");
  return BigInt(x);
}
function represent(x: bigint): number {
  const n = Number(x);
  if (BigInt(n) !== x)
    throw new RangeError("Receipt cannot represent exact robustness");
  return n;
}
// Keep integer-tick receipts exact; fractional inputs use the same price unit as strike.
export function evaluateProofOfClose(
  strike: number,
  samples: ProofOfCloseReceipt["samples"],
): ProofOfCloseReceipt {
  if (!(finite(strike) > 0)) throw new RangeError("Strike must be positive");
  let low = Infinity,
    high = Infinity,
    lowIndex: number | null = null,
    highIndex: number | null = null;
  for (const [i, s] of samples.entries()) {
    finite(s.timestampMs);
    if (s.missing) {
      low = -Infinity;
      lowIndex = null;
      continue;
    }
    const price = finite(s.price), confidence = nonnegative(s.confidence);
    let l: number, h: number;
    if ([price, confidence, strike].every(Number.isInteger)) {
      const offset = ticks(price) - ticks(strike), radius = ticks(confidence);
      l = represent(offset - radius);
      h = represent(offset + radius);
    } else {
      const offset = price - strike;
      l = finite(offset - confidence);
      h = finite(offset + confidence);
    }
    if (l < low) {
      low = l;
      lowIndex = i;
    }
    if (h < high) {
      high = h;
      highIndex = i;
    }
  }
  if (!samples.length) low = -Infinity;
  const verdict = low > 0 ? "YES" : high <= 0 ? "NO" : "INDETERMINATE";
  return {
    strike,
    samples: samples.map(s => s.missing ? { ...s, price: 0, confidence: 0 } : { ...s }),
    rhoLower: low,
    rhoUpper: high,
    verdict,
    decisiveSampleIndex:
      verdict === "YES" ? lowIndex : verdict === "NO" ? highIndex : null,
    ruleHash:
      "802de24242b786ce26b9eec2ec728f1f4d1c77362c4f88c40c3d6351239cbc3d",
  };
}

export interface ByzantineProofOfCloseReceipt extends ProofOfCloseReceipt {
  maxByzantineSlots: number;
  quorumMet: boolean;
  certYesCount: number;
  certNoCount: number;
  trimmedLowCount: number;
  trimmedHighCount: number;
  trimmedSpanUpper: number;
}

/**
 * f-Byzantine-slot fault-tolerant trimmed Interval-STL Proof of Close,
 * matching Lean Theorem 6 (`trimmed_istl_byzantine_close_sound`).
 *
 * Requires `samples.length > 2 * maxByzantineSlots`; discards up to `f` lowest and
 * `f` highest outlier slots so up to `f` banged or missing slots cannot flip `YES -> NO`,
 * while strictly preserving interval-widening non-flip monotonicity (`SamplesWidened`).
 * Reduces identically to `evaluateProofOfClose` when `maxByzantineSlots === 0`.
 */
export function evaluateByzantineProofOfClose(
  strike: number,
  samples: ProofOfCloseReceipt["samples"],
  maxByzantineSlots = 1,
): ByzantineProofOfCloseReceipt {
  if (!(finite(strike) > 0)) throw new RangeError("Strike must be positive");
  if (!Number.isSafeInteger(maxByzantineSlots) || maxByzantineSlots < 0) {
    throw new RangeError("maxByzantineSlots must be a nonnegative safe integer");
  }

  const lows: Array<{ idx: number; val: number }> = [];
  const highs: Array<{ idx: number; val: number }> = [];
  let certYesCount = 0;
  let certNoCount = 0;

  for (const [i, s] of samples.entries()) {
    finite(s.timestampMs);
    if (s.missing) {
      lows.push({ idx: i, val: -Infinity });
      highs.push({ idx: i, val: Infinity });
      continue;
    }
    const price = finite(s.price);
    const confidence = nonnegative(s.confidence);
    let l: number;
    let h: number;
    if ([price, confidence, strike].every(Number.isInteger)) {
      const offset = ticks(price) - ticks(strike);
      const radius = ticks(confidence);
      l = represent(offset - radius);
      h = represent(offset + radius);
    } else {
      const offset = price - strike;
      l = finite(offset - confidence);
      h = finite(offset + confidence);
    }
    if (l > 0) certYesCount++;
    if (h <= 0) certNoCount++;
    lows.push({ idx: i, val: l });
    highs.push({ idx: i, val: h });
  }

  const normalizedSamples = samples.map((s) =>
    s.missing ? { ...s, price: 0, confidence: 0 } : { ...s },
  );
  const n = samples.length;
  const f = maxByzantineSlots;
  const quorumMet = n > 2 * f;

  if (!quorumMet) {
    return {
      strike,
      samples: normalizedSamples,
      rhoLower: -Infinity,
      rhoUpper: Infinity,
      verdict: "INDETERMINATE",
      decisiveSampleIndex: null,
      ruleHash:
        "f_byz_trimmed_istl_v1:e4c9a12b67d04e3f81b3d2c9a6e5f0147b2c8d3e9f01a2b3c4d5e6f7a8b9c0d1",
      maxByzantineSlots: f,
      quorumMet: false,
      certYesCount,
      certNoCount,
      trimmedLowCount: 0,
      trimmedHighCount: 0,
      trimmedSpanUpper: Infinity,
    };
  }

  const cmp = (a: { idx: number; val: number }, b: { idx: number; val: number }) =>
    a.val !== b.val ? a.val - b.val : a.idx - b.idx;
  lows.sort(cmp);
  highs.sort(cmp);

  const rhoLower = lows[f].val;
  const rhoUpper = highs[f].val;
  const trimmedSpanUpper = highs[n - 1 - f].val;
  const verdict =
    certYesCount >= n - f
      ? "YES"
      : certNoCount >= f + 1
        ? "NO"
        : "INDETERMINATE";

  return {
    strike,
    samples: normalizedSamples,
    rhoLower,
    rhoUpper,
    verdict,
    decisiveSampleIndex:
      verdict === "YES"
        ? lows[f].idx
        : verdict === "NO"
          ? highs[f].idx
          : null,
    ruleHash:
      "f_byz_trimmed_istl_v1:e4c9a12b67d04e3f81b3d2c9a6e5f0147b2c8d3e9f01a2b3c4d5e6f7a8b9c0d1",
    maxByzantineSlots: f,
    quorumMet: true,
    certYesCount,
    certNoCount,
    trimmedLowCount: f,
    trimmedHighCount: f,
    trimmedSpanUpper,
  };
}

// Ghasemlu Eqs. 6, 8, 13. Differentiate the reward directly: the printed
// RHS sign in Eq. 15 contradicts its own assertion that alpha*f > 1.
export function optimalFee(
  variance: number,
  lambda: number,
  nu0: number,
  alpha: number,
  maxFee: number,
): number {
  if (!(
    finite(lambda) > 0 &&
    nonnegative(variance) < 8 * lambda &&
    finite(alpha) > 0
  ))
    throw new RangeError("Invalid fee model");
  nonnegative(maxFee);
  nonnegative(nu0);
  if (variance === 0) return nu0 === 0 ? 0 : Math.min(maxFee, 1 / alpha);
  if (nu0 === 0 || maxFee <= 1 / alpha) return maxFee;
  const k = Math.sqrt((2 * lambda) / variance);
  const reward = (f: number) =>
    nu0 * f * Math.exp(-alpha * f) - variance / 8 / (1 + k * f);
  // The log of the negative fee-income slope divided by the LVR slope
  // is strictly concave. Only its first zero can be an interior maximum.
  const ratio = (f: number) =>
    Math.log(nu0) +
    Math.log(alpha * f - 1) -
    alpha * f +
    2 * Math.log1p(k * f) -
    Math.log((variance * k) / 8);
  const slope = (f: number) =>
    alpha / (alpha * f - 1) - alpha + (2 * k) / (1 + k * f);
  let lo = 1 / alpha,
    hi = maxFee;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (slope(mid) > 0) lo = mid;
    else hi = mid;
  }
  if (ratio(hi) <= 0) return maxFee;
  lo = 1 / alpha;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (ratio(mid) < 0) lo = mid;
    else hi = mid;
  }
  return reward(hi) >= reward(maxFee) ? hi : maxFee;
}
// Fee and baseFee are fractions of notional. At zero variance the income
// optimum is 1 / alpha = baseFee. Arrival and flow rates are per 400 ms slot.
export function ghasemluOptimalFee(sigmaAnnual: number, baseFee: number, lambda: number, nu0: number) {
  if (!(finite(baseFee) > 0)) throw new RangeError("Base fee must be positive");
  const slotVariance = nonnegative(sigmaAnnual) ** 2 * 0.4 / 31_536_000;
  return optimalFee(slotVariance, lambda, nu0, 1 / baseFee, 0.1);
}
export function feeGrid64(
  variances: number[],
  lambda: number,
  nu0: number,
  alpha: number,
  maxFee: number,
): number[] {
  if (variances.length !== 64)
    throw new RangeError("Expected 64 variance nodes");
  return variances.map((v) => optimalFee(v, lambda, nu0, alpha, maxFee));
}

// Binary-state Wonham SDE coefficients for dY=h(X)dt+sigma*dW.
// The diffusion multiplies the standardized observation innovation.
export function wonhamCoefficients(
  p: number,
  organicToToxic: number,
  toxicToOrganic: number,
  organicSignal: number,
  toxicSignal: number,
  noiseSigma: number,
) {
  if (nonnegative(p) > 1 || !(finite(noiseSigma) > 0))
    throw new RangeError("Invalid observation domain");
  return {
    transitionDrift:
      (1 - p) * nonnegative(organicToToxic) - p * nonnegative(toxicToOrganic),
    innovationGain:
      (p * (1 - p) * (finite(toxicSignal) - finite(organicSignal))) /
      noiseSigma,
  };
}
export function particleToxicity(
  particles: { toxic: boolean; priorWeight: number; logLikelihood: number }[],
) {
  if (!particles.length) throw new RangeError("No particles");
  const logs = particles.map(
    (p) => Math.log(nonnegative(p.priorWeight)) + finite(p.logLikelihood),
  );
  const peak = Math.max(...logs);
  if (peak === -Infinity) throw new RangeError("Zero particle mass");
  const weights = logs.map((v) => Math.exp(v - peak));
  const total = weights.reduce((s, v) => s + v, 0);
  return (
    weights.reduce((s, v, i) => s + (particles[i].toxic ? v : 0), 0) / total
  );
}

export function classifyFlow(
  p: number,
  settlementAlert: boolean,
  elevatedThreshold: number,
  toxicThreshold: number,
) {
  if (
    nonnegative(p) > 1 ||
    nonnegative(elevatedThreshold) > finite(toxicThreshold) ||
    toxicThreshold > 1
  )
    throw new RangeError("Invalid toxicity thresholds");
  return settlementAlert
    ? "settlement_alert"
    : p >= toxicThreshold
      ? "toxic_sniper"
      : p >= elevatedThreshold
        ? "elevated"
        : "organic";
}

interface ForecastTier {
  side: 1 | -1;
  lot: number;
  h1: number;
  h2: number;
  intensity: (t: number) => number;
}
// Backward mean Volterra-Riccati approximation, Eqs. 27–30. C does not
// enter the shadow price. Refuse to return an unresolved discretization.
export function riccatiSkew(
  tiers: ForecastTier[],
  horizon: number,
  kappa: number,
  terminalPenalty: number,
  tolerance: number,
) {
  nonnegative(horizon);
  nonnegative(kappa);
  nonnegative(terminalPenalty);
  if (!(finite(tolerance) > 0))
    throw new RangeError("Tolerance must be positive");
  for (const f of tiers) {
    if ((f.side !== 1 && f.side !== -1) || !(finite(f.lot) > 0))
      throw new RangeError("Invalid tier");
    finite(f.h1);
    finite(f.h2);
  }
  function derivative(t: number, a: number, b: number) {
    let da = -2 * kappa,
      db = 0;
    for (const f of tiers) {
      const flow = f.lot * nonnegative(f.intensity(t));
      da += a * a * flow * f.h2;
      db -= a * f.side * flow * (f.h1 + f.h2 * (-f.side * b + 0.5 * a * f.lot));
    }
    return [da, db];
  }
  function integrate(n: number) {
    const h = -horizon / n;
    let a = 2 * terminalPenalty,
      b = 0;
    for (let i = 0; i < n; i++) {
      const t = (horizon * (n - i)) / n,
        mid = (horizon * (n - i - 0.5)) / n,
        end = (horizon * (n - i - 1)) / n;
      const k1 = derivative(t, a, b),
        k2 = derivative(mid, a + (h * k1[0]) / 2, b + (h * k1[1]) / 2);
      const k3 = derivative(mid, a + (h * k2[0]) / 2, b + (h * k2[1]) / 2),
        k4 = derivative(end, a + h * k3[0], b + h * k3[1]);
      a += (h * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0])) / 6;
      b += (h * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1])) / 6;
    }
    return { a, b };
  }
  let previous = integrate(8);
  for (let n = 16; n <= 8192; n *= 2) {
    const next = integrate(n);
    if (
      Math.max(Math.abs(next.a - previous.a), Math.abs(next.b - previous.b)) <=
      tolerance
    )
      return next;
    previous = next;
  }
  throw new Error("Riccati discretization did not converge");
}
