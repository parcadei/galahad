import { useMemo, useState } from 'react';
import type { ProofOfCloseReceipt } from '@galahad/shared-types';
import { mulberry32, proofOfClose, type StlOp } from '../../data/math';
import { Badge, Icon, Info, Pill, Seg, Slider, fixed, lin, ticks, useWidth, type Tone } from '../../ui';

const N_SAMPLES = 9;
const SAMPLE_GAP_MS = 30_000;

/** Nine scheduled Pyth samples into the close, seeded from the spot price so they are reproducible. */
function makeSamples(spot: number, closeMs: number): ProofOfCloseReceipt['samples'] {
  const rand = mulberry32(Math.round(spot * 100));
  let p = spot;
  return Array.from({ length: N_SAMPLES }, (_, i) => {
    p += (rand() + rand() + rand() - 1.5) * 0.16;
    // Confidence is a non-negative half-width by construction; the math layer rejects anything else as missing.
    return { timestampMs: closeMs - (N_SAMPLES - 1 - i) * SAMPLE_GAP_MS, price: p, confidence: Math.abs(spot) * (0.00032 + 0.00042 * rand()) };
  });
}

const VERDICT_TONE: Record<ProofOfCloseReceipt['verdict'], Tone> = { YES: 'success', NO: 'danger', INDETERMINATE: 'warning' };
const VERDICT_LABEL: Record<ProofOfCloseReceipt['verdict'], string> = {
  YES: 'YES',
  NO: 'NO',
  INDETERMINATE: 'HOLD · UNCLEAR',
};
const BUFFER_OPTIONS = [
  { value: 1, label: '1× Tight' },
  { value: 2, label: '2× Normal' },
  { value: 3, label: '3× Strict' },
];
const rho = (v: number) => (v === Infinity ? '+∞' : v === -Infinity ? '−∞' : Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(3)}` : '—');
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

function verdictSummary(
  verdict: ProofOfCloseReceipt['verdict'],
  op: StlOp,
  strike: number,
  missingCount: number,
): string {
  const line = `$${fixed(strike)}`;
  if (verdict === 'YES') {
    return op === 'G'
      ? `All 9 error bars clear ${line}, so this market pays YES.`
      : `At least one full bar clears ${line}, so this market pays YES.`;
  }
  if (verdict === 'NO') {
    return op === 'G'
      ? `At least one full bar sits below ${line}, so the All 9 rule fails and pays NO.`
      : `All 9 error bars sit below ${line}, so this market pays NO.`;
  }
  if (missingCount > 0) {
    return `A dropped bar blocks a sure verdict, so Galahad waits instead of guessing.`;
  }
  return op === 'G'
    ? `At least one bar touches ${line}, so Galahad waits instead of guessing.`
    : `No bar clears ${line} cleanly and one touches the line, so Galahad waits.`;
}

export function ProofOfCloseInspector({ spot, closeMs }: { spot: number; closeMs: number }) {
  const [seed, setSeed] = useState(() => ({ spot, base: makeSamples(spot, closeMs) }));
  const [missing, setMissing] = useState<Set<number>>(() => new Set());
  // Start just under the lowest 1× band: a decided YES at 1× that widening k can turn into HOLD · UNCLEAR.
  const [strike, setStrike] = useState(() => Math.floor((Math.min(...seed.base.map((s) => s.price - s.confidence)) - 0.02) * 20) / 20);
  const [k, setK] = useState(1);
  const [op, setOp] = useState<StlOp>('G');
  const [ref, w] = useWidth<HTMLDivElement>(720);

  const samples = useMemo(() => seed.base.map((s, i) => (missing.has(i) ? { ...s, missing: true } : s)), [seed, missing]);
  const receipt = useMemo(() => proofOfClose(strike, samples, op, k), [strike, samples, op, k]);
  const tone = VERDICT_TONE[receipt.verdict];

  const resample = () => {
    setSeed({ spot, base: makeSamples(spot, closeMs) });
    setMissing(new Set());
  };
  const toggle = (i: number) =>
    setMissing((m) => {
      const next = new Set(m);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  // Fixed 3× domain so toggling k resizes the bars, not the axis.
  const lo = Math.min(strike, ...seed.base.map((s) => s.price - 3 * s.confidence));
  const hi = Math.max(strike, ...seed.base.map((s) => s.price + 3 * s.confidence));
  const padY = (hi - lo) * 0.12 || 0.5;
  const h = 340;
  const pad = { l: 92, r: 16, t: 16, b: 36 };
  const x = lin(-0.5, N_SAMPLES - 0.5, pad.l, w - pad.r);
  const y = lin(lo - padY, hi + padY, h - pad.b, pad.t);
  const bw = Math.min(14, (w - pad.l - pad.r) / N_SAMPLES / 3);
  const yt = ticks(lo - padY, hi + padY, 3);
  const grid = yt.length > 3 ? yt.filter((_, i) => i % 2 === 0) : yt;
  const strikeRange = { min: Math.floor((seed.spot - 3) * 4) / 4, max: Math.ceil((seed.spot + 3) * 4) / 4 };
  const decisive = receipt.decisiveSampleIndex === null ? null : samples[receipt.decisiveSampleIndex];

  return (
    <section className="card poc" aria-label="Proof of Close">
      <div className="card-h">
        <h2 className="lg">Proof of Close</h2>
        <span className="row" style={{ gap: 6 }}>
          <Pill tone="scen" title="Simulated Pyth price bars built around today's live SOL price so you can test the settlement rule safely">
            Simulated Pyth feed
          </Pill>
          <button type="button" className="btn" data-size="sm" onClick={resample} title="Generate 9 fresh price snapshots around today's live SOL price">
            <Icon.Reset /> New bars
          </button>
        </span>
      </div>
      <p className="say">
        Before a market pays out, Galahad checks 9 price snapshots built around today&apos;s live SOL price. Each bar shows the price plus its oracle error range. Drag the target line or click any bar to drop it.
      </p>
      <div className="lab-poc">
        <section className="stack lab-poc-rail" aria-label="Proof of Close controls">
          <div className="poc-ctl">
            <Slider label="Target price" value={strike} min={strikeRange.min} max={strikeRange.max} step={0.05} onChange={(v) => Number.isFinite(v) && setStrike(v)} display={`$${fixed(strike)}`} />
            <span className="micro faint poc-help">Price SOL must clear to pay YES.</span>
          </div>
          <div className="field">
            <span className="field-top">Safety buffer</span>
            <Seg label="Safety buffer" size="sm" value={k} onChange={setK} options={BUFFER_OPTIONS} />
            <span className="micro faint poc-help">Widens each bar&apos;s error range to require stronger proof.</span>
          </div>
          <div className="field">
            <span className="field-top">Payout rule</span>
            <Seg
              label="Payout rule"
              size="sm"
              value={op}
              onChange={setOp}
              options={[
                { value: 'G' as StlOp, label: 'All 9 bars', title: 'Every snapshot must clear the target price' },
                { value: 'F' as StlOp, label: 'Any 1 bar', title: 'At least one snapshot must clear the target price' },
              ]}
            />
            <span className="micro faint poc-help">
              {op === 'G' ? 'Every bar must clear the target line.' : 'At least one bar must clear the target line.'}
            </span>
          </div>
          <div className="poc-verdict-box" data-tone={tone}>
            <div className="row between">
              <span className="row" style={{ gap: 4 }}>
                <span className="label">Verdict</span>
                <Info label="How Galahad checks the close" wide>
                  <span>Each bar is a Pyth price snapshot plus its reported error range. Your safety buffer widens that range by 1×, 2×, or 3×.</span>
                  <span>Galahad settles YES only when the whole bar clears the target line, and NO only when it sits below. If a bar touches the line or drops out, Galahad holds the payout instead of guessing.</span>
                  <span className="micro faint">These 9 bars are simulated around today&apos;s SOL price so you can test the rule safely.</span>
                </Info>
              </span>
              <Badge tone={tone} title={receipt.verdict}>{VERDICT_LABEL[receipt.verdict]}</Badge>
            </div>
            <p className="micro poc-verdict-say">{verdictSummary(receipt.verdict, op, strike, missing.size)}</p>
          </div>
          <div className="row between">
            <span className="micro faint">Gap to target (worst / best)</span>
            <span className="num">
              <span className={receipt.rhoLower > 0 ? 'up' : undefined}>{rho(receipt.rhoLower)}</span>
              <span className="faint"> / </span>
              <span className={receipt.rhoUpper <= 0 ? 'down' : undefined}>{rho(receipt.rhoUpper)}</span>
            </span>
          </div>
          <dl className="kv">
            <div>
              <dt>Closest bar</dt>
              <dd>{decisive && receipt.decisiveSampleIndex !== null ? `t${receipt.decisiveSampleIndex} · ${clock(decisive.timestampMs)} UTC` : 'None yet'}</dd>
            </div>
            <div>
              <dt>Dropped bars</dt>
              <dd className={missing.size ? 'warn' : undefined}>
                {missing.size
                  ? [...missing]
                      .sort((a, b) => a - b)
                      .map((i) => `t${i}`)
                      .join(', ')
                  : 'none'}
              </dd>
            </div>
            <div>
              <dt>Rule fingerprint</dt>
              <dd className="num" title={receipt.ruleHash}>
                {`${receipt.ruleHash.slice(0, 8)}…${receipt.ruleHash.slice(-6)}`}
              </dd>
            </div>
          </dl>
        </section>

        <section className="lab-poc-chart" ref={ref} aria-label="Simulated Pyth price bars versus target">
          <svg className="chart" width={w} height={h} role="group" aria-label={`Price bars versus target $${fixed(strike)}, verdict ${VERDICT_LABEL[receipt.verdict]}`}>
            {grid.map((v) => (
              <g key={v}>
                <line className="grid" x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} />
                {Math.abs(y(v) - y(strike)) > 14 && (
                  <text x={pad.l - 8} y={y(v) + 4} textAnchor="end">
                    ${v.toFixed(2)}
                  </text>
                )}
              </g>
            ))}
            <line className="lab-strike" x1={pad.l} x2={w - pad.r} y1={y(strike)} y2={y(strike)} />
            <text x={pad.l - 8} y={y(strike) + 4} textAnchor="end" className="lab-strike-label">
              Target ${strike.toFixed(2)}
            </text>
            {samples.map((s, i) => {
              const cx = x(i);
              const top = s.price + k * s.confidence;
              const bot = s.price - k * s.confidence;
              const state = s.missing ? 'missing' : bot > strike ? 'above' : top < strike ? 'below' : 'straddle';
              const isDecisive = receipt.decisiveSampleIndex === i;
              return (
                <g
                  key={s.timestampMs}
                  className="lab-sample"
                  data-state={state}
                  data-decisive={isDecisive || undefined}
                  role="button"
                  tabIndex={0}
                  aria-pressed={!!s.missing}
                  aria-label={`Snapshot t${i} at ${clock(s.timestampMs)} UTC: ${s.missing ? 'dropped' : `$${fixed(s.price, 3)} plus or minus $${fixed(k * s.confidence, 3)}`}. Press Enter or click to drop or restore.`}
                  onClick={() => toggle(i)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggle(i);
                    }
                  }}
                >
                  <rect className="hit" x={cx - bw * 1.6} y={pad.t} width={bw * 3.2} height={h - pad.t - pad.b} />
                  {s.missing ? (
                    <line className="miss" x1={cx} x2={cx} y1={pad.t} y2={h - pad.b} />
                  ) : (
                    <>
                      <rect className="band" x={cx - bw / 2} y={y(top)} width={bw} height={Math.max(1, y(bot) - y(top))} rx={2} />
                      <line className="mid" x1={cx - bw / 2 - 2} x2={cx + bw / 2 + 2} y1={y(s.price)} y2={y(s.price)} />
                    </>
                  )}
                  {isDecisive && (
                    <rect className="ring" x={cx - bw / 2 - 4} y={s.missing ? pad.t : y(top) - 4} width={bw + 8} height={s.missing ? h - pad.t - pad.b : Math.max(1, y(bot) - y(top)) + 8} rx={4} />
                  )}
                  <text x={cx} y={h - pad.b + 14} textAnchor="middle">
                    t{i}
                  </text>
                  {(w >= 560 || (w >= 340 && i % 2 === 0) || i === 0 || i === N_SAMPLES - 1) && (
                    <text x={cx} y={h - pad.b + 27} textAnchor="middle" className="lab-sample-time">
                      {s.missing ? 'dropped' : clock(s.timestampMs).slice(3)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          <p className="micro faint lab-hint">Click or press Enter on any bar to drop it from the feed. A dropped bar can pause a payout, never flip it.</p>
        </section>
      </div>
    </section>
  );
}
