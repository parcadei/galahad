import { finite, interior, nonnegative, probability } from "./domain.js";

export function phi(x: number): number {
  return Math.exp(-0.5 * finite(x) * x) / Math.sqrt(2 * Math.PI);
}

// Regularized incomplete gamma Q(1/2,x²/2), evaluated on the small-tail side.
export function Phi(x: number): number {
  const a = 0.5 * finite(x) * x;
  if (a > 746) return x < 0 ? 0 : 1;
  const scale = (Math.exp(-a) * Math.abs(x)) / Math.sqrt(2 * Math.PI);
  if (a < 1.5) {
    let term = 1,
      sum = 1;
    for (let n = 1; n <= 64; n++) {
      term *= a / (n + 0.5);
      sum += term;
      if (term < Number.EPSILON * sum) break;
    }
    return 0.5 + Math.sign(x) * scale * sum;
  }
  let b = a + 0.5,
    c = 1e300,
    d = 1 / b,
    fraction = d;
  for (let n = 1; n <= 256; n++) {
    const coefficient = -n * (n - 0.5);
    b += 2;
    d = 1 / (b + coefficient * d);
    c = b + coefficient / c;
    fraction *= c * d;
    if (Math.abs(c * d - 1) <= Number.EPSILON) break;
  }
  const tail = 0.5 * scale * fraction;
  return x < 0 ? tail : 1 - tail;
}

function poly(x: number, coeffs: number[]): number {
  return coeffs.reduce((v, c) => v * x + c, 0);
}

export function invPhi(p: number): number {
  probability(p);
  if (p === 0 || p === 1) return p === 0 ? -Infinity : Infinity;
  const tail = Math.min(p, 1 - p);
  let x: number;
  if (tail < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(tail));
    x =
      poly(
        q,
        [
          -0.007784894002430293, -0.3223964580411365, -2.400758277161838,
          -2.549732539343734, 4.374664141464968, 2.938163982698783,
        ],
      ) /
      poly(
        q,
        [
          0.007784695709041462, 0.3224671290700398, 2.445134137142996,
          3.754408661907416, 1,
        ],
      );
  } else {
    const q = tail - 0.5,
      r = q * q;
    x =
      (q *
        poly(
          r,
          [
            -39.69683028665376, 220.9460984245205, -275.9285104469687,
            138.357751867269, -30.66479806614716, 2.506628277459239,
          ],
        )) /
      poly(
        r,
        [
          -54.47609879822406, 161.5858368580409, -155.6989798598866,
          66.80131188771972, -13.28068155288572, 1,
        ],
      );
  }
  for (let i = 0; i < 2; i++) {
    const correction = (Phi(x) - tail) / phi(x);
    x -= correction / (1 + 0.5 * x * correction);
  }
  return p > 0.5 ? -x : x;
}

export function dynamicLiquidity(
  initial: number,
  expiry: number,
  t: number,
): number {
  return finite(
    nonnegative(initial) * Math.sqrt(Math.max(finite(expiry) - finite(t), 0))
  );
}
export function poolValue(p: number, liquidity: number): number {
  nonnegative(liquidity);
  probability(p);
  return p === 0 || p === 1 ? 0 : liquidity * phi(invPhi(p));
}
export function reserves(p: number, liquidity: number) {
  const z = invPhi(interior(p)),
    v = poolValue(p, liquidity);
  return {
    reserveYes: v - liquidity * (1 - p) * z,
    reserveNo: v + liquidity * p * z,
  };
}
export function frozenLvr(p: number, q: number, liquidity: number): number {
  return (
    poolValue(p, liquidity) -
    liquidity * invPhi(interior(p)) * (q - p) -
    poolValue(q, liquidity)
  );
}

const SAFE_PMAMM_Z_BOUND = 7.8; // Phi(±7.8) stays strictly interior in FP64 (~3.1e-15 from 0/1)
const BETA_SPITZER = 0.5825971579390106; // -zeta(1/2) / sqrt(2*pi) (Siegmund-Spitzer Gaussian overshoot)

// Signed YES quantity; mint/burn complete sets at one USDC. Fee basis: absolute curve notional.
// When |nextZ| exceeds SAFE_PMAMM_Z_BOUND (e.g. thin live mainnet pools L = 1.3946),
// clamp the pm-AMM curve move at ±7.8 and price residual YES/NO contracts at the $1 complete-set ceiling.
export function quoteSwap(
  p: number,
  liquidity: number,
  yesQty: number,
  feeBps = 200,
) {
  if (!(nonnegative(liquidity) > 0))
    throw new RangeError("Pool has no liquidity");
  probability(feeBps / 10000);
  const z = invPhi(interior(p));
  const rawNextZ = z + finite(yesQty) / liquidity;
  const poolExhausted = Math.abs(rawNextZ) > SAFE_PMAMM_Z_BOUND;
  const clampedZ = poolExhausted
    ? Math.sign(rawNextZ) * SAFE_PMAMM_Z_BOUND
    : rawNextZ;
  const nextPrice = interior(Phi(clampedZ));
  const curveQty = poolExhausted ? liquidity * (clampedZ - z) : yesQty;
  const residualQty = poolExhausted ? yesQty - curveQty : 0;
  // Buying residual YES past upper curve exhaustion costs $1.00/contract (complete-set ceiling);
  // selling residual YES past lower curve exhaustion yields $0.00/contract (equivalent to buying NO at $1.00).
  const residualUsdc = residualQty > 0 ? residualQty : 0;
  const curveUsdc =
    liquidity * (phi(clampedZ) - phi(z) + clampedZ * nextPrice - z * p) +
    residualUsdc;
  const externalFeeUsdc = (Math.abs(curveUsdc) * feeBps) / 10000;
  return {
    nextPrice,
    curveUsdc,
    externalFeeUsdc,
    traderCostUsdc: curveUsdc + externalFeeUsdc,
    poolExhausted,
    residualQty,
    ...reserves(nextPrice, liquidity),
  };
}

// Nezlobin–Tassy Eq. 2.10. These overshoot moments depend on the normalized
// band; inserting their large-band limits here would not give an exact result.
export function deterministicSlotLoss(
  slotSeconds: number,
  sigmaPerRootSecond: number,
  band: number,
  ell: number,
  moments: { r1: number; o1: number; r2: number; o2: number },
) {
  if (!(finite(slotSeconds) > 0 && finite(sigmaPerRootSecond) > 0))
    throw new RangeError("Invalid clock or volatility");
  const sigmaB = sigmaPerRootSecond * Math.sqrt(slotSeconds);
  const rho = nonnegative(band) / sigmaB;
  const h1 = 1 / Math.sqrt(2),
    h2 = 1.4603545088095868 / Math.sqrt(Math.PI);
  const denom = rho + nonnegative(moments.r1) + nonnegative(moments.o1);
  if (!(denom > 0)) throw new RangeError("Degenerate overshoot denominator");
  return (
    (nonnegative(ell) *
      sigmaB ** 2 *
      (h2 +
        (h1 * (nonnegative(moments.r2) - nonnegative(moments.o2))) / denom)) /
    2
  );
}

// Eqs. 2.1–2.2: one regenerative cycle starts at the edge of the band.
// Solve the two Gaussian first-exit integral equations by Gauss-Legendre
// quadrature. Error is a refinement diagnostic, not a rigorous interval.
function firstExit(rho: number, n: number) {
  const nodes: number[] = [],
    weights: number[] = [];
  for (let i = 0; i < n; i++) {
    let x = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5)),
      derivative = 0;
    for (let it = 0; it < 12; it++) {
      let a = 1,
        b = x;
      for (let j = 2; j <= n; j++) {
        const c = ((2 * j - 1) * x * b - (j - 1) * a) / j;
        a = b;
        b = c;
      }
      derivative = (n * (x * b - a)) / (x * x - 1);
      const step = b / derivative;
      x -= step;
      if (Math.abs(step) < 2e-16) break;
    }
    nodes.push((rho * (1 + x)) / 2);
    weights.push(rho / ((1 - x * x) * derivative ** 2));
  }
  function overshoot(x: number) {
    return (1 + x * x) * Phi(-x) - x * phi(x);
  }
  const matrix = nodes.map((x, i) => [
    ...nodes.map((y, j) => Number(i === j) - weights[j] * phi(y - x)),
    1,
    overshoot(x) + overshoot(rho - x),
  ]);
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let j = i + 1; j < n; j++)
      if (Math.abs(matrix[j][i]) > Math.abs(matrix[pivot][i])) pivot = j;
    [matrix[i], matrix[pivot]] = [matrix[pivot], matrix[i]];
    if (Math.abs(matrix[i][i]) < 1e-14)
      throw new Error("Unresolved first-exit system");
    for (let j = i + 1; j < n; j++) {
      const a = matrix[j][i] / matrix[i][i];
      for (let h = i + 1; h < n + 2; h++) matrix[j][h] -= a * matrix[i][h];
    }
  }
  const sol = Array.from({ length: n }, () => [0, 0]);
  for (let i = n - 1; i >= 0; i--)
    for (let j = 0; j < 2; j++) {
      let v = matrix[i][n + j];
      for (let h = i + 1; h < n; h++) v -= matrix[i][h] * sol[h][j];
      sol[i][j] = v / matrix[i][i];
    }
  let length = 1,
    squaredDistance = overshoot(0) + overshoot(rho);
  for (let i = 0; i < n; i++) {
    length += weights[i] * phi(nodes[i]) * sol[i][0];
    squaredDistance += weights[i] * phi(nodes[i]) * sol[i][1];
  }
  return squaredDistance / length;
}
export function compareSlotLvr(
  sigmaPerRootSecond: number,
  logBand: number,
  ell: number,
  poolUsdc: number,
) {
  nonnegative(sigmaPerRootSecond);
  nonnegative(logBand);
  nonnegative(ell);
  if (!(finite(poolUsdc) > 0))
    throw new RangeError("Expected positive pool value");
  function daily(seconds: number) {
    if (sigmaPerRootSecond === 0) return 0;
    const rho = logBand / (sigmaPerRootSecond * Math.sqrt(seconds));
    // For rho >= 30, opposite-boundary Gaussian mass Phi(-30) < 1e-197 vanishes in FP64,
    // so the Wiener-Hopf / Spitzer limit (2*beta)/(rho + 2*beta) matches 256-node quadrature to ~2e-15.
    if (rho >= 30) {
      const value = (2 * BETA_SPITZER) / (rho + 2 * BETA_SPITZER);
      return finite(
        (1e4 * 86400 * ell * sigmaPerRootSecond ** 2 * value) / (2 * poolUsdc),
      );
    }
    let previous = firstExit(rho, 16);
    for (const nodes of [32, 64, 128, 256]) {
      const value = firstExit(rho, nodes);
      // A grid wider than the Gaussian kernel can give false agreement.
      if (
        (rho * Math.PI) / (2 * nodes) < 0.8 &&
        value > 0 &&
        Math.abs(value - previous) < 1e-12 * value
      )
        return finite(
          (1e4 * 86400 * ell * sigmaPerRootSecond ** 2 * value) / (2 * poolUsdc)
        );
      previous = value;
    }
    throw new Error("Deterministic-slot LVR quadrature did not resolve band");
  }
  return { solana400msBpsPerDay: daily(0.4), ethereum12sBpsPerDay: daily(12) };
}

export interface ShieldPoolGuardrailInput {
  orderUsd: number;
  liquidityL: number;
  feeBps?: number;
  maxSlippageBps: number;
  isYesNoRail?: boolean;
  maxOrderToLRatio?: number;
}

export interface ShieldPoolGuardrailResult {
  allowed: boolean;
  orderToLRatio: number;
  maxOrderToLRatio: number;
  depthGatePassed: boolean;
  effectiveFeeBps: number;
  sandwichLhs: number;
  sandwichRhs: number;
  usdcSandwichNegativeEv: boolean;
  maxSafeUsdcSlippageBps: number;
  requiresJitoAtomic: boolean;
  reasons: string[];
}

const BPS_DENOM = 10_000;
// Calibrated from Arena 2 thin-pool exhaustion and Lean Theorem 5 (`usdc_sandwich_negative_ev`).
const DEFAULT_MAX_ORDER_TO_L_RATIO = 0.01;
const JITO_ATOMIC_ORDER_TO_L_THRESHOLD = 0.0012;
const JITO_ATOMIC_SLIPPAGE_BPS_THRESHOLD = 20;
const YES_NO_MAX_ALLOWED_SLIPPAGE_BPS = 50;

/**
 * Enforces `$PREDICT` pm-AMM routing safety:
 * 1. Thin-pool depth gate `orderUsd / liquidityL <= maxOrderToLRatio` (default `0.01`).
 * 2. Exact Lean-verified USDC sandwich negative-EV inequality
 *    `maxSlippageBps * (10000 - feeBps) < 2 * feeBps * 10000`.
 * 3. Flags `requiresJitoAtomic = true` whenever `isYesNoRail || maxSlippageBps >= 20 || orderUsd / liquidityL > 0.0012`.
 */
export function checkShieldPoolGuardrail(
  input: ShieldPoolGuardrailInput,
): ShieldPoolGuardrailResult {
  const orderUsd = nonnegative(input.orderUsd);
  const liquidityL = finite(input.liquidityL);
  if (!(liquidityL > 0)) {
    throw new RangeError("Pool liquidity L must be positive");
  }
  const maxSlippageBps = nonnegative(input.maxSlippageBps);
  const isYesNoRail = Boolean(input.isYesNoRail);
  const rawFeeBps = nonnegative(input.feeBps ?? (isYesNoRail ? 0 : 200));
  if (!(rawFeeBps < BPS_DENOM)) {
    throw new RangeError("Fee bps must be strictly less than 10000");
  }
  const maxOrderToLRatio = finite(
    input.maxOrderToLRatio ?? DEFAULT_MAX_ORDER_TO_L_RATIO,
  );
  if (!(maxOrderToLRatio > 0)) {
    throw new RangeError("maxOrderToLRatio must be positive");
  }

  // On `$PREDICT` direct `YES <-> NO` swaps, the protocol fee is structurally 0 bps.
  const effectiveFeeBps = isYesNoRail ? 0 : rawFeeBps;
  const orderToLRatio = orderUsd / liquidityL;
  const depthGatePassed = orderToLRatio <= maxOrderToLRatio;

  const sandwichLhs = maxSlippageBps * (BPS_DENOM - effectiveFeeBps);
  const sandwichRhs = 2 * effectiveFeeBps * BPS_DENOM;
  const usdcSandwichNegativeEv = !isYesNoRail && sandwichLhs < sandwichRhs;
  const maxSafeUsdcSlippageBps =
    effectiveFeeBps === 0
      ? 0
      : Math.floor((2 * effectiveFeeBps * BPS_DENOM - 1) / (BPS_DENOM - effectiveFeeBps));

  const requiresJitoAtomic =
    isYesNoRail ||
    maxSlippageBps >= JITO_ATOMIC_SLIPPAGE_BPS_THRESHOLD ||
    orderToLRatio > JITO_ATOMIC_ORDER_TO_L_THRESHOLD;

  const reasons: string[] = [];
  if (!depthGatePassed) {
    reasons.push("order_to_L_ratio_exceeds_limit");
  }
  if (isYesNoRail) {
    reasons.push("yes_no_zero_fee_rail_requires_jito_atomic");
    if (maxSlippageBps > YES_NO_MAX_ALLOWED_SLIPPAGE_BPS) {
      reasons.push("yes_no_slippage_exceeds_50bps_cap");
    }
  } else if (!usdcSandwichNegativeEv) {
    reasons.push("usdc_sandwich_ev_not_negative");
  }
  if (requiresJitoAtomic && !isYesNoRail) {
    reasons.push("jito_atomic_bundle_required");
  }

  const allowed = isYesNoRail
    ? depthGatePassed && maxSlippageBps <= YES_NO_MAX_ALLOWED_SLIPPAGE_BPS
    : depthGatePassed && usdcSandwichNegativeEv;

  return {
    allowed,
    orderToLRatio,
    maxOrderToLRatio,
    depthGatePassed,
    effectiveFeeBps,
    sandwichLhs,
    sandwichRhs,
    usdcSandwichNegativeEv,
    maxSafeUsdcSlippageBps,
    requiresJitoAtomic,
    reasons,
  };
}
