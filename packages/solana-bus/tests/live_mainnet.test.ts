import { createHash } from 'node:crypto';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { fetchPhoenixBook } from '../src/phoenix.js';
import { fetchPredictPools, preparePredictTx, simulatePredictTx, PREDICT_PROGRAM } from '../src/predict.js';
import { fetchPythPrices } from '../src/pyth.js';
import { PACKET_BYTES, SolanaRpc } from '../src/rpc.js';

const rpc = new SolanaRpc();
// Already-public on-chain authority; no keypair or signature is used.
const publicPayer = 'GGdfm851W5PBvW82D3ga4CyeeJGViRsnCEZXtMFB3i8N';
const solMarket = 'H6Ga4Zh19gqPTxFDbCJCXhpBp3usjMeKKAKxxh4swigT';
const ethMarket = '5BjjBty4Jye2r1LKKDi3iqxSGSW55eFfJLVQhs744R8H';

function unfundedAddress(): string {
  for (let nonce = 0; ; nonce++) {
    const address = new PublicKey(createHash('sha256').update(`galahad-mainnet-simulation-unfunded:${nonce}`).digest());
    if (PublicKey.isOnCurve(address)) return address.toBase58();
  }
}

const swap = { market: solMarket, direction: 'usdcToYes', amountIn: 10_000, minOutput: 1 } as const;

function assertUnsigned(base64: string | undefined) {
  expect(base64).toBeTruthy();
  const bytes = Buffer.from(base64 ?? '', 'base64');
  expect(bytes.length).toBeLessThanOrEqual(PACKET_BYTES);
  const tx = VersionedTransaction.deserialize(bytes);
  expect(tx.signatures.every(signature => signature.every(byte => byte === 0))).toBe(true);
  return tx;
}

describe('Solana mainnet (reads and unsigned simulation only)', () => {
  it('decodes funded open PREDICT pools with finite reserve and price data', async () => {
    const { data, health } = await fetchPredictPools(rpc);
    expect(health.status, health.detail).toBe('fresh');
    expect(data.length).toBeGreaterThan(0);
    for (const pool of data) {
      for (const address of [pool.address, pool.yesMint, pool.noMint, pool.collateralMint]) {
        expect(new PublicKey(address).toBase58()).toBe(address);
      }
      expect(pool.yesMint).not.toBe(pool.noMint);
      for (const reserve of [pool.reserveYes, pool.reserveNo]) {
        expect(Number.isFinite(reserve)).toBe(true);
        expect(reserve).toBeGreaterThanOrEqual(0);
      }
      expect(pool.liquidityL).toBeGreaterThan(0);
      for (const price of [pool.priceYes, pool.priceNo]) {
        expect(price).toBeGreaterThan(0);
        expect(price).toBeLessThan(1);
      }
      expect(pool.priceYes + pool.priceNo).toBeCloseTo(1);
      expect(pool.feeBps).toBe(200);
      expect(pool.slot).toBe(health.slot);
    }
    console.info(JSON.stringify({ predictPools: data.length, slot: health.slot }));
  });

  it.each(['SOL-PERP', 'BTC-PERP'] as const)('reads the live Phoenix %s book', async (symbol) => {
    const first = await fetchPhoenixBook(symbol);
    const transient = !first.data && /timed out|fetch failed|HTTP (429|5\d\d)/i.test(first.health.detail ?? '');
    if (transient) console.info(JSON.stringify({ phoenixRetry: symbol, detail: first.health.detail }));
    const { data, health } = transient ? await fetchPhoenixBook(symbol) : first;
    expect(data, health.detail).not.toBeNull();
    if (!data) throw new Error(health.detail);
    expect(data.symbol).toBe(symbol);
    expect(data.slot).toBeGreaterThan(0);
    expect(data.bids.length).toBeGreaterThan(0);
    expect(data.asks.length).toBeGreaterThan(0);
    expect(data.bids[0].price).toBeLessThan(data.asks[0].price);
    expect(data.markPrice).toBeGreaterThan(0);
    expect(data.indexPrice).toBeGreaterThan(0);
    expect(data.maintenanceMarginRatio).toBeGreaterThan(0);
    expect(data.maintenanceMarginRatio).toBeLessThan(data.initialMarginRatio);
    expect(Number.isFinite(data.fundingRateHourly)).toBe(true);
    console.info(JSON.stringify({
      phoenix: symbol, slot: data.slot, bids: data.bids.length, asks: data.asks.length,
      bestBid: data.bids[0].price, bestAsk: data.asks[0].price, markPrice: data.markPrice,
    }));
  });

  it('decodes actual Pyth updates and labels each by age', async () => {
    const { data, health } = await fetchPythPrices(rpc);
    expect(data.map(price => price.symbol).sort(), health.detail).toEqual(['BTC/USD', 'ETH/USD', 'SOL/USD']);
    for (const price of data) {
      expect(Number.isFinite(price.price)).toBe(true);
      expect(price.price).toBeGreaterThan(0);
      expect(Number.isFinite(price.confidence)).toBe(true);
      expect(price.confidence).toBeGreaterThan(0);
      expect(price.slot).toBeGreaterThan(0);
      const age = health.timestampMs - price.publishTimeMs;
      expect(price.freshness).toBe(age > 30_000 ? 'stale' : 'fresh');
      console.info(JSON.stringify({ pyth: price.symbol, slot: price.slot, price: price.price,
        confidence: price.confidence, publishTimeMs: price.publishTimeMs, ageMs: age, freshness: price.freshness,
        account: 'accountAddress' in price ? price.accountAddress : undefined }));
    }
  });

  it.each(['SOL/USD', 'BTC/USD'] as const)('checks a verified on-chain %s update against the 30-second budget', async (symbol) => {
    const { data, health } = await fetchPythPrices(rpc);
    const price = data.find(value => value.symbol === symbol);
    expect(price, health.detail).toBeDefined();
    expect(price?.freshness, `${symbol} age ${price ? health.timestampMs - price.publishTimeMs : 'unknown'} ms`).toBe('fresh');
  });

  it('simulates a real unsigned PREDICT swap and receives program logs and units', async () => {
    const built = await preparePredictTx(rpc, { kind: 'predictSwap', payer: publicPayer, leg: swap });
    const result = await simulatePredictTx(rpc, built);
    assertUnsigned(result.serializedBase64);
    expect(result.ok, result.error ?? result.logs.join('\n')).toBe(true);
    expect(result.logs).toContain('Program log: Instruction: Swap');
    expect(result.unitsConsumed).toBeGreaterThan(0);
    console.info(JSON.stringify({ predictSimulation: 'swap', units: result.unitsConsumed, logs: result.logs.length }));
  });

  it('simulates two PREDICT legs in one packet with real program execution', async () => {
    // These are ABI/scheduling test markets, not a claim of an economic hedge.
    const built = await preparePredictTx(rpc, {
      kind: 'rangeWeld', payer: publicPayer, yesLow: swap,
      noHigh: { ...swap, market: ethMarket, direction: 'usdcToNo' },
    });
    const result = await simulatePredictTx(rpc, built);
    const tx = assertUnsigned(result.serializedBase64);
    const instructions = tx.message.compiledInstructions.filter(ix => tx.message.staticAccountKeys[ix.programIdIndex].equals(PREDICT_PROGRAM));
    expect(instructions).toHaveLength(2);
    expect(result.ok, result.error ?? result.logs.join('\n')).toBe(true);
    expect(result.logs.filter(line => line === 'Program log: Instruction: Swap')).toHaveLength(2);
    expect(result.unitsConsumed).toBeGreaterThan(0);
    console.info(JSON.stringify({ predictSimulation: 'two legs', units: result.unitsConsumed, logs: result.logs.length }));
  });

  it('returns a structured unfunded-payer simulation failure', async () => {
    const payer = unfundedAddress();
    const read = await rpc.getMultipleAccounts([payer]);
    expect(read.accounts[0]).toBeNull();
    const result = await simulatePredictTx(rpc, await preparePredictTx(rpc, { kind: 'predictSwap', payer, leg: swap }));
    assertUnsigned(result.serializedBase64);
    expect(result).toMatchObject({ ok: false, cluster: 'mainnet-beta', logs: [] });
    expect(['AccountNotFound', 'InvalidAccountForFee']).toContain(result.error);
    expect(result.unitsConsumed ?? 0).toBe(0);
    expect(result.atasToCreate.length).toBeGreaterThanOrEqual(3);
    console.info(JSON.stringify({ predictSimulation: 'unfunded', error: result.error, units: result.unitsConsumed }));
  });
});
