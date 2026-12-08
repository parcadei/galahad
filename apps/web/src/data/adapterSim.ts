/** Transaction simulation, Lean receipt loading, finalized-fill lookup, and Jito bundle planning via solana-bus. */
import type {
  JitoBundlePlanRequest,
  JitoBundlePlanResult,
  JitoTelemetrySnapshot,
  LeanAuditReceipt,
  TxSimulationResult,
  VenueSource,
} from '@galahad/shared-types';
import {
  isBase58,
  isFinalizedFillLookupResult,
  isLeanReceipt,
  parseJitoBundlePlan,
  parseJitoTelemetry,
  parseTxResult,
  parseU64,
  record,
  text,
  type FinalizedFillLookupResult,
} from './adapterParsers';

const configuredApiBase = import.meta.env.VITE_GALAHAD_API_URL as string | undefined;
const isLocalHost = typeof window !== 'undefined'
  && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')
  && window.location.port !== ''
  && window.location.port !== '8790';

export const API_BASE = configuredApiBase !== undefined
  ? configuredApiBase.replace(/\/$/, '')
  : isLocalHost
    ? 'http://127.0.0.1:8790'
    : '';

/** Public mainnet account used only for unsigned RPC simulation in the verified bus tests. */
export const PUBLIC_SIMULATION_PAYER = 'GGdfm851W5PBvW82D3ga4CyeeJGViRsnCEZXtMFB3i8N';
export const LOCAL_PREVIEW_NOTICE = 'Local estimate — open Advanced / Inspect Tx to run a live Solana mainnet simulation';
const PUBLIC_PROBE_NOTICE = 'Unsigned $0.01 USDC mainnet route probe (public payer) — connect a funded wallet to simulate your full stake.';
const PARTIAL_SHIELD_NOTICE = 'Crash Shield leg verified live on Solana mainnet RPC · Phoenix perp margin requires a connected wallet.';
const JSON_HEADERS = { 'content-type': 'application/json' };

async function readErrorDetail(res: Response): Promise<string> {
  try {
    const body = record(await res.json());
    return body && text(body.error) ? body.error : '';
  } catch {
    return '';
  }
}

export async function getJson<T>(url: string, init?: RequestInit, timeoutMs = 1_500): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      // solana-bus rejects bad requests (HTTP 400) with `{ error }`; surface that reason, not just the status line.
      const detail = await readErrorDetail(res);
      throw new Error(detail ? `${res.status} · ${detail}` : `${res.status} ${res.statusText}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface TxLeg {
  venue: VenueSource;
  program: 'predict_pm_amm' | 'phoenix_rise' | 'lp' | 'external';
  market: string;
  side: string;
  qty: number;
  price: number;
  notionalUsd: number;
  mint?: string;
  poolAddress?: string;
}

export interface TxIntent {
  label: string;
  owner: string;
  legs: TxLeg[];
  slippageBps: number;
}

/** Exact bus contract for a walletless, unsigned PREDICT swap preview. */
export interface WalletlessPredictSwap {
  kind: 'predictSwap';
  payer: string;
  leg: {
    market: string;
    direction: 'usdcToYes' | 'usdcToNo' | 'yesToUsdc' | 'noToUsdc' | 'yesToNo' | 'noToYes';
    amountIn: string | number;
    minOutput: string | number;
  };
  lookupTables?: string[];
  computeUnits?: number;
}

export interface SimulationOutcome {
  result: TxSimulationResult;
  source: 'rpc' | 'local-preview';
  reason?: string;
}

export interface LeanReceiptLoad {
  receipt: LeanAuditReceipt | null;
  source: 'api' | 'bundled' | 'unavailable';
  url?: string;
}

export type JitoBundlePlanOutcome =
  | { ok: true; plan: JitoBundlePlanResult }
  | { ok: false; error: string };

type SimulatePayload =
  | WalletlessPredictSwap
  | { kind: 'rangeWeld'; payer: string; yesLow: WalletlessPredictSwap['leg']; noHigh: WalletlessPredictSwap['leg'] }
  | { kind: 'phoenixReduceOnlyIoc'; payer: string; symbol: 'SOL-PERP'; side: 'buy' | 'sell'; baseUnits: number; priceLimitUsd: number };

const CU: Record<TxLeg['program'], number> = { predict_pm_amm: 61_400, phoenix_rise: 38_900, lp: 72_300, external: 0 };

/** Slippage-adjusted reduce-only IOC limit: a sell may fill down to level·(1 − s), a buy up to level·(1 + s). */
export function iocLimitPrice(side: 'REDUCE SELL IOC' | 'REDUCE BUY IOC', worstLevel: number, slippageBps: number) {
  const s = Math.max(0, slippageBps) / 1e4;
  return side === 'REDUCE SELL IOC' ? worstLevel * (1 - s) : worstLevel * (1 + s);
}

export function localPreview(intent: TxIntent, reason: string): SimulationOutcome {
  const onchain = intent.legs.filter((l) => l.program !== 'external');
  const atas = Array.from(new Set(onchain.flatMap((l) => (l.mint ? [l.mint] : []))));
  const units = 450 + onchain.reduce((a, l) => a + CU[l.program], 0) + atas.length * 24_100;
  const logs = [
    LOCAL_PREVIEW_NOTICE,
    `Estimate context: ${reason}`,
    'Program ComputeBudget111111111111111111111111111111 invoke [1]',
    `Program log: SetComputeUnitLimit ${Math.ceil(units * 1.15)}`,
    ...atas.map((m) => `Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL invoke [1] · create ATA for ${m.slice(0, 6)}…`),
    ...onchain.flatMap((l) => [
      `Program ${l.program === 'phoenix_rise' ? 'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY' : 'PREDiCTpmAMM1111111111111111111111111111111'} invoke [1]`,
      `Program log: ${l.side} ${l.qty.toFixed(2)} ${l.market} @ ${l.price.toFixed(4)} (notional $${l.notionalUsd.toFixed(2)})`,
    ]),
    `Program log: atomic bundle "${intent.label}" — all legs or none`,
    `Program consumed ${units} compute units (estimate)`,
  ];
  return {
    source: 'local-preview',
    reason,
    result: {
      ok: false,
      cluster: 'mainnet-beta',
      unitsConsumed: units,
      estimatedFeeLamports: 5_000 + Math.ceil(units * 1.15 * 0.05),
      atasToCreate: atas,
      logs,
      error: LOCAL_PREVIEW_NOTICE,
    },
  };
}

/** Shared base58 payer + u64 base-unit validator for walletless $PREDICT swap and Jito plan requests. */
function validatePredictLeg(payer: string, leg: { amountIn: string | number; minOutput: string | number }):
  | { ok: true; amountIn: string; minOutput: string }
  | { ok: false; error: string } {
  if (!isBase58(payer)) return { ok: false, error: 'Invalid simulation payer' };
  const amountIn = parseU64(String(leg.amountIn));
  const minOutput = parseU64(String(leg.minOutput));
  if (amountIn === null || minOutput === null) {
    return { ok: false, error: 'Amount in and minimum output must be integer token base units in [1, 2^64 − 1]' };
  }
  return { ok: true, amountIn: amountIn.toString(), minOutput: minOutput.toString() };
}

function buildPredictSwapLeg(leg: TxLeg, direction: 'usdcToYes' | 'usdcToNo', isRealWallet: boolean): WalletlessPredictSwap['leg'] {
  const amountIn = isRealWallet && Number.isFinite(leg.notionalUsd)
    ? String(Math.max(1, Math.round(leg.notionalUsd * 1e6)))
    : '10000';
  return { market: leg.poolAddress!, direction, amountIn, minOutput: '1' };
}

const postJson = <T>(path: string, body: unknown, timeoutMs: number) =>
  getJson<T>(`${API_BASE}${path}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }, timeoutMs);

async function simulateRequest(request: SimulatePayload): Promise<SimulationOutcome> {
  try {
    const result = parseTxResult(await postJson<unknown>('/api/tx/simulate', request, 8_000));
    if (!result) throw new Error('solana-bus returned an invalid simulation result');
    return { result, source: 'rpc' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'solana-bus unreachable';
    return { source: 'local-preview', reason, result: { ok: false, cluster: 'mainnet-beta', logs: [], atasToCreate: [], error: reason } };
  }
}

async function simulateWithProbeNotice(request: SimulatePayload, isRealWallet: boolean): Promise<SimulationOutcome> {
  const outcome = await simulateRequest(request);
  return !isRealWallet && outcome.source === 'rpc' ? { ...outcome, reason: PUBLIC_PROBE_NOTICE } : outcome;
}

type LivePayloadPlan =
  | { request: SimulatePayload; partialShieldCheck?: boolean }
  | { previewReason: string };

function buildLivePayload(intent: TxIntent, isRealWallet: boolean): LivePayloadPlan {
  const [leg, leg1] = intent.legs;
  const payer = isRealWallet ? intent.owner : PUBLIC_SIMULATION_PAYER;
  if (intent.legs.length === 1 && leg.program === 'phoenix_rise' && leg.market === 'SOL-PERP'
    && (leg.side === 'REDUCE SELL IOC' || leg.side === 'REDUCE BUY IOC')) {
    if (!isRealWallet) return { previewReason: 'Phoenix IOC simulation requires the owner of a funded Phoenix trader account.' };
    // The staged leg price is the worst book level touched; the ticket's slippage control moves the posted limit.
    return {
      request: {
        kind: 'phoenixReduceOnlyIoc',
        payer: intent.owner,
        symbol: leg.market,
        side: leg.side === 'REDUCE SELL IOC' ? 'sell' : 'buy',
        baseUnits: leg.qty,
        priceLimitUsd: iocLimitPrice(leg.side, leg.price, intent.slippageBps),
      },
    };
  }
  if (intent.legs.length === 1 && leg.program === 'predict_pm_amm' && leg.poolAddress && (leg.side === 'BUY YES' || leg.side === 'BUY NO')) {
    return {
      request: { kind: 'predictSwap', payer, leg: buildPredictSwapLeg(leg, leg.side === 'BUY YES' ? 'usdcToYes' : 'usdcToNo', isRealWallet) },
    };
  }
  if (intent.legs.length === 2 && leg.program === 'phoenix_rise' && leg1.program === 'predict_pm_amm'
    && leg1.poolAddress && (leg1.side === 'BUY NO' || leg1.side === 'BUY YES')) {
    return {
      request: {
        kind: 'predictSwap',
        payer,
        leg: buildPredictSwapLeg(leg1, leg1.side === 'BUY YES' ? 'usdcToYes' : 'usdcToNo', isRealWallet),
      },
      partialShieldCheck: true,
    };
  }
  if (intent.legs.length === 2 && leg.program === 'predict_pm_amm' && leg1.program === 'predict_pm_amm'
    && leg.poolAddress && leg1.poolAddress && leg.poolAddress !== leg1.poolAddress
    && leg.side === 'BUY YES' && leg1.side === 'BUY NO') {
    return {
      request: {
        kind: 'rangeWeld',
        payer,
        yesLow: buildPredictSwapLeg(leg, 'usdcToYes', isRealWallet),
        noHigh: buildPredictSwapLeg(leg1, 'usdcToNo', isRealWallet),
      },
    };
  }
  return { previewReason: 'Scenario bundle; no live transaction was built.' };
}

export async function simulateTx(intent: TxIntent): Promise<SimulationOutcome> {
  const isRealWallet = intent.owner !== 'unconnected' && !intent.owner.startsWith('DemoTrader');
  const plan = buildLivePayload(intent, isRealWallet);
  if ('previewReason' in plan) return localPreview(intent, plan.previewReason);
  if (plan.partialShieldCheck) {
    const outcome = await simulateRequest(plan.request);
    return outcome.source === 'rpc' ? { ...outcome, reason: PARTIAL_SHIELD_NOTICE } : outcome;
  }
  return plan.request.kind === 'phoenixReduceOnlyIoc'
    ? simulateRequest(plan.request)
    : simulateWithProbeNotice(plan.request, isRealWallet);
}

/** Simulate exactly the selected on-chain PREDICT pool; never rewrites it as a demo bundle. */
export async function simulateWalletlessPredictSwap(request: WalletlessPredictSwap): Promise<SimulationOutcome> {
  const checked = validatePredictLeg(request.payer, request.leg);
  if (!checked.ok) {
    return {
      source: 'local-preview',
      reason: checked.error,
      result: {
        ok: false,
        cluster: 'mainnet-beta',
        atasToCreate: [],
        logs: ['WALLETLESS UNSIGNED PREVIEW — no wallet signature or transaction was produced.'],
        error: checked.error,
      },
    };
  }
  return simulateRequest({ ...request, leg: { ...request.leg, amountIn: checked.amountIn, minOutput: checked.minOutput } });
}

export async function loadLeanReceipt(): Promise<LeanReceiptLoad> {
  const candidates: Array<[LeanReceiptLoad['source'], string]> = [
    ['api', `${API_BASE}/api/lean-receipt`],
    ['bundled', `${import.meta.env.BASE_URL}lean_audit_receipt.json`],
  ];
  for (const [source, url] of candidates) {
    try {
      const receipt = await getJson<unknown>(url, undefined, 1_500);
      if (isLeanReceipt(receipt)) return { receipt, source, url };
    } catch {
      /* try the next source */
    }
  }
  return { receipt: null, source: 'unavailable' };
}

export async function lookupFinalizedFill(input: {
  owner: string;
  symbol: 'SOL-PERP' | 'BTC-PERP';
  side: 'buy' | 'sell';
  signature: string;
  requestedBaseLots?: string;
}): Promise<FinalizedFillLookupResult> {
  const query = new URLSearchParams({ owner: input.owner, symbol: input.symbol, side: input.side, signature: input.signature });
  if (input.requestedBaseLots) query.set('requestedBaseLots', input.requestedBaseLots);
  const result = await getJson<unknown>(`${API_BASE}/api/phoenix/finalized-fill?${query.toString()}`, undefined, 8_000);
  if (!isFinalizedFillLookupResult(result)) throw new Error('Invalid finalized fill response');
  if (result.status === 'finalized' && (result.owner !== input.owner || result.signature !== input.signature
    || result.symbol !== input.symbol || result.side !== input.side || !result.slot || result.slot < 1)) {
    throw new Error('Finalized fill does not match the requested transaction');
  }
  return result;
}

/** Lazily read live Jito tip floor + Phoenix priority fees from solana-bus. Returns null when bus is offline. */
export async function fetchJitoTelemetry(): Promise<JitoTelemetrySnapshot | null> {
  try {
    return parseJitoTelemetry(await getJson<unknown>(`${API_BASE}/api/jito/telemetry`, undefined, 4_000));
  } catch {
    return null;
  }
}

/** Run a walletless 2-pass CU-tightened Jito bundle plan against live mainnet via solana-bus (never broadcasts). */
export async function planWalletlessPredictJitoBundle(request: JitoBundlePlanRequest): Promise<JitoBundlePlanOutcome> {
  const checked = validatePredictLeg(request.payer, request.leg);
  if (!checked.ok) return checked;
  if (!Number.isFinite(request.expectedValueLamports) || request.expectedValueLamports < 0) {
    return { ok: false, error: 'Expected value lamports must be finite and non-negative' };
  }
  try {
    const plan = parseJitoBundlePlan(
      await postJson<unknown>('/api/tx/jito-plan', { ...request, leg: { ...request.leg, amountIn: checked.amountIn, minOutput: checked.minOutput } }, 12_000),
    );
    return plan ? { ok: true, plan } : { ok: false, error: 'solana-bus returned an invalid Jito bundle plan payload' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'solana-bus unreachable' };
  }
}
