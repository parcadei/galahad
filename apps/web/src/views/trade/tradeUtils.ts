import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { Provenance } from '../../data/adapter';
import { DEMO_ACCOUNT } from '../../data/demo';
import type { OraclePrice, PredictPool, RangeWeldResult } from '@galahad/shared-types';
import { scenarioLadderAt } from '../../data/snapshot';
import type { TicketIntent } from '../../store';
import { fixed, pct, ticks, usd, usdCompact } from '../../ui';
import {
  computeBamot,
  dedupeLadder,
  digitalProb,
  fundingBleed,
  perpPnl,
  type PerpPosition,
  type VolSmile,
} from '../../data/math';

export type Mode = 'shield' | 'weld' | 'bamot';

export const WELD_BUDGET = 10_000;
export const DEFAULT_MARGIN = 6_000;
export const MODE_LABEL: Record<Mode, string> = { shield: 'Crash Shield', weld: 'Range Band', bamot: 'No-Arb Band' };
export const HOUR = 3_600_000;

export type TradeQuote = {
  strike: number;
  priceYes: number;
  priceNo: number;
  expiryMs: number;
  yesMint?: string;
  noMint?: string;
  address?: string;
  source: 'live' | 'snapshot' | 'scenario';
};

export type BamotListing = { pool: TradeQuote; r: NonNullable<ReturnType<typeof computeBamot>> };

export type BamotGridPoint = { k: number; lo: number; hi: number; model: number };

export type BamotData = {
  grid: BamotGridPoint[];
  listed: BamotListing[];
};

export type PayoffSeries = {
  xs: number[];
  a: number[];
  b: number[];
  c: number[];
};

export type SettlementOutcome = {
  key: 'crash' | 'mid' | 'rally';
  x: number;
  label: string;
  pnl: number;
  note?: string;
  isWorst?: boolean;
};

export type EndLabel = {
  y: number;
  text: string;
  tone: string;
};

/** Signed whole dollars: +$9,811 / −$6,000. */
export const sUsd = (v: number) => `${v > 0.5 ? '+' : v < -0.5 ? '−' : ''}$${fixed(Math.abs(v), 0)}`;

/** One-line holding-fee readout: the position row renders the parts, the ticket shows the joined note. */
export function bleedParts(bleed: ReturnType<typeof fundingBleed>, on: boolean, side: 'long' | 'short' = 'long') {
  const earning = side === 'short' && bleed.perHourUsd < -0.005;
  const lead = bleed.crossesFloor
    ? `Wipe-out $${fixed(bleed.liqAfter)}`
    : earning
      ? `+${usd(Math.abs(bleed.perHourUsd * 24), 0)}/day`
      : `${usd(bleed.perHourUsd * 24, 0)}/day`;
  const rest = bleed.crossesFloor
    ? side === 'short'
      ? 'below the ceiling'
      : 'above the floor'
    : earning
      ? 'earned at current rate'
      : `${pct(Math.max(0, bleed.erodedPct), 0)} of margin${on ? '' : ' at current rate'}`;
  const advice = bleed.flagged ? 'Lower leverage or shorten hold' : null;
  return { lead, rest, advice };
}

export function bleedText(bleed: ReturnType<typeof fundingBleed>, on: boolean, side: 'long' | 'short' = 'long') {
  const { lead, rest, advice } = bleedParts(bleed, on, side);
  return [`Holding fee ${lead}`, rest, advice].filter(Boolean).join(' · ');
}

export function refLines(lo: number, hi: number) {
  const all = ticks(lo, hi, 4).filter((t) => Math.abs(t) > 1e-9);
  return all.length <= 3 ? all : [all[0], all[Math.floor(all.length / 2)], all[all.length - 1]];
}

/** Separate colliding right-edge SVG labels vertically while keeping them within [top + 8, bot - 2]. */
export function placeEndLabels(raw: EndLabel[], top: number, bot: number): EndLabel[] {
  const labels = raw.map((item) => ({ ...item })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) {
    if (labels[i].y - labels[i - 1].y < 16) labels[i].y = labels[i - 1].y + 16;
  }
  for (const label of labels) {
    label.y = Math.min(bot - 2, Math.max(top + 8, label.y));
  }
  for (let i = labels.length - 2; i >= 0; i--) {
    labels[i].y = Math.min(labels[i].y, labels[i + 1].y - 16);
  }
  return labels;
}

/** Push overlapping axis tags apart by at least minGap px (the reference lines keep true prices). */
export function placeAxisTags<K extends string>(entries: Array<{ k: K; y: number }>, minGap = 24): Record<K, number> {
  const sorted = entries.map((e) => ({ ...e })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].y - sorted[i - 1].y < minGap) sorted[i].y = sorted[i - 1].y + minGap;
  }
  return Object.fromEntries(sorted.map((v) => [v.k, v.y])) as Record<K, number>;
}

/** Keyboard handler that steps a strike slider across discrete listed strikes. */
export function stepStrikeByKey(strikes: number[], current: number, onChange: (v: number) => void) {
  return (e: KeyboardEvent<SVGGElement>) => {
    const i = strikes.indexOf(current);
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      onChange(strikes[Math.min(strikes.length - 1, i + 1)]);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      onChange(strikes[Math.max(0, i - 1)]);
    } else {
      return;
    }
    e.preventDefault();
  };
}

/**
 * Pointer-drag helper for SVG handles along x or y axis.
 * DOGS CWE-404 fix: tracks active window pointer listeners in a ref and guarantees teardown on pointerup,
 * pointercancel, re-drag, or component unmount.
 */
export function useSvgDrag(
  svgRef: RefObject<SVGSVGElement | null>,
  axis: 'x' | 'y',
  toValue: (px: number) => number,
  onChange: (v: number) => void,
) {
  const cleanupRef = useRef<(() => void) | null>(null);
  const toValueRef = useRef(toValue);
  const onChangeRef = useRef(onChange);
  toValueRef.current = toValue;
  onChangeRef.current = onChange;

  useEffect(() => () => cleanupRef.current?.(), []);

  return {
    onPointerDown(e: ReactPointerEvent<SVGGElement>) {
      const svg = svgRef.current;
      if (!svg) return;
      e.preventDefault();
      cleanupRef.current?.();
      e.currentTarget.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const r = svg.getBoundingClientRect();
        const px = axis === 'x' ? ev.clientX - r.left : ev.clientY - r.top;
        onChangeRef.current(toValueRef.current(px));
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        cleanupRef.current = null;
      };
      cleanupRef.current = cleanup;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
  };
}

export interface DomainFrame {
  lo: number;
  hi: number;
  fy: number;
}

export interface StrikeDragFrames {
  plotH: number;
  pBot: number;
  now: DomainFrame;
  top: DomainFrame;
  bot: DomainFrame;
}

export interface StrikeDragState {
  /** Continuous live price under the pointer (with subtle C1 magnetic feel near listed strikes). */
  price: number;
  /** Live y-axis domain [lo, hi] growing smoothly with the dragged floor. */
  lo: number;
  hi: number;
  /** Currently snapped real on-chain $PREDICT strike. */
  activeStrike: number;
  /** Cumulative vertical pointer travel in px (blends initial rest tag stagger smoothly without grab jump). */
  travelPx: number;
  /** True during the brief post-release settle glide when released mid-way between two strikes. */
  settling?: boolean;
}

const smoothstep = (t: number) => t * t * (3 - 2 * t);
const easeOutCubic = (t: number) => 1 - (1 - t) * (1 - t) * (1 - t);
const SETTLE_MS = 140;

function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'on') return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}

/**
 * Smooth cursor-locked vertical drag whose chart y-axis grows live with the green floor/ceiling:
 * zero jump on grab, 1:1 true-price tracking across the candles, smoothstep expansion toward the
 * top/bottom strike bounds so all real $PREDICT strikes enter at true prices, zero jump on endpoint
 * release, and a brief ease-out glide when released mid-way between two strikes.
 * CWE-404 safe listener + rAF cleanup.
 */
export function useStrikeStepDrag(
  strikes: readonly number[],
  current: number,
  getFrames: () => StrikeDragFrames,
  onChange: (v: number) => void,
  getRestFrame?: (strike: number) => DomainFrame,
) {
  const [drag, setDrag] = useState<StrikeDragState | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const settleRafRef = useRef<number | null>(null);
  const stateRef = useRef({ strikes, current, getFrames, onChange, getRestFrame });
  stateRef.current = { strikes, current, getFrames, onChange, getRestFrame };

  const cancelSettle = () => {
    if (settleRafRef.current !== null) {
      cancelAnimationFrame(settleRafRef.current);
      settleRafRef.current = null;
    }
  };

  useEffect(
    () => () => {
      cleanupRef.current?.();
      cancelSettle();
    },
    [],
  );

  return {
    drag,
    onPointerDown(e: ReactPointerEvent<SVGGElement>) {
      const { strikes: list, current: startVal, getFrames: readFrames } = stateRef.current;
      if (list.length < 2) return;
      const { plotH, pBot, now, top, bot } = readFrames();
      if (!(plotH > 0)) return;
      e.preventDefault();
      cleanupRef.current?.();
      cancelSettle();
      e.currentTarget.setPointerCapture(e.pointerId);

      const sMin = list[0];
      const sMax = list[list.length - 1];
      let minGap = Infinity;
      for (let i = 1; i < list.length; i++) minGap = Math.min(minGap, Math.abs(list[i] - list[i - 1]));
      const pullBand = Number.isFinite(minGap) ? minGap * 0.14 : 0;

      const startClientY = e.clientY;
      const startY = now.fy;
      const topY = Math.min(top.fy, startY);
      const botY = Math.max(bot.fy, startY);
      const uTop = Math.max(0.05, (pBot - topY) / plotH);
      const uBot = Math.min(0.95, (pBot - botY) / plotH);
      const hiTop = Math.max(top.hi, (sMax - (1 - uTop) * top.lo) / uTop);
      const loBot = Math.min(bot.lo, (sMin - uBot * bot.hi) / (1 - uBot));
      const upRoom = Math.max(48, startY - topY);
      const dnRoom = Math.max(48, botY - startY);

      let lastStrike = nearestStrike(list, startVal);
      let latestDrag: StrikeDragState = { price: startVal, lo: now.lo, hi: now.hi, activeStrike: lastStrike, travelPx: 0 };
      setDrag(latestDrag);

      const move = (ev: PointerEvent) => {
        const dy = ev.clientY - startClientY;
        const my = startY + dy;
        const clampedY = Math.max(topY, Math.min(botY, my));
        const u = (pBot - clampedY) / plotH;
        let lo = now.lo;
        let hi = now.hi;
        if (my < startY) {
          const ease = smoothstep(Math.min(1, (startY - my) / upRoom));
          lo = now.lo + (top.lo - now.lo) * ease;
          hi = now.hi + (hiTop - now.hi) * ease;
        } else if (my > startY) {
          const ease = smoothstep(Math.min(1, (my - startY) / dnRoom));
          lo = now.lo + (loBot - now.lo) * ease;
          hi = now.hi + (bot.hi - now.hi) * ease;
        }
        const rawPrice = Math.max(sMin, Math.min(sMax, lo + u * (hi - lo)));
        const activeStrike = nearestStrike(list, rawPrice);
        const dist = activeStrike - rawPrice;
        // Subtle C1 magnetic pull near each listed $PREDICT strike (strictly monotonic everywhere).
        const price =
          pullBand > 0 && Math.abs(dist) < pullBand
            ? rawPrice + dist * 0.35 * (1 - Math.abs(dist) / pullBand)
            : rawPrice;
        latestDrag = { price, lo, hi, activeStrike, travelPx: Math.abs(dy) };
        setDrag(latestDrag);
        if (activeStrike !== lastStrike) {
          lastStrike = activeStrike;
          stateRef.current.onChange(activeStrike);
        }
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        cleanupRef.current = null;

        const targetRest = stateRef.current.getRestFrame?.(lastStrike);
        const needsGlide =
          !!targetRest &&
          !prefersReducedMotion() &&
          (Math.abs(latestDrag.price - lastStrike) > 0.02 ||
            Math.abs(latestDrag.lo - targetRest.lo) > 0.01 ||
            Math.abs(latestDrag.hi - targetRest.hi) > 0.01);

        if (!needsGlide || !targetRest) {
          setDrag(null);
          return;
        }

        const from = { ...latestDrag };
        const t0 = performance.now();
        const step = (nowMs: number) => {
          const rawT = Math.min(1, (nowMs - t0) / SETTLE_MS);
          const k = easeOutCubic(rawT);
          if (rawT >= 1) {
            settleRafRef.current = null;
            setDrag(null);
            return;
          }
          setDrag({
            price: from.price + (lastStrike - from.price) * k,
            lo: from.lo + (targetRest.lo - from.lo) * k,
            hi: from.hi + (targetRest.hi - from.hi) * k,
            activeStrike: lastStrike,
            travelPx: from.travelPx * (1 - k),
            settling: true,
          });
          settleRafRef.current = requestAnimationFrame(step);
        };
        settleRafRef.current = requestAnimationFrame(step);
      };
      cleanupRef.current = cleanup;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
  };
}

export function computePayoffSeries(
  mode: Mode,
  xs: number[],
  pos: PerpPosition,
  effK1: number,
  effK2: number,
  shieldQty: number,
  shieldCost: number,
  weld: RangeWeldResult,
): PayoffSeries {
  if (mode === 'shield') {
    const perp = xs.map((x) => perpPnl(pos, x));
    const isShort = pos.side === 'short';
    const leg = xs.map((x) => ((isShort ? x >= effK1 : x < effK1) ? shieldQty : 0) - shieldCost);
    return { xs, a: perp.map((v, i) => v + leg[i]), b: perp, c: leg };
  }
  const at = (x: number) => (x < effK1 ? weld.payoutBelow : x < effK2 ? weld.payoutInside : weld.payoutAbove);
  return { xs, a: xs.map((x) => at(x) - weld.totalCostUsdc), b: xs.map(() => 0), c: xs.map(() => 0) };
}

export function computeBamotData(smile: VolSmile, ladder: TradeQuote[], xDomain: [number, number]): BamotData {
  const grid: BamotGridPoint[] = [];
  const step = Math.max(0.25, (xDomain[1] - xDomain[0]) / 72);
  for (let k = xDomain[0]; k <= xDomain[1] + 1e-9; k += step) {
    const kk = Math.min(k, xDomain[1]);
    const b = computeBamot(smile, kk, 0);
    if (b?.feasible && Number.isFinite(b.pMin) && Number.isFinite(b.pMax)) {
      grid.push({ k: kk, lo: b.pMin, hi: b.pMax, model: digitalProb(smile, kk) });
    }
  }
  const listed = ladder.flatMap((pool) => {
    const r = computeBamot(smile, pool.strike, pool.priceYes);
    return r?.feasible ? [{ pool, r }] : [];
  });
  return { grid, listed };
}

export function buildTradeTicketIntent(params: {
  escape: TicketIntent | null;
  mode: Mode;
  lev: number;
  margin: number;
  setMargin: (v: number) => void;
  pos: PerpPosition;
  entry: number;
  liq: number;
  effK1: number;
  effK2: number;
  floor: number;
  p1: TradeQuote;
  p2: TradeQuote;
  poolSource: Provenance;
  shieldOn: boolean;
  shieldQty: number;
  worst: { withShield: number; without: number };
  bleedFlagged: boolean;
  bleedNote: string;
  weld: RangeWeldResult;
  weldStatus: string;
}): TicketIntent {
  const {
    escape,
    mode,
    lev,
    margin,
    setMargin,
    pos,
    entry,
    liq,
    effK1,
    effK2,
    floor,
    p1,
    p2,
    poolSource,
    shieldOn,
    shieldQty,
    worst,
    bleedFlagged,
    bleedNote,
    weld,
    weldStatus,
  } = params;
  if (escape) return escape;

  if (mode === 'bamot' || (mode === 'weld' && (!p1.yesMint || !p2.noMint))) {
    return {
      view: 'trade',
      title: `${MODE_LABEL[mode]} · scenario preview`,
      subtitle:
        mode === 'weld'
          ? `Range Band SOL ${effK1}–${effK2} · ${fixed(floor, 0)} contracts · modeled cost ${usd(weld.totalCostUsdc)}`
          : 'Options-implied odds comparison, not a perp order',
      legs: [],
      note: 'No live SOL threshold ladder: scenario legs are not staged.',
    };
  }

  if (mode === 'weld' && p1.yesMint && p2.noMint) {
    return {
      view: 'trade',
      title: `Range Band · SOL ${effK1}–${effK2}`,
      subtitle: `Pays ${usd(weld.payoutBelow, 0)} outside, ${usd(weld.payoutInside, 0)} inside · one atomic pm-AMM route`,
      legs: [
        { venue: 'predict_pm_amm', program: 'predict_pm_amm', market: `SOL≥${effK1}`, side: 'BUY YES', qty: weld.qtyYesLow, price: p1.priceYes, notionalUsd: weld.qtyYesLow * p1.priceYes, mint: p1.yesMint, poolAddress: poolSource === 'live' ? p1.address : undefined },
        { venue: 'predict_pm_amm', program: 'predict_pm_amm', market: `SOL≥${effK2}`, side: 'BUY NO', qty: weld.qtyNoHigh, price: p2.priceNo, notionalUsd: weld.qtyNoHigh * p2.priceNo, mint: p2.noMint, poolAddress: poolSource === 'live' ? p2.address : undefined },
      ],
      verb: 'Place Range Band',
      note: weld.feasible ? undefined : `Infeasible (${weldStatus}): raise the budget or narrow the floor.`,
    };
  }

  const isShort = pos.side === 'short';
  const shieldMint = isShort ? p1.yesMint : p1.noMint;
  const shieldPrice = isShort ? p1.priceYes : p1.priceNo;
  const shieldSide: 'YES' | 'NO' = isShort ? 'YES' : 'NO';
  const verb = shieldMint && shieldOn ? 'Place protected order' : shieldMint ? 'Place order · Shield off' : 'Place order · Shield not available live';
  const shieldPart = !shieldMint
    ? { note: 'Shield quotes are a scenario (no live SOL threshold ladder): no shield leg is staged.' }
    : {
        shield: {
          perpNotionalUsd: pos.size * entry,
          liqPrice: liq,
          strike: effK1,
          noPrice: p1.priceNo,
          noMint: p1.noMint ?? shieldMint,
          shieldSide,
          shieldPrice,
          shieldMint,
          poolAddress: poolSource === 'live' ? p1.address : undefined,
          maxLossUsd: shieldQty,
        },
      };

  return {
    view: 'trade',
    title: `SOL-PERP ${pos.side} ${lev}× · Phoenix Rise`,
    subtitle: `${fixed(pos.size, 1)} SOL · entry ${fixed(entry)} · wipe-out ${fixed(liq)} unprotected`,
    legs: [{ venue: 'phoenix_rise', program: 'phoenix_rise', market: 'SOL-PERP', side: isShort ? 'SHORT' : 'LONG', qty: pos.size, price: entry, notionalUsd: pos.size * entry }],
    amount: { label: 'Margin', value: margin, max: DEMO_ACCOUNT.availableUsdc, onChange: setMargin },
    perp: { side: pos.side, lev, closeOut: liq, worstWith: worst.withShield, worstWithout: worst.without, scenario: !shieldMint || poolSource === 'snapshot', bleedFlagged, bleedNote },
    verb,
    ...shieldPart,
  };
}

export function formatWeldStatus(weld: RangeWeldResult): string {
  if (weld.feasible) return 'one atomic route · 200 bps per leg';
  if (weld.uncoveredOutcome) return `uncovered: ${weld.uncoveredOutcome}`;
  return `over the ${usdCompact(WELD_BUDGET)} budget`;
}

export function findOracle(oracles: readonly OraclePrice[], symbol: OraclePrice['symbol']): OraclePrice | undefined {
  return oracles.find((o) => o.symbol === symbol);
}

export function buildLiveLadder(pools: readonly PredictPool[], source: Provenance): TradeQuote[] {
  return dedupeLadder(pools).map((p) => ({
    strike: p.strike,
    priceYes: p.priceYes,
    priceNo: p.priceNo,
    expiryMs: p.expiryMs,
    yesMint: p.yesMint,
    noMint: p.noMint,
    address: p.address,
    source,
  }));
}

export function buildActiveLadder(liveLadder: TradeQuote[], scenarioOnly: boolean, entryKey: number, nowMinute: number): TradeQuote[] {
  if (!scenarioOnly) return liveLadder;
  return scenarioLadderAt(entryKey / 20, nowMinute * 60_000).map((q) => ({ ...q, source: 'scenario' as const }));
}

export function nearestStrike(strikes: readonly number[], v: number): number {
  return strikes.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), strikes[0]);
}

export function poolAtStrike(ladder: readonly TradeQuote[], strikes: readonly number[], k: number): TradeQuote {
  return ladder.find((p) => p.strike === k) ?? ladder.find((p) => p.strike === nearestStrike(strikes, k))!;
}

const compactDollars = (v: number) =>
  v >= 1000 ? `$${fixed(v / 1000, v % 1000 === 0 ? 0 : 1)}k` : usd(v, 0);

/**
 * Three settlement scenarios that ALWAYS reconcile to the dollar with the hero worst-case headline:
 * crash below the floor, the exact worst-case grid price (just above the floor when shielded), and an upside rally.
 */
export function computeShieldOutcomes(
  pos: PerpPosition,
  liq: number,
  entry: number,
  effK1: number,
  shieldQty: number,
  shieldCost: number,
  shieldOn: boolean,
  xs: readonly number[],
): SettlementOutcome[] {
  const isShort = pos.side === 'short';
  const pnlWith = (x: number) => perpPnl(pos, x) + ((isShort ? x >= effK1 : x < effK1) ? shieldQty : 0) - shieldCost;
  const pnlWithout = (x: number) => perpPnl(pos, x);
  const payoutNote = `shield pays ${compactDollars(shieldQty)}`;

  if (isShort) {
    const dropX = Math.max(1, Math.min(entry * 0.88, effK1 * 0.92));
    const squeezeX = Math.max(liq * 1.01, entry * 1.08, effK1 * 1.04);
    if (!shieldOn) {
      return [
        { key: 'crash', x: dropX, label: `Drop · $${fixed(dropX)}`, pnl: pnlWithout(dropX) },
        { key: 'mid', x: entry, label: `At $${fixed(entry)}`, pnl: pnlWithout(entry) },
        { key: 'rally', x: squeezeX, label: `Squeeze · $${fixed(squeezeX)} (worst)`, pnl: pnlWithout(squeezeX), note: 'wiped out', isWorst: true },
      ];
    }
    let xWorst = effK1;
    let minWith = Infinity;
    for (const x of xs) {
      const v = pnlWith(x);
      if (v < minWith) {
        minWith = v;
        xWorst = x;
      }
    }
    if (effK1 <= entry) {
      const ceilText = `$${fixed(effK1, effK1 % 1 ? 1 : 0)}`;
      const justBelowX = Math.max(1, effK1 - 0.05);
      const squeezePnl = pnlWith(squeezeX);
      const justBelowPnl = pnlWith(justBelowX);
      const squeezeIsWorst = squeezePnl <= justBelowPnl + 0.5;
      return [
        { key: 'crash', x: dropX, label: `Drop · $${fixed(dropX)}`, pnl: pnlWith(dropX) },
        { key: 'mid', x: justBelowX, label: `Just below ${ceilText}`, pnl: justBelowPnl, note: 'shield pays $0', isWorst: !squeezeIsWorst },
        { key: 'rally', x: squeezeX, label: `Above ${ceilText}`, pnl: squeezePnl, note: payoutNote, isWorst: squeezeIsWorst },
      ];
    }
    if (xWorst <= effK1 && xWorst > dropX) {
      return [
        { key: 'crash', x: dropX, label: `Drop · $${fixed(dropX)}`, pnl: pnlWith(dropX) },
        {
          key: 'mid',
          x: xWorst,
          label: `At $${fixed(xWorst)} (worst)`,
          pnl: minWith,
          note: xWorst >= liq ? 'wiped out · no payout' : undefined,
          isWorst: true,
        },
        { key: 'rally', x: squeezeX, label: `Squeeze · $${fixed(squeezeX)}`, pnl: pnlWith(squeezeX), note: payoutNote },
      ];
    }
    return [
      { key: 'crash', x: dropX, label: `Drop · $${fixed(dropX)}`, pnl: pnlWith(dropX) },
      { key: 'mid', x: entry, label: `At $${fixed(entry)}`, pnl: pnlWith(entry) },
      { key: 'rally', x: squeezeX, label: `Squeeze · $${fixed(squeezeX)} (worst)`, pnl: pnlWith(squeezeX), note: payoutNote, isWorst: true },
    ];
  }

  const crashX = Math.min(liq * 0.99, entry * 0.92, effK1 * 0.96);
  const rallyX = Math.max(entry * 1.12, effK1 * 1.08);

  if (!shieldOn) {
    return [
      { key: 'crash', x: crashX, label: `Crash · $${fixed(crashX)} (worst)`, pnl: pnlWithout(crashX), note: 'wiped out', isWorst: true },
      { key: 'mid', x: entry, label: `At $${fixed(entry)}`, pnl: pnlWithout(entry) },
      { key: 'rally', x: rallyX, label: `Rally · $${fixed(rallyX)}`, pnl: pnlWithout(rallyX) },
    ];
  }

  let xWorst = effK1;
  let minWith = Infinity;
  for (const x of xs) {
    const v = pnlWith(x);
    if (v < minWith) {
      minWith = v;
      xWorst = x;
    }
  }

  // Floor-at-or-above-spot regime (e.g. $60 floor when SOL is $59.84): show crash, just-above-floor loss cliff, and rally.
  if (effK1 >= entry) {
    const floorText = `$${fixed(effK1, effK1 % 1 ? 1 : 0)}`;
    const justAboveX = effK1 + 0.05;
    const crashPnl = pnlWith(crashX);
    const justAbovePnl = pnlWith(justAboveX);
    const crashIsWorst = crashPnl <= justAbovePnl + 0.5;
    return [
      { key: 'crash', x: crashX, label: `Below ${floorText}`, pnl: crashPnl, note: payoutNote, isWorst: crashIsWorst },
      {
        key: 'mid',
        x: justAboveX,
        label: `Just above ${floorText}`,
        pnl: justAbovePnl,
        note: 'shield pays $0',
        isWorst: !crashIsWorst,
      },
      { key: 'rally', x: rallyX, label: `Rally · $${fixed(rallyX)}`, pnl: pnlWith(rallyX) },
    ];
  }

  // Standard & below-liq regimes (floor < spot): worst outcome occurs at or just above the floor (shield pays $0).
  if (xWorst >= effK1 && xWorst < rallyX) {
    return [
      { key: 'crash', x: crashX, label: `Crash · $${fixed(crashX)}`, pnl: pnlWith(crashX), note: payoutNote },
      {
        key: 'mid',
        x: xWorst,
        label: `At $${fixed(xWorst)} (worst)`,
        pnl: minWith,
        note: xWorst <= liq ? 'wiped out · no payout' : undefined,
        isWorst: true,
      },
      { key: 'rally', x: rallyX, label: `Rally · $${fixed(rallyX)}`, pnl: pnlWith(rallyX) },
    ];
  }

  // Fallback high-floor regime: worst case occurs below wipe-out where the shield pays out.
  return [
    { key: 'crash', x: crashX, label: `Crash · $${fixed(crashX)} (worst)`, pnl: pnlWith(crashX), note: payoutNote, isWorst: true },
    { key: 'mid', x: entry, label: `At $${fixed(entry)}`, pnl: pnlWith(entry) },
    { key: 'rally', x: rallyX, label: `Rally · $${fixed(rallyX)}`, pnl: pnlWith(rallyX) },
  ];
}
