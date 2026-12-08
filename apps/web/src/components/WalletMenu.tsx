import { useEffect, useState } from 'react';
import { connectWallet, disconnectWallet, listWallets, onWalletsChanged, shortAddr, type DetectedWallet } from '../data/wallet';
import { useApp } from '../store';
import { Badge, Icon, usePopover } from '../ui';

export function WalletMenu() {
  const { wallet, setWallet, setDeskMode } = useApp();
  const { open, setOpen, ref } = usePopover();
  const [wallets, setWallets] = useState<DetectedWallet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => setWallets(listWallets());
    refresh();
    // Injected providers can appear a beat after load.
    const t = setTimeout(refresh, 600);
    const off = onWalletsChanged(refresh);
    return () => {
      clearTimeout(t);
      off();
    };
  }, []);

  const connect = async (w: DetectedWallet) => {
    setBusy(w.id);
    setError(null);
    try {
      setWallet(await connectWallet(w));
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Connection rejected');
    } finally {
      setBusy(null);
    }
  };

  const label = wallet ? (wallet.kind === 'demo' ? 'Practice mode' : shortAddr(wallet.address)) : 'Connect wallet';

  return (
    <div ref={ref} className="anchor">
      <button
        type="button"
        className="btn wallet-btn"
        data-variant={wallet ? 'ghost' : undefined}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setWallets(listWallets());
          setOpen(!open);
        }}
      >
        <Icon.Wallet />
        <span className={`wl ${wallet && wallet.kind !== 'demo' ? 'num' : ''}`}>{label}</span>
      </button>
      {open && (
        <div className="popover" style={{ right: 0, top: 48, width: 310 }} role="dialog" aria-label="Wallet">
          {wallet ? (
            <div className="stack tight">
              <div className="row between">
                <span className="label">{wallet.kind === 'demo' ? 'Practice mode' : 'Connected'}</span>
                <Badge tone={wallet.kind === 'demo' ? 'warning' : 'success'}>{wallet.kind === 'demo' ? 'Practice' : wallet.kind === 'standard' ? 'Wallet Standard' : 'Injected'}</Badge>
              </div>
              <div className="strong">{wallet.kind === 'demo' ? '$10,000 play money' : wallet.name}</div>
              <div className="num micro muted" style={{ wordBreak: 'break-all' }}>
                {wallet.address}
              </div>
              <p className="micro faint">
                {wallet.kind === 'demo' ? 'Practice mode — dry-run previews only, nothing signed.' : 'Sign Order asks your wallet to sign. This local build never broadcasts.'}
              </p>
              <button
                type="button"
                className="btn"
                data-variant="ghost"
                onClick={() => {
                  void disconnectWallet(wallet);
                  setWallet(null);
                  setOpen(false);
                }}
              >
                Disconnect
              </button>
            </div>
          ) : (
            <div className="stack tight">
              <span className="label">Detected Solana wallets</span>
              {wallets.length === 0 && (
                <p className="micro muted">
                  No Solana wallet found in this browser.{' '}
                  <a href="https://phantom.app" target="_blank" rel="noreferrer" className="strong">
                    Install Phantom
                  </a>{' '}
                  or{' '}
                  <a href="https://solflare.com" target="_blank" rel="noreferrer" className="strong">
                    Solflare
                  </a>
                  , or try Practice with $10,000 play money.
                </p>
              )}
              {wallets.map((w) => (
                <button key={w.id} type="button" className="btn" data-variant="ghost" style={{ justifyContent: 'flex-start', height: 38 }} disabled={!!busy} onClick={() => void connect(w)}>
                  {w.icon ? <img src={w.icon} alt="" width={18} height={18} style={{ borderRadius: 4 }} /> : <Icon.Wallet />}
                  <span className="strong">{w.name}</span>
                  <span className="micro faint" style={{ marginLeft: 'auto' }}>
                    {busy === w.id ? 'Approve in wallet…' : w.kind === 'standard' ? 'Standard' : 'Injected'}
                  </span>
                </button>
              ))}
              <hr className="hr" />
              <button
                type="button"
                className="btn"
                data-variant="ghost"
                style={{ justifyContent: 'flex-start', height: 38 }}
                onClick={() => {
                  setDeskMode('sim');
                  setOpen(false);
                }}
              >
                <Icon.Shield />
                <span className="strong">Practice mode</span>
                <span className="micro faint" style={{ marginLeft: 'auto' }}>
                  $10,000 play money
                </span>
              </button>
              {error && (
                <div className="note" data-tone="danger">
                  <span className="dot" data-tone="danger" />
                  <span>{error}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
