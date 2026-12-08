import {
  ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction,
  type AddressLookupTableAccount, type TransactionInstruction,
} from '@solana/web3.js';
import { z } from 'zod';
import type { FeedHealth, TxSimulationResult, VenueSource } from '../../shared-types/index.js';

export const MAINNET_RPC = 'https://api.mainnet-beta.solana.com';
export const PACKET_BYTES = 1232;
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const COMMITMENT = { commitment: 'confirmed' };

export type FeedResult<T> = { data: T; health: FeedHealth };

export class BusInputError extends Error {}
export class PacketSizeError extends BusInputError {}
export class AccountDecodeError extends Error {}

export class RpcError extends Error {
  constructor(
    readonly method: string,
    message: string,
    readonly retryable = false,
    readonly code?: number,
    readonly data?: unknown,
    readonly retryAfterMs = 0,
  ) {
    super(message);
  }
}

const slotSchema = z.number().int().nonnegative();
const contextSchema = z.object({ slot: slotSchema });
const rpcAccount = z.object({
  data: z.tuple([z.base64(), z.literal('base64')]),
  owner: z.string(),
  executable: z.boolean(),
  lamports: z.number().nonnegative(),
});
export type RpcAccount = z.infer<typeof rpcAccount>;

const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional(),
});
const multipleResponse = z.object({ context: contextSchema, value: z.array(rpcAccount.nullable()) });
const programResponse = z.object({
  context: contextSchema,
  value: z.array(z.object({ pubkey: z.string(), account: rpcAccount })),
});
const simulationResponse = z.object({
  context: contextSchema,
  value: z.object({
    err: z.json(),
    logs: z.array(z.string()).nullable(),
    unitsConsumed: slotSchema.nullish(),
    fee: slotSchema.nullish(),
  }),
});
const prioritizationFeeResponse = z.array(z.object({
  slot: slotSchema,
  prioritizationFee: z.number().int().nonnegative(),
}));
export type PrioritizationFeeEntry = z.infer<typeof prioritizationFeeResponse>[number];

type ReadMethod =
  | 'getSlot'
  | 'getLatestBlockhash'
  | 'getMultipleAccounts'
  | 'getProgramAccounts'
  | 'getTransaction'
  | 'getRecentPrioritizationFees';
type RpcMethod = ReadMethod | 'getGenesisHash' | 'simulateTransaction';
type RpcOptions = {
  url?: string;
  fallbacks?: readonly string[];
  timeoutMs?: number;
  fetcher?: typeof fetch;
  logger?: (entry: { event: 'rpc_failure'; method: RpcMethod; endpoint: number; attempt: number; code?: number }) => void;
};

export function accountData(account: RpcAccount): Buffer {
  return Buffer.from(account.data[0], 'base64');
}

export function errorDetail(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return 'request timed out';
  if (error instanceof TypeError && error.cause instanceof Error) return `${error.message}: ${error.cause.message}`;
  return error instanceof Error ? error.message : String(error);
}

export async function measuredFeed<T>(
  source: VenueSource, fallback: T, load: () => Promise<{ data: T; slot?: number }>,
): Promise<FeedResult<T>> {
  const start = Date.now();
  try {
    const { data, slot } = await load();
    return { data, health: { source, status: 'fresh', slot, timestampMs: Date.now(), latencyMs: Date.now() - start } };
  } catch (error) {
    return { data: fallback, health: { source, status: 'unavailable', timestampMs: Date.now(), latencyMs: Date.now() - start, detail: errorDetail(error) } };
  }
}

export function publicKey(value: string, field = 'public key'): PublicKey {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) throw new BusInputError(`Invalid ${field}`);
  try {
    return new PublicKey(value);
  } catch {
    throw new BusInputError(`Invalid ${field}`);
  }
}

export function rawAmount(value: unknown, bits: 64 | 128, field: string): bigint {
  const parsed = typeof value === 'bigint' ? value
    : typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value)
    : typeof value === 'string' && /^[1-9]\d{0,38}$/.test(value) ? BigInt(value)
    : 0n;
  if (parsed <= 0n || parsed >= (1n << BigInt(bits))) {
    throw new BusInputError(`${field} must be a positive u${bits} integer`);
  }
  return parsed;
}

export type UnsignedOptions = {
  payer: PublicKey;
  blockhash?: string;
  lookupTables?: AddressLookupTableAccount[];
  computeUnits?: number;
  computeUnitPriceMicroLamports?: number;
};

export function compileUnsigned(
  options: UnsignedOptions & { instructions: TransactionInstruction[] },
): VersionedTransaction {
  const {
    payer,
    blockhash = PublicKey.default.toBase58(),
    lookupTables,
    computeUnits,
    computeUnitPriceMicroLamports,
    instructions,
  } = options;
  if (computeUnits !== undefined && (!Number.isInteger(computeUnits) || computeUnits < 1 || computeUnits > 1_400_000)) {
    throw new BusInputError('computeUnits must be an integer between 1 and 1400000');
  }
  if (
    computeUnitPriceMicroLamports !== undefined
    && (!Number.isSafeInteger(computeUnitPriceMicroLamports) || computeUnitPriceMicroLamports < 0)
  ) {
    throw new BusInputError('computeUnitPriceMicroLamports must be a non-negative safe integer');
  }
  const budgetIxs: TransactionInstruction[] = [];
  if (computeUnits !== undefined) {
    budgetIxs.push(ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }));
  }
  if (computeUnitPriceMicroLamports !== undefined && computeUnitPriceMicroLamports > 0) {
    budgetIxs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: computeUnitPriceMicroLamports }));
  }
  const all = budgetIxs.length === 0 ? instructions : [...budgetIxs, ...instructions];
  try {
    const message = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: all })
      .compileToV0Message(lookupTables);
    const tx = new VersionedTransaction(message);
    if (tx.serialize().length > PACKET_BYTES) throw new PacketSizeError('Transaction exceeds 1,232-byte packet limit');
    return tx;
  } catch (error) {
    if (error instanceof RangeError || (error instanceof Error && /account index overflow|too many account|encoding overruns/i.test(error.message))) {
      throw new PacketSizeError('Transaction exceeds 1,232-byte packet limit');
    }
    throw error;
  }
}

export class SolanaRpc {
  private readonly endpoints: string[];
  private readonly mainnet = new Map<string, Promise<void>>();
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;
  private readonly log: NonNullable<RpcOptions['logger']>;
  private nextId = 0;

  constructor(options: RpcOptions = {}) {
    const primary = options.url ?? (process.env.SOLANA_RPC_URL?.trim() || MAINNET_RPC);
    const configured = process.env.SOLANA_RPC_FALLBACK_URLS?.split(',').map(url => url.trim()).filter(Boolean);
    this.endpoints = [...new Set([primary, ...(options.fallbacks ?? configured ?? ['https://api.mainnet.solana.com'])])];
    for (const endpoint of this.endpoints) {
      if (!['http:', 'https:'].includes(new URL(endpoint).protocol)) throw new Error('Invalid Solana RPC URL protocol');
    }
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.fetcher = options.fetcher ?? fetch;
    this.log = options.logger ?? (entry => process.stderr.write(`${JSON.stringify(entry)}\n`));
  }

  private async dispatch<T>(endpoint: string, method: RpcMethod, params: unknown[], schema: z.ZodType<T>): Promise<T> {
    const id = ++this.nextId;
    let response: Response;
    let json: unknown;
    try {
      response = await this.fetcher(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        const retryAfter = response.headers.get('retry-after');
        const delay = retryAfter === null ? 0
          : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now());
        await response.body?.cancel();
        throw new RpcError(method, `HTTP ${response.status}`, response.status === 408 || response.status === 429 || response.status >= 500, response.status, undefined, delay);
      }
      json = await response.json();
    } catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError(method, error instanceof SyntaxError ? 'Invalid RPC JSON' : 'RPC connection or timeout failure', true);
    }
    const decoded = envelope.safeParse(json);
    if (!decoded.success || decoded.data.id !== id || ('result' in decoded.data) === ('error' in decoded.data)) {
      throw new RpcError(method, 'Invalid JSON-RPC envelope', true);
    }
    if (decoded.data.error) {
      const { code, message, data } = decoded.data.error;
      throw new RpcError(method, message, [-32005, -32004, -32014, -32016, -32603].includes(code), code, data);
    }
    const result = schema.safeParse(decoded.data.result);
    if (!result.success) throw new RpcError(method, 'Unexpected RPC result schema', true);
    return result.data;
  }

  private verifyMainnet(endpoint: string): Promise<void> {
    const cached = this.mainnet.get(endpoint);
    if (cached) return cached;
    const request = this.dispatch(endpoint, 'getGenesisHash', [], z.string()).then(hash => {
      if (hash !== MAINNET_GENESIS) throw new RpcError('getGenesisHash', 'RPC is not Solana mainnet-beta');
    }).catch(error => {
      this.mainnet.delete(endpoint);
      throw error;
    });
    this.mainnet.set(endpoint, request);
    return request;
  }

  private async read<T>(method: ReadMethod, params: unknown[], schema: z.ZodType<T>): Promise<T> {
    let lastError: unknown;
    for (const [index, endpoint] of this.endpoints.entries()) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await this.verifyMainnet(endpoint);
          return await this.dispatch(endpoint, method, params, schema);
        } catch (error) {
          lastError = error;
          if (!(error instanceof RpcError)) throw error;
          this.log({ event: 'rpc_failure', method, endpoint: index, attempt, code: error.code });
          if (attempt === 2 || !error.retryable || error.retryAfterMs > 400) break;
          await new Promise<void>(resolve => setTimeout(resolve, Math.max(150, error.retryAfterMs || 0)));
        }
      }
    }
    throw lastError;
  }

  getSlot(): Promise<number> {
    return this.read('getSlot', [COMMITMENT], slotSchema);
  }

  async getLatestBlockhash(): Promise<string> {
    const schema = z.object({ context: contextSchema, value: z.object({ blockhash: z.string() }) });
    return (await this.read('getLatestBlockhash', [COMMITMENT], schema)).value.blockhash;
  }

  async getMultipleAccounts(addresses: string[], dataSlice?: { offset: number; length: number }): Promise<{ slot: number; accounts: (RpcAccount | null)[] }> {
    if (addresses.length < 1 || addresses.length > 100) throw new BusInputError('getMultipleAccounts expects 1–100 addresses');
    addresses.forEach(address => publicKey(address, 'account address'));
    const result = await this.read('getMultipleAccounts', [addresses, { ...COMMITMENT, encoding: 'base64', dataSlice }],
      multipleResponse.refine(result => result.value.length === addresses.length));
    return { slot: result.context.slot, accounts: result.value };
  }

  async getProgramAccounts(program: PublicKey, filters: { dataSize?: number; memcmp?: { offset: number; bytes: string; encoding?: 'base64' } }[]) {
    const result = await this.read('getProgramAccounts',
      [program.toBase58(), { ...COMMITMENT, encoding: 'base64', withContext: true, filters }], programResponse);
    return { slot: result.context.slot, accounts: result.value };
  }

  getTransaction(signature: string, commitment: 'confirmed' | 'finalized' = 'confirmed') {
    const metadata = z.object({ slot: slotSchema, meta: z.object({ err: z.json() }).nullable() }).nullable();
    return this.read('getTransaction', [signature, { commitment, maxSupportedTransactionVersion: 0 }], metadata);
  }

  /**
   * Read per-slot minimum priority fees for up to 128 unique writable account locks
   * across Solana Agave's MAX_NUM_RECENT_BLOCKS = 150 window.
   */
  getRecentPrioritizationFees(accounts: readonly string[] = []): Promise<PrioritizationFeeEntry[]> {
    const unique = [...new Set(accounts.map(address => publicKey(address, 'account address').toBase58()))].slice(0, 128);
    return this.read('getRecentPrioritizationFees', [unique], prioritizationFeeResponse);
  }

  async simulate(encoded: string) {
    const primary = this.endpoints[0];
    try {
      await this.verifyMainnet(primary);
      return await this.dispatch(primary, 'simulateTransaction', [encoded, {
        ...COMMITMENT, encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true,
      }], simulationResponse);
    } catch (error) {
      this.log({ event: 'rpc_failure', method: 'simulateTransaction', endpoint: 0, attempt: 1,
        code: error instanceof RpcError ? error.code : undefined });
      throw error;
    }
  }
}

export async function simulateUnsigned(rpc: SolanaRpc, tx: VersionedTransaction, atasToCreate: string[] = []): Promise<TxSimulationResult> {
  const bytes = tx.serialize();
  if (bytes.length > PACKET_BYTES) throw new PacketSizeError('Transaction exceeds 1,232-byte packet limit');
  if (tx.signatures.some(signature => signature.some(byte => byte !== 0))) throw new BusInputError('Only unsigned transactions may be simulated');
  const serializedBase64 = Buffer.from(bytes).toString('base64');
  try {
    const { value } = await rpc.simulate(serializedBase64);
    const overBudget = (value.unitsConsumed ?? 0) > 1_400_000;
    return {
      ok: value.err === null && !overBudget, cluster: 'mainnet-beta', serializedBase64, atasToCreate,
      unitsConsumed: value.unitsConsumed ?? undefined, estimatedFeeLamports: value.fee ?? undefined,
      logs: value.logs ?? [], error: value.err === null ? (overBudget ? 'RPC success exceeds 1,400,000 compute units' : undefined)
        : typeof value.err === 'string' ? value.err : JSON.stringify(value.err),
    };
  } catch (error) {
    const prefix = error instanceof RpcError && error.code !== undefined ? `RPC ${error.code}: ` : '';
    return { ok: false, cluster: 'mainnet-beta', serializedBase64, atasToCreate, logs: [], error: prefix + errorDetail(error) };
  }
}
