/** Pool simulator & Jito/MEV bundle planning panels inside Advanced / Inspect Tx. */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { JitoBundlePlanResult, JitoTelemetrySnapshot, PredictPool } from '@galahad/shared-types';
import {
  fetchJitoTelemetry,
  parseU64,
  planWalletlessPredictJitoBundle,
  PUBLIC_SIMULATION_PAYER,
  simulateWalletlessPredictSwap,
  type FeedState,
  type TxIntent,
  type WalletlessPredictSwap,
} from '../../data/adapter';
import type { WalletSession } from '../../data/wallet';
import type { ViewId } from '../../store';
import { Badge, Info } from '../../ui';
import {
  capturePredictContext,
  compactK,
  formatTipSol,
  JITO_TELEMETRY_POLL_MS,
  LAMPORTS,
  type Receipt,
  type ReceiptMarketContext,
} from './ticketCosts';

type Direction = WalletlessPredictSwap['leg']['direction'];

function validateUnsignedInputs(poolsLive: boolean, pool: PredictPool | undefined, amountIn: bigint | null, minOut: bigint | null): string | null {
  if (!poolsLive) return 'Live $PREDICT pools are unavailable; snapshot addresses are never submitted.';
  if (!pool) return 'Select a live $PREDICT pool.';
  if (amountIn === null || minOut === null) return 'Amount in and min output must be integers in [1, 2^64 − 1] — nothing was sent.';
  return null;
}

function buildUnsignedSwapPayload(feed: FeedState, pool: PredictPool, direction: Direction, amountIn: bigint, minOut: bigint) {
  const isNo = direction === 'usdcToNo' || direction === 'noToUsdc' || direction === 'noToYes';
  const price = isNo ? pool.priceNo : pool.priceYes;
  const usdcIn = Number(amountIn) / 1e6;
  const leg = { market: pool.address, direction, amountIn: amountIn.toString(), minOutput: minOut.toString() };
  const request: WalletlessPredictSwap = { kind: 'predictSwap', payer: PUBLIC_SIMULATION_PAYER, leg };
  const intent: TxIntent = {
    label: `${direction} · ${amountIn} input units · min ${minOut} output units · ${pool.title}`,
    owner: PUBLIC_SIMULATION_PAYER,
    legs: [{
      venue: 'predict_pm_amm', program: 'predict_pm_amm', market: pool.address, side: direction, qty: usdcIn, price, notionalUsd: usdcIn,
      mint: direction === 'usdcToNo' || direction === 'noToUsdc' ? pool.noMint : pool.yesMint,
    }],
    slippageBps: 0,
  };
  return { request, intent, context: capturePredictContext(feed, pool, price) };
}

function JitoPlanSummary({ plan }: { plan: JitoBundlePlanResult }) {
  const headline = plan.abortedByEvCap
    ? `EV-cap abort: ${plan.abortReason ?? 'below 1,000-lamport Jito floor'}`
    : plan.ok
      ? `Bundle ready · −${plan.priorityFeeSavingsPct.toFixed(0)}% CU · ${plan.rankBoostVsMax.toFixed(2)}×`
      : `Bundle plan error: ${plan.error ?? 'simulation failed'}`;
  const guardsOk = plan.dontFrontInjected && plan.altTipGuardPassed;
  return (
    <div className="stack tight">
      <div className="note" data-tone={plan.ok ? 'success' : 'warning'} title={plan.ok ? 'Broadcast disabled' : undefined}>
        <span className="dot" data-tone={plan.ok ? 'success' : 'warning'} />
        <span className="num">{headline}</span>
      </div>
      <dl className="kv tk-kv">
        <div><dt>Size</dt><dd className="num">{(plan.txBytes ?? 0).toLocaleString('en-US')} / {plan.maxPacketBytes.toLocaleString('en-US')} B · {plan.bundleTxCount} tx</dd></div>
        <div><dt>Tip / Prio</dt><dd className="num">{plan.jitoTipLamports.toLocaleString('en-US')} L · {plan.computeUnitPriceMicroLamports.toLocaleString('en-US')} µL/CU</dd></div>
        <div title={`Tip lane ${plan.tipAccount}`}>
          <dt>Guards</dt>
          <dd className={guardsOk ? 'num' : 'num warn'}>
            {plan.dontFrontInjected ? 'jitodontfront' : 'unprotected'} · {plan.altTipGuardPassed ? 'No-ALT' : 'ALT fail'}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function JitoMevCard({ telemetry, plan, planError }: { telemetry: JitoTelemetrySnapshot | null; plan: JitoBundlePlanResult | null; planError: string | null }) {
  const tipHealth = telemetry?.health.tipFloor;
  const badgeTone = tipHealth === 'fresh' ? 'success' : tipHealth === 'stale' ? 'warning' : undefined;
  const badgeText = tipHealth === 'fresh' ? 'Live' : tipHealth === 'stale' ? 'Stale' : 'Offline';
  const tipFloorText = telemetry && telemetry.tipFloor.status !== 'unavailable'
    ? `${formatTipSol(telemetry.tipFloor.p50Sol)} / ${formatTipSol(telemetry.tipFloor.p75Sol)} SOL` : 'Offline';
  const prioText = telemetry && telemetry.phoenixPriorityFees.status === 'fresh'
    ? `${telemetry.phoenixPriorityFees.p75MicroLamports.toLocaleString('en-US')} µL/CU` : 'Offline';
  const cuBudgetText = plan && plan.pass1UnitsConsumed
    ? `${compactK(plan.pass1UnitsConsumed)} → ${compactK(plan.tightCuLimit)} · ${plan.rankBoostVsMax.toFixed(2)}×` : 'Tight (1.1×)';

  return (
    <div className="stack tight tk-unsigned" aria-label="Jito and MEV">
      <div className="row between">
        <span className="row" style={{ gap: 2 }}>
          <span className="label">Jito &amp; MEV</span>
          <Info label="How Jito bundles and MEV protection work" wide>
            <span><b>No-frontrun:</b> a read-only <span className="num">jitodontfront</span> account lock plus an in-transaction atomic tip, rotated across 8 Jito tip lanes. No address lookup tables touch the tip (NO-ALT guard).</span>
            <span><b>Dual-path:</b> 70% SWQoS priority fee, 30% Jito tip. The tip is EV-capped and the plan aborts below 1,000 lamports.</span>
            <span><b>CU budget:</b> pass 1 simulates, pass 2 sets the limit to 1.10× consumed + 150 CU, a 2×–3.4× tip-per-CU rank boost over a 1.4M default.</span>
            {telemetry?.phoenixPriorityFees.status === 'fresh' && (
              <span className="micro faint num">
                Priority sample: {telemetry.phoenixPriorityFees.nonZeroSlots}/{telemetry.phoenixPriorityFees.totalSlots} slots non-zero
                {telemetry.tipFloor.status !== 'unavailable' && ` · tip p95 ${formatTipSol(telemetry.tipFloor.p95Sol)} SOL`}
              </span>
            )}
          </Info>
        </span>
        <Badge tone={badgeTone} title={tipHealth === 'fresh' ? `${telemetry?.tipAccounts.length} tip lanes` : undefined}>{badgeText}</Badge>
      </div>
      <dl className="kv tk-kv">
        <div><dt>Tip p50 / p75</dt><dd className="num">{tipFloorText}</dd></div>
        <div><dt>Priority p75</dt><dd className="num">{prioText}</dd></div>
        <div><dt>CU budget</dt><dd className="num">{cuBudgetText}</dd></div>
        <div><dt>MEV shield</dt><dd>No-frontrun · Dual-path</dd></div>
      </dl>
      {planError && <span className="micro warn">{planError}</span>}
      {plan && <JitoPlanSummary plan={plan} />}
    </div>
  );
}

export function UnsignedPoolAndJitoPanel({
  advOpen, feed, poolId, stagedPoolId = null, solPrice, view, wallet, runIdRef, latestWalletRef, latestViewRef, onSimulated,
}: {
  advOpen: boolean;
  feed: FeedState;
  poolId: string | null;
  stagedPoolId?: string | null;
  solPrice: number;
  view: ViewId;
  wallet: WalletSession | null;
  runIdRef: MutableRefObject<number>;
  latestWalletRef: MutableRefObject<WalletSession | null>;
  latestViewRef: MutableRefObject<ViewId>;
  onSimulated: (context: ReceiptMarketContext, receipt: Receipt) => void;
}) {
  const [unsignedPoolId, setUnsignedPoolId] = useState('');
  const [unsignedDirection, setUnsignedDirection] = useState<Direction>('usdcToYes');
  const [unsignedAmountIn, setUnsignedAmountIn] = useState('10000');
  const [unsignedMinOutput, setUnsignedMinOutput] = useState('1');
  const [unsignedBusy, setUnsignedBusy] = useState(false);
  const [unsignedError, setUnsignedError] = useState<string | null>(null);
  const [jitoTelemetry, setJitoTelemetry] = useState<JitoTelemetrySnapshot | null>(null);
  const [jitoPlanBusy, setJitoPlanBusy] = useState(false);
  const [jitoPlan, setJitoPlan] = useState<JitoBundlePlanResult | null>(null);
  const [jitoPlanError, setJitoPlanError] = useState<string | null>(null);

  const userPickedPoolRef = useRef(false);
  const poolsLive = feed.sources.pools === 'live';
  const unsignedPools = useMemo(() => (poolsLive ? [...feed.snapshot.pools].sort((a, b) => a.title.localeCompare(b.title)) : []), [feed.snapshot.pools, poolsLive]);
  const preferredPoolId = poolId ?? stagedPoolId ?? null;
  const unsignedPool =
    unsignedPools.find((p) => p.address === unsignedPoolId)
    ?? unsignedPools.find((p) => p.address === preferredPoolId)
    ?? unsignedPools[0];

  useEffect(() => {
    userPickedPoolRef.current = false;
  }, [preferredPoolId]);

  useEffect(() => {
    if (!unsignedPools.length) return;
    if (!userPickedPoolRef.current && preferredPoolId && unsignedPools.some((p) => p.address === preferredPoolId)) {
      if (unsignedPoolId !== preferredPoolId) setUnsignedPoolId(preferredPoolId);
      return;
    }
    if (!unsignedPoolId) {
      setUnsignedPoolId((unsignedPools.find((p) => p.address === preferredPoolId) ?? unsignedPools[0]).address);
    }
  }, [unsignedPoolId, unsignedPools, preferredPoolId]);

  const unsignedSig = `${unsignedPool?.address ?? ''}|${unsignedDirection}|${unsignedAmountIn}|${unsignedMinOutput}`;
  const latestUnsignedSigRef = useRef(unsignedSig);
  latestUnsignedSigRef.current = unsignedSig;

  // Lazily fetch live Jito tip_floor + Phoenix priority fees only while Advanced / Inspect Tx is open.
  useEffect(() => {
    if (!advOpen) return;
    let cancelled = false;
    const poll = () => void fetchJitoTelemetry().then((next) => { if (!cancelled) setJitoTelemetry(next); });
    poll();
    if (feed.mode === 'snapshot') return () => { cancelled = true; };
    const timer = window.setInterval(poll, JITO_TELEMETRY_POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [advOpen, feed.mode]);

  useEffect(() => { setJitoPlan(null); setJitoPlanError(null); }, [unsignedSig]);

  const amountInU64 = parseU64(unsignedAmountIn);
  const minOutputU64 = parseU64(unsignedMinOutput);
  const inputsInvalid = amountInU64 === null || minOutputU64 === null;
  const actionsDisabled = unsignedBusy || jitoPlanBusy || !poolsLive || !unsignedPool || inputsInvalid;

  const isStale = (runId: number, capturedSig: string, capturedView: ViewId, capturedOwner?: string, checkOwner = false) =>
    runId !== runIdRef.current || latestUnsignedSigRef.current !== capturedSig || latestViewRef.current !== capturedView
    || (checkOwner && latestWalletRef.current?.address !== capturedOwner);

  const runUnsignedPredict = async () => {
    setUnsignedError(null);
    const err = validateUnsignedInputs(poolsLive, unsignedPool, amountInU64, minOutputU64);
    if (err || !unsignedPool || amountInU64 === null || minOutputU64 === null) return setUnsignedError(err);

    const { request, intent, context } = buildUnsignedSwapPayload(feed, unsignedPool, unsignedDirection, amountInU64, minOutputU64);
    const runId = ++runIdRef.current;
    const capturedOwner = wallet?.address;
    const capturedView = view;
    const capturedSig = unsignedSig;
    setUnsignedBusy(true);
    try {
      const outcome = await simulateWalletlessPredictSwap(request);
      if (isStale(runId, capturedSig, capturedView, capturedOwner, true)) return;
      const status = outcome.source === 'rpc'
        ? `Unsigned mainnet RPC simulation · public payer ${PUBLIC_SIMULATION_PAYER.slice(0, 4)}…${PUBLIC_SIMULATION_PAYER.slice(-4)}`
        : 'Unsigned preview unavailable — no wallet, signature, or transaction was produced.';
      onSimulated(context, { kind: 'simulate', outcome, status, intent, context, detached: true });
    } finally {
      setUnsignedBusy(false);
    }
  };

  const runJitoBundlePlan = async () => {
    setJitoPlanError(null);
    const err = validateUnsignedInputs(poolsLive, unsignedPool, amountInU64, minOutputU64);
    if (err || !unsignedPool || amountInU64 === null || minOutputU64 === null) return setJitoPlanError(err);

    const effectiveSolUsd = solPrice > 1 ? solPrice : 61.5;
    const expectedValueLamports = Math.max(50_000, Math.round((Number(amountInU64) / 1e6 / effectiveSolUsd) * LAMPORTS));
    const runId = ++runIdRef.current;
    const capturedView = view;
    const capturedSig = unsignedSig;
    setJitoPlanBusy(true);
    try {
      const outcome = await planWalletlessPredictJitoBundle({
        kind: 'predictSwap',
        payer: PUBLIC_SIMULATION_PAYER,
        leg: { market: unsignedPool.address, direction: unsignedDirection, amountIn: amountInU64.toString(), minOutput: minOutputU64.toString() },
        expectedValueLamports,
        evCapRatio: 0.40,
        tipPercentile: 0.75,
        tightenFactor: 1.10,
        dualPathSwqos: true,
        useJitoDontFront: true,
      });
      if (isStale(runId, capturedSig, capturedView)) return;
      if (!outcome.ok) { setJitoPlan(null); setJitoPlanError(outcome.error); return; }
      setJitoPlan(outcome.plan);
      if (outcome.plan.tipFloor.status !== 'unavailable') {
        setJitoTelemetry((prev) => (prev ? { ...prev, tipFloor: outcome.plan.tipFloor } : prev));
      }
    } finally {
      setJitoPlanBusy(false);
    }
  };

  return (
    <>
      <div className="stack tight tk-unsigned">
        <div className="row between">
          <span className="row" style={{ gap: 2 }}>
            <span className="label">Pool simulator</span>
            <Info label="About the pool simulator">
              <span>Simulates this exact pool on mainnet via solana-bus with a public payer. No wallet, signature or broadcast.</span>
              <span className="micro faint" style={{ overflowWrap: 'anywhere' }}>
                Public payer <span className="num">{PUBLIC_SIMULATION_PAYER}</span> · unsigned, never signable.
              </span>
            </Info>
          </span>
          <Badge tone={poolsLive ? 'success' : 'warning'}>{poolsLive ? `${unsignedPools.length} live` : 'Offline'}</Badge>
        </div>
        <label className="field">
          <span className="micro muted">Pool</span>
          <select
            className="select"
            aria-label="Live $PREDICT pool"
            value={unsignedPool?.address ?? ''}
            onChange={(e) => {
              userPickedPoolRef.current = true;
              setUnsignedPoolId(e.target.value);
            }}
            disabled={!unsignedPools.length}
          >
            {unsignedPools.map((pool) => <option key={pool.address} value={pool.address}>{pool.title}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="micro muted">Side</span>
          <select className="select" value={unsignedDirection} onChange={(e) => setUnsignedDirection(e.target.value as Direction)}>
            <option value="usdcToYes">USDC → YES</option>
            <option value="usdcToNo">USDC → NO</option>
          </select>
        </label>
        <div className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
          <label className="field" style={{ flex: 1 }}>
            <span className="micro muted">Amount</span>
            <input className="text-input num" inputMode="numeric" aria-label="Amount in base units" aria-invalid={amountInU64 === null || undefined} value={unsignedAmountIn} onChange={(e) => setUnsignedAmountIn(e.target.value)} />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span className="micro muted">Min out</span>
            <input className="text-input num" inputMode="numeric" aria-label="Min out in base units" aria-invalid={minOutputU64 === null || undefined} value={unsignedMinOutput} onChange={(e) => setUnsignedMinOutput(e.target.value)} />
          </label>
        </div>
        {inputsInvalid && <span className="micro down">Enter whole base units from 1 to 2⁶⁴ − 1.</span>}
        <div className="tk-sim-btns">
          <button type="button" className="btn" data-size="sm" disabled={actionsDisabled} onClick={() => void runUnsignedPredict()}>
            {unsignedBusy ? 'Simulating…' : 'Simulate swap'}
          </button>
          <button type="button" className="btn" data-size="sm" disabled={actionsDisabled} onClick={() => void runJitoBundlePlan()} title="Two-pass plan with a public payer · no wallet, never broadcast">
            {jitoPlanBusy ? 'Planning…' : 'Plan Jito bundle'}
          </button>
        </div>
        {unsignedError && <span className="micro warn">{unsignedError}</span>}
      </div>
      <JitoMevCard telemetry={jitoTelemetry} plan={jitoPlan} planError={jitoPlanError} />
    </>
  );
}
