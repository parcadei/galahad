import { once } from 'node:events';
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import {
  JITO_BLOCK_ENGINE_REGIONS,
  JITO_DONT_FRONT_PUBKEY,
  JITO_MAINNET_TIP_ACCOUNTS,
  JITO_MAX_BUNDLE_TXS,
  JITO_MIN_TIP_LAMPORTS,
  JITO_RATE_LIMIT_CODE,
  JITO_TIP_FLOOR_CACHE_TTL_MS,
  JITO_WASH_TIP_EMA_MULTIPLIER,
  JITO_WASH_TIP_MIN_CEILING_LAMPORTS,
  MAX_COMPUTE_UNIT_LIMIT,
  assertNoTipAccountsInAlts,
  buildOptimizedUnsignedTx,
  clearJitoTipFloorCache,
  computeEvCappedFeePlan,
  fetchJitoTipFloor,
  fetchLocalPriorityFees,
  injectJitoDontFront,
  interpolateTipFloorLamports,
  jitoPlanRequestSchema,
  planJitoBundle,
  planPredictJitoBundle,
  resetTipAccountRotation,
  selectTipAccount,
  summarizePriorityFees,
  validateBundleConstraints,
} from '../src/jito.js';
import { fetchPredictPools, PREDICT_PROGRAM, USDC_MINT } from '../src/predict.js';
import { BusInputError, PACKET_BYTES, PacketSizeError, SolanaRpc } from '../src/rpc.js';
import { createBusServer } from '../src/server.js';

const PAYER = new PublicKey('GGdfm851W5PBvW82D3ga4CyeeJGViRsnCEZXtMFB3i8N');
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const SOL_MARKET = 'H6Ga4Zh19gqPTxFDbCJCXhpBp3usjMeKKAKxxh4swigT';

const LIVE_TIP_FLOOR_SNAPSHOT = [
  {
    time: '2026-12-07T14:22:47+00:00',
    landed_tips_25th_percentile: 1.073e-6,
    landed_tips_50th_percentile: 1.1305e-6,
    landed_tips_75th_percentile: 0.00015029025,
    landed_tips_95th_percentile: 0.000206,
    landed_tips_99th_percentile: 0.0002076,
    ema_landed_tips_50th_percentile: 2.0539942575935236e-6,
  },
];

function dummyExecutionIx(extraKeys: PublicKey[] = []): TransactionInstruction {
  return new TransactionInstruction({
    programId: PREDICT_PROGRAM,
    keys: [
      { pubkey: PAYER, isSigner: true, isWritable: true },
      { pubkey: USDC_MINT, isSigner: false, isWritable: false },
      ...extraKeys.map(pubkey => ({ pubkey, isSigner: false, isWritable: false })),
    ],
    data: Buffer.from('f8c69e91e17587c800', 'hex'),
  });
}

function makeAlt(addresses: PublicKey[]): AddressLookupTableAccount {
  return new AddressLookupTableAccount({
    key: new PublicKey('2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ'),
    state: {
      addresses,
      authority: PAYER,
      deactivationSlot: 2n ** 64n - 1n,
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
    },
  });
}

function rpcFixture(handler: (method: string, params: unknown[], url: string) => Response | unknown) {
  const calls: Array<{ method: string; params: unknown[] }> = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    calls.push({ method, params });
    const result = method === 'getGenesisHash' ? MAINNET_GENESIS : handler(method, params, String(input));
    return result instanceof Response ? result : Response.json({ jsonrpc: '2.0', id, result });
  });
  return { fetcher, calls };
}

describe('Jito protocol constants and cryptographic validation', () => {
  it('exports all 8 valid canonical off-curve mainnet Jito tip accounts and 9 regional URLs', () => {
    expect(JITO_MAINNET_TIP_ACCOUNTS).toHaveLength(8);
    expect(new Set(JITO_MAINNET_TIP_ACCOUNTS).size).toBe(8);
    for (const account of JITO_MAINNET_TIP_ACCOUNTS) {
      const pk = new PublicKey(account);
      expect(pk.toBase58()).toBe(account);
      expect(pk.toBuffer().length).toBe(32);
      expect(PublicKey.isOnCurve(pk)).toBe(false);
    }

    const regions = Object.entries(JITO_BLOCK_ENGINE_REGIONS);
    expect(regions).toHaveLength(9);
    for (const [, url] of regions) {
      const parsed = new URL(url);
      expect(parsed.protocol).toBe('https:');
      expect(parsed.hostname.endsWith('block-engine.jito.wtf')).toBe(true);
    }
  });

  it('validates canonical jitodontfront pubkey and injects it immutably as read-only non-signer', () => {
    expect(JITO_DONT_FRONT_PUBKEY).toBe('jitodontfront111111111111111111111111111111');
    const marker = new PublicKey(JITO_DONT_FRONT_PUBKEY);
    expect(marker.toBase58()).toBe(JITO_DONT_FRONT_PUBKEY);
    expect(marker.toBuffer().length).toBe(32);
    expect(PublicKey.isOnCurve(marker)).toBe(false);

    const original = dummyExecutionIx();
    const beforeLen = original.keys.length;
    const protectedIx = injectJitoDontFront(original);
    expect(original.keys.length).toBe(beforeLen); // immutable
    expect(protectedIx.keys.length).toBe(beforeLen + 1);
    const appended = protectedIx.keys.at(-1);
    expect(appended).toEqual({ pubkey: marker, isSigner: false, isWritable: false });

    // Idempotent second call does not duplicate meta.
    const twice = injectJitoDontFront(protectedIx);
    expect(twice.keys.length).toBe(beforeLen + 1);

    // Reject Base58-illegal lowercase 'l' trap & non-prefix keys.
    expect(() => injectJitoDontFront(original, 'jitodontfrontGalahad11111111111111111111111')).toThrow(BusInputError);
    expect(() => injectJitoDontFront(original, PAYER.toBase58())).toThrow(BusInputError);

    // Reject writable jitodontfront meta.
    const badWritable = new TransactionInstruction({
      programId: PREDICT_PROGRAM,
      keys: [{ pubkey: marker, isSigner: false, isWritable: true }],
      data: Buffer.alloc(1),
    });
    expect(() => injectJitoDontFront(badWritable)).toThrow(BusInputError);
  });
});

describe('HARD NO-ALT tip guard and in-tx uncle-bandit constraints', () => {
  it('throws BusInputError whenever ANY of the 8 tip accounts appears inside an ALT', () => {
    for (const tip of JITO_MAINNET_TIP_ACCOUNTS) {
      const badAlt = makeAlt([PREDICT_PROGRAM, new PublicKey(tip), USDC_MINT]);
      expect(() => assertNoTipAccountsInAlts([badAlt])).toThrow(BusInputError);
      expect(() =>
        buildOptimizedUnsignedTx({
          payer: PAYER,
          instructions: [dummyExecutionIx()],
          computeUnits: 500_000,
          tipAccount: JITO_MAINNET_TIP_ACCOUNTS[0],
          jitoTipLamports: 10_000,
          lookupTables: [badAlt],
        }),
      ).toThrow(BusInputError);
    }

    // ALT containing jitodontfront + PREDICT accounts IS explicitly allowed per Jito docs.
    const safeAlt = makeAlt([PREDICT_PROGRAM, USDC_MINT, new PublicKey(JITO_DONT_FRONT_PUBKEY)]);
    expect(() => assertNoTipAccountsInAlts([safeAlt])).not.toThrow();
    const built = buildOptimizedUnsignedTx({
      payer: PAYER,
      instructions: [dummyExecutionIx()],
      computeUnits: 414_392,
      computeUnitPriceMicroLamports: 4_043,
      tipAccount: JITO_MAINNET_TIP_ACCOUNTS[2],
      jitoTipLamports: 25_000,
      lookupTables: [safeAlt],
    });
    expect(built.altTipGuardPassed).toBe(true);
    expect(built.txBytes).toBeLessThanOrEqual(PACKET_BYTES);
  });

  it('embeds in-tx Jito tip as final instruction, forbids standalone tip txs, and enforces 5-tx / 1232B bounds', () => {
    // Forbids standalone tip transaction (0 execution instructions).
    expect(() =>
      buildOptimizedUnsignedTx({
        payer: PAYER,
        instructions: [],
        computeUnits: 200_000,
        tipAccount: JITO_MAINNET_TIP_ACCOUNTS[0],
        jitoTipLamports: 5_000,
      }),
    ).toThrow(BusInputError);

    const tipAccount = JITO_MAINNET_TIP_ACCOUNTS[3];
    const built = buildOptimizedUnsignedTx({
      payer: PAYER,
      instructions: [dummyExecutionIx()],
      computeUnits: 414_392,
      computeUnitPriceMicroLamports: 5_000,
      tipAccount,
      jitoTipLamports: 12_345,
      useJitoDontFront: true,
    });
    const msg = built.transaction.message;
    const ixs = msg.compiledInstructions;
    expect(ixs).toHaveLength(4); // SetComputeUnitLimit, SetComputeUnitPrice, Execution(+jitodontfront), SystemProgram.transfer tip
    expect(msg.staticAccountKeys[ixs[0].programIdIndex].equals(ComputeBudgetProgram.programId)).toBe(true);
    expect(msg.staticAccountKeys[ixs[1].programIdIndex].equals(ComputeBudgetProgram.programId)).toBe(true);
    expect(msg.staticAccountKeys[ixs[2].programIdIndex].equals(PREDICT_PROGRAM)).toBe(true);
    expect(msg.staticAccountKeys[ixs[3].programIdIndex].equals(SystemProgram.programId)).toBe(true);

    // Verify jitodontfront is present as read-only non-signer in the compiled message!
    const dfIndex = msg.staticAccountKeys.findIndex(k => k.toBase58() === JITO_DONT_FRONT_PUBKEY);
    expect(dfIndex).toBeGreaterThan(-1);
    expect(msg.isAccountSigner(dfIndex)).toBe(false);
    expect(msg.isAccountWritable(dfIndex)).toBe(false);

    // Verify final tip instruction transfers exact lamports to the selected tip account.
    const tipIx = ixs[3];
    const tipDest = msg.staticAccountKeys[tipIx.accountKeyIndexes[1]];
    expect(tipDest.toBase58()).toBe(tipAccount);
    expect(Buffer.from(tipIx.data).readUInt32LE(0)).toBe(2); // SystemInstruction::Transfer
    expect(Buffer.from(tipIx.data).readBigUInt64LE(4)).toBe(12_345n);

    // Bundle count guard: 0 and 6 txs fail; 5 txs pass.
    expect(() => validateBundleConstraints([])).toThrow(BusInputError);
    expect(() => validateBundleConstraints(Array(JITO_MAX_BUNDLE_TXS).fill(built.transaction))).not.toThrow();
    expect(() => validateBundleConstraints(Array(JITO_MAX_BUNDLE_TXS + 1).fill(built.transaction))).toThrow(BusInputError);

    // Signed tx rejected in unsigned planning mode.
    const signedClone = VersionedTransaction.deserialize(built.transaction.serialize());
    signedClone.signatures[0][0] = 7;
    expect(() => validateBundleConstraints([signedClone], { requireUnsigned: true })).toThrow(BusInputError);

    // Packet size guard: > 1,232B throws PacketSizeError.
    const oversizedKeys = Array.from({ length: 42 }, (_, i) => {
      const buf = Buffer.alloc(32, i + 1);
      return new PublicKey(buf);
    });
    expect(() =>
      buildOptimizedUnsignedTx({
        payer: PAYER,
        instructions: [dummyExecutionIx(oversizedKeys)],
        computeUnits: 500_000,
        tipAccount,
        jitoTipLamports: 10_000,
      }),
    ).toThrow(PacketSizeError);
  });
});

describe('computeEvCappedFeePlan: CU tightening, EV-cap abort, 70/30 SWQoS split & rotation', () => {
  const calmTipFloor = {
    p25Sol: 1.073e-6,
    p50Sol: 1.1305e-6,
    p75Sol: 0.00015029025, // 150,291 lamports
    p95Sol: 0.000206,
    p99Sol: 0.0002076,
  };

  it('tightens CU by 1.10x + 150 and yields 1.86x-3.38x auction rank boost vs naive 1.4M', () => {
    const phoenixPlan = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 1_000_000,
      tipFloor: calmTipFloor,
      localPriorityFees: { p75MicroLamports: 4_043, nonZeroSlots: 52 },
      tipAccountIndex: 0,
    });
    expect(phoenixPlan.abortedByEvCap).toBe(false);
    expect(phoenixPlan.tightCuLimit).toBe(Math.ceil(376_583 * 1.10) + 150); // 414,392
    expect(phoenixPlan.rankBoostVsMax).toBeCloseTo(1_400_000 / 414_392, 6);
    expect(phoenixPlan.rankBoostVsMax).toBeGreaterThan(3.3);
    expect(phoenixPlan.priorityFeeSavingsPct).toBeCloseTo((1 - 414_392 / 1_400_000) * 100, 5);

    const predictPlan = computeEvCappedFeePlan({
      unitsConsumed: 683_986,
      expectedValueLamports: 1_000_000,
      tipFloor: calmTipFloor,
      localPriorityFees: { p75MicroLamports: 4_043, nonZeroSlots: 52 },
      tipAccountIndex: 1,
    });
    expect(predictPlan.tightCuLimit).toBe(Math.ceil(683_986 * 1.10) + 150); // 752,535
    expect(predictPlan.rankBoostVsMax).toBeCloseTo(1_400_000 / 752_535, 6);

    // Lower & upper clamps [5_000, 1_400_000].
    expect(
      computeEvCappedFeePlan({
        unitsConsumed: 1_000,
        expectedValueLamports: 500_000,
        tipFloor: calmTipFloor,
        localPriorityFees: { p75MicroLamports: 0, nonZeroSlots: 0 },
        tipAccountIndex: 0,
      }).tightCuLimit,
    ).toBe(5_000);
    expect(
      computeEvCappedFeePlan({
        unitsConsumed: 1_350_000,
        expectedValueLamports: 500_000,
        tipFloor: calmTipFloor,
        localPriorityFees: { p75MicroLamports: 0, nonZeroSlots: 0 },
        tipAccountIndex: 0,
      }).tightCuLimit,
    ).toBe(MAX_COMPUTE_UNIT_LIMIT);
  });

  it('aborts negative-EV tip wars when evCapRatio * expectedValueLamports < 1,000 and caps spikes cleanly', () => {
    const aborted = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 2_499,
      evCapRatio: 0.40, // 999.6 < 1,000
      tipFloor: calmTipFloor,
      localPriorityFees: { p75MicroLamports: 4_043, nonZeroSlots: 52 },
      tipAccountIndex: 0,
    });
    expect(aborted.abortedByEvCap).toBe(true);
    expect(aborted.budgetLamports).toBe(0);
    expect(aborted.jitoTipLamports).toBe(0);
    expect(aborted.priorityFeeLamports).toBe(0);
    expect(aborted.abortReason).toMatch(/1000|1,000/);

    // Exact 1,000-lamport threshold passes and obeys Lean Thm 9 positive-surplus bound.
    const exactFloor = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 2_500,
      evCapRatio: 0.40, // 1,000
      tipFloor: calmTipFloor,
      localPriorityFees: { p75MicroLamports: 50_000, nonZeroSlots: 100 },
      dualPathSwqos: true,
      tipAccountIndex: 0,
    });
    expect(exactFloor.abortedByEvCap).toBe(false);
    expect(exactFloor.budgetLamports).toBe(1_000);
    expect(exactFloor.jitoTipLamports).toBe(1_000);
    expect(exactFloor.priorityFeeLamports).toBe(0);
    expect(exactFloor.jitoTipLamports + exactFloor.priorityFeeLamports).toBeLessThanOrEqual(exactFloor.evCapLamports);

    // Extreme heavy-tail tip_floor burst (0.05 SOL = 50M lamports) is strictly EV-capped!
    const spiked = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 500_000,
      evCapRatio: 0.40, // cap = 200,000 lamports
      tipFloor: { p25Sol: 0.01, p50Sol: 0.02, p75Sol: 0.05, p95Sol: 0.1, p99Sol: 0.5 },
      localPriorityFees: { p75MicroLamports: 100_000, nonZeroSlots: 120 },
      tipAccountIndex: 0,
    });
    expect(spiked.abortedByEvCap).toBe(false);
    expect(spiked.budgetLamports).toBe(200_000);
    expect(spiked.jitoTipLamports + spiked.priorityFeeLamports).toBe(200_000);
  });

  it('computes exact 70/30 Dual-Path Jito + SWQoS split and pure bundle mode', () => {
    // Congested local priority fees hit exact 70% priority / 30% tip cap.
    const capped7030 = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 1_000_000,
      evCapRatio: 0.40,
      tipFloor: { p25Sol: 1e-5, p50Sol: 5e-5, p75Sol: 0.0001, p95Sol: 0.0002, p99Sol: 0.0005 }, // p75 = 100,000 lamports
      localPriorityFees: { p75MicroLamports: 500_000, nonZeroSlots: 100 },
      dualPathSwqos: true,
      tipAccountIndex: 0,
    });
    expect(capped7030.budgetLamports).toBe(100_000);
    expect(capped7030.priorityFeeLamports).toBe(70_000);
    expect(capped7030.jitoTipLamports).toBe(30_000);
    expect(capped7030.computeUnitPriceMicroLamports).toBe(Math.floor((70_000 * 1_000_000) / capped7030.tightCuLimit));

    // Moderate local fees allocate exact ceil(tightCu * localP75 / 1e6) to SWQoS, rest to Jito tip.
    const moderate = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 1_000_000,
      tipFloor: calmTipFloor,
      localPriorityFees: { p75MicroLamports: 4_043, nonZeroSlots: 52 },
      dualPathSwqos: true,
      tipAccountIndex: 0,
    });
    const expectedPrio = Math.ceil((moderate.tightCuLimit * 4_043) / 1_000_000);
    expect(moderate.priorityFeeLamports).toBe(expectedPrio);
    expect(moderate.jitoTipLamports).toBe(moderate.budgetLamports - expectedPrio);
    expect(moderate.computeUnitPriceMicroLamports).toBe(Math.floor((expectedPrio * 1_000_000) / moderate.tightCuLimit));

    // Pure Jito bundle-only mode (dualPathSwqos = false).
    const bundleOnly = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 1_000_000,
      tipFloor: calmTipFloor,
      localPriorityFees: { p75MicroLamports: 50_000, nonZeroSlots: 100 },
      dualPathSwqos: false,
      tipAccountIndex: 0,
    });
    expect(bundleOnly.priorityFeeLamports).toBe(0);
    expect(bundleOnly.computeUnitPriceMicroLamports).toBe(0);
    expect(bundleOnly.jitoTipLamports).toBe(bundleOnly.budgetLamports);
  });

  it('interpolates tip_floor in log-space and rotates evenly across all 8 tip accounts', () => {
    const p85 = interpolateTipFloorLamports(
      { p25Sol: 1e-6, p50Sol: 1e-5, p75Sol: 1e-4, p95Sol: 1e-2, p99Sol: 1e-1 },
      0.85,
    );
    // Log-space midpoint between 100,000 (1e-4 SOL) and 10,000,000 (1e-2 SOL) is 1,000,000 (NOT linear 5,050,000!).
    expect(p85).toBe(1_000_000);

    resetTipAccountRotation();
    const rotated = Array.from({ length: 8 }, () => selectTipAccount());
    expect(rotated).toEqual([...JITO_MAINNET_TIP_ACCOUNTS]);
    expect(selectTipAccount()).toBe(JITO_MAINNET_TIP_ACCOUNTS[0]);
  });

  it('enforces Big-Brain wash-proof tip_floor clamp against 5x-50x cartel shill-bidding while preserving legitimate bursts', () => {
    expect(JITO_WASH_TIP_EMA_MULTIPLIER).toBe(25);
    expect(JITO_WASH_TIP_MIN_CEILING_LAMPORTS).toBe(250_000);

    // 1. Legitimate calm-to-busy mainnet snapshot (p75 = 150,291 lamports vs ema50 = 2,054 lamports) passes unclipped!
    const calmLive = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 1_000_000,
      tipFloor: {
        p25Sol: 1.073e-6,
        p50Sol: 1.1305e-6,
        p75Sol: 0.00015029025,
        p95Sol: 0.000206,
        p99Sol: 0.0002076,
        ema50Sol: 2.0539942575935236e-6,
      },
      localPriorityFees: { p75MicroLamports: 4_043, nonZeroSlots: 52 },
      tipAccountIndex: 0,
    });
    expect(calmLive.washClamped).toBe(false);
    expect(calmLive.tipFloorLamports).toBe(calmLive.rawTipFloorLamports);
    expect(calmLive.budgetLamports).toBe(150_291);

    // 2. Cartel wash-bidding attack: self-tipped validator spikes p75 to 0.01 SOL (10M lamports) & p95 to 0.05 SOL (50M)
    //    while trailing ema50 stays calm (2.05e-6 SOL) and our EV is huge (100M lamports -> EV cap alone would pay 40M!).
    const washAttack = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 100_000_000, // EV cap = 40,000,000 lamports
      tipPercentile: 0.95,
      tipFloor: {
        p25Sol: 2e-6,
        p50Sol: 5e-6,
        p75Sol: 0.01, // 10,000,000 lamports wash spike
        p95Sol: 0.05, // 50,000,000 lamports wash spike
        p99Sol: 0.20,
        ema50Sol: 2.05e-6, // 2,050 lamports trailing median EMA
      },
      localPriorityFees: { p75MicroLamports: 4_043, nonZeroSlots: 52 },
      tipAccountIndex: 0,
    });
    expect(washAttack.abortedByEvCap).toBe(false);
    expect(washAttack.rawTipFloorLamports).toBe(50_000_000);
    expect(washAttack.washClamped).toBe(true);
    expect(washAttack.washCeilingLamports).toBe(250_000);
    expect(washAttack.tipFloorLamports).toBe(250_000);
    expect(washAttack.budgetLamports).toBe(250_000);
    expect(washAttack.jitoTipLamports + washAttack.priorityFeeLamports).toBe(250_000);

    // 3. Sustained organic congestion (ema50 = 0.00005 SOL = 50k lamports -> 25x EMA = 1,250,000 lamports)
    //    scales organically while still blocking a 50M-lamport wash spike!
    const congestedWash = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 100_000_000,
      tipPercentile: 0.95,
      tipFloor: {
        p25Sol: 2e-5,
        p50Sol: 5e-5,
        p75Sol: 0.0008,
        p95Sol: 0.05,
        p99Sol: 0.20,
        ema50Sol: 0.00005, // 50,000 lamports -> 25x = 1,250,000 lamports
      },
      localPriorityFees: { p75MicroLamports: 25_000, nonZeroSlots: 100 },
      tipAccountIndex: 0,
    });
    expect(congestedWash.washClamped).toBe(true);
    expect(congestedWash.washCeilingLamports).toBe(1_250_000);
    expect(congestedWash.budgetLamports).toBe(1_250_000);

    // 4. Strict zero-extra-floor EMA clamp clamps directly to ceil(25 * ema50Sol * 1e9)
    const strictEma = computeEvCappedFeePlan({
      unitsConsumed: 376_583,
      expectedValueLamports: 100_000_000,
      tipFloor: {
        p25Sol: 1e-6,
        p50Sol: 2e-6,
        p75Sol: 0.001, // 1,000,000 lamports
        p95Sol: 0.01,
        p99Sol: 0.05,
        ema50Sol: 2e-6, // 2,000 lamports -> 25x = 50,000 lamports
      },
      localPriorityFees: { p75MicroLamports: 0, nonZeroSlots: 0 },
      washClampFloorLamports: JITO_MIN_TIP_LAMPORTS,
      tipAccountIndex: 0,
    });
    expect(strictEma.washClamped).toBe(true);
    expect(strictEma.washCeilingLamports).toBe(50_000);
    expect(strictEma.budgetLamports).toBe(50_000);

    // 5. Rejects invalid ema50Sol / washClampEmaMult / washClampFloorLamports
    expect(() =>
      computeEvCappedFeePlan({
        unitsConsumed: 376_583,
        expectedValueLamports: 1_000_000,
        tipFloor: { ...calmTipFloor, ema50Sol: -1 },
        localPriorityFees: { p75MicroLamports: 0, nonZeroSlots: 0 },
      }),
    ).toThrow(BusInputError);
    expect(() =>
      computeEvCappedFeePlan({
        unitsConsumed: 376_583,
        expectedValueLamports: 1_000_000,
        tipFloor: { ...calmTipFloor, ema50Sol: 2e-6 },
        localPriorityFees: { p75MicroLamports: 0, nonZeroSlots: 0 },
        washClampEmaMult: 0,
      }),
    ).toThrow(BusInputError);
    expect(() =>
      computeEvCappedFeePlan({
        unitsConsumed: 376_583,
        expectedValueLamports: 1_000_000,
        tipFloor: { ...calmTipFloor, ema50Sol: 2e-6 },
        localPriorityFees: { p75MicroLamports: 0, nonZeroSlots: 0 },
        washClampFloorLamports: 500,
      }),
    ).toThrow(BusInputError);
  });
});

describe('fetchJitoTipFloor caching, 429 (-32097) degradation, and local priority fees', () => {
  it('caches tip_floor for 5,000ms and degrades cleanly (fresh -> stale -> unavailable) on HTTP 429 -32097 / bad JSON / timeout', async () => {
    let mode: 'ok' | '429' | 'bad_json' | 'timeout' = 'ok';
    const fetcher = vi.fn<typeof fetch>(async () => {
      if (mode === 'ok') return Response.json(LIVE_TIP_FLOOR_SNAPSHOT);
      if (mode === '429') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            error: {
              code: JITO_RATE_LIMIT_CODE,
              message: 'Rate limit exceeded. Limit: 1 per second for txn requests. Back-off triggered: Retry after 1000ms',
              data: null,
            },
            id: null,
          }),
          { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } },
        );
      }
      if (mode === 'bad_json') return new Response('{broken', { status: 200 });
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    });

    const t0 = 1_796_650_000_000;
    const first = await fetchJitoTipFloor(fetcher, { nowMs: t0 });
    expect(first.status).toBe('fresh');
    expect(first.p75Sol).toBeCloseTo(0.00015029025, 12);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Within 5,000ms cache TTL -> zero network calls.
    const cached = await fetchJitoTipFloor(fetcher, { nowMs: t0 + JITO_TIP_FLOOR_CACHE_TTL_MS - 1 });
    expect(cached.status).toBe('fresh');
    expect(fetcher).toHaveBeenCalledTimes(1);

    // After TTL expires, HTTP 429 (-32097) degrades gracefully to 'stale' preserving last known floor.
    mode = '429';
    const stale = await fetchJitoTipFloor(fetcher, { nowMs: t0 + JITO_TIP_FLOOR_CACHE_TTL_MS + 1 });
    expect(stale.status).toBe('stale');
    expect(stale.p75Sol).toBeCloseTo(0.00015029025, 12);
    expect(stale.detail).toContain(String(JITO_RATE_LIMIT_CODE));
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Cold fetcher on 429 / malformed JSON / timeout degrades cleanly to 'unavailable'.
    clearJitoTipFloorCache(fetcher);
    const cold429 = await fetchJitoTipFloor(fetcher, { nowMs: t0 + 10_000 });
    expect(cold429.status).toBe('unavailable');
    expect(cold429.detail).toContain('-32097');

    mode = 'bad_json';
    const badJson = await fetchJitoTipFloor(fetcher, { nowMs: t0 + 16_000 });
    expect(badJson.status).toBe('unavailable');
    expect(badJson.detail).toMatch(/malformed JSON/i);

    mode = 'timeout';
    const timedOut = await fetchJitoTipFloor(fetcher, { nowMs: t0 + 22_000 });
    expect(timedOut.status).toBe('unavailable');
    expect(timedOut.detail).toMatch(/timed out/i);
  });

  it('strips zero slots, computes p50/p75/p95/max, and clamps writable accounts <= 128', async () => {
    const rows = [
      { slot: 1, prioritizationFee: 0 },
      { slot: 2, prioritizationFee: 0 },
      { slot: 3, prioritizationFee: 1_000 },
      { slot: 4, prioritizationFee: 2_000 },
      { slot: 5, prioritizationFee: 4_000 },
      { slot: 6, prioritizationFee: 10_000 },
      { slot: 7, prioritizationFee: 40_000 },
    ];
    const summary = summarizePriorityFees([SOL_MARKET], rows, 1234);
    expect(summary.totalSlots).toBe(7);
    expect(summary.nonZeroSlots).toBe(5);
    expect(summary.p50MicroLamports).toBe(4_000);
    expect(summary.p75MicroLamports).toBe(10_000);
    expect(summary.maxMicroLamports).toBe(40_000);

    // Generate 140 distinct pubkeys -> RPC call must clamp to <= 128.
    const manyAccounts = Array.from({ length: 140 }, (_, i) => {
      const b = Buffer.alloc(32, 0);
      b.writeUInt32BE(i + 1, 28);
      return new PublicKey(b).toBase58();
    });
    const { fetcher, calls } = rpcFixture((method, params) => {
      if (method === 'getRecentPrioritizationFees') {
        const passed = params[0] as string[];
        expect(passed.length).toBe(128);
        return rows;
      }
      throw new Error(`unexpected ${method}`);
    });
    const rpc = new SolanaRpc({ fetcher, fallbacks: [] });
    const stats = await fetchLocalPriorityFees(rpc, manyAccounts);
    expect(stats.status).toBe('fresh');
    expect(stats.accounts).toHaveLength(128);
    expect(stats.nonZeroSlots).toBe(5);
    expect(calls.some(c => c.method === 'getRecentPrioritizationFees')).toBe(true);

    // Invalid pubkey throws BusInputError before hitting RPC.
    await expect(fetchLocalPriorityFees(rpc, ['not-a-pubkey'])).rejects.toThrow(BusInputError);
  });
});

describe('Two-pass planJitoBundle & local HTTP server endpoints', () => {
  it('runs mocked 2-pass CU tightening and verifies Pass 1 vs Pass 2 wire instructions', async () => {
    const simulatedTxs: VersionedTransaction[] = [];
    const { fetcher: rpcFetch } = rpcFixture((method, params) => {
      if (method === 'getRecentPrioritizationFees') {
        return [
          { slot: 10, prioritizationFee: 0 },
          { slot: 11, prioritizationFee: 4_000 },
          { slot: 12, prioritizationFee: 8_000 },
        ];
      }
      if (method === 'simulateTransaction') {
        const tx = VersionedTransaction.deserialize(Buffer.from(String(params[0]), 'base64'));
        simulatedTxs.push(tx);
        return { context: { slot: 99 }, value: { err: null, logs: ['Program success'], unitsConsumed: 400_000, fee: 5_000 } };
      }
      throw new Error(`unexpected RPC method ${method}`);
    });
    const tipFetch = vi.fn<typeof fetch>(async () => Response.json(LIVE_TIP_FLOOR_SNAPSHOT));
    const rpc = new SolanaRpc({ fetcher: rpcFetch, fallbacks: [] });

    const plan = await planJitoBundle(
      rpc,
      {
        payer: PAYER,
        instructions: [dummyExecutionIx()],
        writableAccounts: [PAYER.toBase58(), SOL_MARKET],
        expectedValueLamports: 1_000_000,
        evCapRatio: 0.40,
        tipPercentile: 0.75,
        tightenFactor: 1.10,
        dualPathSwqos: true,
        tipAccountIndex: 4,
      },
      tipFetch,
    );

    expect(plan.ok).toBe(true);
    expect(plan.broadcastDisabled).toBe(true);
    expect(plan.pass1UnitsConsumed).toBe(400_000);
    expect(plan.tightCuLimit).toBe(440_150);
    expect(plan.rankBoostVsMax).toBeCloseTo(1_400_000 / 440_150, 5);
    expect(plan.dontFrontInjected).toBe(true);
    expect(plan.inTxTipEmbedded).toBe(true);
    expect(plan.altTipGuardPassed).toBe(true);
    expect(plan.tipAccount).toBe(JITO_MAINNET_TIP_ACCOUNTS[4]);
    expect(plan.txBytes).toBeLessThanOrEqual(PACKET_BYTES);
    expect(simulatedTxs).toHaveLength(2); // Pass 1 probe + Pass 2 verification

    // Inspect Pass 1 SetComputeUnitLimit (1,400,000) vs Pass 2 SetComputeUnitLimit (440,150).
    const pass1CuData = Buffer.from(simulatedTxs[0].message.compiledInstructions[0].data);
    const pass2CuData = Buffer.from(simulatedTxs[1].message.compiledInstructions[0].data);
    expect(pass1CuData[0]).toBe(2); // SetComputeUnitLimit discriminator
    expect(pass1CuData.readUInt32LE(1)).toBe(1_400_000);
    expect(pass2CuData[0]).toBe(2);
    expect(pass2CuData.readUInt32LE(1)).toBe(440_150);
  });

  it('serves GET /api/jito/telemetry and rejects malformed/extra-key POST /api/tx/jito-plan', async () => {
    const { fetcher: rpcFetch } = rpcFixture(method => {
      if (method === 'getRecentPrioritizationFees') {
        return [{ slot: 1, prioritizationFee: 4_043 }];
      }
      throw new Error(`unexpected ${method}`);
    });
    const httpFetch = vi.fn<typeof fetch>(async () => Response.json(LIVE_TIP_FLOOR_SNAPSHOT));
    const { server, listen } = createBusServer({ rpc: new SolanaRpc({ fetcher: rpcFetch, fallbacks: [] }), fetcher: httpFetch });
    listen(0);
    await once(server, 'listening');
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected loopback address');
      const base = `http://127.0.0.1:${addr.port}`;

      const telemetryRes = await fetch(`${base}/api/jito/telemetry`);
      expect(telemetryRes.status).toBe(200);
      const telemetry = await telemetryRes.json();
      expect(telemetry.tipAccounts).toEqual([...JITO_MAINNET_TIP_ACCOUNTS]);
      expect(telemetry.dontFrontPubkey).toBe(JITO_DONT_FRONT_PUBKEY);
      expect(Object.keys(telemetry.regions)).toHaveLength(9);
      expect(telemetry.tipFloor.status).toBe('fresh');
      expect(telemetry.phoenixPriorityFees.p75MicroLamports).toBe(4_043);

      // OPTIONS CORS works for loopback origin.
      const preflight = await fetch(`${base}/api/tx/jito-plan`, {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:5173' },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');

      // GET on POST-only endpoint returns 405.
      expect((await fetch(`${base}/api/tx/jito-plan`)).status).toBe(405);

      // Unknown key (e.g. broadcast: true) is strictly rejected with 400!
      const badBody = {
        kind: 'predictSwap',
        payer: PAYER.toBase58(),
        leg: { market: SOL_MARKET, direction: 'usdcToYes', amountIn: 10_000, minOutput: 1 },
        expectedValueLamports: 100_000,
        broadcast: true,
      };
      expect(jitoPlanRequestSchema.safeParse(badBody).success).toBe(false);
      const rejected = await fetch(`${base}/api/tx/jito-plan`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(badBody),
      });
      expect(rejected.status).toBe(400);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('Live mainnet read-only Jito & 2-pass $PREDICT bundle verification', () => {
  it('reads live Jito tip_floor from bundles.jito.wtf', async () => {
    const floor = await fetchJitoTipFloor(fetch, { bypassCache: true, timeoutMs: 6_000 });
    console.info(JSON.stringify({ liveJitoTipFloor: floor }));
    expect(['fresh', 'stale', 'unavailable']).toContain(floor.status);
    if (floor.status === 'fresh') {
      expect(floor.time.length).toBeGreaterThan(0);
      for (const v of [floor.p25Sol, floor.p50Sol, floor.p75Sol, floor.p95Sol, floor.p99Sol, floor.ema50Sol]) {
        expect(Number.isFinite(v) && v >= 0).toBe(true);
      }
      expect(floor.p99Sol).toBeGreaterThanOrEqual(floor.p50Sol);
    } else {
      // Only allow graceful degradation if Jito transiently rate-limited or unreachable.
      expect(floor.detail).toBeTruthy();
    }
  }, 15_000);

  it('plans a real 2-pass CU-tightened unsigned Jito bundle on a live mainnet $PREDICT pool', async () => {
    const rpc = new SolanaRpc({ timeoutMs: 8_000 });
    const pools = await fetchPredictPools(rpc);
    const targetMarket = pools.data.find(p => p.address === SOL_MARKET)?.address ?? pools.data[0]?.address ?? SOL_MARKET;

    const plan = await planPredictJitoBundle(rpc, {
      kind: 'predictSwap',
      payer: PAYER.toBase58(),
      leg: {
        market: targetMarket,
        direction: 'usdcToYes',
        amountIn: 10_000,
        minOutput: 1,
      },
      expectedValueLamports: 250_000,
      evCapRatio: 0.40,
      tipPercentile: 0.75,
      tightenFactor: 1.10,
      dualPathSwqos: true,
      useJitoDontFront: true,
      tipAccountIndex: 0,
    });

    console.info(
      JSON.stringify({
        livePredictJitoPlan: {
          ok: plan.ok,
          market: targetMarket,
          pass1UnitsConsumed: plan.pass1UnitsConsumed,
          naiveCuLimit: plan.naiveCuLimit,
          tightCuLimit: plan.tightCuLimit,
          rankBoostVsMax: Number(plan.rankBoostVsMax.toFixed(3)),
          priorityFeeSavingsPct: Number(plan.priorityFeeSavingsPct.toFixed(2)),
          txBytes: plan.txBytes,
          jitoTipLamports: plan.jitoTipLamports,
          priorityFeeLamports: plan.priorityFeeLamports,
          computeUnitPriceMicroLamports: plan.computeUnitPriceMicroLamports,
          tipFloorStatus: plan.tipFloor.status,
          localPriorityP75: plan.localPriorityFees.p75MicroLamports,
          dontFrontInjected: plan.dontFrontInjected,
          inTxTipEmbedded: plan.inTxTipEmbedded,
          broadcastDisabled: plan.broadcastDisabled,
          pass2Ok: plan.pass2Simulation?.ok,
          error: plan.error,
        },
      }),
    );

    expect(plan.broadcastDisabled).toBe(true);
    expect(plan.ok, plan.error ?? plan.logs.join('\n')).toBe(true);
    expect(plan.pass1UnitsConsumed).toBeGreaterThan(0);
    expect(plan.tightCuLimit).toBeLessThan(MAX_COMPUTE_UNIT_LIMIT);
    expect(plan.rankBoostVsMax).toBeGreaterThan(1.5);
    expect(plan.txBytes).toBeLessThanOrEqual(PACKET_BYTES);
    expect(plan.dontFrontInjected).toBe(true);
    expect(plan.inTxTipEmbedded).toBe(true);
    expect(plan.altTipGuardPassed).toBe(true);
    expect(plan.jitoTipLamports).toBeGreaterThanOrEqual(JITO_MIN_TIP_LAMPORTS);
    expect(plan.pass2Simulation?.ok).toBe(true);

    // Double check serialized transaction is strictly unsigned!
    const raw = Buffer.from(plan.serializedBase64 ?? '', 'base64');
    expect(raw.length).toBe(plan.txBytes);
    const decoded = VersionedTransaction.deserialize(raw);
    expect(decoded.signatures.every(sig => sig.every(byte => byte === 0))).toBe(true);
  }, 30_000);
});
