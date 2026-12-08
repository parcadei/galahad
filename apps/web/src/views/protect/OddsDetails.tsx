import type { PredictPool } from '@galahad/shared-types';
import { useFeed } from '../../data/adapter';
import { dedupeLadder, type MarketNode } from '../../data/math';
import { Info, Pill, fixed, signed, usd } from '../../ui';
import {
  KIND_LABEL,
  activate,
  explainCycle,
  gapPts,
  statusOf,
  sumOf,
  type Analyzed,
  type NodeMeta,
} from './oddsModel';

function formatShortDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function cycleDateSuffix(c: Analyzed, pools: readonly PredictPool[], meta?: Map<string, NodeMeta>): string {
  const byAddr = new Map(pools.map((p) => [p.address, p]));
  const solLadder = dedupeLadder(pools, 'SOL');
  const dates = new Set<string>();
  for (const id of c.nodeIds) {
    const addr = meta?.get(id)?.poolAddress;
    if (addr) {
      const p = byAddr.get(addr);
      if (p && Number.isFinite(p.expiryMs)) dates.add(formatShortDate(p.expiryMs));
      continue;
    }
    const m = id.match(/^prd-([\d.]+)$/);
    if (m) {
      const strike = Number(m[1]);
      const p = solLadder.find((item) => item.strike === strike);
      if (p && Number.isFinite(p.expiryMs)) dates.add(formatShortDate(p.expiryMs));
    }
  }
  if (dates.size !== 1) return '';
  const [only] = [...dates];
  return ` · ${only}`;
}

function formatCycleName(c: Analyzed, pools: readonly PredictPool[], meta?: Map<string, NodeMeta>): string {
  const suffix = cycleDateSuffix(c, pools, meta);
  const raw = c.spec.name;
  const ladderPair = raw.match(/^(SOL|BTC|ETH)\s+(?:≥|above\s+)\$?([\d.]+)\s+then\s+(?:≥|above\s+)\$?([\d.]+)$/i);
  if (ladderPair) {
    return `${ladderPair[1].toUpperCase()} above $${ladderPair[2]} vs $${ladderPair[3]}${suffix}`;
  }
  const ladderThree = raw.match(/^(SOL|BTC|ETH)\s+\$?([\d.]+)\s+›\s+\$?[\d.]+\s+›\s+\$?([\d.]+)\s+ladder$/i);
  if (ladderThree) {
    return `${ladderThree[1].toUpperCase()} $${ladderThree[2]} to $${ladderThree[3]} ladder${suffix}`;
  }
  const normalized = raw
    .replace(/≥\$?(\d)/g, 'above $$$1')
    .replace(/\s*›\s*/g, ' to ');
  if (suffix && !normalized.includes(suffix.trim()) && !/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i.test(normalized)) {
    return `${normalized}${suffix}`;
  }
  return normalized;
}

function plainNodeTitle(raw: string): string {
  return raw.replace(/\s*(?:≥|>)\s*\$/g, ' above $');
}

function explainCyclePlain(c: Analyzed, nodes: Map<string, MarketNode>, meta: Map<string, NodeMeta>): string {
  if (c.spec.kind === 'ladder') {
    if (c.nodeIds.length === 2) {
      const [idA, idB] = c.nodeIds;
      const titleA = plainNodeTitle(meta.get(idA)?.title ?? idA);
      const titleB = plainNodeTitle(meta.get(idB)?.title ?? idB);
      const cA = `${fixed((nodes.get(idA)?.prob ?? 0) * 100, 1)}¢`;
      const cB = `${fixed((nodes.get(idB)?.prob ?? 0) * 100, 1)}¢`;
      if (!c.tone) {
        return `${titleA} costs ${cA}, and ${titleB} costs ${cB}. The harder target costs less, so these prices add up.`;
      }
      return `${titleA} costs ${cA}, while ${titleB} costs ${cB}. A harder target should never cost more, so you can lock in profit.`;
    }
    const parts = c.nodeIds.map((id) => `${plainNodeTitle(meta.get(id)?.title ?? id)} (${fixed((nodes.get(id)?.prob ?? 0) * 100, 1)}¢)`);
    return !c.tone
      ? `Prices drop as the target gets harder: ${parts.join(', ')}. These odds add up.`
      : `A harder target costs more than an easier one: ${parts.join(', ')}. You can trade the gap for profit.`;
  }
  return explainCycle(c, nodes, meta);
}

const DEFAULT_ROWS = 6;

export function OddsTable({
  ranked,
  nodes,
  selId,
  allRows,
  onToggleRows,
  onSelect,
}: {
  ranked: Analyzed[];
  nodes: Map<string, MarketNode>;
  selId: string | undefined;
  allRows: boolean;
  onToggleRows: () => void;
  onSelect: (id: string) => void;
}) {
  const { snapshot } = useFeed();
  const rows = allRows ? ranked : ranked.slice(0, DEFAULT_ROWS);
  return (
    <div className="odds-tbl-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>Linked markets</th>
            <th>Link</th>
            <th data-n>Pricing</th>
            <th data-n>Profit</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const gap = gapPts(c);
            const displayName = formatCycleName(c, snapshot.pools);
            const linkLabel =
              c.spec.kind === 'ladder'
                ? 'price range'
                : c.spec.kind === 'equality'
                  ? 'two venues'
                  : KIND_LABEL[c.spec.kind];
            const pricingCell =
              c.spec.kind === 'partition'
                ? `Σ ${fixed(sumOf(c, nodes) * 100, 0)}%`
                : gap < 0.05
                  ? 'Priced right'
                  : `${fixed(gap, 1)}% off`;
            return (
              <tr key={c.id} data-click data-active={selId === c.id || undefined} aria-selected={selId === c.id} tabIndex={0} onClick={() => onSelect(c.id)} onKeyDown={activate(() => onSelect(c.id))}>
                <td>
                  <span className="row" style={{ gap: 7 }}>
                    <span className="dot" data-tone={c.tone === 'danger' ? 'up' : c.tone} />
                    <span className="ellipsis" title={displayName}>
                      {displayName}
                    </span>
                  </span>
                </td>
                <td className="muted">{linkLabel}</td>
                <td data-n className={c.tone ? undefined : 'faint'}>
                  {pricingCell}
                </td>
                <td data-n className={c.tone === 'danger' ? 'up' : 'faint'}>
                  {c.tone === 'danger' ? `+${usd(c.bregmanProfitUsd, 2)}` : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
        {ranked.length > DEFAULT_ROWS && (
          <tfoot>
            <tr>
              <td colSpan={4}>
                <button type="button" className="link-btn micro" onClick={onToggleRows}>
                  {allRows ? `Show top ${DEFAULT_ROWS}` : `Show all ${ranked.length}`}
                </button>
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

interface WorkedRecipe {
  label: string;
  step1: string;
  step2: string;
}

function workedRecipe(sel: Analyzed, meta: Map<string, NodeMeta>, demoSelected: boolean): WorkedRecipe | null {
  if (sel.trades.length && sel.minPayoffAcrossStates > 0.005) {
    const costPerShare = sel.trades.reduce((a, t) => a + t.price, 0);
    const allNo = sel.trades.every((t) => t.side === 'NO');
    const profit = `+${usd(sel.bregmanProfitUsd)}`;

    if (sel.spec.kind === 'partition' && allNo && sel.trades.length === 3) {
      const legs = sel.trades.map((t) => `${Math.round(t.price * 100)}¢`).join(' + ');
      return {
        label: '2-step worked recipe',
        step1: `Buy all 3 NO sides (${legs}) = $${costPerShare.toFixed(2)} paid`,
        step2: `Guaranteed $2.00 back (2 of 3 always win) → locks in ${profit} net after fees`,
      };
    }

    const yesLeg = sel.trades.find((t) => t.side === 'YES');
    const noLeg = sel.trades.find((t) => t.side === 'NO');
    if (yesLeg && noLeg && sel.trades.length === 2) {
      const yesC = Math.round(yesLeg.price * 100);
      const noC = Math.round(noLeg.price * 100);
      const totalC = yesC + noC;
      const yesVenue = meta.get(yesLeg.marketId)?.code ?? 'Venue A';
      const noVenue = meta.get(noLeg.marketId)?.code ?? 'Venue B';
      return {
        label: '2-step worked recipe',
        step1: `Buy YES at ${yesC}¢ (${yesVenue}) + NO at ${noC}¢ (${noVenue}) = ${totalC}¢ paid`,
        step2: `Guaranteed $1.00 back regardless of result → locks in ${profit} net after fees`,
      };
    }

    return {
      label: '2-step worked recipe',
      step1: `Buy ${sel.trades.length} linked legs for $${costPerShare.toFixed(2)} combined`,
      step2: `Guaranteed payout covers cost across all ${sel.feasibleStates} outcomes → ${profit} net`,
    };
  }

  if (demoSelected) {
    return {
      label: 'Example 2-step recipe',
      step1: 'Buy YES at 30¢ + NO at 63¢ = 93¢ paid across two venues',
      step2: 'Pays $1.00 either way. Here the price gap is smaller than trading fees.',
    };
  }
  return null;
}

export function OddsInspector({
  sel,
  nodes,
  meta,
  demoSelected,
  staged,
}: {
  sel: Analyzed;
  nodes: Map<string, MarketNode>;
  meta: Map<string, NodeMeta>;
  demoSelected: boolean;
  staged: boolean;
}) {
  const { snapshot } = useFeed();
  const displayName = formatCycleName(sel, snapshot.pools, meta);
  const pillTone = sel.tone === 'danger' ? 'safe' : sel.tone === 'warning' ? 'watch' : 'model';
  const statusLabel = sel.tone ? statusOf(sel.tone) : 'Priced right';
  const profitText = sel.bregmanProfitUsd > 0.005 ? `+${usd(sel.bregmanProfitUsd)}` : usd(Math.abs(sel.bregmanProfitUsd) < 0.005 ? 0 : sel.bregmanProfitUsd);
  const worstClass = sel.minPayoffAcrossStates > 0.005 ? 'up' : sel.minPayoffAcrossStates < -0.005 ? 'down' : '';
  const totalSum = sumOf(sel, nodes);
  const scaleMax = Math.max(1.2, totalSum);
  const fillPct = Math.min(100, (totalSum / scaleMax) * 100);
  const fairMarkPct = Math.min(92, Math.max(12, (1 / scaleMax) * 100));
  const recipe = workedRecipe(sel, meta, demoSelected);
  const hasExternalLeg = sel.nodeIds.some((id) => {
    const v = meta.get(id)?.venue;
    return v != null && v !== 'predict_pm_amm';
  });
  const footerText = demoSelected
    ? hasExternalLeg
      ? 'Sample scenario only. Galahad executes $PREDICT legs on Solana; external venues stay alert-only.'
      : 'Sample scenario only. Never sent on-chain.'
    : staged
      ? 'Ready in the order ticket →'
      : 'These live $PREDICT prices add up. Click Scenario examples above to see broken odds.';

  return (
    <div className="group odds-insp" aria-label="Selected set">
      <div className="row between">
        <b className="ellipsis">{displayName}</b>
        <span className="row" style={{ gap: 6 }}>
          {demoSelected && <Pill tone="scen">Scenario</Pill>}
          <Pill tone={pillTone}>{statusLabel}</Pill>
        </span>
      </div>
      <p className="small" style={{ marginTop: 6 }}>
        {explainCyclePlain(sel, nodes, meta)}
      </p>
      {recipe && (
        <div className="odds-recipe">
          <span className="odds-recipe-k">{recipe.label}</span>
          <ol className="odds-recipe-steps">
            <li>
              <span className="odds-step-n num">1</span>
              <span>{recipe.step1}</span>
            </li>
            <li>
              <span className="odds-step-n num">2</span>
              <span>{recipe.step2}</span>
            </li>
          </ol>
        </div>
      )}
      {sel.spec.kind === 'partition' && (
        <div className="sumbar-wrap" aria-hidden="true">
          <div className="sumbar">
            <i data-tone={sel.tone} style={{ width: `${fillPct}%` }} />
          </div>
          <div className="sumbar-axis">
            <span className="sumbar-mark num" style={{ left: `${fairMarkPct}%` }}>
              <span className="sumbar-notch" />
              <span>100% fair sum</span>
            </span>
          </div>
        </div>
      )}
      <div className="facts">
        <div>
          After fees
          <b className={`num ${sel.bregmanProfitUsd > 0.005 ? 'up' : ''}`}>{profitText}</b>
          <span className="micro faint">{sel.bregmanProfitUsd > 0.005 ? 'guaranteed net profit' : 'no guaranteed profit after fees'}</span>
        </div>
        <div>
          Worst outcome
          <b className={`num ${worstClass}`}>{usd(Math.abs(sel.minPayoffAcrossStates) < 0.005 ? 0 : sel.minPayoffAcrossStates)}</b>
          <span className="micro faint">checked across {sel.feasibleStates} results</span>
        </div>
      </div>
      {sel.trades.length > 0 && (
        <ul className="odds-trades">
          {sel.trades.map((t) => {
            const m = meta.get(t.marketId);
            const isExternal = m != null && m.venue !== 'predict_pm_amm';
            return (
              <li key={t.marketId}>
                <span className={t.side === 'YES' ? 'up' : 'down'}>Buy {t.side}</span>
                <span className="ellipsis">
                  <span className="num">{fixed(t.qty, 0)}</span> × {m?.code} {m?.title}
                  {isExternal ? ' (external)' : ''}
                </span>
                <span className="num faint">@ {(t.price * 100).toFixed(1)}¢</span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="row between" style={{ marginTop: 8 }}>
        <span className="micro faint">{footerText}</span>
        <Info label="How the mismatch is measured" wide>
          <span>
            The listed prices are compared against the closest set of prices that could all be true at once (the fair prices). The mismatch here is {fixed(gapPts(sel), 1)}%.
          </span>
          <span className="micro muted">
            A set of trades is staged only if it pays in every one of the {sel.feasibleStates} possible results after venue fees. Only $PREDICT legs join the atomic Solana transaction.
          </span>
          <span className="micro faint num">
            Fair-price projection · gap {fixed(gapPts(sel), 1)}% · price shifts {sel.residual.map((r) => (Math.abs(r) < 5e-5 ? '0.0%' : signed(r * 100, 1, '%'))).join(', ')}
          </span>
        </Info>
      </div>
    </div>
  );
}
