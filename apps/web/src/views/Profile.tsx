import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { DEMO_ACCOUNT } from '../data/demo';
import {
  computeProfileStats,
  entryToSharePayload,
  formatShortPoolTitle,
  type HistoryEntry,
  type HistoryKind,
} from '../data/history';
import { shortAddr } from '../data/wallet';
import { useApp } from '../store';
import { Icon, Seg, Switch, usd } from '../ui';
import { CREST_SIZE_DESKTOP, CREST_SIZE_MOBILE, ShieldCrest3D } from '../components/ShieldCrest3D';
import './profile.css';

type HistoryFilter = 'all' | HistoryKind;

function useIsMobile() {
  const [mobile, setMobile] = useState(() => (typeof window !== 'undefined' ? window.matchMedia('(max-width: 760px)').matches : false));
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)');
    const onChange = () => setMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return mobile;
}

function formatRelativeTime(tsMs: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function parsePodiumParts(entry: HistoryEntry): { asset: string; sideTag: string; target: string } {
  const short = formatShortPoolTitle(entry.title);
  const sideWord = entry.side.toUpperCase().startsWith('NO') ? 'NO' : 'YES';
  const m = short.match(/^(SOL|BTC|ETH)\s+([<>]\s*\$[\d,.]+)/i);
  if (m) return { asset: m[1].toUpperCase(), sideTag: sideWord, target: m[2] };
  const firstWord = short.split(' ')[0] ?? 'Call';
  return { asset: firstWord.slice(0, 8), sideTag: sideWord, target: short.slice(firstWord.length).trim() || entry.side };
}

function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ---------- Inline micro glyphs ---------- */

function HexIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" aria-hidden="true">
      <path d="M8 1.6 13.5 4.8v6.4L8 14.4 2.5 11.2V4.8Z" />
    </svg>
  );
}

function RangeIcon() {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
      <path d="M2.25 5.25h11.5M2.25 10.75h11.5" />
      <path d="M5 8h6" strokeDasharray="1.8 2" />
    </svg>
  );
}

function TargetArcIcon() {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
      <path d="M2.5 11.25a5.5 5.5 0 0 1 11 0" />
      <path d="M8 11.25 10.7 7.6" />
    </svg>
  );
}

function HexMedal({ kind, size = 32 }: { kind: 'silver' | 'gold' | 'emerald' | 'copper'; size?: number }) {
  const uid = useId();
  const palette =
    kind === 'gold'
      ? (['#FCE58E', '#EAB354', '#8F6A12'] as const)
      : kind === 'emerald'
        ? (['#9BF7C8', '#32E88A', '#0D7A44'] as const)
        : kind === 'copper'
          ? (['#F2CFB2', '#C08A62', '#6E452B'] as const)
          : (['#F1F4F7', '#C4CBD4', '#727B86'] as const);
  const height = Math.round(size * 1.1);
  return (
    <span className="prof-medal" style={{ width: size, height }} aria-hidden="true">
      <svg viewBox="0 0 100 110">
        <defs>
          <linearGradient id={`${uid}-a`} x1="0" y1="0" x2="0.3" y2="1">
            <stop offset="0" stopColor={palette[0]} />
            <stop offset="0.55" stopColor={palette[1]} />
            <stop offset="1" stopColor={palette[2]} />
          </linearGradient>
          <linearGradient id={`${uid}-b`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={palette[2]} />
            <stop offset="1" stopColor={palette[1]} />
          </linearGradient>
        </defs>
        <path d="M50 3L94 28V82L50 107 6 82V28Z" fill={`url(#${uid}-a)`} />
        <path d="M50 14L84 33.5V76.5L50 96 16 76.5V33.5Z" fill={`url(#${uid}-b)`} opacity="0.58" />
        <path d="M50 29l18 7v17c0 12-8 20-18 25-10-5-18-13-18-25V36Z" fill={palette[0]} opacity="0.94" />
        <path d="M50 37l11 4.5V53c0 7.5-4.5 12.5-11 16Z" fill={palette[2]} opacity="0.48" />
      </svg>
    </span>
  );
}

/* ---------- Pill-rounded 5-segment calibration arc (Scrawl #8 — strokeLinecap="round") ---------- */

function CalibrationGauge({ resolved, goal }: { resolved: number; goal: number }) {
  const glowId = useId();
  const cx = 100;
  const cy = 102;
  const r = 76;
  const sw = 14;
  // Wide enough angular gap so rounded caps (radius 7px each) keep crisp open separation.
  const segSlot = Math.PI / goal;
  const capGap = (15.5 * Math.PI) / 180;

  const polar = (theta: number): [number, number] => [cx + r * Math.cos(theta), cy - r * Math.sin(theta)];
  const arcPath = (a0: number, a1: number) => {
    const [x0, y0] = polar(a0);
    const [x1, y1] = polar(a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };

  const trackColor = 'rgba(255, 255, 255, 0.09)';
  const litStops = ['#74d6a6', '#9ce6c2', '#c8f0dd', '#e3f4ec', '#f4f5f7'];

  const segments = Array.from({ length: goal }, (_, i) => {
    const a0 = Math.PI - i * segSlot - capGap / 2;
    const a1 = Math.PI - (i + 1) * segSlot + capGap / 2;
    return { i, d: arcPath(a0, a1), active: i < resolved };
  });

  return (
    <div className="prof-gauge-wrap">
      <svg viewBox="0 0 200 112" role="img" aria-label={`${resolved} of ${goal} resolved calls`}>
        <defs>
          <filter id={glowId} filterUnits="userSpaceOnUse" x="-20" y="-20" width="240" height="160">
            <feGaussianBlur stdDeviation="2.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {segments.map((seg) => (
          <path key={`t-${seg.i}`} d={seg.d} fill="none" stroke={trackColor} strokeWidth={sw} strokeLinecap="round" />
        ))}
        <g filter={`url(#${glowId})`}>
          {segments
            .filter((seg) => seg.active)
            .map((seg) => (
              <path key={`l-${seg.i}`} d={seg.d} fill="none" stroke={litStops[seg.i] ?? litStops[0]} strokeWidth={sw} strokeLinecap="round" />
            ))}
        </g>
      </svg>
      <div className="prof-gauge-read">
        <div className="prof-gauge-big num">
          {resolved}
          <small> / {goal}</small>
        </div>
        <div className="prof-gauge-sub">resolved calls</div>
      </div>
    </div>
  );
}

/* ---------- Top 3 Calls Podium (Scrawl #9 — seamless fade into card floor) ---------- */

function PodiumCard({ topCalls }: { topCalls: readonly HistoryEntry[] }) {
  const slots: Array<{ rank: 1 | 2 | 3; label: string; medal: 'gold' | 'silver' | 'copper'; entry: HistoryEntry | undefined }> = [
    { rank: 2, label: '2nd', medal: 'silver', entry: topCalls[1] },
    { rank: 1, label: '1st', medal: 'gold', entry: topCalls[0] },
    { rank: 3, label: '3rd', medal: 'copper', entry: topCalls[2] },
  ];

  return (
    <section className="card prof-podium-card" data-component="profile-podium" aria-label={topCalls.length > 0 ? 'Top 3 open calls' : 'Top 3 calls'}>
      <div className="card-h">
        <h2>{topCalls.length > 0 ? 'Top 3 open calls' : 'Top 3 calls'}</h2>
        <span className="micro faint">{topCalls.length > 0 ? 'if they win' : 'none yet'}</span>
      </div>
      <div className="prof-podium">
        {slots.map(({ rank, label, medal, entry }) => {
          const parsed = entry ? parsePodiumParts(entry) : null;
          const profit = entry?.profitIfWinUsd ?? 0;
          return (
            <div key={rank} className="prof-pod">
              <HexMedal kind={medal} size={rank === 1 ? 36 : 30} />
              <div className="prof-pod-who" title={entry?.title ?? 'Open podium slot'}>
                {parsed ? `${parsed.asset} · ${parsed.sideTag === 'NO' ? '↘ NO' : '↗ YES'}` : 'Open slot'}
              </div>
              <div className="prof-pod-sub">{parsed ? parsed.target : 'Place a call'}</div>
              <span className="prof-pod-gain num" data-empty={!entry ? '' : undefined}>
                {entry ? `+${usd(Math.round(profit), 0)}` : '—'}
              </span>
              <div className="prof-pod-col" data-rank={rank}>
                <span>{label}</span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ---------- Filterable History Card ---------- */

function HistoryCard({
  history,
  filter,
  setFilter,
  onShare,
  onLoadSample,
  onGoTrade,
}: {
  history: readonly HistoryEntry[];
  filter: HistoryFilter;
  setFilter: (f: HistoryFilter) => void;
  onShare: (e: HistoryEntry) => void;
  onLoadSample: () => void;
  onGoTrade: () => void;
}) {
  const counts = useMemo(
    () => ({
      all: history.length,
      shield: history.filter((e) => e.kind === 'shield').length,
      predict: history.filter((e) => e.kind === 'predict').length,
      range: history.filter((e) => e.kind === 'range').length,
    }),
    [history],
  );

  const visible = useMemo(() => (filter === 'all' ? history : history.filter((e) => e.kind === filter)), [history, filter]);

  return (
    <section className="card prof-history" data-component="profile-history" aria-label="Activity history">
      <div className="prof-hist-head">
        <div className="row" style={{ gap: 8 }}>
          <h2>History</h2>
          <span className="micro faint num">{history.length} {history.length === 1 ? 'entry' : 'entries'}</span>
        </div>
        <div className="seg prof-filter-seg" role="group" aria-label="Filter history" data-size="sm">
          {(
            [
              ['all', 'All', counts.all],
              ['shield', 'Crash Shield', counts.shield],
              ['predict', 'Predict', counts.predict],
              ['range', 'Range Band', counts.range],
            ] as const
          ).map(([id, label, count]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
              <span className="prof-filter-ct num">{count}</span>
            </button>
          ))}
        </div>
      </div>

      {history.length === 0 ? (
        <div className="prof-empty">
          <span className="prof-empty-kicker">$0 saved yet · Shield Tier I</span>
          <h3>Your trading history starts clean</h3>
          <p>Each shield preview, prediction, and signed trade shows up here automatically.</p>
          <div className="prof-empty-acts">
            <button type="button" className="btn" data-variant="primary" onClick={onLoadSample}>
              Load sample activity
            </button>
            <button type="button" className="btn" data-variant="ghost" onClick={onGoTrade}>
              Go to Trade
            </button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <p className="small muted" style={{ padding: '12px 4px' }}>
          No entries in this filter yet.
        </p>
      ) : (
        <ul className="prof-hist-list">
          {visible.map((entry) => {
            const shortTitle = formatShortPoolTitle(entry.title);
            const icon = entry.kind === 'shield' ? <Icon.Shield /> : entry.kind === 'range' ? <RangeIcon /> : <TargetArcIcon />;
            const isPredict = entry.kind === 'predict';
            const sideWord = entry.side.toUpperCase().startsWith('NO') ? 'NO' : 'YES';
            const chipTone = isPredict ? entry.tone : 'neutral';
            const iconTone = entry.kind === 'range' ? 'neutral' : entry.tone;
            return (
              <li key={entry.id} className="prof-hrow">
                <span className="prof-hico" data-tone={iconTone} aria-hidden="true">
                  {icon}
                </span>
                <div className="prof-hmain">
                  <div className="prof-htitle" title={entry.title}>
                    {shortTitle}
                  </div>
                  <div className="prof-hmeta" title={entry.status}>
                    <span className="prof-side-badge" data-tone={chipTone}>
                      {isPredict ? (
                        <>
                          <span aria-hidden="true">{sideWord === 'NO' ? '↘' : '↗'}</span> {entry.side}
                        </>
                      ) : (
                        entry.side
                      )}
                    </span>
                    <span className="prof-hmeta-sep num ellipsis">
                      {formatRelativeTime(entry.timestampMs)} · {usd(entry.stakeUsd, 0)}
                    </span>
                  </div>
                </div>
                <div className="prof-hout num">
                  <b>{entry.outcomeLabel}</b>
                  <small>{entry.detailLine}</small>
                </div>
                <button
                  type="button"
                  className="prof-share-btn"
                  data-act="share-entry"
                  aria-label={`Share ${shortTitle}`}
                  onClick={() => onShare(entry)}
                >
                  <Icon.Share />
                  <span>Share</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ---------- Shared Risk Settings controls (desktop card + mobile sheet) ---------- */

function RiskSettingsControls({
  suggestShield,
  warnOverTwoPct,
  hideSizeDefault,
  reduceMotion,
  historyCount,
  onUpdatePrefs,
  onLoadSample,
  onClearHistory,
}: {
  suggestShield: boolean;
  warnOverTwoPct: boolean;
  hideSizeDefault: boolean;
  reduceMotion: boolean;
  historyCount: number;
  onUpdatePrefs: (patch: { suggestShield?: boolean; warnOverTwoPct?: boolean; hideSizeDefault?: boolean; reduceMotion?: boolean }) => void;
  onLoadSample: () => void;
  onClearHistory: () => void;
}) {
  return (
    <div className="prof-settings-list">
      <div className="prof-setrow">
        <Switch on={suggestShield} onChange={(v) => onUpdatePrefs({ suggestShield: v })} signal>
          <span className="prof-setrow-tx">
            <b>Suggest Crash Shield above 5×</b>
            <small>Offer floor protection on leveraged longs</small>
          </span>
        </Switch>
      </div>
      <div className="prof-setrow">
        <Switch on={warnOverTwoPct} onChange={(v) => onUpdatePrefs({ warnOverTwoPct: v })} signal>
          <span className="prof-setrow-tx">
            <b>Warn above 2% of bankroll</b>
            <small>Flag single bets above the safe cap</small>
          </span>
        </Switch>
      </div>
      <div className="prof-setrow">
        <Switch on={hideSizeDefault} onChange={(v) => onUpdatePrefs({ hideSizeDefault: v })}>
          <span className="prof-setrow-tx">
            <b>Hide $ size on share cards</b>
            <small>Show %, ¢ and margin of safety without dollar amounts</small>
          </span>
        </Switch>
      </div>
      <div className="prof-setrow">
        <Switch on={reduceMotion} onChange={(v) => onUpdatePrefs({ reduceMotion: v })}>
          <span className="prof-setrow-tx">
            <b>Reduce motion</b>
            <small>Pause 3D crest sheen and transitions</small>
          </span>
        </Switch>
      </div>
      <div className="prof-setrow">
        <span className="prof-setrow-tx">
          <b>Local history</b>
          <small>{historyCount > 0 ? `${historyCount} saved on this device` : 'Empty on this browser'}</small>
        </span>
        {historyCount > 0 ? (
          <button type="button" className="btn" data-size="sm" data-variant="ghost" onClick={onClearHistory}>
            Clear history
          </button>
        ) : (
          <button type="button" className="btn" data-size="sm" onClick={onLoadSample}>
            Load sample
          </button>
        )}
      </div>
    </div>
  );
}

/* ---------- Mobile Slide-Up Settings Sheet (<dialog className="modal settings-sheet">) ---------- */

function MobileSettingsSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { deskMode, setDeskMode, prefs, updatePrefs, history, loadSampleActivity, clearActivity } = useApp();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="modal settings-sheet"
      data-component="mobile-settings"
      aria-labelledby="mobile-settings-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="settings-grab" aria-hidden="true" />
      <div className="settings-head">
        <h2 id="mobile-settings-title">Settings</h2>
        <button type="button" className="icon-btn" data-size="sm" aria-label="Close settings" onClick={onClose}>
          <Icon.Close />
        </button>
      </div>

      <div className="settings-sect">
        <h3>Desk mode</h3>
        <Seg
          label="Desk mode"
          value={deskMode}
          onChange={setDeskMode}
          options={[
            { value: 'live', label: 'Live' },
            { value: 'sim', label: 'Practice' },
          ]}
        />
        <p className="micro faint">
          {deskMode === 'live' ? 'Live mainnet prices · connect a wallet to sign orders.' : 'Practice mode with $10,000 play money · preview every order safely.'}
        </p>
      </div>

      <div className="settings-sect">
        <h3>Risk &amp; display</h3>
        <RiskSettingsControls
          suggestShield={prefs.suggestShield}
          warnOverTwoPct={prefs.warnOverTwoPct}
          hideSizeDefault={prefs.hideSizeDefault}
          reduceMotion={prefs.reduceMotion}
          historyCount={history.length}
          onUpdatePrefs={updatePrefs}
          onLoadSample={() => {
            loadSampleActivity();
            onClose();
          }}
          onClearHistory={() => {
            clearActivity();
            onClose();
          }}
        />
      </div>
    </dialog>
  );
}

/* ---------- Main Profile View ---------- */

export function Profile() {
  const {
    history,
    prefs,
    updatePrefs,
    wallet,
    deskMode,
    setView,
    loadSampleActivity,
    clearActivity,
    openShare,
    showToast,
  } = useApp();

  const isMobile = useIsMobile();
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const heroCardRef = useRef<HTMLElement | null>(null);

  const stats = useMemo(() => computeProfileStats(history), [history]);
  const hasSample = useMemo(() => history.some((e) => e.id.startsWith('sample-')), [history]);
  const tierNum: 1 | 2 | 3 = stats.tierLabel.endsWith('III') ? 3 : stats.tierLabel.endsWith('II') ? 2 : 1;
  const displayTierPill = hasSample ? `Sample · ${stats.tierLabel}` : stats.tierLabel;
  const currentMedalKind: 'silver' | 'gold' | 'emerald' = tierNum === 1 ? 'silver' : tierNum === 2 ? 'gold' : 'emerald';
  const nextMedalKind: 'gold' | 'emerald' = tierNum === 1 ? 'gold' : 'emerald';
  const protectedLabel =
    stats.shieldRuns === 0
      ? '0 trades'
      : `${stats.shieldRuns} protected ${stats.shieldRuns === 1 ? 'trade' : 'trades'}`;

  const connectedReal = Boolean(wallet && wallet.kind !== 'demo');
  const handle = connectedReal && wallet ? wallet.name : 'Guest';
  const subAddr = connectedReal && wallet ? shortAddr(wallet.address) : hasSample ? 'Sample profile' : 'Not connected';
  const initial = connectedReal ? handle.slice(0, 1).toUpperCase() : 'G';
  const shareHandle = connectedReal && wallet ? shortAddr(wallet.address) : 'Guest';

  const refSlug = connectedReal && wallet ? shortAddr(wallet.address) : '';
  const refDisplay = connectedReal ? `galahad.app/?ref=${refSlug}` : '';
  const refUrl = useMemo(() => {
    if (!connectedReal || !refSlug) return '';
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://galahad.app';
    return `${origin}/?ref=${refSlug}`;
  }, [connectedReal, refSlug]);

  const handleCopyReferral = useCallback(() => {
    if (!refUrl) return;
    void copyText(refUrl).then(() => showToast('Referral link copied'));
  }, [refUrl, showToast]);

  const handleConnectWallet = useCallback(() => {
    const btn = document.querySelector<HTMLButtonElement>('.wallet-btn');
    if (btn && btn.offsetParent !== null) {
      btn.click();
    } else {
      showToast('Use Connect wallet in the top bar to link your Solana wallet.');
    }
  }, [showToast]);

  const handleShareEntry = useCallback(
    (entry: HistoryEntry) => {
      openShare(entryToSharePayload(entry, deskMode, shareHandle, stats.tierLabel));
    },
    [openShare, deskMode, shareHandle, stats.tierLabel],
  );

  const roomWrongDisplay = stats.avgRoomWrongPct > 0 ? `±${stats.avgRoomWrongPct.toFixed(1)}%` : '—';
  const pointsRemaining = Math.max(0, stats.tierTarget - stats.points);
  const availableDisplay = deskMode === 'sim' ? usd(DEMO_ACCOUNT.availableUsdc, 0) : '—';

  const sampleBanner = hasSample ? (
    <div className="prof-sample-banner" role="status" data-component="profile-sample-banner">
      <span className="prof-sample-text">
        <span className="dot" data-tone="warning" aria-hidden="true" />
        <span>Sample data — these aren't your real trades.</span>
      </span>
      <button type="button" className="btn" data-size="sm" data-variant="ghost" onClick={clearActivity}>
        Clear sample
      </button>
    </div>
  ) : null;

  if (isMobile) {
    return (
      <div className="prof-mob" data-component="profile-view">
        <header className="prof-mob-head">
          <h1>Profile</h1>
          <button
            type="button"
            className="prof-gear-btn"
            aria-label="Open settings"
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen(true)}
          >
            <Icon.Gear />
          </button>
        </header>

        {sampleBanner}

        <section
          ref={heroCardRef}
          className="card prof-mob-hero"
          data-component="profile-crest"
          data-tour="profile-crest"
          data-beam="gold"
          aria-label="Shield tier and downside saved"
        >
          <div className="prof-mob-hero-top">
            <ShieldCrest3D
              size={CREST_SIZE_MOBILE}
              containerRef={heroCardRef}
              reduceMotion={prefs.reduceMotion}
              tier={tierNum}
              label={`${stats.tierLabel} 3D metallic crest`}
            />
            <div className="prof-mob-id">
              <div className="prof-handle ellipsis">{handle}</div>
              <div className="prof-subaddr">{subAddr}</div>
              <div>
                <span className="prof-metal-pill prof-metal-gold">
                  <HexIcon />
                  {displayTierPill}
                </span>
              </div>
            </div>
            <div className="prof-mob-saved">
              <span className="micro faint">Downside saved</span>
              <b className="num">{usd(stats.downsideSavedUsd, 0)}</b>
            </div>
          </div>

          <div className="prof-mob-prog">
            <div className="prof-mob-prog-row">
              <span>
                {stats.tierPct}% to {stats.nextTierLabel}
              </span>
              <span className="num">
                {stats.points.toLocaleString('en-US')} / {stats.tierTarget.toLocaleString('en-US')} shield points
              </span>
            </div>
            <div
              className="prof-track"
              role="progressbar"
              aria-label={`Progress to ${stats.nextTierLabel}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={stats.tierPct}
            >
              <i className="prof-track-fill" data-tier={tierNum} style={{ width: `${stats.tierPct}%` }} />
            </div>
          </div>
        </section>

        <div className="prof-mob-strip">
          <section className="card prof-mob-stat" aria-label="Shielded trades">
            <span className="micro faint">Shielded trades</span>
            <b className="num safe">{stats.shieldRuns}</b>
            <span className="micro muted">{protectedLabel}</span>
          </section>
          <section className="card prof-mob-stat" aria-label="Room to be wrong">
            <span className="micro faint">Room to be wrong</span>
            <b className="num">{roomWrongDisplay}</b>
            <span className="micro muted">Avg cushion on your odds</span>
          </section>
        </div>

        <HistoryCard
          history={history}
          filter={filter}
          setFilter={setFilter}
          onShare={handleShareEntry}
          onLoadSample={loadSampleActivity}
          onGoTrade={() => setView('trade')}
        />

        <section className="card prof-mob-ref" aria-label="Invite friends">
          <div className="prof-mob-ref-tx">
            <b>Invite friends</b>
            {connectedReal ? (
              <span title={refUrl}>{refDisplay}</span>
            ) : (
              <span className="prof-ref-muted">Connect a wallet to get your invite link.</span>
            )}
          </div>
          {connectedReal ? (
            <button type="button" className="btn" data-size="sm" onClick={handleCopyReferral}>
              <Icon.Copy />
              Copy link
            </button>
          ) : (
            <button type="button" className="btn" data-size="sm" onClick={handleConnectWallet}>
              Connect wallet
            </button>
          )}
        </section>

        <MobileSettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      </div>
    );
  }

  return (
    <div className="prof-wrap" data-component="profile-view">
      <header className="view-title">
        <div>
          <h1>Profile &amp; history</h1>
          <p>Your Shield tier, honest activity log, sharing cards, and personal risk rules.</p>
        </div>
      </header>

      {sampleBanner}

      <div className="prof-bento">
        {/* Left Column: Identity · Invite friends · Risk settings */}
        <div className="prof-col prof-col-left">
          <section className="card prof-id" aria-label="Trader identity">
            <div className="prof-id-top">
              <span className="prof-avatar" aria-hidden="true">
                {initial}
              </span>
              <div className="prof-id-meta">
                <div className="prof-handle ellipsis">{handle}</div>
                <div className="prof-subaddr">{subAddr}</div>
              </div>
            </div>

            <div className="prof-badges">
              <span className="prof-metal-pill prof-metal-gold">
                <HexIcon />
                {displayTierPill}
              </span>
              <span className={`prof-metal-pill ${stats.shieldRuns > 0 ? 'prof-metal-shield' : 'prof-metal-neutral'}`}>
                <Icon.ShieldFill />
                {protectedLabel}
              </span>
            </div>

            <div className="prof-wells">
              <div className="prof-well">
                <span className="prof-well-k">Available</span>
                <b className="prof-well-v num">{availableDisplay}</b>
              </div>
              <div className="prof-well">
                <span className="prof-well-k">Activity</span>
                <b className="prof-well-v num">{stats.totalRuns}</b>
              </div>
            </div>
          </section>

          <section className="card prof-invite" aria-label="Invite friends">
            <div className="card-h">
              <h2>Invite friends</h2>
              <span className="micro faint">Referral link</span>
            </div>
            {connectedReal ? (
              <>
                <div className="prof-reflink">
                  <span className="prof-reflink-url" title={refUrl}>
                    {refDisplay}
                  </span>
                  <button type="button" className="btn" data-size="sm" onClick={handleCopyReferral} aria-label="Copy referral link">
                    <Icon.Copy />
                    Copy
                  </button>
                </div>
                <p className="micro muted">Share your link so friends open Galahad with your referral code attached.</p>
              </>
            ) : (
              <div className="prof-invite-locked">
                <p className="micro muted">Connect a wallet to get your invite link.</p>
                <button type="button" className="btn" data-size="sm" onClick={handleConnectWallet}>
                  <Icon.Wallet />
                  Connect wallet
                </button>
              </div>
            )}
          </section>

          <section className="card prof-risk-card" aria-label="Risk settings">
            <div className="card-h">
              <h2>Risk settings</h2>
            </div>
            <RiskSettingsControls
              suggestShield={prefs.suggestShield}
              warnOverTwoPct={prefs.warnOverTwoPct}
              hideSizeDefault={prefs.hideSizeDefault}
              reduceMotion={prefs.reduceMotion}
              historyCount={history.length}
              onUpdatePrefs={updatePrefs}
              onLoadSample={loadSampleActivity}
              onClearHistory={clearActivity}
            />
          </section>
        </div>

        {/* Right Main Column: Shield Tier Hero + 3-Card Balanced Stat Strip */}
        <div className="prof-col prof-col-main">
          <section
            ref={heroCardRef}
            className="card prof-hero"
            data-component="profile-crest"
            data-tour="profile-crest"
            data-beam="gold"
            aria-label="Shield tier"
          >
            <div className="prof-hero-top">
              <div>
                <span className="label">Downside saved</span>
                <div className="prof-hero-num num">{usd(stats.downsideSavedUsd, 0)}</div>
              </div>
              <div className="prof-hero-stat-right">
                <span className="label">Shielded trades</span>
                <div className="prof-hero-num prof-hero-num-safe num">{stats.shieldRuns}</div>
              </div>
            </div>

            <div className="prof-crest-stage">
              <ShieldCrest3D
                size={CREST_SIZE_DESKTOP}
                containerRef={heroCardRef}
                reduceMotion={prefs.reduceMotion}
                tier={tierNum}
                label={`${stats.tierLabel} interactive 3D metallic crest`}
              />
            </div>

            <span className="prof-tier-k">Current tier</span>
            <h2 className="prof-tier-name">{stats.tierLabel}</h2>

            <div className="prof-prog-meta">
              <div>
                <span className="micro faint">Progress</span>
                <div className="prof-prog-val num">{stats.tierPct}%</div>
              </div>
              <div className="prof-prog-meta-right">
                <span className="micro faint">Next tier</span>
                <div className="prof-prog-next" data-next-tier={tierNum === 1 ? '2' : '3'}>
                  {stats.nextTierLabel}
                </div>
              </div>
            </div>

            <div className="prof-prog-bar-row">
              <HexMedal kind={currentMedalKind} size={30} />
              <div
                className="prof-track"
                role="progressbar"
                aria-label={`Progress to ${stats.nextTierLabel}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={stats.tierPct}
              >
                <i className="prof-track-fill" data-tier={tierNum} style={{ width: `${stats.tierPct}%` }} />
              </div>
              <HexMedal kind={nextMedalKind} size={30} />
            </div>

            <p className="prof-hero-foot num">
              {stats.points.toLocaleString('en-US')} / {stats.tierTarget.toLocaleString('en-US')} shield points · {pointsRemaining.toLocaleString('en-US')} to go · earned by shielded trades and safe previews
            </p>
          </section>

          <div className="prof-stats-row">
            <section className="card prof-habits" aria-label="Protective habits">
              <div className="card-h">
                <h2>Protective habits</h2>
              </div>
              <div className="prof-habit-list">
                <div className="prof-habit-cell">
                  <div className="prof-habit-tx">
                    <span>Shielded trades</span>
                    <small>Leveraged positions protected by a Crash Shield floor</small>
                  </div>
                  <b className="prof-habit-val prof-habit-val-safe num">{stats.shieldRuns}</b>
                </div>
                <div className="prof-habit-cell">
                  <div className="prof-habit-tx">
                    <span>Room to be wrong</span>
                    <small>Avg cushion on your odds</small>
                  </div>
                  <b className="prof-habit-val num">{roomWrongDisplay}</b>
                </div>
              </div>
            </section>

            <section className="card prof-cal" data-component="profile-calibration" aria-label="Your odds vs market">
              <div className="card-h">
                <h2>Your odds vs market</h2>
              </div>
              <CalibrationGauge resolved={stats.resolvedCount} goal={5} />
              <p className="micro muted">Accuracy grade unlocks after 5 settled calls.</p>
            </section>

            <PodiumCard topCalls={stats.topCalls} />
          </div>
        </div>

        {/* Full-Width Bottom Row: Filterable Activity History (zero dangling whitespace void) */}
        <HistoryCard
          history={history}
          filter={filter}
          setFilter={setFilter}
          onShare={handleShareEntry}
          onLoadSample={loadSampleActivity}
          onGoTrade={() => setView('trade')}
        />
      </div>
    </div>
  );
}
