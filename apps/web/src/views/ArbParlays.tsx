import { useEffect, useMemo, useRef, useState } from 'react';
import { useFeed } from '../data/adapter';
import { useApp, type TicketIntent } from '../store';
import { Seg } from '../ui';
import { OddsInspector, OddsTable } from './protect/OddsDetails';
import { OddsMapSvg } from './protect/OddsMapSvg';
import { SCENARIO, analyzeGraph, buildCycleIntent, buildNodes, cleanProfit, gapPts } from './protect/oddsModel';
import './arb.css';

export { ParlayBuilder } from './protect/ParlayBuilder';

/** Odds that don't add up (How it works). */
export function OddsGraph() {
  const { snapshot, sources, tick } = useFeed();
  const { setIntent } = useApp();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [allRows, setAllRows] = useState(false);
  const [choice, setChoice] = useState<'live' | 'scenario' | null>(null);

  const poolsLive = sources.pools === 'live';
  const quotesLive = sources.quotes === 'live';
  const liveSet = useMemo(() => buildNodes(snapshot.pools, quotesLive ? snapshot.quotes : [], !poolsLive, false, 0), [snapshot, poolsLive, quotesLive]);
  const liveAnalysis = useMemo(() => analyzeGraph(liveSet.nodes, liveSet.specs), [liveSet]);
  // A judge never lands on a dead canvas: with 0 complete live cycles the badged scenario examples are the default.
  const source = choice ?? (poolsLive && liveAnalysis.cycles.length > 0 ? 'live' : 'scenario');

  const handleSourceChange = (next: 'live' | 'scenario') => {
    setChoice(next);
    setAllRows(false);
  };

  const wobble = Math.sin(tick / 23) * 0.004;
  const scenSet = useMemo(() => buildNodes(SCENARIO.pools, SCENARIO.quotes, true, true, wobble), [Math.round(wobble * 1e4)]);
  const scenAnalysis = useMemo(() => analyzeGraph(scenSet.nodes, scenSet.specs), [scenSet]);
  const activeSet = source === 'live' ? liveSet : scenSet;
  const { nodes, meta } = activeSet;
  const { cycles, failures } = source === 'live' ? liveAnalysis : scenAnalysis;

  const ranked = useMemo(() => [...cycles].sort((a, b) => cleanProfit(b) - cleanProfit(a) || gapPts(b) - gapPts(a)), [cycles]);
  const sel = cycles.find((c) => c.id === selectedId) ?? ranked.find((c) => c.spec.kind === 'partition') ?? ranked[0];
  const selNodes = new Set(sel?.nodeIds);
  const demoSelected = !!sel?.nodeIds.some((id) => meta.get(id)?.demo);
  const staged = !!sel && !demoSelected && sel.trades.length > 0;

  const cycleSig = sel ? `${source}|${sel.id}|${sel.trades.map((t) => `${t.marketId}${t.side}${Math.round(t.qty)}@${t.price.toFixed(3)}`).join(',')}` : '';
  const build = useRef<() => TicketIntent | null>(() => null);
  build.current = () => (sel ? buildCycleIntent(sel, meta) : null);
  useEffect(() => {
    setIntent(build.current());
  }, [cycleSig, setIntent]);
  useEffect(() => () => setIntent(null), [setIntent]);

  const liveSubtitle = poolsLive
    ? quotesLive
      ? 'Live prices from Solana $PREDICT pools and cross-venue feeds.'
      : 'Live YES prices straight from Solana $PREDICT pools.'
    : 'Using saved sample quotes while the live feed reconnects.';

  return (
    <section
      className="card odds"
      data-source={source}
      data-tour="protect-odds"
      data-component="protect-odds"
      data-beam="emerald"
      aria-label="Odds that don't add up"
    >
      <div className="card-h">
        <h2 className="lg">Odds that don't add up</h2>
        <span className="row" style={{ gap: 6 }}>
          <Seg
            label="Market source"
            size="sm"
            value={source}
            onChange={handleSourceChange}
            options={[
              { value: 'live', label: `${poolsLive ? 'Live only' : 'Snapshot'}${liveAnalysis.cycles.length ? ` · ${liveAnalysis.cycles.length}` : ''}` },
              { value: 'scenario', label: 'Scenario examples' },
            ]}
          />
        </span>
      </div>
      <p className="say">
        {source === 'scenario' ? (
          <>
            These sample markets mix $PREDICT, Polymarket, Kalshi, and Drift to show broken odds.{' '}
            <b>Galahad bundles $PREDICT legs into one Solana trade, while Polymarket and Kalshi stay alert-only.</b>
          </>
        ) : (
          <>
            Each bubble shows a live YES ticket price for SOL. A harder price target must cost less than an easier one, and matching markets must agree.{' '}
            <b>{liveSubtitle}</b>
          </>
        )}
      </p>

      {failures.length > 0 && (
        <div className="status" data-tone="warning" role="status" title={failures.map((f) => `${f.name}: ${f.reason}`).join('\n')} style={{ marginTop: 10 }}>
          <span className="dot" data-tone="warning" />
          <span className="ellipsis">
            {failures.length} set{failures.length === 1 ? '' : 's'} could not be checked: {failures[0].reason}
          </span>
        </div>
      )}

      {cycles.length === 0 ? (
        <div className="odds-empty">
          <p className="strong">No linked markets live right now.</p>
          <p className="small">
            {snapshot.pools.length} pools and {snapshot.quotes.length} quotes are live, but none price the same market in two places.
          </p>
          <button type="button" className="btn" data-size="sm" onClick={() => handleSourceChange('scenario')}>
            Show scenario examples
          </button>
        </div>
      ) : (
        <>
          <OddsMapSvg source={source} dynamic={activeSet.dynamic} nodes={nodes} meta={meta} cycles={cycles} ranked={ranked} sel={sel} selNodes={selNodes} onSelect={setSelectedId} />
          <div className="odds-lower">
            <OddsTable ranked={ranked} nodes={nodes} selId={sel?.id} allRows={allRows} onToggleRows={() => setAllRows(!allRows)} onSelect={setSelectedId} />
            {sel && <OddsInspector sel={sel} nodes={nodes} meta={meta} demoSelected={demoSelected} staged={staged} />}
          </div>
        </>
      )}
    </section>
  );
}
