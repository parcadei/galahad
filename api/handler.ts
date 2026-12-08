import {
  BUS_BODY_LIMIT,
  BUS_GET_ROUTES,
  BUS_POST_ROUTES,
  assertJsonContentType,
  createBusDispatch,
  parseJsonBytes,
  type BusDispatchOptions,
} from '../packages/solana-bus/src/server.js';
import { BusInputError } from '../packages/solana-bus/src/rpc.js';

// CDN edge cache durations prevent concurrent judge traffic from exhausting Helius Free plan (10 RPS) limits.
const READ_FEED_CACHE = 'public, s-maxage=5, stale-while-revalidate=10';
const LEAN_RECEIPT_CACHE = 'public, s-maxage=60, stale-while-revalidate=300';
const SHORT_CACHE_ROUTES = new Set([
  '/api/snapshot',
  '/api/health',
  '/api/predict/pools',
  '/api/phoenix/book',
  '/api/jito/telemetry',
]);

function resolveApiRequest(request: Request): { pathname: string; searchParams: URLSearchParams } {
  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.searchParams);
  let pathname = url.pathname;

  // Vercel rewrites `/api/:path*` -> `/api/handler?__path=:path*`; recover the canonical route path
  // only when invoked via the rewrite target so callers cannot override a direct route via query params.
  if ((pathname === '/api/handler' || pathname === '/api/handler/') && searchParams.has('__path')) {
    const segments = searchParams
      .getAll('__path')
      .map(part => part.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean);
    searchParams.delete('__path');
    pathname = segments.length > 0 ? `/api/${segments.join('/')}` : '/api';
  }

  return { pathname, searchParams };
}

function cacheControlFor(method: string, pathname: string, status: number): string {
  if (method !== 'GET' || status !== 200) return 'no-store';
  if (pathname === '/api/lean-receipt') return LEAN_RECEIPT_CACHE;
  if (SHORT_CACHE_ROUTES.has(pathname)) return READ_FEED_CACHE;
  return 'no-store';
}

async function readWebJsonBody(request: Request): Promise<unknown> {
  assertJsonContentType(request.headers.get('content-type'));

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > BUS_BODY_LIMIT) {
      throw new BusInputError('JSON body exceeds 16 KiB');
    }
  }

  if (!request.body) {
    throw new BusInputError('Malformed JSON body');
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > BUS_BODY_LIMIT) {
        await reader.cancel();
        throw new BusInputError('JSON body exceeds 16 KiB');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return parseJsonBytes(combined);
}

export function createVercelHandler(options: BusDispatchOptions = {}) {
  const dispatch = createBusDispatch(options);

  return async function handleRequest(request: Request): Promise<Response> {
    const method = request.method.toUpperCase();
    const { pathname, searchParams } = resolveApiRequest(request);

    if (method === 'OPTIONS') {
      if (BUS_POST_ROUTES.has(pathname)) {
        return new Response(null, {
          status: 204,
          headers: {
            allow: 'POST, OPTIONS',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      }
      if (BUS_GET_ROUTES.has(pathname)) {
        return new Response(null, {
          status: 204,
          headers: {
            allow: 'GET, OPTIONS',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const result = await dispatch({
      method,
      pathname,
      searchParams,
      readJsonBody: () => readWebJsonBody(request),
    });

    const headers = new Headers({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cacheControlFor(method, pathname, result.status),
      'x-content-type-options': 'nosniff',
      ...result.headers,
    });

    const payload = Buffer.isBuffer(result.body)
      ? new Uint8Array(result.body)
      : JSON.stringify(result.body);

    return new Response(payload, { status: result.status, headers });
  };
}

const defaultHandler = createVercelHandler();

export default {
  fetch: defaultHandler,
};
