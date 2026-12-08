/**
 * Demo account + illustrative series. Everything here is badged on screen ("Demo account", "Illustrative"):
 * balances are not read from a wallet in this local build, and seeded paths are drawing shapes, not history.
 */
import { useSyncExternalStore } from 'react';
import type { FeedState } from './adapter';
import { mulberry32 } from './math';

export const DEMO_ACCOUNT = {
  name: 'Alex Rivera',
  equity: 24_840.5,
  change7d: 1_924.18,
  change7dPct: 8.4,
  availableUsdc: 10_000,
  marginUsagePct: 34,
} as const;

/** Seeded log-random-walk of n points that ends exactly at `end` (a drawing shape, never history). */
export function illustrativePath(seed: number, n: number, end: number, vol: number) {
  const rand = mulberry32(seed);
  const steps = Array.from({ length: n - 1 }, () => (rand() + rand() + rand() - 1.5) * vol);
  const out = [end];
  for (let i = steps.length - 1; i >= 0; i--) out.unshift(out[0] / Math.exp(steps[i]));
  return out;
}

export type Candle = [open: number, high: number, low: number, close: number];

/** 48 illustrative half-hour candles whose last close is `end`. Shape is seeded; only the end price is real. */
export function illustrativeCandles(seed: number, end: number, n = 48, vol = 0.0058): Candle[] {
  const rand = mulberry32(seed);
  const closes = illustrativePath(seed + 1, n + 1, end, vol);
  return closes.slice(1).map((close, i) => {
    const open = closes[i];
    const wick = () => Math.abs(rand() + rand() - 1) * vol * 0.9;
    return [open, Math.max(open, close) * (1 + wick()), Math.min(open, close) * (1 - wick()), close];
  });
}

/* ---------- In-session price recorder: real ticks only, since this tab opened ---------- */

const MAX = 180;
const history: Record<string, number[]> = {};
/** Provenance each series was recorded under: a switch (simulated → live) starts the series over. */
const sourceOf: Record<string, string> = {};
let lastTick = -1;
const subs = new Set<() => void>();
let version = 0;

/** Called with every feed state; records one sample per symbol per tick. */
export function recordPrices(feed: FeedState) {
  if (feed.tick === lastTick) return;
  lastTick = feed.tick;
  const push = (k: string, v: number | undefined, source: string) => {
    if (v == null || !Number.isFinite(v)) return;
    if (sourceOf[k] !== source) {
      sourceOf[k] = source;
      history[k] = [];
    }
    const a = (history[k] ??= []);
    a.push(v);
    if (a.length > MAX) a.shift();
  };
  push('SOL-PERP', feed.snapshot.book.markPrice, feed.sources.book);
  for (const o of feed.snapshot.oracles) push(o.symbol, o.price, feed.sources.oracles);
  version++;
  subs.forEach((f) => f());
}

export function usePriceHistory(key: string): number[] {
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    () => version,
  );
  return (history[key] ?? []).slice();
}
