import { lin, linePath, useWidth } from '../ui';

export type SparkTone = 'up' | 'down' | 'flat' | 'signal' | 'watch' | 'danger' | 'ink';

const TONE_COLOR: Record<SparkTone, string> = {
  up: 'var(--up)',
  signal: 'var(--up)',
  down: 'var(--down)',
  flat: 'var(--ink-2)',
  watch: 'var(--watch)',
  danger: 'var(--danger)',
  ink: 'var(--ink)',
};

export interface SparkProps {
  values: number[];
  tone: SparkTone;
  className: string;
  height?: number;
  width?: number;
  fallbackWidth?: number;
  slots?: number;
  domain?: readonly [number, number];
  marks?: Array<{ v: number; tone: string }>;
  label?: string;
}

/** Shared SVG sparkline used by Flow Guard (.fg-spark) and Portfolio (.pf-spark). */
export function Spark({
  values,
  tone,
  className,
  height = 56,
  width,
  fallbackWidth = 240,
  slots,
  domain,
  marks,
  label,
}: SparkProps) {
  const [ref, measured] = useWidth<HTMLDivElement>(fallbackWidth);
  const w = width ?? measured;
  const fixedSlots = slots != null;

  const lo = domain ? domain[0] : Math.min(...values);
  const hi = domain ? domain[1] : Math.max(...values);
  const pad = domain ? 0 : (hi - lo || 1) * 0.1;

  const x = fixedSlots ? lin(0, slots - 1, 0, w) : lin(0, Math.max(1, values.length - 1), 3, w - 3);
  const y = lin(lo - pad, hi + pad, height - 3, fixedSlots ? 4 : 3);
  const offset = fixedSlots ? slots - values.length : 0;

  const pts = values.map((v, i) => {
    const clamped = domain ? Math.max(lo, Math.min(hi, v)) : v;
    return [x(offset + i), y(clamped)] as [number, number];
  });
  const col = TONE_COLOR[tone];

  return (
    <div ref={ref} className={className}>
      <svg
        className="chart"
        width={w}
        height={height}
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      >
        {marks?.map((m) => (
          <line key={m.v} x1={0} x2={w} y1={y(m.v)} y2={y(m.v)} stroke={m.tone} strokeDasharray="3 4" strokeOpacity={0.6} />
        ))}
        {pts.length > 1 && (
          <>
            {tone !== 'flat' && hi - lo > 0 && (
              <path d={`${linePath(pts)}L${pts[pts.length - 1][0]},${height}L${pts[0][0]},${height}Z`} fill={col} fillOpacity={0.12} />
            )}
            <path d={linePath(pts)} fill="none" stroke={col} strokeWidth={1.8} strokeLinejoin="round" />
            <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={3} fill={col} />
          </>
        )}
      </svg>
    </div>
  );
}
