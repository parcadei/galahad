import { useEffect, useMemo, useState } from 'react';
import type { ExitWidthScenario } from '@galahad/shared-types';
import { solveExitWidth } from '@galahad/math-core';
import { useFeed } from '../data/adapter';
import { SIGMOID_SCENARIOS, dualConfirm, exitCover, sigmoidJumpStress, type PerpPosition } from '../data/math';
import type { TicketIntent } from '../store';
import { Icon, Pill, fixed, pct } from '../ui';
import { ExitBookDrawer, ExitWaitingCard, RetentionControl } from './trade/ExitDetails';
import { STATE_LABEL, TARGET_BUFFER, buildEscapeIntent, computeExitMetrics, diagnoseBookIssue, type ExitMetrics } from './trade/exitModel';

/** Spoof-resistant default: assume only 20% of the displayed book is really there when you need it. */
export const DEFAULT_RETENTION = 0.2;

/** H6: post-exit headroom as equity / maintenance; a full close has no remaining position to margin → "Closed". */
export function headroomText(s: Pick<ExitWidthScenario, 'requiredReduceQty' | 'postHeadroomRatio'>, mmr: number) {
  if (s.requiredReduceQty === null) return '—';
  if (s.postHeadroomRatio === null || !Number.isFinite(s.postHeadroomRatio)) return 'Closed';
  return `${(1 + s.postHeadroomRatio / mmr).toFixed(2)}×`;
}

function ExitMetricsColumn({
  side,
  metrics,
  coverRatio,
  dual,
  retention,
  shock,
}: {
  side: PerpPosition['side'];
  metrics: ExitMetrics;
  coverRatio: number;
  dual: ReturnType<typeof dualConfirm>;
  retention: number;
  shock: number;
}) {
  const { state, shockSign, worstLevel, trustedDepth, totalDepth, unfilled, preRatio, escapeQty } = metrics;
  const trustedLabel = trustedDepth >= 1000 ? `${(trustedDepth / 1000).toFixed(1)}k` : fixed(trustedDepth, 0);
  const counterparty = side === 'long' ? 'buyers' : 'sellers';
  const counterpartyCap = side === 'long' ? 'Buyers' : 'Sellers';

  return (
    <div className="x-id">
      <div className="card-h">
        <h2>Exit Safety</h2>
        <span className="row" style={{ gap: 6 }}>
          <Pill tone={state}>{STATE_LABEL[state]}</Pill>
          {/* feed check only speaks up when Pyth and Phoenix disagree or one is missing */}
          {!dual.confirmed && (
            <Pill tone="watch" title={dual.gapBps === null ? 'Needs a fresh live Pyth price and a live Phoenix mark' : `Pyth vs Phoenix mark ${dual.gapBps.toFixed(1)} bps apart, limit 50 bps`}>
              {dual.gapBps === null ? 'Price check waiting' : `Feeds ${dual.gapBps.toFixed(0)} bps apart`}
            </Pill>
          )}
        </span>
      </div>
      <p className="exit-summary small num">
        <span title={`Worst fill after a ${shockSign}${shock}% flash move, counting the closest ${pct(retention, 0)} of ${counterparty}`}>
          Est. exit <b className="strong">{worstLevel !== null ? `~$${fixed(worstLevel)}` : '—'}</b>
        </span>
        <span className="faint" aria-hidden="true">
          {' · '}
        </span>
        <span title={`How many times over trusted ${counterparty} cover what you need to ${side === 'long' ? 'sell' : 'buy back'}`}>
          {counterpartyCap} cover <b className="strong">{Number.isFinite(coverRatio) ? `${coverRatio.toFixed(1)}×` : '—'}</b> your size
        </span>
        <span className="faint" aria-hidden="true">
          {' · '}
        </span>
        <span title={`${fixed(trustedDepth, 0)} of ${fixed(totalDepth, 0)} SOL on the order book`}>
          <b className="strong">{trustedLabel} SOL</b> trusted
        </span>
      </p>
      {state === 'danger' ? (
        <p className="say down">
          Not enough depth for {shockSign}
          {shock}%{unfilled > 0 ? ` · ${fixed(unfilled, 1)} SOL left` : ''}
        </p>
      ) : preRatio < 1 ? (
        <p className="say warn num">Trim {fixed(escapeQty, 0)} SOL to stay safe</p>
      ) : null}
    </div>
  );
}

function EscapeActionButton({
  staged,
  side,
  metrics,
  onStage,
}: {
  staged: boolean;
  side: PerpPosition['side'];
  metrics: ExitMetrics;
  onStage: () => void;
}) {
  const { canStage, isPartialTrim, escapeQty } = metrics;
  const qtyLabel = fixed(escapeQty, escapeQty < 10 ? 2 : 0);
  const verb = side === 'long' ? 'Sells' : 'Buys back';
  const mainLabel = isPartialTrim ? 'Trim position now' : 'Close position now';
  const subLabel = isPartialTrim ? `${verb} ${qtyLabel} SOL` : `${verb} all ${qtyLabel} SOL`;
  const title = isPartialTrim
    ? `Trims to restore ${TARGET_BUFFER}× headroom · never opens a position · stages in the ticket`
    : 'Closes your position, never opens one · stages in the ticket';

  return (
    <div className="x-act">
      <button type="button" className="btn full exit-btn" disabled={!canStage} onClick={onStage} aria-pressed={staged} title={title}>
        {staged ? (
          isPartialTrim ? 'Trim staged in ticket' : 'Close staged in ticket'
        ) : canStage ? (
          <>
            <span className="exit-main">
              <Icon.Exit />
              {mainLabel}
            </span>
            <span className="exit-sub num">{subLabel}</span>
          </>
        ) : (
          'Close unavailable at this depth'
        )}
      </button>
    </div>
  );
}

export function ExitSafety({ pos, lev, staged, onEscape }: { pos: PerpPosition; lev: number; staged: boolean; onEscape: (i: TicketIntent | null) => void }) {
  const feed = useFeed();
  const book = feed.snapshot.book;
  const [side, setSide] = useState<PerpPosition['side']>(pos.side);
  useEffect(() => {
    setSide(pos.side);
  }, [pos.side]);
  const [retention, setRetention] = useState(DEFAULT_RETENTION);
  const [shock, setShock] = useState(5);
  const [binaryStress, setBinaryStress] = useState(false);

  // Exit width is a live-book diagnostic of YOUR position: size and margin come from the order, entry is the live mark.
  const activePos: PerpPosition = { ...pos, side, entry: book.markPrice, collateral: (pos.size * book.markPrice) / Math.max(lev, 1) };
  const issue = diagnoseBookIssue(feed.sources.book, book, Date.now());
  const bookReady = issue === null;

  const ex = useMemo(
    () =>
      bookReady
        ? solveExitWidth(
            book,
            activePos.side,
            activePos.size,
            activePos.entry,
            activePos.collateral,
            (TARGET_BUFFER - 1) * book.maintenanceMarginRatio,
            Array.from(new Set([retention, 1, 0.5, 0.2, 0.1])).map((depthRetention) => ({ depthRetention, adverseMarkShockPct: shock })),
          )
        : null,
    [bookReady, book, activePos.side, activePos.size, activePos.entry, activePos.collateral, shock, retention],
  );
  const binaryStressResult = useMemo(() => sigmoidJumpStress(SIGMOID_SCENARIOS.find((s) => s.side === side)!), [side]);

  if (!bookReady || !ex) {
    return <ExitWaitingCard bookSource={feed.sources.book} issue={issue} />;
  }

  const pyth = feed.snapshot.oracles.find((o) => o.symbol === 'SOL/USD');
  const pythUsable = feed.sources.oracles === 'live' && pyth?.freshness === 'fresh';
  const dual = dualConfirm(pythUsable ? pyth?.price : null, book.markPrice);
  const exitLevels = activePos.side === 'long' ? book.bids : book.asks;
  const cover = exitCover(exitLevels, retention, activePos.size);
  const live = ex.scenarios[0];
  const metrics = computeExitMetrics(book, activePos, live, cover.state, retention, shock);
  const sortedScenarios = [...ex.scenarios].sort((a, b) => b.depthRetention - a.depthRetention);

  const stage = () => {
    const intent = buildEscapeIntent({
      side,
      metrics,
      live,
      bookMarkPrice: book.markPrice,
      retention,
      shock,
      onCancel: () => onEscape(null),
    });
    if (intent) onEscape(intent);
  };

  return (
    <section className="card exit xrow" data-tour="exit" data-component="exit-safety" data-state={metrics.state} aria-label="Exit Safety">
      <div className="row3">
        <ExitMetricsColumn side={side} metrics={metrics} coverRatio={cover.cover} dual={dual} retention={retention} shock={shock} />
        <div className="x-mid">
          <RetentionControl retention={retention} side={side} onChange={setRetention} />
        </div>
        <EscapeActionButton staged={staged} side={side} metrics={metrics} onStage={stage} />
        <ExitBookDrawer
          book={book}
          side={side}
          setSide={setSide}
          shock={shock}
          setShock={setShock}
          retention={retention}
          binaryStress={binaryStress}
          setBinaryStress={setBinaryStress}
          binaryStressResult={binaryStressResult}
          dual={dual}
          metrics={metrics}
          sortedScenarios={sortedScenarios}
          formatHeadroom={headroomText}
        />
      </div>
    </section>
  );
}
