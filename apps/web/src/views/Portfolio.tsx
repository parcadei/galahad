import { useId, useMemo } from 'react';
import type { PredictPool } from '@galahad/shared-types';
import { useFeed } from '../data/adapter';
import { DEMO_ACCOUNT, usePriceHistory } from '../data/demo';
import { computeProfileStats, entryToSharePayload, formatShortPoolTitle, type HistoryKind } from '../data/history';
import { shortAddr } from '../data/wallet';
import { useApp } from '../store';
import { Change, Icon, Pill, fixed, lin, linePath, usd, useWidth } from '../ui';
import { LpCalculator } from './CrashLab';
import { Spark } from './Spark';
import './lab.css';

const KIND_LABEL: Record<HistoryKind, string> = {
  shield: 'Shield',
  predict: 'Predict',
  range: 'Range',
};

function timeAgo(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function PortfolioEquityChart({ values }: { values: number[] }) {
  const gradId = useId().replace(/:/g, '');
  const [ref, w] = useWidth<HTMLDivElement>(460);
  const h = 80;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  const pad = (span > 0 ? span : Math.max(100, Math.abs(lo) * 0.02)) * 0.18;
  const x = lin(0, Math.max(1, values.length - 1), 4, w - 6);
  const y = lin(lo - pad, hi + pad, h - 10, 12);
  const pts = values.map((v, i) => [x(i), y(v)] as [number, number]);
  const last = pts[pts.length - 1];
  const areaD = pts.length > 1 ? `${linePath(pts)}L${last[0].toFixed(1)},${h}L${pts[0][0].toFixed(1)},${h}Z` : '';

  return (
    <div ref={ref} className="pf-spark pf-area-wrap">
      <svg className="chart" width={w} height={h} aria-hidden="true">
        <defs>
          <linearGradient id={`pf-eq-fill-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--up)" stopOpacity="0.28" />
            <stop offset="55%" stopColor="var(--up)" stopOpacity="0.08" />
            <stop offset="100%" stopColor="var(--up)" stopOpacity="0" />
          </linearGradient>
          <filter id={`pf-eq-glow-${gradId}`} x="-10%" y="-25%" width="120%" height="150%">
            <feGaussianBlur stdDeviation="2.4" />
          </filter>
        </defs>
        <line x1={0} x2={w} y1={h * 0.34} y2={h * 0.34} stroke="var(--chart-grid)" strokeDasharray="3 5" />
        <line x1={0} x2={w} y1={h * 0.68} y2={h * 0.68} stroke="var(--chart-grid)" strokeDasharray="3 5" />
        {pts.length > 1 && (
          <>
            <path d={areaD} fill={`url(#pf-eq-fill-${gradId})`} />
            <path
              d={linePath(pts)}
              fill="none"
              stroke="var(--up)"
              strokeWidth={5}
              strokeOpacity={0.24}
              strokeLinejoin="round"
              filter={`url(#pf-eq-glow-${gradId})`}
            />
            <path d={linePath(pts)} fill="none" stroke="var(--up)" strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
            <circle cx={last[0]} cy={last[1]} r={7.5} fill="var(--up)" fillOpacity={0.2} />
            <circle cx={last[0]} cy={last[1]} r={3.4} fill="var(--up)" />
          </>
        )}
      </svg>
    </div>
  );
}

function VenueLiveRow({ venue, live }: { venue: string; live: boolean }) {
  return (
    <span className="mk-venue">
      <span className="ellipsis">{venue}</span>
      <span className="mk-live-tag" data-live={live || undefined}>
        <i className="mk-live-dot" aria-hidden="true" />
        {live ? 'live' : 'simulated'}
      </span>
    </span>
  );
}

function MarketRow({ id, name, venue, price, digits, live }: { id: string; name: string; venue: string; price: number; digits: number; live: boolean }) {
  const hist = usePriceHistory(id);
  const values = hist.length > 1 ? hist : [price, price];
  const chg = values.length > 1 ? ((values[values.length - 1] - values[0]) / values[0]) * 100 : 0;
  return (
    <li className="mk-row" id={id} tabIndex={-1}>
      <span className="ic" aria-hidden="true">
        {name.slice(0, 3)}
      </span>
      <span className="t">
        <b className="ellipsis">{name}</b>
        <VenueLiveRow venue={venue} live={live} />
      </span>
      <Spark className="pf-spark" values={values} height={34} width={48} tone={chg > 0.005 ? 'up' : chg < -0.005 ? 'down' : 'flat'} />
      <span className="v num">
        ${fixed(price, digits)}
        <span>{hist.length > 1 ? <Change v={chg} digits={2} /> : <span className="faint">collecting…</span>}</span>
      </span>
    </li>
  );
}

function PredictMarketRow({ pool, live, onOpen }: { pool: PredictPool; live: boolean; onOpen: () => void }) {
  const yesCents = Math.round(pool.priceYes * 100);
  const shortTitle = formatShortPoolTitle(pool.title);
  return (
    <li className="mk-item-btn">
      <button type="button" className="mk-row mk-row-btn" onClick={onOpen} aria-label={`Open ${shortTitle} on Predict, YES ${yesCents} cents`}>
        <span className="ic ic-predict" aria-hidden="true">
          SOL
        </span>
        <span className="t">
          <b className="ellipsis" title={pool.title}>
            {shortTitle}
          </b>
          <VenueLiveRow venue="$PREDICT" live={live} />
        </span>
        <span className="mk-prob-bar" aria-hidden="true">
          <i style={{ width: `${Math.max(6, Math.min(96, yesCents))}%` }} />
        </span>
        <span className="v num">
          <span className="mk-yes-px up">
            <span aria-hidden="true">↗</span> YES {yesCents}¢
          </span>
          <span className="faint">Predict →</span>
        </span>
      </button>
    </li>
  );
}

export function Portfolio() {
  const feed = useFeed();
  const { wallet, setTicketSlot, history, setView, setPoolId, setDeskMode, openShare, deskMode, loadSampleActivity } = useApp();
  const { snapshot, sources } = feed;
  const stats = useMemo(() => computeProfileStats(history), [history]);
  const real = Boolean(wallet && wallet.kind !== 'demo');
  const isPractice = deskMode === 'sim';

  const baseBalance = DEMO_ACCOUNT.availableUsdc;
  const realHistory = useMemo(() => history.filter((e) => !e.id.startsWith('sample-')), [history]);
  const sampleCount = history.length - realHistory.length;
  const openStake = useMemo(
    () => Math.min(baseBalance, realHistory.reduce((sum, e) => sum + Math.max(0, e.stakeUsd), 0)),
    [realHistory, baseBalance],
  );
  const practiceAvailable = Math.max(0, baseBalance - openStake);
  const practiceMarginPct = Math.min(100, Math.round((openStake / baseBalance) * 100));
  const [practiceDollars, practiceCents] = fixed(baseBalance, 2).split('.');

  const practiceEquityPath = useMemo(() => Array.from({ length: 24 }, () => baseBalance), [baseBalance]);

  const pools = snapshot.pools;
  const btc = snapshot.oracles.find((o) => o.symbol === 'BTC/USD');
  const eth = snapshot.oracles.find((o) => o.symbol === 'ETH/USD');
  const predictRowCount = Math.max(2, 5 - 1 - (btc ? 1 : 0) - (eth ? 1 : 0));
  const topSolPools = useMemo(() => {
    const sol = pools.filter((p) => p.symbol === 'SOL' || /\bSOL\b/i.test(p.title));
    const list = sol.length >= predictRowCount ? sol : pools;
    return [...list].sort((a, b) => b.liquidityL - a.liquidityL).slice(0, predictRowCount);
  }, [pools, predictRowCount]);

  const marginZone = practiceMarginPct < 50 ? 'comfortable' : practiceMarginPct <= 75 ? 'stretched' : 'danger';
  const marginLabel = marginZone === 'comfortable' ? 'Comfortable' : marginZone === 'stretched' ? 'Stretched' : 'Danger';
  const marginPillTone = marginZone === 'comfortable' ? 'safe' : marginZone === 'stretched' ? 'watch' : 'danger';
  const handle = real && wallet ? shortAddr(wallet.address) : 'Guest';

  return (
    <div className="desk">
      <div className="desk-main">
        <header className="view-title">
          <div>
            <h1>Portfolio</h1>
            <p>Your balance, margin headroom, live markets, recent activity, and pool returns.</p>
          </div>
        </header>

        <div className="pf-top">
          <section className="card pf-acct" data-component="portfolio-equity" data-beam="emerald" aria-label={isPractice ? 'Practice equity' : 'Account equity'}>
            <div>
              <div className="row between">
                <span className="small">
                  {isPractice
                    ? 'Practice equity'
                    : real && wallet
                      ? `${wallet.name} · ${shortAddr(wallet.address)}`
                      : 'Account equity'}
                </span>
                {isPractice ? (
                  <Pill tone="model">Practice</Pill>
                ) : real ? (
                  <Pill tone="live">Connected</Pill>
                ) : (
                  <Pill tone="model">Live · wallet disconnected</Pill>
                )}
              </div>

              {isPractice ? (
                <>
                  <div className="bal num" aria-label={usd(baseBalance)}>
                    ${practiceDollars}
                    <span className="c">.{practiceCents}</span>
                  </div>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <span className="small">
                      Play balance · <b className="strong num">{usd(practiceAvailable, 0)}</b> available
                      {openStake > 0 ? (
                        <>
                          {' '}
                          · <b className="strong num">{usd(openStake, 0)}</b> in open trades
                        </>
                      ) : null}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <p className="pf-empty-title">No live balance yet</p>
                  <div className="pf-connect-prompt">
                    <p className="small">
                      {real
                        ? 'Live wallet balances are not synced in this local build — switch to Practice with $10,000 play money.'
                        : 'Connect a wallet to view live balances, or switch to Practice with $10,000 play money.'}
                    </p>
                    <button type="button" className="btn" data-size="sm" onClick={() => setDeskMode('sim')}>
                      Switch to Practice
                    </button>
                  </div>
                </>
              )}
            </div>

            {isPractice && <PortfolioEquityChart values={practiceEquityPath} />}

            <div className="pf-stats">
                <div className="pf-stat">
                  <span className="pf-stat-k">Available</span>
                  <b className={`pf-stat-v num ${isPractice ? '' : 'muted'}`}>{isPractice ? usd(practiceAvailable, 0) : '—'}</b>
                  <span className="micro faint">{isPractice ? 'USDC play money' : 'Connect wallet'}</span>
                </div>
                <div className="pf-stat">
                  <span className="pf-stat-k">Margin in use</span>
                  <b className={`pf-stat-v num ${isPractice ? '' : 'muted'}`}>{isPractice ? `${practiceMarginPct}%` : '—'}</b>
                  <span className={`micro ${isPractice ? (marginZone === 'comfortable' ? 'up' : marginZone === 'stretched' ? 'warn' : 'down') : 'faint'}`}>
                    {isPractice ? marginLabel : 'No live positions'}
                  </span>
                </div>
                <div className="pf-stat">
                  <span className="pf-stat-k">Activity</span>
                  <b className="pf-stat-v num">{realHistory.length}</b>
                  <span className="micro faint">
                    {realHistory.length === 1 ? 'trade' : 'trades'}
                    {sampleCount > 0 ? ` · ${sampleCount} sample` : ''}
                  </span>
                </div>
              </div>

              <div className="pf-margin-box">
                <div className="row between">
                  <span className="small">
                    Margin usage <b className="strong num">{isPractice ? `${practiceMarginPct}%` : '—'}</b>
                  </span>
                  {isPractice ? <Pill tone={marginPillTone}>{marginLabel}</Pill> : <Pill tone="model">No open margin</Pill>}
                </div>
                <div
                  className="pf-margin-track"
                  role="meter"
                  aria-label={isPractice ? `Margin usage ${practiceMarginPct} percent, ${marginLabel}` : 'Margin usage unavailable'}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={isPractice ? practiceMarginPct : 0}
                >
                  {isPractice && practiceMarginPct > 0 && (
                    <i className="pf-margin-fill" data-zone={marginZone} style={{ width: `${Math.max(4, Math.min(100, practiceMarginPct))}%` }} />
                  )}
                </div>
                <div className="pf-margin-zones micro num">
                  <span data-active={(isPractice && marginZone === 'comfortable') || undefined}>Comfortable &lt;50%</span>
                  <span data-active={(isPractice && marginZone === 'stretched') || undefined}>Stretched 50–75%</span>
                  <span data-active={(isPractice && marginZone === 'danger') || undefined}>Danger &gt;75%</span>
                </div>
              </div>
          </section>

          <section className="card pf-markets" aria-label="Markets">
            <div className="card-h">
              <h2>Markets</h2>
              <Pill tone={sources.oracles === 'live' ? 'live' : 'model'}>{sources.oracles === 'live' ? 'Live · since you opened' : 'Simulated'}</Pill>
            </div>
            <ul className="mk-list-pf">
              <MarketRow id="SOL-PERP" name="SOL-PERP" venue="Phoenix Rise" price={snapshot.book.markPrice} digits={2} live={sources.book === 'live'} />
              {btc && <MarketRow id="BTC/USD" name="BTC/USD" venue="Pyth" price={btc.price} digits={0} live={sources.oracles === 'live'} />}
              {eth && <MarketRow id="ETH/USD" name="ETH/USD" venue="Pyth" price={eth.price} digits={2} live={sources.oracles === 'live'} />}
              {topSolPools.map((p) => (
                <PredictMarketRow
                  key={p.address}
                  pool={p}
                  live={sources.pools === 'live'}
                  onOpen={() => {
                    setPoolId(p.address);
                    setView('predict');
                  }}
                />
              ))}
            </ul>
            <p className="micro faint pf-markets-foot">Live price sparklines record real prices since this tab opened; click any $PREDICT market to open it on Predict.</p>
          </section>
        </div>

        <section className="card pf-activity" data-component="portfolio-activity" aria-label="Recent activity">
          <div className="card-h">
            <div className="row" style={{ gap: 8 }}>
              <h2 className="lg">Recent activity</h2>
              {history.length > 0 && <Pill tone="model">{history.length}</Pill>}
            </div>
            <button type="button" className="link-btn small" onClick={() => setView('profile')}>
              Open Profile →
            </button>
          </div>

          {history.length === 0 ? (
            <div className="pf-act-empty">
              <p className="small">Preview or place a trade to see your activity here.</p>
              <div className="row wrap" style={{ gap: 8 }}>
                <button type="button" className="btn" data-size="sm" onClick={() => setView('trade')}>
                  Go to Trade
                </button>
                <button type="button" className="btn" data-size="sm" data-variant="ghost" onClick={loadSampleActivity}>
                  Load sample activity
                </button>
              </div>
            </div>
          ) : (
            <ul className="pf-act-list">
              {history.slice(0, 5).map((entry) => {
                const isSample = entry.id.startsWith('sample-');
                return (
                  <li className="pf-act-row" key={entry.id}>
                    <div className="pf-act-main">
                      <div className="row wrap" style={{ gap: 6 }}>
                        <Pill tone={entry.tone}>{KIND_LABEL[entry.kind]}</Pill>
                        <b className="ellipsis">{entry.title}</b>
                      </div>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <span className="micro muted">{entry.side}</span>
                        {isSample && (
                          <span className="pill pf-sample-pill" data-tone="model">
                            Sample
                          </span>
                        )}
                        <span className="micro muted">
                          · {usd(entry.stakeUsd, 0)} · {entry.status} · {timeAgo(entry.timestampMs)}
                        </span>
                      </div>
                    </div>
                    <div className="pf-act-outcome">
                      <b className={`num ${entry.outcomeLabel.startsWith('−') || entry.outcomeLabel.startsWith('-') ? 'down' : 'up'}`}>
                        {entry.outcomeLabel}
                      </b>
                      <span className="micro faint">{entry.detailLine}</span>
                    </div>
                    <button
                      type="button"
                      className="btn pf-share-btn"
                      data-size="sm"
                      data-variant="ghost"
                      aria-label={`Share ${entry.title}`}
                      onClick={() => openShare(entryToSharePayload(entry, deskMode, handle, stats.tierLabel))}
                    >
                      <Icon.Share /> Share
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {pools.length > 0 ? (
          <LpCalculator pools={pools} poolSource={sources.pools} />
        ) : (
          <section className="card">
            <p className="small">No $PREDICT markets in the current feed.</p>
          </section>
        )}
      </div>
      <aside className="desk-col" aria-label="Order">
        <div ref={setTicketSlot} className="ticket-slot" />
      </aside>
    </div>
  );
}
