import type { ExitWidthScenario, OrderbookLevel, PhoenixPerpBook } from '@galahad/shared-types';
import type { Provenance } from '../../data/adapter';
import type { PerpPosition } from '../../data/math';
import type { TicketIntent } from '../../store';
import { fixed, pct } from '../../ui';

export const TARGET_BUFFER = 1.6;
export const HEADROOM_MAX = 4;
export const LEVELS = 11;
export const MAX_BOOK_AGE_MS = 30_000;

export const STATE_LABEL = { safe: 'Safe', watch: 'Watch', danger: 'Danger' } as const;
export type ExitState = keyof typeof STATE_LABEL;

export interface LadderLevel extends OrderbookLevel {
  cum: number;
  hit: boolean;
}

export interface BookWalkResult {
  worstLevel: number | null;
  unfilled: number;
  totalDepth: number;
  trustedDepth: number;
  ladderSide: LadderLevel[];
  maxSize: number;
}

export interface ExitMetrics extends BookWalkResult {
  q: number | null;
  escapeQty: number;
  preRatio: number;
  preRatioClean: number;
  fullClose: boolean;
  postRatio: number | null;
  canStage: boolean;
  isPartialTrim: boolean;
  state: ExitState;
  spread: number;
  shockSign: string;
}

/** One exact cause per state — never a "missing fresh book" message about a fresh book. */
export function diagnoseBookIssue(bookSource: Provenance, book: PhoenixPerpBook, nowMs: number): string | null {
  if (bookSource !== 'live') {
    return 'Waiting for the live Phoenix SOL-PERP book: Exit Safety only reads real depth.';
  }
  if (book.symbol !== 'SOL-PERP') {
    return `Phoenix returned ${book.symbol}, not SOL-PERP — waiting for the SOL-PERP book.`;
  }
  if (book.bids.length === 0 || book.asks.length === 0) {
    return `Phoenix SOL-PERP book returned empty depth (slot ${book.slot.toLocaleString('en-US')}) — retrying.`;
  }
  if (book.freshness !== 'fresh') {
    return `Phoenix SOL-PERP book is ${book.freshness} (slot ${book.slot.toLocaleString('en-US')}) — waiting for a fresh slot.`;
  }
  const bookAgeMs = Math.max(0, nowMs - book.fetchedAtMs);
  if (bookAgeMs > MAX_BOOK_AGE_MS) {
    return `Phoenix SOL-PERP book is ${Math.round(bookAgeMs / 1000)} s old — waiting for a fresh slot.`;
  }
  return null;
}

export function headroomTone(v: number): 'success' | 'warning' | 'danger' {
  if (v >= TARGET_BUFFER) return 'success';
  if (v >= 1) return 'warning';
  return 'danger';
}

export function headroomToneClass(v: number): 'up' | 'warn' | 'down' {
  const t = headroomTone(v);
  if (t === 'success') return 'up';
  if (t === 'warning') return 'warn';
  return 'down';
}

/** Walk the displayed book under spoof-retention to find worst swept level and visible ladder rows. */
export function walkExitOrderBook(levels: readonly OrderbookLevel[], retention: number, escapeQty: number): BookWalkResult {
  let remaining = escapeQty;
  let worstLevel: number | null = null;
  let totalDepth = 0;
  for (const level of levels) {
    totalDepth += level.size;
    if (worstLevel === null) {
      remaining -= level.size * retention;
      if (remaining <= 0) worstLevel = level.price;
    }
  }

  let cum = 0;
  const ladderSide: LadderLevel[] = [];
  for (const level of levels) {
    const size = level.size * retention;
    if (size < 0.05) continue;
    const before = cum;
    cum += size;
    ladderSide.push({ ...level, size, cum, hit: before < escapeQty });
    if (ladderSide.length >= LEVELS) break;
  }

  const maxSize = Math.max(...ladderSide.map((l) => l.size), 1e-9);
  return {
    worstLevel,
    unfilled: Math.max(0, remaining),
    totalDepth,
    trustedDepth: totalDepth * retention,
    ladderSide,
    maxSize,
  };
}

export function computeExitMetrics(
  book: PhoenixPerpBook,
  activePos: PerpPosition,
  live: ExitWidthScenario,
  coverState: ExitState,
  retention: number,
  shock: number,
): ExitMetrics {
  const exitLevels = activePos.side === 'long' ? book.bids : book.asks;
  const q = live.requiredReduceQty;
  const sign = activePos.side === 'long' ? 1 : -1;
  // The escape sells q* when the shock calls for a reduction, else it closes the whole position (reduce-only).
  const escapeQty = q !== null && q > 0 ? q : activePos.size;
  const walk = walkExitOrderBook(exitLevels, retention, escapeQty);
  const sMark = book.markPrice * (1 - (sign * shock) / 100);
  const preEquity = activePos.collateral + sign * activePos.size * (sMark - activePos.entry);
  const preRatio = preEquity / (activePos.mmr * activePos.size * sMark);
  const preRatioClean = Math.abs(preRatio) < 0.005 ? 0 : preRatio;
  const fullClose = q !== null && q > 0 && (live.postHeadroomRatio === null || !Number.isFinite(live.postHeadroomRatio));
  const postRatio = q === null || fullClose ? null : 1 + live.postHeadroomRatio! / book.maintenanceMarginRatio;
  const state: ExitState =
    q === null || coverState === 'danger' ? 'danger' : preRatio < 1 || coverState === 'watch' ? 'watch' : 'safe';

  return {
    ...walk,
    q,
    escapeQty,
    preRatio,
    preRatioClean,
    fullClose,
    postRatio,
    canStage: walk.worstLevel !== null && escapeQty > 0,
    isPartialTrim: q !== null && q > 0 && escapeQty < activePos.size * 0.99,
    state,
    spread: book.asks[0].price - book.bids[0].price,
    shockSign: activePos.side === 'long' ? '−' : '+',
  };
}

export function buildEscapeIntent(params: {
  side: PerpPosition['side'];
  metrics: ExitMetrics;
  live: ExitWidthScenario;
  bookMarkPrice: number;
  retention: number;
  shock: number;
  onCancel: () => void;
}): TicketIntent | null {
  const { side, metrics, live, bookMarkPrice, retention, shock, onCancel } = params;
  const { canStage, worstLevel, escapeQty, isPartialTrim, q, shockSign } = metrics;
  if (!canStage || worstLevel === null) return null;

  const action = isPartialTrim ? (side === 'long' ? 'trim sell' : 'trim buy') : 'close';
  const goal = isPartialTrim ? `restores ${TARGET_BUFFER}× headroom, never opens` : 'closes full position, never opens';
  const fillPrice = q !== null && q > 0 ? (live.avgFillPrice ?? bookMarkPrice) : bookMarkPrice;

  return {
    view: 'trade',
    title: isPartialTrim ? `Trim position · ${action} ${fixed(escapeQty, 2)} SOL` : `Close position · ${fixed(escapeQty, 2)} SOL`,
    subtitle: `LIVE QUOTE · worst level ${fixed(worstLevel)} counting closest ${pct(retention, 0)} of book, ${shockSign}${shock}% shock · ${goal}`,
    legs: [
      {
        venue: 'phoenix_rise',
        program: 'phoenix_rise',
        market: 'SOL-PERP',
        side: side === 'long' ? 'REDUCE SELL IOC' : 'REDUCE BUY IOC',
        qty: escapeQty,
        price: worstLevel,
        notionalUsd: escapeQty * fillPrice,
      },
    ],
    exclusive: true,
    verb: isPartialTrim ? 'Sign position trim' : 'Sign position close',
    onCancel,
  };
}
