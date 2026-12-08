import { useEffect, useMemo, useRef, useState } from 'react';
import type { VenueSource } from '@galahad/shared-types';
import { useFeed, type TxLeg } from '../../data/adapter';
import { compareParlay, type ParlayLeg } from '../../data/math';
import { useApp, type TicketIntent } from '../../store';
import { Icon, Pill, fixed, pct, signed, usd } from '../../ui';

type CandidateLeg = ParlayLeg & { source: VenueSource; mint: string };
type ParlayComparison = ReturnType<typeof compareParlay>;

/** Parlay countdown format (intentionally distinct from Predict.tsx's "X h left" copy). */
function until(ms: number) {
  if (ms <= 0) return 'settled';
  const s = Math.floor(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (s < 172_800) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86_400)} days`;
}

function buildParlayIntent(active: CandidateLeg[], cmp: ParlayComparison, stake: number, setStake: (v: number) => void): TicketIntent | null {
  if (active.length < 2) return null;
  const apmm = cmp.apmmCoherentPrice;
  return {
    view: 'predict',
    title: `Fair parlay · ${active.length} legs`,
    subtitle: `Fair price ${pct(apmm, 2)} vs typical sportsbook ${pct(cmp.sportsbookMarkupPrice, 2)} (${signed(cmp.savingsPct, 1, '%')})`,
    legs: [
      { venue: 'predict_pm_amm', program: 'predict_pm_amm', market: `Parlay · ${active.map((l) => l.title).join(' ∧ ')}`, side: 'BUY YES', qty: stake / apmm, price: apmm, notionalUsd: stake },
      ...active
        .filter((l) => l.source !== 'predict_pm_amm')
        .map((l): TxLeg => ({ venue: l.source, program: 'external', market: `${l.venue} ${l.title}`, side: 'RESOLUTION SOURCE', qty: 0, price: l.quote, notionalUsd: 0 })),
    ],
    verb: 'Buy the parlay',
    amount: { label: 'Stake', value: stake, max: 10_000, onChange: setStake },
    note: 'Modeled parlay, not a deployed $PREDICT contract. No joint order exists.',
  };
}

function ParlayLegsList({
  candidates,
  active,
  now,
  onToggle,
}: {
  candidates: CandidateLeg[];
  active: CandidateLeg[];
  now: number;
  onToggle: (id: string) => void;
}) {
  return (
    <ul className="parlay-legs" aria-label="Pick 2 to 4 legs">
      {candidates.map((c) => {
        const on = active.some((a) => a.id === c.id);
        const expired = c.expiryMs <= now;
        const disabled = expired || (!on && active.length >= 4);
        const title = expired ? 'Settled' : !on && active.length >= 4 ? 'Maximum 4 legs' : undefined;
        return (
          <li key={c.id}>
            <button type="button" aria-pressed={on} disabled={disabled} title={title} onClick={() => onToggle(c.id)}>
              <span className="ck" aria-hidden="true">
                {on && <Icon.Check />}
              </span>
              <span className="t">{c.title}</span>
              <span className="q num">{expired ? '—' : `${fixed(c.quote * 100, 0)}¢`}</span>
              <span className="s num">{until(c.expiryMs - now)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function ParlayPriceCard({
  active,
  cmp,
  stake,
  now,
  staged,
  onStage,
}: {
  active: CandidateLeg[];
  cmp: ParlayComparison;
  stake: number;
  now: number;
  staged: boolean;
  onStage: (on: boolean) => void;
}) {
  const enough = active.length >= 2;
  const warpLeg = active.find((l) => l.expiryMs - now < 10 * 60_000);
  const maxBar = Math.max(cmp.naiveIndependencePrice, cmp.sportsbookMarkupPrice, cmp.apmmCoherentPrice, 1e-9);
  const formatOdds = (v: number) => (v < 0.001 ? '<0.1%' : `${fixed(v * 100, 2)}%`);
  const bars = [
    { k: 'Galahad fair price', v: cmp.apmmCoherentPrice, tone: 'ours' },
    { k: 'Typical sportsbook (illustrative)', v: cmp.sportsbookMarkupPrice, tone: 'theirs' },
    { k: 'Multiplying the odds', v: cmp.naiveIndependencePrice, tone: 'muted' },
  ];

  return (
    <div className="parlay-price">
      <div className="small">{enough ? `${active.length} picks combined · fair odds` : 'Check at least 2 questions on the left'}</div>
      <div className="parlay-big num">{enough ? (cmp.apmmCoherentPrice < 0.001 ? '<0.1%' : `${fixed(cmp.apmmCoherentPrice * 100, 1)}%`) : '—'}</div>
      {enough && (
        <p className="small">
          {1 / cmp.apmmCoherentPrice > 1000 ? (
            'Extreme longshot · payout exceeds 1,000× stake'
          ) : (
            <>
              Pays <b className="strong num">{usd(stake / cmp.apmmCoherentPrice, 0)}</b> on {usd(stake, 0)} ({fixed(1 / cmp.apmmCoherentPrice, 1)}× payout)
            </>
          )}
        </p>
      )}
      <div className="bars">
        {bars.map((b) => (
          <div key={b.k} className="pbar">
            <div className="row between">
              <span className={b.tone === 'ours' ? 'strong' : 'muted'}>{b.k}</span>
              <span className="num">
                {enough ? formatOdds(b.v) : '—'}{' '}
                <span className="faint">· {enough ? (1 / b.v > 1000 ? 'Extreme longshot' : `${usd(stake / b.v, 0)} on ${usd(stake, 0)}`) : '—'}</span>
              </span>
            </div>
            <div className="pbar-track">
              <i data-tone={b.tone} style={{ width: `${enough ? (b.v / maxBar) * 100 : 0}%` }} />
            </div>
          </div>
        ))}
      </div>
      {cmp.prelecWarning && warpLeg && (
        <p className="micro warn">
          “{warpLeg.title}” closes in {until(warpLeg.expiryMs - now)} · late odds are least reliable.
        </p>
      )}
      <div className="row between" style={{ marginTop: 10 }}>
        <details>
          <summary className="disclosure micro">
            <span className="chev">›</span>How it's priced
          </summary>
          <table className="tbl" style={{ marginTop: 6 }}>
            <thead>
              <tr>
                <th>Leg</th>
                <th data-n>Listed</th>
                <th data-n>Bias-corrected</th>
              </tr>
            </thead>
            <tbody>
              {active.map((l, i) => (
                <tr key={l.id}>
                  <td className="ellipsis" style={{ maxWidth: 200 }} title={l.title}>
                    {l.title}
                  </td>
                  <td data-n className="muted">
                    {fixed(cmp.rawLegProbs[i] * 100, 1)}¢
                  </td>
                  <td data-n>{fixed(cmp.prelecDebiasedProbs[i] * 100, 1)}¢</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="micro faint" style={{ marginTop: 6 }}>
            Long-shot bias is removed from each leg (Prelec), legs are joined with their measured interaction ({cmp.rho.toFixed(2)}), then the 2% fee is added. The sportsbook price is illustrative: 4.5% margin per leg plus a 3% hold.
          </p>
        </details>
        <button type="button" className="btn" data-size="sm" disabled={!enough} aria-pressed={staged} onClick={() => onStage(!staged)}>
          {staged ? (
            <>
              <Icon.Check /> In the ticket
            </>
          ) : (
            'Put parlay in the ticket'
          )}
        </button>
      </div>
    </div>
  );
}

/** Fair Parlay Builder (Predict). */
export function ParlayBuilder({ staged, onStage }: { staged: boolean; onStage: (on: boolean) => void }) {
  const { snapshot } = useFeed();
  const { setIntent } = useApp();
  const [picked, setPicked] = useState<string[] | null>(null);
  const [stake, setStake] = useState(100);
  const now = Date.now();

  const candidates = useMemo(
    () =>
      snapshot.pools.map(
        (pool, i): CandidateLeg => ({
          id: pool.address,
          title: pool.title,
          venue: '$PREDICT',
          source: 'predict_pm_amm',
          quote: pool.priceYes,
          group: i,
          expiryMs: pool.expiryMs,
          mint: pool.yesMint,
        }),
      ),
    [snapshot.pools],
  );
  const live = candidates.filter((c) => c.expiryMs > now);
  const selected = picked ?? live.slice(0, 2).map((c) => c.id);
  const active = live.filter((c) => selected.includes(c.id));
  const cmp = compareParlay(active, now);
  const enough = active.length >= 2;

  const toggle = (id: string) =>
    setPicked((cur) => {
      const valid = (cur ?? selected).filter((x) => live.some((c) => c.id === x));
      return valid.includes(id) ? valid.filter((x) => x !== id) : valid.length < 4 ? [...valid, id] : valid;
    });

  const parlaySig = `${stake}|${staged}|${active.map((l) => l.id).join('+')}|${cmp.apmmCoherentPrice.toFixed(4)}|${cmp.sportsbookMarkupPrice.toFixed(4)}`;
  const build = useRef<() => TicketIntent | null>(() => null);
  build.current = () => buildParlayIntent(active, cmp, stake, setStake);
  useEffect(() => {
    if (staged && !enough) onStage(false);
    else if (staged) setIntent(build.current());
  }, [parlaySig, setIntent]);

  return (
    <section className="card parlay" aria-label="Fair Parlay Builder">
      <div className="card-h">
        <h2 className="lg">Fair Parlay Builder</h2>
        <span className="row" style={{ gap: 6 }}>
          <Pill tone="safe">0% house cut</Pill>
        </span>
      </div>
      <p className="say">Combine 2–4 picks with zero house cut. Every pick must win.</p>
      <div className="parlay-grid">
        <ParlayLegsList candidates={candidates} active={active} now={now} onToggle={toggle} />
        <ParlayPriceCard active={active} cmp={cmp} stake={stake} now={now} staged={staged} onStage={onStage} />
      </div>
    </section>
  );
}
