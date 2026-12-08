import { accountData, type FeedResult, type SolanaRpc } from './rpc.js';
import type { FeedHealth, OraclePrice, VenueSource } from '../../shared-types/index.js';

/** Pyth Core feed IDs used by both Hermes and the Solana receiver. */
export const PYTH_FEED_IDS = {
  'SOL/USD': 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  'BTC/USD': 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
  'ETH/USD': 'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
} as const;

export type PythSymbol = keyof typeof PYTH_FEED_IDS;

/**
 * Shard-0 addresses from the Pyth Solana receiver PDA derivation.
 *
 * The account is derived with seeds `[u16_le(shard), feed_id]` and the
 * original Pyth push-oracle program. SOL is currently sponsored; BTC and ETH
 * are retained as explicit addresses so stale on-chain state is visible.
 */
export const PYTH_SOLANA_ACCOUNTS: Record<PythSymbol, string> = {
  'SOL/USD': '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',
  'BTC/USD': '4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo',
  'ETH/USD': '42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC',
};

export type PythReceiver = 'core' | 'pro_compatible';

export interface PythOraclePrice extends OraclePrice {
  slot: number;
  accountAddress: string;
  receiver: PythReceiver;
  shard: number;
  feedId: string;
  exponent: number;
}

interface PythAccountCandidate {
  address: string;
  receiver: PythReceiver;
  programId: string;
  shard: number;
}

/** Primary shard-0 accounts first, then explicitly derived same-feed fallbacks. */
export const PYTH_ACCOUNT_CANDIDATES: Record<PythSymbol, readonly PythAccountCandidate[]> = {
  'SOL/USD': [
    { address: PYTH_SOLANA_ACCOUNTS['SOL/USD'], receiver: 'core', programId: 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ', shard: 0 },
    { address: '7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE', receiver: 'pro_compatible', programId: 'rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp', shard: 0 },
  ],
  'BTC/USD': [
    { address: PYTH_SOLANA_ACCOUNTS['BTC/USD'], receiver: 'core', programId: 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ', shard: 0 },
    { address: 'GJ2bfPSgXcEBWMfuFXicboWqWf75Xy4dESX36ojBciNV', receiver: 'core', programId: 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ', shard: 7 },
    { address: 'APgzQGGdv2qCgBkX6aHVkrGePtBVDDg68GiqaM7rmtf5', receiver: 'pro_compatible', programId: 'rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp', shard: 0 },
  ],
  'ETH/USD': [
    { address: PYTH_SOLANA_ACCOUNTS['ETH/USD'], receiver: 'core', programId: 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ', shard: 0 },
    { address: '6YhCw6hZwkQQ22MtYeXn7zLwGRKqM1AUCTLkSiMpuuA9', receiver: 'core', programId: 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ', shard: 7 },
    { address: '7odryi4WfoMFHtv2eubdMgP1pqQMmdiXSK1N2tqZ2nRH', receiver: 'pro_compatible', programId: 'rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp', shard: 0 },
  ],
};

/** Anchor discriminator for the `PriceUpdateV2` account. */
export const PRICE_UPDATE_V2_DISCRIMINATOR = Buffer.from('22f123639d7ef4cd', 'hex');

const SYMBOLS = Object.keys(PYTH_FEED_IDS) as PythSymbol[];
const PYTH_SOURCE: VenueSource = 'pyth_solana_rpc';
const HERMES_SOURCE: VenueSource = 'pyth_hermes';
const PRICE_UPDATE_V2_ACCOUNT_BYTES = 134;
const STALE_AFTER_MS = 30_000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5_000;

export class PythDecodeError extends Error {
  readonly code = 'PYTH_DECODE_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'PythDecodeError';
  }
}

export interface DecodedPythPrice {
  symbol: PythSymbol;
  price: number;
  confidence: number;
  publishTimeMs: number;
  exponent: number;
  feedId: string;
  postedSlot: number;
  freshness: 'fresh' | 'stale';
}

function assertBytes(data: Buffer, offset: number, length: number, field: string): void {
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > data.length) {
    throw new PythDecodeError(`truncated PriceUpdateV2 while reading ${field}`);
  }
}

function readI64(data: Buffer, offset: number, field: string): bigint {
  assertBytes(data, offset, 8, field);
  return data.readBigInt64LE(offset);
}

function readU64(data: Buffer, offset: number, field: string): bigint {
  assertBytes(data, offset, 8, field);
  return data.readBigUInt64LE(offset);
}

function toSafeNumber(value: bigint, field: string): number {
  const numberValue = Number(value);
  if (!Number.isSafeInteger(numberValue)) {
    throw new PythDecodeError(`${field} exceeds JavaScript safe integer range`);
  }
  return numberValue;
}

function symbolForFeedId(feedId: string): PythSymbol | undefined {
  return SYMBOLS.find((symbol) => PYTH_FEED_IDS[symbol] === feedId);
}

function feedIdHex(data: Buffer, offset: number): string {
  assertBytes(data, offset, 32, 'feed_id');
  return data.subarray(offset, offset + 32).toString('hex');
}

function scaledMantissa(mantissa: bigint, exponent: number, field: string): number {
  const value = Number(`${mantissa}e${exponent}`);
  if (!Number.isFinite(value)) {
    throw new PythDecodeError(`${field} is non-finite after exponent scaling`);
  }
  return value;
}

/** Decode a Pyth receiver `PriceUpdateV2` account without trusting its length. */
export function decodePythPrice(
  data: Buffer,
  expectedSymbol?: PythSymbol,
  nowMs = Date.now(),
): DecodedPythPrice {
  if (!Buffer.isBuffer(data)) {
    throw new PythDecodeError('account data must be a Buffer');
  }
  if (data.length !== PRICE_UPDATE_V2_ACCOUNT_BYTES) {
    throw new PythDecodeError(`PriceUpdateV2 account is ${data.length} bytes, expected ${PRICE_UPDATE_V2_ACCOUNT_BYTES}`);
  }
  if (!data.subarray(0, 8).equals(PRICE_UPDATE_V2_DISCRIMINATOR)) {
    throw new PythDecodeError('unexpected PriceUpdateV2 account discriminator');
  }
  if (data[40] !== 1) {
    throw new PythDecodeError('PriceUpdateV2 account is not fully verified');
  }

  // Anchor/Borsh: discriminator, authority, verification tag, PriceFeedMessage,
  // posted slot. The current Anchor allocation is exactly 134 bytes, with one
  // trailing zero byte after the packed fields.
  const feedId = feedIdHex(data, 41);
  const symbol = symbolForFeedId(feedId);
  if (!symbol) {
    throw new PythDecodeError(`unsupported Pyth feed id ${feedId}`);
  }
  if (expectedSymbol && symbol !== expectedSymbol) {
    throw new PythDecodeError(`Pyth feed id ${feedId} is not ${expectedSymbol}`);
  }

  const priceMantissa = readI64(data, 73, 'price');
  const confidenceMantissa = readU64(data, 81, 'confidence');
  assertBytes(data, 89, 4, 'exponent');
  const exponent = data.readInt32LE(89);
  const publishSeconds = readI64(data, 93, 'publish_time');
  const postedSlot = toSafeNumber(readU64(data, 125, 'posted_slot'), 'posted_slot');

  if (exponent < -100 || exponent > 100) {
    throw new PythDecodeError(`Pyth exponent ${exponent} is outside safe bounds`);
  }
  const publishSecondsNumber = toSafeNumber(publishSeconds, 'publish_time');
  if (publishSecondsNumber <= 0) {
    throw new PythDecodeError('Pyth publish_time must be positive');
  }
  const price = scaledMantissa(priceMantissa, exponent, 'price');
  const confidence = scaledMantissa(confidenceMantissa, exponent, 'confidence');
  if (!(price > 0) || !Number.isFinite(price)) {
    throw new PythDecodeError('Pyth price must be finite and positive');
  }
  if (!(confidence >= 0) || !Number.isFinite(confidence)) {
    throw new PythDecodeError('Pyth confidence must be finite and non-negative');
  }
  const publishTimeMs = publishSecondsNumber * 1_000;
  if (!Number.isSafeInteger(publishTimeMs) || !Number.isSafeInteger(nowMs) || postedSlot <= 0) {
    throw new PythDecodeError('Pyth publish_time is outside JavaScript date range');
  }
  if (publishTimeMs > nowMs + MAX_FUTURE_CLOCK_SKEW_MS) {
    throw new PythDecodeError('Pyth publish_time is in the future');
  }

  return {
    symbol,
    price,
    confidence,
    publishTimeMs,
    exponent,
    feedId,
    postedSlot,
    freshness: nowMs - publishTimeMs > STALE_AFTER_MS ? 'stale' : 'fresh',
  };
}

function asOraclePrice(decoded: DecodedPythPrice, candidate: PythAccountCandidate): PythOraclePrice {
  return {
    symbol: decoded.symbol,
    price: decoded.price,
    confidence: decoded.confidence,
    publishTimeMs: decoded.publishTimeMs,
    slot: decoded.postedSlot,
    source: PYTH_SOURCE,
    freshness: decoded.freshness,
    accountAddress: candidate.address,
    receiver: candidate.receiver,
    shard: candidate.shard,
    feedId: decoded.feedId,
    exponent: decoded.exponent,
  };
}

function health(status: FeedHealth['status'], timestampMs: number, slot?: number, detail?: string, latencyMs?: number): FeedHealth {
  return { source: PYTH_SOURCE, status, timestampMs, slot, detail, latencyMs };
}

/** Read the three configured Pyth feeds in one idempotent RPC call. */
export async function fetchPythPrices(rpc: SolanaRpc): Promise<FeedResult<PythOraclePrice[]>> {
  const started = Date.now();
  try {
    const candidates = SYMBOLS.flatMap((symbol) => PYTH_ACCOUNT_CANDIDATES[symbol].map((candidate) => ({ symbol, candidate })));
    const addresses = candidates.map(({ candidate }) => candidate.address);
    const response = await rpc.getMultipleAccounts(addresses);
    const nowMs = Date.now();
    const prices: PythOraclePrice[] = [];
    const failures: string[] = [];
    const decodedBySymbol = new Map<PythSymbol, PythOraclePrice[]>();
    candidates.forEach(({ symbol, candidate }, index) => {
      const account = response.accounts[index];
      if (!account) {
        failures.push(`${symbol} ${candidate.receiver} shard ${candidate.shard}: account unavailable`);
        return;
      }
      if (account.owner !== candidate.programId || account.executable) {
        failures.push(`${symbol} ${candidate.receiver} shard ${candidate.shard}: unexpected owner ${account.owner}`);
        return;
      }
      try {
        const raw = decodePythPrice(accountData(account), symbol, nowMs);
        if (raw.postedSlot > response.slot) throw new PythDecodeError('Pyth posted slot exceeds the RPC observation slot');
        const decoded = asOraclePrice(raw, candidate);
        const entries = decodedBySymbol.get(symbol) ?? [];
        entries.push(decoded);
        decodedBySymbol.set(symbol, entries);
      } catch (error) {
        failures.push(`${symbol} ${candidate.receiver} shard ${candidate.shard}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    const missingSymbols: PythSymbol[] = [];
    for (const symbol of SYMBOLS) {
      const entries = decodedBySymbol.get(symbol) ?? [];
      const primary = entries.find(price => price.accountAddress === PYTH_SOLANA_ACCOUNTS[symbol] && price.freshness === 'fresh');
      entries.sort((left, right) => right.publishTimeMs - left.publishTimeMs);
      const selected = primary ?? entries[0];
      if (selected) prices.push(selected);
      else {
        missingSymbols.push(symbol);
        failures.push(`${symbol}: no valid same-feed account`);
      }
    }
    const stale = prices.some((price) => price.freshness === 'stale');
    const status: FeedHealth['status'] = prices.length === 0 ? 'unavailable' : stale || missingSymbols.length > 0 ? 'stale' : 'fresh';
    const detail = [...failures, ...prices.filter((price) => price.freshness === 'stale').map((price) => `${price.symbol}: selected ${price.receiver} shard ${price.shard} is older than 30s`)].join('; ') || undefined;
    return {
      data: prices,
      health: health(status, nowMs, response.slot, detail, nowMs - started),
    };
  } catch (error) {
    const nowMs = Date.now();
    return {
      data: [],
      health: health('unavailable', nowMs, undefined, error instanceof Error ? error.message : String(error), nowMs - started),
    };
  }
}

export interface HermesHistoricalOptions {
  apiKey?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export type HermesHistoricalResult = { requestedTimestampSeconds: number } & (
  | { status: 'ok'; data: OraclePrice[]; health: FeedHealth }
  | { status: 'auth_required'; data: []; health: FeedHealth }
  | { status: 'unavailable'; data: []; health: FeedHealth }
);

function timestampSeconds(timestamp: number): number {
  if (!Number.isSafeInteger(timestamp) || !Number.isSafeInteger(timestamp * 1000) || timestamp < 0) {
    throw new PythDecodeError('historical timestamp must be a non-negative Unix second');
  }
  return timestamp;
}

function hermesHealth(status: FeedHealth['status'], timestampMs: number, detail: string, latencyMs: number): FeedHealth {
  return { source: HERMES_SOURCE, status, timestampMs, detail, latencyMs };
}

function parseHermesPriceItem(item: unknown, requested: ReadonlySet<PythSymbol>, minPublishSeconds: number): OraclePrice | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;
  if (typeof record.id !== 'string' || !record.price || typeof record.price !== 'object') return null;
  const symbol = symbolForFeedId(record.id.replace(/^0x/, '').toLowerCase());
  const priceRecord = record.price as Record<string, unknown>;
  if (!symbol || !requested.has(symbol) || typeof priceRecord.price !== 'string' || typeof priceRecord.conf !== 'string') return null;
  if (typeof priceRecord.expo !== 'number' || !Number.isInteger(priceRecord.expo) || Math.abs(priceRecord.expo) > 100) return null;
  const publishSeconds = typeof priceRecord.publish_time === 'number'
    ? priceRecord.publish_time
    : typeof priceRecord.publish_time === 'string' ? Number(priceRecord.publish_time) : NaN;
  if (!Number.isSafeInteger(publishSeconds) || publishSeconds < minPublishSeconds) return null;
  if (!/^[1-9]\d{0,18}$/.test(priceRecord.price) || !/^\d{1,20}$/.test(priceRecord.conf)) return null;
  const price = scaledMantissa(BigInt(priceRecord.price), priceRecord.expo, 'price');
  const confidence = scaledMantissa(BigInt(priceRecord.conf), priceRecord.expo, 'confidence');
  const publishTimeMs = publishSeconds * 1_000;
  if (!Number.isSafeInteger(publishTimeMs)) return null;
  // Historical settlement is keyed to the requested timestamp. Old wall
  // time is expected and must not turn an otherwise valid proof stale.
  return { symbol, price, confidence, publishTimeMs, source: HERMES_SOURCE, freshness: 'fresh' };
}

async function decodeHermesResponse(
  response: Response,
  symbols: readonly PythSymbol[],
  seconds: number,
  started: number,
  requestedTimestampSeconds: number,
): Promise<HermesHistoricalResult> {
  const nowMs = Date.now();
  const fail = (status: 'auth_required' | 'unavailable', detail: string): HermesHistoricalResult =>
    ({ requestedTimestampSeconds, status, data: [], health: hermesHealth('unavailable', nowMs, detail, nowMs - started) });
  if (response.status === 401) return fail('auth_required', 'Hermes API key required (HTTP 401)');
  if (!response.ok) return fail('unavailable', `Hermes HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || !('parsed' in body) || !Array.isArray(body.parsed)) {
    return fail('unavailable', 'Hermes response omitted parsed updates');
  }
  const requested = new Set(symbols);
  const prices = body.parsed
    .map(item => parseHermesPriceItem(item, requested, seconds))
    .filter((price): price is OraclePrice => price !== null);
  if (prices.length === 0) return fail('unavailable', 'Hermes response contained no recognized finite prices');
  return { requestedTimestampSeconds, status: 'ok', data: prices, health: hermesHealth('fresh', nowMs, `historical update at or after Unix second ${seconds}`, nowMs - started) };
}

function hermesErrorDetail(error: unknown): string {
  if (error instanceof Error && error.name === 'AbortError') return 'Hermes request timed out';
  return error instanceof Error ? error.message : String(error);
}

/** Fetch a historical Pyth update. A 401 is never replaced with a latest spot value. */
export async function fetchHermesHistoricalPrices(
  requestedTimestamp: number,
  symbols: readonly PythSymbol[] = SYMBOLS,
  options: HermesHistoricalOptions = {},
): Promise<HermesHistoricalResult> {
  const started = Date.now();
  const unavailable = (detail: string): HermesHistoricalResult => {
    const nowMs = Date.now();
    return { requestedTimestampSeconds: requestedTimestamp, status: 'unavailable', data: [], health: hermesHealth('unavailable', nowMs, detail, nowMs - started) };
  };
  let seconds: number;
  try { seconds = timestampSeconds(requestedTimestamp); } catch (error) { return unavailable(hermesErrorDetail(error)); }

  const url = new URL(`https://pyth.dourolabs.app/hermes/v2/updates/price/${seconds}`);
  for (const symbol of symbols) url.searchParams.append('ids[]', PYTH_FEED_IDS[symbol]);
  url.searchParams.set('parsed', 'true');
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8_000);
  try {
    const headers: Record<string, string> = { accept: 'application/json' };
    const apiKey = options.apiKey ?? process.env.PYTH_API_KEY;
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const response = await fetchImpl(url, { headers, redirect: 'error', signal: controller.signal });
    return await decodeHermesResponse(response, symbols, seconds, started, requestedTimestamp);
  } catch (error) {
    return unavailable(hermesErrorDetail(error));
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Settlement guard for a historical Hermes sample. The endpoint may return the
 * first update at or after a requested second, but Proof of Close requires the
 * sample's publication second to equal the requested second exactly.
 */
export function validateHermesSettlementPrice(price: OraclePrice, requestedTimestampSeconds: number): OraclePrice {
  if (!Number.isSafeInteger(requestedTimestampSeconds) || requestedTimestampSeconds < 0) {
    throw new PythDecodeError('settlement timestamp must be a non-negative Unix second');
  }
  if (price.source !== HERMES_SOURCE || price.freshness !== 'fresh' || price.publishTimeMs !== requestedTimestampSeconds * 1_000) {
    throw new PythDecodeError('historical Hermes sample does not exactly match the requested settlement timestamp');
  }
  if (!Number.isFinite(price.price) || price.price <= 0 || !Number.isFinite(price.confidence) || price.confidence < 0) {
    throw new PythDecodeError('historical Hermes sample is not finite and positive');
  }
  return price;
}


