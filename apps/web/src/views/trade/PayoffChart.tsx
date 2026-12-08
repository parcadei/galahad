import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { fixed, lin, linePath, ticks, usdCompact, useWidth } from '../../ui';
import { placeEndLabels, refLines, sUsd, stepStrikeByKey, useSvgDrag, type EndLabel, type PayoffSeries } from './tradeUtils';

export interface PayoffChartProps {
  mode: 'shield' | 'weld';
  side?: 'long' | 'short';
  series: PayoffSeries;
  xDomain: [number, number];
  k1: number;
  k2: number;
  liq: number;
  spot: number;
  onStrike: (which: 1 | 2, v: number) => void;
  strikes: number[];
  shieldOn: boolean;
  tags: ReactNode;
}

const MARGIN = { l: 58, r: 156, t: 28 };
const HANDLE_PILL_W = 60;
const HANDLE_PILL_HALF = HANDLE_PILL_W / 2;
const HANDLE_PILL_GAP = 8;

/**
 * Compute horizontal pill offsets relative to each strike handle x-coordinate.
 * When Range low/high handles sit closer than pill width + 8px (e.g. 393px mobile),
 * place Range low cleanly left of x1 and Range high cleanly right of x2, clamped inside the SVG.
 */
function computeHandleOffsets(mode: 'shield' | 'weld', x1: number, x2: number, width: number): [number, number] {
  const minCenter = HANDLE_PILL_HALF + 4;
  const maxCenter = Math.max(minCenter, width - HANDLE_PILL_HALF - 4);
  const clampCenter = (c: number) => Math.max(minCenter, Math.min(maxCenter, c));

  if (mode !== 'weld') {
    return [clampCenter(x1) - x1, 0];
  }

  const minDist = HANDLE_PILL_W + HANDLE_PILL_GAP;
  const tight = Math.abs(x2 - x1) < minDist;
  let c1 = clampCenter(tight ? x1 - HANDLE_PILL_HALF - 4 : x1);
  let c2 = clampCenter(tight ? x2 + HANDLE_PILL_HALF + 4 : x2);
  if (c2 - c1 < minDist) {
    c2 = Math.min(maxCenter, c1 + minDist);
    if (c2 - c1 < minDist) {
      c1 = Math.max(minCenter, c2 - minDist);
    }
  }
  return [c1 - x1, c2 - x2];
}

function buildPayoffLabels(mode: 'shield' | 'weld', series: PayoffSeries, shieldOn: boolean, y: (v: number) => number): EndLabel[] {
  const last = series.xs.length - 1;
  if (mode === 'weld') {
    return [
      { y: y(series.a[last]), text: `Range Band ${sUsd(series.a[last])}`, tone: 'ink' },
      { y: y(0), text: 'Hold USDC $0', tone: 'muted' },
    ];
  }
  const labels: EndLabel[] = [{ y: y(series.b[last]), text: `Without ${sUsd(series.b[last])}`, tone: 'danger' }];
  if (shieldOn) {
    labels.push(
      { y: y(series.a[last]), text: `With Shield ${sUsd(series.a[last])}`, tone: 'accent' },
      { y: y(series.c[last]), text: `Shield alone ${sUsd(series.c[last])}`, tone: 'muted' },
    );
  }
  return labels;
}

function StrikeHandle({
  which,
  mode,
  side = 'long',
  k,
  strikes,
  xPos,
  top,
  bot,
  dx,
  onPointerDown,
  onSelect,
}: {
  which: 1 | 2;
  mode: 'shield' | 'weld';
  side?: 'long' | 'short';
  k: number;
  strikes: number[];
  xPos: number;
  top: number;
  bot: number;
  dx: number;
  onPointerDown: (e: ReactPointerEvent<SVGGElement>) => void;
  onSelect: (v: number) => void;
}) {
  const label = which === 1 ? (mode === 'shield' ? (side === 'short' ? 'Shield ceiling' : 'Shield floor') : 'Range low') : 'Range high';
  const minVal = which === 1 ? strikes[0] : strikes[Math.min(1, strikes.length - 1)];
  const maxVal = which === 1 ? (mode === 'shield' ? strikes[strikes.length - 1] : strikes[Math.max(0, strikes.length - 2)]) : strikes[strikes.length - 1];

  return (
    <g
      className="handle"
      transform={`translate(${xPos},0)`}
      tabIndex={0}
      role="slider"
      aria-label={label}
      aria-valuenow={k}
      aria-valuemin={minVal}
      aria-valuemax={maxVal}
      onPointerDown={onPointerDown}
      onKeyDown={stepStrikeByKey(strikes, k, onSelect)}
    >
      <line y1={top} y2={bot} strokeDasharray="2 3" />
      <rect x={-HANDLE_PILL_HALF + dx} y={top - 22} width={HANDLE_PILL_W} height={20} rx={10} />
      <text x={dx} y={top - 8} textAnchor="middle">
        ${fixed(k, k % 1 ? 1 : 0)}
      </text>
      <rect className="hit" x={-10} y={top} width={20} height={bot - top} />
    </g>
  );
}

/** Settlement payoff chart for Crash Shield and Range Band modes. */
export function PayoffChart({ mode, side = 'long', series, xDomain, k1, k2, liq, spot, onStrike, strikes, shieldOn, tags }: PayoffChartProps) {
  const isShort = side === 'short';
  const [wrap, W] = useWidth<HTMLDivElement>(900);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const H1 = Math.max(220, Math.min(330, Math.round(W * 0.36)));
  const H = MARGIN.t + H1 + 26;
  const top = MARGIN.t;
  const bot = MARGIN.t + H1;
  const x = lin(xDomain[0], xDomain[1], MARGIN.l, W - MARGIN.r);

  const all = mode === 'shield' ? [...series.a, ...series.b, ...series.c] : series.a;
  const lo = Math.min(0, ...all);
  const hi = Math.max(0, ...all);
  const pad = (hi - lo) * 0.1 || 100;
  const y = lin(lo - pad, hi + pad, bot, top);
  const grid = refLines(lo - pad, hi + pad);

  const drag1 = useSvgDrag(svgRef, 'x', (px) => x.invert(px), (v) => onStrike(1, v));
  const drag2 = useSvgDrag(svgRef, 'x', (px) => x.invert(px), (v) => onStrike(2, v));
  const pts = (ys: number[]) => linePath(series.xs.map((xv, i) => [x(xv), y(ys[i])]));
  const labels = placeEndLabels(buildPayoffLabels(mode, series, shieldOn, y), top, bot);
  const [dx1, dx2] = computeHandleOffsets(mode, x(k1), x(k2), W);

  return (
    <div ref={wrap} className="payoff">
      <svg ref={svgRef} className="chart" width={W} height={H} role="img" aria-label="Profit or loss at each SOL settlement price">
        <rect x={x(k1)} y={top} width={Math.max(0, x(k2) - x(k1))} height={bot - top} fill="rgb(255 255 255 / 0.03)" />
        {grid.map((t) => (
          <g key={t}>
            <line className="grid" x1={MARGIN.l} x2={W - MARGIN.r} y1={y(t)} y2={y(t)} />
            <text x={MARGIN.l - 8} y={y(t) + 3.5} textAnchor="end">
              {usdCompact(t)}
            </text>
          </g>
        ))}
        <g>
          <line className="axis" x1={MARGIN.l} x2={W - MARGIN.r} y1={y(0)} y2={y(0)} />
          <text x={MARGIN.l - 8} y={y(0) + 3.5} textAnchor="end">
            $0
          </text>
        </g>
        {ticks(xDomain[0], xDomain[1], 8).map((t) => (
          <text key={t} x={x(t)} y={bot + 17} textAnchor="middle">
            ${t}
          </text>
        ))}

        {mode === 'shield' && shieldOn && <path className="series" data-tone="muted" data-dash="" d={pts(series.c)} />}
        {mode === 'shield' && <path className="series" data-tone="danger" d={pts(series.b)} />}
        {(mode !== 'shield' || shieldOn) && <path className="series" data-tone={mode === 'shield' ? 'accent' : undefined} d={pts(series.a)} />}

        {labels.map((l) => (
          <text key={l.text} className="end-label" data-tone={l.tone} x={W - MARGIN.r + 8} y={l.y + 4}>
            {l.text}
          </text>
        ))}

        <line x1={x(spot)} x2={x(spot)} y1={top} y2={bot} stroke="var(--ink-2)" strokeWidth={1} opacity={0.5} />
        <text x={x(spot) + 5} y={bot - 6} style={{ fill: 'var(--ink-2)' }}>
          now ${spot.toFixed(2)}
        </text>
        {mode === 'shield' &&
          (liq >= xDomain[0] && liq <= xDomain[1] ? (
            <g>
              <line x1={x(liq)} x2={x(liq)} y1={top} y2={bot} stroke="var(--down)" strokeWidth={1} strokeDasharray="1 3" />
              <text
                x={isShort ? x(liq) + 5 : x(liq) - 5}
                y={top + 14}
                textAnchor={isShort ? 'start' : 'end'}
                style={{ fill: 'var(--down)' }}
              >
                closes at ${liq.toFixed(2)}
              </text>
            </g>
          ) : liq < xDomain[0] ? (
            <text x={MARGIN.l + 6} y={top + 14} style={{ fill: 'var(--down)' }}>
              ← closes at ${liq.toFixed(2)}
            </text>
          ) : (
            <text x={W - MARGIN.r - 6} y={top + 14} textAnchor="end" style={{ fill: 'var(--down)' }}>
              closes at ${liq.toFixed(2)} →
            </text>
          ))}

        <StrikeHandle which={1} mode={mode} side={side} k={k1} strikes={strikes} xPos={x(k1)} top={top} bot={bot} dx={dx1} onPointerDown={drag1.onPointerDown} onSelect={(v) => onStrike(1, v)} />
        {mode === 'weld' && (
          <StrikeHandle which={2} mode={mode} side={side} k={k2} strikes={strikes} xPos={x(k2)} top={top} bot={bot} dx={dx2} onPointerDown={drag2.onPointerDown} onSelect={(v) => onStrike(2, v)} />
        )}
      </svg>
      <div className="pc-keys">
        <span className="k">Drag the {mode === 'shield' ? (isShort ? 'ceiling' : 'floor') : 'range ends'} · snaps to strikes</span>
        <span className="sp" />
        {tags}
      </div>
    </div>
  );
}
