import { i80f48ToNumber, priceFromReserves } from '@pm-amm/sdk/math';
import {
  AddressLookupTableAccount, PublicKey, SystemProgram, TransactionInstruction, type VersionedTransaction,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { z } from 'zod';
import type { PredictPool } from '../../shared-types/index.js';
import {
  AccountDecodeError, BusInputError, PACKET_BYTES, PacketSizeError, SolanaRpc, accountData, compileUnsigned, measuredFeed,
  publicKey, rawAmount, simulateUnsigned, type FeedResult, type RpcAccount, type UnsignedOptions,
} from './rpc.js';

export const PREDICT_PROGRAM = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
export const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const DAO = new PublicKey('4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph');
const MARKET_SIZE = 443;
const MARKET_TAG = Buffer.from('dbbed53700e3c69a', 'hex');
const SWAP_TAG = Buffer.from('f8c69e91e17587c8', 'hex');
const DEPOSIT_TAG = Buffer.from('f5633b199747e9f9', 'hex');
const WITHDRAW_TAG = Buffer.from('959e21b92ff3fd1f', 'hex');

export const predictDirections = ['usdcToYes', 'usdcToNo', 'yesToUsdc', 'noToUsdc', 'yesToNo', 'noToYes'] as const;
export type PredictDirection = typeof predictDirections[number];

export type PredictMarket = {
  address: PublicKey;
  authority: PublicKey;
  collateralMint: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  vault: PublicKey;
  title: string;
  startTs: number;
  endTs: number;
  lastAccrualTs: number;
  lZero: number;
  reserveYes: number;
  reserveNo: number;
  resolved: boolean;
};

function pda(seed: string, ...keys: PublicKey[]): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from(seed), ...keys.map(key => key.toBuffer())], PREDICT_PROGRAM)[0];
}

export function decodePredictMarket(address: string, data: Buffer, owner: string): PredictMarket {
  const invalid = (reason: string): never => { throw new AccountDecodeError(`PREDICT Market ${address}: ${reason}`); };
  if (owner !== PREDICT_PROGRAM.toBase58() || data.length !== MARKET_SIZE || !data.subarray(0, 8).equals(MARKET_TAG)) {
    invalid('wrong owner, size or discriminator');
  }
  let marketKey: PublicKey;
  try {
    marketKey = new PublicKey(address);
  } catch {
    return invalid('invalid address');
  }
  const key = (offset: number) => new PublicKey(data.subarray(offset, offset + 32));
  const time = (offset: number) => Number(data.readBigInt64LE(offset));
  const fixed = (offset: number) => i80f48ToNumber(
    (data.readBigInt64LE(offset + 8) << 64n) + data.readBigUInt64LE(offset),
  );
  const expected = PublicKey.findProgramAddressSync([Buffer.from('market'), data.subarray(40, 48)], PREDICT_PROGRAM);
  const market = {
    address: marketKey, authority: key(8), collateralMint: key(48), yesMint: key(80), noMint: key(112), vault: key(144),
    startTs: time(176), endTs: time(184), lastAccrualTs: time(240),
    lZero: fixed(192), reserveYes: fixed(208), reserveNo: fixed(224), resolved: data[312] === 1,
    title: data.subarray(315, 379).toString('utf8').replace(/\0+$/, ''),
  };
  if (!marketKey.equals(expected[0]) || expected[1] !== data[314]
    || !market.yesMint.equals(pda('yes_mint', marketKey)) || !market.noMint.equals(pda('no_mint', marketKey))
    || !market.vault.equals(pda('vault', marketKey)) || market.authority.equals(PublicKey.default)
    || market.collateralMint.equals(PublicKey.default)) invalid('invalid market or mint PDA');
  if (![market.startTs, market.endTs, market.lastAccrualTs].every(Number.isSafeInteger)
    || !Number.isSafeInteger(market.endTs * 1000) || market.startTs <= 0 || market.endTs <= market.startTs
    || market.lastAccrualTs < market.startTs || data[312] > 1 || data[313] > 2
    || !market.title || market.lZero < 0 || market.reserveYes < 0 || market.reserveNo < 0) invalid('invalid market values');
  return market;
}

function toPool(market: PredictMarket, slot: number, fetchedAtMs: number): PredictPool | null {
  const { endTs, lastAccrualTs, lZero, resolved, title } = market;
  if (resolved || endTs * 1000 <= fetchedAtMs || lZero <= 0 || !market.collateralMint.equals(USDC_MINT)) return null;
  const remaining = Math.max(endTs - fetchedAtMs / 1000, 1);
  const ratio = Math.sqrt(remaining / Math.max(endTs - lastAccrualTs, 1));
  const liquidity = lZero * Math.sqrt(remaining);
  const yes = market.reserveYes * ratio;
  const no = market.reserveNo * ratio;
  const priceYes = priceFromReserves(yes, no, liquidity);
  if (!(priceYes > 0 && priceYes < 1 && 1 - priceYes < 1)) return null;
  const symbol = /\b(SOL|BTC|ETH)\b/i.exec(title)?.[1].toUpperCase();
  return {
    address: market.address.toBase58(), title, symbol: symbol === 'SOL' || symbol === 'BTC' || symbol === 'ETH' ? symbol : undefined,
    expiryMs: endTs * 1000, yesMint: market.yesMint.toBase58(), noMint: market.noMint.toBase58(),
    collateralMint: market.collateralMint.toBase58(), reserveYes: yes / 1e6, reserveNo: no / 1e6,
    liquidityL: liquidity / 1e6, priceYes, priceNo: 1 - priceYes, feeBps: 200, isDynamic: true, slot, fetchedAtMs,
  };
}

export function fetchPredictPools(rpc: SolanaRpc): Promise<FeedResult<PredictPool[]>> {
  return measuredFeed('predict_pm_amm', [], async () => {
    const { slot, accounts } = await rpc.getProgramAccounts(PREDICT_PROGRAM, [
      { dataSize: MARKET_SIZE }, { memcmp: { offset: 0, bytes: MARKET_TAG.toString('base64'), encoding: 'base64' } },
    ]);
    const fetchedAtMs = Date.now();
    const data = accounts.map(({ pubkey, account }) => toPool(decodePredictMarket(pubkey, accountData(account), account.owner), slot, fetchedAtMs))
      .filter(pool => pool !== null)
      .sort((a, b) => a.address < b.address ? -1 : a.address > b.address ? 1 : 0);
    return { data, slot };
  });
}

type Ata = { address: PublicKey; owner: PublicKey; mint: PublicKey };
type Plan = { instructions: TransactionInstruction[]; atas: Ata[] };
type Amount = string | number | bigint;

export type PredictSwapLeg = { market: PredictMarket; direction: PredictDirection; amountIn: Amount; minOutput: Amount };
export type PredictTxOptions = UnsignedOptions & { existingAtas?: ReadonlySet<string> };
export type PredictTx = {
  transaction: VersionedTransaction;
  atasToCreate: string[];
  setupTransactions: VersionedTransaction[];
};

function ata(owner: PublicKey, mint: PublicKey): Ata {
  return { address: getAssociatedTokenAddressSync(mint, owner, true), owner, mint };
}

function validatePayer(payer: PublicKey) {
  if (!PublicKey.isOnCurve(payer) || payer.equals(PublicKey.default)) throw new BusInputError('Payer must be an on-curve wallet public key');
}

function plan(payer: PublicKey, market: PredictMarket) {
  if (!market.collateralMint.equals(USDC_MINT)) throw new BusInputError('PREDICT transaction requires mainnet USDC collateral');
  return {
    userCollateral: ata(payer, market.collateralMint), userYes: ata(payer, market.yesMint), userNo: ata(payer, market.noMint),
    lp: pda('lp', market.address, payer),
  };
}

const writable = (pubkey: PublicKey) => ({ pubkey, isWritable: true, isSigner: false });
const readonly = (pubkey: PublicKey) => ({ pubkey, isWritable: false, isSigner: false });
const signer = (pubkey: PublicKey) => ({ pubkey, isWritable: true, isSigner: true });

function swapPlan(payer: PublicKey, { market, direction, amountIn, minOutput }: PredictSwapLeg): Plan {
  const input = rawAmount(amountIn, 64, 'amountIn');
  const minimum = rawAmount(minOutput, 64, 'minOutput');
  const dir = predictDirections.indexOf(direction);
  if (dir < 0) throw new BusInputError('Invalid PREDICT swap direction');
  const { userCollateral, userYes, userNo } = plan(payer, market);
  const dao = ata(DAO, market.collateralMint);
  const creator = market.authority.equals(payer) ? null : ata(market.authority, market.collateralMint);
  const data = Buffer.alloc(25);
  SWAP_TAG.copy(data);
  data[8] = dir;
  data.writeBigUInt64LE(input, 9);
  data.writeBigUInt64LE(minimum, 17);
  const keys = [
    signer(payer), writable(market.address), readonly(market.collateralMint),
    writable(market.yesMint), writable(market.noMint), writable(market.vault),
    writable(userCollateral.address), writable(userYes.address), writable(userNo.address),
    writable(dao.address), creator ? writable(creator.address) : readonly(PREDICT_PROGRAM), readonly(TOKEN_PROGRAM_ID),
  ];
  return {
    instructions: [new TransactionInstruction({ programId: PREDICT_PROGRAM, keys, data })],
    atas: [userCollateral, userYes, userNo, dao, ...(creator ? [creator] : [])],
  };
}

function liquidityPlan(payer: PublicKey, market: PredictMarket, amount: Amount, deposit: boolean): Plan {
  const raw = rawAmount(amount, deposit ? 64 : 128, deposit ? 'amount' : 'sharesToBurn');
  const { userCollateral, userYes, userNo, lp } = plan(payer, market);
  const data = Buffer.alloc(deposit ? 16 : 24);
  (deposit ? DEPOSIT_TAG : WITHDRAW_TAG).copy(data);
  data.writeBigUInt64LE(raw & ((1n << 64n) - 1n), 8);
  if (!deposit) data.writeBigUInt64LE(raw >> 64n, 16);
  const keys = [signer(payer), writable(market.address), readonly(market.collateralMint),
    ...(deposit ? [writable(market.vault), writable(userCollateral.address), writable(lp), readonly(SystemProgram.programId)]
      : [writable(market.yesMint), writable(market.noMint), writable(lp), writable(userYes.address), writable(userNo.address)]),
    readonly(TOKEN_PROGRAM_ID)];
  return {
    instructions: [new TransactionInstruction({ programId: PREDICT_PROGRAM, keys, data })],
    atas: deposit ? [userCollateral] : [userYes, userNo],
  };
}

function compileWithStagedAtas(
  txOptions: UnsignedOptions, instructions: TransactionInstruction[],
  creates: TransactionInstruction[], atasToCreate: string[], mayStage: boolean,
): PredictTx {
  try {
    return { transaction: compileUnsigned({ ...txOptions, instructions: [...creates, ...instructions] }), atasToCreate, setupTransactions: [] };
  } catch (error) {
    if (!(error instanceof PacketSizeError) || !mayStage || creates.length === 0) throw error;
    const transaction = compileUnsigned({ ...txOptions, instructions });
    const setupTransactions: VersionedTransaction[] = [];
    // An ATA-only chunk of eight fits without any table, even when none of its keys are shared.
    for (let offset = 0; offset < creates.length; offset += 8) {
      setupTransactions.push(compileUnsigned({ ...txOptions, instructions: creates.slice(offset, offset + 8) }));
    }
    return { transaction, atasToCreate, setupTransactions };
  }
}

function assemble(options: PredictTxOptions, plan: Plan, mayStage = false): PredictTx {
  validatePayer(options.payer);
  const txOptions = { ...options, computeUnits: options.computeUnits ?? 1_400_000 };
  const missing = [...new Map(plan.atas.map(value => [value.address.toBase58(), value])).entries()]
    .filter(([key]) => !options.existingAtas?.has(key));
  const creates = missing.map(([, { address, mint, owner }]) =>
    createAssociatedTokenAccountIdempotentInstruction(options.payer, address, owner, mint));
  const atasToCreate = missing.map(([address]) => address);
  return compileWithStagedAtas(txOptions, plan.instructions, creates, atasToCreate, mayStage);
}

export function buildPredictSwapTx(options: PredictTxOptions, leg: PredictSwapLeg): PredictTx {
  return assemble(options, swapPlan(options.payer, leg));
}

function multiPlan(payer: PublicKey, legs: readonly PredictSwapLeg[]): Plan {
  if (legs.length < 2 || legs.length > 16) throw new BusInputError('Expected 2–16 swap legs');
  const plans = legs.map(leg => swapPlan(payer, leg));
  return { instructions: plans.flatMap(value => value.instructions), atas: plans.flatMap(value => value.atas) };
}

export function buildRangeWeldTx(options: PredictTxOptions, yesLow: PredictSwapLeg, noHigh: PredictSwapLeg): PredictTx {
  if (yesLow.direction !== 'usdcToYes' || noHigh.direction !== 'usdcToNo' || yesLow.market.address.equals(noHigh.market.address)) {
    throw new BusInputError('Range Weld needs distinct USDC-to-YES low and USDC-to-NO high legs');
  }
  return assemble(options, multiPlan(options.payer, [yesLow, noHigh]), true);
}

export function buildMultiSwapParlayTx(options: PredictTxOptions, legs: readonly PredictSwapLeg[]): PredictTx {
  return assemble(options, multiPlan(options.payer, legs), true);
}

export function buildPredictDepositLiquidityTx(options: PredictTxOptions, market: PredictMarket, amount: Amount): PredictTx {
  return assemble(options, liquidityPlan(options.payer, market, amount, true));
}

export function buildPredictWithdrawLiquidityTx(options: PredictTxOptions, market: PredictMarket, sharesToBurn: Amount): PredictTx {
  return assemble(options, liquidityPlan(options.payer, market, sharesToBurn, false));
}

export async function simulatePredictTx(rpc: SolanaRpc, built: PredictTx) {
  const result = await simulateUnsigned(rpc, built.transaction, built.atasToCreate);
  if (built.setupTransactions.length === 0) return result;
  return {
    ...result,
    setupRequired: true,
    setupTransactionsBase64: built.setupTransactions.map(tx => Buffer.from(tx.serialize()).toString('base64')),
  };
}

const amountSchema = z.union([z.string().regex(/^[1-9]\d{0,38}$/), z.number().int().positive()]);
export const predictLegSchema = z.strictObject({ market: z.string(), direction: z.enum(predictDirections), amountIn: amountSchema, minOutput: amountSchema });
const common = { payer: z.string(), lookupTables: z.array(z.string()).max(4).optional(), computeUnits: z.number().int().min(1).max(1_400_000).optional() };
const yesLow = predictLegSchema.extend({ direction: z.literal('usdcToYes') });
const noHigh = predictLegSchema.extend({ direction: z.literal('usdcToNo') });
export const predictRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('predictSwap'), leg: predictLegSchema }),
  z.strictObject({ ...common, kind: z.literal('rangeWeld'), yesLow, noHigh }),
  z.strictObject({ ...common, kind: z.literal('multiSwapParlay'), legs: z.array(predictLegSchema).min(2).max(16) }),
  z.strictObject({ ...common, kind: z.literal('predictDepositLiquidity'), market: z.string(), amount: amountSchema }),
  z.strictObject({ ...common, kind: z.literal('predictWithdrawLiquidity'), market: z.string(), sharesToBurn: amountSchema }),
]);

function checkedAta(account: RpcAccount, { address, owner, mint }: Ata) {
  const data = accountData(account);
  if (account.owner !== TOKEN_PROGRAM_ID.toBase58() || data.length !== 165
    || !data.subarray(0, 32).equals(mint.toBuffer()) || !data.subarray(32, 64).equals(owner.toBuffer()) || data[108] !== 1) {
    throw new BusInputError(`ATA ${address} is not an initialized, unfrozen SPL account for its expected owner and mint`);
  }
}

export type PreparedPredictExecution = {
  payer: PublicKey;
  lookupTables: AddressLookupTableAccount[];
  blockhash: string;
  instructions: TransactionInstruction[];
  creates: TransactionInstruction[];
  atasToCreate: string[];
  writableAccounts: string[];
  mayStage: boolean;
  computeUnits?: number;
};

export async function preparePredictExecution(
  rpc: SolanaRpc,
  input: z.infer<typeof predictRequestSchema>,
): Promise<PreparedPredictExecution> {
  const payer = publicKey(input.payer, 'payer');
  validatePayer(payer);
  const lookupAddresses = (input.lookupTables ?? []).map(address => publicKey(address, 'lookup table').toBase58());
  if (new Set(lookupAddresses).size !== lookupAddresses.length) throw new BusInputError('Duplicate lookup table');
  const legs = input.kind === 'predictSwap' ? [input.leg] : input.kind === 'rangeWeld' ? [input.yesLow, input.noHigh]
    : input.kind === 'multiSwapParlay' ? input.legs : null;
  const marketAddresses = [...new Set((legs ? legs.map(leg => leg.market) : 'market' in input ? [input.market] : [])
    .map(address => publicKey(address, 'market').toBase58()))];
  if (input.kind === 'rangeWeld' && marketAddresses.length !== 2) throw new BusInputError('Range Weld must use distinct markets');
  for (const leg of legs ?? []) {
    rawAmount(leg.amountIn, 64, 'amountIn');
    rawAmount(leg.minOutput, 64, 'minOutput');
  }
  if (legs && lookupAddresses.length === 0) {
    // Six market-specific keys, 40 bytes per swap, plus signature and blockhash;
    // this lower bound omits shared keys, ATA creates and message headers.
    const bytes = 97 + 192 * marketAddresses.length + 40 * legs.length;
    if (bytes > PACKET_BYTES) throw new PacketSizeError('Transaction exceeds 1,232-byte packet limit without a lookup table');
  }
  if (input.kind === 'predictDepositLiquidity') rawAmount(input.amount, 64, 'amount');
  if (input.kind === 'predictWithdrawLiquidity') rawAmount(input.sharesToBurn, 128, 'sharesToBurn');

  const { accounts } = await rpc.getMultipleAccounts([...marketAddresses, ...lookupAddresses]);
  const markets = new Map(marketAddresses.map((address, index) => {
    const account = accounts[index];
    if (!account) throw new BusInputError(`PREDICT market not found: ${address}`);
    return [address, decodePredictMarket(address, accountData(account), account.owner)];
  }));
  const lookupTables = lookupAddresses.map((address, index) => {
    const account = accounts[marketAddresses.length + index];
    if (!account || account.owner !== 'AddressLookupTab1e1111111111111111111111111') {
      throw new BusInputError(`Invalid address lookup table: ${address}`);
    }
    return new AddressLookupTableAccount({ key: publicKey(address), state: AddressLookupTableAccount.deserialize(accountData(account)) });
  });
  const market = (address: string): PredictMarket => {
    const result = markets.get(address);
    if (!result) throw new BusInputError('Market was not loaded');
    return result;
  };
  const execution = legs
    ? legs.length === 1 ? swapPlan(payer, { ...legs[0], market: market(legs[0].market) })
      : multiPlan(payer, legs.map(leg => ({ ...leg, market: market(leg.market) })))
    : input.kind === 'predictDepositLiquidity' ? liquidityPlan(payer, market(input.market), input.amount, true)
      : input.kind === 'predictWithdrawLiquidity' ? liquidityPlan(payer, market(input.market), input.sharesToBurn, false)
        : null;
  if (!execution) throw new BusInputError('Unknown PREDICT transaction kind');
  const options = { payer, lookupTables, computeUnits: input.computeUnits };
  // Reject an oversized atomic core before asking RPC for ATAs or a blockhash.
  compileUnsigned({ ...options, computeUnits: options.computeUnits ?? 1_400_000, instructions: execution.instructions });
  const atas = [...new Map(execution.atas.map(value => [value.address.toBase58(), value])).values()];
  const [{ accounts: ataAccounts }, blockhash] = await Promise.all([
    rpc.getMultipleAccounts(atas.map(value => value.address.toBase58())), rpc.getLatestBlockhash(),
  ]);
  const existingAtas = new Set<string>();
  atas.forEach((value, index) => {
    const account = ataAccounts[index];
    if (!account) return;
    checkedAta(account, value);
    existingAtas.add(value.address.toBase58());
  });
  const missing = atas.filter(value => !existingAtas.has(value.address.toBase58()));
  const creates = missing.map(({ address, mint, owner }) =>
    createAssociatedTokenAccountIdempotentInstruction(payer, address, owner, mint));
  const atasToCreate = missing.map(value => value.address.toBase58());
  const writableAccounts = [...new Set(
    execution.instructions.flatMap(ix => ix.keys.filter(key => key.isWritable).map(key => key.pubkey.toBase58())),
  )];
  return {
    payer,
    lookupTables,
    blockhash,
    instructions: execution.instructions,
    creates,
    atasToCreate,
    writableAccounts,
    mayStage: legs !== null && legs.length > 1,
    computeUnits: input.computeUnits,
  };
}

export async function preparePredictTx(rpc: SolanaRpc, input: z.infer<typeof predictRequestSchema>): Promise<PredictTx> {
  const prepared = await preparePredictExecution(rpc, input);
  const txOptions = { payer: prepared.payer, lookupTables: prepared.lookupTables, blockhash: prepared.blockhash, computeUnits: prepared.computeUnits ?? 1_400_000 };
  return compileWithStagedAtas(txOptions, prepared.instructions, prepared.creates, prepared.atasToCreate, prepared.mayStage);
}
