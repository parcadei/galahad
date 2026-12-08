/**
 * Galahad Jito Bundle & Compute Unit (CU) Optimizer (strictly read-only + unsigned planning).
 *
 * All protocol constants and formulas are grounded in:
 *   - Jito Labs docs (`https://docs.jito.wtf/lowlatencytxnsend/`, updated Nov 06, 2026)
 *   - Live mainnet probes (`2026-12-07 UTC`: `getTipAccounts`, `tip_floor`, `getRecentPrioritizationFees`)
 *   - Anza / Agave master runtime (`execution_budget.rs`, `programs/compute-budget/src/lib.rs`, `prioritization_fee_cache.rs`)
 *   - `docs/research/galahad-jito-bundle-optimization - [07-12-26 - 14:20].md`
 *
 * HARD INVARIANT: This module NEVER signs or broadcasts live mainnet transactions.
 */
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  type AddressLookupTableAccount,
  type VersionedTransaction,
} from '@solana/web3.js';
import { z } from 'zod';
import type {
  FreshnessStatus,
  JitoBundlePlanResult,
  JitoTelemetrySnapshot,
  JitoTipFloor,
  LocalPriorityFeeStats,
} from '../../shared-types/index.js';
import { PHOENIX_GLOBAL_CONFIGURATION_ID } from './phoenix.js';
import { predictLegSchema, preparePredictExecution } from './predict.js';
import {
  BusInputError,
  PACKET_BYTES,
  PacketSizeError,
  SolanaRpc,
  compileUnsigned,
  errorDetail,
  publicKey,
  simulateUnsigned,
  type PrioritizationFeeEntry,
} from './rpc.js';

/** All 8 official mainnet Jito tip accounts (verified live via `getTipAccounts`, all off-curve PDAs). */
export const JITO_MAINNET_TIP_ACCOUNTS = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
  'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
] as const;

const TIP_ACCOUNT_SET: ReadonlySet<string> = new Set(JITO_MAINNET_TIP_ACCOUNTS);

/** Canonical verified 32-byte off-curve Base58 `jitodontfront` read-only marker account. */
export const JITO_DONT_FRONT_PUBKEY = 'jitodontfront111111111111111111111111111111';

/** All 9 official mainnet Jito Block Engine regional endpoints (verified live `2026-12-07 UTC`). */
export const JITO_BLOCK_ENGINE_REGIONS = {
  mainnet: 'https://mainnet.block-engine.jito.wtf',
  amsterdam: 'https://amsterdam.mainnet.block-engine.jito.wtf',
  dublin: 'https://dublin.mainnet.block-engine.jito.wtf',
  frankfurt: 'https://frankfurt.mainnet.block-engine.jito.wtf',
  london: 'https://london.mainnet.block-engine.jito.wtf',
  ny: 'https://ny.mainnet.block-engine.jito.wtf',
  slc: 'https://slc.mainnet.block-engine.jito.wtf',
  singapore: 'https://singapore.mainnet.block-engine.jito.wtf',
  tokyo: 'https://tokyo.mainnet.block-engine.jito.wtf',
} as const;
export type JitoRegion = keyof typeof JITO_BLOCK_ENGINE_REGIONS;

/** Jito REST live tip floor endpoint (`docs.jito.wtf/lowlatencytxnsend/`). */
export const JITO_TIP_FLOOR_URL = 'https://bundles.jito.wtf/api/v1/bundles/tip_floor';
/** Minimum Jito tip accepted by Block Engine (`docs.jito.wtf/lowlatencytxnsend/`). */
export const JITO_MIN_TIP_LAMPORTS = 1_000;
/** Maximum transactions per Jito atomic bundle (`sendBundle`). */
export const JITO_MAX_BUNDLE_TXS = 5;
/** Observed live JSON-RPC rate-limit error code on HTTP 429 (`dublin.mainnet.block-engine.jito.wtf`). */
export const JITO_RATE_LIMIT_CODE = -32097;
/** Cache TTL for `tip_floor` (5s respects Jito's 1 req/s unauthenticated limit with 5x headroom). */
export const JITO_TIP_FLOOR_CACHE_TTL_MS = 5_000;
/** Agave `MAX_COMPUTE_UNIT_LIMIT` (`agave/program-runtime/src/execution_budget.rs:22`). */
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;
/** Lower clamp for tightened CU limit (covers ComputeBudget + transfer + basic CPI overhead). */
export const MIN_TIGHT_COMPUTE_UNITS = 5_000;
/** Agave `DEFAULT_COMPUTE_UNITS` for one ComputeBudget instruction (`agave/programs/compute-budget/src/lib.rs:4`). */
export const COMPUTE_BUDGET_SAFETY_CU = 150;
/** Solana SIMD-0096 single-signature base fee in lamports. */
export const BASE_TX_FEE_LAMPORTS = 5_000;
/** Exact lamports per SOL. */
export const LAMPORTS_PER_SOL = 1_000_000_000;
/** Default CU safety multiplier above Pass-1 simulated `unitsConsumed`. */
export const DEFAULT_TIGHTEN_FACTOR = 1.10;
/** Default EV shading cap (Krishna §2.5 first-price sealed-bid shading). */
export const DEFAULT_EV_CAP_RATIO = 0.40;
/** Default target Jito tip percentile (`p75`). */
export const DEFAULT_TIP_PERCENTILE = 0.75;
/** Jito docs recommended priority-fee cap share for Dual-Path Jito + SWQoS (`70/30`). */
export const SWQOS_PRIORITY_FEE_SHARE_CAP = 0.70;
/**
 * Wash-proof `tip_floor` EMA multiplier (`docs/research/galahad-dark-strategies-and-cartel-redteam - [07-12-26 - 20:50].md` §6;
 * Krishna §11.1.2, Milgrom §3.3.8, Wooldridge p. 206). Prevents 5x–50x cartel wash-bidding on Jito
 * `tip_floor` from inflating our `p75/p95` tip target above trailing `ema50Sol`.
 */
export const JITO_WASH_TIP_EMA_MULTIPLIER = 25;
/**
 * Minimum wash-clamp ceiling (`250,000` lamports = `0.00025 SOL` ≈ `$0.015` at `$60/SOL`) so observed
 * calm-to-busy mainnet `p75/p95` bursts (`10k–206k` lamports) pass unclipped while `5M–50M` lamport
 * cartel wash-tip attacks are clamped before the Krishna §2.5 EV cap.
 */
export const JITO_WASH_TIP_MIN_CEILING_LAMPORTS = 250_000;

const finiteNonNeg = z.number().refine(v => Number.isFinite(v) && v >= 0, 'Must be a finite non-negative number');

const jitoTipFloorRowSchema = z.object({
  time: z.string().min(1),
  landed_tips_25th_percentile: finiteNonNeg,
  landed_tips_50th_percentile: finiteNonNeg,
  landed_tips_75th_percentile: finiteNonNeg,
  landed_tips_95th_percentile: finiteNonNeg,
  landed_tips_99th_percentile: finiteNonNeg,
  ema_landed_tips_50th_percentile: finiteNonNeg,
});
const jitoTipFloorResponseSchema = z.array(jitoTipFloorRowSchema).min(1);

const jitoRateLimitPayloadSchema = z.object({
  error: z.object({
    code: z.number(),
    message: z.string(),
  }),
});

type TipFloorCacheEntry = {
  floor: JitoTipFloor;
  expiresAtMs: number;
};

const tipFloorCache = new WeakMap<typeof fetch, TipFloorCacheEntry>();
let tipRotationCursor = 0;

/** Reset cached tip_floor entries (used by tests or explicit manual refresh). */
export function clearJitoTipFloorCache(fetcher?: typeof fetch): void {
  if (fetcher) tipFloorCache.delete(fetcher);
}

/** Reset deterministic tip-account rotation cursor (for deterministic test suites). */
export function resetTipAccountRotation(): void {
  tipRotationCursor = 0;
}

/** Deterministically select or round-robin rotate across all 8 verified mainnet Jito tip accounts. */
export function selectTipAccount(index?: number): string {
  if (index !== undefined) {
    if (!Number.isInteger(index) || index < 0 || index >= JITO_MAINNET_TIP_ACCOUNTS.length) {
      throw new BusInputError(`tipAccountIndex must be an integer between 0 and ${JITO_MAINNET_TIP_ACCOUNTS.length - 1}`);
    }
    return JITO_MAINNET_TIP_ACCOUNTS[index];
  }
  const chosen = JITO_MAINNET_TIP_ACCOUNTS[tipRotationCursor % JITO_MAINNET_TIP_ACCOUNTS.length];
  tipRotationCursor = (tipRotationCursor + 1) % JITO_MAINNET_TIP_ACCOUNTS.length;
  return chosen;
}

export interface FetchJitoTipFloorOptions {
  timeoutMs?: number;
  nowMs?: number;
  cacheTtlMs?: number;
  bypassCache?: boolean;
}

function unavailableTipFloor(fetchedAtMs: number, detail: string): JitoTipFloor {
  return {
    time: '',
    p25Sol: 0,
    p50Sol: 0,
    p75Sol: 0,
    p95Sol: 0,
    p99Sol: 0,
    ema50Sol: 0,
    fetchedAtMs,
    status: 'unavailable',
    detail,
  };
}

function degradeTipFloor(cached: TipFloorCacheEntry | undefined, nowMs: number, detail: string): JitoTipFloor {
  if (cached) {
    return {
      ...cached.floor,
      status: 'stale',
      detail,
    };
  }
  return unavailableTipFloor(nowMs, detail);
}

async function readTipFloorErrorDetail(response: Response): Promise<string> {
  if (response.status !== 429) {
    await response.body?.cancel();
    return `Jito tip_floor HTTP ${response.status}`;
  }
  const retryHeader = response.headers.get('retry-after');
  const fallback = retryHeader
    ? `Jito rate limited (HTTP 429, retry-after ${retryHeader})`
    : 'Jito tip_floor HTTP 429';
  try {
    const parsedErr = jitoRateLimitPayloadSchema.safeParse(await response.json());
    return parsedErr.success
      ? `Jito rate limited (HTTP 429, code ${parsedErr.data.error.code}): ${parsedErr.data.error.message}`
      : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Fetch live Jito `tip_floor` percentiles (SOL) with 5,000ms caching and graceful degradation
 * (`fresh | stale | unavailable`) on HTTP 429 (`-32097`), timeout, or malformed JSON.
 */
export async function fetchJitoTipFloor(
  fetcher: typeof fetch = fetch,
  options: FetchJitoTipFloorOptions = {},
): Promise<JitoTipFloor> {
  const nowMs = options.nowMs ?? Date.now();
  const cacheTtlMs = options.cacheTtlMs ?? JITO_TIP_FLOOR_CACHE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? 4_000;
  const cached = tipFloorCache.get(fetcher);

  if (!options.bypassCache && cached && nowMs < cached.expiresAtMs) {
    return cached.floor;
  }

  let response: Response;
  try {
    response = await fetcher(JITO_TIP_FLOOR_URL, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return degradeTipFloor(cached, nowMs, `Jito tip_floor fetch failed: ${errorDetail(error)}`);
  }

  if (!response.ok) {
    return degradeTipFloor(cached, nowMs, await readTipFloorErrorDetail(response));
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return degradeTipFloor(cached, nowMs, 'Jito tip_floor returned malformed JSON');
  }

  const parsed = jitoTipFloorResponseSchema.safeParse(body);
  if (!parsed.success) {
    return degradeTipFloor(cached, nowMs, 'Jito tip_floor failed schema validation');
  }

  const latest = parsed.data[0];
  const floor: JitoTipFloor = {
    time: latest.time,
    p25Sol: latest.landed_tips_25th_percentile,
    p50Sol: latest.landed_tips_50th_percentile,
    p75Sol: latest.landed_tips_75th_percentile,
    p95Sol: latest.landed_tips_95th_percentile,
    p99Sol: latest.landed_tips_99th_percentile,
    ema50Sol: latest.ema_landed_tips_50th_percentile,
    fetchedAtMs: nowMs,
    status: 'fresh',
  };
  tipFloorCache.set(fetcher, { floor, expiresAtMs: nowMs + cacheTtlMs });
  return floor;
}

/** Deterministic sorted quantile (nearest-rank interpolation on non-empty ascending numeric array). */
function sortedQuantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const clampedQ = Math.min(1, Math.max(0, q));
  const idx = clampedQ * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const weight = idx - lo;
  return Math.round(sorted[lo] + weight * (sorted[hi] - sorted[lo]));
}

/** Pure aggregator for `getRecentPrioritizationFees`: strips 0-fee slots and computes p50/p75/p95/max. */
export function summarizePriorityFees(
  accounts: readonly string[],
  rows: readonly PrioritizationFeeEntry[],
  fetchedAtMs = Date.now(),
  status: FreshnessStatus = 'fresh',
  detail?: string,
): LocalPriorityFeeStats {
  const nonZero = rows
    .map(row => row.prioritizationFee)
    .filter(fee => Number.isFinite(fee) && fee > 0)
    .sort((a, b) => a - b);

  return {
    accounts: [...accounts],
    totalSlots: rows.length,
    nonZeroSlots: nonZero.length,
    p50MicroLamports: sortedQuantile(nonZero, 0.50),
    p75MicroLamports: sortedQuantile(nonZero, 0.75),
    p95MicroLamports: sortedQuantile(nonZero, 0.95),
    maxMicroLamports: nonZero.length > 0 ? nonZero[nonZero.length - 1] : 0,
    fetchedAtMs,
    status,
    ...(detail ? { detail } : {}),
  };
}

/**
 * Query Solana `getRecentPrioritizationFees` for up to 128 unique writable account locks,
 * strip 0-fee slots, and return local priority fee statistics (micro-lamports/CU).
 */
export async function fetchLocalPriorityFees(
  rpc: SolanaRpc,
  writableAccounts: readonly string[],
): Promise<LocalPriorityFeeStats> {
  const unique = [...new Set(writableAccounts.map(address => publicKey(address, 'writable account').toBase58()))].slice(0, 128);
  const nowMs = Date.now();
  try {
    const rows = await rpc.getRecentPrioritizationFees(unique);
    return summarizePriorityFees(unique, rows, nowMs, 'fresh');
  } catch (error) {
    return summarizePriorityFees(unique, [], nowMs, 'unavailable', errorDetail(error));
  }
}

/** Ceiling that removes IEEE-754 double noise (e.g. 400_000 * 1.10 === 440000.00000000006 -> 440000). */
function ceilClean(value: number): number {
  const rounded = Math.round(value);
  return Math.abs(value - rounded) < 1e-9 ? rounded : Math.ceil(value);
}

/**
 * Log-space interpolation of `tip_floor` percentiles (SOL -> lamports) to avoid linear overshoot
 * across observed 600x heavy-tail bursts (`docs/research/galahad-jito-bundle-optimization`).
 */
export function interpolateTipFloorLamports(
  tipFloor: Pick<JitoTipFloor, 'p25Sol' | 'p50Sol' | 'p75Sol' | 'p95Sol' | 'p99Sol'>,
  percentile: number,
): number {
  if (!Number.isFinite(percentile) || percentile < 0.25 || percentile > 0.99) {
    throw new BusInputError('tipPercentile must be a finite number in [0.25, 0.99]');
  }
  const rawValues = [
    tipFloor.p25Sol,
    tipFloor.p50Sol,
    tipFloor.p75Sol,
    tipFloor.p95Sol,
    tipFloor.p99Sol,
  ].map(sol => {
    if (!Number.isFinite(sol) || sol < 0) throw new BusInputError('tipFloor percentiles must be finite and non-negative');
    return ceilClean(sol * LAMPORTS_PER_SOL);
  });

  // Enforce non-decreasing cumulative quantiles even if a noisy snapshot has minor inversions.
  const anchors: Array<[number, number]> = [
    [0.25, rawValues[0]],
    [0.50, Math.max(rawValues[0], rawValues[1])],
    [0.75, Math.max(rawValues[0], rawValues[1], rawValues[2])],
    [0.95, Math.max(rawValues[0], rawValues[1], rawValues[2], rawValues[3])],
    [0.99, Math.max(rawValues[0], rawValues[1], rawValues[2], rawValues[3], rawValues[4])],
  ];

  for (let i = 0; i < anchors.length; i++) {
    if (Math.abs(percentile - anchors[i][0]) < 1e-12) {
      return Math.max(JITO_MIN_TIP_LAMPORTS, anchors[i][1]);
    }
    if (i < anchors.length - 1 && percentile > anchors[i][0] && percentile < anchors[i + 1][0]) {
      const [q0, v0] = anchors[i];
      const [q1, v1] = anchors[i + 1];
      const t = (percentile - q0) / (q1 - q0);
      const interpolated = v0 > 0 && v1 > 0
        ? ceilClean(Math.exp(Math.log(v0) + t * (Math.log(v1) - Math.log(v0))))
        : ceilClean(v0 + t * (v1 - v0));
      return Math.max(JITO_MIN_TIP_LAMPORTS, interpolated);
    }
  }
  return Math.max(JITO_MIN_TIP_LAMPORTS, anchors[anchors.length - 1][1]);
}

export interface EvCappedFeePlanInput {
  unitsConsumed: number;
  expectedValueLamports: number;
  tipFloor: Pick<JitoTipFloor, 'p25Sol' | 'p50Sol' | 'p75Sol' | 'p95Sol' | 'p99Sol'> & Partial<Pick<JitoTipFloor, 'ema50Sol'>>;
  localPriorityFees: Pick<LocalPriorityFeeStats, 'p75MicroLamports' | 'nonZeroSlots'>;
  tightenFactor?: number;
  evCapRatio?: number;
  tipPercentile?: number;
  dualPathSwqos?: boolean;
  tipAccountIndex?: number;
  maxTipLamportsHardCap?: number;
  washClampEmaMult?: number;
  washClampFloorLamports?: number;
}

export interface EvCappedFeePlan {
  abortedByEvCap: boolean;
  abortReason?: string;
  naiveCuLimit: number;
  tightCuLimit: number;
  tightenFactor: number;
  rankBoostVsMax: number;
  priorityFeeSavingsPct: number;
  expectedValueLamports: number;
  evCapRatio: number;
  evCapLamports: number;
  tipPercentile: number;
  rawTipFloorLamports: number;
  tipFloorLamports: number;
  washClamped: boolean;
  washCeilingLamports: number | null;
  budgetLamports: number;
  jitoTipLamports: number;
  priorityFeeLamports: number;
  computeUnitPriceMicroLamports: number;
  baseFeeLamports: number;
  totalFeeLamports: number;
  tipPerCuEfficiency: number;
  dualPathSwqos: boolean;
  tipAccount: string;
}

function assertBusInput(condition: boolean, message: string): void {
  if (!condition) throw new BusInputError(message);
}

/**
 * Pure EV-capped Jito + SWQoS fee & CU tightening planner.
 *
 * Guarantees:
 *   1. `tightCu = clamp(ceil(unitsConsumed * tightenFactor) + 150, 5_000, 1_400_000)`
 *   2. Wash-proof `tip_floor` clamp when `ema50Sol > 0` (`<= max(washClampFloorLamports, ceil(ema50Sol * washClampEmaMult * 1e9))`)
 *   3. Aborts (`abortedByEvCap: true`) when `evCapRatio * expectedValueLamports < 1_000` (Jito min tip)
 *   4. Positive-surplus bound (Lean Thm 9): `priorityFeeLamports + jitoTipLamports <= evCapLamports`
 *   5. Dual-Path SWQoS 70/30 split when `dualPathSwqos = true`, pure Jito tip when `false`
 */
export function computeEvCappedFeePlan(input: EvCappedFeePlanInput): EvCappedFeePlan {
  const {
    unitsConsumed, expectedValueLamports, tipFloor, localPriorityFees,
    tightenFactor = DEFAULT_TIGHTEN_FACTOR, evCapRatio = DEFAULT_EV_CAP_RATIO,
    tipPercentile = DEFAULT_TIP_PERCENTILE, dualPathSwqos = true, tipAccountIndex,
    maxTipLamportsHardCap, washClampEmaMult = JITO_WASH_TIP_EMA_MULTIPLIER,
    washClampFloorLamports = JITO_WASH_TIP_MIN_CEILING_LAMPORTS,
  } = input;

  assertBusInput(Number.isFinite(unitsConsumed) && unitsConsumed > 0, 'unitsConsumed must be a positive finite number');
  assertBusInput(Number.isFinite(expectedValueLamports) && expectedValueLamports >= 0, 'expectedValueLamports must be a finite non-negative number');
  assertBusInput(Number.isFinite(tightenFactor) && tightenFactor >= 1.0 && tightenFactor <= 2.0, 'tightenFactor must be in [1.0, 2.0]');
  assertBusInput(Number.isFinite(evCapRatio) && evCapRatio > 0 && evCapRatio <= 1.0, 'evCapRatio must be in (0, 1.0]');
  assertBusInput(maxTipLamportsHardCap === undefined || (Number.isFinite(maxTipLamportsHardCap) && maxTipLamportsHardCap >= 0), 'maxTipLamportsHardCap must be a finite non-negative number');
  assertBusInput(Number.isFinite(washClampEmaMult) && washClampEmaMult > 0, 'washClampEmaMult must be a positive finite number');
  assertBusInput(Number.isFinite(washClampFloorLamports) && washClampFloorLamports >= JITO_MIN_TIP_LAMPORTS, `washClampFloorLamports must be a finite number >= ${JITO_MIN_TIP_LAMPORTS}`);
  assertBusInput(tipFloor.ema50Sol === undefined || (Number.isFinite(tipFloor.ema50Sol) && tipFloor.ema50Sol >= 0), 'tipFloor.ema50Sol must be a finite non-negative number');

  const tightCuLimit = Math.min(
    MAX_COMPUTE_UNIT_LIMIT,
    Math.max(MIN_TIGHT_COMPUTE_UNITS, ceilClean(unitsConsumed * tightenFactor) + COMPUTE_BUDGET_SAFETY_CU),
  );
  const rawTipFloorLamports = interpolateTipFloorLamports(tipFloor, tipPercentile);

  // Wash-proof tip_floor clamp (§6): bound interpolated p75/p95 against trailing ema50Sol
  // before applying Krishna §2.5 EV cap so self-tipped validator wash-bids cannot inflate fees.
  let washCeilingLamports: number | null = null;
  let tipFloorLamports = rawTipFloorLamports;
  let washClamped = false;
  if (tipFloor.ema50Sol !== undefined && tipFloor.ema50Sol > 0) {
    const emaCapLamports = ceilClean(tipFloor.ema50Sol * washClampEmaMult * LAMPORTS_PER_SOL);
    washCeilingLamports = Math.max(JITO_MIN_TIP_LAMPORTS, Math.floor(washClampFloorLamports), emaCapLamports);
    tipFloorLamports = Math.min(rawTipFloorLamports, washCeilingLamports);
    washClamped = tipFloorLamports < rawTipFloorLamports;
  }

  const tipAccount = selectTipAccount(tipAccountIndex);
  const rawEvBudget = evCapRatio * expectedValueLamports;
  const evCapLamports = Math.floor(rawEvBudget);

  const baseFeePlan = {
    naiveCuLimit: MAX_COMPUTE_UNIT_LIMIT, tightCuLimit, tightenFactor,
    rankBoostVsMax: MAX_COMPUTE_UNIT_LIMIT / tightCuLimit,
    priorityFeeSavingsPct: (1 - tightCuLimit / MAX_COMPUTE_UNIT_LIMIT) * 100,
    expectedValueLamports, evCapRatio, evCapLamports, tipPercentile,
    rawTipFloorLamports, tipFloorLamports, washClamped, washCeilingLamports,
    baseFeeLamports: BASE_TX_FEE_LAMPORTS, dualPathSwqos, tipAccount,
  };
  const abortedFeePlan = (abortReason: string): EvCappedFeePlan => ({
    ...baseFeePlan, abortedByEvCap: true, abortReason,
    budgetLamports: 0, jitoTipLamports: 0, priorityFeeLamports: 0,
    computeUnitPriceMicroLamports: 0, totalFeeLamports: 0, tipPerCuEfficiency: 0,
  });

  if (rawEvBudget < JITO_MIN_TIP_LAMPORTS || evCapLamports < JITO_MIN_TIP_LAMPORTS) {
    return abortedFeePlan(`EV-capped budget (${evCapLamports} lamports) is below Jito minimum tip (${JITO_MIN_TIP_LAMPORTS} lamports)`);
  }

  const hardCap = maxTipLamportsHardCap === undefined ? Infinity : Math.floor(maxTipLamportsHardCap);
  const budgetLamports = Math.min(evCapLamports, tipFloorLamports, hardCap);
  if (budgetLamports < JITO_MIN_TIP_LAMPORTS) {
    return abortedFeePlan(`Hard fee cap (${budgetLamports} lamports) is below Jito minimum tip (${JITO_MIN_TIP_LAMPORTS} lamports)`);
  }

  let priorityFeeLamports = 0;
  let jitoTipLamports = budgetLamports;
  let computeUnitPriceMicroLamports = 0;

  if (dualPathSwqos) {
    const localP75 = Number.isFinite(localPriorityFees.p75MicroLamports) && localPriorityFees.p75MicroLamports > 0
      ? localPriorityFees.p75MicroLamports : 0;
    // Cap at 70% per Jito docs AND preserve >= 1,000 lamports for Jito tip so priority + tip never exceeds budgetLamports.
    const maxPrioCap = Math.min(
      Math.floor(SWQOS_PRIORITY_FEE_SHARE_CAP * budgetLamports),
      Math.max(0, budgetLamports - JITO_MIN_TIP_LAMPORTS),
    );
    priorityFeeLamports = Math.min(ceilClean((tightCuLimit * localP75) / 1_000_000), maxPrioCap);
    jitoTipLamports = Math.max(JITO_MIN_TIP_LAMPORTS, budgetLamports - priorityFeeLamports);
    computeUnitPriceMicroLamports = Math.floor((priorityFeeLamports * 1_000_000) / tightCuLimit);
  }

  return {
    ...baseFeePlan, abortedByEvCap: false, budgetLamports, jitoTipLamports, priorityFeeLamports,
    computeUnitPriceMicroLamports, totalFeeLamports: BASE_TX_FEE_LAMPORTS + priorityFeeLamports + jitoTipLamports,
    tipPerCuEfficiency: jitoTipLamports / tightCuLimit,
  };
}

/**
 * HARD NO-ALT GUARD (`docs.jito.wtf/lowlatencytxnsend/` verbatim):
 * Throws `BusInputError` if ANY official Jito tip account appears inside any supplied Address Lookup Table.
 */
export function assertNoTipAccountsInAlts(lookupTables?: readonly AddressLookupTableAccount[]): void {
  if (!lookupTables || lookupTables.length === 0) return;
  for (const table of lookupTables) {
    if (TIP_ACCOUNT_SET.has(table.key.toBase58())) {
      throw new BusInputError('Jito tip account must never be used as an Address Lookup Table');
    }
    for (const address of table.state.addresses) {
      const base58 = address.toBase58();
      if (TIP_ACCOUNT_SET.has(base58)) {
        throw new BusInputError(
          `Jito tip account ${base58} must not appear in Address Lookup Table ${table.key.toBase58()}`,
        );
      }
    }
  }
}

/**
 * Purely clone an instruction with `jitodontfront...` appended as read-only, non-signer.
 * Rejects invalid Base58 (e.g., lowercase `l` trap) or non-`jitodontfront` prefixes.
 */
export function injectJitoDontFront(
  instruction: TransactionInstruction,
  dontFrontPubkey: string = JITO_DONT_FRONT_PUBKEY,
): TransactionInstruction {
  if (!dontFrontPubkey.startsWith('jitodontfront')) {
    throw new BusInputError('Anti-sandwich pubkey must start with literal prefix "jitodontfront"');
  }
  const markerKey = publicKey(dontFrontPubkey, 'jitodontfront pubkey');
  const existing = instruction.keys.find(meta => meta.pubkey.equals(markerKey));
  if (existing) {
    if (existing.isSigner || existing.isWritable) {
      throw new BusInputError('jitodontfront account meta must be read-only and non-signer');
    }
    return new TransactionInstruction({
      programId: instruction.programId,
      keys: instruction.keys.map(meta => ({ ...meta })),
      data: Buffer.from(instruction.data),
    });
  }
  return new TransactionInstruction({
    programId: instruction.programId,
    keys: [
      ...instruction.keys.map(meta => ({ ...meta })),
      { pubkey: markerKey, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(instruction.data),
  });
}

/** Build an in-tx Jito tip transfer instruction (must be embedded inside the execution tx, never standalone). */
export function createJitoTipInstruction(payer: PublicKey, tipAccount: string, lamports: number): TransactionInstruction {
  if (!TIP_ACCOUNT_SET.has(tipAccount)) {
    throw new BusInputError(`Tip account ${tipAccount} is not one of the 8 verified mainnet Jito tip accounts`);
  }
  if (!Number.isSafeInteger(lamports) || lamports < JITO_MIN_TIP_LAMPORTS) {
    throw new BusInputError(`Jito tip must be an integer >= ${JITO_MIN_TIP_LAMPORTS} lamports`);
  }
  return SystemProgram.transfer({
    fromPubkey: payer,
    toPubkey: new PublicKey(tipAccount),
    lamports,
  });
}

/** Validate Jito bundle constraints: 1..5 transactions, each <= 1,232 bytes, and optionally unsigned-only. */
export function validateBundleConstraints(
  transactions: readonly VersionedTransaction[],
  options: { requireUnsigned?: boolean } = {},
): { txCount: number; sizes: number[] } {
  const { requireUnsigned = true } = options;
  if (transactions.length < 1 || transactions.length > JITO_MAX_BUNDLE_TXS) {
    throw new BusInputError(`Jito bundle must contain between 1 and ${JITO_MAX_BUNDLE_TXS} transactions (got ${transactions.length})`);
  }
  const sizes: number[] = [];
  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    const bytes = tx.serialize();
    if (bytes.length > PACKET_BYTES) {
      throw new PacketSizeError(`Bundle tx[${i}] exceeds 1,232-byte packet limit (${bytes.length} bytes)`);
    }
    if (requireUnsigned && tx.signatures.some(sig => sig.some(byte => byte !== 0))) {
      throw new BusInputError(`Bundle tx[${i}] must remain unsigned in planning mode`);
    }
    sizes.push(bytes.length);
  }
  return { txCount: transactions.length, sizes };
}

export interface BuildOptimizedUnsignedTxOptions {
  payer: PublicKey;
  instructions: readonly TransactionInstruction[];
  computeUnits: number;
  computeUnitPriceMicroLamports?: number;
  tipAccount: string;
  jitoTipLamports: number;
  useJitoDontFront?: boolean;
  dontFrontPubkey?: string;
  anchorInstructionIndex?: number;
  blockhash?: string;
  lookupTables?: AddressLookupTableAccount[];
}

export interface BuiltOptimizedUnsignedTx {
  transaction: VersionedTransaction;
  txBytes: number;
  tipAccount: string;
  dontFrontInjected: boolean;
  dontFrontPubkey?: string;
  inTxTipEmbedded: boolean;
  altTipGuardPassed: true;
}

/**
 * Compile a single unsigned v0 transaction with:
 *   - HARD NO-ALT GUARD for all 8 Jito tip accounts
 *   - Tightened ComputeUnitLimit + optional SetComputeUnitPrice
 *   - `jitodontfront` read-only non-signer lock on the anchor execution instruction
 *   - Uncle-bandit-safe in-tx Jito tip transfer embedded as the final instruction
 *   - Hard 1,232-byte packet limit enforcement
 */
export function buildOptimizedUnsignedTx(options: BuildOptimizedUnsignedTxOptions): BuiltOptimizedUnsignedTx {
  const {
    payer,
    instructions,
    computeUnits,
    computeUnitPriceMicroLamports = 0,
    tipAccount,
    jitoTipLamports,
    useJitoDontFront = true,
    dontFrontPubkey = JITO_DONT_FRONT_PUBKEY,
    anchorInstructionIndex = 0,
    blockhash,
    lookupTables,
  } = options;

  if (!PublicKey.isOnCurve(payer) || payer.equals(PublicKey.default)) {
    throw new BusInputError('Payer must be an on-curve wallet public key');
  }
  if (instructions.length === 0) {
    throw new BusInputError('At least one execution instruction is required (standalone tip txs are forbidden)');
  }
  assertNoTipAccountsInAlts(lookupTables);

  if (!Number.isInteger(anchorInstructionIndex) || anchorInstructionIndex < 0 || anchorInstructionIndex >= instructions.length) {
    throw new BusInputError('anchorInstructionIndex is out of range');
  }

  const finalInstructions = instructions.map((ix, idx) =>
    useJitoDontFront && idx === anchorInstructionIndex ? injectJitoDontFront(ix, dontFrontPubkey) : ix,
  );

  // Uncle-bandit mitigation: always embed the Jito tip inside the final execution transaction, never standalone.
  const tipIx = createJitoTipInstruction(payer, tipAccount, jitoTipLamports);
  finalInstructions.push(tipIx);

  const transaction = compileUnsigned({
    payer,
    blockhash,
    lookupTables,
    computeUnits,
    computeUnitPriceMicroLamports,
    instructions: finalInstructions,
  });
  const { sizes } = validateBundleConstraints([transaction], { requireUnsigned: true });

  return {
    transaction,
    txBytes: sizes[0],
    tipAccount,
    dontFrontInjected: useJitoDontFront,
    dontFrontPubkey: useJitoDontFront ? dontFrontPubkey : undefined,
    inTxTipEmbedded: true,
    altTipGuardPassed: true,
  };
}

export interface PlanJitoBundleOptions {
  payer: PublicKey;
  instructions: readonly TransactionInstruction[];
  setupTransactions?: readonly VersionedTransaction[];
  anchorInstructionIndex?: number;
  writableAccounts: readonly string[];
  lookupTables?: AddressLookupTableAccount[];
  blockhash?: string;
  atasToCreate?: string[];
  expectedValueLamports: number;
  evCapRatio?: number;
  tipPercentile?: number;
  tightenFactor?: number;
  dualPathSwqos?: boolean;
  useJitoDontFront?: boolean;
  dontFrontPubkey?: string;
  tipAccountIndex?: number;
  maxTipLamportsHardCap?: number;
  verifyPass2?: boolean;
  prefetchedTipFloor?: JitoTipFloor;
  prefetchedPriorityFees?: LocalPriorityFeeStats;
}

type BundlePlanContext = Pick<JitoBundlePlanResult, 'bundleTxCount' | 'atasToCreate' | 'tipFloor' | 'localPriorityFees'>;
type BundlePlanOutcome = Pick<JitoBundlePlanResult, 'ok' | 'abortedByEvCap' | 'logs'>
  & Partial<Pick<JitoBundlePlanResult, 'abortReason' | 'pass1UnitsConsumed' | 'serializedBase64' | 'setupTransactionsBase64' | 'pass2Simulation' | 'error'>>;

function buildBundlePlanResult(
  feePlan: EvCappedFeePlan,
  context: BundlePlanContext,
  outcome: BundlePlanOutcome,
  built?: BuiltOptimizedUnsignedTx,
): JitoBundlePlanResult {
  const {
    naiveCuLimit, tightCuLimit, tightenFactor, rankBoostVsMax, priorityFeeSavingsPct,
    expectedValueLamports, evCapRatio, tipPercentile, budgetLamports, jitoTipLamports,
    priorityFeeLamports, computeUnitPriceMicroLamports, baseFeeLamports, totalFeeLamports,
    tipPerCuEfficiency, dualPathSwqos, tipAccount,
  } = feePlan;
  return {
    broadcastDisabled: true, cluster: 'mainnet-beta', altTipGuardPassed: true, maxPacketBytes: PACKET_BYTES,
    naiveCuLimit, tightCuLimit, tightenFactor, rankBoostVsMax, priorityFeeSavingsPct,
    expectedValueLamports, evCapRatio, tipPercentile, budgetLamports, jitoTipLamports,
    priorityFeeLamports, computeUnitPriceMicroLamports, baseFeeLamports, totalFeeLamports,
    tipPerCuEfficiency, dualPathSwqos, tipAccount,
    dontFrontInjected: built ? built.dontFrontInjected : false,
    inTxTipEmbedded: Boolean(built),
    ...(built ? { dontFrontPubkey: built.dontFrontPubkey, txBytes: built.txBytes } : {}),
    ...context,
    ...outcome,
  };
}

/**
 * Full 2-pass CU-tightened, `jitodontfront`-protected, EV-capped unsigned Jito bundle planner.
 *
 * Pass 1: Simulates the exact execution payload + `jitodontfront` + `SetComputeUnitPrice(1)` +
 *         in-tx `1,000`-lamport placeholder tip at `1,400,000` CU to measure real `unitsConsumed`.
 * Pass 2: Rebuilds with tightened CU (`ceil(units * tightenFactor) + 150`), EV-capped Jito tip,
 *         and Dual-Path SWQoS priority fee, verifying packet limits (`<= 1,232B`, `<= 5` txs) and
 *         running a verification `simulateTransaction` on mainnet. Strictly broadcast-disabled!
 */
export async function planJitoBundle(
  rpc: SolanaRpc,
  options: PlanJitoBundleOptions,
  fetcher: typeof fetch = fetch,
): Promise<JitoBundlePlanResult> {
  const {
    payer,
    instructions,
    setupTransactions = [],
    anchorInstructionIndex = 0,
    writableAccounts,
    lookupTables,
    blockhash,
    atasToCreate = [],
    expectedValueLamports,
    evCapRatio = DEFAULT_EV_CAP_RATIO,
    tipPercentile = DEFAULT_TIP_PERCENTILE,
    tightenFactor = DEFAULT_TIGHTEN_FACTOR,
    dualPathSwqos = true,
    useJitoDontFront = true,
    dontFrontPubkey = JITO_DONT_FRONT_PUBKEY,
    tipAccountIndex,
    maxTipLamportsHardCap,
    verifyPass2 = true,
  } = options;

  if (!PublicKey.isOnCurve(payer) || payer.equals(PublicKey.default)) {
    throw new BusInputError('Payer must be an on-curve wallet public key');
  }
  if (instructions.length === 0) {
    throw new BusInputError('At least one execution instruction is required');
  }
  assertNoTipAccountsInAlts(lookupTables);

  const bundleTxCount = setupTransactions.length + 1;
  if (bundleTxCount > JITO_MAX_BUNDLE_TXS) {
    throw new BusInputError(`Bundle would require ${bundleTxCount} transactions (max ${JITO_MAX_BUNDLE_TXS})`);
  }
  if (setupTransactions.length > 0) {
    validateBundleConstraints(setupTransactions, { requireUnsigned: true });
  }

  const [tipFloor, localPriorityFees] = await Promise.all([
    options.prefetchedTipFloor ? Promise.resolve(options.prefetchedTipFloor) : fetchJitoTipFloor(fetcher),
    options.prefetchedPriorityFees ? Promise.resolve(options.prefetchedPriorityFees) : fetchLocalPriorityFees(rpc, writableAccounts),
  ]);
  const bundleContext = { bundleTxCount, atasToCreate, tipFloor, localPriorityFees };

  // Pre-validate EV cap before wasting RPC simulation calls if opportunity cannot clear Jito's 1,000-lamport reserve.
  const preCheck = computeEvCappedFeePlan({
    unitsConsumed: MAX_COMPUTE_UNIT_LIMIT,
    expectedValueLamports,
    tipFloor,
    localPriorityFees,
    tightenFactor,
    evCapRatio,
    tipPercentile,
    dualPathSwqos,
    tipAccountIndex,
    maxTipLamportsHardCap,
  });

  const resolvedTipIndex = tipAccountIndex ?? JITO_MAINNET_TIP_ACCOUNTS.indexOf(
    preCheck.tipAccount as typeof JITO_MAINNET_TIP_ACCOUNTS[number],
  );

  if (preCheck.abortedByEvCap) {
    return buildBundlePlanResult(preCheck, bundleContext, {
      ok: false, abortedByEvCap: true, abortReason: preCheck.abortReason, error: preCheck.abortReason,
      logs: [`Aborted by EV cap: ${preCheck.abortReason ?? 'EV below Jito 1,000-lamport reserve'}`],
    });
  }

  // Pass 1: probe simulation with 1.4M CU, SetComputeUnitPrice(1), jitodontfront, and 1,000-lamport in-tx tip.
  const pass1Built = buildOptimizedUnsignedTx({
    payer, instructions, computeUnits: MAX_COMPUTE_UNIT_LIMIT, computeUnitPriceMicroLamports: 1,
    tipAccount: preCheck.tipAccount, jitoTipLamports: JITO_MIN_TIP_LAMPORTS,
    useJitoDontFront, dontFrontPubkey, anchorInstructionIndex, blockhash, lookupTables,
  });

  const pass1Sim = await simulateUnsigned(rpc, pass1Built.transaction, atasToCreate);
  if (!pass1Sim.ok || !pass1Sim.unitsConsumed || pass1Sim.unitsConsumed <= 0) {
    return buildBundlePlanResult(preCheck, bundleContext, {
      ok: false, abortedByEvCap: false, pass1UnitsConsumed: pass1Sim.unitsConsumed,
      logs: pass1Sim.logs, error: pass1Sim.error ?? 'Pass 1 probe simulation failed',
    }, pass1Built);
  }

  // Pass 2: compute tightened CU & exact EV-capped Jito + SWQoS split using measured unitsConsumed.
  const feePlan = computeEvCappedFeePlan({
    unitsConsumed: pass1Sim.unitsConsumed, expectedValueLamports, tipFloor, localPriorityFees,
    tightenFactor, evCapRatio, tipPercentile, dualPathSwqos, tipAccountIndex: resolvedTipIndex, maxTipLamportsHardCap,
  });

  const pass2Built = buildOptimizedUnsignedTx({
    payer, instructions, computeUnits: feePlan.tightCuLimit, computeUnitPriceMicroLamports: feePlan.computeUnitPriceMicroLamports,
    tipAccount: feePlan.tipAccount, jitoTipLamports: feePlan.jitoTipLamports,
    useJitoDontFront, dontFrontPubkey, anchorInstructionIndex, blockhash, lookupTables,
  });

  validateBundleConstraints([...setupTransactions, pass2Built.transaction], { requireUnsigned: true });
  const serializedBase64 = Buffer.from(pass2Built.transaction.serialize()).toString('base64');
  const setupTransactionsBase64 = setupTransactions.length > 0
    ? setupTransactions.map(tx => Buffer.from(tx.serialize()).toString('base64'))
    : undefined;

  const pass2Sim = verifyPass2 ? await simulateUnsigned(rpc, pass2Built.transaction, atasToCreate) : undefined;

  return buildBundlePlanResult(feePlan, bundleContext, {
    ok: pass2Sim ? pass2Sim.ok : true,
    abortedByEvCap: false,
    pass1UnitsConsumed: pass1Sim.unitsConsumed,
    serializedBase64,
    ...(setupTransactionsBase64 ? { setupTransactionsBase64 } : {}),
    ...(pass2Sim ? { pass2Simulation: pass2Sim } : {}),
    logs: pass2Sim ? pass2Sim.logs : pass1Sim.logs,
    ...(pass2Sim && !pass2Sim.ok ? { error: pass2Sim.error ?? 'Pass 2 tightened simulation failed' } : {}),
  }, pass2Built);
}

export const jitoPlanRequestSchema = z.strictObject({
  kind: z.literal('predictSwap'),
  payer: z.string(),
  leg: predictLegSchema,
  lookupTables: z.array(z.string()).max(4).optional(),
  expectedValueLamports: z.number().finite().nonnegative(),
  evCapRatio: z.number().finite().gt(0).lte(1).optional(),
  tipPercentile: z.number().finite().gte(0.25).lte(0.99).optional(),
  tightenFactor: z.number().finite().gte(1.0).lte(2.0).optional(),
  dualPathSwqos: z.boolean().optional(),
  useJitoDontFront: z.boolean().optional(),
  tipAccountIndex: z.number().int().min(0).max(JITO_MAINNET_TIP_ACCOUNTS.length - 1).optional(),
  maxTipLamportsHardCap: z.number().finite().nonnegative().optional(),
});

/**
 * Prepare and execute 2-pass CU-tightened Jito bundle planning for a live `$PREDICT` swap.
 * Strictly read-only + `simulateTransaction` only (`broadcastDisabled: true`).
 */
export async function planPredictJitoBundle(
  rpc: SolanaRpc,
  input: z.infer<typeof jitoPlanRequestSchema>,
  fetcher: typeof fetch = fetch,
): Promise<JitoBundlePlanResult> {
  const prepared = await preparePredictExecution(rpc, {
    kind: 'predictSwap',
    payer: input.payer,
    leg: input.leg,
    lookupTables: input.lookupTables,
  });

  // Enforce hard NO-ALT guard immediately after loading lookup tables.
  assertNoTipAccountsInAlts(prepared.lookupTables);

  const combinedInstructions = [...prepared.creates, ...prepared.instructions];
  const anchorInstructionIndex = prepared.creates.length;

  return planJitoBundle(
    rpc,
    {
      payer: prepared.payer,
      instructions: combinedInstructions,
      anchorInstructionIndex,
      writableAccounts: prepared.writableAccounts,
      lookupTables: prepared.lookupTables,
      blockhash: prepared.blockhash,
      atasToCreate: prepared.atasToCreate,
      expectedValueLamports: input.expectedValueLamports,
      evCapRatio: input.evCapRatio,
      tipPercentile: input.tipPercentile,
      tightenFactor: input.tightenFactor,
      dualPathSwqos: input.dualPathSwqos,
      useJitoDontFront: input.useJitoDontFront,
      tipAccountIndex: input.tipAccountIndex,
      maxTipLamportsHardCap: input.maxTipLamportsHardCap,
    },
    fetcher,
  );
}

/** Collect live Jito `tip_floor` + Phoenix Global Config priority-fee telemetry snapshot. */
export async function fetchJitoTelemetrySnapshot(
  rpc: SolanaRpc,
  fetcher: typeof fetch = fetch,
): Promise<JitoTelemetrySnapshot> {
  const [tipFloor, phoenixPriorityFees] = await Promise.all([
    fetchJitoTipFloor(fetcher),
    fetchLocalPriorityFees(rpc, [PHOENIX_GLOBAL_CONFIGURATION_ID.toBase58()]),
  ]);
  const details = [tipFloor.detail, phoenixPriorityFees.detail].filter(Boolean);
  return {
    tipFloor,
    tipAccounts: JITO_MAINNET_TIP_ACCOUNTS,
    dontFrontPubkey: JITO_DONT_FRONT_PUBKEY,
    regions: { ...JITO_BLOCK_ENGINE_REGIONS },
    phoenixPriorityFees,
    health: {
      tipFloor: tipFloor.status,
      priorityFees: phoenixPriorityFees.status,
      timestampMs: Date.now(),
      ...(details.length > 0 ? { detail: details.join('; ') } : {}),
    },
  };
}
