import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ALL_VIEW_IDS, AppContext, type AppCtx, type TicketIntent, type ViewId } from './store';
import type { WalletSession } from './data/wallet';
import { useFeed } from './data/adapter';
import { recordPrices } from './data/demo';
import {
  buildSampleHistory,
  loadHistory,
  loadPrefs,
  saveHistory,
  savePrefs,
  type DeskMode,
  type HistoryEntry,
  type SharePayload,
  type TraderPrefs,
} from './data/history';
import { Header, Sidebar, TabBar } from './components/TopBar';
import { SmartTicket } from './components/SmartTicket';
import { ProofSheet } from './components/ProofSheet';
import { GuidedTour } from './components/GuidedTour';
import { ShareModal } from './components/ShareModal';
import { TradeShield } from './views/TradeShield';
import { Predict } from './views/Predict';
import { Learn } from './views/Learn';
import { Protect } from './views/Protect';
import { Portfolio } from './views/Portfolio';
import { Profile } from './views/Profile';

export type Theme = 'dark';

const stored = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  const v = localStorage.getItem(key);
  return allowed.includes(v as T) ? (v as T) : fallback;
};

function parseInitialParams(): { view: ViewId | null; pool: string | null; refBelief: number | null; mode: DeskMode | null } {
  if (typeof window === 'undefined') return { view: null, pool: null, refBelief: null, mode: null };
  const p = new URLSearchParams(window.location.search);
  const view = ALL_VIEW_IDS.find((id) => id === p.get('view')) ?? null;
  const pool = p.get('pool');
  const bRaw = p.get('ref_belief');
  const bNum = bRaw != null ? Number(bRaw) : NaN;
  const refBelief = Number.isFinite(bNum) && bNum >= 1 && bNum <= 99 ? bNum / 100 : null;
  const mRaw = p.get('mode');
  const mode = mRaw === 'sim' ? 'sim' : mRaw === 'live' ? 'live' : null;
  return { view, pool, refBelief, mode };
}

export function App() {
  const feed = useFeed();
  const initialUrl = useMemo(parseInitialParams, []);
  const [view, setView] = useState<ViewId>(() => initialUrl.view ?? stored('galahad.view', ALL_VIEW_IDS, 'trade'));
  const theme: Theme = 'dark';
  const [shieldOn, setShieldOn] = useState(() => stored('galahad.shield', ['on', 'off'] as const, 'on') === 'on');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    const saved = localStorage.getItem('galahad.sidebar');
    if (saved === 'collapsed') return true;
    if (saved === 'expanded') return false;
    return typeof window !== 'undefined' ? window.innerWidth < 1320 : false;
  });
  const [prefs, setPrefs] = useState<TraderPrefs>(() => {
    const p = loadPrefs();
    return initialUrl.mode ? { ...p, deskMode: initialUrl.mode } : p;
  });
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [shareTarget, setShareTarget] = useState<SharePayload | null>(null);
  const [refBelief, setRefBelief] = useState<number | null>(initialUrl.refBelief);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [tourOpen, setTourOpen] = useState(false);
  const [tourDismissed, setTourDismissed] = useState(() => localStorage.getItem('galahad.tour.seen') === '1');
  const [wallet, setWallet] = useState<WalletSession | null>(null);
  const [intent, setIntent] = useState<TicketIntent | null>(null);
  const [poolId, setPoolId] = useState<string | null>(initialUrl.pool);
  const [ticketSlot, setTicketSlot] = useState<HTMLElement | null>(null);
  const [proofs, setProofs] = useState<{ open: boolean; module?: string }>({ open: false });

  const openProofs = useCallback((module?: string) => setProofs({ open: true, module }), []);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => { if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current); }, []);

  const updatePrefs = useCallback((patch: Partial<TraderPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePrefs(next);
      return next;
    });
  }, []);

  const setDeskMode = useCallback((m: DeskMode) => {
    updatePrefs({ deskMode: m });
    showToast(m === 'live' ? 'Live mainnet mode' : 'Practice mode — $10,000 play money');
  }, [updatePrefs, showToast]);

  const recordHistory = useCallback((entry: HistoryEntry) => {
    setHistory((prev) => {
      const next = [entry, ...prev.filter((e) => e.id !== entry.id)].slice(0, 60);
      saveHistory(next);
      return next;
    });
  }, []);

  const loadSampleActivity = useCallback(() => {
    const samples = buildSampleHistory(feed.snapshot.book.slot, feed.snapshot.book.markPrice);
    setHistory(samples);
    saveHistory(samples);
    showToast('Loaded sample history (5 entries)');
  }, [feed.snapshot.book.slot, feed.snapshot.book.markPrice, showToast]);

  const clearActivity = useCallback(() => {
    setHistory([]);
    saveHistory([]);
    showToast('Cleared local history');
  }, [showToast]);

  const openShare = useCallback((payload: SharePayload) => setShareTarget(payload), []);
  const closeShare = useCallback(() => setShareTarget(null), []);
  const clearRefBelief = useCallback(() => setRefBelief(null), []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('galahad.sidebar', next ? 'collapsed' : 'expanded');
      return next;
    });
  }, []);
  const startTour = useCallback(() => setTourOpen(true), []);
  const closeTour = useCallback((markSeen = true) => {
    setTourOpen(false);
    if (markSeen) {
      setTourDismissed(true);
      localStorage.setItem('galahad.tour.seen', '1');
    }
  }, []);
  const dismissTourPrompt = useCallback(() => {
    setTourDismissed(true);
    localStorage.setItem('galahad.tour.seen', '1');
  }, []);

  useEffect(() => recordPrices(feed), [feed]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = 'dark';
    localStorage.setItem('galahad.theme', 'dark');
  }, []);
  useEffect(() => {
    document.documentElement.dataset.shield = shieldOn ? 'on' : 'off';
    localStorage.setItem('galahad.shield', shieldOn ? 'on' : 'off');
  }, [shieldOn]);
  useEffect(() => {
    document.documentElement.dataset.sidebar = sidebarCollapsed ? 'collapsed' : 'expanded';
  }, [sidebarCollapsed]);
  useEffect(() => {
    document.documentElement.dataset.reduceMotion = prefs.reduceMotion ? 'on' : 'off';
  }, [prefs.reduceMotion]);
  useEffect(() => {
    localStorage.setItem('galahad.view', view);
    window.scrollTo({ top: 0 });
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.get('view') !== view) {
        url.searchParams.set('view', view);
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
    }
  }, [view]);

  // 1–6 switch views, [ toggles sidebar, ? starts the tour (unless typing or inside a dialog).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable], dialog, [role="slider"]')) return;
      const i = ['1', '2', '3', '4', '5', '6'].indexOf(e.key);
      if (i >= 0) {
        setView(ALL_VIEW_IDS[i]);
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        toggleSidebar();
      } else if (e.key === '?') {
        e.preventDefault();
        setTourOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSidebar]);

  const ctx = useMemo<AppCtx>(
    () => ({
      view,
      setView,
      theme,
      wallet,
      setWallet,
      intent,
      setIntent,
      shieldOn,
      setShieldOn,
      poolId,
      setPoolId,
      refBelief,
      clearRefBelief,
      deskMode: prefs.deskMode,
      setDeskMode,
      prefs,
      updatePrefs,
      history,
      recordHistory,
      loadSampleActivity,
      clearActivity,
      shareTarget,
      openShare,
      closeShare,
      showToast,
      ticketSlot,
      setTicketSlot,
      openProofs,
      sidebarCollapsed,
      toggleSidebar,
      tourOpen,
      tourDismissed,
      startTour,
      closeTour,
      dismissTourPrompt,
    }),
    [
      view,
      theme,
      wallet,
      intent,
      shieldOn,
      poolId,
      refBelief,
      clearRefBelief,
      prefs,
      setDeskMode,
      updatePrefs,
      history,
      recordHistory,
      loadSampleActivity,
      clearActivity,
      shareTarget,
      openShare,
      closeShare,
      showToast,
      ticketSlot,
      openProofs,
      sidebarCollapsed,
      toggleSidebar,
      tourOpen,
      tourDismissed,
      startTour,
      closeTour,
      dismissTourPrompt,
    ],
  );

  return (
    <AppContext.Provider value={ctx}>
      <div className="app">
        <Header />
        <Sidebar />
        <main className="main" id="main" data-view={view}>
          {view === 'trade' && <TradeShield />}
          {view === 'predict' && <Predict />}
          {view === 'protect' && <Protect />}
          {view === 'learn' && <Learn />}
          {view === 'portfolio' && <Portfolio />}
          {view === 'profile' && <Profile />}
        </main>
        <TabBar />
        <SmartTicket />
        <ShareModal payload={shareTarget} onClose={closeShare} />
        <ProofSheet open={proofs.open} module={proofs.module} onClose={() => setProofs((p) => ({ ...p, open: false }))} />
        <GuidedTour />
        {toast && (
          <div className="toast" role="status" aria-live="polite">
            {toast}
          </div>
        )}
      </div>
    </AppContext.Provider>
  );
}
