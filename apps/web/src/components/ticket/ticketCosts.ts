/** Pure ticket cost math, unified USDC amount validation (CWE-450), and market-context capture. */
import type { PredictPool } from '@galahad/shared-types';
import {
  iocLimitPrice,
  localPreview,
  simulateTx,
  type FeedState,
  type SimulationOutcome,
  type TxIntent,
  type TxLeg,
} from '../../data/adapter';
import { formatShortPoolTitle, type DeskMode, type HistoryEntry } from '../../data/history';
import { thinPool } from '../../data/math';
import { signOnly, type WalletSession } from '../../data/wallet';
import { orderLabel, type TicketIntent, type ViewId } from '../../store';
import { fixed, usd } from '../../ui';

export const ATA_RENT_SOL = 0.00203928;
export const LAMPORTS = 1e9;
/** A $PREDICT quote older than this is stamped stale in receipts even if the venue heartbeat is fresh. */
export const PREDICT_QUOTE_MAX_AGE_MS = 30_000;
export const JITO_TELEMETRY_POLL_MS = 10_000;
/** Fixed, executable comparator keeping the fee statement honest even when no bundle is staged. */
export const COMPARATOR_LEG_NOTIONAL = 100;

/** Signed whole dollars: +$9,811 / −$6,000. */
export const usdSigned = (v: number) => `${v > 0.5 ? '+' : v < -0.5 ? '−' : ''}${usd(Math.abs(v), 0)}`;
export const formatTipSol = (sol: number) => (sol >= 0.001 ? sol.toFixed(4) : sol.toFixed(6));
/** 711,204 → "711k": compute units at a glance. */
export const compactK = (n: number) => (n >= 1000 ? `${Math.round(n / 1000).toLocaleString('en-US')}k` : n.toLocaleString('en-US'));

export type Side = 'buy' | 'sell';

export interface ReceiptMarketContext {
  venue: 'Phoenix Rise' | '$PREDICT';
  market: string;
  marketId: string;
  observedPrice: number;
  slot: number;
  pythConfidence: number | null;
  freshness: 'fresh' | 'stale' | 'unavailable';
  source: 'live' | 'snapshot';
  /** Age of the quoted book/pool at capture time; null when the source has no fetch timestamp. */
  quoteAgeMs: number | null;
}

export interface Receipt {
  kind: 'simulate' | 'execute';
  outcome: SimulationOutcome;
  signed?: string;
  status: string;
  intent: TxIntent;
  context: ReceiptMarketContext;
  detached?: boolean;
}

export type TicketCosts = ReturnType<typeof computeTicketCosts>;

const AMOUNT_RE = /^\d+(\.\d{0,6})?$/;

/** Formats a numeric USDC amount with thousands commas for unfocused display (e.g. 6000 → "6,000"). */
export function formatAmountDisplay(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Single source of truth for parsing and bounding ticket USDC input (eliminates CWE-450 dual-parsing drift). */
export function parseAmountInput(raw: string, max: number): { valid: boolean; value: number | null; error: string | null } {
  const clean = raw.replaceAll(',', '');
  const parsed = AMOUNT_RE.test(clean) ? Number(clean) : Number.NaN;
  const valid = Number.isFinite(parsed) && parsed > 0 && parsed <= max;
  return {
    valid,
    value: valid ? parsed : null,
    error: valid ? null : `Enter an amount greater than $0 and no more than ${usd(max, 0)} available.`,
  };
}

export const isIoc = (l: TxLeg): l is TxLeg & { side: 'REDUCE SELL IOC' | 'REDUCE BUY IOC' } =>
  l.program === 'phoenix_rise' && (l.side === 'REDUCE SELL IOC' || l.side === 'REDUCE BUY IOC');

export const poolOfLeg = (pools: readonly PredictPool[], l: TxLeg): PredictPool | undefined =>
  pools.find((p) => (l.poolAddress && p.address === l.poolAddress) || p.address === l.market || (l.mint && (p.yesMint === l.mint || p.noMint === l.mint)));

/** Builds the staged shield leg + complete leg list + TxIntent for the active side. */
export function buildStagedTx(
  intent: TicketIntent | null,
  side: Side,
  shieldOn: boolean,
  walletAddress: string | undefined,
  slipBps: number,
  livePools?: readonly PredictPool[],
) {
  const exitIntent = intent?.exclusive ? intent : null;
  const shield = intent?.shield;
  const shieldSide: 'YES' | 'NO' = shield?.shieldSide ?? 'NO';
  const shieldMint = shield?.shieldMint ?? shield?.noMint ?? '';
  const shieldPrice = shield?.shieldPrice ?? shield?.noPrice ?? 0;
  const shieldPoolAddress =
    shield?.poolAddress
    ?? (shield && livePools
      ? livePools.find((p) => (shieldSide === 'YES' ? p.yesMint === shieldMint : p.noMint === shieldMint))?.address
      : undefined);
  const shieldLeg: TxLeg | null =
    side === 'buy' && shield && shieldOn
      ? {
          venue: 'predict_pm_amm',
          program: 'predict_pm_amm',
          market: `SOL≥${shield.strike} (shield)`,
          side: shieldSide === 'YES' ? 'BUY YES' : 'BUY NO',
          qty: shield.maxLossUsd,
          price: shieldPrice,
          notionalUsd: shield.maxLossUsd * shieldPrice,
          mint: shieldMint,
          poolAddress: shieldPoolAddress,
        }
      : null;

  const isWithdraw = !!intent?.legs.some((l) => l.side === 'WITHDRAW');
  // Exclusive exits are simulated exactly as staged: nothing is ever appended to them.
  const legs: TxLeg[] = exitIntent
    ? side === 'sell' ? [...exitIntent.legs] : []
    : side === 'buy' || isWithdraw ? [...(intent?.legs ?? []), ...(shieldLeg ? [shieldLeg] : [])] : [];
  const label = isWithdraw && intent ? intent.title : orderLabel(exitIntent ? exitIntent.title : null, side, intent?.title);
  return { exitIntent, shieldLeg, legs, txIntent: { label, owner: walletAddress ?? 'unconnected', legs, slippageBps: slipBps } as TxIntent };
}

/** Pure fee, notional, rent, slippage, and thin-pool breakdown for the current staged order. */
export function computeTicketCosts(feed: FeedState, intent: TicketIntent | null, txIntent: TxIntent, receiptForCurrent: Receipt | null, solPrice: number) {
  const { legs, slippageBps } = txIntent;
  const sumNotional = (program: TxLeg['program']) => legs.filter((l) => l.program === program).reduce((a, l) => a + l.notionalUsd, 0);

  const predictNotional = sumNotional('predict_pm_amm');
  const phoenixNotional = sumNotional('phoenix_rise');
  const lpNotional = sumNotional('lp');
  const externalNotional = sumNotional('external');
  const predictFee = predictNotional * 0.02;
  const predictDaoFee = predictNotional * 0.01;
  const predictCreatorFee = predictNotional * 0.01;
  const usdcFlipFeePerLeg = COMPARATOR_LEG_NOTIONAL * 0.02;

  const book = feed.snapshot.book;
  const phoenixFee = phoenixNotional * (book.takerFeeBps / 1e4);
  const est = localPreview(txIntent, 'estimate').result;
  const ataCount = est.atasToCreate.length;
  const ataUsd = ataCount * ATA_RENT_SOL * solPrice;
  const feeLamports = receiptForCurrent?.outcome.result.estimatedFeeLamports ?? est.estimatedFeeLamports ?? 5000;
  const networkUsd = (feeLamports / LAMPORTS) * solPrice;

  const ioc = legs.length === 1 && isIoc(legs[0]) ? legs[0] : null;
  const iocLimit = ioc ? iocLimitPrice(ioc.side, ioc.price, slippageBps) : null;
  const minOut = legs.filter((l) => l.program === 'predict_pm_amm').reduce((a, l) => a + l.qty * (1 - slippageBps / 1e4), 0);
  const maxSlipUsd = (predictNotional + phoenixNotional) * (slippageBps / 1e4);
  const closing = !!ioc || legs.some((l) => l.side === 'WITHDRAW');
  const marginDebit = closing ? 0 : phoenixNotional > 0 ? intent?.amount?.value ?? phoenixNotional * book.initialMarginRatio : 0;
  const feesUsd = Math.round((predictFee + phoenixFee) * 100) / 100;
  const setupRawUsd = ataUsd + networkUsd;
  const setupUsd = setupRawUsd >= 0.005 ? Math.round(setupRawUsd * 100) / 100 : 0;
  const principalCents =
    Math.round(predictNotional * 100) +
    Math.round(marginDebit * 100) +
    Math.round(lpNotional * 100) +
    Math.round(externalNotional * 100);
  const total = closing ? 0 : (principalCents + Math.round(feesUsd * 100) + Math.round(setupUsd * 100)) / 100;
  const maxPayout = legs.filter((l) => l.program === 'predict_pm_amm' && l.side.startsWith('BUY')).reduce((a, l) => a + l.qty, 0);

  const venues = Array.from(new Set(legs.map((l) => (l.program === 'phoenix_rise' ? 'Phoenix' : l.program === 'external' ? 'Off-chain' : '$PREDICT'))));
  const routeVenue = ioc ? `Phoenix IOC (limit $${fixed(iocLimit!)})` : legs.length ? venues.join(' + ') : '—';
  const partCount = legs.length;
  const route = partCount ? `${routeVenue} (${partCount} ${partCount === 1 ? 'part' : 'parts'})` : '—';

  const thinWorst = legs
    .filter((l) => l.program === 'predict_pm_amm')
    .flatMap((l) => {
      const p = poolOfLeg(feed.snapshot.pools, l);
      return p ? [{ leg: l, pool: p, ...thinPool(l.qty, p.liquidityL) }] : [];
    })
    .sort((a, b) => b.ratio - a.ratio)
    .find((t) => t.thin);

  return {
    predictNotional, phoenixNotional, lpNotional, externalNotional, predictFee, predictDaoFee, predictCreatorFee,
    usdcFlipFeePerLeg, phoenixFee, feesUsd, ataCount, ataUsd, networkUsd, setupUsd, minOut, maxSlipUsd, closing,
    marginDebit, total, maxPayout, route, routeVenue, partCount, ioc, iocLimit, thinWorst,
  };
}

/** $PREDICT freshness = venue heartbeat AND quote age — a stale pool is never stamped fresh (H12). */
function predictFreshness(feed: FeedState, pool: PredictPool): Pick<ReceiptMarketContext, 'freshness' | 'quoteAgeMs'> {
  const health = feed.snapshot.feeds.find((entry) => entry.source === 'predict_pm_amm');
  const quoteAgeMs = Math.max(0, Date.now() - pool.fetchedAtMs);
  const status = health?.status ?? 'unavailable';
  return { freshness: status === 'fresh' && quoteAgeMs > PREDICT_QUOTE_MAX_AGE_MS ? 'stale' : status, quoteAgeMs };
}

function livePythConfidence(feed: FeedState): number | null {
  const sol = feed.snapshot.oracles.find((o) => o.symbol === 'SOL/USD');
  return feed.sources.oracles === 'live' && sol?.freshness === 'fresh' ? sol.confidence : null;
}

export function capturePredictContext(feed: FeedState, pool: PredictPool, price: number): ReceiptMarketContext {
  return { venue: '$PREDICT', market: pool.title, marketId: pool.address, observedPrice: price, slot: pool.slot, pythConfidence: livePythConfidence(feed), source: feed.sources.pools, ...predictFreshness(feed, pool) };
}

export function captureMarketContext(feed: FeedState, legs: readonly TxLeg[], poolId: string | null): ReceiptMarketContext {
  const sol = feed.snapshot.oracles.find((o) => o.symbol === 'SOL/USD');
  const book = feed.snapshot.book;
  const bookAge = Math.max(0, Date.now() - book.fetchedAtMs);
  const pools = feed.snapshot.pools;
  const predictLegPool = legs.map((l) => poolOfLeg(pools, l)).find(Boolean) ?? pools.find((p) => p.address === poolId) ?? null;
  const phoenixLeg = legs.some((l) => l.program === 'phoenix_rise') || !predictLegPool;
  if (phoenixLeg && feed.sources.book === 'live' && feed.sources.oracles === 'live' && book.freshness === 'fresh' && sol?.freshness === 'fresh') {
    return { venue: 'Phoenix Rise', market: book.symbol, marketId: book.market, observedPrice: book.markPrice, slot: book.slot, pythConfidence: livePythConfidence(feed), freshness: book.freshness, source: 'live', quoteAgeMs: bookAge };
  }
  if (predictLegPool && feed.sources.pools === 'live') {
    return { venue: '$PREDICT', market: predictLegPool.title, marketId: predictLegPool.address, observedPrice: predictLegPool.priceYes, slot: predictLegPool.slot, pythConfidence: livePythConfidence(feed), source: 'live', ...predictFreshness(feed, predictLegPool) };
  }
  return { venue: 'Phoenix Rise', market: book.symbol, marketId: book.market, observedPrice: book.markPrice, slot: book.slot, pythConfidence: sol?.confidence ?? null, freshness: book.freshness, source: 'snapshot', quoteAgeMs: bookAge };
}

export function isSignReady(receiptForCurrent: Receipt | null, wallet: WalletSession | null, owner: string): boolean {
  if (!receiptForCurrent || receiptForCurrent.kind !== 'simulate' || receiptForCurrent.outcome.source !== 'rpc') return false;
  const res = receiptForCurrent.outcome.result;
  return res.ok && !!res.serializedBase64 && !receiptForCurrent.outcome.reason && !!wallet && wallet.kind !== 'demo' && owner === wallet.address;
}

/** The one green button means "protected / safe to go": unprotected perps or non-riskless/offline arbs stay charcoal. */
export function isProtectedOrder(thinWorst: unknown, intent: TicketIntent | null, exitIntent: TicketIntent | null, side: Side, view: ViewId, shieldLeg: TxLeg | null, feedMode: FeedState['mode']): boolean {
  if (thinWorst || intent?.note?.startsWith('Modeled parlay')) return false;
  if (exitIntent) return side === 'sell';
  if (view === 'trade') return !!shieldLeg;
  return !!intent && (intent.riskless ? feedMode === 'live' : view === 'predict');
}

export function computeCtaTitle(exitIntent: TicketIntent | null, side: Side, closing: boolean, intent: TicketIntent | null): string {
  if (exitIntent && side === 'buy') return 'Escape staged — switch to Exit / Sell';
  if (side === 'sell' && !exitIntent && !closing) return 'Nothing to exit yet';
  return intent?.verb ?? intent?.title ?? 'No order staged';
}

export function deriveTicketLabels(
  view: ViewId,
  intent: TicketIntent | null,
  exitIntent: TicketIntent | null,
  side: Side,
  closing: boolean,
  busy: 'simulate' | 'execute' | null,
  signReady: boolean,
  wallet: WalletSession | null,
  deskMode: DeskMode = 'live',
  protectedOrder = false,
) {
  const heading = exitIntent && side === 'sell' ? 'Close position' : view === 'trade' ? 'New order' : 'Order';
  const ctxHint = side === 'sell' && !exitIntent && !closing
    ? view === 'portfolio'
      ? 'Choose Withdraw on the LP calculator to stage a withdrawal'
      : view === 'trade'
        ? 'Click Close position now on the Exit Safety card to close safely'
        : 'No exit order staged for this view.'
    : intent?.subtitle ?? (view === 'learn' ? 'No guaranteed-profit trade right now.' : 'Pick a strategy in the view to stage your order.');
  const isClose = !!exitIntent && side === 'sell';
  const ctaLabel =
    busy === 'simulate'
      ? (deskMode === 'sim' ? 'Simulating…' : 'Previewing…')
      : busy === 'execute'
        ? 'Awaiting wallet…'
        : deskMode === 'sim'
          ? 'Try in Practice'
          : signReady
            ? (isClose ? 'Close position' : protectedOrder ? 'Place shielded' : 'Place order')
            : (isClose ? 'Preview close' : protectedOrder ? 'Preview shield' : 'Preview order');
  const walletHint =
    deskMode === 'sim'
      ? 'Play money ($10,000) · zero wallet needed'
      : wallet && wallet.kind !== 'demo' && signReady
        ? `Ready to sign with ${wallet.name}`
        : wallet && wallet.kind !== 'demo'
          ? `Live mainnet check · sign with ${wallet.name} after preview`
          : 'Live mainnet check · connect wallet to sign';
  return { heading, ctaTitle: computeCtaTitle(exitIntent, side, closing, intent), ctxHint, ctaLabel, walletHint };
}

/** Builds a clean, accurate HistoryEntry (also reused by the 1-tap Share modal) from the staged/executed ticket. */
export function buildTicketHistoryEntry(params: {
  id: string;
  timestampMs: number;
  view: ViewId;
  intent: TicketIntent | null;
  legs: readonly TxLeg[];
  costs: TicketCosts;
  feed: FeedState;
  slot: number;
  status: 'Simulated' | 'Signed';
}): HistoryEntry {
  const { id, timestampMs, view, intent, legs, costs, feed, slot, status } = params;
  const spotPrice = feed.snapshot.book.markPrice;
  const safeSlot = slot || feed.snapshot.book.slot;
  const label = intent?.title ?? 'Staged order';

  // 1. Reduce-only exit
  if (intent?.exclusive || costs.closing) {
    const exitLeg = legs[0];
    return {
      id,
      timestampMs,
      kind: 'shield',
      title: label,
      side: exitLeg?.side ?? 'Exit',
      tone: 'safe',
      stakeUsd: Math.round(exitLeg?.notionalUsd ?? 0),
      outcomeLabel: 'Close position',
      detailLine: costs.iocLimit !== null ? `Limit $${fixed(costs.iocLimit)}` : 'Closes only',
      status,
      slot: safeSlot,
      spotPrice,
    };
  }

  // 2. Trade: SOL-PERP (+ optional Crash Shield / Squeeze Shield)
  if (intent?.perp) {
    const { perp, shield } = intent;
    const isShort = perp.side === 'short';
    const shieldLeg = legs.find((l) => l.program === 'predict_pm_amm' && l.market.includes('(shield)'));
    const hasShield = !!shieldLeg;
    const stakeUsd = Math.round(costs.marginDebit || intent.amount?.value || shield?.maxLossUsd || 0);
    const strike = shield?.strike;
    const shieldUnitPx = shield?.shieldPrice ?? shield?.noPrice ?? 0;
    const shieldCostUsd = hasShield
      ? Math.round((shield ? shield.maxLossUsd * shieldUnitPx : shieldLeg.notionalUsd) * 1.02)
      : 0;
    const worstWith = Math.round(perp.worstWith);
    const worstWithout = Math.round(perp.worstWithout);
    const savedUsd = hasShield ? Math.max(0, worstWith - worstWithout) : 0;
    const perpLeg = legs.find((l) => l.program === 'phoenix_rise');
    const exitLevels = isShort ? feed.snapshot.book.asks : feed.snapshot.book.bids;
    const retainedDepth = exitLevels.reduce((sum, lvl) => sum + Math.max(0, lvl.size) * 0.2, 0);
    const exitCover = perpLeg && perpLeg.qty > 0 ? +(retainedDepth / perpLeg.qty).toFixed(1) : undefined;
    const strikeLabel = strike !== undefined ? `$${fixed(strike, strike % 1 ? 1 : 0)}` : '';
    const boundaryWord = isShort ? 'Ceiling' : 'Floor';
    const sideLabel = isShort ? 'Short' : 'Long';
    return {
      id,
      timestampMs,
      kind: 'shield',
      title: `SOL-PERP ${perp.lev}×${isShort ? ' Short' : ''}${hasShield && strikeLabel ? ` · ${boundaryWord} ${strikeLabel}` : ' · Unshielded'}`,
      side: hasShield ? `${sideLabel} + Shield` : sideLabel,
      tone: hasShield ? 'safe' : isShort ? 'down' : 'up',
      stakeUsd,
      outcomeLabel: hasShield ? `Max loss ${usdSigned(worstWith)}` : `Wipe-out ${usdSigned(worstWithout)}`,
      detailLine: hasShield ? (savedUsd > 0 ? `saves ${usd(savedUsd, 0)}` : `shield ${usd(shieldCostUsd, 0)}`) : 'unprotected trade',
      status,
      slot: safeSlot,
      worstWith,
      worstWithout,
      savedUsd,
      strike,
      spotPrice,
      shieldCostUsd,
      exitCover,
    };
  }

  // 3. Trade: Range Band
  if (view === 'trade' && (label.startsWith('Range Band') || legs.length >= 2)) {
    const stakeUsd = Math.round(costs.predictNotional + costs.predictFee || costs.total);
    const payoutIfWinUsd = Math.round(costs.maxPayout);
    const profitIfWinUsd = Math.round(Math.max(0, payoutIfWinUsd - stakeUsd));
    const multiplier = stakeUsd > 0 && payoutIfWinUsd > 0 ? +(payoutIfWinUsd / stakeUsd).toFixed(2) : undefined;
    return {
      id,
      timestampMs,
      kind: 'range',
      title: label,
      side: 'All or none',
      tone: 'safe',
      stakeUsd,
      outcomeLabel: payoutIfWinUsd > 0 ? `Pays ${usd(payoutIfWinUsd, 0)} inside band` : 'Range simulated',
      detailLine: `${legs.length} atomic ${legs.length === 1 ? 'part' : 'parts'}`,
      status,
      slot: safeSlot,
      payoutIfWinUsd,
      profitIfWinUsd,
      multiplier,
      spotPrice,
    };
  }

  // 4. Predict / Protect / LP
  const primaryLeg = legs.find((l) => l.program === 'predict_pm_amm') ?? legs[0];
  const pool = primaryLeg ? poolOfLeg(feed.snapshot.pools, primaryLeg) : undefined;
  const isNo = !!primaryLeg && /\bNO\b|ToNo/i.test(primaryLeg.side);
  const entryPrice = primaryLeg?.price ?? (pool ? (isNo ? pool.priceNo : pool.priceYes) : 0.5);
  const rawStake = costs.predictNotional || costs.lpNotional || costs.total || primaryLeg?.notionalUsd || 0;
  const stakeUsd = rawStake >= 1 ? Math.round(rawStake) : +rawStake.toFixed(2);
  const rawPayout = costs.maxPayout || (entryPrice > 0 ? rawStake / entryPrice : 0);
  const payoutIfWinUsd = rawPayout >= 1 ? Math.round(rawPayout) : +rawPayout.toFixed(2);
  const rawProfit = Math.max(0, rawPayout - rawStake);
  const profitIfWinUsd = rawProfit >= 1 ? Math.round(rawProfit) : +rawProfit.toFixed(2);
  const multiplier = rawStake > 0 && rawPayout > 0 ? +(rawPayout / rawStake).toFixed(2) : undefined;
  const marketProb = pool?.priceYes ?? (isNo ? 1 - entryPrice : entryPrice);

  return {
    id,
    timestampMs,
    kind: 'predict',
    title: pool ? formatShortPoolTitle(pool.title) : label,
    side: primaryLeg ? `${isNo ? 'NO' : 'YES'} @ ${Math.round(entryPrice * 100)}¢` : 'Order',
    tone: isNo ? 'down' : 'up',
    stakeUsd,
    outcomeLabel: profitIfWinUsd > 0 ? `+${usd(profitIfWinUsd, profitIfWinUsd >= 1 ? 0 : 2)} if ${isNo ? 'NO' : 'YES'}` : (intent?.verb ?? 'Simulated'),
    detailLine: legs.length > 1 ? `${legs.length} parts · ${usd(stakeUsd, stakeUsd >= 1 ? 0 : 2)} stake` : `Payout ${usd(payoutIfWinUsd, payoutIfWinUsd >= 1 ? 0 : 2)}`,
    status,
    slot: safeSlot,
    marketProb,
    payoutIfWinUsd,
    profitIfWinUsd,
    multiplier,
    poolAddress: pool?.address ?? primaryLeg?.poolAddress,
    spotPrice,
  };
}

export const solOraclePrice = (feed: FeedState): number =>
  feed.snapshot.oracles.find((o) => o.symbol === 'SOL/USD')?.price ?? 0;

export const defaultSideForIntent = (intent: TicketIntent | null): Side =>
  intent?.exclusive || intent?.legs.some((l) => l.side === 'WITHDRAW') ? 'sell' : 'buy';

async function resolveExecuteSign(signer: WalletSession | null, outcome: SimulationOutcome, capturedOwner: string): Promise<{ status: string; signed?: string }> {
  if (!signer) return { status: 'Not signed — no wallet connected. Connect a wallet or switch to Practice mode.' };
  if (signer.kind === 'demo') return { status: 'Practice mode — preview receipt only, nothing signed.' };
  if (outcome.source !== 'rpc' || !outcome.result.ok) return { status: 'Not signed — only a successful live RPC simulation may be signed.' };
  if (capturedOwner !== signer.address) return { status: 'Not signed — simulated payer does not exactly match the connected wallet.' };
  if (!outcome.result.serializedBase64) return { status: `${signer.name} connected, but solana-bus returned no serialized transaction to sign.` };
  try {
    const signed = await signOnly(signer, outcome.result.serializedBase64);
    return { signed, status: `Signed by ${signer.name}. Broadcast is disabled in this local build.` };
  } catch (e) {
    return { status: `Signature not obtained: ${e instanceof Error ? e.message : 'rejected'}` };
  }
}

/** Runs simulation + optional wallet sign-only step, returning null if any stale-state guard tripped. */
export async function executeTicketRun(
  kind: 'simulate' | 'execute',
  capturedIntent: TxIntent,
  context: ReceiptMarketContext,
  getLatestWallet: () => WalletSession | null,
  isStale: () => boolean,
): Promise<Receipt | null> {
  const outcome = await simulateTx(capturedIntent);
  if (isStale()) return null;
  let status = outcome.source === 'rpc' ? outcome.reason ?? 'Simulated against mainnet RPC' : 'Local estimate — no RPC simulation';
  let signed: string | undefined;
  if (kind === 'execute') {
    const res = await resolveExecuteSign(getLatestWallet(), outcome, capturedIntent.owner);
    if (isStale()) return null;
    status = res.status;
    signed = res.signed;
  }
  return { kind, outcome, signed, status, intent: capturedIntent, context };
}
