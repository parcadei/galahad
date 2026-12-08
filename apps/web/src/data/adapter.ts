/**
 * Galahad data adapter.
 *  1. LIVE: polls solana-bus (`/api/snapshot`) via VITE_GALAHAD_API_URL, http://127.0.0.1:8790 on local dev/preview ports, or same-origin `/api/*` when deployed.
 *  2. SNAPSHOT: when the bus is unreachable, walks the bundled snapshot forward with a seeded
 *     simulator. The UI badge reads LOCAL SNAPSHOT — offline data is never presented as live.
 *  Per-section provenance is tracked, so a bus that serves only some sections shows PARTIAL.
 */
import { useSyncExternalStore } from 'react';
import type { SeawallState } from '@galahad/shared-types';
import { newSeawallSim, stepSeawall, type SeawallSim } from './math';
import { createSimulator, type GalahadSnapshot } from './snapshot';
import { arrayOf, parseBook, parseHealth, parseOracle, parsePool, parseQuote, record } from './adapterParsers';
import { API_BASE, getJson } from './adapterSim';

export { parseU64, U64_MAX, type FinalizedFillLookupResult } from './adapterParsers';
export {
  API_BASE,
  fetchJitoTelemetry,
  iocLimitPrice,
  loadLeanReceipt,
  LOCAL_PREVIEW_NOTICE,
  localPreview,
  lookupFinalizedFill,
  planWalletlessPredictJitoBundle,
  PUBLIC_SIMULATION_PAYER,
  simulateTx,
  simulateWalletlessPredictSwap,
  type JitoBundlePlanOutcome,
  type LeanReceiptLoad,
  type SimulationOutcome,
  type TxIntent,
  type TxLeg,
  type WalletlessPredictSwap,
} from './adapterSim';

export type DataMode = 'live' | 'partial' | 'snapshot';
export type Provenance = 'live' | 'snapshot';
type Section = 'oracles' | 'pools' | 'book' | 'quotes' | 'seawall';

export interface FeedState {
  mode: DataMode;
  snapshot: GalahadSnapshot;
  seawall: SeawallState;
  seawallHistory: SeawallState[];
  sources: Record<Section, Provenance>;
  lastLiveAttemptMs: number;
  lastError?: string;
  tick: number;
}

const SLOT_MS = 400;
/** Poll every 5 s to match Vercel Edge s-maxage=5 and stay well within Helius Free plan (10 RPS) across concurrent judges. */
const LIVE_POLL_MS = 5_000;
const RETRY_MS = 8_000;
const TRANSIENT_RETRY_MS = 2_500;
/** Hold last verified live section up to 30 s across transient RPC hiccups so live $60 SOL never flashes to $142 offline snapshot. */
const LIVE_GRACE_MS = 30_000;
/** Require 3 consecutive poll failures after a live lock before degrading back to offline snapshot. */
const MAX_TRANSIENT_FAILURES = 3;
/** Slots of Flow Guard history pre-run at load (60 s at 400 ms) so its local-simulation chart starts populated. */
const SEAWALL_WARMUP_SLOTS = 150;
const ALL_SNAPSHOT_SOURCES: Record<Section, Provenance> = {
  oracles: 'snapshot', pools: 'snapshot', book: 'snapshot', quotes: 'snapshot', seawall: 'snapshot',
};

const sim = createSimulator();
let seawallSim: SeawallSim = newSeawallSim();
let nextAutoBurst = Date.now() + 18_000;
const listeners = new Set<() => void>();

interface LiveCache {
  oracles?: { data: GalahadSnapshot['oracles']; atMs: number };
  pools?: { data: GalahadSnapshot['pools']; atMs: number };
  book?: { data: GalahadSnapshot['book']; atMs: number };
  quotes?: { data: GalahadSnapshot['quotes']; atMs: number };
  feeds?: { data: GalahadSnapshot['feeds']; atMs: number };
}
const liveCache: LiveCache = {};
let hasLiveLock = false;
let consecutiveFailures = 0;

function initialState(): FeedState {
  const snapshot = sim.step();
  const now = Date.now();
  const warm: SeawallState[] = [];
  for (let i = SEAWALL_WARMUP_SLOTS - 1; i >= 0; i--) {
    const next = stepSeawall(seawallSim, sim.rand, now - i * SLOT_MS);
    seawallSim = next.sim;
    warm.push(next.state);
  }
  return {
    mode: 'snapshot',
    snapshot,
    seawall: warm[warm.length - 1],
    seawallHistory: warm,
    sources: { ...ALL_SNAPSHOT_SOURCES },
    lastLiveAttemptMs: 0,
    tick: 0,
  };
}

let state: FeedState = initialState();
const emit = (next: FeedState) => {
  state = next;
  listeners.forEach((l) => l());
};

/** The bus intentionally has a different wire shape from the browser snapshot. */
type BusSnapshot = {
  oraclePrices?: unknown;
  predictPools?: unknown;
  phoenixBooks?: unknown;
  crossVenueQuotes?: unknown;
  health?: unknown;
};

const prov = (live: boolean): Provenance => (live ? 'live' : 'snapshot');
const freshCached = <T>(entry: { data: T; atMs: number } | undefined, nowMs: number): T | undefined =>
  entry && nowMs - entry.atMs <= LIVE_GRACE_MS ? entry.data : undefined;

async function pollLive() {
  // The bus fan-outs to RPC plus external venue readers; allow their documented 2.5s cap.
  const live = record(await getJson<unknown>(`${API_BASE}/api/snapshot`, undefined, 8_000)) as BusSnapshot | null;
  if (!live) throw new Error('solana-bus returned a non-object snapshot');
  const nowMs = Date.now();
  const rawOracles = arrayOf(live.oraclePrices, parseOracle);
  const rawPools = arrayOf(live.predictPools, parsePool);
  const rawBook = arrayOf(live.phoenixBooks, parseBook).find((item) => item.symbol === 'SOL-PERP');
  const rawQuotes = arrayOf(live.crossVenueQuotes, parseQuote);
  const rawFeeds = arrayOf(live.health, parseHealth);

  if (rawOracles.length > 0) liveCache.oracles = { data: rawOracles, atMs: nowMs };
  if (rawPools.length > 0) liveCache.pools = { data: rawPools, atMs: nowMs };
  if (rawBook) liveCache.book = { data: rawBook, atMs: nowMs };
  if (rawQuotes.length > 0) liveCache.quotes = { data: rawQuotes, atMs: nowMs };
  if (rawFeeds.length > 0) liveCache.feeds = { data: rawFeeds, atMs: nowMs };

  const oracles = rawOracles.length > 0 ? rawOracles : freshCached(liveCache.oracles, nowMs);
  const pools = rawPools.length > 0 ? rawPools : freshCached(liveCache.pools, nowMs);
  const liveBook = rawBook ?? freshCached(liveCache.book, nowMs);
  const quotes = rawQuotes.length > 0 ? rawQuotes : freshCached(liveCache.quotes, nowMs);
  const feeds = rawFeeds.length > 0 ? rawFeeds : freshCached(liveCache.feeds, nowMs);

  const fallback = sim.step();
  const sources: FeedState['sources'] = {
    oracles: prov(!!oracles?.length),
    pools: prov(!!pools?.length),
    book: prov(!!liveBook),
    quotes: prov(!!quotes?.length),
    // SEAWALL is a local filter until the bus exposes a persisted state.
    seawall: 'snapshot',
  };
  const marketLiveCount = [sources.oracles, sources.pools, sources.book, sources.quotes].filter((s) => s === 'live').length;
  if (marketLiveCount === 0) throw new Error('solana-bus responded without market sections');
  hasLiveLock = true;
  consecutiveFailures = 0;
  const snapshot: GalahadSnapshot = {
    ...fallback,
    oracles: oracles?.length ? oracles : fallback.oracles,
    pools: pools?.length ? pools : fallback.pools,
    book: liveBook ?? fallback.book,
    quotes: quotes?.length ? quotes : fallback.quotes,
    feeds: feeds?.length ? feeds : fallback.feeds,
    smile: fallback.smile,
  };
  const seawall = state.seawall;
  emit({
    ...state,
    mode: marketLiveCount === 4 ? 'live' : 'partial',
    snapshot,
    seawall,
    seawallHistory: [...state.seawallHistory, seawall].slice(-150),
    sources,
    lastLiveAttemptMs: nowMs,
    lastError: undefined,
    tick: state.tick + 1,
  });
}

function simTick() {
  const now = Date.now();
  if (now > nextAutoBurst) {
    seawallSim = { ...seawallSim, burstSlotsLeft: 14 };
    nextAutoBurst = now + 90_000 + sim.rand() * 60_000;
  }
  const sw = stepSeawall(seawallSim, sim.rand, now);
  seawallSim = sw.sim;
  if (state.mode !== 'snapshot') {
    // Live bus owns market data; only the local SEAWALL filter advances if the bus lacks it.
    if (state.sources.seawall === 'snapshot') emit({ ...state, seawall: sw.state, seawallHistory: [...state.seawallHistory, sw.state].slice(-150) });
    return;
  }
  emit({ ...state, snapshot: sim.step(), seawall: sw.state, seawallHistory: [...state.seawallHistory, sw.state].slice(-150), tick: state.tick + 1 });
}

let running = false;
function start() {
  if (running) return;
  running = true;
  setInterval(simTick, SLOT_MS);
  const attempt = async () => {
    try {
      await pollLive();
      setTimeout(attempt, LIVE_POLL_MS);
    } catch (err) {
      consecutiveFailures += 1;
      const errMsg = err instanceof Error ? (err.name === 'AbortError' ? 'timeout' : err.message) : 'unreachable';
      if (hasLiveLock && consecutiveFailures < MAX_TRANSIENT_FAILURES) {
        // Ride out brief RPC hiccups without overwriting live market prices with the offline snapshot.
        emit({ ...state, lastLiveAttemptMs: Date.now(), lastError: errMsg });
        setTimeout(attempt, TRANSIENT_RETRY_MS);
        return;
      }
      hasLiveLock = false;
      emit({
        ...state,
        mode: 'snapshot',
        sources: { ...ALL_SNAPSHOT_SOURCES },
        lastLiveAttemptMs: Date.now(),
        lastError: errMsg,
      });
      setTimeout(attempt, RETRY_MS);
    }
  };
  void attempt();
}

export function useFeed(): FeedState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      start();
      return () => void listeners.delete(cb);
    },
    () => state,
  );
}

/** Demo control: forces a burst of correlated sniper flow into the SEAWALL filter. */
export function injectSniperBurst() {
  seawallSim = { ...seawallSim, burstSlotsLeft: 16 };
}
