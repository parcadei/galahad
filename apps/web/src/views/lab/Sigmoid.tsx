import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { SigmoidReplayStep } from '@galahad/shared-types';
import { SIGMOID_SCENARIOS, runSigmoidReplay, sigmoidJumpStress } from '../../data/math';
import { Icon, Info, Pill, Seg, Switch, lin, linePath, pct, ticks, usd, usdCompact, usePlayhead, useWidth } from '../../ui';

const SPEEDS = [
  { value: 12, label: '1×' },
  { value: 24, label: '2×' },
  { value: 48, label: '4×' },
];
const SCENARIO_LABEL: Record<string, { short: string; title: string; say: string }> = {
  cliff: { short: 'Election cliff', title: 'a market that went from 80% to 0% overnight', say: "Odds sat near 80% for weeks, then dropped straight to 0% overnight. A typical 5× bet leaves unpaid debt that cuts winners' payouts. Galahad steps down to 1× before result day so bad debt stays $0." },
  approval: { short: 'Approval jump', title: 'a market that jumped from 15% to 100%', say: 'A long shot jumped straight from 15% to 100%. A typical 5× short leaves unpaid debt. Galahad steps down to 1× before result day so winners keep 100% of payouts.' },
  whipsaw: { short: 'Whip-saw', title: 'a market that swung hard both ways', say: 'Prices swung hard both ways, then settled YES. Both paths settle cleanly with zero unpaid debt.' },
};

type Pick = (s: SigmoidReplayStep) => number;

/** Equity of both ways of holding the bet on one $ axis; shortfall below $0 is washed. */
function EquityChart({ steps, t, catalyst }: { steps: SigmoidReplayStep[]; t: number; catalyst: number }) {
  const [ref, w] = useWidth<HTMLDivElement>(800);
  const h = 230;
  const pad = { l: 56, r: 12, t: 18, b: 22 };
  const n = steps.length;
  const x = lin(0, n - 1, pad.l, w - pad.r);
  const all = steps.flatMap((s) => [s.naiveEquity, s.sigmoidEquity]);
  const lo0 = Math.min(0, ...all);
  const hi0 = Math.max(0, ...all);
  const span = hi0 - lo0 || 1;
  const y = lin(lo0 - span * 0.05, hi0 + span * 0.08, h - pad.b, pad.t);
  const grid = ticks(lo0, hi0, 3).filter((v) => v !== 0).slice(0, 3);
  const upto = (pick: Pick) => steps.slice(0, t + 1).map((s, i) => [x(i), y(pick(s))] as [number, number]);
  const wash = (pick: Pick) => {
    const p = steps.slice(0, t + 1).map((s, i) => [x(i), y(Math.min(0, pick(s)))] as [number, number]);
    return p.length > 1 ? `${linePath(p)}L${p[p.length - 1][0].toFixed(1)},${y(0).toFixed(1)}L${p[0][0].toFixed(1)},${y(0).toFixed(1)}Z` : '';
  };
  const s = steps[t];
  const px = x(t);
  const flip = px > w - pad.r - 160;
  let yG = y(s.sigmoidEquity);
  let yN = y(s.naiveEquity);
  if (Math.abs(yG - yN) < 15) {
    const mid = (yG + yN) / 2;
    const above = yG <= yN;
    yG = mid + (above ? -8 : 8);
    yN = mid + (above ? 8 : -8);
  }
  const lx = flip ? px - 8 : px + 8;
  const anchor = flip ? 'end' : 'start';
  return (
    <div ref={ref}>
      <svg className="chart" width={w} height={h} role="img" aria-label={`Replay step ${t}: Galahad Glidepath ${usd(s.sigmoidEquity)}, typical 5× bet ${usd(s.naiveEquity)}`}>
        {grid.map((v) => (
          <g key={v}>
            <line className="grid" x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} />
            <text x={pad.l - 8} y={y(v) + 4} textAnchor="end">
              {usdCompact(v)}
            </text>
          </g>
        ))}
        <line className="axis" x1={pad.l} x2={w - pad.r} y1={y(0)} y2={y(0)} />
        <text x={pad.l - 8} y={y(0) + 4} textAnchor="end">
          $0
        </text>
        <path d={wash((st) => st.naiveEquity)} fill="var(--danger)" fillOpacity={0.16} />
        <line x1={x(catalyst)} x2={x(catalyst)} y1={pad.t} y2={h - pad.b} stroke="var(--ink-3)" strokeDasharray="3 4" />
        <text x={x(catalyst) + (x(catalyst) > w - 90 ? -6 : 6)} y={pad.t - 4} textAnchor={x(catalyst) > w - 90 ? 'end' : 'start'}>
          result day
        </text>
        <path className="series" data-tone="danger" data-dash="" d={linePath(upto((st) => st.naiveEquity))} />
        <path d={linePath(upto((st) => st.sigmoidEquity))} fill="none" stroke="var(--signal)" strokeWidth={6} opacity={0.35} style={{ filter: 'blur(3px)' }} />
        <path className="series" data-tone="signal" d={linePath(upto((st) => st.sigmoidEquity))} style={{ strokeWidth: 2.4 }} />
        <line x1={px} x2={px} y1={pad.t} y2={h - pad.b} stroke="var(--ink)" strokeOpacity={0.4} />
        <circle cx={px} cy={y(s.naiveEquity)} r={3.5} fill="var(--down)" />
        <circle cx={px} cy={y(s.sigmoidEquity)} r={3.5} fill="var(--signal)" />
        <text className="end-label" data-tone="accent" x={lx} y={yG + 4} textAnchor={anchor}>
          Glidepath {usdCompact(s.sigmoidEquity)}
        </text>
        <text className="end-label" data-tone="danger" x={lx} y={yN + 4} textAnchor={anchor}>
          Typical 5× {usdCompact(s.naiveEquity)}
        </text>
        <text x={pad.l} y={h - 4}>
          Weeks before
        </text>
        <text x={w - pad.r} y={h - 4} textAnchor="end">
          Settled
        </text>
      </svg>
    </div>
  );
}

export function CrashReplay() {
  const [scenarioId, setScenarioId] = useState(SIGMOID_SCENARIOS[0].id);
  // Opens on the finished replay (the result is the point, and nothing moves until asked); Play runs it from the start.
  const [playing, setPlaying] = useState(false);
  const [jumpBeforeFill, setJumpBeforeFill] = useState(false);
  const [speed, setSpeed] = useState(24);
  const scenario = SIGMOID_SCENARIOS.find((s) => s.id === scenarioId) ?? SIGMOID_SCENARIOS[0];
  const replay = useMemo(() => runSigmoidReplay(scenario), [scenario]);
  const jumpStress = useMemo(() => sigmoidJumpStress(scenario), [scenario]);
  const steps = replay.steps;
  const [t, setT] = usePlayhead(steps.length, speed, playing, () => setPlaying(false));
  useEffect(() => setT(steps.length - 1), [scenarioId, steps.length, setT]);
  const s = steps[t];
  const end = steps[steps.length - 1];
  const label = SCENARIO_LABEL[scenario.id] ?? { short: scenario.name, title: scenario.name, say: scenario.subtitle };
  const converted = t >= scenario.catalystStep;
  const adlSum = jumpStress.jump.onlineLearningHaircutsUsd.reduce((sum, v) => sum + v, 0);

  const pick = (id: string) => {
    setScenarioId(id);
    setPlaying(false);
  };

  return (
    <section className="card replay" aria-label="Crash replay">
      <div className="card-h">
        <h2 className="lg">Crash replay: {label.title}</h2>
        <Pill tone="model">Verified replay</Pill>
      </div>
      <p className="say">{label.say}</p>
      <div className="row wrap replay-ctl">
        <Seg label="Crash to replay" size="sm" value={scenarioId} onChange={pick} options={SIGMOID_SCENARIOS.map((x) => ({ value: x.id, label: SCENARIO_LABEL[x.id]?.short ?? x.name, title: x.name }))} />
        <span className="grow" />
        <Pill tone="illus">Illustrative path</Pill>
      </div>
      <EquityChart steps={steps} t={t} catalyst={scenario.catalystStep} />
      <div className="transport">
        <button
          type="button"
          className="btn"
          data-size="sm"
          onClick={() => (t >= steps.length - 1 ? (setT(0), setPlaying(true)) : setPlaying((p) => !p))}
          aria-label={playing ? 'Pause replay' : 'Play replay'}
        >
          {playing ? <Icon.Pause /> : <Icon.Play />}
          {playing ? 'Pause' : t >= steps.length - 1 ? 'Replay' : 'Play'}
        </button>
        <button type="button" className="icon-btn" data-size="sm" onClick={() => (setPlaying(false), setT(0))} aria-label="Back to the start" title="Back to the start">
          <Icon.Reset />
        </button>
        <input
          type="range"
          className="scrub"
          aria-label="Scrub the replay"
          min={0}
          max={steps.length - 1}
          value={t}
          style={{ '--pct': `${(t / (steps.length - 1)) * 100}%` } as CSSProperties}
          onChange={(e) => {
            setPlaying(false);
            setT(Number(e.target.value));
          }}
        />
        <Seg size="sm" label="Replay speed" value={speed} onChange={setSpeed} options={SPEEDS} />
      </div>
      <div className="outc">
        <div className="group">
          <div className="row between">
            <span className="small">A typical 5× bet, left open</span>
            <Pill tone={end.naiveBadDebt > 0 ? 'danger' : 'model'}>{end.naiveBadDebt > 0 ? 'Bad debt' : 'No bad debt'}</Pill>
          </div>
          <div className={`big num ${end.naiveBadDebt > 0 ? 'down' : ''}`}>{end.naiveBadDebt > 0 ? `−${usd(end.naiveBadDebt, 0)}` : usd(0, 0)}</div>
          <p className="small">
            unpaid · <b className="strong num">{pct(end.naiveAdlHaircutPct / 100, 1)}</b> of winners' payouts cut
          </p>
        </div>
        <div className="group outc-g">
          <div className="row between">
            <span className="small">Galahad Glidepath</span>
            <Pill tone={end.sigmoidBadDebt === 0 ? 'prot' : 'danger'}>{end.sigmoidBadDebt === 0 ? 'Protected' : 'Bad debt'}</Pill>
          </div>
          <div className="big num">{usd(end.sigmoidBadDebt, 0)}</div>
          <p className="small">
            bad debt · <b className="strong num">{pct(end.sigmoidAdlHaircutPct / 100, 1)}</b> of payouts cut{scenario.catalystStep < steps.length ? ' · 1× before the result' : ''}
          </p>
        </div>
      </div>
      <div className="row between replay-foot">
        <span className="small">
          At this point: Glidepath leverage <b className="strong num">{s.sigmoidLeverageCap.toFixed(2)}×</b> · {converted ? 'converted to plain 1× holding' : `odds ${pct(s.prob, 0)}`}
        </span>
        <span className="row" style={{ gap: 6 }}>
          <Switch on={jumpBeforeFill} onChange={setJumpBeforeFill}>
            <span className="muted micro">Price jumps before you can sell</span>
          </Switch>
          <Info label="How the replay works" wide>
            <span>A typical 5× bet stays leveraged into result day and blows past zero on a sudden jump, forcing winners to absorb unpaid debt.</span>
            <span>Galahad lowers your leverage cap as result day nears and converts the position to a plain 1× holding before the result, so you can never owe more than you put in.</span>
          </Info>
        </span>
      </div>
      {jumpBeforeFill && (
        <div className="status" data-tone={jumpStress.filled && jumpStress.postConversion.sigmoidTerminalBadDebt === 0 ? 'success' : 'warning'} style={{ marginTop: 8 }}>
          <span className="dot" data-tone={jumpStress.filled ? 'success' : 'warning'} />
          <span>
            If the price gaps straight to the result before any sale: uncovered shortfall <b className="strong num">{usd(jumpStress.jump.uncoveredEndpointShortfall)}</b>, payouts cut <b className="strong num">{usd(adlSum)}</b>.{' '}
            {jumpStress.filled ? (
              <>
                After the 1× conversion: bad debt <b className="strong num">{usd(jumpStress.postConversion.sigmoidTerminalBadDebt)}</b> (proven).
              </>
            ) : (
              'The conversion could not fill, so no zero-debt claim is made.'
            )}
          </span>
        </div>
      )}
    </section>
  );
}
