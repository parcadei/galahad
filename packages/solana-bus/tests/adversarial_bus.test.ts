import { once } from 'node:events';
import { AccountLayout, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { AddressLookupTableAccount, PublicKey } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import {
  buildMultiSwapParlayTx, buildPredictDepositLiquidityTx, buildPredictSwapTx, buildPredictWithdrawLiquidityTx,
  buildRangeWeldTx, decodePredictMarket, PREDICT_PROGRAM, predictRequestSchema, preparePredictTx,
  USDC_MINT, type PredictMarket,
} from '../src/predict.js';
import {
  AccountDecodeError, BusInputError, PACKET_BYTES, PacketSizeError, SolanaRpc, simulateUnsigned,
} from '../src/rpc.js';
import {
  decodePythPrice, fetchHermesHistoricalPrices, PRICE_UPDATE_V2_DISCRIMINATOR, PYTH_FEED_IDS, PythDecodeError,
  validateHermesSettlementPrice,
} from '../src/pyth.js';
import { createBusServer } from '../src/server.js';
import {
  buildPhoenixReduceOnlyIoc, reconcilePhoenixReduceOnlyFill, reconcilePhoenixConfirmedFill, reconcilePhoenixFinalizedFill, fetchPhoenixBook,
  phoenixFinalizedFillLookupSchema,
  type PhoenixReduceOnlyIocInput,
} from '../src/phoenix.js';

const payer = new PublicKey('GGdfm851W5PBvW82D3ga4CyeeJGViRsnCEZXtMFB3i8N');
const owner = PREDICT_PROGRAM.toBase58();
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const swapTag = 'f8c69e91e17587c8';
const leg = (market: PredictMarket) => ({ market, direction: 'usdcToYes' as const, amountIn: 100, minOutput: 1 });

function marketFixture(id: number): { address: string; bytes: Buffer; market: PredictMarket } {
  const bytes = Buffer.alloc(443);
  Buffer.from('dbbed53700e3c69a', 'hex').copy(bytes);
  payer.toBuffer().copy(bytes, 8);
  bytes.writeBigUInt64LE(BigInt(id), 40);
  const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from('market'), bytes.subarray(40, 48)], PREDICT_PROGRAM);
  USDC_MINT.toBuffer().copy(bytes, 48);
  for (const [seed, offset] of [['yes_mint', 80], ['no_mint', 112], ['vault', 144]] as const) {
    PublicKey.findProgramAddressSync([Buffer.from(seed), address.toBuffer()], PREDICT_PROGRAM)[0].toBuffer().copy(bytes, offset);
  }
  bytes.writeBigInt64LE(1000n, 176);
  bytes.writeBigInt64LE(5000n, 184);
  for (const offset of [192, 208, 224]) bytes.writeBigUInt64LE(1n << 48n, offset);
  bytes.writeBigInt64LE(1000n, 240);
  bytes[314] = bump;
  bytes.write('SOL test market', 315);
  return { address: address.toBase58(), bytes, market: decodePredictMarket(address.toBase58(), bytes, owner) };
}

function rpcFixture(handler: (method: string, params: unknown[], url: string) => Response | unknown) {
  const requests: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    requests.push(method);
    const result = method === 'getGenesisHash' ? genesis : handler(method, params, String(input));
    return result instanceof Response ? result : Response.json({ jsonrpc: '2.0', id, result });
  });
  return { fetcher, requests };
}

describe('Pyth binary and historical boundaries', () => {
  const now = 1_796_615_000_000;

  function priceUpdate(publishTimeMs: number) {
    const bytes = Buffer.alloc(134);
    PRICE_UPDATE_V2_DISCRIMINATOR.copy(bytes);
    bytes[40] = 1;
    Buffer.from(PYTH_FEED_IDS['SOL/USD'], 'hex').copy(bytes, 41);
    bytes.writeBigInt64LE(6_140_500_000n, 73);
    bytes.writeBigUInt64LE(1_477_669n, 81);
    bytes.writeInt32LE(-8, 89);
    bytes.writeBigInt64LE(BigInt(publishTimeMs / 1000), 93);
    bytes.writeBigInt64LE(BigInt(publishTimeMs / 1000) - 1n, 101);
    bytes.writeBigInt64LE(6_140_500_000n, 109);
    bytes.writeBigUInt64LE(1_477_669n, 117);
    bytes.writeBigUInt64LE(478_441_776n, 125);
    return bytes;
  }

  it('rejects truncated data, a corrupt tag or verification byte, bad exponent and the wrong feed', () => {
    const bytes = priceUpdate(now);
    expect(() => decodePythPrice(bytes.subarray(0, 133), 'SOL/USD', now)).toThrow(PythDecodeError);
    for (const offset of [0, 40, 92]) {
      const broken = Buffer.from(bytes);
      broken[offset] ^= 255;
      expect(() => decodePythPrice(broken, 'SOL/USD', now)).toThrow(PythDecodeError);
    }
    expect(() => decodePythPrice(bytes, 'BTC/USD', now)).toThrow(PythDecodeError);
  });

  it('uses the publish timestamp, exact exponent and strict 30-second boundary', () => {
    const fresh = decodePythPrice(priceUpdate(now - 30_000), 'SOL/USD', now);
    expect(fresh.freshness).toBe('fresh');
    const stale = decodePythPrice(priceUpdate(now - 61_000), 'SOL/USD', now);
    expect(stale).toMatchObject({ freshness: 'stale', publishTimeMs: now - 61_000, postedSlot: 478_441_776 });
    expect(stale.price).toBeCloseTo(61.405, 10);
    expect(stale.confidence).toBeCloseTo(0.01477669, 10);
    expect(() => validateHermesSettlementPrice({ ...stale, source: 'pyth_solana_rpc' }, (now - 61_000) / 1000))
      .toThrow(PythDecodeError);
  });

  it('surfaces an unauthenticated historical 401 without any request for spot', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('unauthorized', { status: 401 }));
    const seconds = now / 1000;
    const result = await fetchHermesHistoricalPrices(seconds, ['SOL/USD'], { fetch: fetcher, apiKey: '' });
    expect(result).toMatchObject({ status: 'auth_required', data: [], health: { status: 'unavailable', source: 'pyth_hermes' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [input, init] = fetcher.mock.calls[0];
    const url = new URL(String(input));
    expect(url.pathname).toBe(`/hermes/v2/updates/price/${seconds}`);
    expect(url.searchParams.getAll('ids[]')).toEqual([PYTH_FEED_IDS['SOL/USD']]);
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
  });

  it('uses authenticated historical data only at its actual publication second', async () => {
    const seconds = now / 1000;
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      parsed: [{ id: PYTH_FEED_IDS['SOL/USD'], price: { price: '6140500000', conf: '1477669', expo: -8, publish_time: seconds + 1 } }],
    }));
    const result = await fetchHermesHistoricalPrices(seconds, ['SOL/USD'], { fetch: fetcher, apiKey: 'fixture-key' });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('authorization')).toBe('Bearer fixture-key');
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('Historical fixture did not decode');
    const price = result.data[0];
    expect(price.publishTimeMs).toBe(now + 1000);
    expect(() => validateHermesSettlementPrice(price, seconds)).toThrow(PythDecodeError);
    expect(validateHermesSettlementPrice(price, seconds + 1)).toBe(price);
  });
});

describe('PREDICT decoding and unsigned instruction guards', () => {
  it('rejects truncation, wrong owner/discriminator/PDA, invalid bool and negative fixed-point data', () => {
    const { address, bytes } = marketFixture(1);
    expect(() => decodePredictMarket(address, bytes.subarray(0, 442), owner)).toThrow(AccountDecodeError);
    expect(() => decodePredictMarket(address, bytes, payer.toBase58())).toThrow(AccountDecodeError);
    for (const offset of [0, 80, 312, 223]) {
      const broken = Buffer.from(bytes);
      broken[offset] = 255;
      expect(() => decodePredictMarket(address, broken, owner)).toThrow(AccountDecodeError);
    }
  });

  it.each([Number.NaN, Infinity, -1, 0, 0.1, '18446744073709551616', '1e3'])('rejects invalid raw swap size %s', value => {
    const { market } = marketFixture(1);
    expect(() => buildPredictSwapTx({ payer }, { ...leg(market), amountIn: value })).toThrow(BusInputError);
  });

  it('rejects missing or zero minimum output and rejects extra JSON keys', () => {
    const { market, address } = marketFixture(1);
    expect(() => buildPredictSwapTx({ payer }, { ...leg(market), minOutput: 0 })).toThrow(BusInputError);
    const { minOutput, ...missing } = { ...leg(market), market: address };
    const common = { kind: 'predictSwap', payer: payer.toBase58() };
    expect(predictRequestSchema.safeParse({ ...common, leg: missing }).success).toBe(false);
    expect(predictRequestSchema.safeParse({ ...common, leg: { ...missing, minOutput }, send: true }).success).toBe(false);
  });

  it('rejects invalid base58 and amount overflow before any RPC dispatch', async () => {
    const { address } = marketFixture(1);
    const { fetcher } = rpcFixture(() => { throw new Error('unexpected RPC'); });
    const rpc = new SolanaRpc({ fetcher });
    const data = { kind: 'predictSwap' as const, payer: payer.toBase58(), leg: { market: address, direction: 'usdcToYes' as const, amountIn: 1, minOutput: 1 } };
    await expect(preparePredictTx(rpc, { ...data, payer: '0OIl' })).rejects.toThrow('Invalid payer');
    await expect(preparePredictTx(rpc, { ...data, leg: { ...data.leg, market: '1' } })).rejects.toThrow('Invalid market');
    await expect(preparePredictTx(rpc, { ...data, leg: { ...data.leg, minOutput: '18446744073709551616' } })).rejects.toThrow('minOutput');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses exact swap data and pre-creates both outcomes, even for one buy', () => {
    const { market } = marketFixture(1);
    const built = buildPredictSwapTx({ payer }, leg(market));
    const message = built.transaction.message;
    const instructions = message.compiledInstructions;
    const creates = instructions.filter(ix => message.staticAccountKeys[ix.programIdIndex].equals(ASSOCIATED_TOKEN_PROGRAM_ID));
    expect(creates).toHaveLength(4);
    expect(creates.every(ix => Buffer.from(ix.data).toString('hex') === '01')).toBe(true);
    const swap = instructions.at(-1);
    expect(Buffer.from(swap?.data ?? []).toString('hex')).toBe(swapTag + '00' + '6400000000000000' + '0100000000000000');
    expect(swap?.accountKeyIndexes).toHaveLength(12);
    expect(message.staticAccountKeys[swap?.accountKeyIndexes[10] ?? -1]).toEqual(PREDICT_PROGRAM);
  });

  it('keeps both Range Weld swaps atomic and uses an ALT when supplied', () => {
    const low = marketFixture(1).market;
    const high = marketFixture(2).market;
    const yes = leg(low);
    const no = { ...leg(high), direction: 'usdcToNo' as const };
    const built = buildRangeWeldTx({ payer }, yes, no);
    const message = built.transaction.message;
    const swap = message.compiledInstructions.filter(ix => message.staticAccountKeys[ix.programIdIndex].equals(PREDICT_PROGRAM));
    expect(swap.map(ix => ix.data[8])).toEqual([0, 1]);
    expect(new Set(built.atasToCreate).size).toBe(built.atasToCreate.length);
    const table = new AddressLookupTableAccount({ key: high.authority, state: {
      addresses: [low.address, low.yesMint, low.noMint, low.vault, high.address, high.yesMint, high.noMint, high.vault],
      authority: payer, deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0,
    } });
    const alt = buildRangeWeldTx({ payer, lookupTables: [table] }, yes, no);
    expect(alt.transaction.message.addressTableLookups).toHaveLength(1);
    expect(alt.transaction.serialize().length).toBeLessThan(built.transaction.serialize().length);
    expect(() => buildRangeWeldTx({ payer }, yes, { ...yes, direction: 'usdcToNo' })).toThrow(BusInputError);
  });

  it('stages ATA-only packets when needed without splitting the swaps', () => {
    const base = buildMultiSwapParlayTx({ payer }, [1, 2, 3].map(index => {
      const { market } = marketFixture(index);
      return leg({ ...market, authority: market.address });
    }));
    const msg = base.transaction.message;
    const swapCount = msg.compiledInstructions.filter(ix => msg.staticAccountKeys[ix.programIdIndex].equals(PREDICT_PROGRAM)).length;
    expect(swapCount).toBe(3);
    expect(base.transaction.serialize().length).toBeLessThanOrEqual(PACKET_BYTES);
    expect(base.setupTransactions.length).toBeGreaterThan(0);
    for (const setup of base.setupTransactions) {
      expect(setup.serialize().length).toBeLessThanOrEqual(PACKET_BYTES);
      expect(setup.message.staticAccountKeys.some(key => key.equals(ASSOCIATED_TOKEN_PROGRAM_ID))).toBe(true);
      expect(setup.message.staticAccountKeys.some(key => key.equals(PREDICT_PROGRAM))).toBe(false);
    }
  });

  it('rejects an oversized atomic build without calling Solana', async () => {
    const legs = Array.from({ length: 10 }, (_, index) => leg(marketFixture(index).market));
    expect(() => buildMultiSwapParlayTx({ payer }, legs)).toThrow(PacketSizeError);
    const { fetcher } = rpcFixture(() => { throw new Error('unexpected RPC'); });
    const rpc = new SolanaRpc({ fetcher });
    await expect(preparePredictTx(rpc, {
      kind: 'multiSwapParlay', payer: payer.toBase58(),
      legs: legs.map(value => ({ ...value, market: value.market.address.toBase58() })),
    })).rejects.toThrow(PacketSizeError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('encodes LP deposit u64 and withdraw u128 without lossy Number conversion', () => {
    const { market } = marketFixture(1);
    const deposit = buildPredictDepositLiquidityTx({ payer }, market, '18446744073709551615');
    const withdrawal = buildPredictWithdrawLiquidityTx({ payer }, market, 2n ** 100n + 1n);
    expect(Buffer.from(deposit.transaction.message.compiledInstructions.at(-1)?.data ?? []).toString('hex'))
      .toBe('f5633b199747e9f9ffffffffffffffff');
    expect(Buffer.from(withdrawal.transaction.message.compiledInstructions.at(-1)?.data ?? []).toString('hex'))
      .toBe('959e21b92ff3fd1f01000000000000000000000010000000');
    expect(deposit.atasToCreate).toHaveLength(1);
    expect(withdrawal.atasToCreate).toHaveLength(2);
  });

  it('does not allow a mismatched account to stand in for a required ATA', async () => {
    const { address, bytes } = marketFixture(1);
    const market = { owner, data: [bytes.toString('base64'), 'base64'], lamports: 1, executable: false };
    const fakeAta = { ...market, owner: TOKEN_PROGRAM_ID.toBase58(), data: [Buffer.alloc(AccountLayout.span).toString('base64'), 'base64'] };
    const { fetcher } = rpcFixture((method, params) => {
      if (method === 'getLatestBlockhash') return { context: { slot: 1 }, value: { blockhash: PublicKey.default.toBase58() } };
      if (method === 'getMultipleAccounts') {
        const addresses = params[0];
        if (!Array.isArray(addresses)) throw new Error('missing addresses');
        return { context: { slot: 1 }, value: addresses.length === 1 ? [market] : addresses.map(() => fakeAta) };
      }
      throw new Error('unexpected method');
    });
    const rpc = new SolanaRpc({ fetcher });
    await expect(preparePredictTx(rpc, {
      kind: 'predictSwap', payer: payer.toBase58(), leg: { market: address, amountIn: 1, minOutput: 1, direction: 'usdcToYes' },
    })).rejects.toThrow('not an initialized, unfrozen SPL account');
  });
});

describe('Phoenix reduce-only IOC boundary', () => {
  const input: PhoenixReduceOnlyIocInput = {
    payer, traderAccount: 'CrhWhzxEohhjooVdd8G9ZQnyWg9Kpuo2fmqWHhtZvEq2',
    perpAssetMap: '2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC',
    orderbook: '71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2',
    splineCollection: 'EVhkquLbfm5rDRXtZu9FoyDSXX5mYq2EYU6yD8zfKEqM',
    globalTraderIndex: ['HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK'],
    activeTraderBuffer: ['2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok'],
    side: 'sell', baseUnits: '0.15', minBaseUnitsToFill: '0.01', priceLimitUsd: '61.471',
    marketParams: { tickSize: 100, baseLotsDecimals: 2 }, lastValidSlot: 478_441_800,
  };

  it('encodes the IOC discriminator and reduce-only bit with side-safe price rounding', () => {
    const sell = buildPhoenixReduceOnlyIoc(input);
    const buy = buildPhoenixReduceOnlyIoc({ ...input, side: 'buy' });
    expect(sell.packet).toMatchObject({ priceInTicks: 6148n, numBaseLots: 15n, minBaseLotsToFill: 1n, orderFlags: 128 });
    expect(buy.packet.priceInTicks).toBe(6147n);
    expect(sell.instruction.data.subarray(0, 10).toString('hex')).toBe('5a76c0fcc06327910201');
    expect(sell.instruction.data.subarray(-2).toString('hex')).toBe('8000');
    expect(sell.transaction.signatures.every(signature => signature.every(byte => byte === 0))).toBe(true);
  });

  it('reconciles partial closes while rejecting oversells and position increases', () => {
    const exit = { side: 'sell' as const, beforeBaseLots: 8, requestedBaseLots: 6 };
    expect(reconcilePhoenixReduceOnlyFill({ ...exit, afterBaseLots: 3 })).toMatchObject({ ok: true, reducedBaseLots: 5n });
    for (const afterBaseLots of [-1, 1, 9]) {
      expect(reconcilePhoenixReduceOnlyFill({ ...exit, afterBaseLots }).ok).toBe(false);
    }
  });

  it('reconciles only confirmed signature-matched fills and uses an opaque history cursor', async () => {
    const signature = '5uRGBwjM6k6b4gP7Z6nEJugBhHEmhVvx57bNQjpGWQx9AKnXmtFTMMd928vZFntNJvMUt93XjyGYM645c7aLiMm2';
    const { fetcher: rpcFetch } = rpcFixture(method => {
      if (method === 'getTransaction') return { slot: 200, meta: { err: null } };
      throw new Error('Unexpected reconciliation RPC method');
    });
    const fetcher = vi.fn<typeof fetch>(async address => {
      const url = new URL(String(address));
      if (url.pathname.includes('/exchange/market/')) return Response.json({
        symbol: 'SOL', marketPubkey: input.orderbook, splinePubkey: input.splineCollection, tickSize: 100,
        baseLotsDecimals: 2, riskFactors: { maintenanceBps: 5000 }, leverageTiers: [{ maxLeverage: 25 }], takerFee: 0.00035,
      });
      const common = { signature, slotIndex: 3, eventIndex: 0, instructionIndex: 0, instructionType: 'PlaceMarketOrder',
        traderPdaIndex: 0, subaccountIndex: 0, marketSymbol: 'SOL', baseLotsBefore: '0.05', baseLotsAfter: '0.01', baseLotsDelta: '-0.04' };
      const cursor = url.searchParams.get('cursor');
      if (!cursor) return Response.json({ data: [{ ...common, slot: 201 }], hasMore: true, nextCursor: 'b2xkZXI=' });
      expect(cursor).toBe('b2xkZXI=');
      return Response.json({ data: [{ ...common, slot: 200 }], hasMore: false });
    });
    const result = await reconcilePhoenixConfirmedFill(new SolanaRpc({ fetcher: rpcFetch }), {
      payer, symbol: 'SOL-PERP', side: 'sell', signature, requestedBaseLots: 4,
    }, fetcher);
    expect(result).toMatchObject({ status: 'reconciled', ok: true, slot: 200, fillCount: 1, reducedBaseLots: 4n });
  });

  it('emits finalized only for a positive reduce-only fill at the same finalized slot', async () => {
    const signature = '5uRGBwjM6k6b4gP7Z6nEJugBhHEmhVvx57bNQjpGWQ9XnXmtFTMMd928vZFntNJvMUt93XjyGYM645c7aLiMm2';
    let historySlot = 200;
    const fillFetcher = vi.fn<typeof fetch>(async address => {
      const url = new URL(String(address));
      if (url.pathname.includes('/exchange/market/')) return Response.json({
        symbol: 'SOL', marketPubkey: input.orderbook, splinePubkey: input.splineCollection, tickSize: 100,
        baseLotsDecimals: 2, riskFactors: { maintenanceBps: 5000 }, leverageTiers: [{ maxLeverage: 25 }], takerFee: 0.00035,
      });
      const common = { signature, slotIndex: 3, eventIndex: 0, instructionIndex: 0, instructionType: 'PlaceMarketOrder',
        traderPdaIndex: 0, subaccountIndex: 0, marketSymbol: 'SOL', baseLotsBefore: '0.05', baseLotsAfter: '0.01', baseLotsDelta: '-0.04' };
      if (!url.searchParams.get('cursor')) return Response.json({ data: [{ ...common, slot: historySlot + 1 }], hasMore: true, nextCursor: 'b2xkZXI=' });
      return Response.json({ data: [{ ...common, slot: historySlot }], hasMore: false });
    });
    const rpc = (finalizedSlot: number, confirmedSlot: number) => new SolanaRpc({
      fetcher: rpcFixture((method, params) => {
        if (method === 'getTransaction') {
          const options = params[1] as { commitment?: string };
          return { slot: options.commitment === 'finalized' ? finalizedSlot : confirmedSlot, meta: { err: null } };
        }
        throw new Error('Unexpected reconciliation RPC method');
      }).fetcher,
    });
    const positive = await reconcilePhoenixFinalizedFill(rpc(200, 200), {
      payer, symbol: 'SOL-PERP', side: 'sell', signature, requestedBaseLots: 4,
    }, fillFetcher);
    expect(positive).toMatchObject({ status: 'finalized', ok: true, slot: 200, finalizedSlot: 200, reducedBaseLots: 4n });

    historySlot = 199;
    const mismatch = await reconcilePhoenixFinalizedFill(rpc(200, 199), {
      payer, symbol: 'SOL-PERP', side: 'sell', signature, requestedBaseLots: 4,
    }, fillFetcher);
    expect(mismatch).toMatchObject({ status: 'unavailable', slot: 200 });
  });

  it('reports stale mark/orderbook observations and rejects crossed books', async () => {
    let crossed = false;
    const fetcher = vi.fn<typeof fetch>(async input => {
      const path = new URL(String(input)).pathname;
      if (path.includes('/orderbook/')) return Response.json({
        symbol: 'SOL', slot: 1000, bids: [[61.4, 4]], asks: [[crossed ? 61.3 : 61.5, 4]],
      });
      if (path.includes('/exchange/market/')) return Response.json({
        symbol: 'SOL', marketPubkey: inputAddress, splinePubkey: inputSpline, tickSize: 100, baseLotsDecimals: 2,
        riskFactors: { maintenanceBps: 5000 }, leverageTiers: [{ maxLeverage: 25 }], takerFee: 0.00035,
        fundingIntervalSeconds: 3600,
      });
      if (path.endsWith('/mark-price')) return Response.json({ symbol: 'SOL', markPrice: { price: 61.45, slot: 700 } });
      return Response.json({ symbol: 'SOL', timestamp_ms: String(Date.now() - 61_000),
        mark_price: 61.45, oracle_price: 61.45, current_funding_rate: 0.001, eight_hour_funding_rate: 0.008 });
    });
    const inputAddress = input.orderbook;
    const inputSpline = input.splineCollection;
    const res = await fetchPhoenixBook('SOL-PERP', fetcher);
    expect(res).toMatchObject({ data: { freshness: 'stale', fundingRateHourly: 0.00001 }, health: { status: 'stale' } });
    // Reject wrong decoded byte length base58 signatures (e.g. 87 zero bytes != 64 bytes) before RPC.
    expect(phoenixFinalizedFillLookupSchema.safeParse({
      owner: payer, symbol: 'SOL-PERP', side: 'sell', signature: '1'.repeat(87),
    }).success).toBe(false);
    crossed = true;
    expect(await fetchPhoenixBook('SOL-PERP', fetcher)).toMatchObject({ data: null, health: { status: 'unavailable' } });
  });
});

describe('RPC retries and local HTTP boundary', () => {
  it('retries transient reads, takes the fallback, and never retransmits simulation', async () => {
    const primary = 'https://primary.invalid';
    const fallback = 'https://fallback.invalid';
    const { requests, fetcher } = rpcFixture((method, _, url) =>
      method === 'getSlot' && url === fallback ? 123 : new Response(null, { status: 500 }));
    const logger = vi.fn();
    const rpc = new SolanaRpc({ url: primary, fallbacks: [fallback], fetcher, logger });
    expect(await rpc.getSlot()).toBe(123);
    expect(requests.filter(method => method === 'getSlot')).toHaveLength(3);
    expect(logger).toHaveBeenCalledTimes(2);
    const result = await simulateUnsigned(rpc, buildPredictSwapTx({ payer }, leg(marketFixture(1).market)).transaction);
    expect(requests.filter(method => method === 'simulateTransaction')).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, error: 'RPC 500: HTTP 500', logs: [] });
  });

  it.each([1_400_000, 1_400_001])('checks a successful RPC simulation reporting %i units', async unitsConsumed => {
    const logs = ['Program success'];
    const { fetcher } = rpcFixture(() => ({ context: { slot: 42 }, value: { err: null, logs, unitsConsumed } }));
    const rpc = new SolanaRpc({ fetcher, fallbacks: [] });
    const tx = buildPredictSwapTx({ payer }, leg(marketFixture(1).market)).transaction;
    const result = await simulateUnsigned(rpc, tx);
    expect(result).toMatchObject({ ok: unitsConsumed === 1_400_000, logs, unitsConsumed });
    if (!result.ok) expect(result.error).toMatch(/exceeds 1,400,000/);
  });

  it('rejects a wrong-cluster RPC before reading or simulating', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_, init) => {
      const { id } = JSON.parse(String(init?.body));
      return Response.json({ id, jsonrpc: '2.0', result: 'wrong-genesis' });
    });
    const rpc = new SolanaRpc({ fetcher, fallbacks: [], logger: () => undefined });
    await expect(rpc.getSlot()).rejects.toThrow('not Solana mainnet-beta');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects non-JSON, malformed JSON, bad schema, and external/read-rebinding hosts', async () => {
    const { fetcher } = rpcFixture(() => { throw new Error('unexpected RPC'); });
    const { server, listen } = createBusServer({ rpc: new SolanaRpc({ fetcher }), fetcher });
    listen(0);
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP loopback address');
      expect(address.address).toBe('127.0.0.1');
      const url = `http://127.0.0.1:${address.port}/api/tx/simulate`;
      for (const [contentType, body] of [['text/plain', '{}'], ['application/json', '{'], ['application/json', '{}'],
        ['application/json', 'x'.repeat(17_000)]]) {
        expect((await fetch(url, { method: 'POST', headers: { 'content-type': contentType }, body })).status).toBe(400);
      }
      const lookup = new URL('/api/phoenix/finalized-fill', url);
      lookup.search = new URLSearchParams({
        owner: payer.toBase58(), symbol: 'SOL-PERP', side: 'sell',
        signature: '5uRGBwjM6k6b4gP7Z6nEJugBhHEmhVvx57bNQjpGWQx9AKnXmtFTMMd928vZFntNJvMUt93XjyGYM645c7aLiMm2',
        traderPdaIndex: '',
      }).toString();
      expect((await fetch(lookup)).status).toBe(400);
      const denied = await fetch(url, { method: 'OPTIONS', headers: { origin: 'https://not-loopback.example' } });
      expect(denied.status).toBe(403);
      expect(denied.headers.get('access-control-allow-origin')).toBeNull();
      const allowed = await fetch(url, { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } });
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
      const { request } = await import('node:http');
      const spoof = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(url, { method: 'GET', headers: { host: 'not-loopback.example' } }, res => {
          res.resume();
          resolve(res.statusCode);
        });
        req.once('error', reject).end();
      });
      expect(spoof).toBe(403);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('keeps the snapshot alive when Polymarket/Kalshi/Deribit return 500 or timeout', async () => {
    const { fetcher: rpcFetch } = rpcFixture((method, params) => {
      if (method === 'getSlot') return 123;
      const addresses = params[0];
      return { context: { slot: 123 }, value: method === 'getMultipleAccounts' && Array.isArray(addresses)
        ? addresses.map(() => null) : [] };
    });
    const fetcher = vi.fn<typeof fetch>(async (input, options) => {
      const host = new URL(String(input)).hostname;
      if (host === 'api.elections.kalshi.com' || host === 'external-api.kalshi.com') {
        return new Promise((_, reject) => {
          if (!options?.signal) return reject(new Error('Kalshi has no timeout'));
          options.signal.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
      }
      return new Response(null, { status: 500 });
    });
    const { server, listen } = createBusServer({ rpc: new SolanaRpc({ fetcher: rpcFetch }), fetcher });
    listen(0);
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected socket address');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/snapshot`);
      expect(response.status).toBe(200);
      const snapshot = await response.json();
      expect(snapshot.rpcSlot).toBe(123);
      expect(snapshot.crossVenueQuotes).toEqual([]);
      expect(snapshot.health).toEqual(expect.arrayContaining(['polymarket', 'kalshi', 'deribit'].map(source =>
        expect.objectContaining({ source, status: 'unavailable' }))));
      const crossVenueCalls = () => fetcher.mock.calls.filter(([input]) =>
        new URL(String(input)).hostname !== 'perp-api.phoenix.trade').length;
      const count = crossVenueCalls();
      const second = await fetch(`http://127.0.0.1:${address.port}/api/snapshot`);
      await second.arrayBuffer();
      expect(crossVenueCalls()).toBe(count);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
