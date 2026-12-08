import { createContext, useContext } from 'react';
import type { TxLeg } from './data/adapter';
import type { DeskMode, HistoryEntry, SharePayload, TraderPrefs } from './data/history';
import type { WalletSession } from './data/wallet';

export type ViewId = 'trade' | 'predict' | 'protect' | 'portfolio' | 'profile' | 'learn';
export const VIEW_IDS: readonly ViewId[] = ['trade', 'predict', 'protect', 'portfolio', 'profile'];
export const ALL_VIEW_IDS: readonly ViewId[] = [...VIEW_IDS, 'learn'];

/** The amount field the ticket renders for the staged order. The view owns the value; the ticket only edits it. */
export interface TicketAmount {
  label: string;
  value: number;
  /** Quick chips are 25 / 50 / 75 / 100% of this. */
  max: number;
  onChange: (v: number) => void;
}

/** What the active view has staged for the Smart Ticket. Views own it; the ticket renders + executes it. */
export interface TicketIntent {
  view: ViewId;
  title: string;
  subtitle: string;
  legs: TxLeg[];
  /** Riskless (arb) bundles pay in every feasible state after fees. */
  riskless?: boolean;
  /**
   * Exclusive intents (e.g. a reduce-only IOC exit) are simulated exactly as staged: the ticket never
   * appends shield legs, so the single exact bus request stays eligible for live RPC simulation.
   */
  exclusive?: boolean;
  /** Perp position to protect when the Crash Shield is on (NO floor for long, YES ceiling for short). */
  shield?: {
    perpNotionalUsd: number;
    liqPrice: number;
    strike: number;
    noPrice: number;
    noMint: string;
    maxLossUsd: number;
    poolAddress?: string;
    shieldSide?: 'YES' | 'NO';
    shieldPrice?: number;
    shieldMint?: string;
  };
  /** Trade's perp risk, summarised in the ticket: direction, leverage, close-out, both worst cases and the funding-bleed guard. */
  perp?: { side?: 'long' | 'short'; lev: number; closeOut: number; worstWith: number; worstWithout: number; scenario: boolean; bleedFlagged: boolean; bleedNote: string };
  /** Editable order size; absent for bundles whose size is fixed by the math (arbs, exits). */
  amount?: TicketAmount;
  /** Plain-words name of the action (e.g. "Buy YES"), shown in the ticket header. */
  verb?: string;
  /** Exclusive intents can be withdrawn from the ticket (e.g. "back to a new order"). */
  onCancel?: () => void;
  note?: string;
}

export interface AppCtx {
  view: ViewId;
  setView: (v: ViewId) => void;
  theme: 'dark';
  wallet: WalletSession | null;
  setWallet: (w: WalletSession | null) => void;
  intent: TicketIntent | null;
  setIntent: (i: TicketIntent | null) => void;
  /** Crash Shield on/off: one switch drives the chart floor, the Shield card, the ticket's shield leg and the canvas light. */
  shieldOn: boolean;
  setShieldOn: (on: boolean) => void;
  /** Selected $PREDICT pool (address) shared by the header market search, Predict and Portfolio. */
  poolId: string | null;
  setPoolId: (id: string | null) => void;
  /** Incoming "Fade me" referral belief (0..1) parsed from URL ?ref_belief=... */
  refBelief: number | null;
  clearRefBelief: () => void;
  /** Live vs Simulate presentation toggle in the top header & mobile settings. */
  deskMode: DeskMode;
  setDeskMode: (m: DeskMode) => void;
  /** Persisted personal risk preferences. */
  prefs: TraderPrefs;
  updatePrefs: (patch: Partial<TraderPrefs>) => void;
  /** Persisted local/wallet trade & simulation history. */
  history: HistoryEntry[];
  recordHistory: (entry: HistoryEntry) => void;
  loadSampleActivity: () => void;
  clearActivity: () => void;
  /** Global viral Share Bet / Trade modal state. */
  shareTarget: SharePayload | null;
  openShare: (payload: SharePayload) => void;
  closeShare: () => void;
  /** Crisp confirmation toast. */
  showToast: (msg: string) => void;
  /** Where the active view wants the order ticket rendered (a DOM slot inside its right column). */
  ticketSlot: HTMLElement | null;
  setTicketSlot: (el: HTMLElement | null) => void;
  /** Opens the plain-language proof sheet, optionally filtered to one Lean module. */
  openProofs: (module?: string) => void;
  /** Collapsible desktop sidebar state. */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  /** First-hand interactive spotlight tour state. */
  tourOpen: boolean;
  tourDismissed: boolean;
  startTour: () => void;
  closeTour: (markSeen?: boolean) => void;
  dismissTourPrompt: () => void;
}

/** R3: the exclusive exit IOC's label is used only on the Exit / Sell side; otherwise the staged order's own title. */
export function orderLabel(exitTitle: string | null, side: 'buy' | 'sell', intentTitle: string | undefined) {
  if (exitTitle !== null) return side === 'sell' ? exitTitle : 'No order';
  return side === 'buy' ? intentTitle ?? 'No order' : 'No order';
}

export const AppContext = createContext<AppCtx | null>(null);

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppContext');
  return ctx;
}
