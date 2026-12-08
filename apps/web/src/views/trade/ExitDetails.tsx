import type { CSSProperties } from 'react';
import type { ExitWidthScenario, PhoenixPerpBook } from '@galahad/shared-types';
import type { Provenance } from '../../data/adapter';
import type { PerpPosition, dualConfirm, sigmoidJumpStress } from '../../data/math';
import { Bullet, Icon, Info, Pill, Seg, Switch, fixed, pct, signed, usd } from '../../ui';
import { HEADROOM_MAX, TARGET_BUFFER, headroomTone, headroomToneClass, type ExitMetrics, type LadderLevel } from './exitModel';

export function ExitWaitingCard({ bookSource, issue }: { bookSource: Provenance; issue: string | null }) {
  const tone = bookSource === 'live' ? 'warning' : undefined;
  return (
    <section className="card exit xrow" data-tour="exit" data-component="exit-safety" aria-label="Exit Safety">
      <div className="row3">
        <div className="x-id">
          <div className="card-h">
            <h2>Exit Safety</h2>
            <Pill tone="model" title="Exits are sized against the live Phoenix book only, never a snapshot">
              Waiting
            </Pill>
          </div>
        </div>
        <div className="x-mid">
          <div className="status" data-tone={tone} role="status">
            <span className="dot" data-tone={tone} />
            <span>{issue}</span>
          </div>
        </div>
        <div className="x-act">
          <button type="button" className="btn full exit-btn" disabled>
            <span className="exit-main">
              <Icon.Exit />
              Close position now
            </span>
            <span className="exit-sub">waiting for live book</span>
          </button>
        </div>
      </div>
    </section>
  );
}

export function RetentionControl({
  retention,
  side = 'long',
  onChange,
}: {
  retention: number;
  side?: PerpPosition['side'];
  onChange: (v: number) => void;
}) {
  const pctWhole = Math.round(retention * 100);
  const who = side === 'long' ? 'buyers' : 'sellers';
  return (
    <label className="field">
      <span className="field-top">
        <span className="exit-slider-lbl">
          Count closest <output>{pctWhole}%</output> of {who}
        </span>
        <Info label={`About counting the closest ${pctWhole}% of ${who}`}>
          <span>Order books can show size that vanishes in a crash (spoofing). Exit Safety only counts this share of visible {who} when estimating your exit price.</span>
          <span className="micro faint">Default 20%: spoof-resistant. Proven: more real depth always means more money back.</span>
        </Info>
      </span>
      <input
        type="range"
        aria-label={`Count closest ${pctWhole}% of ${who}`}
        min={0.1}
        max={1}
        step={0.05}
        value={retention}
        data-tone={retention <= 0.15 ? 'danger' : undefined}
        style={{ '--pct': `${((retention - 0.1) / 0.9) * 100}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="range-ends micro faint num" aria-hidden="true">
        <span>10%</span>
        <span>100%</span>
      </span>
    </label>
  );
}

function OrderBookLadder({
  side,
  retention,
  ladderSide,
  maxSize,
  spread,
  book,
}: {
  side: PerpPosition['side'];
  retention: number;
  ladderSide: LadderLevel[];
  maxSize: number;
  spread: number;
  book: PhoenixPerpBook;
}) {
  return (
    <div className="ob-book" role="table" aria-label={`SOL-PERP ${side === 'long' ? 'bids' : 'asks'} at ${pct(retention, 0)} retained`}>
      <div className="ob-l ob-h" role="row">
        <span>Price</span>
        <span>Size</span>
        <span>Total</span>
      </div>
      {ladderSide.map((l) => (
        <div key={l.price} className="ob-l" role="row" data-side={side === 'long' ? 'bid' : 'ask'} data-hit={l.hit || undefined}>
          <span className="ob-depth" style={{ '--w': `${(l.size / maxSize) * 100}%` } as CSSProperties} />
          <span className="num">{l.price.toFixed(2)}</span>
          <span className="num">{l.size.toFixed(1)}</span>
          <span className="num faint">{l.cum.toFixed(0)}</span>
        </div>
      ))}
      <div className="micro faint num" style={{ paddingTop: 4 }}>
        spread {spread.toFixed(2)} · {((spread / book.markPrice) * 1e4).toFixed(1)} bps · funding {signed(book.fundingRateHourly * 100, 4, '%')}/h · highlighted = swept
      </div>
    </div>
  );
}

function ScenarioTable({
  side,
  retention,
  scenarios,
  mmr,
  formatHeadroom,
}: {
  side: PerpPosition['side'];
  retention: number;
  scenarios: ExitWidthScenario[];
  mmr: number;
  formatHeadroom: (s: Pick<ExitWidthScenario, 'requiredReduceQty' | 'postHeadroomRatio'>, mmr: number) => string;
}) {
  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>Book trusted</th>
          <th data-n>{side === 'long' ? 'Sell (SOL)' : 'Buy (SOL)'}</th>
          <th data-n>Avg fill</th>
          <th data-n>Cost</th>
          <th data-n>Headroom</th>
          <th data-n>Survives</th>
        </tr>
      </thead>
      <tbody>
        {scenarios.map((s) => (
          <tr key={s.depthRetention} data-active={Math.abs(s.depthRetention - retention) < 0.026 || undefined}>
            <td className="num">{pct(s.depthRetention, 0)}</td>
            <td data-n>{s.requiredReduceQty === null ? '—' : fixed(s.requiredReduceQty, 2)}</td>
            <td data-n className="faint">
              {s.avgFillPrice ? fixed(s.avgFillPrice) : '—'}
            </td>
            <td data-n className="faint">
              {s.slippageUsd === null ? '—' : usd(s.slippageUsd, 0)}
            </td>
            <td data-n>{formatHeadroom(s, mmr)}</td>
            <td data-n className={s.survives ? 'up' : 'down'}>
              {s.survives ? 'yes' : 'no'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ExitBookDrawer({
  book,
  side,
  setSide,
  shock,
  setShock,
  retention,
  binaryStress,
  setBinaryStress,
  binaryStressResult,
  dual,
  metrics,
  sortedScenarios,
  formatHeadroom,
}: {
  book: PhoenixPerpBook;
  side: PerpPosition['side'];
  setSide: (s: PerpPosition['side']) => void;
  shock: number;
  setShock: (v: number) => void;
  retention: number;
  binaryStress: boolean;
  setBinaryStress: (v: boolean) => void;
  binaryStressResult: ReturnType<typeof sigmoidJumpStress>;
  dual: ReturnType<typeof dualConfirm>;
  metrics: ExitMetrics;
  sortedScenarios: ExitWidthScenario[];
  formatHeadroom: (s: Pick<ExitWidthScenario, 'requiredReduceQty' | 'postHeadroomRatio'>, mmr: number) => string;
}) {
  const { shockSign, preRatio, preRatioClean, postRatio, fullClose, q, ladderSide, maxSize, spread } = metrics;
  const bulletTone = postRatio === null ? (fullClose ? 'success' : 'danger') : headroomTone(postRatio);
  const postLabel = q === null ? 'n/a' : fullClose ? 'Closed' : `${postRatio!.toFixed(2)}×`;
  const dualLabel = dual.gapBps === null ? 'waiting' : `${dual.gapBps.toFixed(1)} bps · ${dual.confirmed ? 'agree' : 'over 50 bps'}`;

  return (
    <details className="exit-more">
      <summary className="disclosure">
        <span className="chev">›</span>
        Order book &amp; stress test
      </summary>
      <div className="stack tight" style={{ paddingTop: 8 }}>
        <div className="row between">
          <span className="label">Flash move to survive</span>
          <Seg label="Flash move to survive" size="sm" value={shock} onChange={setShock} options={[0, 2, 5].map((value) => ({ value, label: `${value ? shockSign : ''}${value}%` }))} />
        </div>
        <div className="row between">
          <span className="label">Position side</span>
          <Seg label="Position side" size="sm" value={side} onChange={setSide} options={[{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }]} />
        </div>
        <div className="row between">
          <span className="muted">Pyth vs Phoenix</span>
          <span className={`num${dual.confirmed ? '' : ' warn'}`}>{dualLabel}</span>
        </div>
        <div className="row between">
          <span className="muted">Margin headroom after the move</span>
          <span className="num">
            <span className={headroomToneClass(preRatioClean)}>{preRatioClean.toFixed(2)}×</span>
            <span className="faint"> → </span>
            <span className={q === null ? 'down' : 'up'}>{postLabel}</span>
          </span>
        </div>
        <Bullet value={postRatio} ghost={preRatio} max={HEADROOM_MAX} danger={1} target={TARGET_BUFFER} tone={bulletTone} label="Margin headroom: equity over maintenance" />
        <div className="row between micro faint num">
          <span>0×</span>
          <span>closed at 1× · target {TARGET_BUFFER}×</span>
          <span>{HEADROOM_MAX}×</span>
        </div>
        <OrderBookLadder side={side} retention={retention} ladderSide={ladderSide} maxSize={maxSize} spread={spread} book={book} />
        <ScenarioTable side={side} retention={retention} scenarios={sortedScenarios} mmr={book.maintenanceMarginRatio} formatHeadroom={formatHeadroom} />
        <div className="row between">
          <Switch on={binaryStress} onChange={setBinaryStress}>
            <span className="muted">Jump-before-fill stress</span>
          </Switch>
          <Info label="About the jump-before-fill stress">
            <span>A separate prediction-market comparison: the price gaps to the result before any reduce-only fill. It is not applied to this SOL-PERP book.</span>
          </Info>
        </div>
        {binaryStress && (
          <div className="micro num faint">
            Uncovered shortfall {usd(binaryStressResult.jump.uncoveredEndpointShortfall)} · winners' payouts cut {usd(binaryStressResult.jump.onlineLearningHaircutsUsd.reduce((sum, value) => sum + value, 0))} ·{' '}
            {binaryStressResult.filled ? `filled · bad debt ${usd(binaryStressResult.postConversion.sigmoidTerminalBadDebt)}` : 'unfilled · no zero-debt claim'}
          </div>
        )}
        <span className="micro faint">Ticket slippage sets the limit past the worst level.</span>
      </div>
    </details>
  );
}
