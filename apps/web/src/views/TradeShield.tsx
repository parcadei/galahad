import { useState } from 'react';
import { useFeed } from '../data/adapter';
import { usePriceHistory } from '../data/demo';
import { useApp, type TicketIntent } from '../store';
import { ExitSafety } from './ExitWidth';
import { PositionCard } from './trade/PositionCard';
import { ChartTags, HeroChartStage, HeroToolbar, MarketTicker, TourBanner } from './trade/TradeParts';
import { DEFAULT_MARGIN, type Mode } from './trade/tradeUtils';
import { useTradeDesk } from './trade/useTradeDesk';
import './trade.css';

export function TradeShield() {
  const feed = useFeed();
  const { setIntent, shieldOn, setShieldOn, setTicketSlot, tourOpen, tourDismissed, startTour, dismissTourPrompt } = useApp();
  const showWelcome = !tourDismissed && !tourOpen;
  const [mode, setMode] = useState<Mode>('shield');
  const [perpSide, setPerpSide] = useState<'long' | 'short'>('long');
  const [chart, setChart] = useState<'price' | 'payoff'>('price');
  const [lev, setLev] = useState<number>(() => {
    if (typeof window === 'undefined') return 12;
    try {
      const raw = localStorage.getItem('galahad.lev');
      if (raw) {
        localStorage.removeItem('galahad.lev');
        const n = Math.round(Number(raw));
        if (Number.isFinite(n) && n >= 2 && n <= 20) return n;
      }
    } catch {
      // Ignore storage errors.
    }
    return 12;
  });
  const [margin, setMargin] = useState(DEFAULT_MARGIN);
  /** null = automatic: the listed strike with the best worst case. A drag, arrow key, or Protect pick makes it manual. */
  const [k1, setK1] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    const url = new URL(window.location.href);
    const urlFloor = url.searchParams.get('floor');
    let storedFloor: string | null = null;
    try {
      storedFloor = localStorage.getItem('galahad.floor');
      if (storedFloor !== null) localStorage.removeItem('galahad.floor');
    } catch {
      // Ignore storage errors.
    }
    if (urlFloor !== null) {
      url.searchParams.delete('floor');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    const raw = urlFloor ?? storedFloor;
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  });
  const [k2, setK2] = useState(0);
  const [floor, setFloor] = useState(2_000);
  const [escape, setEscape] = useState<TicketIntent | null>(null);

  const handlePerpSide = (next: 'long' | 'short') => {
    if (next === perpSide) return;
    setPerpSide(next);
    setK1(null);
    setEscape(null);
  };

  const d = useTradeDesk({ feed, mode, perpSide, lev, margin, setMargin, k1, setK1, k2, setK2, floor, shieldOn, escape, setIntent });
  const solHist = usePriceHistory('SOL-PERP');
  const sinceOpen = solHist.length > 1 ? ((solHist[solHist.length - 1] - solHist[0]) / solHist[0]) * 100 : null;

  const tags = (
    <ChartTags
      mode={mode}
      perpSide={perpSide}
      chart={chart}
      k1={k1}
      bestStrike={d.best?.strike}
      effK1={d.effK1}
      scenarioTag={d.scenarioTag}
      onResetFloor={() => setK1(null)}
    />
  );

  return (
    <div className="desk">
      <div className="desk-main">
        <MarketTicker
          markPrice={d.book.markPrice}
          sinceOpen={sinceOpen}
          fundingRateHourly={d.book.fundingRateHourly}
          liq={d.liq}
          shieldOn={shieldOn}
          shown={d.shown}
          live={d.live}
        />

        {showWelcome && <TourBanner onStart={startTour} onDismiss={dismissTourPrompt} />}

        <section
          className="card hero"
          data-tour="chart"
          data-component="trade-chart"
          aria-label={perpSide === 'short' ? 'Your SOL short and its protection' : 'Your SOL long and its protection'}
          data-shield={shieldOn ? 'on' : 'off'}
        >
          <HeroToolbar
            mode={mode}
            setMode={setMode}
            perpSide={perpSide}
            setPerpSide={handlePerpSide}
            chart={chart}
            setChart={setChart}
            lev={lev}
            setLev={setLev}
          />
          <HeroChartStage
            mode={mode}
            perpSide={perpSide}
            chart={chart}
            markPrice={d.book.markPrice}
            entry={d.entry}
            liq={d.liq}
            effK1={d.effK1}
            effK2={d.effK2}
            strikes={d.strikes}
            shieldOn={shieldOn}
            worst={d.worst}
            shieldQty={d.shieldQty}
            series={d.series}
            xDomain={d.xDomain}
            spot={d.spot}
            bamot={d.bamot}
            smile={d.smile}
            ladder={d.ladder}
            gridStep={d.gridStep}
            wedgesCount={d.wedgesCount}
            floor={floor}
            setFloor={setFloor}
            weld={d.weld}
            weldStatus={d.weldStatus}
            onStrike={d.setStrike}
            tags={tags}
            reservePx={showWelcome ? 52 : 0}
          />
        </section>

        <PositionCard
          position={{ side: d.pos.side, lev, size: d.pos.size, entry: d.entry, margin, liq: d.liq }}
          shield={{
            on: shieldOn,
            onToggle: setShieldOn,
            worst: d.shown,
            alt: shieldOn ? d.worst.without : d.worst.withShield,
            cost: d.shieldCost,
            payout: d.shieldQty,
            strike: d.effK1,
            noPrice: d.p1.priceNo,
            shieldPrice: d.shieldUnitPrice,
            scenario: d.scenarioTag,
          }}
          funding={{ bleed: d.bleed, rateHourly: d.book.fundingRateHourly, days: d.days }}
          outcomes={d.outcomes}
        />
        <ExitSafety pos={d.pos} lev={lev} staged={!!escape} onEscape={setEscape} />
      </div>

      <aside className="desk-col solo" aria-label="Order">
        <div ref={setTicketSlot} className="ticket-slot" />
      </aside>
    </div>
  );
}
