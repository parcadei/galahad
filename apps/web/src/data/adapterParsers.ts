/** Composable runtime wire decoders and strict u64 / base58 validators for solana-bus responses. */
import type {
  CrossVenueQuote,
  FeedHealth,
  FreshnessStatus,
  JitoBundlePlanResult,
  JitoTelemetrySnapshot,
  JitoTipFloor,
  LeanAuditReceipt,
  LocalPriorityFeeStats,
  OraclePrice,
  OrderbookLevel,
  PhoenixPerpBook,
  PredictPool,
  TxSimulationResult,
  VenueSource,
} from '@galahad/shared-types';

export type Rec = Record<string, unknown>;
const SKIP = Symbol('skip');
type FieldParser<T> = (value: unknown) => T | null;
type Entry<T = unknown> = (value: unknown) => T | null | typeof SKIP;
type Spec = Record<string, Entry>;
type ReqKeys<S extends Spec> = { [K in keyof S]: typeof SKIP extends ReturnType<S[K]> ? never : K }[keyof S];
type OptKeys<S extends Spec> = { [K in keyof S]: typeof SKIP extends ReturnType<S[K]> ? K : never }[keyof S];
type EntryVal<E> = E extends Entry<infer T> ? T : never;
type Decoded<S extends Spec> = { [K in ReqKeys<S>]: EntryVal<S[K]> } & { [K in OptKeys<S>]?: EntryVal<S[K]> };

export interface FinalizedFillLookupResult {
  status: 'finalized' | 'unavailable';
  owner?: string;
  symbol?: 'SOL-PERP' | 'BTC-PERP';
  side?: 'buy' | 'sell';
  signature?: string;
  slot: number | null;
  finalizedSlot?: number;
  fillCount?: number;
  ok?: boolean;
  valid?: boolean;
  beforeBaseLots?: string;
  afterBaseLots?: string;
  reducedBaseLots?: string;
  detail?: string;
}

export const U64_MAX = 18_446_744_073_709_551_615n;

/** Strict decimal u64 in [1, 2^64 − 1]. Returns null for anything else — no silent sign or digit stripping. */
export function parseU64(value: string): bigint | null {
  if (!/^\d{1,20}$/.test(value)) return null;
  const n = BigInt(value);
  return n >= 1n && n <= U64_MAX ? n : null;
}

const VENUES: readonly VenueSource[] = [
  'predict_pm_amm', 'phoenix_rise', 'pyth_solana_rpc', 'pyth_hermes', 'drift', 'polymarket', 'kalshi', 'deribit',
];
const FRESHNESS: readonly FreshnessStatus[] = ['fresh', 'stale', 'unavailable'];
const ORACLE_SYMBOLS = ['SOL/USD', 'BTC/USD', 'ETH/USD'] as const;
const POOL_SYMBOLS = ['SOL', 'BTC', 'ETH', 'MACRO', 'OTHER'] as const;
const QUOTE_SYMBOLS = ['SOL', 'BTC', 'ETH', 'MACRO'] as const;
const PERP_SYMBOLS = ['SOL-PERP', 'BTC-PERP'] as const;
const CLUSTERS = ['mainnet-beta', 'devnet'] as const;
const STRIKE_RE = /^(?:will\s+)?(?:SOL|BTC|ETH)(?:\s+price)?\s+(?:be\s+)?(?:above|over|at\s+least|>=|≥)\s*\$?([0-9][0-9,]*(?:\.[0-9]+)?)/i;

export const record = (v: unknown): Rec | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null);
export const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
export const isBase58 = (v: unknown): v is string => typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);

const numField: FieldParser<number> = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strField: FieldParser<string> = (v) => (text(v) ? v : null);
const rawStrField: FieldParser<string> = (v) => (typeof v === 'string' ? v : null);
const boolField: FieldParser<boolean> = (v) => (typeof v === 'boolean' ? v : null);
const safeIntField: FieldParser<number> = (v) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
const posIntStrField: FieldParser<string> = (v) => (typeof v === 'string' && /^[1-9]\d*$/.test(v) ? v : null);
const litField = <T>(expected: T): FieldParser<T> => (v) => (v === expected ? expected : null);
const enumField = <T extends string>(allowed: readonly T[]): FieldParser<T> => (v) =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : null;
const listOf = <T>(parse: FieldParser<T>, nonEmpty = false): FieldParser<T[]> => (v) => {
  if (!Array.isArray(v) || (nonEmpty && v.length === 0)) return null;
  const out = v.map(parse);
  return out.every((x): x is T => x !== null) ? out : null;
};
const strictOpt = <T>(parse: FieldParser<T>): Entry<T> => (v) => (v === undefined ? SKIP : parse(v));
const lenientOpt = <T>(parse: FieldParser<T>): Entry<T> => (v) => parse(v) ?? SKIP;

export const arrayOf = <T>(value: unknown, parse: FieldParser<T>): T[] =>
  Array.isArray(value) ? value.map(parse).filter((item): item is T => item !== null) : [];

/** Single-pass fail-closed object decoder driven by a typed field spec. */
function decodeStruct<S extends Spec>(value: unknown, spec: S): Decoded<S> | null {
  const r = record(value);
  if (!r) return null;
  const out: Rec = {};
  for (const [k, parse] of Object.entries(spec)) {
    const parsed = parse(r[k]);
    if (parsed === null) return null;
    if (parsed !== SKIP) out[k] = parsed;
  }
  return out as Decoded<S>;
}

const decoder = <S extends Spec>(spec: S): FieldParser<Decoded<S>> => (v) => decodeStruct(v, spec);

const venueField = enumField(VENUES);
const freshnessField = enumField(FRESHNESS);
const textList = listOf(strField);
const rawStrList = listOf(rawStrField);

export const parseOracle: FieldParser<OraclePrice> = decoder({
  symbol: enumField(ORACLE_SYMBOLS), source: venueField, freshness: freshnessField,
  price: numField, confidence: numField, publishTimeMs: numField, slot: strictOpt(numField),
});

const decodePoolBase = decoder({
  address: strField, title: strField, yesMint: strField, noMint: strField, collateralMint: strField,
  expiryMs: numField, reserveYes: numField, reserveNo: numField, liquidityL: numField,
  priceYes: numField, priceNo: numField, feeBps: numField, isDynamic: boolField, slot: numField, fetchedAtMs: numField,
  symbol: strictOpt(enumField(POOL_SYMBOLS)), strike: strictOpt(numField),
});

export function parsePool(value: unknown): PredictPool | null {
  const parsed = decodePoolBase(value);
  if (!parsed || parsed.strike !== undefined) return parsed;
  // Derive strike only from explicit threshold-title grammar; never infer from dates or lower bounds.
  const match = STRIKE_RE.exec(parsed.title);
  const derived = match ? numField(Number(match[1].replaceAll(',', ''))) : null;
  return derived !== null ? { ...parsed, strike: derived } : parsed;
}

const decodeLevel = decoder({ price: numField, size: numField });
const parseLevel: FieldParser<OrderbookLevel> = (v) => {
  const item = decodeLevel(v);
  return item && item.price > 0 && item.size >= 0 ? item : null;
};
const filteredLevels: FieldParser<OrderbookLevel[]> = (v) => {
  const items = arrayOf(v, parseLevel);
  return items.length > 0 ? items : null;
};

export const parseBook: FieldParser<PhoenixPerpBook> = decoder({
  market: strField, symbol: enumField(PERP_SYMBOLS), freshness: freshnessField, slot: numField, fetchedAtMs: numField,
  markPrice: numField, indexPrice: numField, fundingRateHourly: numField, maintenanceMarginRatio: numField,
  initialMarginRatio: numField, takerFeeBps: numField, bids: filteredLevels, asks: filteredLevels,
});

const decodeQuoteBase = decoder({
  id: strField, venue: venueField, title: strField, expiryMs: numField, bidYes: numField, askYes: numField,
  midYes: numField, fetchedAtMs: numField, symbol: strictOpt(enumField(QUOTE_SYMBOLS)),
  strike: strictOpt(numField), volume24hUsd: lenientOpt(numField), url: lenientOpt(strField),
});
export const parseQuote: FieldParser<CrossVenueQuote> = (v) => {
  const q = decodeQuoteBase(v);
  return q && q.bidYes >= 0 && q.askYes <= 1 && q.bidYes <= q.askYes ? q : null;
};

export const parseHealth: FieldParser<FeedHealth> = decoder({
  source: venueField, status: freshnessField, timestampMs: numField,
  slot: strictOpt(numField), latencyMs: strictOpt(numField), detail: strictOpt(strField),
});

export const parseTxResult: FieldParser<TxSimulationResult> = decoder({
  ok: boolField, cluster: enumField(CLUSTERS), atasToCreate: textList, logs: textList,
  unitsConsumed: lenientOpt(numField), estimatedFeeLamports: lenientOpt(numField),
  serializedBase64: lenientOpt(strField), error: lenientOpt(strField), explorerSignature: lenientOpt(strField),
});

const decodeLeanReceipt = decoder({
  toolchain: rawStrField, compiledAtUtc: rawStrField, warningAsError: boolField, zeroSorry: boolField,
  zeroCustomAxioms: boolField, zeroNativeDecide: boolField, theoremCount: numField,
  theorems: listOf(decoder({ name: rawStrField, module: rawStrField, statementSummary: rawStrField, verified: boolField, axioms: rawStrList }), true),
});
export function isLeanReceipt(value: unknown): value is LeanAuditReceipt {
  const r = decodeLeanReceipt(value);
  return !!r && Number.isFinite(Date.parse(r.compiledAtUtc)) && r.theoremCount === r.theorems.length;
}

const decodeFinalizedFields = decoder({
  owner: rawStrField, signature: rawStrField, symbol: enumField(PERP_SYMBOLS), side: enumField(['buy', 'sell'] as const),
  finalizedSlot: safeIntField, ok: litField(true as const), valid: litField(true as const), reducedBaseLots: posIntStrField,
});
const FILL_STATUS = enumField(['finalized', 'unavailable'] as const);

export function isFinalizedFillLookupResult(value: unknown): value is FinalizedFillLookupResult {
  const item = record(value);
  const status = item && FILL_STATUS(item.status);
  if (!item || !status || (item.slot !== null && safeIntField(item.slot) === null)) return false;
  if (status === 'unavailable') return true;
  const fin = decodeFinalizedFields(item);
  return !!fin && fin.finalizedSlot === item.slot;
}

const parseJitoTipFloor: FieldParser<JitoTipFloor> = decoder({
  time: rawStrField, status: freshnessField, p25Sol: numField, p50Sol: numField, p75Sol: numField,
  p95Sol: numField, p99Sol: numField, ema50Sol: numField, fetchedAtMs: numField, detail: lenientOpt(strField),
});
const parseLocalPriorityFees: FieldParser<LocalPriorityFeeStats> = decoder({
  accounts: textList, status: freshnessField, totalSlots: numField, nonZeroSlots: numField,
  p50MicroLamports: numField, p75MicroLamports: numField, p95MicroLamports: numField,
  maxMicroLamports: numField, fetchedAtMs: numField, detail: lenientOpt(strField),
});
const parseTextRecord: FieldParser<Record<string, string>> = (v) => {
  const rec = record(v);
  if (!rec) return null;
  const entries = Object.entries(rec);
  return entries.every(([, val]) => text(val)) ? Object.fromEntries(entries as Array<[string, string]>) : null;
};

export const parseJitoTelemetry: FieldParser<JitoTelemetrySnapshot> = decoder({
  tipFloor: parseJitoTipFloor, phoenixPriorityFees: parseLocalPriorityFees, tipAccounts: textList,
  dontFrontPubkey: strField, regions: parseTextRecord,
  health: decoder({ tipFloor: freshnessField, priorityFees: freshnessField, timestampMs: numField, detail: lenientOpt(strField) }),
});

export const parseJitoBundlePlan: FieldParser<JitoBundlePlanResult> = decoder({
  ok: boolField, broadcastDisabled: litField(true as const), cluster: litField('mainnet-beta' as const),
  abortedByEvCap: boolField, naiveCuLimit: numField, tightCuLimit: numField, tightenFactor: numField,
  rankBoostVsMax: numField, priorityFeeSavingsPct: numField, expectedValueLamports: numField,
  evCapRatio: numField, tipPercentile: numField, budgetLamports: numField, jitoTipLamports: numField,
  priorityFeeLamports: numField, computeUnitPriceMicroLamports: numField, baseFeeLamports: numField,
  totalFeeLamports: numField, tipPerCuEfficiency: numField, dualPathSwqos: boolField, dontFrontInjected: boolField,
  tipAccount: strField, inTxTipEmbedded: boolField, altTipGuardPassed: boolField, bundleTxCount: numField,
  maxPacketBytes: numField, atasToCreate: textList, tipFloor: parseJitoTipFloor,
  localPriorityFees: parseLocalPriorityFees, logs: textList,
  abortReason: lenientOpt(strField), pass1UnitsConsumed: lenientOpt(numField), dontFrontPubkey: lenientOpt(strField),
  txBytes: lenientOpt(numField), serializedBase64: lenientOpt(strField), pass2Simulation: lenientOpt(parseTxResult),
  error: lenientOpt(strField),
});
