import type { CrossVenueQuote, FeedHealth, VenueSource } from '../../shared-types/index.js';
import { errorDetail } from './rpc.js';

export const VENUE_CACHE_TTL_MS = 20_000;
export const VENUE_TIMEOUT_MS = 2_500;
const MAX_POLYMARKET_MARKETS = 12;
const MAX_KALSHI_MARKETS = 8;

const POLYMARKET_GAMMA = 'https://gamma-api.polymarket.com/markets/keyset';
const POLYMARKET_CLOB = 'https://clob.polymarket.com/books';
const KALSHI_MARKETS = 'https://api.elections.kalshi.com/trade-api/v2/markets';
const DERIBIT_SUMMARY = 'https://www.deribit.com/api/v2/public/get_book_summary_by_currency';
const DRIFT_CONTRACTS = 'https://data.api.drift.trade/contracts';

/** Native-priced venue data is intentionally kept out of CrossVenueQuote.
 * Deribit and Drift prices are USD/native contract prices, not probabilities.
 */
export interface DerivativeVenueQuote {
  id: string;
  venue: 'deribit' | 'drift';
  title: string;
  symbol?: 'SOL' | 'BTC' | 'ETH';
  expiryMs?: number;
  bid: number;
  ask: number;
  mid: number;
  markPrice?: number;
  indexPrice?: number;
  fundingRate?: number;
  baseCurrency?: string;
  quoteCurrency?: string;
  volume24hUsd?: number;
  fetchedAtMs: number;
  url?: string;
}

export interface VenueSnapshot {
  quotes: CrossVenueQuote[];
  derivativeQuotes: DerivativeVenueQuote[];
  health: FeedHealth[];
}

export type VenueSnapshotLoader = () => Promise<VenueSnapshot>;

type RecordValue = Record<string, unknown>;
type VenuePayload = Pick<VenueSnapshot, 'quotes' | 'derivativeQuotes'>;

interface CacheEntry {
  expiresAt: number;
  payload: VenuePayload;
  error?: Error;
}

function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordValue
    : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function number(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value)
    : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function probability(value: unknown): number | undefined {
  const parsed = number(value);
  return parsed !== undefined && parsed >= 0 && parsed <= 1 ? parsed : undefined;
}

function positive(value: unknown): number | undefined {
  const parsed = number(value);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function jsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function expiry(value: unknown): number | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function symbolFor(title: string): 'SOL' | 'BTC' | 'ETH' | undefined {
  const upper = title.toUpperCase();
  if (/\bSOL(?:ANA)?\b/.test(upper)) return 'SOL';
  if (/\b(?:BTC|BITCOIN)\b/.test(upper)) return 'BTC';
  if (/\bETH(?:EREUM)?\b/.test(upper)) return 'ETH';
  return undefined;
}

function parseOrderLevel(raw: unknown): { price: number; size: number } | null {
  const item = record(raw);
  const rawPrice = item ? item.price : Array.isArray(raw) ? raw[0] : undefined;
  const rawSize = item ? item.size : Array.isArray(raw) ? raw[1] : undefined;
  const price = probability(rawPrice);
  const size = positive(rawSize);
  return price !== undefined && size !== undefined ? { price, size } : null;
}

function bestLevel(value: unknown, side: 'bid' | 'ask'): number | undefined {
  let best: number | undefined;
  for (const raw of array(value)) {
    const level = parseOrderLevel(raw);
    if (!level) continue;
    if (best === undefined || (side === 'bid' ? level.price > best : level.price < best)) best = level.price;
  }
  return best;
}

async function fetchJson(fetcher: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetcher(url, { ...init, redirect: 'error' });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`${response.status} ${response.statusText}${body ? `: ${body.slice(0, 180)}` : ''}`);
  }
  return response.json();
}

function quoteIsValid(bid: number, ask: number): boolean {
  return bid >= 0 && ask <= 1 && bid <= ask;
}

function freshHealth(source: VenueSource, startedAt: number, detail?: string): FeedHealth {
  return {
    source,
    status: 'fresh',
    timestampMs: Date.now(),
    latencyMs: Date.now() - startedAt,
    ...(detail ? { detail } : {}),
  };
}

function unavailableHealth(source: VenueSource, startedAt: number, error: unknown): FeedHealth {
  return {
    source,
    status: 'unavailable',
    timestampMs: Date.now(),
    latencyMs: Date.now() - startedAt,
    detail: errorDetail(error),
  };
}

function parsePolymarketMarkets(body: unknown): RecordValue[] {
  const root = record(body);
  const values = Array.isArray(body) ? body : root?.markets;
  return array(values).map(record).filter((item): item is RecordValue => item !== null);
}

type PolymarketMeta = { conditionId: string; title: string; endDate: number; volume24hUsd?: number };

function extractPolymarketTokens(markets: readonly RecordValue[]) {
  const tokenToMarket = new Map<string, PolymarketMeta>();
  const requests: Array<{ token_id: string }> = [];
  for (const market of markets) {
    const outcomes = jsonArray(market.outcomes);
    const tokens = jsonArray(market.clobTokenIds);
    if (outcomes.length !== 2 || tokens.length !== 2 || outcomes[0] !== 'Yes' || outcomes[1] !== 'No') continue;
    const title = text(market.question);
    const conditionId = text(market.conditionId);
    const endDate = expiry(market.endDate);
    const token = text(tokens[0]);
    if (!title || !conditionId || endDate === undefined || !token) continue;
    tokenToMarket.set(token, { conditionId, title, endDate, volume24hUsd: nonnegative(market.volume24hr) });
    requests.push({ token_id: token });
  }
  return { tokenToMarket, requests };
}

function parsePolymarketBook(raw: unknown, tokenToMarket: ReadonlyMap<string, PolymarketMeta>, fetchedAtMs: number): CrossVenueQuote | null {
  const book = record(raw);
  const assetId = book ? text(book.asset_id) : undefined;
  const meta = assetId ? tokenToMarket.get(assetId) : undefined;
  if (!book || !assetId || !meta || text(book.market) !== meta.conditionId || number(book.timestamp) === undefined) return null;
  const bid = bestLevel(book.bids, 'bid');
  const ask = bestLevel(book.asks, 'ask');
  if (bid === undefined || ask === undefined || !quoteIsValid(bid, ask)) return null;
  return {
    id: `polymarket:${meta.conditionId}:${assetId}`, venue: 'polymarket', title: meta.title, symbol: symbolFor(meta.title),
    expiryMs: meta.endDate, bidYes: bid, askYes: ask, midYes: (bid + ask) / 2, volume24hUsd: meta.volume24hUsd, fetchedAtMs,
  };
}

function parsePolymarketBooks(booksBody: unknown, tokenToMarket: ReadonlyMap<string, PolymarketMeta>, fetchedAtMs: number): CrossVenueQuote[] {
  return array(booksBody)
    .map(raw => parsePolymarketBook(raw, tokenToMarket, fetchedAtMs))
    .filter((quote): quote is CrossVenueQuote => quote !== null);
}

async function loadPolymarket(fetcher: typeof fetch): Promise<VenuePayload> {
  const url = new URL(POLYMARKET_GAMMA);
  url.searchParams.set('limit', String(MAX_POLYMARKET_MARKETS));
  url.searchParams.set('active', 'true');
  url.searchParams.set('closed', 'false');
  const body = parsePolymarketMarkets(await fetchJson(fetcher, url.toString()));
  const markets = body.filter(item => item.active !== false && item.closed !== true).slice(0, MAX_POLYMARKET_MARKETS);
  if (markets.length === 0) throw new Error('Polymarket returned no active markets');

  const { tokenToMarket, requests } = extractPolymarketTokens(markets);
  if (requests.length === 0) throw new Error('Polymarket active markets have no CLOB token ids');

  const booksBody = await fetchJson(fetcher, POLYMARKET_CLOB, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(requests.slice(0, 500)),
  });
  const quotes = parsePolymarketBooks(booksBody, tokenToMarket, Date.now());
  if (quotes.length === 0) throw new Error('Polymarket returned no valid CLOB books');
  return { quotes, derivativeQuotes: [] };
}

function nonnegative(value: unknown): number | undefined {
  const parsed = number(value);
  return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}

function parseKalshiMarkets(body: unknown): RecordValue[] {
  const root = record(body);
  return array(root?.markets).map(record).filter((item): item is RecordValue => item !== null);
}

async function loadKalshi(fetcher: typeof fetch): Promise<VenuePayload> {
  const url = new URL(KALSHI_MARKETS);
  url.searchParams.set('limit', String(MAX_KALSHI_MARKETS));
  url.searchParams.set('status', 'open');
  url.searchParams.set('mve_filter', 'exclude');
  // The unfiltered market page is dominated by empty multivariate contracts.
  // KXBTCD is a documented public crypto series with two-sided live prices.
  url.searchParams.set('series_ticker', 'KXBTCD');
  const body = await fetchJson(fetcher, url.toString());
  const markets = parseKalshiMarkets(body).slice(0, MAX_KALSHI_MARKETS);
  if (markets.length === 0) throw new Error('Kalshi returned no open markets');
  const fetchedAtMs = Date.now();
  const quotes: CrossVenueQuote[] = [];
  for (const market of markets) {
    const ticker = text(market.ticker);
    const title = text(market.title);
    const bid = probability(market.yes_bid_dollars);
    const ask = probability(market.yes_ask_dollars);
    const bidSize = positive(market.yes_bid_size_fp);
    const askSize = positive(market.yes_ask_size_fp);
    const endDate = expiry(market.expected_expiration_time) ?? expiry(market.close_time);
    if (!ticker || !title || bid === undefined || ask === undefined || !quoteIsValid(bid, ask)
      || bid <= 0 || ask <= 0 || bidSize === undefined || askSize === undefined || endDate === undefined) continue;
    quotes.push({
      id: `kalshi:${ticker}`,
      venue: 'kalshi',
      title,
      symbol: symbolFor(title),
      expiryMs: endDate,
      bidYes: bid,
      askYes: ask,
      midYes: (bid + ask) / 2,
      fetchedAtMs,
    });
  }
  if (quotes.length === 0) throw new Error('Kalshi returned no valid YES/NO books');
  return { quotes, derivativeQuotes: [] };
}

async function loadDeribit(fetcher: typeof fetch): Promise<VenuePayload> {
  const url = new URL(DERIBIT_SUMMARY);
  url.searchParams.set('currency', 'BTC');
  url.searchParams.set('kind', 'future');
  const body = record(await fetchJson(fetcher, url.toString()));
  const rpcError = record(body?.error);
  if (rpcError) {
    const code = number(rpcError.code);
    const message = text(rpcError.message) ?? 'unknown JSON-RPC error';
    throw new Error(`Deribit RPC${code === undefined ? '' : ` ${code}`}: ${message}`);
  }
  const rows = array(body?.result).map(record).filter((item): item is RecordValue => item !== null);
  if (rows.length === 0) throw new Error('Deribit returned no BTC futures');
  const fetchedAtMs = Date.now();
  const derivativeQuotes: DerivativeVenueQuote[] = [];
  for (const row of rows) {
    const instrument = text(row.instrument_name);
    const bid = number(row.bid_price);
    const ask = number(row.ask_price);
    if (!instrument || bid === undefined || ask === undefined || bid < 0 || ask < bid) continue;
    const mid = number(row.mid_price) ?? (bid + ask) / 2;
    derivativeQuotes.push({
      id: `deribit:${instrument}`,
      venue: 'deribit',
      title: instrument,
      symbol: 'BTC',
      bid,
      ask,
      mid,
      markPrice: number(row.mark_price),
      baseCurrency: text(row.base_currency),
      quoteCurrency: text(row.quote_currency),
      fundingRate: number(row.current_funding),
      volume24hUsd: nonnegative(row.volume_usd),
      fetchedAtMs,
    });
  }
  if (derivativeQuotes.length === 0) throw new Error('Deribit returned no valid native-priced quotes');
  return { quotes: [], derivativeQuotes };
}

async function loadDrift(fetcher: typeof fetch): Promise<VenuePayload> {
  await fetchJson(fetcher, DRIFT_CONTRACTS);
  throw new Error('Drift /contracts is metadata; a live bid/ask feed is not verified');
}

export function createVenueIngestors(fetcher: typeof fetch = fetch): VenueSnapshotLoader {
  const cache = new Map<VenueSource, CacheEntry>();
  const inflight = new Map<VenueSource, Promise<VenuePayload>>();
  const emptyPayload: VenuePayload = { quotes: [], derivativeQuotes: [] };

  async function cached(source: VenueSource, loader: () => Promise<VenuePayload>): Promise<{ payload: VenuePayload; cached: boolean }> {
    const now = Date.now();
    const hit = cache.get(source);
    if (hit && hit.expiresAt > now) {
      if (hit.error) throw hit.error;
      return { payload: hit.payload, cached: true };
    }
    const existing = inflight.get(source);
    if (existing) return { payload: await existing, cached: false };
    const request = loader().then(payload => {
      cache.set(source, { payload, expiresAt: Date.now() + VENUE_CACHE_TTL_MS });
      return payload;
    }, error => {
      const failure = error instanceof Error ? error : new Error(errorDetail(error));
      cache.set(source, { payload: emptyPayload, error: failure, expiresAt: Date.now() + VENUE_CACHE_TTL_MS });
      throw failure;
    }).finally(() => inflight.delete(source));
    inflight.set(source, request);
    return { payload: await request, cached: false };
  }

  async function run(source: VenueSource, loader: (fetcher: typeof fetch) => Promise<VenuePayload>): Promise<{ payload: VenuePayload; health: FeedHealth }> {
    const startedAt = Date.now();
    try {
      const result = await cached(source, () => {
        const signal = AbortSignal.timeout(VENUE_TIMEOUT_MS);
        return loader((url, init) => fetcher(url, { ...init, signal }));
      });
      return {
        payload: result.payload,
        health: freshHealth(source, startedAt, result.cached ? `cache hit; ttl ${VENUE_CACHE_TTL_MS}ms` : undefined),
      };
    } catch (error) {
      return { payload: { quotes: [], derivativeQuotes: [] }, health: unavailableHealth(source, startedAt, error) };
    }
  }

  return async function snapshot(): Promise<VenueSnapshot> {
    const sources: VenueSource[] = ['polymarket', 'kalshi', 'deribit', 'drift'];
    const results = await Promise.allSettled([
      run('polymarket', loadPolymarket),
      run('kalshi', loadKalshi),
      run('deribit', loadDeribit),
      run('drift', loadDrift),
    ]);
    const quotes: CrossVenueQuote[] = [];
    const derivativeQuotes: DerivativeVenueQuote[] = [];
    const health: FeedHealth[] = [];
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        quotes.push(...result.value.payload.quotes);
        derivativeQuotes.push(...result.value.payload.derivativeQuotes);
        health.push(result.value.health);
      } else {
        // `run` is intentionally total, but retain all-settled isolation if a
        // future loader violates that invariant.
        health.push(unavailableHealth(sources[index], Date.now(), result.reason));
      }
    }
    return { quotes, derivativeQuotes, health };
  };
}

