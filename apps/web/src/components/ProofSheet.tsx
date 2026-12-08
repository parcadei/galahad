import { useEffect, useRef, useSyncExternalStore } from 'react';
import { loadLeanReceipt, type LeanReceiptLoad } from '../data/adapter';
import { PROOF_GROUPS, PROOF_PLAIN, moduleKey } from '../data/proofs';
import { Icon } from '../ui';

/* ---------- Lean receipt: one shared load (live /api/lean-receipt, else bundled /lean_audit_receipt.json) ---------- */

let receipt: LeanReceiptLoad | null = null;
let inflight: Promise<void> | null = null;
const subs = new Set<() => void>();
export function refreshLeanReceipt() {
  inflight ??= loadLeanReceipt()
    .then((r) => {
      receipt = r;
      subs.forEach((f) => f());
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
export function useLeanReceipt(): LeanReceiptLoad | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      if (!receipt) void refreshLeanReceipt();
      return () => void subs.delete(cb);
    },
    () => receipt,
  );
}

export const verifiedProofCount = (load: LeanReceiptLoad | null, module?: string) =>
  load?.receipt?.theorems.filter((t) => t.verified && (!module || moduleKey(t.module) === module)).length ?? null;
const verifiedCount = verifiedProofCount;

/** Plain-language list of the receipt's theorems, grouped by feature. Theorem names stay small and secondary. */
export function ProofList({ load, module }: { load: LeanReceiptLoad | null; module?: string }) {
  const r = load?.receipt;
  if (!r) return <p className="small">{load ? 'No proof receipt could be loaded from solana-bus or the bundled file.' : 'Loading the proof receipt…'}</p>;
  const modules = Array.from(new Set(r.theorems.map((t) => moduleKey(t.module)))).filter((m) => !module || m === module);
  return (
    <div className="proof-list">
      {modules.map((m) => {
        const group = PROOF_GROUPS[m];
        const items = r.theorems.filter((t) => moduleKey(t.module) === m);
        return (
          <section key={m} className="proof-group" aria-label={group?.plain ?? m}>
            {!module && (
              <h3 className="proof-gh">
                {group?.plain ?? m}
                <span className="faint"> · {group?.feature ?? m}</span>
              </h3>
            )}
            <ol>
              {items.map((t) => (
                <li key={t.name}>
                  <span className={t.verified ? 'proof-ok' : 'proof-bad'} aria-label={t.verified ? 'verified' : 'not verified'}>
                    {t.verified ? <Icon.Check /> : <Icon.Close />}
                  </span>
                  <div className="proof-txt">
                    <b>{PROOF_PLAIN[t.name] ?? t.statementSummary}</b>
                    <code>
                      {t.name} · {t.module}
                      {t.axioms.length ? ` · axioms: ${t.axioms.join(', ')}` : ''}
                    </code>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

export function ProofFooter({ load }: { load: LeanReceiptLoad | null }) {
  const r = load?.receipt;
  if (!r) return null;
  return (
    <p className="micro faint proof-foot">
      {r.zeroSorry ? '0' : '≥ 1'} gaps (sorry) · {r.zeroCustomAxioms ? '0' : '≥ 1'} custom axioms · {r.zeroNativeDecide ? '0' : '≥ 1'} native_decide · {r.toolchain} · compiled{' '}
      {r.compiledAtUtc.replace('T', ' ').replace('Z', ' UTC')} · {load?.source === 'api' ? 'live receipt from solana-bus' : 'bundled receipt'}
    </p>
  );
}

export function ProofSheet({ open, module, onClose }: { open: boolean; module?: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const load = useLeanReceipt();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      void refreshLeanReceipt();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const group = module ? PROOF_GROUPS[module] : undefined;
  const n = verifiedCount(load, module);
  const total = load?.receipt?.theorems.filter((t) => !module || moduleKey(t.module) === module).length ?? 0;
  return (
    <dialog ref={ref} className="sheet" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-labelledby="proof-title">
      <div className="sheet-in">
        <div className="modal-head">
          <div className="stack tight">
            <h2 id="proof-title">{group ? group.plain : `${n ?? '…'} proofs behind Galahad`}</h2>
            <p className="small" style={{ maxWidth: 480 }}>
              {group
                ? `${group.feature} is backed by ${n ?? '…'} of ${total} machine-checked proofs, in plain words.`
                : 'Each safety claim in the app is a theorem checked by a computer (Lean 4). You never have to open this; it is here so anyone can.'}
            </p>
          </div>
          <button type="button" className="btn" data-size="sm" onClick={onClose}>
            Close
          </button>
        </div>
        {load?.source === 'bundled' && (
          <div className="note" data-tone="warning" style={{ marginBottom: 10 }}>
            <span className="dot" data-tone="warning" />
            <span>Showing the bundled receipt: solana-bus did not serve a live one for this request.</span>
          </div>
        )}
        <ProofList load={load} module={module} />
        <ProofFooter load={load} />
      </div>
    </dialog>
  );
}
