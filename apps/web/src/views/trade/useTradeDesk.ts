import { useEffect, useLayoutEffect, useMemo } from 'react';
import type { FeedState } from '../../data/adapter';
import {
  SHIELD_FEE,
  bamotGridStep,
  bestShieldStrike,
  computeRangeWeld,
  effectiveStrikes,
  fundingBleed,
  naiveLiqPrice,
  payoffDomain,
  priceGrid,
  shieldWorstCase,
  type PerpPosition,
  type VolSmile,
} from '../../data/math';
import type { TicketIntent } from '../../store';
import {
  HOUR,
  WELD_BUDGET,
  bleedText,
  buildActiveLadder,
  buildLiveLadder,
  buildTradeTicketIntent,
  computeBamotData,
  computePayoffSeries,
  computeShieldOutcomes,
  findOracle,
  formatWeldStatus,
  nearestStrike,
  poolAtStrike,
  type Mode,
  type TradeQuote,
} from './tradeUtils';

export interface TradeDeskInputs {
  feed: FeedState;
  mode: Mode;
  perpSide: 'long' | 'short';
  lev: number;
  margin: number;
  setMargin: (v: number) => void;
  k1: number | null;
  setK1: (v: number | null) => void;
  k2: number;
  setK2: (v: number) => void;
  floor: number;
  shieldOn: boolean;
  escape: TicketIntent | null;
  setIntent: (i: TicketIntent | null) => void;
}

function useTradeLadder(
  feed: FeedState,
  perpSide: 'long' | 'short',
  lev: number,
  margin: number,
  k1: number | null,
  k2: number,
  mode: Mode,
  setK1: (v: number | null) => void,
  setK2: (v: number) => void,
) {
  const { book, pools, oracles, smile: smileBase } = feed.snapshot;
  const sol = findOracle(oracles, 'SOL/USD');
  const entry = book.markPrice;
  const entryKey = Math.round(entry * 20);
  const spot = feed.sources.book === 'live' ? (sol?.price ?? entry) : entry;
  const spotKey = Math.round(spot * 20);
  const nowMinute = Math.floor(Date.now() / 60_000);

  /* R1: live SOL threshold ladder, one quote per strike (deepest pool wins). */
  const liveLadder = useMemo<TradeQuote[]>(() => buildLiveLadder(pools, feed.sources.pools), [pools, feed.sources.pools]);
  const scenarioOnly = liveLadder.length < 2;
  const smile: VolSmile = useMemo(() => ({ ...smileBase, spot: scenarioOnly ? entry : spot }), [smileBase, scenarioOnly, entryKey, spotKey]);
  const ladder = useMemo<TradeQuote[]>(() => buildActiveLadder(liveLadder, scenarioOnly, entryKey, nowMinute), [liveLadder, scenarioOnly, entryKey, nowMinute]);
  const strikes = ladder.map((p) => p.strike);
  const xDomain = useMemo(() => payoffDomain(scenarioOnly ? entry : spot, strikes), [scenarioOnly, entryKey, spotKey, strikes.join(',')]);
  const xs = useMemo(() => priceGrid(xDomain), [xDomain[0], xDomain[1]]);

  const pos: PerpPosition = { side: perpSide, size: (margin * lev) / entry, entry, collateral: margin, mmr: book.maintenanceMarginRatio };
  const liq = naiveLiqPrice(pos);
  const shieldQty = margin;
  const best = useMemo(() => {
    // Default to the best listed strike strictly inside wipe-out: above liq for Long, below liq for Short.
    const strictlySafe = ladder.filter((q) => (perpSide === 'short' ? q.strike < liq : q.strike > liq));
    const safeOrAt = strictlySafe.length > 0 ? strictlySafe : ladder.filter((q) => (perpSide === 'short' ? q.strike <= liq : q.strike >= liq));
    return bestShieldStrike(pos, xs, safeOrAt.length > 0 ? safeOrAt : ladder, shieldQty);
  }, [ladder, xs, perpSide, lev, margin, Math.round(entry * 100), pos.mmr, Math.round(liq * 100)]);

  // Once the live feed lands, drop any stale manual strike from an unrelated price regime (preserves ?floor= deep links during initial boot).
  const k1Stale = feed.sources.book === 'live' && k1 !== null && entry > 0 && Math.abs(k1 - entry) / entry > 0.35;
  const activeK1 = k1Stale ? null : k1;
  const weldStrikes = effectiveStrikes(strikes, activeK1 ?? best?.strike ?? strikes[0], k2);
  // In single-strike Crash Shield mode every listed strike is selectable; Range Band requires effK1 < effK2.
  const effK1 = mode === 'shield' ? (activeK1 !== null ? nearestStrike(strikes, activeK1) : best?.strike ?? strikes[0]) : weldStrikes.effK1;
  const effK2 = weldStrikes.effK2;
  useEffect(() => {
    if (k1Stale) {
      setK1(null);
      return;
    }
    if (k1 !== null && effK1 !== k1) setK1(effK1);
    if (mode === 'weld' && effK2 !== k2) setK2(effK2);
  }, [effK1, effK2, k1, k2, k1Stale, mode, setK1, setK2]);

  return { entry, spot, spotKey, scenarioOnly, smile, ladder, strikes, xDomain, xs, pos, liq, shieldQty, best, effK1, effK2, weldK1: weldStrikes.effK1 };
}

/** Derives Trade desk pricing/charts and syncs the active order ticket without per-tick churn. */
export function useTradeDesk(inputs: TradeDeskInputs) {
  const { feed, mode, perpSide, lev, margin, setMargin, k1, setK1, k2, setK2, floor, shieldOn, escape, setIntent } = inputs;
  const { book } = feed.snapshot;
  const L = useTradeLadder(feed, perpSide, lev, margin, k1, k2, mode, setK1, setK2);

  const p1 = poolAtStrike(L.ladder, L.strikes, L.effK1);
  const p2 = poolAtStrike(L.ladder, L.strikes, L.effK2);
  const weldP1 = L.weldK1 === L.effK1 ? p1 : poolAtStrike(L.ladder, L.strikes, L.weldK1);
  const shieldUnitPrice = perpSide === 'short' ? p1.priceYes : p1.priceNo;
  const shieldCost = L.shieldQty * shieldUnitPrice * (1 + SHIELD_FEE);
  const worst = shieldWorstCase(L.pos, L.xs, L.effK1, L.shieldQty, shieldUnitPrice);
  const bleed = fundingBleed(L.pos, book.fundingRateHourly, Math.max(0, (p1.expiryMs - Date.now()) / HOUR), shieldOn ? L.effK1 : null);
  const weld = computeRangeWeld(L.weldK1, L.effK2, weldP1.priceYes, p2.priceNo, floor, WELD_BUDGET, 200);
  const weldStatus = formatWeldStatus(weld);
  const scenarioTag = L.scenarioOnly || feed.sources.pools === 'snapshot';
  const days = Math.max(0, (p1.expiryMs - Date.now()) / 86_400_000);
  const bleedNote = bleedText(bleed, shieldOn, perpSide);

  const markKey = Math.round(book.markPrice * 20);
  useEffect(() => {
    setIntent(
      buildTradeTicketIntent({
        escape,
        mode,
        lev,
        margin,
        setMargin,
        pos: L.pos,
        entry: L.entry,
        liq: L.liq,
        effK1: L.effK1,
        effK2: L.effK2,
        floor,
        p1,
        p2,
        poolSource: feed.sources.pools,
        shieldOn,
        shieldQty: L.shieldQty,
        worst,
        bleedFlagged: bleed.flagged,
        bleedNote,
        weld,
        weldStatus,
      }),
    );
  }, [escape, mode, perpSide, lev, margin, L.effK1, L.effK2, floor, markKey, Math.round(p1.priceYes * 1000), Math.round(p1.priceNo * 1000), Math.round(p2.priceNo * 1000), !!p1.yesMint, !!p1.noMint, p1.address, p2.address, feed.sources.pools, shieldOn, Math.round(worst.withShield), Math.round(worst.without), bleed.flagged, bleedNote, setIntent]);
  useEffect(() => () => setIntent(null), [setIntent]);

  // Tag Trade desk cards for 2× component crop QA, emerald beam state, and sentence-case Exit safety heading without modifying sibling wrappers.
  const hasBookDepth = book.bids.length > 0 && book.asks.length > 0;
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const targets: Array<[string, string]> = [
      ['[data-tour="chart"]', 'trade-chart'],
      ['[data-tour="position"]', 'position-card'],
      ['[data-tour="exit"]', 'exit-safety'],
    ];
    for (const [selector, component] of targets) {
      const el = document.querySelector<HTMLElement>(selector);
      if (el && el.dataset.component !== component) el.dataset.component = component;
    }
    for (const selector of ['[data-tour="chart"]', '[data-tour="position"]']) {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) continue;
      if (shieldOn) el.dataset.beam = 'emerald';
      else delete el.dataset.beam;
    }
    const exitCard = document.querySelector<HTMLElement>('[data-tour="exit"]');
    if (exitCard) {
      if (exitCard.getAttribute('aria-label') === 'Exit Safety') {
        exitCard.setAttribute('aria-label', 'Exit safety');
      }
      const exitHeading = exitCard.querySelector<HTMLHeadingElement>('.x-id h2');
      if (exitHeading && exitHeading.textContent === 'Exit Safety') {
        exitHeading.textContent = 'Exit safety';
      }
    }
  }, [shieldOn, feed.sources.book, hasBookDepth, book.freshness, book.fetchedAtMs, book.symbol, feed.tick]);

  const setStrike = (which: 1 | 2, v: number) => {
    const snapped = nearestStrike(L.strikes, v);
    if (which === 1 && (mode === 'shield' || snapped < L.effK2)) setK1(snapped);
    if (which === 2 && snapped > L.effK1) setK2(snapped);
  };

  const series = useMemo(
    () => computePayoffSeries(mode, L.xs, L.pos, L.effK1, L.effK2, L.shieldQty, shieldCost, weld),
    [mode, perpSide, L.xs, lev, margin, L.effK1, L.effK2, shieldCost, weld.totalCostUsdc, floor, L.entry],
  );
  const bamot = useMemo(() => computeBamotData(L.smile, L.ladder, L.xDomain), [L.spotKey, L.ladder, L.xDomain[0], L.xDomain[1]]);
  const wedgesCount = bamot.listed.filter((l) => l.r.wedgePp > 0).length;
  const gridStep = bamotGridStep(L.spot);
  const outcomes = computeShieldOutcomes(L.pos, L.liq, L.entry, L.effK1, L.shieldQty, shieldCost, shieldOn, L.xs);

  return {
    ...L,
    book,
    p1,
    shieldUnitPrice,
    shieldCost,
    worst,
    bleed,
    weld,
    weldStatus,
    scenarioTag,
    days,
    series,
    bamot,
    wedgesCount,
    gridStep,
    outcomes,
    setStrike,
    live: feed.sources.book === 'live' && feed.sources.oracles === 'live',
    shown: shieldOn ? worst.withShield : worst.without,
  };
}
