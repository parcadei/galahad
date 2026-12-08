import type { CSSProperties } from 'react';
import type { fundingBleed } from '../../data/math';
import { Icon, Info, Pill, fixed, pct, signed, usd, useWidth } from '../../ui';
import { bleedParts, sUsd, type SettlementOutcome } from './tradeUtils';

export interface PositionCardProps {
  position: {
    side: 'long' | 'short';
    lev: number;
    size: number;
    entry: number;
    margin: number;
    liq: number;
  };
  shield: {
    on: boolean;
    onToggle: (v: boolean) => void;
    worst: number;
    alt: number;
    cost: number;
    payout: number;
    strike: number;
    noPrice: number;
    shieldPrice?: number;
    scenario: boolean;
  };
  funding: {
    bleed: ReturnType<typeof fundingBleed>;
    rateHourly: number;
    days: number;
  };
  outcomes: SettlementOutcome[];
}

function ShieldPriceBar({
  side,
  liq,
  entry,
  strike,
  strikeText,
  on,
}: {
  side: 'long' | 'short';
  liq: number;
  entry: number;
  strike: number;
  strikeText: string;
  on: boolean;
}) {
  const [barRef, barW] = useWidth<HTMLDivElement>(420);
  const isShort = side === 'short';
  const boundaryName = isShort ? 'Shield ceiling' : 'Shield floor';
  const boundaryTitle = isShort ? 'Squeeze Shield ceiling' : 'Crash Shield floor';
  // One price line: wipe-out price, entry and the Shield boundary, in price order.
  const points = [
    { key: 'liq', label: 'Wipe-out', title: 'Wipe-out price', v: liq, text: `$${fixed(liq)}` },
    { key: 'entry', label: 'Entry', title: 'Entry price', v: entry, text: `$${fixed(entry)}` },
    { key: 'floor', label: on ? boundaryName : `${boundaryName} · off`, title: boundaryTitle, v: strike, text: strikeText },
  ].sort((a, b) => a.v - b.v);
  const lo = points[0].v;
  const hi = points[2].v;
  const pad = (hi - lo) * 0.04 || 1;
  const at = (v: number) => ((v - lo + pad) / (hi - lo + 2 * pad)) * 100;
  const fromEntry = (v: number) => signed(((v - entry) / entry) * 100, 1, '%');

  // Anchor the middle label to its exact tick % clamped in [18%, 82%] and shift within safe bounds so end labels never collide.
  const midPct = Math.max(18, Math.min(82, at(points[1].v)));
  const estW = (p: (typeof points)[number]) => {
    const cap = p.key === 'entry' ? p.label : `${p.label} ${fromEntry(p.v)}`;
    return Math.max(cap.length * 5.75, p.text.length * 8.0) + 4;
  };
  const w0 = estW(points[0]);
  const w1 = estW(points[1]);
  const w2 = estW(points[2]);
  const anchorX = (midPct / 100) * barW;
  const minLeft = w0 + 10;
  const maxRight = barW - w2 - 10;
  const clampedLeft = Math.max(minLeft, Math.min(Math.max(minLeft, maxRight - w1), anchorX - w1 / 2));
  const midShiftPx = clampedLeft - anchorX;
  const midAlign = midPct >= 68 || clampedLeft + w1 >= maxRight - 2 ? 'end' : midPct <= 32 || clampedLeft <= minLeft + 2 ? 'start' : 'center';

  const tick0X = (at(points[0].v) / 100) * barW;
  const midTickX = (at(points[1].v) / 100) * barW;
  const tick2X = (at(points[2].v) / 100) * barW;
  const nearestGapPx = Math.min(Math.abs(midTickX - tick0X), Math.abs(tick2X - midTickX));
  const labelCenterX = clampedLeft + w1 / 2;
  const leaderOffset = Math.abs(midTickX - labelCenterX);
  const showLeader = barW > 0 && leaderOffset >= 10 && (nearestGapPx < 56 || leaderOffset >= 16);
  const elbowPath = (() => {
    if (!showLeader) return '';
    const x1 = Math.round(labelCenterX) + 0.5;
    const x2 = Math.round(midTickX) + 0.5;
    const dir = x2 >= x1 ? 1 : -1;
    const r = Math.min(3, Math.abs(x2 - x1) / 2);
    const yMid = 6.5;
    return `M ${x1} 0 V ${yMid - r} Q ${x1} ${yMid} ${x1 + dir * r} ${yMid} H ${x2 - dir * r} Q ${x2} ${yMid} ${x2} ${yMid + r} V 14`;
  })();

  return (
    <div
      ref={barRef}
      className="shbar"
      data-leader={showLeader ? '' : undefined}
      role="img"
      aria-label={`Wipe-out price $${fixed(liq)}, entry $${fixed(entry)}, ${boundaryTitle} ${strikeText}${on ? '' : ' (off)'}`}
    >
      <div className="shbar-labels" aria-hidden="true">
        {points.map((p, idx) => {
          const pos = idx === 0 ? 'first' : idx === 2 ? 'last' : 'mid';
          const style: CSSProperties | undefined =
            pos === 'mid' ? { left: `${midPct.toFixed(2)}%`, transform: `translateX(${midShiftPx.toFixed(1)}px)` } : undefined;
          return (
            <span key={p.key} data-k={p.key} data-pos={pos} data-align={pos === 'mid' ? midAlign : undefined} style={style} title={p.title}>
              <span className="micro faint">
                {p.label}
                {p.key !== 'entry' && <> {fromEntry(p.v)}</>}
              </span>
              <b className="num">{p.text}</b>
            </span>
          );
        })}
      </div>
      {showLeader && (
        <svg className="shbar-leader" data-k={points[1].key} width={barW} height={14} viewBox={`0 0 ${barW} 14`} aria-hidden="true">
          <path d={elbowPath} />
        </svg>
      )}
      <div className="shbar-track" aria-hidden="true">
        <i
          className="shbar-risk"
          style={
            isShort
              ? { left: `${at(entry)}%`, width: `${Math.max(0, at(liq) - at(entry))}%` }
              : { left: `${at(liq)}%`, width: `${Math.max(0, at(entry) - at(liq))}%` }
          }
        />
        {on && (
          <i
            className="shbar-cover"
            style={
              isShort
                ? { left: `${at(strike)}%`, width: `${Math.max(0, at(Math.max(liq, strike)) - at(strike))}%` }
                : { left: `${at(Math.min(liq, strike))}%`, width: `${Math.max(0, at(strike) - at(Math.min(liq, strike)))}%` }
            }
          />
        )}
        {points.map((p) => (
          <i key={p.key} className="shbar-mark" data-k={p.key} style={{ left: `${at(p.v)}%` }} />
        ))}
      </div>
    </div>
  );
}

function FundingGuardPanel({
  side,
  bleed,
  rateHourly,
  days,
  on,
}: {
  side: 'long' | 'short';
  bleed: ReturnType<typeof fundingBleed>;
  rateHourly: number;
  days: number;
  on: boolean;
}) {
  const isShort = side === 'short';
  const summary = bleedParts(bleed, on, side);
  return (
    <div className="bleed pos-bleed" data-flag={bleed.flagged || undefined}>
      <div className="bleed-h">
        <h3>Holding fee</h3>
        <Pill tone={bleed.flagged ? 'danger' : 'safe'}>{bleed.flagged ? 'Warning' : 'OK'}</Pill>
        <Info label="About the holding fee and the Shield's limits">
          <span>
            {isShort
              ? `A short receives hourly funding when rates are positive, or pays when negative (Phoenix funding: ${signed(rateHourly * 100, 4, '%')}/h now). Over ${days.toFixed(1)} days ${on ? 'until the Shield settles' : 'at current rates'} your funding cost is `
              : `A long pays an hourly holding fee (perp funding: ${signed(rateHourly * 100, 4, '%')}/h on Phoenix now). Over ${days.toFixed(1)} days ${on ? 'until the Shield settles' : 'at current rates'} that adds up to `}
            <b className="num">{usd(bleed.totalUsd, 0)}</b> ({pct(Math.max(0, bleed.erodedPct), 0)} of margin).
          </span>
          <span>
            A warning shows when holding fees would eat more than 45% of your margin, or{' '}
            {isShort
              ? 'push the wipe-out price down to the Shield ceiling, where the Shield would no longer catch it.'
              : 'lift the wipe-out price to the Shield floor, where the Shield would no longer catch it.'}
          </span>
          <span className="micro muted">Stated limit (proven): the Shield pays at settlement, so a brief wick can close the position before then. Exit safety's Close position now button is the way out during a wick.</span>
        </Info>
      </div>
      <p className="bleed-v num">
        <b className="strong">{summary.lead}</b> <span className="micro">· {summary.rest}</span>
      </p>
      {summary.advice && <span className="micro">{summary.advice}</span>}
    </div>
  );
}

/** Position row: the perp, its Crash/Squeeze Shield and the holding-fee guard (one horizontal card). */
export function PositionCard({ position, shield, funding, outcomes }: PositionCardProps) {
  const { side, lev, size, entry, margin, liq } = position;
  const { on, onToggle, worst, alt, cost, payout, strike, noPrice, shieldPrice, scenario } = shield;
  const isShort = side === 'short';
  const unitPrice = shieldPrice ?? noPrice;
  const tokenSide = isShort ? 'YES' : 'NO';
  const strikeText = `$${fixed(strike, strike % 1 ? 1 : 0)}`;

  return (
    <section className="card prot shield-card pos" data-tour="position" data-component="position-card" data-off={on ? undefined : ''} aria-label={isShort ? 'Position and Squeeze Shield' : 'Position and Crash Shield'}>
      <div className="row3">
        <div className="pos-id">
          <div className="pos-sym">
            <b>SOL-PERP</b>
            <Pill tone={isShort ? 'down' : 'up'}>
              <span aria-hidden="true">{isShort ? '▼' : '▲'}</span> {isShort ? 'Short' : 'Long'} {lev}×
            </Pill>
          </div>
          <dl className="pos-facts">
            <div>
              <dt>Size</dt>
              <dd className="num">{fixed(size, 0)} SOL</dd>
            </div>
            <div>
              <dt>Entry</dt>
              <dd className="num">${fixed(entry)}</dd>
            </div>
            <div>
              <dt>Margin</dt>
              <dd className="num">{usd(margin, 0)}</dd>
            </div>
          </dl>
          <div className="pos-shield">
            <span className="shield-ic" aria-hidden="true">
              <Icon.ShieldFill />
            </span>
            <h2>{isShort ? 'Squeeze Shield' : 'Crash Shield'}</h2>
            <label className="switch-row">
              <input type="checkbox" role="switch" className="sr" checked={on} onChange={(e) => onToggle(e.target.checked)} aria-label={isShort ? 'Squeeze Shield' : 'Crash Shield'} />
              <span className="switch" data-on={on || undefined} data-signal="" aria-hidden="true" />
              <span className="strong" style={{ minWidth: 24 }}>
                {on ? 'On' : 'Off'}
              </span>
            </label>
            {scenario && <Pill tone="scen">Scenario</Pill>}
          </div>
          <p className="micro muted num" title={scenario ? `Scenario quote: ${tokenSide} ${fixed(unitPrice * 100, 0)}¢` : `${tokenSide} ${fixed(unitPrice * 100, 1)}¢ + 2% fee`}>
            Shield costs <b className="strong">{usd(cost, 0)}</b> · pays <b className="strong">{usd(payout, 0)}</b> {isShort ? 'above' : 'below'} {strikeText}
          </p>
        </div>

        <div className="pos-bar">
          <div className="wc">
            <span className={`wc-value num${on ? '' : ' down'}`}>{sUsd(worst)}</span>
            <span className="wc-label">
              {on ? (
                <>
                  worst case · <b className="strong num">{sUsd(alt)}</b> unshielded
                </>
              ) : (
                <>
                  if wiped out · <b className="strong num">{sUsd(alt)}</b> shielded
                </>
              )}
            </span>
          </div>
          <ShieldPriceBar side={side} liq={liq} entry={entry} strike={strike} strikeText={strikeText} on={on} />
          <div className="pos-outs-wrap">
            <span className="pos-outs-cap micro faint">If SOL settles at…</span>
            <ul className="pos-outs" aria-label="What you end with at settlement">
              {outcomes.map((o) => (
                <li key={o.key} data-worst={o.isWorst || undefined}>
                  <span className="faint">{o.label}</span>
                  <b className={`num ${o.pnl >= 0 ? 'up' : on ? 'strong' : 'down'}`}>{sUsd(o.pnl)}</b>
                  {o.note && <span className="pos-out-note micro faint">{o.note}</span>}
                </li>
              ))}
            </ul>
            {on && (isShort ? strike <= entry : strike >= entry) && (
              <p className="pos-floor-note micro muted">
                {isShort
                  ? `Your ${strikeText} ceiling sits below today's price. The shield pays out if SOL finishes above ${strikeText}.`
                  : `Your ${strikeText} floor sits above today's price. The shield pays out if SOL finishes below ${strikeText}.`}
              </p>
            )}
          </div>
          {on && worst < alt && (
            <p className="note" data-tone="warning">
              {isShort
                ? 'This ceiling loses more than no Shield. Lower the ceiling or lower leverage.'
                : 'This floor loses more than no Shield. Raise the floor or lower leverage.'}
            </p>
          )}
        </div>

        <FundingGuardPanel side={side} bleed={funding.bleed} rateHourly={funding.rateHourly} days={funding.days} on={on} />
      </div>
    </section>
  );
}
