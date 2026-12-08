/** Order preview & signing receipt modal dialog + shared native <dialog> hook. */
import { useEffect, useRef } from 'react';
import { LOCAL_PREVIEW_NOTICE, useFeed, type FeedState } from '../../data/adapter';
import { DEMO_ACCOUNT } from '../../data/demo';
import { computeProfileStats, type DeskMode, type SharePayload } from '../../data/history';
import { shortAddr, type WalletSession } from '../../data/wallet';
import { useApp, type TicketIntent } from '../../store';
import { Badge, Bullet, Icon, Kpi } from '../../ui';
import { LAMPORTS, poolOfLeg, type Receipt } from './ticketCosts';

export function useModal(open: boolean) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return ref;
}

function buildReceiptSharePayload(
  receipt: Receipt,
  stagedIntent: TicketIntent | null,
  feed: FeedState,
  deskMode: DeskMode,
  wallet: WalletSession | null,
  tierLabel: string,
): SharePayload {
  const legs = receipt.intent.legs;
  const spotPrice = feed.snapshot.oracles.find((o) => o.symbol === 'SOL/USD')?.price ?? feed.snapshot.book.markPrice;
  const handle = wallet && wallet.kind !== 'demo' ? shortAddr(wallet.address) : 'Guest';
  const slot = receipt.context.slot || feed.snapshot.book.slot;

  const hasPerp = legs.some((l) => l.program === 'phoenix_rise') || !!stagedIntent?.perp;
  const isRange = /range\s+band/i.test(receipt.intent.label);

  if (hasPerp) {
    const perp = stagedIntent?.perp;
    const isShort = perp?.side === 'short';
    const shield = stagedIntent?.shield;
    const shieldLeg = legs.find((l) => l.program === 'predict_pm_amm' && (l.market.includes('(shield)') || /BUY\s+(NO|YES)/i.test(l.side)));
    const marginUsd = stagedIntent?.amount?.value ?? legs.find((l) => l.program === 'phoenix_rise')?.notionalUsd ?? 6000;
    const worstWithout = perp?.worstWithout ?? -Math.abs(marginUsd);
    const worstWith = perp ? (shieldLeg ? perp.worstWith : perp.worstWithout) : worstWithout;
    const savedUsd = Math.max(0, worstWith - worstWithout);
    const strike = shield?.strike ?? Math.round(spotPrice);
    const title = shieldLeg
      ? `SOL-PERP ${perp?.lev ?? 12}×${isShort ? ' Short' : ''} · ${isShort ? 'Ceiling' : 'Floor'} $${strike}`
      : `SOL-PERP ${perp?.lev ?? 12}×${isShort ? ' Short' : ''} · Unshielded`;

    return {
      kind: 'shield',
      title,
      side: 'SHIELD',
      stakeUsd: marginUsd,
      bankrollPct: +Math.min(100, (marginUsd / DEMO_ACCOUNT.availableUsdc) * 100).toFixed(1),
      worstWith,
      worstWithout,
      savedUsd,
      shieldCostUsd: shieldLeg?.notionalUsd ?? 0,
      strike,
      spotPrice,
      exitCover: 7.3,
      slot,
      mode: deskMode,
      handle,
      tierLabel,
    };
  }

  if (isRange) {
    const stakeUsd = legs.reduce((sum, l) => sum + Math.max(0, l.notionalUsd), 0);
    const maxPayout = legs.reduce((sum, l) => sum + Math.max(0, l.qty), 0);
    const profit = Math.max(0, maxPayout - stakeUsd);
    return {
      kind: 'range',
      title: receipt.intent.label,
      side: 'RANGE',
      stakeUsd,
      bankrollPct: +Math.min(100, (stakeUsd / DEMO_ACCOUNT.availableUsdc) * 100).toFixed(1),
      payoutIfWinUsd: maxPayout,
      profitIfWinUsd: profit,
      multiplier: stakeUsd > 0 ? maxPayout / stakeUsd : 1,
      spotPrice,
      slot,
      mode: deskMode,
      handle,
      tierLabel,
    };
  }

  // Predict order receipt
  const predictLeg = legs.find((l) => l.program === 'predict_pm_amm') ?? legs[0];
  const matchedPool = predictLeg ? poolOfLeg(feed.snapshot.pools, predictLeg) : undefined;
  const isNo = !!predictLeg && /\bno\b|usdcToNo/i.test(predictLeg.side);
  const price = predictLeg && predictLeg.price > 0 && predictLeg.price < 1
    ? predictLeg.price
    : matchedPool
      ? (isNo ? matchedPool.priceNo : matchedPool.priceYes)
      : 0.5;
  const entryCents = Math.max(1, Math.min(99, Math.round(price * 100)));
  const stakeUsd = Math.max(1, predictLeg?.notionalUsd ?? stagedIntent?.amount?.value ?? 100);
  const multiplier = 1 / price;
  const payout = stakeUsd * multiplier;
  const profit = Math.max(0, payout - stakeUsd);
  const title = matchedPool?.title ?? receipt.intent.label.replace(/^Buy\s+(YES|NO)\s*·\s*/i, '');

  return {
    kind: 'predict',
    title,
    side: isNo ? 'NO' : 'YES',
    entryCents,
    yourOddsPct: Math.min(99, entryCents + 8),
    stakeUsd,
    bankrollPct: +Math.min(100, (stakeUsd / DEMO_ACCOUNT.availableUsdc) * 100).toFixed(1),
    payoutIfWinUsd: payout,
    profitIfWinUsd: profit,
    multiplier,
    strike: matchedPool?.strike,
    spotPrice: matchedPool?.symbol === 'SOL' ? spotPrice : undefined,
    slot,
    poolAddress: matchedPool?.address,
    mode: deskMode,
    handle,
    tierLabel,
  };
}

export function SimDrawer({ receipt, onClose }: { receipt: Receipt | null; onClose: () => void }) {
  const ref = useModal(!!receipt);
  const feed = useFeed();
  const { deskMode, openShare, history, wallet, intent } = useApp();
  const r = receipt?.outcome.result;
  const localEstimate = r?.error === LOCAL_PREVIEW_NOTICE;
  const isPartialShield = receipt?.outcome.source === 'rpc' && !!r?.ok && !!receipt.outcome.reason?.includes('Crash Shield leg verified');
  const noteTone = receipt?.signed || (receipt?.outcome.source === 'rpc' && r?.ok)
    ? 'success'
    : localEstimate
      ? 'warning'
      : r?.ok
        ? 'info'
        : 'danger';
  const feeSol = (r?.estimatedFeeLamports ?? 0) / LAMPORTS;

  const heading = !receipt
    ? ''
    : receipt.kind === 'execute'
      ? 'Signing receipt'
      : deskMode === 'live'
        ? 'Order preview'
        : 'Practice preview';

  const badgeText = receipt?.outcome.source === 'rpc'
    ? deskMode === 'live'
      ? 'Mainnet check'
      : 'Practice check'
    : deskMode === 'live'
      ? 'Route estimate'
      : 'Practice preview';

  const badgeTone = receipt?.outcome.source === 'rpc'
    ? r?.ok
      ? 'success'
      : 'danger'
    : 'warning';

  const bannerText = localEstimate
    ? deskMode === 'live'
      ? 'Local route & fee estimate — Solana RPC was not reached.'
      : LOCAL_PREVIEW_NOTICE
    : r?.error
      ? r.error
      : receipt?.signed
        ? receipt.status
        : isPartialShield
          ? receipt!.outcome.reason!
          : receipt?.outcome.source === 'rpc' && r?.ok
            ? deskMode === 'live'
              ? 'Solana mainnet check passed with zero errors.'
              : 'Practice check passed on Solana mainnet with zero errors.'
            : receipt?.status ?? 'Preview ready.';

  const verdictLine = localEstimate
    ? deskMode === 'live'
      ? 'Review the route and fees below before connecting a wallet.'
      : 'Switch to Live in the top bar when you are ready to trade with your wallet.'
    : receipt?.signed
      ? 'Transaction signed locally; broadcast is disabled in this build.'
      : isPartialShield
        ? deskMode === 'live'
          ? 'Connect a funded Solana wallet to stage Phoenix perp margin alongside the Crash Shield.'
          : 'Switch to Live in the top bar when you are ready to trade with your wallet.'
        : receipt?.outcome.source === 'rpc' && r?.ok
          ? 'Ready for wallet approval — nothing moves until you sign.'
          : r?.error
            ? 'Review the message above, adjust size or slippage, and preview again.'
            : 'Route and fees checked locally.';

  const handleShareReceipt = () => {
    if (!receipt) return;
    const stats = computeProfileStats(history);
    const payload = buildReceiptSharePayload(receipt, intent, feed, deskMode, wallet, stats.tierLabel);
    onClose();
    openShare(payload);
  };

  return (
    <dialog ref={ref} className="modal drawer" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-labelledby="sim-title">
      {receipt && r && (
        <>
          <div className="modal-head">
            <div className="stack tight">
              <div className="row">
                <h2 id="sim-title">{heading}</h2>
                <Badge tone={badgeTone}>{badgeText}</Badge>
              </div>
              <p className="micro muted">
                {receipt.intent.label} · {receipt.intent.legs.length} {receipt.intent.legs.length === 1 ? 'part' : 'parts'} · slot {receipt.context.slot.toLocaleString('en-US')} · {r.cluster}
              </p>
            </div>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
              <Icon.Close />
            </button>
          </div>
          <div className="modal-body stack">
            <div className="note" data-tone={noteTone}>
              <span className="dot" data-tone={noteTone} />
              <span>{bannerText}</span>
            </div>
            <p className="small muted">{verdictLine}</p>

            <div className="kpis">
              <Kpi k="Network effort" v={(r.unitsConsumed ?? 0).toLocaleString('en-US')} s="of 1,400,000 compute cap" />
              <Kpi k="Solana fee" v={feeSol < 0.0001 ? '< $0.01' : `${feeSol.toFixed(5)} SOL`} s={`${feeSol.toFixed(6)} SOL`} />
              <Kpi k="New token accounts" v={r.atasToCreate.length} s={r.atasToCreate.length === 0 ? '0 needed · refundable deposit' : 'refundable Solana deposit'} />
            </div>
            <Bullet value={(r.unitsConsumed ?? 0) / 1_400_000} max={1} label="Network capacity used" />
            {r.atasToCreate.length > 0 && (
              <div className="stack tight">
                <span className="label">Token accounts to initialize</span>
                {r.atasToCreate.map((a) => (
                  <span key={a} className="num micro muted">
                    {a}
                  </span>
                ))}
              </div>
            )}
            <details className="sim-logs-fold">
              <summary className="disclosure micro">
                <span className="chev">›</span>Technical Solana logs ({r.logs.length} lines)
              </summary>
              <pre className="logs" style={{ marginTop: 8 }}>{r.logs.join('\n')}</pre>
            </details>
            {receipt.signed && (
              <div className="stack tight">
                <span className="label">Signed transaction (not broadcast)</span>
                <pre className="logs">{receipt.signed.slice(0, 220)}…</pre>
              </div>
            )}
            {r.explorerSignature && <span className="num micro faint">RPC simulation signature {r.explorerSignature} · not finalized</span>}

            <div className="row between" style={{ marginTop: 4, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
              <button type="button" className="btn" data-size="sm" onClick={handleShareReceipt}>
                <Icon.Share />
                Share receipt
              </button>
              <button type="button" className="btn" data-variant="ghost" data-size="sm" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
