import type { ReactNode } from 'react';
import { ENGINE, normInv, type VolSmile } from '../../data/math';
import { Info, fixed, lin, linePath, signed, ticks, useWidth } from '../../ui';
import { placeEndLabels, type BamotData, type BamotGridPoint, type BamotListing, type TradeQuote } from './tradeUtils';

export interface BamotChartProps {
  xDomain: [number, number];
  spot: number;
  bamot: BamotData;
  smile: VolSmile;
  ladder: TradeQuote[];
  tags: ReactNode;
}

const MARGIN = { l: 58, r: 156, t: 28 };
const GAUGE_GAP = 34;
const GAUGE_HEIGHT = 92;
const PROB_GRID = [0.25, 0.5, 0.75];

function bandPath(
  grid: BamotGridPoint[],
  x: (v: number) => number,
  bounds: (g: BamotGridPoint) => [number, number],
  yy: (v: number) => number,
) {
  if (grid.length < 2) return '';
  const upper = linePath(grid.map((g) => [x(g.k), yy(bounds(g)[1])]));
  const lower = grid
    .slice()
    .reverse()
    .map((g) => `L${x(g.k).toFixed(1)},${yy(bounds(g)[0]).toFixed(1)}`)
    .join('');
  return `${upper}${lower}Z`;
}

function clampProbit(p: number) {
  if (!Number.isFinite(p)) return 0;
  return Math.max(-2.6, Math.min(2.6, normInv(Math.max(1e-9, Math.min(1 - 1e-9, p)))));
}

function BamotGauge({
  W,
  gTop,
  gBot,
  x,
  bamot,
  ladder,
  smile,
}: {
  W: number;
  gTop: number;
  gBot: number;
  x: (v: number) => number;
  bamot: BamotData;
  ladder: TradeQuote[];
  smile: VolSmile;
}) {
  const gy = lin(-2.6, 2.6, gBot, gTop);
  return (
    <g aria-label="Odds gauge on a standard-normal scale">
      <text x={MARGIN.l} y={gTop - 10} textAnchor="start" style={{ fill: 'var(--ink-2)' }}>
        Odds gauge
      </text>
      <line className="axis" x1={MARGIN.l} x2={W - MARGIN.r} y1={gy(0)} y2={gy(0)} />
      {[-2, 0, 2].map((t) => (
        <text key={t} x={MARGIN.l - 8} y={gy(t) + 3.5} textAnchor="end">
          {t > 0 ? `+${t}` : t}
        </text>
      ))}
      <path d={bandPath(bamot.grid, x, (g) => [clampProbit(g.lo), clampProbit(g.hi)], gy)} fill="rgb(255 255 255 / 0.07)" stroke="none" />
      <path className="series" data-tone="muted" d={linePath(bamot.grid.map((g) => [x(g.k), gy(clampProbit(g.model))]))} />
      <path className="series" d={linePath(ladder.map((p) => [x(p.strike), gy(clampProbit(p.priceYes))]))} style={{ strokeWidth: 1 }} />
      {bamot.listed.map(({ pool, r }) => {
        const cx = x(pool.strike);
        const cy = gy(clampProbit(pool.priceYes));
        return (
          <rect
            key={pool.strike}
            x={cx - 3}
            y={cy - 3}
            width={6}
            height={6}
            fill={r.wedgePp > 0 ? 'var(--watch)' : 'var(--ink)'}
            transform={`rotate(45 ${cx} ${cy})`}
          />
        );
      })}
      <text className="end-label" data-tone="muted" x={W - MARGIN.r + 8} y={gy(0) + 4}>
        vol {(smile.atmVol * 100).toFixed(0)}% · {(smile.tYears * 365).toFixed(1)} d
      </text>
    </g>
  );
}

/** Dedicated options-implied bounds chart + standard-normal odds gauge. */
export function BamotChart({ xDomain, spot, bamot, smile, ladder, tags }: BamotChartProps) {
  const [wrap, W] = useWidth<HTMLDivElement>(900);
  const H1 = Math.max(220, Math.min(330, Math.round(W * 0.36)));
  const H = MARGIN.t + H1 + GAUGE_GAP + GAUGE_HEIGHT + 26;
  const top = MARGIN.t;
  const bot = MARGIN.t + H1;
  const gTop = bot + GAUGE_GAP;
  const gBot = gTop + GAUGE_HEIGHT;
  const x = lin(xDomain[0], xDomain[1], MARGIN.l, W - MARGIN.r);
  const y = lin(0, 1, bot, top);

  const lastGrid = bamot.grid.at(-1);
  const labels = placeEndLabels(
    lastGrid
      ? [
          { y: y(lastGrid.hi), text: 'Fair-odds band', tone: 'ink' },
          { y: y(lastGrid.model), text: 'Options-implied odds', tone: 'muted' },
        ]
      : [],
    top,
    bot,
  );

  return (
    <div ref={wrap} className="payoff">
      <svg className="chart" width={W} height={H} role="img" aria-label="Fair-odds band across SOL strikes">
        {PROB_GRID.map((t) => (
          <g key={t}>
            <line className="grid" x1={MARGIN.l} x2={W - MARGIN.r} y1={y(t)} y2={y(t)} />
            <text x={MARGIN.l - 8} y={y(t) + 3.5} textAnchor="end">
              {Math.round(t * 100)}%
            </text>
          </g>
        ))}
        <line className="axis" x1={MARGIN.l} x2={W - MARGIN.r} y1={bot} y2={bot} />
        {ticks(xDomain[0], xDomain[1], 8).map((t) => (
          <text key={t} x={x(t)} y={gBot + 17} textAnchor="middle">
            ${t}
          </text>
        ))}

        <path d={bandPath(bamot.grid, x, (g) => [g.lo, g.hi], y)} fill="rgb(255 255 255 / 0.07)" stroke="var(--ink-2)" strokeWidth={0.75} strokeOpacity={0.6} />
        <path className="series" data-tone="muted" data-dash="" d={linePath(bamot.grid.map((g) => [x(g.k), y(g.model)]))} />
        {bamot.listed.map(({ pool, r }) => {
          const out = r.wedgePp > 0;
          const cx = x(pool.strike);
          return (
            <g key={pool.strike}>
              {out && <line x1={cx} x2={cx} y1={y(r.livePrice)} y2={y(r.livePrice > r.pMax ? r.pMax : r.pMin)} stroke="var(--watch)" strokeWidth={1.5} />}
              <circle cx={cx} cy={y(r.livePrice)} r={out ? 4.5 : 3.5} fill={out ? 'var(--watch)' : 'var(--ink)'} stroke="var(--panel)" strokeWidth={1.5} />
              {out && (
                <text x={cx + 8} y={y(r.livePrice) - 6} style={{ fill: 'var(--watch)' }}>
                  {signed(r.wedgePp, 1, ' pts')}
                </text>
              )}
            </g>
          );
        })}

        {labels.map((l) => (
          <text key={l.text} className="end-label" data-tone={l.tone} x={W - MARGIN.r + 8} y={l.y + 4}>
            {l.text}
          </text>
        ))}

        <line x1={x(spot)} x2={x(spot)} y1={top} y2={bot} stroke="var(--ink-2)" strokeWidth={1} opacity={0.5} />
        <text x={x(spot) + 5} y={bot - 6} style={{ fill: 'var(--ink-2)' }}>
          now ${spot.toFixed(2)}
        </text>

        <BamotGauge W={W} gTop={gTop} gBot={gBot} x={x} bamot={bamot} ladder={ladder} smile={smile} />
      </svg>
      <div className="pc-keys">
        <span className="sp" />
        {tags}
      </div>
    </div>
  );
}

export function WedgeTable({ listed, gridStep, wedges }: { listed: BamotListing[]; gridStep: number; wedges: number }) {
  return (
    <div className="stack tight" style={{ marginTop: 6 }}>
      <div className="row between">
        <span className="small">
          <b className="strong">{wedges ? `${wedges} price${wedges > 1 ? 's' : ''} outside the fair band` : 'All prices inside the fair band'}</b> · {listed.length} strikes
        </span>
        <span className="row" style={{ gap: 6 }}>
          <Info label="How the fair-odds band is built">
            <span>
              The band comes from call spreads on a ${fixed(gridStep)} strike grid (± 0.4 vol points), solved as a 31-state linear program. A live YES price outside it can be locked in against the options market.
            </span>
            <span className="micro faint">{ENGINE.bamot}</span>
          </Info>
        </span>
      </div>
      <table className="tbl">
        <thead>
          <tr>
            <th>Strike</th>
            <th data-n>Fair band</th>
            <th data-n>Listed YES</th>
            <th data-n>Outside by</th>
            <th>How to lock it in · per contract</th>
            <th data-n>Solve</th>
          </tr>
        </thead>
        <tbody>
          {listed.map(({ pool, r }) => {
            const out = r.wedgePp > 0;
            const hedgeText = !out
              ? '—'
              : Math.abs(r.dualSuperhedgeDelta) < 0.0005
                ? 'call-spread only'
                : `${r.direction === 'buy_yes_short_perp' ? 'buy YES · short' : 'buy NO · long'} ${fixed(Math.abs(r.dualSuperhedgeDelta), 4)} SOL`;
            return (
              <tr key={pool.strike} data-active={out || undefined}>
                <td className="num">${fixed(pool.strike, pool.strike % 1 ? 1 : 0)}</td>
                <td data-n className="faint">
                  {(r.pMin * 100).toFixed(1)}–{(r.pMax * 100).toFixed(1)}¢
                </td>
                <td data-n>{(r.livePrice * 100).toFixed(1)}¢</td>
                <td data-n className={out ? 'warn' : 'faint'}>
                  {out ? signed(r.wedgePp, 1, ' pts') : 'inside'}
                </td>
                <td className={out ? undefined : 'faint'}>{hedgeText}</td>
                <td data-n className="faint">
                  {Number.isFinite(r.solveMs) ? `${r.solveMs.toFixed(2)} ms` : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
