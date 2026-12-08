/** Arb, parlay, SEAWALL, SIGMOID and Proof-of-Close math. Re-exported through ./math (the hot-swap point). */
import type {
  HolonomyCycle,
  ParlayComparison,
  ProofOfCloseReceipt,
  SeawallState,
  SigmoidReplayStep,
  SigmoidReplaySummary,
} from '@galahad/shared-types';
import {
  compareAdlRound,
  jumpBeforeFill,
  leverageCap as verifiedLeverageCap,
  postGlidepathExpiryResolution,
  terminalBadDebt,
  type StressAdlRound,
  type StressPosition,
} from '@galahad/math-core';

import {
  admissibleWorlds,
  classifyFlow,
  particleToxicity,
  compareSlotLvr,
  constraintCoboundary,
  dynamicLiquidity,
  evaluateProofOfClose,
  feysAudit,
  feeGrid64,
  hawkesIntensity,
  lopmmQuote,
  phi,
  poolValue,
  prelecDebias as corePrelecDebias,
  projectLmsr,
  reserves,
} from '@galahad/math-core';

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/* ---------- HOLONOMY: sheaf H¹ obstruction + Frank–Wolfe projection ---------- */

export interface MarketNode {
  id: string;
  label: string;
  venue: string;
  prob: number;
  feeBps: number;
}

export interface CycleSpec {
  id: string;
  nodeIds: string[];
  relation: HolonomyCycle['relation'];
  /** Feasible joint outcomes (each a 0/1 vector over nodeIds) — the logical constraint. */
  states: number[][];
}

function sheafConstraints(spec: CycleSpec): Parameters<typeof constraintCoboundary>[1] {
  const k = spec.nodeIds.length;
  const constraints: Parameters<typeof constraintCoboundary>[1] = [];
  if (spec.relation === 'mutual_exclusion') {
    constraints.push({ relation: 'mutual_exclusion', legs: Array.from({ length: k }, (_, i) => i) });
  } else if (spec.relation === 'partition') {
    constraints.push({ relation: 'partition', legs: Array.from({ length: k }, (_, i) => i) });
  } else if (spec.relation === 'borromean_3way' && k === 3) {
    const forbiddenPatterns = statesWhere(3, (world) => !spec.states.some((state) => state.every((value, i) => value === world[i])));
    constraints.push({ relation: 'borromean_3way', legs: [0, 1, 2], forbiddenPatterns });
  } else {
    // Infer the pairwise ladder/equality coboundaries from the declared worlds.
    for (let i = 0; i < k; i++) {
      for (let j = i + 1; j < k; j++) {
        if (spec.states.every((state) => state[i] >= state[j])) constraints.push({ relation: 'threshold_ladder', legs: [i, j] });
        if (spec.states.every((state) => state[j] >= state[i])) constraints.push({ relation: 'threshold_ladder', legs: [j, i] });
      }
    }
  }
  return constraints;
}

export function analyzeCycle(spec: CycleSpec, nodes: Map<string, MarketNode>, maxLegContracts = 2000): HolonomyCycle & { residual: number[]; mu: number[] } {
  const ns = spec.nodeIds.map((id) => nodes.get(id)!);
  const theta = ns.map((n) => n.prob);
  const projection = projectLmsr(theta, spec.states, Math.max(1, maxLegContracts), 0);
  const mu = projection.mu;
  const d = mu.map((m, i) => m - theta[i]);
  const energy = constraintCoboundary(theta, sheafConstraints(spec)).energy;
  const liquidity = Math.max(1, maxLegContracts);
  const trades = ns.flatMap((n, i) => {
    const signedQty = projection.deltaQ[i];
    if (signedQty === 0) return [];
    const side = signedQty > 0 ? 'YES' as const : 'NO' as const;
    const qty = Math.abs(signedQty);
    const yesCost = liquidity * (Math.log1p(-theta[i]) - Math.log1p(-mu[i]));
    const cost = side === 'YES' ? yesCost : qty + yesCost;
    return [{ marketId: n.id, side, qty, price: cost / qty }];
  });
  const fees = trades.reduce((sum, t) => sum + t.qty * t.price * nodes.get(t.marketId)!.feeBps / 1e4, 0);
  const minPayoff = projection.minPayoffAcrossStates - fees;
  return {
    id: spec.id,
    nodeIds: spec.nodeIds,
    labels: ns.map((n) => n.label),
    relation: spec.relation,
    coboundaryEnergy: energy,
    bregmanProfitUsd: projection.grossBregmanEdgeUsd - fees,
    minPayoffAcrossStates: minPayoff,
    // Emit a trade set only when it pays in every feasible state after fees; a losing set is never staged.
    trades: minPayoff > 0 ? trades : [],
    residual: d,
    mu,
  };
}

export const statesWhere = admissibleWorlds;

/* ---------- Prelec debiasing and coherent LOPMM worlds ---------- */

/** P(all legs) from the audited LOPMM world-price normalizer. */
function jointProbability(probs: number[]) {
  if (probs.length === 0) return 0;
  const blocks = probs.map((prob, leg) => {
    const p = clamp(prob, 1e-9, 1 - 1e-9);
    return { legs: [leg], shares: [0, Math.log(p / (1 - p))] };
  });
  return lopmmQuote(probs.length, blocks, 1).at(-1) ?? 0;
}

export interface ParlayLeg {
  id: string;
  title: string;
  venue: string;
  quote: number; // venue mid YES
  group: number;
  expiryMs: number;
}

export function compareParlay(legs: ParlayLeg[], nowMs: number, vigPerLeg = 0.045, parlayHold = 0.03, apmmFee = 0.02): ParlayComparison & { jointCoherent: number; rho: number } {
  const raw = legs.map((l) => l.quote);
  const warpWindow = 10 * 60_000;
  const prelecWarning = legs.some((l) => l.expiryMs - nowMs < warpWindow && l.expiryMs > nowMs);
  const debiased = legs.map(l => Math.max(0.005, corePrelecDebias(l.quote, 0.65)));
  // LOPMM receives only the legs explicitly selected by the user; no synthetic
  // cross-event correlation is injected into the coherent world price.
  const rho = 0;
  const naive = raw.reduce((a, p) => a * p, 1);
  const book = raw.reduce((a, p) => a * Math.min(0.99, p * (1 + vigPerLeg)), 1) * (1 + parlayHold);
  const joint = jointProbability(debiased);
  const apmm = joint * (1 + apmmFee);
  return {
    legTitles: legs.map((l) => l.title),
    rawLegProbs: raw,
    prelecDebiasedProbs: debiased,
    naiveIndependencePrice: naive,
    sportsbookMarkupPrice: book,
    apmmCoherentPrice: apmm,
    savingsPct: book > 0 ? ((apmm - book) / book) * 100 : 0,
    prelecWarning,
    jointCoherent: joint,
    rho,
  };
}

/* ---------- SEAWALL: Hawkes + Wonham filter per 400ms slot ---------- */

export interface SeawallParams {
  alpha: number; // excitation jump
  beta: number; // decay /s
  lambdaOrganic: number; // baseline intensity under the organic regime
  lambdaToxic: number; // baseline intensity under the toxic regime
  qToToxic: number; // regime switch rates /s
  qToOrganic: number;
  sigmaAnnual: number;
  baseFeeBps: number;
  /** Organic notional flow per day as a fraction of pool value (Ghasemlu ν₀ before toxicity). */
  organicTurnoverPerDay: number;
  /** Explicit dynamic-fee ceiling; a fee at this value is labelled as capped in the UI. */
  maxFeeBps: number;
}

export const SEAWALL_DEFAULTS: SeawallParams = {
  alpha: 1.1,
  beta: 2.4,
  lambdaOrganic: 3.2, // organic baseline (= mu)
  lambdaToxic: 14.4, // sniper-burst baseline
  qToToxic: 0.02,
  qToOrganic: 0.25,
  sigmaAnnual: 0.85,
  baseFeeBps: 30,
  organicTurnoverPerDay: 0.25,
  maxFeeBps: 100,
};

export interface SeawallSim {
  excitation: number; // true simulated self-excitation
  filterExcitation: number; // filter's estimate, fed only by events it attributes to organic flow
  pi: number;
  counts: number[]; // per-slot event counts, rolling
  burstSlotsLeft: number;
}

export const newSeawallSim = (): SeawallSim => ({ excitation: 0, filterExcitation: 0, pi: 0.05, counts: [], burstSlotsLeft: 0 });

/** Deterministic PRNG so replays and screenshots are reproducible. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(rand: () => number, lambda: number) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > L && k < 200);
  return k - 1;
}

export function stepSeawall(sim: SeawallSim, rand: () => number, nowMs: number, p: SeawallParams = SEAWALL_DEFAULTS, dt = 0.4): { sim: SeawallSim; state: SeawallState } {
  const burst = sim.burstSlotsLeft > 0;
  const base = burst ? p.lambdaToxic : p.lambdaOrganic;
  const intensity = hawkesIntensity(sim.excitation + base, base, p.alpha, p.beta, 0, 0);
  const n = poisson(rand, intensity * dt);
  const excitation = Math.max(0, hawkesIntensity(sim.excitation + base, base, p.alpha, p.beta, dt, n) - base);
  const counts = [...sim.counts, n].slice(-100); // 40s window

  // Wonham filter (discretised) on the Hawkes baseline regime. Both hypotheses share the filter's
  // excitation estimate, fed mostly by organic-attributed events (weight 1 − 0.6π) — so ordinary
  // clustering is not mistaken for toxic flow, and a toxic burst cannot explain itself away.
  let pi = sim.pi + (p.qToToxic * (1 - sim.pi) - p.qToOrganic * sim.pi) * dt;
  const m0 = (p.lambdaOrganic + sim.filterExcitation) * dt;
  const m1 = (p.lambdaToxic + sim.filterExcitation) * dt;
  pi = clamp(particleToxicity([
    { toxic: false, priorWeight: 1 - pi, logLikelihood: n * Math.log(m0) - m0 },
    { toxic: true, priorWeight: pi, logLikelihood: n * Math.log(m1) - m1 },
  ]), 0.001, 0.999);

  // Branching ratio n̂ = 1 − √(E[N]/Var[N]) on 2s aggregated counts (Hardiman–Bouchaud).
  const agg: number[] = [];
  for (let i = 0; i + 5 <= counts.length; i += 5) agg.push(counts.slice(i, i + 5).reduce((a, b) => a + b, 0));
  const mean = agg.reduce((a, b) => a + b, 0) / Math.max(1, agg.length);
  const varc = agg.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, agg.length - 1);
  const branching = agg.length > 6 && varc > 0 ? clamp(1 - Math.sqrt(mean / varc), 0, 0.99) : p.alpha / p.beta;

  // π drives the alarm; n̂ (a 60s-window estimate) can only raise ORGANIC to ELEVATED.
  const regime: SeawallState['regime'] = classifyFlow(pi, false, branching > 0.8 ? 0 : 0.35, 0.7);
  // Ghasemlu fee in one consistent time unit (per day): variance σ²/365 inflated by toxicity × excitation,
  // arbitrage arrivals λ = slots per day, organic flow ν₀ = turnover·(1 − π), demand elasticity α = 1/base fee
  // (so zero variance returns exactly the base fee). Averaged over a 64-node variance-uncertainty grid.
  const feeModelVariance = (p.sigmaAnnual * p.sigmaAnnual / 365) * (1 + pi + branching);
  const feeNodes = Array.from({ length: 64 }, (_, i) => feeModelVariance * (0.5 + i / 63));
  const ghasemlu = 1e4 * feeGrid64(feeNodes, 86_400 / dt, p.organicTurnoverPerDay * (1 - pi), 1e4 / p.baseFeeBps, p.maxFeeBps / 1e4)
    .reduce((sum, value) => sum + value, 0) / feeNodes.length;
  const lvr = compareSlotLvr(p.sigmaAnnual / Math.sqrt(31_536_000), p.baseFeeBps / 1e4, 1, 1);
  const sigma2 = p.sigmaAnnual * p.sigmaAnnual;
  const impliedGamma = (2 * (ghasemlu / 1e4)) / (sigma2 / 365);
  const targetGamma = (2 * phi(0)) / sigma2;
  const feys = feysAudit(impliedGamma, phi(0), sigma2, targetGamma * 0.5);
  return {
    sim: {
      excitation,
      filterExcitation: sim.filterExcitation * Math.exp(-p.beta * dt) + p.alpha * n * (1 - 0.6 * pi),
      pi,
      counts,
      burstSlotsLeft: Math.max(0, sim.burstSlotsLeft - 1),
    },
    state: {
      timestampMs: nowMs,
      hawkesIntensity: intensity,
      branchingRatio: branching,
      wonhamToxicityProb: pi,
      regime,
      ghasemluOptimalFeeBps: ghasemlu,
      feysGammaCheck: { impliedGamma: feys.impliedGamma, target2PhiOverSigma2: feys.target2PhiOverSigma2, aligned: feys.aligned },
      nezlobinSolana400msLvrBpsPerDay: lvr.solana400msBpsPerDay,
      nezlobinEth12sLvrBpsPerDay: lvr.ethereum12sBpsPerDay,
    },
  };
}

/* ---------- $PREDICT pm-AMM LP ---------- */

/**
 * Dynamic pm-AMM at a (possibly what-if) time to expiry τ. `liquidityNow` is the pool account's CURRENT depth
 * L_t, read at `tLeftNowDays`. Depth runs off as √τ, so L(τ) = L_t·√(τ/τ_now) — the runoff is never applied a
 * second time to an already-decayed L_t. Pool value V = L·φ(Φ⁻¹(p)).
 */
export function pmAmmLp(liquidityNow: number, price: number, tLeftDays: number, tLeftNowDays: number) {
  const safeNow = Math.max(tLeftNowDays, 1e-6);
  const safeLeft = Math.max(tLeftDays, 1e-6);
  const runoff = Math.sqrt(safeLeft / safeNow);
  const L = dynamicLiquidity(liquidityNow / Math.sqrt(safeNow), safeNow, safeNow - safeLeft);
  const safePrice = clamp(price, 1e-9, 1 - 1e-9);
  const value = poolValue(safePrice, L);
  const curve = reserves(safePrice, L);
  return { L, runoff, value, reserveYes: curve.reserveYes, reserveNo: curve.reserveNo };
}

/**
 * Expected mark-LVR on `amount` over the next `horizonDays`. V ∝ √τ (its rate is V/(2τ)), so the compounded
 * loss is amount·(1 − √(max(0, τ − h)/τ)) — bounded by the stake, reaching 100% only at expiry.
 */
export function pmAmmLvrOver(amount: number, tLeftDays: number, horizonDays: number) {
  const tau = Math.max(tLeftDays, 1e-6);
  return amount * (1 - Math.sqrt(Math.max(0, tau - Math.max(0, horizonDays)) / tau));
}

/* ---------- SIGMOID crash replay ---------- */

export interface SigmoidScenario {
  id: string;
  name: string;
  subtitle: string;
  side: 'long' | 'short';
  catalystStep: number;
  path: number[];
}

function buildPath(id: string): SigmoidScenario {
  const rand = mulberry32(id.length * 9973 + 17);
  const N = 120;
  const path: number[] = [];
  if (id === 'cliff') {
    let p = 0.8;
    for (let i = 0; i < N; i++) {
      if (i < 84) p = clamp(p + (rand() - 0.5) * 0.018 + (0.8 - p) * 0.05, 0.7, 0.88);
      else if (i === 84) p = 0.06;
      else p = Math.max(0, p * 0.55);
      path.push(i >= 90 ? 0 : p);
    }
    return { id, name: '80% → 0% Election / Catalyst Cliff', subtitle: 'Scheduled result prints NO. Long YES at 5×.', side: 'long', catalystStep: 84, path };
  }
  if (id === 'approval') {
    let p = 0.15;
    for (let i = 0; i < N; i++) {
      if (i < 78) p = clamp(p + (rand() - 0.5) * 0.014 + (0.15 - p) * 0.06, 0.09, 0.22);
      else if (i === 78) p = 0.93;
      else p = Math.min(1, p + (1 - p) * 0.5);
      path.push(i >= 86 ? 1 : p);
    }
    return { id, name: '15% → 100% Surprise Approval', subtitle: 'Regulator approves early. Short YES at 5×.', side: 'short', catalystStep: 78, path };
  }
  let p = 0.5;
  for (let i = 0; i < N; i++) {
    const amp = 0.06 + i * 0.0026;
    const gap = i > 40 && i % 19 === 0 ? -0.12 : 0;
    p = clamp(0.5 + amp * Math.sin(i / 3.1) + (rand() - 0.5) * 0.05 + gap, 0.03, 0.97);
    path.push(i >= 112 ? (i === 112 ? 0.86 : 1) : p);
  }
  return { id: 'whipsaw', name: 'Oscillating Whip-Saw', subtitle: 'Right call, violent path. Long YES at 5×, resolves YES.', side: 'long', catalystStep: 112, path };
}

export const SIGMOID_SCENARIOS: SigmoidScenario[] = ['cliff', 'approval', 'whipsaw'].map(buildPath);

/**
 * L_max(p, τ) = min( 1 + (L₀−1)·4p(1−p)·min(1, τ/τ₀) , 0.9·p_held / J ), floored at 1×.
 * The glide term reaches 1× (pure spot) at the scheduled catalyst; the jump-budget term keeps an
 * unscheduled gap of J probability units from exceeding equity, so bad debt stays at zero.
 */
const leverageCap = verifiedLeverageCap;

/**
 * Exact endpoint stress used by the "Jump Before Fill" control. The core's
 * `uncoveredEndpointShortfall` is [q·p−C]+ for a long and
 * [q·(1−p)−C]+ for a short; post-glidepath conversion is the Lean-backed
 * zero-bad-debt comparison.
 */
export function sigmoidJumpStress(
  s: SigmoidScenario,
  equity0 = 10_000,
  naiveLev = 5,
  poolDepthUsd = 400_000,
  tau = 40,
) {
  const initial = clamp(s.path[0], 1e-9, 1 - 1e-9);
  const signedQty = (s.side === 'long' ? 1 : -1) * (naiveLev * equity0) / Math.max(s.side === 'long' ? initial : 1 - initial, 0.01);
  const position: StressPosition = {
    collateral: equity0,
    signedQty,
    entry: initial,
    settlement: s.side === 'long' ? 0 : 1,
  };
  const adl: StressAdlRound = {
    capacities: [poolDepthUsd],
    previous: [0],
    subgradient: [0],
    eta: 1,
  };
  const heldPrice = s.side === 'long' ? initial : 1 - initial;
  const filled = Math.abs(signedQty) * heldPrice <= poolDepthUsd;
  return {
    jump: jumpBeforeFill(position, adl, tau),
    postConversion: postGlidepathExpiryResolution(position),
    filled,
  };
}

const sumValues = (values: number[]) => values.reduce((total, value) => total + value, 0);
const yesMark = (p: number) => clamp(p, 1e-9, 1 - 1e-9);
type NaiveStepState = { equity: number; exposure: number; dead: boolean; badDebt: number; cpProfit: number; adlHaircutUsd: number };
type SigmoidStepState = { equity: number; badDebt: number; adlHaircutUsd: number; resolved: boolean };
type ReplayConfig = { dir: 1 | -1; naiveLev: number; mmr: number; poolDepthUsd: number; settlement: 0 | 1 };

/** Naive linear binary perp: constant leverage notional, liquidation only checked between prints. */
function advanceNaiveStep(st: NaiveStepState, p: number, dp: number, isCatalyst: boolean, cfg: ReplayConfig): NaiveStepState {
  let { equity, exposure, dead, badDebt, cpProfit, adlHaircutUsd } = st;
  const heldRaw = cfg.dir > 0 ? p : 1 - p;
  if (!dead) {
    equity += cfg.dir * exposure * dp;
    cpProfit += Math.max(0, -cfg.dir * exposure * dp);
    if (equity < cfg.mmr * exposure * Math.max(heldRaw, 0.0001)) {
      dead = true;
      badDebt = Math.max(badDebt, -equity);
      equity = Math.min(0, equity);
      exposure = 0;
    } else exposure = (cfg.naiveLev * equity) / Math.max(heldRaw, 0.01);
  }
  if (isCatalyst) {
    // Only a position still open at the catalyst carries an endpoint; a liquidated one already booked its debt.
    if (!dead) badDebt = Math.max(badDebt, terminalBadDebt(equity, cfg.dir * exposure, yesMark(p), cfg.settlement));
    adlHaircutUsd = sumValues(compareAdlRound([cfg.poolDepthUsd], Math.min(cfg.poolDepthUsd, badDebt), [0], [0], 1).online);
  }
  return { equity, exposure, dead, badDebt, cpProfit, adlHaircutUsd };
}

/** Galahad logit event-perp: exposure re-capped each print by L_max(p, τ) on pre-move collateral. */
function advanceSigmoidStep(st: SigmoidStepState, prev: number, dp: number, tau: number, isCatalyst: boolean, cfg: ReplayConfig): SigmoidStepState {
  if (st.resolved) return st;
  const priceRef = yesMark(cfg.dir > 0 ? prev : 1 - prev);
  const exposure = (leverageCap(priceRef, tau) * st.equity) / priceRef;
  if (!isCatalyst) {
    const raw = st.equity + cfg.dir * exposure * dp;
    // A pre-catalyst gap beyond equity is reported, never silently clamped.
    return { ...st, equity: Math.max(0, raw), badDebt: raw < 0 ? st.badDebt + -raw : st.badDebt };
  }
  // Convert on PRE-gap collateral at the pre-gap YES mark; resolution owns the gap.
  const position: StressPosition = { collateral: st.equity, signedQty: cfg.dir * exposure, entry: yesMark(prev), settlement: cfg.settlement };
  if (exposure * priceRef <= cfg.poolDepthUsd) {
    const post = postGlidepathExpiryResolution(position);
    return { equity: post.steps[post.steps.length - 1].sigmoidEquity, badDebt: st.badDebt + post.sigmoidTerminalBadDebt, adlHaircutUsd: st.adlHaircutUsd, resolved: true };
  }
  // No zero-debt claim when the conversion cannot be completely filled.
  const jump = jumpBeforeFill(position, { capacities: [cfg.poolDepthUsd], previous: [0], subgradient: [0], eta: 1 }, tau);
  return { equity: jump.steps[jump.steps.length - 1].sigmoidEquity, badDebt: st.badDebt + jump.sigmoidTerminalBadDebt, adlHaircutUsd: sumValues(jump.onlineLearningHaircutsUsd), resolved: true };
}

export function runSigmoidReplay(s: SigmoidScenario, equity0 = 10_000, naiveLev = 5, mmr = 0.05, poolDepthUsd = 400_000): SigmoidReplaySummary {
  const dir: 1 | -1 = s.side === 'long' ? 1 : -1;
  // Settle at the path's actual resolution — never at an assumed adverse outcome.
  const cfg: ReplayConfig = { dir, naiveLev, mmr, poolDepthUsd, settlement: s.path[s.path.length - 1] >= 0.5 ? 1 : 0 };
  const steps: SigmoidReplayStep[] = [];
  let naive: NaiveStepState = {
    equity: equity0,
    exposure: (naiveLev * equity0) / Math.max(dir > 0 ? s.path[0] : 1 - s.path[0], 0.01),
    dead: false,
    badDebt: 0,
    cpProfit: 0,
    adlHaircutUsd: 0,
  };
  let sigmoid: SigmoidStepState = { equity: equity0, badDebt: 0, adlHaircutUsd: 0, resolved: false };

  for (let i = 0; i < s.path.length; i++) {
    const p = s.path[i];
    const prev = i ? s.path[i - 1] : p;
    const dp = p - prev;
    const tau = Math.max(0, s.catalystStep - i);
    const isCatalyst = i === s.catalystStep;

    naive = advanceNaiveStep(naive, p, dp, isCatalyst, cfg);
    sigmoid = advanceSigmoidStep(sigmoid, prev, dp, tau, isCatalyst, cfg);

    const adlPct = (haircutUsd: number) => (naive.cpProfit > 0 && i >= s.catalystStep ? Math.min(100, (haircutUsd / naive.cpProfit) * 100) : 0);
    const cap = leverageCap(dir > 0 ? p : 1 - p, tau);
    const clampedP = clamp(p, 1e-4, 1 - 1e-4);
    steps.push({
      t: i,
      prob: p,
      logitZ: Math.log(clampedP / (1 - clampedP)),
      wfVol: Math.sqrt(Math.max(p * (1 - p), 0)),
      naiveEquity: naive.equity,
      naiveBadDebt: naive.badDebt,
      naiveAdlHaircutPct: adlPct(naive.adlHaircutUsd),
      sigmoidLeverageCap: cap,
      sigmoidSpotFraction: 1 - (cap - 1) / 4,
      sigmoidEquity: sigmoid.equity,
      sigmoidBadDebt: sigmoid.badDebt,
      sigmoidAdlHaircutPct: adlPct(sigmoid.adlHaircutUsd),
    });
  }
  const last = steps[steps.length - 1];
  return {
    scenarioName: s.name,
    steps,
    naiveTerminalBadDebt: last.naiveBadDebt,
    sigmoidTerminalBadDebt: last.sigmoidBadDebt,
    adlRegretReductionPct: last.naiveAdlHaircutPct > 0 ? (1 - last.sigmoidAdlHaircutPct / last.naiveAdlHaircutPct) * 100 : 0,
  };
}

/* ---------- Proof of Close: interval STL robustness ---------- */

export type StlOp = 'G' | 'F';

/**
 * ρ of G/F (S > K) over interval samples [p − k·c, p + k·c]; a missing sample is (−∞, +∞).
 * Samples are converted to integer micro-ticks with OUTWARD rounding (floor the low edge, ceil the high edge),
 * so a sub-tick distance to K can never round into a false YES/NO — it stays INDETERMINATE. A sample with a
 * non-finite price or a negative / non-finite confidence is rejected as missing rather than clamped to a
 * falsely exact zero-width interval.
 */
export function proofOfClose(strike: number, samples: ProofOfCloseReceipt['samples'], op: StlOp, k = 1): ProofOfCloseReceipt {
  const scale = 1_000_000;
  const strikeTicks = Math.round(strike * scale);
  const width = Number.isFinite(k) && k >= 0 ? k : 1;
  const tickSamples = samples.map((s) => {
    if (s.missing || !Number.isFinite(s.price) || !Number.isFinite(s.confidence) || s.confidence < 0) {
      return { timestampMs: s.timestampMs, price: 0, confidence: 0, missing: true };
    }
    const lo = Math.floor((s.price - width * s.confidence - strike) * scale);
    let hi = Math.ceil((s.price + width * s.confidence - strike) * scale);
    if ((hi - lo) % 2) hi += 1; // keep the integer centre exact; widening is the sound direction
    return { timestampMs: s.timestampMs, price: strikeTicks + (lo + hi) / 2, confidence: (hi - lo) / 2 };
  });
  if (op === 'G' || samples.length === 0) {
    const receipt = evaluateProofOfClose(strikeTicks, tickSamples);
    return {
      ...receipt,
      strike,
      samples,
      rhoLower: receipt.rhoLower / scale,
      rhoUpper: receipt.rhoUpper / scale,
    };
  }
  const perSample = tickSamples.map((sample) => evaluateProofOfClose(strikeTicks, [sample]));
  const rhoLowerTicks = Math.max(...perSample.map((r) => r.rhoLower));
  const rhoUpperTicks = Math.max(...perSample.map((r) => r.rhoUpper));
  const verdict: ProofOfCloseReceipt['verdict'] = rhoLowerTicks > 0 ? 'YES' : rhoUpperTicks <= 0 ? 'NO' : 'INDETERMINATE';
  return {
    strike,
    samples,
    rhoLower: rhoLowerTicks / scale,
    rhoUpper: rhoUpperTicks / scale,
    verdict,
    decisiveSampleIndex: verdict === 'YES'
      ? perSample.findIndex((r) => r.rhoLower === rhoLowerTicks)
      : verdict === 'NO'
        ? perSample.findIndex((r) => r.rhoUpper === rhoUpperTicks)
        : null,
    ruleHash: perSample[0].ruleHash,
  };
}
