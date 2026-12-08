import { createHash } from 'node:crypto';
import {
  PublicKey,
  TransactionInstruction,
  type AddressLookupTableAccount,
  type VersionedTransaction,
} from '@solana/web3.js';
import { z } from 'zod';
import type { FeedHealth, PhoenixPerpBook } from '../../shared-types/index.js';
import { BusInputError, compileUnsigned, SolanaRpc, type FeedResult, errorDetail, publicKey } from './rpc.js';

const API = 'https://perp-api.phoenix.trade';
const QUOTE_LOTS_PER_USD = 1_000_000n;
const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
const PHOENIX_PROGRAM = new PublicKey('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih');
const PHOENIX_LOG_AUTHORITY = new PublicKey('GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS');
const PHOENIX_GLOBAL_CONFIGURATION = new PublicKey('2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ');

export type PhoenixSymbol = 'SOL-PERP' | 'BTC-PERP';
export type PhoenixOrderSide = 'bid' | 'buy' | 'ask' | 'sell';
export type PhoenixSelfTradeBehavior = 0 | 1 | 2;
type BigNumberish = bigint | number | string;

export interface PhoenixMarketParams { tickSize: BigNumberish; baseLotsDecimals: number }

export interface PhoenixReduceOnlyIocInput {
  payer: PublicKey | string;
  traderAccount: PublicKey | string;
  perpAssetMap: PublicKey | string;
  orderbook: PublicKey | string;
  splineCollection: PublicKey | string;
  globalTraderIndex: readonly (PublicKey | string)[];
  activeTraderBuffer: readonly (PublicKey | string)[];
  side: PhoenixOrderSide;
  baseUnits: BigNumberish;
  marketParams: PhoenixMarketParams;
  priceLimitUsd?: BigNumberish | null;
  minBaseUnitsToFill?: BigNumberish;
  numQuoteLots?: BigNumberish | null;
  minQuoteLotsToFill?: BigNumberish | null;
  selfTradeBehavior?: PhoenixSelfTradeBehavior;
  matchLimit?: BigNumberish | null;
  clientOrderId?: BigNumberish;
  lastValidSlot?: BigNumberish | null;
  blockhash?: string;
  lookupTables?: AddressLookupTableAccount[];
  computeUnits?: number;
}

export interface PhoenixIocPacket {
  side: 0 | 1;
  priceInTicks: bigint | null;
  numBaseLots: bigint;
  numQuoteLots: bigint | null;
  minBaseLotsToFill: bigint;
  minQuoteLotsToFill: bigint;
  selfTradeBehavior: PhoenixSelfTradeBehavior;
  matchLimit: bigint | null;
  clientOrderId: bigint;
  lastValidSlot: bigint | null;
  orderFlags: 128;
  cancelExisting: false;
}

export interface PhoenixBuildResult {
  transaction: VersionedTransaction;
  instruction: TransactionInstruction;
  packet: PhoenixIocPacket;
}

export interface PhoenixPreflightResult {
  ok: boolean;
  valid: boolean;
  errors: string[];
  packet?: PhoenixIocPacket;
}

export interface PhoenixFillReconciliationInput {
  side: PhoenixOrderSide;
  beforeBaseLots: BigNumberish;
  afterBaseLots: BigNumberish;
  requestedBaseLots?: BigNumberish;
}

export interface PhoenixFillReconciliation {
  ok: boolean;
  valid: boolean;
  beforeBaseLots: bigint;
  afterBaseLots: bigint;
  reducedBaseLots: bigint;
  detail?: string;
}

const parseDecimal = (value: BigNumberish, field: string): { numerator: bigint; scale: bigint } => {
  const text = typeof value === 'bigint' ? value.toString() : typeof value === 'number' ? value.toString() : value.trim();
  if (!text || text.startsWith('-') || text.startsWith('+')) throw new BusInputError(`${field} must be non-negative`);
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) throw new BusInputError(`${field} must be a decimal`);
  const fraction = match[2] ?? '';
  const exponent = Number(match[3] ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) throw new BusInputError(`${field} exponent is out of range`);
  let numerator = BigInt(`${match[1]}${fraction}`);
  let scale = 10n ** BigInt(fraction.length);
  if (exponent > 0) numerator *= 10n ** BigInt(exponent);
  if (exponent < 0) scale *= 10n ** BigInt(-exponent);
  return { numerator, scale };
};

const positiveInteger = (value: BigNumberish, field: string, max: bigint = U64_MAX): bigint => {
  const { numerator, scale } = parseDecimal(value, field);
  if (scale !== 1n || numerator <= 0n || numerator > max) throw new BusInputError(`${field} must be a positive integer`);
  return numerator;
};

const optionalInteger = (value: BigNumberish | null | undefined, field: string, max: bigint = U64_MAX): bigint | null => value === undefined || value === null ? null : positiveInteger(value, field, max);

const sideNumber = (side: PhoenixOrderSide): 0 | 1 => {
  if (side === 'bid' || side === 'buy') return 0;
  if (side === 'ask' || side === 'sell') return 1;
  throw new BusInputError('side must be bid/buy or ask/sell');
};

const u64 = (value: bigint): Buffer => { const out = Buffer.alloc(8); out.writeBigUInt64LE(value, 0); return out; };
const u128 = (value: bigint): Buffer => Buffer.concat([u64(value & U64_MAX), u64(value >> 64n)]);
const optionU64 = (value: bigint | null): Buffer => value === null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), u64(value)]);
const discriminator = (name: string): Buffer => createHash('sha256').update(name).digest().subarray(0, 8);

const parseBaseLots = (value: BigNumberish, decimals: number, field: string): bigint => {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new BusInputError('marketParams.baseLotsDecimals must be an integer from 0 to 18');
  const { numerator, scale } = parseDecimal(value, field);
  const lots = numerator * 10n ** BigInt(decimals) / scale;
  if (lots <= 0n || lots > U64_MAX) throw new BusInputError(`${field} is below one base lot or exceeds u64`);
  return lots;
};

const parsePriceTicks = (value: BigNumberish | null | undefined, side: 0 | 1, market: PhoenixMarketParams): bigint | null => {
  if (value === undefined || value === null) return null;
  const tick = positiveInteger(market.tickSize, 'marketParams.tickSize');
  if (!Number.isInteger(market.baseLotsDecimals) || market.baseLotsDecimals < 0 || market.baseLotsDecimals > 18) throw new BusInputError('marketParams.baseLotsDecimals must be an integer from 0 to 18');
  const { numerator, scale } = parseDecimal(value, 'priceLimitUsd');
  if (numerator <= 0n) throw new BusInputError('priceLimitUsd must be positive');
  const denominator = scale * tick * 10n ** BigInt(market.baseLotsDecimals);
  const scaled = numerator * QUOTE_LOTS_PER_USD;
  let ticks = scaled / denominator;
  if (side === 1 && scaled % denominator !== 0n) ticks += 1n;
  if (ticks <= 0n || ticks > U64_MAX) throw new BusInputError('priceLimitUsd is outside tick range');
  return ticks;
};

const packetFor = (input: PhoenixReduceOnlyIocInput): PhoenixIocPacket => {
  if (input.priceLimitUsd === undefined || input.priceLimitUsd === null) throw new BusInputError('priceLimitUsd is required for a reduce-only exit');
  if (input.lastValidSlot === undefined || input.lastValidSlot === null) throw new BusInputError('lastValidSlot is required for a reduce-only exit');
  const side = sideNumber(input.side);
  const numBaseLots = parseBaseLots(input.baseUnits, input.marketParams.baseLotsDecimals, 'baseUnits');
  const minBaseLotsToFill = input.minBaseUnitsToFill === undefined ? 1n : parseBaseLots(input.minBaseUnitsToFill, input.marketParams.baseLotsDecimals, 'minBaseUnitsToFill');
  if (minBaseLotsToFill > numBaseLots) throw new BusInputError('minBaseUnitsToFill cannot exceed baseUnits');
  const numQuoteLots = optionalInteger(input.numQuoteLots, 'numQuoteLots');
  const minQuoteLotsToFill = input.minQuoteLotsToFill === null ? 1n : input.minQuoteLotsToFill === undefined ? 1n : positiveInteger(input.minQuoteLotsToFill, 'minQuoteLotsToFill');
  const selfTradeBehavior = input.selfTradeBehavior ?? 0;
  if (![0, 1, 2].includes(selfTradeBehavior)) throw new BusInputError('selfTradeBehavior must be 0, 1, or 2');
  return {
    side,
    priceInTicks: parsePriceTicks(input.priceLimitUsd, side, input.marketParams),
    numBaseLots,
    numQuoteLots,
    minBaseLotsToFill,
    minQuoteLotsToFill,
    selfTradeBehavior,
    matchLimit: optionalInteger(input.matchLimit, 'matchLimit'),
    clientOrderId: input.clientOrderId === undefined ? 0n : optionalInteger(input.clientOrderId, 'clientOrderId', U128_MAX) ?? 0n,
    lastValidSlot: optionalInteger(input.lastValidSlot, 'lastValidSlot'),
    orderFlags: 128,
    cancelExisting: false,
  };
};

const encodePacket = (packet: PhoenixIocPacket): Buffer => Buffer.concat([
  Buffer.from([packet.side]), optionU64(packet.priceInTicks), u64(packet.numBaseLots), optionU64(packet.numQuoteLots),
  u64(packet.minBaseLotsToFill), u64(packet.minQuoteLotsToFill), Buffer.from([packet.selfTradeBehavior]), optionU64(packet.matchLimit),
  u128(packet.clientOrderId), optionU64(packet.lastValidSlot), Buffer.from([packet.orderFlags, 0]),
]);

const meta = (pubkey: PublicKey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });

const instructionFor = (input: PhoenixReduceOnlyIocInput, packet: PhoenixIocPacket): TransactionInstruction => {
  const payer = publicKey(String(input.payer), 'payer');
  if (!PublicKey.isOnCurve(payer) || payer.equals(PublicKey.default)) throw new BusInputError('Payer must be an on-curve wallet public key');
  const traderAccount = publicKey(String(input.traderAccount), 'traderAccount');
  const perpAssetMap = publicKey(String(input.perpAssetMap), 'perpAssetMap');
  const orderbook = publicKey(String(input.orderbook), 'orderbook');
  const splineCollection = publicKey(String(input.splineCollection), 'splineCollection');
  if (input.globalTraderIndex.length === 0 || input.activeTraderBuffer.length === 0) throw new BusInputError('globalTraderIndex and activeTraderBuffer must not be empty');
  const globalTraderIndex = input.globalTraderIndex.map(value => publicKey(String(value), 'globalTraderIndex address'));
  const activeTraderBuffer = input.activeTraderBuffer.map(value => publicKey(String(value), 'activeTraderBuffer address'));
  return new TransactionInstruction({
    programId: PHOENIX_PROGRAM,
    keys: [
      meta(PHOENIX_PROGRAM), meta(PHOENIX_LOG_AUTHORITY), meta(PHOENIX_GLOBAL_CONFIGURATION, false, true),
      meta(payer, true, false), meta(traderAccount, false, true), meta(perpAssetMap, false, true),
      ...globalTraderIndex.map(key => meta(key, false, true)), ...activeTraderBuffer.map(key => meta(key, false, true)),
      meta(orderbook, false, true), meta(splineCollection, false, true),
    ],
    data: Buffer.concat([discriminator('global:place_market_order'), Buffer.from([2]), encodePacket(packet)]),
  });
};

export function preflightPhoenixReduceOnlyIoc(input: PhoenixReduceOnlyIocInput): PhoenixPreflightResult {
  try {
    const packet = packetFor(input);
    instructionFor(input, packet);
    return { ok: true, valid: true, errors: [], packet };
  } catch (error) {
    return { ok: false, valid: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
}

export function buildPhoenixReduceOnlyIocInstruction(input: PhoenixReduceOnlyIocInput): TransactionInstruction {
  return instructionFor(input, packetFor(input));
}

export function buildPhoenixReduceOnlyIoc(input: PhoenixReduceOnlyIocInput): PhoenixBuildResult {
  const packet = packetFor(input);
  const instruction = instructionFor(input, packet);
  return {
    transaction: compileUnsigned({
      payer: publicKey(String(input.payer), 'payer'), blockhash: input.blockhash,
      lookupTables: input.lookupTables, computeUnits: input.computeUnits,
      instructions: [instruction],
    }),
    instruction,
    packet,
  };
}

const signedLots = (value: BigNumberish, field: string): bigint => {
  const text = typeof value === 'bigint' ? value.toString() : typeof value === 'number' ? Number.isSafeInteger(value) ? String(value) : '' : value.trim();
  if (!/^-?\d+$/.test(text)) throw new BusInputError(`${field} must be a signed integer number of base lots`);
  return BigInt(text);
};

export function reconcilePhoenixReduceOnlyFill(input: PhoenixFillReconciliationInput): PhoenixFillReconciliation {
  try {
    const before = signedLots(input.beforeBaseLots, 'beforeBaseLots');
    const after = signedLots(input.afterBaseLots, 'afterBaseLots');
    const side = sideNumber(input.side);
    let reduced: bigint;
    let valid: boolean;
    if (side === 1) {
      valid = before > 0n && after >= 0n && after <= before;
      reduced = before - after;
    } else {
      valid = before < 0n && after <= 0n && after >= before;
      reduced = after - before;
    }
    if (input.requestedBaseLots !== undefined) valid = valid && reduced <= positiveInteger(input.requestedBaseLots, 'requestedBaseLots');
    return {
      ok: valid, valid, beforeBaseLots: before, afterBaseLots: after,
      reducedBaseLots: valid ? reduced : 0n,
      detail: valid ? undefined : 'post-fill position does not show a same-side reduce-only decrease',
    };
  } catch (error) {
    return { ok: false, valid: false, beforeBaseLots: 0n, afterBaseLots: 0n, reducedBaseLots: 0n, detail: error instanceof Error ? error.message : String(error) };
  }
}

const finiteNumber = (value: number, field: string): number => {
  if (!Number.isFinite(value)) throw new Error(`${field} must be finite`);
  return value;
};

const finitePositive = (value: number, field: string): number => {
  finiteNumber(value, field);
  if (value <= 0) throw new Error(`${field} must be positive`);
  return value;
};

const fetchJson = async <T>(fetcher: typeof fetch, url: string, parse: (value: unknown) => T): Promise<T> => {
  let response: Response;
  try {
    response = await fetcher(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(4_000) });
  } catch (error) {
    throw new Error(`Phoenix ${new URL(url).pathname}: ${errorDetail(error)}`);
  }
  if (!response.ok) throw new Error(`Phoenix HTTP ${response.status} for ${url}`);
  let body: unknown;
  try { body = await response.json(); } catch { throw new Error(`Phoenix returned invalid JSON for ${url}`); }
  return parse(body);
};

const parseOrderbook = (body: unknown): { slot: number; symbol: string; bids: [number, number][]; asks: [number, number][] } => {
  if (!body || typeof body !== 'object') throw new Error('Phoenix orderbook payload is not an object');
  const value = body as Record<string, unknown>;
  const levels = (name: string): [number, number][] => {
    if (!Array.isArray(value[name])) throw new Error(`Phoenix orderbook ${name} is missing`);
    return value[name].map((level, index) => {
      if (!Array.isArray(level) || level.length !== 2 || typeof level[0] !== 'number' || typeof level[1] !== 'number' || !Number.isFinite(level[0]) || !Number.isFinite(level[1]) || level[0] <= 0 || level[1] < 0) throw new Error(`Phoenix orderbook ${name}[${index}] is invalid`);
      return [level[0], level[1]];
    });
  };
  if (typeof value.slot !== 'number' || !Number.isInteger(value.slot) || value.slot <= 0 || typeof value.symbol !== 'string') throw new Error('Phoenix orderbook slot/symbol is invalid');
  return { slot: value.slot, symbol: value.symbol, bids: levels('bids'), asks: levels('asks') };
};

const parseMarket = (body: unknown): { symbol: string; marketPubkey: string; splinePubkey: string; tickSize: BigNumberish; baseLotsDecimals: number; takerFee: number; maxLeverage: number; maintenanceBps: number } => {
  if (!body || typeof body !== 'object') throw new Error('Phoenix market payload is not an object');
  const value = body as Record<string, unknown>;
  const risk = value.riskFactors && typeof value.riskFactors === 'object' ? value.riskFactors as Record<string, unknown> : {};
  const tiers = Array.isArray(value.leverageTiers) ? value.leverageTiers : [];
  const maxLeverage = tiers.length > 0 && tiers[0] && typeof tiers[0] === 'object' && typeof (tiers[0] as Record<string, unknown>).maxLeverage === 'number' ? (tiers[0] as Record<string, number>).maxLeverage : NaN;
  if (typeof value.symbol !== 'string' || typeof value.marketPubkey !== 'string' || typeof value.splinePubkey !== 'string' || typeof value.tickSize !== 'number' || !Number.isInteger(value.tickSize) || value.tickSize <= 0 || typeof value.baseLotsDecimals !== 'number' || !Number.isInteger(value.baseLotsDecimals) || value.baseLotsDecimals < 0 || typeof value.takerFee !== 'number' || !Number.isFinite(value.takerFee) || value.takerFee < 0 || !Number.isFinite(maxLeverage) || maxLeverage <= 0) throw new Error('Phoenix market parameters are invalid');
  const maintenanceBps = typeof risk.maintenanceBps === 'number' ? risk.maintenanceBps : typeof risk.maintenance === 'number' ? risk.maintenance * 100 : NaN;
  if (!Number.isFinite(maintenanceBps) || maintenanceBps <= 0 || maintenanceBps > 10_000) throw new Error('Phoenix maintenance risk factor is invalid');
  return { symbol: value.symbol, marketPubkey: value.marketPubkey, splinePubkey: value.splinePubkey, tickSize: value.tickSize, baseLotsDecimals: value.baseLotsDecimals, takerFee: value.takerFee, maxLeverage, maintenanceBps };
};

const parseStats = (body: unknown): { symbol: string; timestampMs: number; markPrice: number; indexPrice: number; fundingRateHourly: number } => {
  if (!body || typeof body !== 'object') throw new Error('Phoenix stats payload is not an object');
  const value = body as Record<string, unknown>;
  const timestampMs = typeof value.timestamp_ms === 'string' && /^\d+$/.test(value.timestamp_ms) ? Number(value.timestamp_ms) : NaN;
  if (typeof value.symbol !== 'string' || !Number.isSafeInteger(timestampMs) || timestampMs <= 0
    || typeof value.mark_price !== 'number' || typeof value.oracle_price !== 'number' || typeof value.current_funding_rate !== 'number') {
    throw new Error('Phoenix stats fields are missing or invalid');
  }
  // Phoenix REST `/v1/market/{sym}/stats/latest` reports funding rates in percentage points
  // (e.g. current_funding_rate = 0.001277 => 0.001277%/h, annualized_funding_rate = 11.18 => 11.18% APR).
  // Convert percentage points to decimal fraction (/ 100) for PhoenixPerpBook.fundingRateHourly.
  return { symbol: value.symbol, timestampMs, markPrice: finitePositive(value.mark_price, 'mark_price'),
    indexPrice: finitePositive(value.oracle_price, 'oracle_price'), fundingRateHourly: finiteNumber(value.current_funding_rate, 'current_funding_rate') / 100 };
};

const parseMark = (body: unknown): { symbol: string; price: number; slot: number } => {
  if (!body || typeof body !== 'object') throw new Error('Phoenix mark payload is not an object');
  const value = body as Record<string, unknown>;
  const mark = value.markPrice && typeof value.markPrice === 'object' ? value.markPrice as Record<string, unknown> : {};
  if (typeof value.symbol !== 'string' || typeof mark.price !== 'number' || typeof mark.slot !== 'number'
    || !Number.isSafeInteger(mark.slot) || mark.slot <= 0) throw new Error('Phoenix mark fields are missing or invalid');
  return { symbol: value.symbol, price: finitePositive(mark.price, 'markPrice'), slot: mark.slot };
};

export async function fetchPhoenixBook(symbol: PhoenixSymbol, fetcher: typeof fetch = fetch): Promise<FeedResult<PhoenixPerpBook | null>> {
  const started = Date.now();
  const apiSymbol = symbol.replace(/-PERP$/, '');
  try {
    const [orderbook, market, stats, mark] = await Promise.all([
      fetchJson(fetcher, `${API}/v1/view/orderbook/${apiSymbol}`, parseOrderbook),
      fetchJson(fetcher, `${API}/v1/view/exchange/market/${apiSymbol}`, parseMarket),
      fetchJson(fetcher, `${API}/v1/market/${apiSymbol}/stats/latest`, parseStats),
      fetchJson(fetcher, `${API}/v1/market/${apiSymbol}/mark-price`, parseMark),
    ]);
    if ([orderbook.symbol, market.symbol, stats.symbol, mark.symbol].some(value => value !== apiSymbol)) {
      throw new Error('Phoenix response symbol mismatch');
    }
    const bids = orderbook.bids.filter(([, size]) => size > 0).map(([price, size]) => ({ price, size })).sort((a, b) => b.price - a.price);
    const asks = orderbook.asks.filter(([, size]) => size > 0).map(([price, size]) => ({ price, size })).sort((a, b) => a.price - b.price);
    if (bids.length === 0 || asks.length === 0 || bids[0].price >= asks[0].price) {
      throw new Error('Phoenix orderbook is empty or crossed');
    }
    const now = Date.now();
    const statsAge = now - stats.timestampMs;
    const slotGap = Math.abs(orderbook.slot - mark.slot);
    const freshness = statsAge > 30_000 || statsAge < -5_000 || slotGap > 120 ? 'stale' : 'fresh';
    const initialMarginRatio = 1 / market.maxLeverage;
    const maintenanceMarginRatio = (market.maintenanceBps / 10_000) * initialMarginRatio;
    const data: PhoenixPerpBook = {
      market: publicKey(market.marketPubkey, 'Phoenix market').toBase58(), symbol, slot: orderbook.slot, fetchedAtMs: now,
      markPrice: mark.price, indexPrice: stats.indexPrice, fundingRateHourly: stats.fundingRateHourly,
      maintenanceMarginRatio, initialMarginRatio, takerFeeBps: market.takerFee * 10_000,
      bids, asks, freshness,
    };
    const health: FeedHealth = { source: 'phoenix_rise', status: freshness, slot: orderbook.slot, timestampMs: now, latencyMs: now - started,
      detail: freshness === 'stale' ? `stats age ${statsAge} ms, mark/book gap ${slotGap} slots` : undefined };
    return { data, health };
  } catch (error) {
    return { data: null, health: { source: 'phoenix_rise', status: 'unavailable', timestampMs: Date.now(), latencyMs: Date.now() - started, detail: error instanceof Error ? error.message : String(error) } };
  }
}

export const PHOENIX_GLOBAL_CONFIGURATION_ID = PHOENIX_GLOBAL_CONFIGURATION;

export interface PhoenixReduceOnlyIocRequest {
  payer: PublicKey | string;
  symbol: PhoenixSymbol;
  side: PhoenixOrderSide;
  baseUnits: BigNumberish;
  priceLimitUsd: BigNumberish;
  minBaseUnitsToFill?: BigNumberish;
  traderPdaIndex?: number;
  traderSubaccountIndex?: number;
  computeUnits?: number;
}

export interface PreparedPhoenixReduceOnlyIoc {
  transaction: VersionedTransaction;
  instruction: TransactionInstruction;
  packet: PhoenixIocPacket;
  traderAccount: string;
  positionBaseLots: bigint;
  traderSlot: number;
  lastValidSlot: number;
}

const keySchema = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const slotSchema = z.number().int().positive();
const byteSchema = z.number().int().min(0).max(255);
const exchangeAccountsSchema = z.object({
  globalConfig: keySchema, perpAssetMap: keySchema,
  globalTraderIndex: z.array(keySchema).min(1).max(32),
  activeTraderBuffer: z.array(keySchema).min(1).max(32),
});
const traderSchema = z.object({
  slot: slotSchema, authority: keySchema, traderKey: keySchema,
  traderPdaIndex: byteSchema, traderSubaccountIndex: byteSchema,
  positions: z.array(z.object({
    symbol: z.string(),
    positionSize: z.object({
      value: z.union([z.string().regex(/^-?\d{1,20}$/), z.number().int()]),
      decimals: z.number().int().min(0).max(18),
    }),
  })),
});

const traderPda = (payer: PublicKey, pdaIndex: number, subaccountIndex: number): PublicKey => {
  if (!Number.isInteger(pdaIndex) || pdaIndex < 0 || pdaIndex > 255 || !Number.isInteger(subaccountIndex) || subaccountIndex < 0 || subaccountIndex > 255) throw new BusInputError('trader PDA and subaccount indices must be bytes');
  return PublicKey.findProgramAddressSync(
    [Buffer.from('trader'), payer.toBuffer(), Buffer.from([pdaIndex]), Buffer.from([subaccountIndex])], PHOENIX_PROGRAM,
  )[0];
};

const positionCoversRequest = (position: { value: bigint; decimals: number }, side: PhoenixOrderSide, baseUnits: BigNumberish): boolean => {
  const { numerator, scale } = parseDecimal(baseUnits, 'baseUnits');
  if (numerator <= 0n) return false;
  if ((side === 'ask' || side === 'sell') && position.value <= 0n) return false;
  if ((side === 'bid' || side === 'buy') && position.value >= 0n) return false;
  return numerator * 10n ** BigInt(position.decimals) <= (position.value < 0n ? -position.value : position.value) * scale;
};

const requestDecimal = z.union([z.number().positive(), z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/)]);
export const phoenixRequestSchema = z.strictObject({
  kind: z.literal('phoenixReduceOnlyIoc'), payer: keySchema, symbol: z.enum(['SOL-PERP', 'BTC-PERP']),
  side: z.enum(['buy', 'sell']), baseUnits: requestDecimal, priceLimitUsd: requestDecimal,
  minBaseUnitsToFill: requestDecimal.optional(), traderPdaIndex: byteSchema.optional(),
  traderSubaccountIndex: byteSchema.optional(), computeUnits: z.number().int().min(1).max(1_400_000).optional(),
});

const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const isBase58ByteLength = (s: string, expectedBytes: number): boolean => {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s)) return false;
  let zeros = 0;
  while (zeros < s.length && s[zeros] === '1') zeros++;
  let value = 0n;
  for (let i = zeros; i < s.length; i++) {
    const idx = B58_ALPHABET.indexOf(s[i]);
    if (idx < 0) return false;
    value = value * 58n + BigInt(idx);
  }
  let nonZeroBytes = 0;
  while (value > 0n) {
    value >>= 8n;
    nonZeroBytes++;
  }
  return zeros + nonZeroBytes === expectedBytes;
};

export const phoenixFinalizedFillLookupSchema = z.strictObject({
  owner: keySchema, symbol: z.enum(['SOL-PERP', 'BTC-PERP']), side: z.enum(['buy', 'sell']),
  signature: z.string().refine(s => isBase58ByteLength(s, 64), 'Signature must decode to 64 bytes of base58'),
  requestedBaseLots: requestDecimal.optional(),
  traderPdaIndex: byteSchema.optional(), traderSubaccountIndex: byteSchema.optional(),
});

/** Load live market configuration and trader state before preparing an exit. */
export async function preparePhoenixReduceOnlyIoc(
  rpc: SolanaRpc, input: PhoenixReduceOnlyIocRequest, fetcher: typeof fetch = fetch,
): Promise<PreparedPhoenixReduceOnlyIoc> {
  const payer = publicKey(String(input.payer), 'payer');
  if (!PublicKey.isOnCurve(payer) || payer.equals(PublicKey.default)) throw new BusInputError('Payer must be an on-curve wallet public key');
  const symbol = input.symbol === 'SOL-PERP' ? 'SOL' : input.symbol === 'BTC-PERP' ? 'BTC' : null;
  if (!symbol) throw new BusInputError('Unsupported Phoenix market');
  sideNumber(input.side);
  for (const [field, amount] of [['baseUnits', input.baseUnits], ['priceLimitUsd', input.priceLimitUsd],
    ['minBaseUnitsToFill', input.minBaseUnitsToFill]] as const) {
    if (amount !== undefined && parseDecimal(amount, field).numerator <= 0n) throw new BusInputError(`${field} must be positive`);
  }
  const pdaIndex = input.traderPdaIndex ?? 0;
  const subaccount = input.traderSubaccountIndex ?? 0;
  const traderAccount = traderPda(payer, pdaIndex, subaccount).toBase58();
  const [keys, market, trader, slot, blockhash] = await Promise.all([
    fetchJson(fetcher, `${API}/v1/view/exchange/keys`, body => exchangeAccountsSchema.parse(body)),
    fetchJson(fetcher, `${API}/v1/view/exchange/market/${symbol}`, parseMarket),
    fetchJson(fetcher, `${API}/v1/view/trader/${traderAccount}`, body => traderSchema.parse(body)),
    rpc.getSlot(), rpc.getLatestBlockhash(),
  ]);
  if (keys.globalConfig !== PHOENIX_GLOBAL_CONFIGURATION.toBase58() || market.symbol !== symbol
    || trader.authority !== payer.toBase58() || trader.traderKey !== traderAccount
    || trader.traderPdaIndex !== pdaIndex || trader.traderSubaccountIndex !== subaccount) {
    throw new Error('Phoenix exchange, market, or trader identity does not match the request');
  }
  if (Math.abs(slot - trader.slot) > 120) throw new Error('Phoenix trader snapshot is too far from the confirmed slot');
  const size = trader.positions.find(position => position.symbol === symbol)?.positionSize;
  if (!size) throw new BusInputError(`No open ${symbol} position to reduce`);
  const position = { ...size, value: BigInt(size.value) };
  if (size.decimals !== market.baseLotsDecimals || !positionCoversRequest(position, input.side, input.baseUnits)) {
    throw new BusInputError('Order side or size would not reduce the current position without crossing zero');
  }

  const lastValidSlot = Math.max(trader.slot, slot) + 40;
  const built = buildPhoenixReduceOnlyIoc({
    ...input, payer, traderAccount, marketParams: market, orderbook: market.marketPubkey, splineCollection: market.splinePubkey,
    ...keys, blockhash, lastValidSlot, computeUnits: input.computeUnits ?? 1_400_000,
  });
  const addresses = [keys.globalConfig, traderAccount, keys.perpAssetMap, ...keys.globalTraderIndex, ...keys.activeTraderBuffer,
    market.marketPubkey, market.splinePubkey];
  if (new Set(addresses).size !== addresses.length) throw new Error('Phoenix exchange accounts contain duplicate addresses');
  const { accounts } = await rpc.getMultipleAccounts(addresses, { offset: 0, length: 0 });
  if (accounts.some(account => !account || account.executable || account.owner !== PHOENIX_PROGRAM.toBase58())) {
    throw new Error('Phoenix instruction contains an account not owned by the mainnet Rise program');
  }
  return { ...built, traderAccount, positionBaseLots: position.value, traderSlot: trader.slot, lastValidSlot };
}


const fillSchema = z.object({
  data: z.array(z.object({
    signature: z.string().nullish(),
    slot: slotSchema,
    slotIndex: z.number().int().nonnegative(),
    eventIndex: z.number().int().nonnegative(),
    instructionIndex: z.number().int().nonnegative(),
    instructionType: z.string(),
    traderPdaIndex: byteSchema,
    subaccountIndex: byteSchema,
    marketSymbol: z.string(),
    baseLotsBefore: z.string(),
    baseLotsAfter: z.string(),
    baseLotsDelta: z.string(),
  })),
  hasMore: z.boolean(),
  nextCursor: z.string().nullish(),
});

async function loadFillHistory(fetcher: typeof fetch, url: URL, slot: number) {
  const rows: z.infer<typeof fillSchema>['data'] = [];
  for (let page = 0; page < 4; page++) {
    const result = await fetchJson(fetcher, url.toString(), body => fillSchema.parse(body));
    rows.push(...result.data.filter(row => row.slot === slot));
    if (!result.hasMore || result.data.some(row => row.slot < slot)) return rows;
    if (!result.nextCursor || result.nextCursor === url.searchParams.get('cursor')) break;
    url.searchParams.set('cursor', result.nextCursor);
  }
  return null;
}

function historyBaseLots(value: string, decimals: number): bigint {
  const negative = value.startsWith('-');
  const { numerator, scale } = parseDecimal(negative ? value.slice(1) : value, 'Phoenix fill units');
  const units = numerator * 10n ** BigInt(decimals);
  if (units % scale !== 0n) throw new Error('Phoenix fill precision does not match the market');
  return (negative ? -units : units) / scale;
}

/** Reconcile indexed fills for a confirmed, already-existing transaction. */
export async function reconcilePhoenixConfirmedFill(
  rpc: SolanaRpc,
  input: Pick<PhoenixReduceOnlyIocRequest, 'payer' | 'symbol' | 'side' | 'traderPdaIndex' | 'traderSubaccountIndex'>
    & { signature: string; requestedBaseLots?: BigNumberish },
  fetcher: typeof fetch = fetch,
) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(input.signature)) throw new BusInputError('Invalid Solana signature');
  sideNumber(input.side);
  const symbol = input.symbol === 'SOL-PERP' ? 'SOL' : input.symbol === 'BTC-PERP' ? 'BTC' : null;
  if (!symbol) throw new BusInputError('Unsupported Phoenix market');
  const pdaIndex = input.traderPdaIndex ?? 0;
  const subaccount = input.traderSubaccountIndex ?? 0;
  const trader = traderPda(publicKey(String(input.payer), 'payer'), pdaIndex, subaccount);
  const confirmed = await rpc.getTransaction(input.signature);
  if (!confirmed?.meta || confirmed.meta.err !== null) throw new Error('Phoenix transaction is not confirmed and successful');

  const url = new URL(`${API}/v1/traders/${trader}/trades_v2`);
  url.searchParams.set('market_symbol', symbol);
  url.searchParams.set('trader_pda_index', String(pdaIndex));
  url.searchParams.set('subaccount_index', String(subaccount));
  url.searchParams.set('limit', '100');
  const [history, market] = await Promise.all([
    loadFillHistory(fetcher, url, confirmed.slot),
    fetchJson(fetcher, `${API}/v1/view/exchange/market/${symbol}`, parseMarket),
  ]);
  if (market.symbol !== symbol) throw new Error('Phoenix fill market symbol does not match the request');
  const fills = history?.filter(row => row.signature === input.signature && row.slot === confirmed.slot
    && row.marketSymbol === symbol && row.traderPdaIndex === pdaIndex && row.subaccountIndex === subaccount
    && row.instructionType === 'PlaceMarketOrder')
    .sort((a, b) => a.instructionIndex - b.instructionIndex || a.eventIndex - b.eventIndex);
  if (!fills?.length) {
    return { status: 'unavailable' as const, slot: confirmed.slot, detail: 'No complete, signature-matched Phoenix fill history' };
  }
  const positions = fills.map(row => ({
    before: historyBaseLots(row.baseLotsBefore, market.baseLotsDecimals),
    after: historyBaseLots(row.baseLotsAfter, market.baseLotsDecimals),
    delta: historyBaseLots(row.baseLotsDelta, market.baseLotsDecimals),
  }));
  if (positions.some((fill, index) => fill.after - fill.before !== fill.delta
    || (index > 0 && fill.before !== positions[index - 1].after))) {
    return { status: 'unavailable' as const, slot: confirmed.slot, detail: 'Incomplete or inconsistent Phoenix fill sequence' };
  }
  const outcome = reconcilePhoenixReduceOnlyFill({
    side: input.side, beforeBaseLots: positions[0].before, afterBaseLots: positions[positions.length - 1].after,
    requestedBaseLots: input.requestedBaseLots,
  });
  return { status: 'reconciled' as const, slot: confirmed.slot, fillCount: fills.length, ...outcome };
}

/** Reconcile a previously-existing Phoenix fill and require mainnet finalized status before exposing finality. */
export async function reconcilePhoenixFinalizedFill(
  rpc: SolanaRpc,
  input: Pick<PhoenixReduceOnlyIocRequest, 'payer' | 'symbol' | 'side' | 'traderPdaIndex' | 'traderSubaccountIndex'>
    & { signature: string; requestedBaseLots?: BigNumberish },
  fetcher: typeof fetch = fetch,
) {
  const finalized = await rpc.getTransaction(input.signature, 'finalized');
  if (!finalized || !finalized.meta || finalized.meta.err !== null) {
    return { status: 'unavailable' as const, slot: finalized?.slot ?? null, detail: 'Transaction is not finalized on Solana mainnet-beta' };
  }
  const reconciled = await reconcilePhoenixConfirmedFill(rpc, input, fetcher);
  if (reconciled.status !== 'reconciled') return reconciled;
  if (reconciled.slot !== finalized.slot) {
    return { status: 'unavailable' as const, slot: finalized.slot, detail: 'Finalized transaction slot does not match the reconciled fill slot' };
  }
  if (!reconciled.ok || reconciled.reducedBaseLots <= 0n) {
    return { status: 'unavailable' as const, slot: finalized.slot, detail: 'Finalized transaction has no valid positive reduce-only fill' };
  }
  return { ...reconciled, status: 'finalized' as const, finalizedSlot: finalized.slot };
}
