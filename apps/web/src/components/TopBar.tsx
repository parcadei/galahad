import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useFeed, type FeedState } from '../data/adapter';
import { connectWallet, disconnectWallet, listWallets, onWalletsChanged, shortAddr, type DetectedWallet } from '../data/wallet';
import { DEMO_ACCOUNT } from '../data/demo';
import { useApp, VIEW_IDS, type ViewId } from '../store';
import { Badge, fixed, GalahadMark, Icon, Seg, usd, usePopover, ViewIcon } from '../ui';
import { refreshLeanReceipt } from './ProofSheet';

export const VIEW_META: Record<ViewId, { label: string; key: string; hint: string }> = {
  trade: { label: 'Trade', key: '1', hint: 'Your position, its Shield and the way out' },
  predict: { label: 'Predict', key: '2', hint: '$PREDICT pools, recommended stake, fair parlays' },
  protect: { label: 'Protect', key: '3', hint: 'Live Crash Shield floors, Phoenix exit depth, and USDC peg watch' },
  portfolio: { label: 'Portfolio', key: '4', hint: 'Account, markets and LP returns' },
  learn: { label: 'How it works', key: '6', hint: 'Interactive labs: odds math, bot guard, crash replay, fair settlement, and verified Lean proofs' },
  profile: { label: 'Profile', key: '5', hint: 'Shield tier, trade history, sharing and risk settings' },
};

const MODE: Record<FeedState['mode'], { label: string; tone: 'live' | 'partial' | 'sim'; summary: string }> = {
  live: { label: 'Mainnet live', tone: 'live', summary: 'Live Solana mainnet $PREDICT pools, on-chain Pyth oracles, and Phoenix books.' },
  partial: { label: 'Partly live', tone: 'partial', summary: 'Some feeds are live; sections marked Snapshot are local.' },
  snapshot: { label: 'Snapshot mode', tone: 'sim', summary: 'Offline snapshot fallback.' },
};

/* ---------- Market search (quick market selector) ---------- */

type SearchOption = { key: string; kind: 'price' | 'pool'; title: string; subtitle: string; value: string; ellipsis?: boolean };

/** Precompiles word-boundary matchers once per query and ranks matching items in priority order. */
function rankMarkets<T>(items: readonly T[], textOf: (item: T) => string, query: string): T[] {
  if (!query) return [...items];
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactWord = new RegExp(`\\b${esc}\\b`);
  const startWord = new RegExp(`\\b${esc}`);
  const score = (s: string) => {
    const low = s.toLowerCase();
    if (low === query || low.startsWith(query)) return 1;
    if (exactWord.test(low)) return 2;
    if (startWord.test(low)) return 3;
    return low.includes(query) ? 4 : 99;
  };
  return items.map((item) => ({ item, r: score(textOf(item)) })).filter((x) => x.r < 99).sort((a, b) => a.r - b.r).map((x) => x.item);
}

function buildSearchGroups(feed: FeedState, query: string) {
  const { snapshot, sources } = feed;
  const prices: SearchOption[] = [
    { key: 'SOL-PERP', kind: 'price', title: 'SOL-PERP', subtitle: `Phoenix Rise · ${sources.book === 'live' ? 'live' : 'snapshot'}`, value: `$${fixed(snapshot.book.markPrice)}` },
    ...(['BTC/USD', 'ETH/USD'] as const).flatMap((sym) => {
      const p = snapshot.oracles.find((x) => x.symbol === sym);
      return p ? [{ key: sym, kind: 'price' as const, title: sym, subtitle: `Oracle feed · Portfolio · ${sources.oracles === 'live' ? 'live' : 'snapshot'}`, value: `$${fixed(p.price, sym === 'BTC/USD' ? 0 : 2)}` }] : [];
    }),
  ];
  const pools: SearchOption[] = snapshot.pools.map((p) => {
    const yes = Math.round(p.priceYes * 100);
    return { key: p.address, kind: 'pool', title: p.title, subtitle: `YES ${yes}¢ · NO ${Math.round(p.priceNo * 100)}¢`, value: `${yes}¢`, ellipsis: true };
  });
  return { priceOptions: rankMarkets(prices, (o) => o.title, query), poolOptions: rankMarkets(pools, (o) => o.title, query) };
}

function handleSearchKey(
  e: KeyboardEvent<HTMLInputElement>,
  totalItems: number,
  activeIdx: number,
  allOptions: readonly SearchOption[],
  onClose: (refocus: boolean) => void,
  onSelect: (opt: SearchOption) => void,
  setActiveIdx: (fn: (i: number) => number) => void,
) {
  if (e.key === 'Escape') {
    e.preventDefault();
    return onClose(true);
  }
  if (!totalItems) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    return onSelect(allOptions[Math.min(activeIdx, totalItems - 1)]);
  }
  const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  setActiveIdx((i) => (i + step + totalItems) % totalItems);
}

function MarketSearchPopover({ onClose, onSelect }: { onClose: (refocus: boolean) => void; onSelect: (opt: SearchOption) => void }) {
  const feed = useFeed();
  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const query = q.trim().toLowerCase();
  const { priceOptions, poolOptions } = useMemo(() => buildSearchGroups(feed, query), [feed, query]);
  const allOptions = [...priceOptions, ...poolOptions];
  const totalItems = allOptions.length;

  useEffect(() => input.current?.focus(), []);
  useEffect(() => setActiveIdx(0), [query]);
  useEffect(() => {
    itemRefs.current[Math.min(activeIdx, totalItems - 1)]?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, totalItems]);

  const poolHeader = `$PREDICT · ${feed.snapshot.pools.length} ${feed.sources.pools === 'live' ? 'live' : 'snapshot'} pools`;
  const renderRow = (opt: SearchOption, idx: number) => (
    <li key={opt.key}>
      <button ref={(el) => { itemRefs.current[idx] = el; }} type="button" role="option" aria-selected={idx === activeIdx} data-active={idx === activeIdx || undefined} onMouseEnter={() => setActiveIdx(idx)} onClick={() => onSelect(opt)}>
        <span className={opt.ellipsis ? 't ellipsis' : 't'}>{opt.title}</span>
        <span className="s">{opt.subtitle}</span>
        <span className="v">{opt.value}</span>
      </button>
    </li>
  );

  return (
    <div className="mk-pop" role="dialog" aria-label="Search markets">
      <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => handleSearchKey(e, totalItems, activeIdx, allOptions, onClose, onSelect, setActiveIdx)} placeholder="SOL, BTC, a $PREDICT question…" aria-label="Filter markets" />
      <ul className="mk-list" role="listbox" aria-label="Matching markets">
        {priceOptions.length > 0 && <li className="mk-group">Perps and prices</li>}
        {priceOptions.map((opt, idx) => renderRow(opt, idx))}
        {poolOptions.length > 0 && <li className="mk-group">{poolHeader}</li>}
        {poolOptions.map((opt, j) => renderRow(opt, priceOptions.length + j))}
        {!totalItems && <li className="mk-group">No market matches “{q}”.</li>}
      </ul>
    </div>
  );
}

function MarketSearch() {
  const { setView, setPoolId } = useApp();
  const { open, setOpen, ref } = usePopover();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const hit = (e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !(e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]'));
      if (!hit) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  const onSelect = (opt: SearchOption) => {
    if (opt.kind === 'pool') {
      setPoolId(opt.key);
      setView('predict');
    } else {
      setView(opt.key === 'SOL-PERP' ? 'trade' : 'portfolio');
      if (opt.key !== 'SOL-PERP') requestAnimationFrame(() => document.getElementById(opt.key)?.focus());
    }
    setOpen(false);
  };
  const onClose = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  return (
    <div ref={ref} className="mk-search">
      <button ref={triggerRef} type="button" className="mk-search-btn" aria-label="Search markets" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon.Search />
        <span className="ellipsis">Search markets</span>
        <kbd>/</kbd>
      </button>
      {open && <MarketSearchPopover onClose={onClose} onSelect={onSelect} />}
    </div>
  );
}

/* ---------- Header wallet menu ---------- */

function HeaderWalletMenu({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const { wallet, setWallet, setDeskMode } = useApp();
  const [wallets, setWallets] = useState<DetectedWallet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => setWallets(listWallets());
    refresh();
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

  const real = wallet && wallet.kind !== 'demo';
  const label = wallet ? (wallet.kind === 'demo' ? 'Practice' : shortAddr(wallet.address)) : 'Connect wallet';

  return (
    <div className="anchor">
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
        <span className={`wl ${real ? 'num' : ''}`}>{label}</span>
      </button>
      {open && (
        <div className="popover" style={{ right: 0, top: 48, width: 310 }} role="dialog" aria-label="Wallet">
          {wallet ? (
            <div className="stack tight">
              <div className="row between">
                <span className="label">{wallet.kind === 'demo' ? 'Practice mode' : 'Connected'}</span>
                <Badge tone={wallet.kind === 'demo' ? 'warning' : 'success'}>
                  {wallet.kind === 'demo' ? 'Practice' : wallet.kind === 'standard' ? 'Wallet Standard' : 'Injected'}
                </Badge>
              </div>
              <div className="strong">{wallet.kind === 'demo' ? 'Practice mode' : wallet.name}</div>
              <div className="num micro muted" style={{ wordBreak: 'break-all' }}>
                {wallet.address}
              </div>
              <p className="micro faint">
                {wallet.kind === 'demo'
                  ? 'Practice mode — dry-run previews only, nothing signed.'
                  : 'Place order asks your wallet to sign. This local build never broadcasts.'}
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
                <button
                  key={w.id}
                  type="button"
                  className="btn"
                  data-variant="ghost"
                  style={{ justifyContent: 'flex-start', height: 38 }}
                  disabled={!!busy}
                  onClick={() => void connect(w)}
                >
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

/* ---------- Header ---------- */

export function Header() {
  const feed = useFeed();
  const { wallet, view, setView, deskMode, setDeskMode } = useApp();
  const walletPop = usePopover<HTMLDivElement>();
  const real = wallet && wallet.kind !== 'demo';
  const initial = real ? wallet.name.slice(0, 1).toUpperCase() : 'G';
  return (
    <header className="head">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="brand" aria-label="Galahad">
        <GalahadMark />
        <span>GALAHAD</span>
      </div>
      <MarketSearch />
      {deskMode === 'sim' && (
        <button
          type="button"
          className="mobile-practice-pill"
          aria-label="Practice mode active — tap to switch to Live"
          title="Practice mode ($10,000 play money) — tap to switch back to Live"
          onClick={() => setDeskMode('live')}
        >
          <span className="dot" data-tone="warning" aria-hidden="true" />
          <span>Practice</span>
        </button>
      )}
      <span className="sp" />
      <div className="head-mode" data-component="desk-mode">
        <Seg
          label="Desk mode"
          size="sm"
          value={deskMode}
          onChange={setDeskMode}
          options={[
            {
              value: 'live',
              label: (
                <>
                  {feed.mode === 'live' ? (
                    <span className="live-dot" aria-hidden="true" />
                  ) : (
                    <span className="dot" data-tone={feed.mode === 'partial' ? 'warning' : undefined} aria-hidden="true" />
                  )}
                  Live
                </>
              ),
              title: MODE[feed.mode].summary,
            },
            {
              value: 'sim',
              label: 'Practice',
              title: 'Practice with $10,000 play money — zero wallet needed',
            },
          ]}
        />
      </div>
      <div ref={walletPop.ref} className="row" style={{ gap: 10 }}>
        {deskMode === 'sim' ? (
          <span className="acct" title="Practice balance — $10,000 play money">
            <span className="muted">Play</span>
            <b>{usd(DEMO_ACCOUNT.availableUsdc, 0)}</b>
          </span>
        ) : real ? (
          <span className="acct" title="Connected wallet">
            <b>{usd(DEMO_ACCOUNT.availableUsdc, 0)}</b>
            <span className="muted">USDC · {shortAddr(wallet.address)}</span>
          </span>
        ) : (
          <button
            type="button"
            className="acct acct-btn"
            title="Connect a Solana wallet"
            onClick={() => walletPop.setOpen(!walletPop.open)}
          >
            <span className="muted">Not connected</span>
          </button>
        )}
        <HeaderWalletMenu open={walletPop.open} setOpen={walletPop.setOpen} />
      </div>
      <button
        type="button"
        className="head-avatar"
        aria-label="Open Profile & history"
        aria-current={view === 'profile' ? 'page' : undefined}
        title="Profile & history (5)"
        onClick={() => setView('profile')}
      >
        {initial}
      </button>
    </header>
  );
}

/* ---------- Sidebar: floating pill groups ---------- */

function UtilButton({
  label,
  short,
  meta,
  icon,
  dot,
  badge,
  className,
  children,
  onClick,
}: {
  label: string;
  short: string;
  meta?: string;
  icon: ReactElement;
  dot?: 'live' | 'partial' | 'sim';
  badge?: number | null;
  className?: string;
  children?: (close: () => void) => ReactElement;
  onClick?: () => void;
}) {
  const { open, setOpen, ref } = usePopover<HTMLLIElement>();
  const btn = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [top, setTop] = useState(64);
  useLayoutEffect(() => {
    if (!open || !children) return;
    const place = () => {
      const mobile = window.innerWidth <= 760;
      if (mobile) {
        setTop(56);
        return;
      }
      const r = btn.current?.getBoundingClientRect();
      const h = popRef.current?.offsetHeight ?? 0;
      const anchorUp = (r?.top ?? 0) > window.innerHeight / 2;
      const desired = anchorUp ? (r?.bottom ?? window.innerHeight - 16) - h : (r?.top ?? 64);
      const maxTop = Math.max(64, window.innerHeight - 16 - h);
      setTop(Math.max(64, Math.min(desired, maxTop)));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, children]);
  return (
    <li ref={ref} className={className ? `anchor ${className}` : 'anchor'}>
      <button
        ref={btn}
        type="button"
        className="rail-btn"
        aria-label={label}
        aria-expanded={children ? open : undefined}
        aria-haspopup={children ? 'dialog' : undefined}
        onClick={() => {
          if (onClick) return onClick();
          setOpen(!open);
        }}
      >
        <span className="rail-ic">
          {icon}
          {dot && <span className="rail-dot" data-tone={dot} aria-hidden="true" />}
        </span>
        <span className="rail-lbl">{short}</span>
        {badge != null ? (
          <span className="rail-badge num" aria-hidden="true">
            {badge}
          </span>
        ) : meta ? (
          <span className="rail-meta" aria-hidden="true">
            {meta}
          </span>
        ) : null}
        <span className="tip" aria-hidden="true">
          {label}
        </span>
      </button>
      {open && children && (
        <div ref={popRef} className="popover rail-pop" role="dialog" aria-label={label} style={{ top }}>
          {children(() => setOpen(false))}
        </div>
      )}
    </li>
  );
}

export function Sidebar() {
  const feed = useFeed();
  const { view, setView, sidebarCollapsed, toggleSidebar, startTour, deskMode, setDeskMode } = useApp();
  const busConnected = feed.mode !== 'snapshot';
  useEffect(() => {
    void refreshLeanReceipt();
  }, [busConnected]);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const i = refs.current.findIndex((button) => button === e.target);
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: VIEW_IDS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const id = VIEW_IDS[(next + VIEW_IDS.length) % VIEW_IDS.length];
    setView(id);
    refs.current[VIEW_IDS.indexOf(id)]?.focus();
  };
  return (
    <aside className="side" data-collapsed={sidebarCollapsed ? '' : undefined} data-tour="sidebar" data-component="sidebar" aria-label="Sidebar">
      <div className="side-top">
        <div className="side-head">
          <span className="side-sect">Desk</span>
          <button
            type="button"
            className="side-toggle"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? 'Expand sidebar ([)' : 'Collapse sidebar ([)'}
            onClick={toggleSidebar}
          >
            {sidebarCollapsed ? <ViewIcon.panelRight /> : <ViewIcon.panelLeft />}
          </button>
        </div>
        <nav aria-label="Views" className="rail-top" onKeyDown={onKey}>
          <ul className="pillgroup" data-group="views" aria-label="Views">
            {VIEW_IDS.map((id, i) => {
              const I = ViewIcon[id];
              const m = VIEW_META[id];
              return (
                <li key={id}>
                  <button
                    ref={(el) => {
                      refs.current[i] = el;
                    }}
                    type="button"
                    className="rail-btn"
                    aria-label={`${m.label} (${m.key})`}
                    aria-current={view === id ? 'page' : undefined}
                    tabIndex={view === id || (view === 'learn' && i === 0) ? 0 : -1}
                    onClick={() => setView(id)}
                  >
                    <span className="rail-ic">
                      <I />
                    </span>
                    <span className="rail-lbl">{m.label}</span>
                    <kbd className="rail-kbd" title={`Press ${m.key}`} aria-hidden="true">
                      {m.key}
                    </kbd>
                    <span className="tip" aria-hidden="true">
                      {m.label}
                      <kbd>{m.key}</kbd>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
      <div className="side-foot">
        <ul className="pillgroup rail-tour-desk" data-group="tour" aria-label="Walkthrough">
          <li>
            <button
              type="button"
              className="rail-btn"
              aria-label="How it works (6)"
              aria-current={view === 'learn' ? 'page' : undefined}
              onClick={() => setView('learn')}
            >
              <span className="rail-ic">
                <ViewIcon.learn />
              </span>
              <span className="rail-lbl">How it works</span>
              <kbd className="rail-kbd" title="Press 6" aria-hidden="true">6</kbd>
              <span className="tip" aria-hidden="true">How it works<kbd>6</kbd></span>
            </button>
          </li>
          <UtilButton label="Quick tour (?)" short="Quick tour" meta="?" icon={<ViewIcon.tour />} onClick={startTour} />
        </ul>
        <ul className="pillgroup" data-group="utils" aria-label="Tools and status">
          <UtilButton label="Display & settings" short="Display" meta={deskMode === 'sim' ? 'Practice' : 'Live'} icon={<Icon.Gear />}>
            {(close) => (
              <div className="stack tight" style={{ minWidth: 244 }}>
                <span className="strong">Display</span>
                <div className="row between">
                  <span className="muted">Mode</span>
                  <Seg
                    label="Desk mode"
                    size="sm"
                    value={deskMode}
                    onChange={setDeskMode}
                    options={[
                      { value: 'live', label: 'Live' },
                      { value: 'sim', label: 'Practice' },
                    ]}
                  />
                </div>
                <button
                  type="button"
                  className="btn full"
                  data-size="sm"
                  data-variant="ghost"
                  onClick={() => {
                    close();
                    setView('learn');
                  }}
                >
                  How Galahad works
                </button>
                <button
                  type="button"
                  className="btn full"
                  data-size="sm"
                  onClick={() => {
                    close();
                    startTour();
                  }}
                >
                  Start interactive tour
                </button>
                <p className="micro faint desk-only">1–6 switch views · / search · [ sidebar · ? tour.</p>
              </div>
            )}
          </UtilButton>
        </ul>
      </div>
    </aside>
  );
}

/** Phone: the view rail docks as a 4-item bottom tab bar. */
export function TabBar() {
  const { view, setView } = useApp();
  return (
    <nav className="tabbar" data-tour="tabbar" aria-label="Views">
      {VIEW_IDS.map((id) => {
        const I = ViewIcon[id];
        return (
          <button key={id} type="button" aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
            <span className="ic">
              <I />
            </span>
            {VIEW_META[id].label}
          </button>
        );
      })}
    </nav>
  );
}
