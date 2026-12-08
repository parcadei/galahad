/**
 * LOCAL SNAPSHOT — a frozen, realistic market state plus a seeded simulator that walks it forward.
 * Everything here is badged SNAPSHOT / SIM in the UI; nothing in this file is ever labelled live.
 */
import type {
  CrossVenueQuote,
  FeedHealth,
  OraclePrice,
  OrderbookLevel,
  PhoenixPerpBook,
  PredictPool,
} from '@galahad/shared-types';
import { digitalProb, mulberry32, type VolSmile } from './math';

export const SNAPSHOT_TAKEN_AT = Date.UTC(2026, 11, 8, 20, 40, 0);
const DAY = 86_400_000;
export const EXPIRY_MS = Date.UTC(2026, 11, 31, 16, 0, 0);
export const SNAPSHOT_SLOT = 479_130_542;

export interface GalahadSnapshot {
  oracles: OraclePrice[];
  pools: PredictPool[];
  book: PhoenixPerpBook;
  quotes: CrossVenueQuote[];
  feeds: FeedHealth[];
  smile: Omit<VolSmile, 'spot'>;
}

/** Strikes listed on the $PREDICT pm-AMM ladder, anchored to the live Dec 2026 SOL regime so initial paint never flashes $142. */
export const LADDER: Array<{ strike: number; offset: number; liquidityL: number }> = [
  { strike: 50, offset: 0.004, liquidityL: 38_000 },
  { strike: 55, offset: -0.052, liquidityL: 52_000 },
  { strike: 60, offset: 0.006, liquidityL: 64_000 },
  { strike: 65, offset: 0.018, liquidityL: 71_000 },
  { strike: 70, offset: 0.068, liquidityL: 44_000 },
];

export const SMILE: Omit<VolSmile, 'spot'> = { atmVol: 0.78, skew: -0.22, curvature: 0.55, tYears: (EXPIRY_MS - SNAPSHOT_TAKEN_AT) / (365 * DAY) };

function makeBook(mark: number, rand: () => number): { bids: OrderbookLevel[]; asks: OrderbookLevel[] } {
  const tick = 0.01;
  const side = (dir: 1 | -1) =>
    Array.from({ length: 24 }, (_, i) => ({
      price: +(mark + dir * (tick * (i + 1) + i * i * 0.0021)).toFixed(3),
      size: +(14 + i * 6.5 + rand() * 18 + (i % 7 === 4 ? 60 : 0)).toFixed(1),
    }));
  return { bids: side(-1), asks: side(1) };
}

/** Deterministic base58-looking placeholder address for snapshot accounts (FNV-1a seed → PRNG). */
const addr = (seed: string) => {
  const abc = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  const rand = mulberry32(h);
  return Array.from({ length: 44 }, () => abc[Math.floor(rand() * abc.length)]).join('');
};

export function buildSnapshot(sol: number, btc: number, nowMs: number, slot: number, rand: () => number): GalahadSnapshot {
  const smile: VolSmile = { ...SMILE, spot: sol, tYears: Math.max(1 / 365, (EXPIRY_MS - nowMs) / (365 * DAY)) };
  const pools: PredictPool[] = LADDER.map(({ strike, offset, liquidityL }) => {
    const yes = Math.min(0.985, Math.max(0.015, digitalProb(smile, strike) + offset));
    return {
      address: addr(`pool-${strike}`),
      title: `SOL ≥ $${strike} at Dec 31 close`,
      symbol: 'SOL',
      strike,
      expiryMs: EXPIRY_MS,
      yesMint: addr(`yes-${strike}`),
      noMint: addr(`no-${strike}`),
      collateralMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      reserveYes: liquidityL * 0.42,
      reserveNo: liquidityL * 0.58,
      liquidityL,
      priceYes: yes,
      priceNo: 1 - yes,
      feeBps: 200,
      isDynamic: true,
      slot,
      fetchedAtMs: nowMs,
    };
  });
  const btcPool: PredictPool = {
    ...pools[0],
    address: addr('pool-btc-50k'),
    title: 'BTC ≥ $50k at Dec 31 close',
    symbol: 'BTC',
    strike: 50_000,
    yesMint: addr('yes-btc'),
    noMint: addr('no-btc'),
    liquidityL: 90_000,
    priceYes: 0.41,
    priceNo: 0.59,
  };
  const { bids, asks } = makeBook(sol, rand);
  const p60 = pools.find((p) => p.strike === 60)!.priceYes;
  const p65 = pools.find((p) => p.strike === 65)!.priceYes;
  const quote = (id: string, venue: CrossVenueQuote['venue'], title: string, strike: number, mid: number, half: number, vol: number): CrossVenueQuote => ({
    id,
    venue,
    title,
    symbol: 'SOL',
    strike,
    expiryMs: EXPIRY_MS,
    bidYes: mid - half,
    askYes: mid + half,
    midYes: mid,
    volume24hUsd: vol,
    fetchedAtMs: nowMs,
  });
  return {
    smile: SMILE,
    oracles: [
      { symbol: 'SOL/USD', price: sol, confidence: sol * 0.00048, publishTimeMs: nowMs - 380, slot, source: 'pyth_solana_rpc', freshness: 'fresh' },
      { symbol: 'BTC/USD', price: btc, confidence: btc * 0.00036, publishTimeMs: nowMs - 410, slot, source: 'pyth_solana_rpc', freshness: 'fresh' },
    ],
    pools: [...pools, btcPool],
    book: {
      market: addr('phoenix-sol-perp'),
      symbol: 'SOL-PERP',
      slot,
      fetchedAtMs: nowMs,
      markPrice: sol,
      indexPrice: sol * 0.99994,
      fundingRateHourly: 0.0000071,
      maintenanceMarginRatio: 0.05,
      initialMarginRatio: 0.1,
      takerFeeBps: 5,
      bids,
      asks,
      freshness: 'fresh',
    },
    quotes: [
      quote('pm-sol-60', 'polymarket', 'SOL above $60 on Dec 31?', 60, p60 + 0.041, 0.006, 1_840_000),
      quote('kal-sol-60', 'kalshi', 'SOL ≥ 60 · Dec 31', 60, p60 + 0.012, 0.01, 612_000),
      quote('drift-sol-65', 'drift', 'SOL-65 threshold (BET)', 65, p65 - 0.031, 0.008, 228_000),
    ],
    feeds: [
      { source: 'pyth_solana_rpc', status: 'fresh', slot, timestampMs: nowMs, latencyMs: 380 },
      { source: 'predict_pm_amm', status: 'fresh', slot, timestampMs: nowMs, latencyMs: 410 },
      { source: 'phoenix_rise', status: 'fresh', slot, timestampMs: nowMs, latencyMs: 420 },
      { source: 'polymarket', status: 'fresh', timestampMs: nowMs - 1800, latencyMs: 1800 },
      { source: 'kalshi', status: 'stale', timestampMs: nowMs - 31_000, latencyMs: 31_000, detail: 'REST poll 30s' },
      { source: 'drift', status: 'fresh', slot, timestampMs: nowMs, latencyMs: 640 },
    ],
  };
}

/** Seeded random walk that advances the snapshot one 400ms slot at a time (SIM mode only). */
export function createSimulator(seed = 7) {
  const rand = mulberry32(seed);
  let sol = 59.98;
  let btc = 47_700;
  let slot = SNAPSHOT_SLOT;
  let now = Date.now();
  return {
    rand,
    step(): GalahadSnapshot {
      const g = () => (rand() + rand() + rand() - 1.5) * 0.82;
      sol = Math.max(30, sol * (1 + 0.00042 * g() + (60.0 - sol) * 0.000015));
      btc = Math.max(20_000, btc * (1 + 0.00028 * g()));
      slot += 1;
      now = Date.now();
      return buildSnapshot(sol, btc, now, slot, rand);
    },
  };
}

/** Spot the bundled LADDER strikes were listed around. */
const LADDER_REF_SPOT = 59.98;

export interface ScenarioQuote {
  strike: number;
  priceYes: number;
  priceNo: number;
  liquidityL: number;
  expiryMs: number;
}

/**
 * Scenario $PREDICT ladder re-centred on a real spot: the bundled LADDER's moneyness (K / spot) and its
 * persistent mispricing offsets, priced by the same smile as the snapshot. Used only when the live feed
 * has no SOL threshold ladder; it carries no mints and is never staged or simulated.
 */
export function scenarioLadderAt(spot: number, nowMs: number): ScenarioQuote[] {
  const smile: VolSmile = { ...SMILE, spot, tYears: Math.max(1 / 365, (EXPIRY_MS - nowMs) / (365 * DAY)) };
  const unit = spot >= 20 ? 1 : 0.5;
  const out: ScenarioQuote[] = [];
  for (const { strike, offset, liquidityL } of LADDER) {
    const k = Math.max(unit, Math.round((strike * spot) / LADDER_REF_SPOT / unit) * unit);
    if (out.some((q) => q.strike === k)) continue;
    const yes = Math.min(0.985, Math.max(0.015, digitalProb(smile, k) + offset));
    out.push({ strike: k, priceYes: yes, priceNo: 1 - yes, liquidityL, expiryMs: EXPIRY_MS });
  }
  return out.sort((a, b) => a.strike - b.strike);
}
