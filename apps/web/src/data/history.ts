/**
 * Honest trader history, risk preferences, and viral share payload helpers.
 * Starts clean at 0 on a fresh browser (zero fabricated default counts); grows automatically
 * on every simulation or signed trade, with an explicit opt-in sample loader for demos.
 */

export type DeskMode = 'live' | 'sim';
export type HistoryKind = 'shield' | 'predict' | 'range';

export interface HistoryEntry {
  id: string;
  timestampMs: number;
  kind: HistoryKind;
  title: string;
  side: string;
  tone: 'safe' | 'up' | 'down';
  stakeUsd: number;
  outcomeLabel: string;
  detailLine: string;
  status: 'Simulated' | 'Signed';
  slot: number;
  /** Crash Shield fields */
  worstWith?: number;
  worstWithout?: number;
  savedUsd?: number;
  strike?: number;
  spotPrice?: number;
  shieldCostUsd?: number;
  exitCover?: number;
  /** Predict fields */
  marketProb?: number;
  yourOdds?: number;
  payoutIfWinUsd?: number;
  profitIfWinUsd?: number;
  multiplier?: number;
  roomWrongPts?: number;
  poolAddress?: string;
}

export interface TraderPrefs {
  deskMode: DeskMode;
  suggestShield: boolean;
  warnOverTwoPct: boolean;
  hideSizeDefault: boolean;
  reduceMotion: boolean;
}

export interface SharePayload {
  kind: HistoryKind;
  title: string;
  side: 'YES' | 'NO' | 'SHIELD' | 'RANGE';
  entryCents?: number;
  yourOddsPct?: number;
  stakeUsd: number;
  bankrollPct?: number;
  payoutIfWinUsd?: number;
  profitIfWinUsd?: number;
  multiplier?: number;
  roomWrongPts?: number;
  worstWith?: number;
  worstWithout?: number;
  savedUsd?: number;
  shieldCostUsd?: number;
  strike?: number;
  spotPrice?: number;
  exitCover?: number;
  slot: number;
  poolAddress?: string;
  mode: DeskMode;
  handle: string;
  tierLabel: string;
  isSample?: boolean;
}

const HISTORY_KEY = 'galahad.history.v1';
const PREFS_KEY = 'galahad.prefs.v1';

export const DEFAULT_PREFS: TraderPrefs = {
  deskMode: 'live',
  suggestShield: true,
  warnOverTwoPct: true,
  hideSizeDefault: false,
  reduceMotion: false,
};

export function loadPrefs(): TraderPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<TraderPrefs>;
    return {
      deskMode: parsed.deskMode === 'sim' ? 'sim' : 'live',
      suggestShield: parsed.suggestShield ?? true,
      warnOverTwoPct: parsed.warnOverTwoPct ?? true,
      hideSizeDefault: parsed.hideSizeDefault ?? false,
      reduceMotion: parsed.reduceMotion ?? false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: TraderPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors in private browsing.
  }
}

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveHistory(entries: HistoryEntry[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, 60)));
  } catch {
    // Ignore storage quota errors in private browsing.
  }
}

export function buildSampleHistory(slot: number, spotPrice: number): HistoryEntry[] {
  const now = Date.now();
  const h = 3_600_000;
  return [
    {
      id: 'sample-shield-1',
      timestampMs: now - 1 * h,
      kind: 'shield',
      title: 'SOL-PERP 12× · Entry $60.44 · Floor $60',
      side: 'Long + Shield',
      tone: 'safe',
      stakeUsd: 6000,
      outcomeLabel: 'Max loss −$3,706',
      detailLine: 'saves $2,294',
      status: 'Simulated',
      slot,
      worstWith: -3706,
      worstWithout: -6000,
      savedUsd: 2294,
      strike: 60,
      spotPrice: 60.44,
      shieldCostUsd: 3244,
      exitCover: 7.3,
    },
    {
      id: 'sample-predict-1',
      timestampMs: now - 3 * h,
      kind: 'predict',
      title: 'SOL > $65 · Dec 15',
      side: 'YES @ 30¢',
      tone: 'up',
      stakeUsd: 200,
      outcomeLabel: '+$467 if YES',
      detailLine: 'Your odds 38%',
      status: 'Simulated',
      slot,
      marketProb: 0.3,
      yourOdds: 0.38,
      payoutIfWinUsd: 667,
      profitIfWinUsd: 467,
      multiplier: 3.33,
      roomWrongPts: 4.1,
      strike: 65,
      spotPrice,
    },
    {
      id: 'sample-predict-2',
      timestampMs: now - 14 * h,
      kind: 'predict',
      title: 'BTC < $40,000 · Dec 31',
      side: 'NO @ 72¢',
      tone: 'down',
      stakeUsd: 350,
      outcomeLabel: '+$136 if NO',
      detailLine: 'Your odds 80%',
      status: 'Simulated',
      slot,
      marketProb: 0.28,
      yourOdds: 0.2,
      payoutIfWinUsd: 486,
      profitIfWinUsd: 136,
      multiplier: 1.39,
      roomWrongPts: 5.2,
    },
    {
      id: 'sample-range-1',
      timestampMs: now - 22 * h,
      kind: 'range',
      title: 'SOL $55–$65 Range Band',
      side: 'All or none',
      tone: 'safe',
      stakeUsd: 1000,
      outcomeLabel: 'Pays $1,310 inside band',
      detailLine: '1 atomic route',
      status: 'Simulated',
      slot,
      payoutIfWinUsd: 1310,
      profitIfWinUsd: 310,
      multiplier: 1.31,
      spotPrice,
    },
    {
      id: 'sample-predict-3',
      timestampMs: now - 40 * h,
      kind: 'predict',
      title: 'ETH > $1,600 · Dec 31',
      side: 'YES @ 23¢',
      tone: 'up',
      stakeUsd: 150,
      outcomeLabel: '+$502 if YES',
      detailLine: 'Your odds 31%',
      status: 'Simulated',
      slot,
      marketProb: 0.23,
      yourOdds: 0.31,
      payoutIfWinUsd: 652,
      profitIfWinUsd: 502,
      multiplier: 4.35,
      roomWrongPts: 4.9,
    },
  ];
}

export function computeProfileStats(entries: readonly HistoryEntry[]) {
  const downsideSavedUsd = entries.reduce((sum, e) => sum + Math.max(0, e.savedUsd ?? 0), 0);
  const shieldRuns = entries.filter((e) => e.kind === 'shield').length;
  const margins = entries.map((e) => e.roomWrongPts).filter((v): v is number => typeof v === 'number' && v > 0);
  const avgRoomWrongPct = margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : 0;
  const predictCalls = entries.filter((e) => e.kind === 'predict');
  const resolvedCount = Math.min(5, predictCalls.length > 0 ? 1 : 0);
  // Protective-habit points: earned by shielded runs & safe previews (never daily trading volume streaks).
  const points = Math.min(2000, shieldRuns * 240 + entries.length * 110);
  const tierLabel = points >= 2000 ? 'Shield Tier III' : points >= 700 ? 'Shield Tier II' : 'Shield Tier I';
  const nextTierLabel = points >= 2000 ? 'Master Guardian' : points >= 700 ? 'Shield Tier III' : 'Shield Tier II';
  const tierTarget = points >= 2000 ? 3000 : points >= 700 ? 2000 : 700;
  const tierPct = Math.min(100, Math.round((points / tierTarget) * 100));

  const topCalls = [...predictCalls]
    .sort((a, b) => (b.profitIfWinUsd ?? 0) - (a.profitIfWinUsd ?? 0))
    .slice(0, 3);

  return {
    downsideSavedUsd,
    shieldRuns,
    avgRoomWrongPct,
    totalRuns: entries.length,
    resolvedCount,
    points,
    tierLabel,
    nextTierLabel,
    tierTarget,
    tierPct,
    topCalls,
  };
}

export function entryToSharePayload(e: HistoryEntry, mode: DeskMode, handle: string, tierLabel: string): SharePayload {
  const isNo = e.side.toUpperCase().startsWith('NO');
  return {
    kind: e.kind,
    title: e.title,
    side: e.kind === 'shield' ? 'SHIELD' : e.kind === 'range' ? 'RANGE' : isNo ? 'NO' : 'YES',
    entryCents: e.marketProb != null ? Math.round((isNo ? 1 - e.marketProb : e.marketProb) * 100) : undefined,
    yourOddsPct: e.yourOdds != null ? Math.round((isNo ? 1 - e.yourOdds : e.yourOdds) * 100) : undefined,
    stakeUsd: e.stakeUsd,
    bankrollPct: +(Math.min(100, (e.stakeUsd / 10_000) * 100)).toFixed(1),
    payoutIfWinUsd: e.payoutIfWinUsd,
    profitIfWinUsd: e.profitIfWinUsd,
    multiplier: e.multiplier,
    roomWrongPts: e.roomWrongPts,
    worstWith: e.worstWith,
    worstWithout: e.worstWithout,
    savedUsd: e.savedUsd,
    shieldCostUsd: e.shieldCostUsd,
    strike: e.strike,
    spotPrice: e.id === 'sample-shield-1' ? 60.44 : e.spotPrice,
    exitCover: e.exitCover,
    slot: e.slot,
    poolAddress: e.poolAddress,
    mode,
    handle,
    tierLabel,
    isSample: e.id.startsWith('sample-'),
  };
}

const MONTHS_RE = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*';
const DATE_RE = new RegExp(`(?:\\b(\\d{1,2})\\s+(${MONTHS_RE})\\b|\\b(${MONTHS_RE})\\s+(\\d{1,2})\\b)`, 'i');

function formatMonthDay(match: RegExpMatchArray): string {
  const day = match[1] ?? match[4];
  const rawMonth = match[2] ?? match[3];
  const mon = rawMonth.slice(0, 1).toUpperCase() + rawMonth.slice(1, 3).toLowerCase();
  return `${mon} ${Number(day)}`;
}

export function formatShortPoolTitle(rawTitle: string): string {
  const normalized = rawTitle.replace(/(\S\s+)Before\b/g, '$1before');
  const asset = normalized.match(/^(?:will\s+)?(SOL|BTC|ETH)\s+(?:be\s+)?(above|below|≥|>=|≤|<=|>|<)\s+\$([\d,]+(?:\.\d+)?k?)/i);
  if (asset) {
    const sym = asset[1].toUpperCase();
    const op = /^(below|≤|<=|<)$/i.test(asset[2]) ? '<' : '>';
    const strike = asset[3];
    const rest = normalized.slice((asset.index ?? 0) + asset[0].length);
    const dateMatch = rest.match(DATE_RE);
    return dateMatch ? `${sym} ${op} $${strike} · ${formatMonthDay(dateMatch)}` : `${sym} ${op} $${strike}`;
  }
  return normalized;
}

export function categorizePool(title: string): 'Crypto' | 'Macro' | 'Politics' | 'Science' | 'World' {
  const t = title.toLowerCase();
  if (/\bsol\b|\bbtc\b|\beth\b|\bcrypto\b|\bbitcoin\b|\bsolana\b|\bethereum\b/.test(t)) return 'Crypto';
  if (/\bonion futures act\b|\bnba\b|\bnfl\b|\bmlb\b|\bnhl\b|\bfifa\b|\bworld cup\b|\bsuper bowl\b|\bplayoffs?\b|\bchampionship\b|\bbasketball\b|\bfootball\b|\bsoccer\b|\bwarriors\b|\blakers\b|\bceltics\b|\bknicks\b|\bbucks\b|\bnuggets\b|\bthunder\b/.test(t)) return 'World';
  if (/\bfed\b|\bfederal reserve\b|\binterest rate\b|\brate cut\b|\brate hike\b|\binflation\b|\bgdp\b|\brecession\b|\bcpi\b|\btreasury\b|\btariff|\busd\b/.test(t)) return 'Macro';
  if (/\belection\b|\bpresident\b|\bukraine\b|\bwar\b|\bsenate\b|\bnato\b|\bvote\b|\bcongress\b|\bprime minister\b/.test(t)) return 'Politics';
  if (/\bearthquake\b|\bhodge\b|\bconjecture\b|\bmath\b|\bai\b|\bmars\b|\bspace\b|\bnobel\b|\bscience\b|\bhottest\b/.test(t)) return 'Science';
  return 'World';
}
