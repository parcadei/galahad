import { useEffect, useState } from 'react';
import { lookupFinalizedFill, type FinalizedFillLookupResult } from '../data/adapter';
import { Badge, Icon } from "../ui";

export function FinalizedFillLookup({ onResult }: { onResult: (result: FinalizedFillLookupResult | null) => void }) {
  const [owner, setOwner] = useState('');
  const [signature, setSignature] = useState('');
  const [side, setSide] = useState<'buy' | 'sell'>('sell');
  const [requestedBaseLots, setRequestedBaseLots] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FinalizedFillLookupResult | null>(null);

  useEffect(() => {
    setResult(null);
    onResult(null);
  }, [owner, signature, side, requestedBaseLots, onResult]);

  const verify = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    onResult(null);
    try {
      const next = await lookupFinalizedFill({ owner: owner.trim(), symbol: 'SOL-PERP', side, signature: signature.trim(), requestedBaseLots: requestedBaseLots.trim() || undefined });
      setResult(next);
      onResult(next.status === 'finalized' ? next : null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Finalized fill lookup failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="pane" style={{ padding: "12px 0 0", borderTop: "1px solid var(--line)" }}>
      <summary className="disclosure"><span className="chev"><Icon.Chevron /></span>Verify an existing finalized fill</summary>
      <section className="stack tight" aria-label="Verify an existing finalized Phoenix fill" style={{ paddingTop: 14 }}>
      <div className="row between">
        <div className="stack tight">
          <span className="label">Verify existing finalized fill</span>
          <span className="micro faint">Read-only mainnet lookup. No wallet, signing, or broadcast.</span>
        </div>
        {result?.status === 'finalized' && <Badge tone="success">FINALIZED FILL</Badge>}
      </div>
      <label className="field">
        <span className="field-top"><span>Owner</span></span>
        <input disabled={busy} className="text-input" value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="Wallet public key" autoComplete="off" spellCheck={false} />
      </label>
      <label className="field">
        <span className="field-top"><span>Transaction signature</span></span>
        <input disabled={busy} className="text-input" value={signature} onChange={(event) => setSignature(event.target.value)} placeholder="Existing mainnet signature" autoComplete="off" spellCheck={false} />
      </label>
      <div className="row" style={{ gap: 8 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-top"><span>Side</span></span>
          <select disabled={busy} className="select" value={side} onChange={(event) => setSide(event.target.value === 'buy' ? 'buy' : 'sell')}>
            <option value="sell">Sell / reduce long</option>
            <option value="buy">Buy / reduce short</option>
          </select>
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-top"><span>Requested lots</span></span>
          <input disabled={busy} className="text-input" inputMode="decimal" value={requestedBaseLots} onChange={(event) => setRequestedBaseLots(event.target.value)} placeholder="Optional" />
        </label>
      </div>
      <button type="button" className="btn" data-size="sm" disabled={busy || !owner.trim() || !signature.trim()} onClick={() => void verify()}>
        {busy ? 'Verifying mainnet…' : 'Verify finalized fill'}
      </button>
      {error && <div className="note" data-tone="danger"><span className="dot" data-tone="danger" /><span>{/^400\b|validation|invalid finalized fill lookup/i.test(error) ? 'Enter a valid Solana wallet address and a finalized mainnet transaction signature, then try again.' : 'Could not verify this fill. Check the live feed connection and try again.'}<small className="micro faint" style={{ display: 'block' }}>{error}</small></span></div>}
      {result?.status === 'unavailable' && <div className="note" data-tone="warning"><span className="dot" data-tone="warning" /><span>{result.detail ?? 'No finalized, signature-matched reduce-only fill was found.'}</span></div>}
      {result?.status === 'finalized' && (
        <dl className="kv">
          <div><dt>Signature</dt><dd className="num">{result.signature}</dd></div>
          <div><dt>Finalized slot</dt><dd className="num">{result.finalizedSlot?.toLocaleString('en-US')}</dd></div>
          <div><dt>Positive reduction</dt><dd className="num">{result.reducedBaseLots} base lots</dd></div>
        </dl>
      )}
      </section>
    </details>
  );
}
