import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import type { FeedHealth } from '../../shared-types/index.js';
import { fetchPredictPools, predictRequestSchema, preparePredictTx, simulatePredictTx } from './predict.js';
import { fetchPythPrices } from './pyth.js';
import {
  fetchPhoenixBook, phoenixFinalizedFillLookupSchema, phoenixRequestSchema, preparePhoenixReduceOnlyIoc,
  reconcilePhoenixFinalizedFill,
} from './phoenix.js';
import { createVenueIngestors } from './venues.js';
import { fetchJitoTelemetrySnapshot, jitoPlanRequestSchema, planPredictJitoBundle } from './jito.js';
import { AccountDecodeError, BusInputError, SolanaRpc, errorDetail, simulateUnsigned } from './rpc.js';

const HOST = '127.0.0.1';
export const BUS_BODY_LIMIT = 16_384;
const loopback = new Set([HOST, 'localhost', '[::1]']);

export const BUS_GET_ROUTES = new Set([
  '/api/lean-receipt',
  '/api/health',
  '/api/snapshot',
  '/api/predict/pools',
  '/api/phoenix/book',
  '/api/jito/telemetry',
  '/api/phoenix/finalized-fill',
]);

export const BUS_POST_ROUTES = new Set([
  '/api/tx/simulate',
  '/api/tx/jito-plan',
]);

export type BusDispatchRequest = {
  method: string;
  pathname: string;
  searchParams?: URLSearchParams;
  readJsonBody?: () => Promise<unknown>;
};

export type BusDispatchResponse = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

export type BusDispatchOptions = {
  rpc?: SolanaRpc;
  fetcher?: typeof fetch;
  receiptPath?: string;
};

const receiptSchema = z.object({
  toolchain: z.string().min(1), compiledAtUtc: z.iso.datetime(), warningAsError: z.boolean(),
  zeroSorry: z.boolean(), zeroCustomAxioms: z.boolean(), zeroNativeDecide: z.boolean(),
  theoremCount: z.number().int().positive(),
  theorems: z.array(z.object({
    name: z.string().min(1), module: z.string().min(1), statementSummary: z.string().min(1),
    axioms: z.array(z.string()), verified: z.boolean(),
  })),
}).refine(r => r.theorems.length === r.theoremCount &&
  new Set(r.theorems.map(t => t.module + '.' + t.name)).size === r.theoremCount);

function candidateReceiptPaths(receiptPath?: string): string[] {
  if (receiptPath) return [receiptPath];
  const candidates: string[] = [
    // Vercel serverless runtime includes lean/lean_audit_receipt.json relative to process.cwd().
    resolve(process.cwd(), 'lean/lean_audit_receipt.json'),
  ];
  const manifest = findPackageJSON(import.meta.url);
  if (manifest) {
    candidates.push(
      resolve(dirname(manifest), '../../lean/lean_audit_receipt.json'),
      resolve(dirname(manifest), 'lean/lean_audit_receipt.json'),
    );
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  candidates.push(
    resolve(moduleDir, '../../../lean/lean_audit_receipt.json'),
    resolve(moduleDir, '../../../../../lean/lean_audit_receipt.json'),
    resolve(process.cwd(), 'apps/web/public/lean_audit_receipt.json'),
  );
  return [...new Set(candidates)];
}

async function readFirstExistingFile(paths: readonly string[]): Promise<Buffer | undefined> {
  for (const candidate of paths) {
    try {
      return await readFile(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return undefined;
}

async function loadReceipt(receiptPath?: string): Promise<Buffer> {
  const candidates = candidateReceiptPaths(receiptPath);
  const bytes = await readFirstExistingFile(candidates);
  if (!bytes) {
    throw new Error(`Cannot locate lean_audit_receipt.json (checked: ${candidates.join(', ')})`);
  }
  receiptSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  return bytes;
}

export function assertJsonContentType(contentType: string | null | undefined): void {
  if (contentType?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new BusInputError('Content-Type must be application/json');
  }
}

export function parseJsonBytes(bytes: Uint8Array): unknown {
  if (bytes.byteLength > BUS_BODY_LIMIT) {
    throw new BusInputError('JSON body exceeds 16 KiB');
  }
  try {
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return JSON.parse(body);
  } catch {
    throw new BusInputError('Malformed JSON body');
  }
}

function permittedOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === origin && loopback.has(url.hostname);
  } catch {
    return false;
  }
}

function json(res: ServerResponse, status: number, value: unknown, extraHeaders?: Record<string, string>) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  try {
    assertJsonContentType(req.headers['content-type']);
  } catch (error) {
    req.resume();
    throw error;
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw new BusInputError('Invalid request bytes');
    length += chunk.length;
    if (length > BUS_BODY_LIMIT) {
      req.resume();
      throw new BusInputError('JSON body exceeds 16 KiB');
    }
    chunks.push(chunk);
  }
  return parseJsonBytes(Buffer.concat(chunks));
}

function cacheRead<T>(load: () => Promise<T>, ttl: number): () => Promise<T> {
  let entry: { until: number; pending: Promise<T> } | undefined;
  return () => {
    if (entry && entry.until > Date.now()) return entry.pending;
    const next = { until: Infinity, pending: load() };
    entry = next;
    void next.pending.then(() => { next.until = Date.now() + ttl; }, () => { next.until = 0; });
    return next.pending;
  };
}

function errorStatus(error: unknown): number {
  return error instanceof BusInputError ? 400 : error instanceof AccountDecodeError ? 502 : 503;
}

async function handleFinalizedFillLookup(rpc: SolanaRpc, fetcher: typeof fetch, searchParams?: URLSearchParams): Promise<BusDispatchResponse> {
  const query = searchParams ?? new URLSearchParams();
  const traderPdaIndex = query.get('traderPdaIndex');
  const traderSubaccountIndex = query.get('traderSubaccountIndex');
  if (traderPdaIndex?.trim() === '' || traderSubaccountIndex?.trim() === '') {
    return { status: 400, body: { error: 'Empty numeric trader index' } };
  }
  const parsed = phoenixFinalizedFillLookupSchema.safeParse({
    owner: query.get('owner'), symbol: query.get('symbol'), side: query.get('side'), signature: query.get('signature'),
    requestedBaseLots: query.get('requestedBaseLots') ?? undefined,
    traderPdaIndex: traderPdaIndex === null ? undefined : Number(traderPdaIndex),
    traderSubaccountIndex: traderSubaccountIndex === null ? undefined : Number(traderSubaccountIndex),
  });
  if (!parsed.success) return { status: 400, body: { error: 'Invalid finalized fill lookup', issues: parsed.error.issues } };
  const result = await reconcilePhoenixFinalizedFill(rpc, {
    payer: parsed.data.owner, symbol: parsed.data.symbol, side: parsed.data.side, signature: parsed.data.signature,
    requestedBaseLots: parsed.data.requestedBaseLots,
    traderPdaIndex: parsed.data.traderPdaIndex, traderSubaccountIndex: parsed.data.traderSubaccountIndex,
  }, fetcher);
  if (result.status !== 'finalized') return { status: 200, body: { status: 'unavailable', slot: result.slot, detail: result.detail } };
  if (!result.ok || result.reducedBaseLots <= 0n) {
    return { status: 200, body: { status: 'unavailable', slot: result.slot, detail: 'Finalized transaction has no valid positive reduce-only fill' } };
  }
  return {
    status: 200,
    body: {
      status: 'finalized', owner: parsed.data.owner, symbol: parsed.data.symbol, side: parsed.data.side,
      signature: parsed.data.signature, slot: result.slot, finalizedSlot: result.finalizedSlot,
      fillCount: result.fillCount, ok: result.ok, valid: result.valid,
      beforeBaseLots: result.beforeBaseLots.toString(), afterBaseLots: result.afterBaseLots.toString(),
      reducedBaseLots: result.reducedBaseLots.toString(), detail: result.detail,
    },
  };
}

async function handleTxSimulate(rpc: SolanaRpc, fetcher: typeof fetch, readJsonBody?: () => Promise<unknown>): Promise<BusDispatchResponse> {
  if (!readJsonBody) throw new BusInputError('Missing JSON body reader');
  const body = await readJsonBody();
  if (body && typeof body === 'object' && 'kind' in body && body.kind === 'phoenixReduceOnlyIoc') {
    const input = phoenixRequestSchema.safeParse(body);
    if (!input.success) return { status: 400, body: { error: 'Invalid Phoenix simulation request', issues: input.error.issues } };
    const { transaction } = await preparePhoenixReduceOnlyIoc(rpc, input.data, fetcher);
    return { status: 200, body: await simulateUnsigned(rpc, transaction) };
  }
  const input = predictRequestSchema.safeParse(body);
  if (!input.success) return { status: 400, body: { error: 'Invalid simulation request', issues: input.error.issues } };
  return { status: 200, body: await simulatePredictTx(rpc, await preparePredictTx(rpc, input.data)) };
}

async function handleJitoPlan(rpc: SolanaRpc, fetcher: typeof fetch, readJsonBody?: () => Promise<unknown>): Promise<BusDispatchResponse> {
  if (!readJsonBody) throw new BusInputError('Missing JSON body reader');
  const input = jitoPlanRequestSchema.safeParse(await readJsonBody());
  if (!input.success) return { status: 400, body: { error: 'Invalid Jito bundle plan request', issues: input.error.issues } };
  return { status: 200, body: await planPredictJitoBundle(rpc, input.data, fetcher) };
}

export function createBusDispatch({ rpc = new SolanaRpc(), fetcher = fetch, receiptPath }: BusDispatchOptions = {}) {
  const oracles = cacheRead(() => fetchPythPrices(rpc), 4_000);
  const pools = cacheRead(() => fetchPredictPools(rpc), 5_000);
  const phoenix = cacheRead(async () => {
    const [sol, btc] = await Promise.all([
      fetchPhoenixBook('SOL-PERP', fetcher), fetchPhoenixBook('BTC-PERP', fetcher),
    ]);
    const status = sol.health.status === 'unavailable' && btc.health.status !== 'unavailable'
      ? btc.health.status : sol.health.status;
    const detail = [
      sol.health.status !== 'fresh' && `SOL-PERP: ${sol.health.detail ?? sol.health.status}`,
      btc.health.status !== 'fresh' && `BTC-PERP: ${btc.health.detail ?? btc.health.status}`,
    ].filter(Boolean).join('; ');
    return { data: [sol.data, btc.data].filter(book => book !== null),
      health: { ...sol.health, slot: sol.health.slot ?? btc.health.slot, status, detail: detail || undefined } };
  }, 10_000); // Each refresh fans out to four Phoenix endpoints per symbol.
  const venues = createVenueIngestors(fetcher);
  const jitoTelemetry = cacheRead(() => fetchJitoTelemetrySnapshot(rpc, fetcher), 5_000);
  const rpcSlot = cacheRead(async () => {
    const now = Date.now();
    try {
      return { slot: await rpc.getSlot(), status: 'fresh', timestampMs: Date.now(), latencyMs: Date.now() - now };
    } catch (error) {
      return { slot: null, status: 'unavailable', timestampMs: Date.now(), latencyMs: Date.now() - now, detail: errorDetail(error) };
    }
  }, 3_000);

  async function snapshot() {
    const [slot, pyth, predict, perp, cross] = await Promise.all([rpcSlot(), oracles(), pools(), phoenix(), venues()]);
    const health: FeedHealth[] = [pyth.health, predict.health, perp.health, ...cross.health];
    return {
      rpcSlot: slot.slot, rpcHealth: slot, oraclePrices: pyth.data, predictPools: predict.data, phoenixBooks: perp.data,
      crossVenueQuotes: cross.quotes, derivativeQuotes: cross.derivativeQuotes, health,
    };
  }

  type RouteEntry = { method: 'GET' | 'POST'; handle: (req: BusDispatchRequest) => Promise<BusDispatchResponse> };
  const routes = new Map<string, RouteEntry>([
    ['/api/lean-receipt', { method: 'GET', handle: async () => ({ status: 200, body: await loadReceipt(receiptPath) }) }],
    ['/api/health', { method: 'GET', handle: async () => { const { rpcSlot, rpcHealth, health } = await snapshot(); return { status: 200, body: { rpcSlot, rpcHealth, health } }; } }],
    ['/api/snapshot', { method: 'GET', handle: async () => ({ status: 200, body: await snapshot() }) }],
    ['/api/predict/pools', { method: 'GET', handle: async () => { const { data, health } = await pools(); return { status: 200, body: { pools: data, health } }; } }],
    ['/api/phoenix/book', { method: 'GET', handle: async () => { const { data, health } = await phoenix(); return { status: 200, body: { books: data, health } }; } }],
    ['/api/jito/telemetry', { method: 'GET', handle: async () => ({ status: 200, body: await jitoTelemetry() }) }],
    ['/api/phoenix/finalized-fill', { method: 'GET', handle: req => handleFinalizedFillLookup(rpc, fetcher, req.searchParams) }],
    ['/api/tx/simulate', { method: 'POST', handle: req => handleTxSimulate(rpc, fetcher, req.readJsonBody) }],
    ['/api/tx/jito-plan', { method: 'POST', handle: req => handleJitoPlan(rpc, fetcher, req.readJsonBody) }],
  ]);

  return async function dispatch(req: BusDispatchRequest): Promise<BusDispatchResponse> {
    const route = routes.get(req.pathname);
    if (!route) return { status: 404, body: { error: 'Not found' } };
    if (req.method.toUpperCase() !== route.method) {
      return { status: 405, headers: { allow: `${route.method}, OPTIONS` }, body: { error: `Expected ${route.method}` } };
    }
    try {
      return await route.handle(req);
    } catch (error) {
      return { status: errorStatus(error), body: { error: errorDetail(error) } };
    }
  };
}

export function createBusServer(options: BusDispatchOptions = {}) {
  const dispatch = createBusDispatch(options);

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    res.setHeader('vary', 'Origin');
    const origin = req.headers.origin;
    if (!req.headers.host || !permittedOrigin(`http://${req.headers.host}`) || (origin !== undefined && !permittedOrigin(origin))) {
      req.resume();
      return json(res, 403, { error: 'Only loopback requests and origins are allowed' });
    }
    if (origin !== undefined) res.setHeader('access-control-allow-origin', origin);

    const path = req.url?.split('?', 1)[0] ?? '/';
    if (req.method === 'OPTIONS' && (BUS_POST_ROUTES.has(path) || BUS_GET_ROUTES.has(path))) {
      const methods = BUS_POST_ROUTES.has(path) ? 'POST, OPTIONS' : 'GET, OPTIONS';
      res.writeHead(204, { 'access-control-allow-methods': methods, 'access-control-allow-headers': 'content-type' });
      return res.end();
    }

    let bodyConsumed = false;
    const searchParams = new URL(req.url ?? '/', `http://${req.headers.host}`).searchParams;
    const result = await dispatch({
      method: req.method ?? 'GET',
      pathname: path,
      searchParams,
      readJsonBody: () => {
        bodyConsumed = true;
        return readJson(req);
      },
    });
    if (!bodyConsumed) req.resume();
    return json(res, result.status, result.body, result.headers);
  });

  return { server, listen: (port = 8790) => server.listen(port, HOST) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.SOLANA_BUS_PORT ?? 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SOLANA_BUS_PORT');
  createBusServer().listen(port).on('listening', () =>
    process.stdout.write(`Galahad Solana bus listening at http://${HOST}:${port}\n`));
}
