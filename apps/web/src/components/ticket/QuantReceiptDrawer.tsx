/** Verified quant receipt modal, Blink URL template, finalized-fill lookup, and embedded preview. */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { LeanTheoremReceipt, PhoenixPerpBook } from '@galahad/shared-types';
import type { FinalizedFillLookupResult, LeanReceiptLoad, TxIntent, useFeed } from '../../data/adapter';
import { Badge, Icon, Seg } from '../../ui';
import { FinalizedFillLookup } from '../FinalizedFillLookup';
import { useModal } from './SimDrawer';
import type { Receipt, ReceiptMarketContext } from './ticketCosts';

type KvRow = [label: string, value: ReactNode, ddClass?: string, ddStyle?: CSSProperties];

function KvList({ rows }: { rows: KvRow[] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v, cls, style]) => (
        <div key={k}><dt>{k}</dt><dd className={cls} style={style}>{v}</dd></div>
      ))}
    </dl>
  );
}

interface ReceiptViewModel {
  verifiedFill: FinalizedFillLookupResult | null;
  theorem: LeanTheoremReceipt | undefined;
  stamp: string;
  liveState: boolean;
  transactionReceipt: Receipt | null;
  displayIntent: TxIntent;
  context: ReceiptMarketContext | null;
  slot: number;
  age: string;
  blink: string;
  liveDepth: boolean;
  unfilled: number;
  book: PhoenixPerpBook;
}

function buildReceiptViewModel(
  feed: ReturnType<typeof useFeed>,
  intent: TxIntent,
  transactionReceipt: Receipt | null,
  quoteContext: ReceiptMarketContext | null,
  leanReceipt: LeanReceiptLoad | null,
  finalizedFill: FinalizedFillLookupResult | null,
): ReceiptViewModel {
  const context = transactionReceipt?.context ?? quoteContext;
  const displayIntent = transactionReceipt?.intent ?? intent;
  const liveState = context?.source === 'live' && context.freshness === 'fresh';
  const verifiedFill = finalizedFill?.status === 'finalized' ? finalizedFill : null;
  const stamp = verifiedFill ? 'FINALIZED FILL' : transactionReceipt ? 'SIMULATION' : liveState ? 'LIVE QUOTE' : context?.source === 'live' ? 'STALE QUOTE' : 'SIMULATION';
  const theoremName = context?.venue === 'Phoenix Rise' ? 'depth_retention_proceeds_monotone' : 'pmamm_dao_fee_preserves_lp_reserve';
  const theorem = verifiedFill ? undefined : leanReceipt?.receipt?.theorems.find((t) => t.name === theoremName && t.verified);
  const book = feed.snapshot.book;
  const liveDepth = feed.sources.book === 'live' && book.freshness === 'fresh' && Date.now() - book.fetchedAtMs <= 30_000;
  const unfilled = Math.max(0, 100 - book.bids.reduce((sum, level) => sum + level.size, 0));
  const slot = verifiedFill?.finalizedSlot ?? context?.slot ?? book.slot;
  const age = context?.quoteAgeMs == null ? 'unavailable' : `${(context.quoteAgeMs / 1000).toFixed(1)}s`;
  const blinkOrigin = typeof window !== 'undefined' && /^https?:/.test(window.location.origin) ? window.location.origin : 'https://galahad.app';
  const actionUrl = new URL('/api/actions/quote', blinkOrigin);
  actionUrl.searchParams.set('market', context?.marketId ?? 'unavailable');
  actionUrl.searchParams.set('slot', String(slot));
  return { verifiedFill, theorem, stamp, liveState, transactionReceipt, displayIntent, context, slot, age, blink: `solana-action:${encodeURIComponent(actionUrl.toString())}`, liveDepth, unfilled, book };
}

function formatReceiptText(vm: ReceiptViewModel, leanReceipt: LeanReceiptLoad | null): string {
  const { verifiedFill, theorem, stamp, transactionReceipt, displayIntent, context, slot, age, blink } = vm;
  if (verifiedFill) {
    return [
      'GALAHAD VERIFIED FINALIZED FILL', 'status: FINALIZED FILL',
      `owner: ${verifiedFill.owner ?? 'unavailable'}`, `market: ${verifiedFill.symbol ?? 'unavailable'}`,
      `side: ${verifiedFill.side ?? 'unavailable'}`, `signature: ${verifiedFill.signature}`,
      `finalized slot: ${verifiedFill.finalizedSlot}`, `positive reduction: ${verifiedFill.reducedBaseLots} base lots`,
      'Pyth and quote context: omitted; contemporaneous prices are not fill-time evidence',
      'Lean theorem reference: not applicable to transaction finality',
    ].join('\n');
  }
  const result = transactionReceipt?.outcome.result;
  return [
    theorem ? 'GALAHAD VERIFIED QUANT RECEIPT' : 'GALAHAD QUANT RECEIPT · THEOREM UNAVAILABLE',
    `status: ${stamp}`,
    `quote or simulation: ${transactionReceipt ? displayIntent.label : context?.market ?? 'unavailable'}`,
    `market: ${context ? `${context.venue} · ${context.market}` : 'unavailable'}`,
    `market id: ${context?.marketId ?? 'unavailable'}`,
    `observed price: ${context?.observedPrice.toFixed(6) ?? 'unavailable'}`,
    `slot: ${slot}`,
    `feed freshness: ${context ? `${context.source} · ${context.freshness}` : 'unavailable'}`,
    `quote age: ${age}`,
    `Pyth confidence: ${context?.pythConfidence == null ? 'unavailable' : `${context.pythConfidence.toFixed(6)} USD`}`,
    `Lean theorem reference (not execution proof): ${theorem ? `${theorem.module}.${theorem.name}` : 'unavailable'}`,
    `receipt provenance: ${leanReceipt?.source ?? 'unavailable'}`,
    `simulation source: ${transactionReceipt?.outcome.source ?? 'not run'}`,
    `simulation result: ${result ? (result.ok ? 'ok' : `error: ${result.error ?? 'unknown'}`) : 'not run'}`,
    `Blink template: ${blink}`,
  ].join('\n');
}

function receiptDetailRows(vm: ReceiptViewModel): KvRow[] {
  const { verifiedFill, liveState, context, age, slot, theorem, transactionReceipt } = vm;
  if (verifiedFill) {
    return [
      ['Provenance', 'mainnet finalized fill'],
      ['Market', verifiedFill.symbol],
      ['Side', verifiedFill.side],
      ['Finalized signature', verifiedFill.signature, 'num ellipsis'],
      ['Finalized slot', verifiedFill.finalizedSlot?.toLocaleString('en-US'), 'num'],
      ['Positive reduction', `${verifiedFill.reducedBaseLots} base lots`, 'num'],
      ['Quote/Pyth context', 'not used for fill finality'],
      ['Lean theorem reference', 'not applicable to transaction finality'],
    ];
  }
  const res = transactionReceipt?.outcome.result;
  const provText = liveState ? 'live mainnet quote' : context?.source === 'live' ? `live feed · ${context.freshness}` : 'local simulation / snapshot';
  const maxW = { maxWidth: 300 };
  return [
    ['Provenance', provText, liveState ? 'up' : 'warn'],
    ['Market', context ? `${context.venue} · ${context.market}` : 'unavailable', 'ellipsis'],
    ['Market ID', context?.marketId ?? 'unavailable', 'num ellipsis', maxW],
    ['Observed quote price', context?.observedPrice.toFixed(6) ?? 'unavailable', 'num'],
    ['Quote age · freshness', `${age} · ${context?.freshness ?? 'unavailable'}`, 'num'],
    ['Solana slot', slot.toLocaleString('en-US'), 'num'],
    ['Pyth SOL/USD confidence', context?.pythConfidence == null ? 'unavailable' : `±${context.pythConfidence.toFixed(6)} USD`, 'num'],
    ['Lean 4 theorem reference', theorem ? `${theorem.module}.${theorem.name}` : 'receipt unavailable', 'num ellipsis', maxW],
    ['Simulation', res ? `${transactionReceipt?.outcome.source ?? 'unknown'} · ${res.ok ? 'ok' : res.error ?? 'error'}` : 'not run', 'num'],
  ];
}

function EmbeddedMarketPreview({ vm }: { vm: ReceiptViewModel }) {
  const { verifiedFill, context, book, liveDepth, unfilled } = vm;
  const isPredict = context?.venue === '$PREDICT';
  const rows: KvRow[] = verifiedFill
    ? [
        ['Market', verifiedFill.symbol],
        ['Side', verifiedFill.side],
        ['Finalized slot', verifiedFill.finalizedSlot?.toLocaleString('en-US'), 'num'],
        ['Execution', 'historical record only'],
      ]
    : [
        ['Market', isPredict ? context.market : book.symbol],
        ['Mark', (isPredict ? context.observedPrice : book.markPrice).toFixed(2), 'num'],
        ['Book slot', (isPredict ? context.slot : book.slot).toLocaleString('en-US'), 'num'],
        [isPredict ? 'Pool ID' : '100 SOL sell · unfilled', isPredict ? context.marketId : liveDepth ? `${unfilled.toFixed(2)} SOL` : 'Live depth unavailable'],
      ];
  return (
    <div className="group stack tight" style={{ width: 360, maxWidth: '100%', alignSelf: 'center' }} aria-label="Embedded market preview">
      <div className="row between">
        <span className="strong">{isPredict ? '$PREDICT pool details' : 'Wallet / Phoenix risk panel'}</span>
        <Badge tone={verifiedFill || liveDepth ? 'success' : 'warning'}>{verifiedFill ? 'FINALIZED RECORD' : liveDepth ? 'LIVE READ-ONLY' : 'PREVIEW ONLY'}</Badge>
      </div>
      <KvList rows={rows} />
    </div>
  );
}

export function QuantReceiptDrawer({
  open, onClose, feed, intent, transactionReceipt: latestSimulation, quoteContext, leanReceipt,
}: {
  open: boolean;
  onClose: () => void;
  feed: ReturnType<typeof useFeed>;
  intent: TxIntent;
  transactionReceipt: Receipt | null;
  quoteContext: ReceiptMarketContext | null;
  leanReceipt: LeanReceiptLoad | null;
}) {
  const ref = useModal(open);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [receiptType, setReceiptType] = useState<'quote' | 'simulation'>('quote');
  const [finalizedFill, setFinalizedFill] = useState<FinalizedFillLookupResult | null>(null);
  // Track copy feedback reset timer so unmounting never leaks or fires setState on a dead modal (CWE-404).
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => () => { if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current); }, []);
  useEffect(() => { if (open) setReceiptType(latestSimulation ? 'simulation' : 'quote'); }, [open, latestSimulation]);
  useEffect(() => setFinalizedFill(null), [latestSimulation]);

  const activeReceipt = receiptType === 'simulation' ? latestSimulation : null;
  const vm = buildReceiptViewModel(feed, intent, activeReceipt, quoteContext, leanReceipt, finalizedFill);
  const text = formatReceiptText(vm, leanReceipt);

  const copy = async () => {
    if (!navigator.clipboard) return setCopyState('failed');
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => { copyTimerRef.current = null; setCopyState('idle'); }, 1_500);
    } catch {
      setCopyState('failed');
    }
  };
  const exportReceipt = () => {
    const href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = 'galahad-quant-receipt.txt';
    anchor.click();
    URL.revokeObjectURL(href);
  };

  return (
    <dialog ref={ref} className="modal drawer" style={{ maxWidth: 640 }} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-labelledby="quant-receipt-title">
      <div className="modal-head">
        <div className="stack tight">
          <div className="row">
            <h2 id="quant-receipt-title">{vm.theorem ? 'Verified Quant Receipt' : 'Quant Receipt'}</h2>
            <Badge tone={vm.stamp === 'FINALIZED FILL' || vm.stamp === 'LIVE QUOTE' ? 'success' : 'warning'}>{vm.stamp}</Badge>
          </div>
          <p className="micro muted">A shareable, provenance-stamped view of this quote or simulation.</p>
          <p className="micro faint">
            {vm.verifiedFill ? 'Mainnet finalized status, signature, owner, side, and positive reduction matched.' : 'FINALIZED FILL requires a read-only mainnet lookup; simulation signatures are never finality.'}
          </p>
          {latestSimulation && (
            <Seg label="Receipt type" size="sm" value={receiptType} onChange={setReceiptType} options={[{ value: 'quote', label: 'Market quote' }, { value: 'simulation', label: 'Last simulation' }]} />
          )}
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon.Close /></button>
      </div>
      <div className="modal-body stack">
        <div className="row wrap">
          <button type="button" className="btn" data-size="sm" disabled={!leanReceipt} onClick={() => void copy()}>
            {copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy receipt'}
          </button>
          <button type="button" className="btn" data-size="sm" disabled={!leanReceipt} onClick={exportReceipt}>Export .txt</button>
        </div>
        <KvList rows={receiptDetailRows(vm)} />
        {!vm.verifiedFill && (
          <div className="stack tight">
            <span className="label">Solana Blink URL template</span>
            <code className="code-block">{vm.blink}</code>
            <span className="micro faint">Template only; this local build does not publish or broadcast an action.</span>
          </div>
        )}
        <FinalizedFillLookup onResult={setFinalizedFill} />
        <EmbeddedMarketPreview vm={vm} />
      </div>
    </dialog>
  );
}
