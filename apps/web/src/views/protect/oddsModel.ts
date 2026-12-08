import type { KeyboardEvent } from 'react';
import type { CrossVenueQuote, PredictPool, VenueSource } from '@galahad/shared-types';
import type { TxLeg } from '../../data/adapter';
import { createSimulator } from '../../data/snapshot';
import { analyzeCycle, dedupeLadder, statesWhere, type CycleSpec, type MarketNode } from '../../data/math';
import type { TicketIntent } from '../../store';
import { fixed, signed, usd, type Tone } from '../../ui';

export type Kind = 'ladder' | 'equality' | 'exclusion' | 'partition' | 'loop';

export interface NodeMeta {
  id: string;
  code: string;
  venue: VenueSource;
  title: string;
  fx: number;
  fy: number;
  yesMint?: string;
  noMint?: string;
  poolAddress?: string;
  demo?: boolean;
}

export interface Spec {
  id: string;
  name: string;
  kind: Kind;
  relation: CycleSpec['relation'];
  nodeIds: string[];
  ok: (s: number[]) => boolean;
  face?: boolean;
}

export const KIND_LABEL: Record<Kind, string> = {
  ladder: 'price ladder',
  equality: 'same question, two venues',
  exclusion: 'only one can happen',
  partition: 'exactly one happens',
  loop: 'three venues',
};

const eq = (s: number[]) => s.every((v) => v === s[0]);
const desc = (s: number[]) => s.every((v, i) => i === 0 || v <= s[i - 1]);
const notBoth = (s: number[]) => !(s[0] && s[1]);

/** Logical constraints between markets. Two-node specs are graph edges; three-node specs are faces (cycles). */
export const SPECS: Spec[] = [
  { id: 'lad-135-150', name: 'SOL ≥135 then ≥150', kind: 'ladder', relation: 'threshold_ladder', nodeIds: ['prd135', 'prd150'], ok: desc },
  { id: 'lad-150-160', name: 'SOL ≥150 then ≥160', kind: 'ladder', relation: 'threshold_ladder', nodeIds: ['prd150', 'prd160'], ok: desc },
  { id: 'lad-150-drf', name: '$PREDICT ≥150 vs Drift 160', kind: 'ladder', relation: 'threshold_ladder', nodeIds: ['prd150', 'drf160'], ok: desc },
  { id: 'eq-prd-pm', name: 'SOL ≥150 · $PREDICT vs Polymarket', kind: 'equality', relation: 'threshold_ladder', nodeIds: ['prd150', 'pm150'], ok: eq },
  { id: 'eq-prd-kal', name: 'SOL ≥150 · $PREDICT vs Kalshi', kind: 'equality', relation: 'threshold_ladder', nodeIds: ['prd150', 'kal150'], ok: eq },
  { id: 'eq-pm-kal', name: 'SOL ≥150 · Polymarket vs Kalshi', kind: 'equality', relation: 'threshold_ladder', nodeIds: ['pm150', 'kal150'], ok: eq },
  { id: 'eq-prd-drf', name: 'SOL ≥160 · $PREDICT vs Drift', kind: 'equality', relation: 'threshold_ladder', nodeIds: ['prd160', 'drf160'], ok: eq },
  { id: 'ex-cut-hold', name: 'Fed cut or hold', kind: 'exclusion', relation: 'mutual_exclusion', nodeIds: ['fedCut', 'fedHold'], ok: notBoth },
  { id: 'ex-hold-hike', name: 'Fed hold or hike', kind: 'exclusion', relation: 'mutual_exclusion', nodeIds: ['fedHold', 'fedHike'], ok: notBoth },
  { id: 'ex-cut-hike', name: 'Fed cut or hike', kind: 'exclusion', relation: 'mutual_exclusion', nodeIds: ['fedCut', 'fedHike'], ok: notBoth },
  { id: 'ladder-3', name: 'SOL 135 › 150 › 160 ladder', kind: 'ladder', relation: 'threshold_ladder', nodeIds: ['prd135', 'prd150', 'prd160'], ok: desc },
  { id: 'loop-150', name: 'SOL ≥150 on three venues', kind: 'loop', relation: 'threshold_ladder', nodeIds: ['prd150', 'pm150', 'kal150'], ok: eq, face: true },
  { id: 'loop-160', name: 'SOL ≥150 › 160 · $PREDICT and Drift', kind: 'loop', relation: 'threshold_ladder', nodeIds: ['prd150', 'prd160', 'drf160'], ok: (s) => s[0] >= s[1] && s[1] === s[2], face: true },
  // Exactly one of cut / hold / hike settles YES: an equality partition (Σ p = 1), so Σ = 1.07 is a broken cycle (H3).
  { id: 'fed-partition', name: 'Fed January: cut, hold or hike', kind: 'partition', relation: 'partition', nodeIds: ['fedCut', 'fedHold', 'fedHike'], ok: (s) => s[0] + s[1] + s[2] === 1, face: true },
];

const STATES = new Map(SPECS.map((s) => [s.id, statesWhere(s.nodeIds.length, s.ok)]));
const FEE_BPS: Partial<Record<VenueSource, number>> = { predict_pm_amm: 200 };
/** One threshold for "broken": E_H¹ ≥ 4e-5, i.e. a ≈0.63 pt coboundary or projection gap. */
const BROKEN_ENERGY = 4e-5;
const BROKEN_GAP = Math.sqrt(BROKEN_ENERGY);
/** Scenario examples: the bundled snapshot ladder + venue quotes (simulated, never executable). */
export const SCENARIO = createSimulator(11).step();

export type Cycle = ReturnType<typeof analyzeCycle>;
export type Analyzed = Cycle & { spec: Spec; feasibleStates: number; tone: Tone };

export interface BuiltGraph {
  nodes: Map<string, MarketNode>;
  meta: Map<string, NodeMeta>;
  specs: Spec[];
  dynamic: boolean;
}

/** ‖μ* − θ‖₂ — the projection gap, in probability points. */
export const projGap = (c: Cycle) => Math.hypot(...c.residual);
export const toneOf = (c: Cycle): Tone =>
  c.coboundaryEnergy < BROKEN_ENERGY && projGap(c) < BROKEN_GAP ? undefined : c.bregmanProfitUsd > 0 && c.minPayoffAcrossStates > 0 ? 'danger' : 'warning';
const STATUS: Record<string, string> = { danger: 'Locks in profit', warning: 'Off, but inside fees', none: 'Adds up' };
export const statusOf = (t: Tone) => STATUS[t ?? 'none'];
export const gapPts = (c: Cycle) => projGap(c) * 100;
export const pts = (v: number) => (Math.abs(v) < 5e-5 ? '0.00 pts' : signed(v * 100, 2, ' pts'));
export const cleanProfit = (c: Analyzed) => (c.bregmanProfitUsd > 1e-6 ? c.bregmanProfitUsd : 0);
export const sumOf = (c: Analyzed, nodes: Map<string, MarketNode>) => c.nodeIds.reduce((a, id) => a + (nodes.get(id)?.prob ?? 0), 0);

const formatStrike = (k: number) => fixed(k, k % 1 ? 1 : 0);

export const activate = (fn: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fn();
  }
};

type NodeAdder = (m: NodeMeta, prob: number | undefined, isDemo: boolean) => void;

function makeAdder(nodes: Map<string, MarketNode>, meta: Map<string, NodeMeta>): NodeAdder {
  return (m, prob, isDemo) => {
    if (prob == null || !Number.isFinite(prob)) return;
    meta.set(m.id, { ...m, demo: isDemo });
    nodes.set(m.id, { id: m.id, label: `${m.code} ${m.title}`, venue: m.venue, prob, feeBps: FEE_BPS[m.venue] ?? 100 });
  };
}

function addCrossVenueForStrike(
  strike: number,
  k: string,
  prdId: string,
  fx: number,
  quotes: readonly CrossVenueQuote[],
  add: NodeAdder,
  specs: Spec[],
) {
  const pm = quotes.find((q) => q.venue === 'polymarket' && q.symbol === 'SOL' && q.strike === strike);
  const kal = quotes.find((q) => q.venue === 'kalshi' && q.symbol === 'SOL' && q.strike === strike);
  const drf = quotes.find((q) => q.venue === 'drift' && q.symbol === 'SOL' && q.strike === strike);
  const pmId = `pm-${strike}`;
  const kalId = `kal-${strike}`;

  if (pm) {
    add({ id: pmId, code: 'Polymarket', venue: 'polymarket', title: `SOL > $${k}`, fx: Math.max(0.06, fx - (kal ? 0.09 : 0)), fy: 0.14 }, pm.midYes, false);
    specs.push({ id: `eq-prd-pm-${strike}`, name: `SOL above $${k} · $PREDICT vs Polymarket`, kind: 'equality', relation: 'threshold_ladder', nodeIds: [prdId, pmId], ok: eq });
  }
  if (kal) {
    add({ id: kalId, code: 'Kalshi', venue: 'kalshi', title: `SOL > $${k}`, fx: Math.min(0.94, fx + (pm ? 0.09 : 0)), fy: 0.14 }, kal.midYes, false);
    specs.push({ id: `eq-prd-kal-${strike}`, name: `SOL above $${k} · $PREDICT vs Kalshi`, kind: 'equality', relation: 'threshold_ladder', nodeIds: [prdId, kalId], ok: eq });
  }
  if (pm && kal) {
    specs.push({ id: `eq-pm-kal-${strike}`, name: `SOL above $${k} · Polymarket vs Kalshi`, kind: 'equality', relation: 'threshold_ladder', nodeIds: [pmId, kalId], ok: eq });
    specs.push({ id: `loop-${strike}`, name: `SOL above $${k} on three venues`, kind: 'loop', relation: 'threshold_ladder', nodeIds: [prdId, pmId, kalId], ok: eq, face: true });
  }
  if (drf) {
    const drfId = `drf-${strike}`;
    add({ id: drfId, code: 'Drift', venue: 'drift', title: `SOL-${k} bet`, fx, fy: 0.86 }, drf.midYes, false);
    specs.push({ id: `eq-prd-drf-${strike}`, name: `SOL above $${k} · $PREDICT vs Drift`, kind: 'equality', relation: 'threshold_ladder', nodeIds: [prdId, drfId], ok: eq });
  }
}

function buildLiveLadderNodes(liveLadder: readonly (PredictPool & { strike: number })[], quotes: readonly CrossVenueQuote[]): BuiltGraph {
  const nodes = new Map<string, MarketNode>();
  const meta = new Map<string, NodeMeta>();
  const add = makeAdder(nodes, meta);
  const specs: Spec[] = [];
  const n = liveLadder.length;
  const midIdx = Math.floor((n - 1) / 2);
  // Cross-venue quotes sit in the top (0.14) and bottom (0.86) bands, so the ladder keeps to the middle band when any exist.
  const crossVenue = quotes.some((q) => (q.venue === 'polymarket' || q.venue === 'kalshi' || q.venue === 'drift') && q.symbol === 'SOL' && liveLadder.some((p) => p.strike === q.strike));
  const [endY, midY, innerY] = crossVenue ? [0.68, 0.5, 0.34] : [0.86, 0.3, 0.1];

  for (let i = 0; i < n; i++) {
    const p = liveLadder[i];
    const fx = 0.06 + (i / (n - 1)) * 0.88;
    // Staggered arch: ends low, inner strikes high, the middle strike dipped. Every (K_0, K_mid, K_last) triangle
    // chord then runs below the inner boxes, and each ladder edge only meets the two boxes it joins.
    const fy = i === 0 || i === n - 1 ? endY : n >= 3 && i === midIdx ? midY : innerY;
    const k = formatStrike(p.strike);
    const prdId = `prd-${p.strike}`;
    add(
      { id: prdId, code: '$PREDICT', venue: 'predict_pm_amm', title: `SOL > $${k}`, fx, fy, yesMint: p.yesMint, noMint: p.noMint, poolAddress: p.address },
      p.priceYes,
      false,
    );
    addCrossVenueForStrike(p.strike, k, prdId, fx, quotes, add, specs);
  }

  for (let i = 0; i < n - 1; i++) {
    const a = liveLadder[i];
    const b = liveLadder[i + 1];
    specs.push({
      id: `lad-${a.strike}-${b.strike}`,
      name: `SOL ≥$${formatStrike(a.strike)} then ≥$${formatStrike(b.strike)}`,
      kind: 'ladder',
      relation: 'threshold_ladder',
      nodeIds: [`prd-${a.strike}`, `prd-${b.strike}`],
      ok: desc,
    });
  }
  if (n >= 3) {
    const p0 = liveLadder[0];
    const pMid = liveLadder[midIdx];
    const pLast = liveLadder[n - 1];
    specs.push({
      id: `ladder-3-${p0.strike}-${pMid.strike}-${pLast.strike}`,
      name: `SOL $${formatStrike(p0.strike)} › $${formatStrike(pMid.strike)} › $${formatStrike(pLast.strike)} ladder`,
      kind: 'ladder',
      relation: 'threshold_ladder',
      nodeIds: [`prd-${p0.strike}`, `prd-${pMid.strike}`, `prd-${pLast.strike}`],
      ok: desc,
      face: true,
    });
  }
  return { nodes, meta, specs, dynamic: true };
}

function buildStaticNodes(pools: readonly PredictPool[], quotes: readonly CrossVenueQuote[], demo: boolean, fomc: boolean, wobble: number): BuiltGraph {
  const nodes = new Map<string, MarketNode>();
  const meta = new Map<string, NodeMeta>();
  const add = makeAdder(nodes, meta);
  const pool = (k: number) => pools.find((p) => p.symbol === 'SOL' && p.strike === k);
  const quote = (v: VenueSource, k: number) => quotes.find((q) => q.venue === v && q.strike === k);

  for (const [k, fx] of [
    [135, 0],
    [150, 0.31],
    [160, 0.56],
  ] as const) {
    const p = pool(k);
    add({ id: `prd${k}`, code: '$PREDICT', venue: 'predict_pm_amm', title: `SOL > $${k}`, fx, fy: 0.55, yesMint: p?.yesMint, noMint: p?.noMint, poolAddress: p?.address }, p?.priceYes, demo);
  }
  add({ id: 'pm150', code: 'Polymarket', venue: 'polymarket', title: 'SOL > $150', fx: 0.2, fy: 0.12 }, quote('polymarket', 150)?.midYes, demo);
  add({ id: 'kal150', code: 'Kalshi', venue: 'kalshi', title: 'SOL > $150', fx: 0.42, fy: 0.12 }, quote('kalshi', 150)?.midYes, demo);
  add({ id: 'drf160', code: 'Drift', venue: 'drift', title: 'SOL-160 bet', fx: 0.44, fy: 0.95 }, quote('drift', 160)?.midYes, demo);
  if (fomc) {
    add({ id: 'fedCut', code: 'Kalshi', venue: 'kalshi', title: 'Fed Jan · cut', fx: 0.82, fy: 0.12 }, 0.41 + wobble, true);
    add({ id: 'fedHold', code: 'Polymarket', venue: 'polymarket', title: 'Fed Jan · hold', fx: 1, fy: 0.55 }, 0.55 - wobble / 2, true);
    add({ id: 'fedHike', code: '$PREDICT', venue: 'predict_pm_amm', title: 'Fed Jan · hike', fx: 0.82, fy: 0.95 }, 0.11 + wobble / 4, true);
  }
  return { nodes, meta, specs: SPECS, dynamic: false };
}

export function buildNodes(pools: readonly PredictPool[], quotes: readonly CrossVenueQuote[], demo: boolean, fomc: boolean, wobble: number): BuiltGraph {
  if (!demo) {
    const liveLadder = dedupeLadder(pools, 'SOL');
    if (liveLadder.length >= 2) return buildLiveLadderNodes(liveLadder, quotes);
  }
  return buildStaticNodes(pools, quotes, demo, fomc, wobble);
}

export function analyzeGraph(nodes: Map<string, MarketNode>, specs: readonly Spec[]) {
  const cycles: Analyzed[] = [];
  const failures: Array<{ name: string; reason: string }> = [];
  for (const spec of specs) {
    if (!spec.nodeIds.every((id) => nodes.has(id))) continue;
    const states = STATES.get(spec.id) ?? statesWhere(spec.nodeIds.length, spec.ok);
    try {
      const c = analyzeCycle({ id: spec.id, nodeIds: spec.nodeIds, relation: spec.relation, states }, nodes);
      cycles.push({ ...c, spec, feasibleStates: states.length, tone: toneOf(c) });
    } catch (error) {
      failures.push({ name: spec.name, reason: error instanceof Error ? error.message : 'math error' });
    }
  }
  return { cycles, failures };
}

/** Ticket: only a live, all-states-positive set is ever staged (H10). */
export function buildCycleIntent(c: Analyzed, meta: Map<string, NodeMeta>): TicketIntent | null {
  if (c.nodeIds.some((id) => meta.get(id)?.demo)) return null;
  const legs: TxLeg[] = c.trades.map((t) => {
    const m = meta.get(t.marketId)!;
    return {
      venue: m.venue,
      program: m.venue === 'predict_pm_amm' ? 'predict_pm_amm' : 'external',
      market: `${m.code} ${m.title}`,
      side: `BUY ${t.side}`,
      qty: t.qty,
      price: t.price,
      notionalUsd: t.qty * t.price,
      mint: t.side === 'YES' ? m.yesMint : m.noMint,
      poolAddress: m.venue === 'predict_pm_amm' ? m.poolAddress : undefined,
    };
  });
  const offChain = legs.some((l) => l.program === 'external');
  return {
    view: 'learn',
    title: `Lock in the mismatch · ${c.spec.name}`,
    subtitle: legs.length ? `${KIND_LABEL[c.spec.kind]} · worst outcome ${usd(c.minPayoffAcrossStates)}` : 'Nothing worth doing after fees',
    riskless: !offChain && c.minPayoffAcrossStates > 0,
    legs,
    verb: 'Lock it in',
    note: legs.length
      ? `Worst outcome checked across ${c.feasibleStates} possible results.${offChain ? ' Other-venue legs are not riskless.' : ' One atomic Solana transaction.'}`
      : 'No set of trades pays in every outcome after fees.',
  };
}

export function explainCycle(c: Analyzed, nodes: Map<string, MarketNode>, meta: Map<string, NodeMeta>): string {
  const ps = c.nodeIds.map((id) => `${meta.get(id)?.code} ${fixed((nodes.get(id)?.prob ?? 0) * 100, 1)}¢`);
  if (c.spec.kind === 'partition') return `Only one result can win, yet these three YES prices add up to ${fixed(sumOf(c, nodes) * 100, 0)}¢ for a 100¢ payout.`;
  if (c.spec.kind === 'equality' || c.spec.kind === 'loop') return `Different venues quote the same question at different prices: ${ps.join(', ')}.`;
  if (c.spec.kind === 'exclusion') return `Both outcomes cannot happen at once, so their prices must stay at or below 100¢: ${ps.join(' + ')}.`;
  return `A harder price target must cost less than an easier one: ${ps.join(', ')}.`;
}
