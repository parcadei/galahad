import { useFeed } from '../../data/adapter';
import type { MarketNode } from '../../data/math';
import { Pill, fixed, usd, useWidth } from '../../ui';
import {
  KIND_LABEL,
  activate,
  gapPts,
  statusOf,
  sumOf,
  type Analyzed,
  type NodeMeta,
} from './oddsModel';

const H = 348;
const PAD_X = 82;
const PAD_Y = 56;
const NODE_W = 148;
const NODE_H = 44;

function formatNodeDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Tuned scenario coordinates so all 9 nodes and edge delta pills sit inside 780px with zero overlap or right-edge clip. */
const SCENARIO_POS: Record<string, readonly [number, number]> = {
  prd135: [0.0, 0.56],
  pm150: [0.15, 0.12],
  kal150: [0.43, 0.12],
  prd150: [0.29, 0.56],
  prd160: [0.55, 0.56],
  drf160: [0.43, 0.96],
  fedCut: [0.81, 0.12],
  fedHike: [0.81, 0.96],
  fedHold: [0.99, 0.56],
};

/** Outward bend (px) per scenario edge so no delta pill ever collides with a node or triangle centroid. */
const SCENARIO_BEND: Record<string, number> = {
  'eq-pm-kal': -28,
  'eq-prd-pm': -22,
  'eq-prd-kal': 22,
  'eq-prd-drf': -20,
  'lad-150-drf': 20,
};

/** Smooth quadratic Bezier arc between two nodes plus its visual midpoint for delta pills. */
function arcBetween(x1: number, y1: number, x2: number, y2: number, bend: number) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const cx = mx + nx * bend;
  const cy = my + ny * bend;
  return {
    d: `M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`,
    cx,
    cy,
    midX: 0.25 * x1 + 0.5 * cx + 0.25 * x2,
    midY: 0.25 * y1 + 0.5 * cy + 0.25 * y2,
  };
}

/** Place a face sum/profit badge cleanly inside the open triangle cavity, well clear of every node plate (NODE_W=148, NODE_H=44). */
function faceBadgePos(pts: ReadonlyArray<readonly [number, number]>): readonly [number, number] {
  const avgX = pts.reduce((a, q) => a + q[0], 0) / pts.length;
  const avgY = pts.reduce((a, q) => a + q[1], 0) / pts.length;
  if (pts.length !== 3) return [avgX, avgY];

  const byY = [...pts].sort((a, b) => a[1] - b[1]);
  const [top, mid, bot] = byY;
  // Two nodes share the top or bottom row (e.g. loop-150, loop-160, or live ladder arch):
  // place at the exact vertical midpoint between rows so it clears both y_top + NODE_H/2 and y_bot - NODE_H/2.
  if (mid[1] - top[1] < 14 || bot[1] - mid[1] < 14) {
    return [avgX, (top[1] + bot[1]) / 2];
  }

  // Three distinct rows (e.g. Fed January partition triangle: top-left, mid-right, bottom-left):
  // pick the taller open vertical cavity and center horizontally inside the triangle at that height.
  const upperGap = mid[1] - top[1];
  const lowerGap = bot[1] - mid[1];
  const y = upperGap >= lowerGap ? (top[1] + mid[1]) / 2 : (mid[1] + bot[1]) / 2;
  const xMin = Math.min(top[0], mid[0], bot[0]);
  const xMax = Math.max(top[0], mid[0], bot[0]);
  const x = mid[0] > (xMin + xMax) / 2 ? (xMin * 3 + xMax) / 4 : (xMax * 3 + xMin) / 4;
  return [x, y];
}

export function OddsMapSvg({
  source,
  dynamic,
  nodes,
  meta,
  cycles,
  ranked,
  sel,
  selNodes,
  onSelect,
}: {
  source: 'live' | 'scenario';
  dynamic: boolean;
  nodes: Map<string, MarketNode>;
  meta: Map<string, NodeMeta>;
  cycles: Analyzed[];
  ranked: Analyzed[];
  sel: Analyzed | undefined;
  selNodes: Set<string>;
  onSelect: (id: string) => void;
}) {
  const { snapshot } = useFeed();
  const [wrapRef, measured] = useWidth<HTMLDivElement>(780);
  const showFomc = source === 'scenario';
  const metaList = [...meta.values()];
  const pureLadderArch = dynamic && metaList.length >= 2 && metaList.every((m) => m.venue === 'predict_pm_amm');
  const poolByAddress = new Map(snapshot.pools.map((p) => [p.address, p]));

  // Fit comfortably inside the desktop card without clipping, and scale cleanly via viewBox on narrow phones
  // so every node stays visible inside 393px with zero right-edge chop.
  const compactArch = pureLadderArch && measured < 640;
  const compactW =
    metaList.length === 4 ? 660 : metaList.length <= 3 ? 520 : Math.max(540, metaList.length * 108);
  const minW = compactArch ? compactW : dynamic ? Math.max(780, meta.size * 158) : 780;
  const width = compactArch ? compactW : Math.max(measured, minW);
  const svgH = compactArch ? 300 : H;
  const padX = compactArch ? 80 : PAD_X;
  const padY = compactArch ? 46 : PAD_Y;
  const fitResponsive = measured < width;
  const maxFx = showFomc || dynamic ? 1 : 0.56;
  const X = (fx: number) => padX + (fx / maxFx) * (width - 2 * padX);
  const Y = (fy: number) => padY + fy * (svgH - 2 * padY);

  // For the live SOL ladder without cross-venue quotes, arrange nodes on a crisp symmetric Dojo Obsidian arch.
  const archIndex = new Map(metaList.map((m, i) => [m.id, i]));
  const pos = (id: string): readonly [number, number] => {
    const m = meta.get(id)!;
    if (pureLadderArch) {
      const i = archIndex.get(id) ?? 0;
      const t = metaList.length > 1 ? i / (metaList.length - 1) : 0.5;
      const fx = t;
      const fy = compactArch
        ? 0.88 - 0.8 * Math.sin(Math.PI * t) ** 1.4
        : 0.8 - 0.62 * Math.sin(Math.PI * t);
      return [X(fx), Y(fy)] as const;
    }
    if (!dynamic && SCENARIO_POS[id]) {
      const [sfx, sfy] = SCENARIO_POS[id];
      return [X(sfx), Y(sfy)] as const;
    }
    return [X(m.fx), Y(m.fy)] as const;
  };

  const edges = cycles.filter((c) => c.nodeIds.length === 2);
  const faces = cycles.filter((c) => c.spec.face);
  const edgeSelected = (e: Analyzed) => !!sel && (sel.id === e.id || (sel.nodeIds.length > 2 && e.nodeIds.every((id) => selNodes.has(id))));
  const bestFor = (nodeId: string) => ranked.find((c) => c.nodeIds.includes(nodeId))?.id;
  const broken = cycles.filter((c) => c.tone).length;
  const arbs = cycles.filter((c) => c.tone === 'danger').length;

  const edgeArcs = edges.map((e, idx) => {
    const [x1, y1] = pos(e.nodeIds[0]);
    const [x2, y2] = pos(e.nodeIds[1]);
    const bend =
      SCENARIO_BEND[e.id] ??
      (pureLadderArch ? -18 : e.spec.kind === 'ladder' ? -10 : idx % 2 === 0 ? -10 : 10);
    return { e, ...arcBetween(x1, y1, x2, y2, bend) };
  });

  const edgeControlByPair = new Map<string, readonly [number, number]>();
  for (const { e, cx, cy } of edgeArcs) {
    edgeControlByPair.set(`${e.nodeIds[0]}|${e.nodeIds[1]}`, [cx, cy]);
    edgeControlByPair.set(`${e.nodeIds[1]}|${e.nodeIds[0]}`, [cx, cy]);
  }

  const apexNode = metaList[Math.floor(metaList.length / 2)];
  const [apexX, apexY] = apexNode ? pos(apexNode.id) : [width / 2, H * 0.25];

  const presentKinds = new Set(edges.map((e) => e.spec.kind));
  const legendKinds = (['equality', 'ladder', 'exclusion'] as const).filter((k) => presentKinds.has(k));
  const summaryText =
    arbs === 0 && broken === 0
      ? `All ${cycles.length} priced right · 0 guaranteed profits`
      : arbs === 0
        ? `${broken} off inside fees · ${cycles.length - broken} priced right · 0 guaranteed profits`
        : `${arbs} lock in profit · ${broken - arbs} inside fees · ${cycles.length - broken} priced right`;

  return (
    <>
      <div className="odds-graph" data-scenario={source === 'scenario' || undefined} data-has-arb={arbs > 0 || undefined}>
        {source === 'scenario' && (
          <span className="odds-tag">
            <Pill tone="scen">Scenario · not live quotes</Pill>
          </span>
        )}
        <div className="odds-scroll" ref={wrapRef}>
          <svg
            className="chart odds-svg"
            data-fit={fitResponsive || undefined}
            width={fitResponsive ? undefined : width}
            height={fitResponsive ? undefined : svgH}
            viewBox={`0 0 ${width} ${svgH}`}
            role="group"
            aria-label="Linked markets: nodes are markets, arcs are logical links, shaded regions are three-market sets"
          >
            <defs>
              <radialGradient id="arb-arch-radial" cx="50%" cy="38%" r="58%">
                <stop offset="0%" stopColor="#f4f6f8" stopOpacity="0.075" />
                <stop offset="52%" stopColor="#f4f6f8" stopOpacity="0.025" />
                <stop offset="100%" stopColor="#f4f6f8" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="arb-arch-radial-warn" cx="50%" cy="38%" r="58%">
                <stop offset="0%" stopColor="var(--watch)" stopOpacity="0.16" />
                <stop offset="60%" stopColor="var(--watch)" stopOpacity="0.04" />
                <stop offset="100%" stopColor="var(--watch)" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="arb-arch-radial-arb" cx="50%" cy="38%" r="58%">
                <stop offset="0%" stopColor="var(--up)" stopOpacity="0.18" />
                <stop offset="60%" stopColor="var(--up)" stopOpacity="0.05" />
                <stop offset="100%" stopColor="var(--up)" stopOpacity="0" />
              </radialGradient>
            </defs>

            <text className="arb-region" x={16} y={22}>
              {source === 'scenario' ? 'Sample SOL markets (YES price)' : 'Live $PREDICT SOL pools (YES price)'}
            </text>
            {showFomc && (
              <>
                <text className="arb-region" x={X(0.71)} y={22}>
                  Sample Fed January markets
                </text>
                <line className="arb-divider" x1={X(0.68)} x2={X(0.68)} y1={32} y2={svgH - 12} />
              </>
            )}

            {faces.map((f) => {
              if (pureLadderArch) {
                const haloFill =
                  f.tone === 'danger'
                    ? 'url(#arb-arch-radial-arb)'
                    : f.tone === 'warning'
                      ? 'url(#arb-arch-radial-warn)'
                      : 'url(#arb-arch-radial)';
                return (
                  <ellipse
                    key={f.id}
                    className="arb-arch-halo"
                    cx={apexX}
                    cy={apexY + (compactArch ? 72 : 62)}
                    rx={(width - 2 * padX) * 0.44}
                    ry={compactArch ? 96 : 108}
                    fill={haloFill}
                    onClick={() => onSelect(f.id)}
                  >
                    <title>{`${f.spec.name}: ${f.tone ? statusOf(f.tone) : 'Priced right'}`}</title>
                  </ellipse>
                );
              }
              const pts = f.nodeIds.map((id) => pos(id));
              const segments = f.nodeIds.map((id, i) => {
                const nextId = f.nodeIds[(i + 1) % f.nodeIds.length];
                const [nx, ny] = pts[(i + 1) % pts.length];
                const ctrl = edgeControlByPair.get(`${id}|${nextId}`);
                return ctrl
                  ? `Q${ctrl[0].toFixed(1)},${ctrl[1].toFixed(1)} ${nx.toFixed(1)},${ny.toFixed(1)}`
                  : `L${nx.toFixed(1)},${ny.toFixed(1)}`;
              });
              const faceD = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)} ${segments.join(' ')} Z`;
              return (
                <path
                  key={f.id}
                  className="arb-face"
                  data-tone={f.tone}
                  data-sel={sel?.id === f.id || undefined}
                  d={faceD}
                  onClick={() => onSelect(f.id)}
                >
                  <title>{`${f.spec.name}: ${f.tone ? statusOf(f.tone) : 'Priced right'}`}</title>
                </path>
              );
            })}

            {edgeArcs.map(({ e, d, midX, midY }) => {
              const isSel = edgeSelected(e);
              const gap = gapPts(e);
              const deltaLabel = `${fixed(gap, 1)}%`;
              return (
                <g key={e.id}>
                  {(e.tone || isSel) && (
                    <path className="arb-edge-glow" data-tone={e.tone} data-sel={isSel || undefined} d={d} />
                  )}
                  <path
                    className="arb-edge"
                    data-kind={e.spec.kind}
                    data-tone={e.tone}
                    data-sel={isSel || undefined}
                    d={d}
                  />
                  <path className="arb-hit" d={d} onClick={() => onSelect(e.id)}>
                    <title>{`${e.spec.name}: ${e.tone ? statusOf(e.tone) : 'Priced right'}${gap >= 0.05 ? `, ${fixed(gap, 1)}% gap` : ''}`}</title>
                  </path>
                  {e.tone && (
                    <g transform={`translate(${midX.toFixed(1)},${midY.toFixed(1)})`} style={{ pointerEvents: 'none' }}>
                      <rect className="arb-delta-bg" data-tone={e.tone} x={-24} y={-9.5} width={48} height={19} rx={999} />
                      <text className="arb-delta" data-tone={e.tone} x={0} y={3.5}>
                        {deltaLabel}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {metaList.map((m) => {
              const [x, y] = pos(m.id);
              const best = bestFor(m.id);
              const probCents = fixed((nodes.get(m.id)?.prob ?? 0) * 100, 1);
              const pool = m.poolAddress ? poolByAddress.get(m.poolAddress) : undefined;
              const dateLabel =
                pool &&
                Number.isFinite(pool.expiryMs) &&
                !m.title.includes('·') &&
                !/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i.test(m.title)
                  ? ` · ${formatNodeDate(pool.expiryMs)}`
                  : '';
              const nodeCaption = `${m.title}${dateLabel}`;
              const isSelected = selNodes.has(m.id);
              return (
                <g
                  key={m.id}
                  className="arb-node"
                  transform={`translate(${x.toFixed(1)},${y.toFixed(1)})`}
                  data-sel={isSelected || undefined}
                  data-dim={(sel && !isSelected) || undefined}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${m.code} ${nodeCaption}, ${probCents} cents`}
                  onClick={() => best && onSelect(best)}
                  onKeyDown={activate(() => best && onSelect(best))}
                >
                  <rect
                    className="arb-focus-ring"
                    x={-NODE_W / 2 - 4}
                    y={-NODE_H / 2 - 4}
                    width={NODE_W + 8}
                    height={NODE_H + 8}
                    rx={NODE_H / 2 + 4}
                  />
                  <rect
                    className="arb-plate"
                    x={-NODE_W / 2}
                    y={-NODE_H / 2}
                    width={NODE_W}
                    height={NODE_H}
                    rx={NODE_H / 2}
                  />
                  <circle className="arb-beacon-halo" cx={-NODE_W / 2 + 15} cy={0} r={7.5} />
                  <circle className="arb-beacon" cx={-NODE_W / 2 + 15} cy={0} r={3.2} />
                  <text className="v" x={-NODE_W / 2 + 25} y={-4.5}>
                    {m.code}
                  </text>
                  <text className="p" x={NODE_W / 2 - 12} y={-4.5}>
                    {probCents}¢
                  </text>
                  <text className="t" x={-NODE_W / 2 + 25} y={11.5}>
                    {nodeCaption}
                  </text>
                </g>
              );
            })}

            {faces.map((f) => {
              if (!f.tone) return null;
              const [bx, by] = faceBadgePos(f.nodeIds.map(pos));
              const label =
                f.spec.kind === 'partition'
                  ? `Σ ${fixed(sumOf(f, nodes) * 100, 0)}%`
                  : f.tone === 'danger'
                    ? `+${usd(f.bregmanProfitUsd, 0)}`
                    : `${fixed(gapPts(f), 1)}%`;
              const pillW = Math.max(54, Math.ceil(label.length * 8.4 + 18));
              return (
                <g
                  key={`l-${f.id}`}
                  className="arb-face-badge"
                  transform={`translate(${bx.toFixed(1)},${by.toFixed(1)})`}
                  onClick={() => onSelect(f.id)}
                >
                  <rect
                    className="arb-face-pill"
                    data-tone={f.tone}
                    x={-pillW / 2}
                    y={-12}
                    width={pillW}
                    height={24}
                    rx={12}
                  />
                  <text className="arb-face-label" data-tone={f.tone} x={0} y={4.5}>
                    {label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      <div className="arb-legend">
        {legendKinds.map((k) => (
          <span key={k}>
            <svg width="18" height="6" aria-hidden="true">
              <line x1="0" y1="3" x2="18" y2="3" className="arb-edge arb-edge-key" data-kind={k} />
            </svg>
            {k === 'ladder' ? 'price range' : KIND_LABEL[k]}
          </span>
        ))}
        {broken - arbs > 0 && (
          <span>
            <i data-tone="warning" /> off, inside fees
          </span>
        )}
        {arbs > 0 && (
          <span>
            <i data-tone="danger" /> locks in profit after fees
          </span>
        )}
        <span className="micro faint num">{summaryText}</span>
      </div>
    </>
  );
}
