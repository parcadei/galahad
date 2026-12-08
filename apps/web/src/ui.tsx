import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/* ---------- Formatting ---------- */

export const usd = (n: number, digits = 2) =>
  `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const usdCompact = (n: number) =>
  `${n < 0 ? '−' : ''}$${Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(Math.abs(n))}`;
/** Dollar mark values: whole dollars from $100 up, cents below — a $0.48 pool never prints as $0. */
export const usdMark = (n: number) => usd(n, Math.abs(n) < 100 ? 2 : 0);
export const pct = (p: number, digits = 1) => `${(p * 100).toFixed(digits)}%`;
export const signed = (n: number, digits = 2, suffix = '') => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(digits)}${suffix}`;
export const fixed = (n: number, digits = 2) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/* ---------- Scales & paths ---------- */

export const lin = (d0: number, d1: number, r0: number, r1: number) => {
  const k = (r1 - r0) / (d1 - d0 || 1);
  const f = (x: number) => r0 + (x - d0) * k;
  f.invert = (y: number) => d0 + (y - r0) / k;
  return f;
};

export const linePath = (pts: Array<[number, number]>) =>
  pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');

export function ticks(lo: number, hi: number, count = 5) {
  const span = hi - lo;
  const raw = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

/** Element width via ResizeObserver, so SVG text never scales with the viewBox. */
export function useWidth<T extends HTMLElement>(fallback = 600) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth || fallback);
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, width] as const;
}

/** requestAnimationFrame-driven playhead for replays. */
export function usePlayhead(length: number, stepsPerSecond: number, playing: boolean, onEnd: () => void) {
  const [t, setT] = useState(0);
  const endRef = useRef(onEnd);
  endRef.current = onEnd;
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const loop = (now: number) => {
      acc += ((now - last) / 1000) * stepsPerSecond;
      last = now;
      if (acc >= 1) {
        const inc = Math.floor(acc);
        acc -= inc;
        setT((v) => {
          const next = Math.min(length - 1, v + inc);
          if (next >= length - 1) queueMicrotask(() => endRef.current());
          return next;
        });
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, length, stepsPerSecond]);
  return [t, setT] as const;
}

/** Shared click-outside / Escape dismissal for popovers anchored inside `ref`. */
export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/* ---------- Primitives ---------- */

export function Seg<T extends string | number>({
  value,
  options,
  onChange,
  label,
  size,
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; title?: string }>;
  onChange: (v: T) => void;
  label: string;
  size?: 'sm';
}) {
  return (
    <div className="seg" role="group" aria-label={label} data-size={size}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={o.value === value} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  display,
  tone,
  hint,
}: {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  display: ReactNode;
  tone?: 'danger' | 'warning';
  hint?: ReactNode;
}) {
  const p = ((value - min) / (max - min)) * 100;
  return (
    <label className="field">
      <span className="field-top">
        <span>{label}</span>
        <output>{display}</output>
      </span>
      <input
        type="range"
        aria-label={typeof label === 'string' ? label : undefined}
        min={min}
        max={max}
        step={step}
        value={value}
        data-tone={tone}
        style={{ '--pct': `${p}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <span className="micro faint">{hint}</span>}
    </label>
  );
}

export type Tone = 'success' | 'warning' | 'danger' | 'info' | undefined;

export const Badge = ({ tone, children, title }: { tone?: Tone; children: ReactNode; title?: string }) => (
  <span className="badge" data-tone={tone} title={title}>
    {children}
  </span>
);

/** One cell of a flat KPI strip: micro key, 14px mono value, optional sub-line. */
export function Kpi({ k, v, s, tone, title }: { k: ReactNode; v: ReactNode; s?: ReactNode; tone?: 'up' | 'down' | 'warn'; title?: string }) {
  return (
    <div className="kpi" title={title}>
      <span className="kpi-k">{k}</span>
      <span className={`kpi-v num ${tone ?? ''}`}>{v}</span>
      {s != null && <span className="kpi-s">{s}</span>}
    </div>
  );
}

/**
 * Stephen Few bullet graph: one thin track, the measure as a fill, an optional faded "ghost" measure,
 * a crimson danger tick and a strong target tick. Doubles as a plain meter when no ticks are given.
 */
export function Bullet({
  value,
  max,
  label,
  tone,
  ghost,
  target,
  danger,
}: {
  value: number | null;
  max: number;
  label: string;
  tone?: Tone;
  ghost?: number | null;
  target?: number;
  danger?: number;
}) {
  const w = (v: number) => `${Math.max(0, Math.min(1, v / max)) * 100}%`;
  return (
    <div className="bullet" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value ?? 0}>
      {ghost != null && <i data-ghost data-tone={tone} style={{ width: w(ghost) }} />}
      {value != null && <i data-tone={tone} style={{ width: w(value) }} />}
      {danger != null && <b data-kind="danger" style={{ left: w(danger) }} />}
      {target != null && <b data-kind="target" style={{ left: w(target) }} />}
    </div>
  );
}

/** Accessible on/off switch: a visually hidden checkbox drives the track. */
export function Switch({ on, onChange, children, title, signal }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode; title?: string; signal?: boolean }) {
  return (
    <label className="switch-row" title={title}>
      <input type="checkbox" role="switch" className="sr" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" data-on={on || undefined} data-signal={signal || undefined} aria-hidden="true" />
      {children}
    </label>
  );
}

export type PillTone = 'safe' | 'watch' | 'danger' | 'up' | 'down' | 'prot' | 'live' | 'scen' | 'illus' | 'model' | 'venue';

/** State pill: meaning rides on a glyph and a word as well as colour. */
export function Pill({ tone, children, title }: { tone?: PillTone; children: ReactNode; title?: string }) {
  const glyph =
    tone === 'safe' ? <Icon.Safe /> : tone === 'watch' ? <Icon.Watch /> : tone === 'danger' ? <Icon.Danger /> : tone === 'prot' ? <Icon.ShieldFill /> : tone === 'live' ? <span className="live-dot" aria-hidden="true" /> : null;
  return (
    <span className="pill" data-tone={tone} title={title}>
      {glyph}
      {children}
    </span>
  );
}

/** Price change: mint ▲ / coral ▼ with a real sign — never the protection green. */
export function Change({ v, digits = 1, suffix = '%' }: { v: number; digits?: number; suffix?: string }) {
  const dir = v > 0 ? 'up' : v < 0 ? 'down' : undefined;
  return (
    <span className={`num ${dir ?? 'muted'}`}>
      <span aria-hidden="true">{v > 0 ? '▲ ' : v < 0 ? '▼ ' : ''}</span>
      {signed(v, digits, suffix)}
    </span>
  );
}

/**
 * ⓘ disclosure: a click-to-open, fixed-position popover so long explanations, formulas and fee breakdowns
 * stay one tap away without occupying primary real estate (and never clip inside scrolling panes).
 */
export function Info({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  const { open, setOpen, ref } = usePopover<HTMLSpanElement>();
  const btn = useRef<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const width = wide ? 340 : 272;

  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r) return;
      const h = pop.current?.offsetHeight ?? 0;
      const left = Math.min(window.innerWidth - width - 8, Math.max(8, r.left + r.width / 2 - width / 2));
      const below = r.bottom + 6;
      const top = below + h > window.innerHeight - 8 && r.top - h - 6 > 8 ? r.top - h - 6 : below;
      setPos({ top, left });
    };
    place();
    const raf = requestAnimationFrame(place);
    const close = (e: Event) => !pop.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open, width, setOpen]);

  return (
    <span ref={ref} className="info">
      <button ref={btn} type="button" className="info-btn" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon.Info />
      </button>
      {open && (
        <div ref={pop} className="info-pop" role="dialog" aria-label={label} style={{ width, top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}>
          {children}
        </div>
      )}
    </span>
  );
}

/** Keyboard + pointer draggable vertical handle on an SVG chart (x-axis value). */
export function useDragX(svgRef: React.RefObject<SVGSVGElement | null>, toValue: (x: number) => number, onChange: (v: number) => void) {
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);
  return {
    onPointerDown(e: React.PointerEvent<SVGGElement>) {
      const svg = svgRef.current;
      if (!svg) return;
      cleanupRef.current?.();
      e.currentTarget.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const r = svg.getBoundingClientRect();
        onChange(toValue(ev.clientX - r.left));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        cleanupRef.current = null;
      };
      cleanupRef.current = up;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
  };
}

/* ---------- Icons (1.4px stroke, 16px grid) ---------- */

const I = ({ d, size = 16 }: { d: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);

export const Icon = {
  Shield: () => <I d={<><path d="M8 1.75 13.25 3.6v4.15c0 3.1-2.15 5.4-5.25 6.5-3.1-1.1-5.25-3.4-5.25-6.5V3.6Z" /><path d="M8 4.5v7M5.6 6.9h4.8" /></>} />,
  Wallet: () => <I d={<><rect x="1.75" y="3.75" width="12.5" height="9.5" rx="1.75" /><path d="M1.75 6.25h12.5M10.5 9.5h1.25" /></>} />,
  Close: () => <I d={<path d="m4 4 8 8M12 4l-8 8" />} />,
  Play: () => <I d={<path d="M4.75 3.2v9.6a.5.5 0 0 0 .76.43l7.7-4.8a.5.5 0 0 0 0-.86l-7.7-4.8a.5.5 0 0 0-.76.43Z" />} />,
  Pause: () => <I d={<><path d="M5.25 3.25v9.5M10.75 3.25v9.5" /></>} />,
  Reset: () => <I d={<><path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.8" /><path d="M2.5 2.5v2.75h2.75" /></>} />,
  Check: () => <I d={<path d="m3.5 8.5 3 3 6-7" />} />,
  Bolt: () => <I d={<path d="M8.75 1.75 3.5 9h4l-.75 5.25L12.5 7h-4Z" />} />,
  Chevron: () => <I d={<path d="m6 4 4 4-4 4" />} />,
  Exit: () => <I d={<><path d="M6.5 2.75H3.75v10.5H6.5" /><path d="M7 8h6.25M10.5 5.25 13.25 8l-2.75 2.75" /></>} />,
  Gear: () => (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ),
  Receipt: () => <I d={<><path d="M3.75 1.75h8.5v12.5l-1.7-1.1-1.7 1.1-1.7-1.1-1.7 1.1-1.7-1.1Z" /><path d="M6 5.25h4M6 8h4M6 10.75h2.5" /></>} />,
  Info: () => <I size={14} d={<><circle cx="8" cy="8" r="6.25" /><path d="M8 7.25v3.75M8 5v.01" /></>} />,
  Search: () => <I d={<><circle cx="7.25" cy="7.25" r="4.75" /><path d="m10.75 10.75 3.5 3.5" /></>} />,
  Sun: () => <I d={<><circle cx="8" cy="8" r="2.75" /><path d="M8 1.75v1.5M8 12.75v1.5M14.25 8h-1.5M3.25 8h-1.5M12.4 3.6l-1.05 1.05M4.65 11.35 3.6 12.4M12.4 12.4l-1.05-1.05M4.65 4.65 3.6 3.6" /></>} />,
  Moon: () => <I d={<path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85Z" />} />,
  Safe: () => <I size={12} d={<><circle cx="8" cy="8" r="6.5" /><path d="m5 8.2 2.1 2.1 4-4.3" /></>} />,
  Watch: () => <I size={12} d={<><circle cx="8" cy="8" r="6.5" /><path d="M8 4.5v3.8l2.4 1.5" /></>} />,
  Danger: () => <I size={12} d={<><path d="M8 1.9 14.6 13.6H1.4Z" /><path d="M8 6.2v3.4M8 11.6v.01" /></>} />,
  ShieldFill: () => (
    <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden="true">
      <path d="M6 .9 10.6 2.7v3.2c0 2.6-1.9 4.5-4.6 5.3C3.3 10.4 1.4 8.5 1.4 5.9V2.7z" fill="currentColor" />
    </svg>
  ),
  Share: () => <I d={<><path d="M8 2.25v7.5M5 5l3-2.75L11 5" /><path d="M3.25 9.5v3.25a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V9.5" /></>} />,
  Copy: () => <I d={<><rect x="5.25" y="5.25" width="8.5" height="8.5" rx="1.5" /><path d="M3.25 10.75h-1a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v1" /></>} />,
  Download: () => <I d={<><path d="M8 2.25v7.5M5 7l3 2.75L11 7" /><path d="M2.75 12.75h10.5" /></>} />,
  Back: () => <I d={<path d="M10.5 3.5 5.5 8l5 4.5" />} />,
};

/** Sidebar / tab-bar view icons (22px grid). */
const V = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
export const ViewIcon = {
  trade: () => (
    <V>
      <path d="M6 4v14M11 3v16M16 6v10" />
      <rect x="4.2" y="7" width="3.6" height="6" rx="1" fill="currentColor" stroke="none" />
      <rect x="9.2" y="5.5" width="3.6" height="9" rx="1" />
      <rect x="14.2" y="8" width="3.6" height="5" rx="1" fill="currentColor" stroke="none" />
    </V>
  ),
  predict: () => (
    <V>
      <circle cx="11" cy="11" r="8" />
      <circle cx="11" cy="11" r="4.4" />
      <circle cx="11" cy="11" r="1.2" fill="currentColor" />
    </V>
  ),
  protect: () => (
    <V>
      <path d="M11 2.5 18 5.3v4.9c0 4-2.9 6.9-7 8.2-4.1-1.3-7-4.2-7-8.2V5.3z" />
      <path d="m7.8 10.8 2.3 2.3 4.1-4.4" />
    </V>
  ),
  portfolio: () => (
    <V>
      <rect x="3" y="6" width="16" height="12" rx="3" />
      <path d="M8 6V4.5h6V6M3 11h16" />
      <path d="M14.5 13.6h1.6" />
    </V>
  ),
  profile: () => (
    <V>
      <circle cx="11" cy="7.8" r="3.4" />
      <path d="M4.5 18.2c.6-3.3 3.2-5 6.5-5s5.9 1.7 6.5 5" />
    </V>
  ),
  learn: () => (
    <V>
      <path strokeWidth={1.7} d="M11 6C8.6 4.3 5.8 4 2.8 5v12c3-1 5.8-.7 8.2 1 2.4-1.7 5.2-2 8.2-1V5c-3-1-5.8-.7-8.2 1Zm0 0v12" />
    </V>
  ),
  feeds: () => (
    <V>
      <path d="M4 15.5a9 9 0 0 1 14 0" />
      <path d="M7 12.5a5 5 0 0 1 8 0" />
      <circle cx="11" cy="16" r="1.4" fill="currentColor" stroke="none" />
    </V>
  ),
  proof: () => (
    <V>
      <path d="M11 2.5 18 5.3v4.9c0 4-2.9 6.9-7 8.2-4.1-1.3-7-4.2-7-8.2V5.3z" />
      <path d="M7.6 10.6 10 13l4.4-4.6" />
    </V>
  ),
  settings: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.96} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ),
  tour: () => (
    <V>
      <circle cx="11" cy="11" r="8" />
      <path d="M8.9 8.7a2.2 2.2 0 1 1 3.3 1.9c-.8.4-1.2 1-1.2 1.8v.4" />
      <circle cx="11" cy="15.5" r="0.8" fill="currentColor" stroke="none" />
    </V>
  ),
  panelLeft: () => (
    <V>
      <rect x="3" y="4" width="16" height="14" rx="2.5" />
      <path d="M8.5 4v14" />
      <path d="m14.2 9-2.2 2 2.2 2" />
    </V>
  ),
  panelRight: () => (
    <V>
      <rect x="3" y="4" width="16" height="14" rx="2.5" />
      <path d="M8.5 4v14" />
      <path d="m12.3 9 2.2 2-2.2 2" />
    </V>
  ),
};

/** Galahad mark: the Emerald desk ring — an open emerald arc around a closed core. */
export const GalahadMark = ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden="true">
    <circle cx="11" cy="11" r="9" fill="none" stroke="var(--signal)" strokeWidth="2.4" strokeDasharray="44 13" transform="rotate(-50 11 11)" />
    <circle cx="11" cy="11" r="4.2" fill="none" stroke="var(--signal)" strokeWidth="2.4" />
  </svg>
);
