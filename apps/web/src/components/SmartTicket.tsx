import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadLeanReceipt, useFeed, type LeanReceiptLoad } from '../data/adapter';
import { computeProfileStats, entryToSharePayload } from '../data/history';
import { shortAddr } from '../data/wallet';
import { useApp } from '../store';
import { Icon, Pill, Seg } from '../ui';
import { QuantReceiptDrawer } from './ticket/QuantReceiptDrawer';
import { SimDrawer } from './ticket/SimDrawer';
import {
  AccountSummaryHeader,
  AdvancedCostList,
  AdvancedSlippageHeader,
  AmountOrExitSection,
  CrashShieldRow,
  StagedContextDetails,
  ThinPoolWarning,
  TicketCtaBar,
  TicketReceiptSummary,
} from './ticket/TicketSections';
import { UnsignedPoolAndJitoPanel } from './ticket/UnsignedPoolAndJitoPanel';
import {
  buildStagedTx,
  buildTicketHistoryEntry,
  captureMarketContext,
  computeTicketCosts,
  defaultSideForIntent,
  deriveTicketLabels,
  executeTicketRun,
  formatAmountDisplay,
  isProtectedOrder,
  isSignReady,
  parseAmountInput,
  solOraclePrice,
  type Receipt,
  type ReceiptMarketContext,
  type Side,
  type TicketCosts,
} from './ticket/ticketCosts';

/** Brief hold (ms) across a slider drag through marketP ($0 stake) so ThinPoolWarning does not blink off/on for 1 frame. */
const THIN_CROSSOVER_HOLD_MS = 240;

/**
 * One persistent ticket for every view. It renders into the active view's right-column slot (a portal), so its
 * state and its async-race guards survive view switches; views own what is staged, the ticket owns execution.
 */
export function SmartTicket() {
  const feed = useFeed();
  const { view, intent: rawIntent, wallet, shieldOn, setShieldOn, poolId, ticketSlot, deskMode, history, recordHistory, openShare } = useApp();
  const intent = rawIntent?.view === view ? rawIntent : null;
  const [side, setSide] = useState<Side>('buy');
  const [amountText, setAmountText] = useState<string | null>(null);
  const [slipBps, setSlipBps] = useState(50);
  const [busy, setBusy] = useState<'simulate' | 'execute' | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [drawer, setDrawer] = useState<'sim' | 'quant' | null>(null);
  const [leanReceipt, setLeanReceipt] = useState<LeanReceiptLoad | null>(null);
  const [capturedQuote, setCapturedQuote] = useState<ReceiptMarketContext | null>(null);
  const [advOpen, setAdvOpen] = useState(false);

  const editingRef = useRef(false);
  const lastEmittedValueRef = useRef<number | null>(null);
  const userEditedAmountRef = useRef(false);
  const prevAmountSyncRef = useRef<{ view: typeof view; poolId: string | null; side: Side; value: number | undefined }>({
    view,
    poolId,
    side,
    value: intent?.amount?.value,
  });
  const lastThinRef = useRef<{ key: string; thinWorst: NonNullable<TicketCosts['thinWorst']> } | null>(null);
  const [thinHoldExpired, setThinHoldExpired] = useState(false);

  // Synchronously reset userEditedAmountRef on view/pool/side switch or programmatic amount change so dragging
  // the Predict odds slider across marketP ($0 stake) never flashes #ticket-amount-error for 1 frame before effects run.
  const prevSync = prevAmountSyncRef.current;
  const contextChanged = prevSync.view !== view || prevSync.poolId !== poolId || prevSync.side !== side;
  const valueChangedProgrammatically =
    !editingRef.current
    && intent?.amount?.value !== prevSync.value
    && (intent?.amount?.value === undefined || intent.amount.value !== lastEmittedValueRef.current);
  if (contextChanged) {
    editingRef.current = false;
    lastEmittedValueRef.current = null;
    userEditedAmountRef.current = false;
  } else if (valueChangedProgrammatically) {
    userEditedAmountRef.current = false;
  }
  prevAmountSyncRef.current = { view, poolId, side, value: intent?.amount?.value };

  // A staged reduce-only exit flips the ticket to Exit / Sell; a new view starts on Shield / Buy.
  useEffect(() => setSide(defaultSideForIntent(intent)), [intent?.view, intent?.exclusive, intent?.legs[0]?.side]);
  // Reset any in-progress raw text when switching views, pools, or order sides.
  useEffect(() => {
    editingRef.current = false;
    lastEmittedValueRef.current = null;
    userEditedAmountRef.current = false;
    setAmountText(null);
  }, [intent?.view, poolId, side]);
  // Follow external amount updates (sliders, view presets) only when not actively typing.
  useEffect(() => {
    if (editingRef.current) return;
    if (intent?.amount?.value !== undefined && intent.amount.value === lastEmittedValueRef.current) return;
    lastEmittedValueRef.current = null;
    userEditedAmountRef.current = false;
    setAmountText(null);
  }, [intent?.amount?.value]);

  const solPrice = solOraclePrice(feed);
  const livePools = feed.sources.pools === 'live' ? feed.snapshot.pools : undefined;
  const { exitIntent, shieldLeg, legs, txIntent } = buildStagedTx(intent, side, shieldOn, wallet?.address, slipBps, livePools);
  const stagedPoolId = legs.find((l) => l.program === 'predict_pm_amm' && l.poolAddress)?.poolAddress ?? null;
  const txIntentSignature = JSON.stringify(txIntent);
  const receiptForCurrent = receipt && !receipt.detached && JSON.stringify(receipt.intent) === txIntentSignature ? receipt : null;
  const costs = computeTicketCosts(feed, intent, txIntent, receiptForCurrent, solPrice);

  /* ---------- H2 async-race guards: refs always hold the latest render's state ---------- */
  const runIdRef = useRef(0);
  const amountIsValidRef = useRef(true);
  const latestWalletRef = useRef(wallet);
  const latestIntentSigRef = useRef(txIntentSignature);
  const latestViewRef = useRef(view);
  latestWalletRef.current = wallet;
  latestIntentSigRef.current = txIntentSignature;
  latestViewRef.current = view;
  // Unmounting voids every in-flight run: nothing may reach signOnly() after the ticket is gone.
  useEffect(() => () => { runIdRef.current++; }, []);

  /* ---------- Amount (single unified parser — CWE-450 fix) ---------- */
  const amountSpec = side === 'buy' && !exitIntent ? intent?.amount : undefined;
  const perp = view === 'trade' && !exitIntent ? intent?.perp : undefined;
  const amountRaw = amountText ?? (amountSpec ? formatAmountDisplay(amountSpec.value) : '');
  const parsedAmount = amountSpec ? parseAmountInput(amountRaw, amountSpec.max) : null;
  const amountValid = parsedAmount ? parsedAmount.valid : true;
  const amountError = parsedAmount ? parsedAmount.error : null;
  amountIsValidRef.current = !amountError;
  // Suppress the red error banner when dragging the Predict odds slider across marketP ($0 recommended stake),
  // while keeping CTA disabled and still showing #ticket-amount-error for any explicit user input edit.
  const suppressProgrammaticZeroError =
    view === 'predict' && !!amountSpec && amountSpec.value <= 0 && !userEditedAmountRef.current;
  const visibleAmountError = suppressProgrammaticZeroError ? null : amountError;

  // Hold the active thin-pool warning across a transient slider crossing at marketP ($0 stake) so the card height
  // does not bounce/blink for 1 frame; clears cleanly if the user pauses at marketP or switches pool/view.
  const thinPoolKey = `${view}:${poolId ?? ''}:${side}`;
  if (costs.thinWorst) {
    lastThinRef.current = { key: thinPoolKey, thinWorst: costs.thinWorst };
  } else if (!suppressProgrammaticZeroError || lastThinRef.current?.key !== thinPoolKey) {
    lastThinRef.current = null;
  }
  const holdingThinDuringZeroCross =
    !costs.thinWorst
    && suppressProgrammaticZeroError
    && !thinHoldExpired
    && lastThinRef.current?.key === thinPoolKey;
  const displayedThinWorst = costs.thinWorst ?? (holdingThinDuringZeroCross ? lastThinRef.current?.thinWorst : undefined);

  useEffect(() => {
    if (costs.thinWorst || !suppressProgrammaticZeroError) {
      if (thinHoldExpired) setThinHoldExpired(false);
      return;
    }
    if (lastThinRef.current?.key !== thinPoolKey) return;
    const timer = window.setTimeout(() => {
      lastThinRef.current = null;
      setThinHoldExpired(true);
    }, THIN_CROSSOVER_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [costs.thinWorst, suppressProgrammaticZeroError, thinPoolKey, thinHoldExpired]);

  const setAmount = (text: string) => {
    userEditedAmountRef.current = true;
    setAmountText(text);
    if (!amountSpec) return;
    const parsed = parseAmountInput(text, amountSpec.max);
    if (parsed.valid && parsed.value !== null) {
      lastEmittedValueRef.current = parsed.value;
      amountSpec.onChange(parsed.value);
    }
  };

  const onAmountFocus = () => {
    // Preserve native focus selection/caret (mutating input value on focus collapses Tab/select-all).
    editingRef.current = true;
  };

  const formatAmountOnBlur = () => {
    editingRef.current = false;
    lastEmittedValueRef.current = null;
    if (parsedAmount?.valid && parsedAmount.value !== null) {
      setAmountText(formatAmountDisplay(parsedAmount.value));
    }
  };

  const signReady = isSignReady(receiptForCurrent, wallet, txIntent.owner);
  const protectedOrder =
    legs.length > 0
    && (!amountSpec || amountSpec.value > 0)
    && amountValid
    && isProtectedOrder(displayedThinWorst, intent, exitIntent, side, view, shieldLeg, feed.mode);
  const hasShield = view === 'trade' && !exitIntent && side === 'buy' && !!shieldLeg;
  const labels = deriveTicketLabels(view, intent, exitIntent, side, costs.closing, busy, signReady, wallet, deskMode, hasShield);

  const openSimulationReceipt = (context: ReceiptMarketContext, next: Receipt) => {
    setCapturedQuote(context);
    setReceipt(next);
    setDrawer('sim');
    // Auto-record every completed dry-run preview or signed/RPC order so Profile & History updates live.
    const succeeded = next.outcome.source === 'local-preview' || next.outcome.result.ok;
    if (succeeded && next.intent.legs.length > 0) {
      const now = Date.now();
      const entryCosts = next.detached ? computeTicketCosts(feed, null, next.intent, next, solPrice) : costs;
      const entry = buildTicketHistoryEntry({
        id: `run-${now}-${next.kind}`,
        timestampMs: now,
        view: next.detached ? 'predict' : view,
        intent: next.detached ? null : intent,
        legs: next.intent.legs,
        costs: entryCosts,
        feed,
        slot: context.slot,
        status: next.signed ? 'Signed' : 'Simulated',
      });
      recordHistory(entry);
    }
  };

  const openShareSetup = () => {
    if (!legs.length) return;
    const context = captureMarketContext(feed, legs, poolId);
    const entry = buildTicketHistoryEntry({
      id: `share-${Date.now()}`,
      timestampMs: Date.now(),
      view,
      intent,
      legs,
      costs,
      feed,
      slot: context.slot,
      status: receiptForCurrent?.signed ? 'Signed' : 'Simulated',
    });
    const stats = computeProfileStats(history);
    const handle = wallet && wallet.kind !== 'demo' ? shortAddr(wallet.address) : 'Guest';
    openShare({ ...entryToSharePayload(entry, deskMode, handle, stats.tierLabel), isSample: false });
  };

  const run = async (kind: 'simulate' | 'execute') => {
    if (!amountIsValidRef.current) return;
    const runId = ++runIdRef.current;
    const capturedOwner = wallet?.address;
    const capturedSig = txIntentSignature;
    const capturedView = view;
    const isStale = () =>
      !amountIsValidRef.current || runId !== runIdRef.current || latestWalletRef.current?.address !== capturedOwner
      || latestIntentSigRef.current !== capturedSig || latestViewRef.current !== capturedView;
    setBusy(kind);
    try {
      const context = captureMarketContext(feed, legs, poolId);
      const next = await executeTicketRun(kind, txIntent, context, () => latestWalletRef.current, isStale);
      if (next) openSimulationReceipt(context, next);
    } finally {
      setBusy(null);
    }
  };

  const openQuantReceipt = () => {
    setDrawer('quant');
    setCapturedQuote(captureMarketContext(feed, legs, poolId));
    void loadLeanReceipt().then(setLeanReceipt);
  };
  const closeDrawer = () => setDrawer(null);

  const onSideChange = (v: Side) => {
    if (v === 'buy' && exitIntent?.onCancel) exitIntent.onCancel();
    setSide(v);
  };

  const body = (
    <section
      className="card ticket"
      data-tour="ticket"
      data-component="order-ticket"
      data-beam={protectedOrder ? 'emerald' : undefined}
      aria-label="Order ticket"
    >
      <div className="card-h">
        <h2>{labels.heading}</h2>
        {perp && (
          <span className="row" style={{ gap: 6 }}>
            <Pill tone={perp.side === 'short' ? 'down' : 'up'}>
              <span aria-hidden="true">{perp.side === 'short' ? '▼' : '▲'}</span> {perp.side === 'short' ? 'Short' : 'Long'} {perp.lev}×
            </Pill>
            <Pill tone="venue">Phoenix Rise</Pill>
          </span>
        )}
      </div>
      <div className="tk-side">
        <Seg
          label="Order side"
          value={side}
          onChange={onSideChange}
          options={
            view === 'portfolio'
              ? [{ value: 'buy', label: 'Deposit' }, { value: 'sell', label: 'Withdraw' }]
              : [{ value: 'buy', label: view === 'trade' ? 'Shield / Buy' : 'Buy' }, { value: 'sell', label: 'Exit / Sell' }]
          }
        />
      </div>

      <AmountOrExitSection amountSpec={amountSpec} amountRaw={amountRaw} amountValid={!visibleAmountError} amountError={visibleAmountError} onAmountChange={setAmount} onAmountFocus={onAmountFocus} onAmountBlur={formatAmountOnBlur} exitIntent={exitIntent} side={side} deskMode={deskMode} wallet={wallet} />
      {view === 'trade' && side === 'buy' && !exitIntent && !!perp && (
        <CrashShieldRow perp={perp} shield={intent?.shield} shieldLeg={shieldLeg} shieldOn={shieldOn} setShieldOn={setShieldOn} />
      )}
      <ThinPoolWarning thinWorst={displayedThinWorst} legCount={legs.length} zeroStakeHold={holdingThinDuringZeroCross} />
      <StagedContextDetails amountSpec={amountSpec} intent={intent} ctaTitle={labels.ctaTitle} ctxHint={labels.ctxHint} legs={legs} />
      <TicketReceiptSummary costs={costs} takerFeeBps={feed.snapshot.book.takerFeeBps} perp={perp} shieldOn={shieldOn} shieldLeg={shieldLeg} intent={intent} />
      <TicketCtaBar
        protectedOrder={protectedOrder}
        legCount={legs.length}
        busy={busy}
        amountError={amountError}
        signReady={signReady}
        deskMode={deskMode}
        ctaLabel={labels.ctaLabel}
        walletHint={labels.walletHint}
        onRun={(kind) => void run(kind)}
        onShare={openShareSetup}
        onOpenReceipt={openQuantReceipt}
      />

      <div className="tk-acct">
        <AccountSummaryHeader view={view} perp={perp} deskMode={deskMode} wallet={wallet} />
        <details className="tk-adv" onToggle={(e) => setAdvOpen(e.currentTarget.open)}>
          <summary className="disclosure">
            <span className="chev"><Icon.Chevron /></span>
            <span style={{ flex: 1 }}>Advanced &amp; tx details</span>
            <span className="micro faint num">slippage {slipBps / 100}%</span>
          </summary>
          <div className="stack tight" style={{ paddingTop: 6 }}>
            <AdvancedSlippageHeader costs={costs} slipBps={slipBps} setSlipBps={setSlipBps} />
            <AdvancedCostList costs={costs} slipBps={slipBps} />
            <UnsignedPoolAndJitoPanel
              advOpen={advOpen}
              feed={feed}
              poolId={poolId}
              stagedPoolId={stagedPoolId}
              solPrice={solPrice}
              view={view}
              wallet={wallet}
              runIdRef={runIdRef}
              latestWalletRef={latestWalletRef}
              latestViewRef={latestViewRef}
              onSimulated={openSimulationReceipt}
            />
          </div>
        </details>
      </div>
    </section>
  );

  return (
    <>
      {ticketSlot && createPortal(body, ticketSlot)}
      <SimDrawer receipt={drawer === 'sim' ? receipt : null} onClose={closeDrawer} />
      <QuantReceiptDrawer
        open={drawer === 'quant'}
        onClose={closeDrawer}
        feed={feed}
        intent={txIntent}
        transactionReceipt={receipt}
        quoteContext={capturedQuote}
        leanReceipt={leanReceipt}
      />
    </>
  );
}
