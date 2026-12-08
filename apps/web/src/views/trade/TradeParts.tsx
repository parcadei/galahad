import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { RangeWeldResult } from '@galahad/shared-types';
import { SHIELD_FEE, type VolSmile } from '../../data/math';
import { useApp } from '../../store';
import { Change, Icon, Info, Pill, Seg, fixed, signed, usd } from '../../ui';
import { BamotChart, WedgeTable } from './BamotChart';
import { PayoffChart } from './PayoffChart';
import { PriceChart } from './PriceChart';
import { MODE_LABEL, sUsd, type BamotData, type Mode, type PayoffSeries, type TradeQuote } from './tradeUtils';

export function MarketTicker({
  markPrice,
  sinceOpen,
  fundingRateHourly,
  liq,
  shieldOn,
  shown,
  live,
}: {
  markPrice: number;
  sinceOpen: number | null;
  fundingRateHourly: number;
  liq: number;
  shieldOn: boolean;
  shown: number;
  live: boolean;
}) {
  return (
    <section className="card tick" aria-label="Market">
      <div className="tick-row">
        <div className="tick-sym">
          <b>SOL-PERP</b>
          <span>Phoenix Rise</span>
        </div>
        <span className="tick-px num">${fixed(markPrice)}</span>
        <span className="tick-kv tick-since" title="Change in the live mark since this page opened">
          Since page opened
          <b className="num">{sinceOpen !== null ? <Change v={sinceOpen} digits={2} /> : '—'}</b>
        </span>
        <span className="tick-kv">
          Holding fee
          <b className="num">{signed(fundingRateHourly * 100, 3, '%')}/h</b>
        </span>
        <span className="tick-kv">
          Wipe-out price
          <b className="num">${fixed(liq)}</b>
        </span>
        <span className="tick-kv">
          {shieldOn ? 'Shield worst case' : 'Worst case · Shield off'}
          <b className={`num${shieldOn ? '' : ' down'}`}>{sUsd(shown)}</b>
        </span>
        {live ? <Pill tone="live">Updating · Phoenix</Pill> : <Pill tone="model">Simulated prices</Pill>}
      </div>
    </section>
  );
}

export function TourBanner({ onStart, onDismiss }: { onStart: () => void; onDismiss: () => void }) {
  return (
    <div className="tour-banner" role="region" aria-label="First-time walkthrough">
      <span className="tour-banner-ic" aria-hidden="true">
        <Icon.ShieldFill />
      </span>
      <p className="small">
        <b className="strong">New here?</b>
      </p>
      <div className="tour-banner-act">
        <button type="button" className="btn" data-size="sm" onClick={onStart}>
          30s tour
        </button>
        <button type="button" className="icon-btn" data-size="sm" aria-label="Dismiss walkthrough prompt" title="Dismiss" onClick={onDismiss}>
          <Icon.Close />
        </button>
      </div>
    </div>
  );
}

const MODE_HINT: Record<Mode, string> = {
  shield: 'Crash Shield: caps max loss',
  weld: 'Range Band: pays inside range',
  bamot: 'No-Arb Band: fair price band',
};

export function HeroToolbar({
  mode,
  setMode,
  perpSide,
  setPerpSide,
  chart,
  setChart,
  lev,
  setLev,
}: {
  mode: Mode;
  setMode: (m: Mode) => void;
  perpSide: 'long' | 'short';
  setPerpSide: (s: 'long' | 'short') => void;
  chart: 'price' | 'payoff';
  setChart: (c: 'price' | 'payoff') => void;
  lev: number;
  setLev: (v: number) => void;
}) {
  const isShort = perpSide === 'short';
  const heading = mode === 'shield' ? (isShort ? 'Your SOL short' : 'Your SOL long') : mode === 'weld' ? 'SOL Range Band' : 'SOL No-Arb Band';
  const shieldHint = isShort ? 'Squeeze Shield: caps upside loss' : MODE_HINT.shield;
  const activeHint = mode === 'shield' ? shieldHint : MODE_HINT[mode];
  return (
    <div className="hero-head">
      <div className="hero-bar">
        <h1 className="hero-title">{heading}</h1>
        <span className="row wrap" data-tour="modes" style={{ gap: 8 }}>
          {mode === 'shield' && (
            <Seg
              label="Trade direction"
              size="sm"
              value={perpSide}
              onChange={setPerpSide}
              options={[
                { value: 'long', label: 'Long', title: 'Profit when SOL rises · Crash Shield caps downside' },
                { value: 'short', label: 'Short', title: 'Profit when SOL falls · Squeeze Shield caps upside' },
              ]}
            />
          )}
          {mode === 'shield' && (
            <Seg
              label="Chart"
              size="sm"
              value={chart}
              onChange={setChart}
              options={[
                { value: 'price', label: 'Price' },
                { value: 'payoff', label: 'Payoff', title: 'Profit or loss at each settlement price' },
              ]}
            />
          )}
          <span className="hero-mode-group">
            <Seg
              label="Protection view"
              size="sm"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'shield', label: isShort ? 'Squeeze Shield' : MODE_LABEL.shield, title: shieldHint },
                { value: 'weld', label: MODE_LABEL.weld, title: MODE_HINT.weld },
                { value: 'bamot', label: MODE_LABEL.bamot, title: MODE_HINT.bamot },
              ]}
            />
            <Info label="What these chart views and protection modes mean" wide>
              <span>
                <b>Price / Payoff</b> switches between illustrative candles anchored to live levels and your exact dollar profit/loss curve at settlement.
              </span>
              <span>
                <b>{isShort ? 'Squeeze Shield' : 'Crash Shield'}</b> caps your worst-case loss on a leveraged {isShort ? 'short with a $PREDICT YES hedge above the green ceiling' : 'long with a $PREDICT NO hedge below the green floor'}.
              </span>
              <span>
                <b>Range Band</b> combines two strikes to pay more if SOL finishes inside your chosen band.
              </span>
              <span>
                <b>No-Arb Band</b> compares prediction odds against fair options-market bounds.
              </span>
            </Info>
          </span>
        </span>
        <span className="sp" />
        {mode === 'shield' && (
          <label className="hero-lev">
            <span className="label">Leverage</span>
            <input
              type="range"
              min={2}
              max={20}
              step={1}
              value={lev}
              aria-label="Leverage"
              data-tone={lev >= 15 ? 'danger' : lev >= 10 ? 'warning' : undefined}
              style={{ '--pct': `${((lev - 2) / 18) * 100}%` } as CSSProperties}
              onChange={(e) => setLev(Number(e.target.value))}
            />
            <b className="num">{lev}×</b>
          </label>
        )}
      </div>
      <p className="hero-mode-hint micro faint">{activeHint}</p>
    </div>
  );
}

/** Three settlement outcomes: ours vs the comparator, diverging bars from a shared $0. */
export function OutcomeStrip({ rows, ours, theirs, showOurs }: { rows: Array<{ label: string; galahad: number; naive: number }>; ours: string; theirs: string; showOurs: boolean }) {
  const max = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.galahad), Math.abs(r.naive)]));
  const bar = (v: number, tone: string) => (
    <span className="ob-track">
      <i className="ob-bar" data-tone={tone} style={{ width: `${(Math.abs(v) / max) * 50}%`, [v >= 0 ? 'left' : 'right']: '50%' }} />
    </span>
  );
  return (
    <div className="outcomes" aria-label="What you end with at settlement">
      {rows.map((r) => (
        <div key={r.label} className="oc">
          <span className="small">{r.label}</span>
          <span className="num oc-v">
            {showOurs ? <b className={r.galahad >= 0 ? 'up' : 'strong'}>{sUsd(r.galahad)}</b> : <b className={r.naive >= 0 ? 'up' : 'down'}>{sUsd(r.naive)}</b>}
            <span className="faint micro">
              {' '}
              {showOurs ? `${ours} · ${sUsd(r.naive)} ${theirs}` : `${ours} · ${sUsd(r.galahad)} with it`}
            </span>
          </span>
          <span className="ob-bars" aria-hidden="true">
            {bar(r.galahad, showOurs ? 'ours' : 'off')}
            {bar(r.naive, 'theirs')}
          </span>
        </div>
      ))}
    </div>
  );
}

export function WeldControls({
  effK1,
  effK2,
  floor,
  setFloor,
  weld,
  weldStatus,
}: {
  effK1: number;
  effK2: number;
  floor: number;
  setFloor: (v: number) => void;
  weld: RangeWeldResult;
  weldStatus: string;
}) {
  const rows = [effK1 * 0.95, (effK1 + effK2) / 2, effK2 * 1.05].map((x) => {
    const pay = x < effK1 ? weld.payoutBelow : x < effK2 ? weld.payoutInside : weld.payoutAbove;
    return { label: `If SOL ends at $${fixed(x, 2)}`, galahad: pay - weld.totalCostUsdc, naive: 0 };
  });

  return (
    <>
      <OutcomeStrip rows={rows} ours="Range Band" theirs="holding USDC" showOurs />
      <div className="weld-row">
        <label className="hero-lev">
          <span className="label">Contracts</span>
          <input
            type="range"
            min={250}
            max={12000}
            step={250}
            value={floor}
            aria-label="Range Band contracts"
            style={{ '--pct': `${((floor - 250) / 11750) * 100}%` } as CSSProperties}
            onChange={(e) => setFloor(Number(e.target.value))}
          />
          <b className="num">{fixed(floor, 0)}</b>
        </label>
        <span className="small num">
          Costs <b className="strong">{usd(weld.totalCostUsdc, 0)}</b> · {usd(weld.payoutBelow, 0)} back · <b className="strong">{usd(Math.max(0, weld.totalCostUsdc - weld.payoutBelow), 0)}</b> at risk
          {!weld.feasible && <span className="warn"> · {weldStatus}</span>}
        </span>
      </div>
    </>
  );
}

const LegendJumpCtx = createContext<{ suppress: boolean; liq: number | null; perpSide: 'long' | 'short' }>({ suppress: false, liq: null, perpSide: 'long' });

export function ChartTags({
  mode,
  perpSide = 'long',
  chart,
  k1,
  bestStrike,
  effK1,
  scenarioTag,
  onResetFloor,
}: {
  mode: Mode;
  perpSide?: 'long' | 'short';
  chart: 'price' | 'payoff';
  k1: number | null;
  bestStrike: number | undefined;
  effK1: number;
  scenarioTag: boolean;
  onResetFloor: () => void;
}) {
  const { shieldOn } = useApp();
  const legendJump = useContext(LegendJumpCtx);
  const isShort = perpSide === 'short';
  const hasSafeTarget =
    bestStrike !== undefined &&
    (legendJump.liq === null || (isShort ? bestStrike <= legendJump.liq : bestStrike >= legendJump.liq));
  const showLegendJump = mode === 'shield' && shieldOn && !legendJump.suppress && k1 !== null && hasSafeTarget && bestStrike !== effK1;

  return (
    <>
      {showLegendJump && (
        <button type="button" className="pc-jump-chip" onClick={onResetFloor}>
          Jump to best {isShort ? 'ceiling' : 'floor'} (${fixed(bestStrike, bestStrike % 1 ? 1 : 0)})
        </button>
      )}
      {scenarioTag ? (
        <Pill tone="scen" title="No live SOL threshold ladder in the feed: Shield levels and prices are a scenario ladder centred on the live SOL price. Nothing scenario is ever staged.">
          Scenario quotes
        </Pill>
      ) : (
        <Pill tone="live">Live $PREDICT markets</Pill>
      )}
      {mode === 'shield' && chart === 'price' && (
        <Pill tone="illus" title={`Candle and volume shapes are illustrative. The mark, your entry, the Shield ${isShort ? 'ceiling' : 'floor'} and the wipe-out price are live levels.`}>
          Illustrative candles
        </Pill>
      )}
    </>
  );
}

function FloorBelowLiqWarning({
  perpSide,
  liq,
  effK1,
  marginUsd,
  ticketCostUsd,
  bestSafeStrike,
  onJump,
}: {
  perpSide: 'long' | 'short';
  liq: number;
  effK1: number;
  marginUsd: number;
  ticketCostUsd: number;
  bestSafeStrike: number | undefined;
  onJump: (strike: number) => void;
}) {
  const isShort = perpSide === 'short';
  const outsideLiq = isShort ? effK1 > liq : effK1 < liq;
  const hasSafeBoundary = bestSafeStrike !== undefined && (isShort ? bestSafeStrike <= liq : bestSafeStrike >= liq);
  const liqLabel = `$${fixed(liq)}`;
  const floorLabel = `$${fixed(effK1, effK1 % 1 ? 1 : 0)}`;
  const bestLabel = hasSafeBoundary
    ? `$${fixed(bestSafeStrike, bestSafeStrike % 1 ? 1 : 0)}`
    : `$${fixed(isShort ? Math.floor(liq) : Math.ceil(liq), 0)}`;
  return (
    <div className="note floor-warn" data-tone="warning" role="status">
      <span className="dot" data-tone="warning" aria-hidden="true" />
      <div className="floor-warn-body">
        <p className="micro">
          {outsideLiq ? (
            isShort ? (
              <>
                <b className="strong">Above your {liqLabel} wipe-out price.</b> Your leveraged short closes at{' '}
                <b className="strong num">{liqLabel}</b> before a <b className="strong num">{floorLabel}</b> shield can pay, so you risk your{' '}
                <b className="strong num">{usd(marginUsd, 0)}</b> margin plus the <b className="strong num">{usd(ticketCostUsd, 0)}</b> shield cost (never extra debt).{' '}
                {hasSafeBoundary ? (
                  <>
                    Drag down to <b className="strong num">{bestLabel}</b> or lower leverage.
                  </>
                ) : (
                  'Lower leverage so your wipe-out sits above available ceilings.'
                )}
              </>
            ) : (
              <>
                <b className="strong">Below your {liqLabel} wipe-out price.</b> Your leveraged trade closes at{' '}
                <b className="strong num">{liqLabel}</b> before a <b className="strong num">{floorLabel}</b> shield can pay, so you risk your{' '}
                <b className="strong num">{usd(marginUsd, 0)}</b> margin plus the <b className="strong num">{usd(ticketCostUsd, 0)}</b> shield cost (never extra debt).{' '}
                {hasSafeBoundary ? (
                  <>
                    Drag up to <b className="strong num">{bestLabel}+</b> or lower leverage.
                  </>
                ) : (
                  'Lower leverage so your wipe-out sits below available floors.'
                )}
              </>
            )
          ) : (
            <>
              <b className="strong">Shield cost exceeds {isShort ? 'squeeze loss' : 'downside'} saved here.</b> You risk your <b className="strong num">{usd(marginUsd, 0)}</b> margin plus the{' '}
              <b className="strong num">{usd(ticketCostUsd, 0)}</b> shield cost (never extra debt).{' '}
              {hasSafeBoundary ? (
                <>
                  Drag to <b className="strong num">{bestLabel}</b> or lower leverage.
                </>
              ) : (
                `Lower leverage so your wipe-out sits ${isShort ? 'above available ceilings' : 'below available floors'}.`
              )}
            </>
          )}
        </p>
        {hasSafeBoundary && bestSafeStrike !== effK1 && (
          <button type="button" className="floor-warn-chip" onClick={() => onJump(bestSafeStrike)}>
            Jump to best {isShort ? 'ceiling' : 'floor'} ({bestLabel})
          </button>
        )}
      </div>
    </div>
  );
}

export function HeroChartStage({
  mode,
  perpSide,
  chart,
  markPrice,
  entry,
  liq,
  effK1,
  effK2,
  strikes,
  shieldOn,
  worst,
  shieldQty,
  series,
  xDomain,
  spot,
  bamot,
  smile,
  ladder,
  gridStep,
  wedgesCount,
  floor,
  setFloor,
  weld,
  weldStatus,
  onStrike,
  tags,
  reservePx,
}: {
  mode: Mode;
  perpSide: 'long' | 'short';
  chart: 'price' | 'payoff';
  markPrice: number;
  entry: number;
  liq: number;
  effK1: number;
  effK2: number;
  strikes: number[];
  shieldOn: boolean;
  worst: { withShield: number; without: number };
  shieldQty: number;
  series: PayoffSeries;
  xDomain: [number, number];
  spot: number;
  bamot: BamotData;
  smile: VolSmile;
  ladder: TradeQuote[];
  gridStep: number;
  wedgesCount: number;
  floor: number;
  setFloor: (v: number) => void;
  weld: RangeWeldResult;
  weldStatus: string;
  onStrike: (which: 1 | 2, v: number) => void;
  tags: ReactNode;
  reservePx: number;
}) {
  const isShort = perpSide === 'short';
  const [dragging, setDragging] = useState(false);
  const bestSafeStrike = useMemo(() => {
    if (mode !== 'shield' || !ladder.length || !series.xs.length) return undefined;
    const strictlySafe = ladder.filter((q) => (isShort ? q.strike < liq : q.strike > liq));
    const safeOrAt = strictlySafe.length > 0 ? strictlySafe : ladder.filter((q) => (isShort ? q.strike <= liq : q.strike >= liq));
    const pool = safeOrAt.length > 0 ? safeOrAt : ladder;
    let best: { strike: number; worst: number } | null = null;
    for (const q of pool) {
      const unitPx = isShort ? q.priceYes : q.priceNo;
      const cost = shieldQty * unitPx * (1 + SHIELD_FEE);
      let w = Infinity;
      for (let i = 0; i < series.xs.length; i++) {
        const pays = isShort ? series.xs[i] >= q.strike : series.xs[i] < q.strike;
        const pnl = series.b[i] + (pays ? shieldQty : 0) - cost;
        if (pnl < w) w = pnl;
      }
      if (!best || w > best.worst + 1e-9) best = { strike: q.strike, worst: w };
    }
    return best?.strike;
  }, [mode, isShort, ladder, series.xs, series.b, liq, shieldQty]);

  const activeQuote = ladder.find((q) => q.strike === effK1);
  const activeUnitPrice = isShort ? (activeQuote?.priceYes ?? 0) : (activeQuote?.priceNo ?? 0);
  const ticketCostUsd = shieldQty * activeUnitPrice * (1 + SHIELD_FEE);
  const outsideLiq = isShort ? effK1 > liq : effK1 < liq;
  const shouldWarn = mode === 'shield' && shieldOn && (outsideLiq || worst.withShield < worst.without - 0.5);
  // Defer banner mount/unmount until drag ends so dragging never shifts layout below the chart (Scrawl #10).
  const [showWarn, setShowWarn] = useState(shouldWarn);
  useEffect(() => {
    if (!dragging) setShowWarn(shouldWarn);
  }, [dragging, shouldWarn]);

  const warnVisible = mode === 'shield' && shieldOn && showWarn;
  const hasSafeBoundary = bestSafeStrike !== undefined && (isShort ? bestSafeStrike <= liq : bestSafeStrike >= liq);
  const legendJumpValue = useMemo(
    () => ({ suppress: (warnVisible || shouldWarn) && hasSafeBoundary, liq, perpSide }),
    [warnVisible, shouldWarn, hasSafeBoundary, liq, perpSide],
  );

  if (mode === 'bamot') {
    return (
      <>
        <BamotChart xDomain={xDomain} spot={spot} bamot={bamot} smile={smile} ladder={ladder} tags={tags} />
        <WedgeTable listed={bamot.listed} gridStep={gridStep} wedges={wedgesCount} />
      </>
    );
  }
  if (mode === 'shield' && chart === 'price') {
    return (
      <>
        <LegendJumpCtx.Provider value={legendJumpValue}>
          <PriceChart
            side={perpSide}
            end={markPrice}
            entry={entry}
            liq={liq}
            floor={effK1}
            strikes={strikes}
            shieldOn={shieldOn}
            worstWith={worst.withShield}
            worstWithout={worst.without}
            payout={shieldQty}
            onFloor={(v) => onStrike(1, v)}
            onDraggingChange={setDragging}
            tags={tags}
            reservePx={reservePx}
          />
        </LegendJumpCtx.Provider>
        {warnVisible && (
          <FloorBelowLiqWarning
            perpSide={perpSide}
            liq={liq}
            effK1={effK1}
            marginUsd={shieldQty}
            ticketCostUsd={ticketCostUsd}
            bestSafeStrike={bestSafeStrike}
            onJump={(strike) => onStrike(1, strike)}
          />
        )}
      </>
    );
  }
  return (
    <>
      <LegendJumpCtx.Provider value={legendJumpValue}>
        <PayoffChart
          mode={mode}
          side={perpSide}
          series={series}
          xDomain={xDomain}
          k1={effK1}
          k2={effK2}
          liq={liq}
          spot={spot}
          onStrike={onStrike}
          strikes={strikes}
          shieldOn={shieldOn}
          tags={tags}
        />
      </LegendJumpCtx.Provider>
      {warnVisible && (
        <FloorBelowLiqWarning
          perpSide={perpSide}
          liq={liq}
          effK1={effK1}
          marginUsd={shieldQty}
          ticketCostUsd={ticketCostUsd}
          bestSafeStrike={bestSafeStrike}
          onJump={(strike) => onStrike(1, strike)}
        />
      )}
      {mode === 'weld' && <WeldControls effK1={effK1} effK2={effK2} floor={floor} setFloor={setFloor} weld={weld} weldStatus={weldStatus} />}
    </>
  );
}
