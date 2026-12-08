/** Presentational sections of the SmartTicket card (amount input, shield banner, legs, receipt summary, account). */
import type { TxLeg } from '../../data/adapter';
import { DEMO_ACCOUNT } from '../../data/demo';
import type { DeskMode } from '../../data/history';
import type { WalletSession } from '../../data/wallet';
import type { TicketAmount, TicketIntent, ViewId } from '../../store';
import { Badge, Icon, Info, Pill, Seg, fixed, usd } from '../../ui';
import { COMPARATOR_LEG_NOTIONAL, formatAmountDisplay, usdSigned, type Side, type TicketCosts } from './ticketCosts';

const SLIPPAGE_OPTIONS = [25, 50, 100].map((v) => ({ value: v, label: `${v / 100}%` }));

export function TicketCtaBar({
  protectedOrder: _protectedOrder, legCount, busy, amountError, signReady, deskMode, ctaLabel, walletHint, onRun, onShare, onOpenReceipt,
}: {
  protectedOrder: boolean;
  legCount: number;
  busy: 'simulate' | 'execute' | null;
  amountError: string | null;
  signReady: boolean;
  deskMode: DeskMode;
  ctaLabel: string;
  walletHint: string;
  onRun: (kind: 'simulate' | 'execute') => void;
  onShare: () => void;
  onOpenReceipt: () => void;
}) {
  const ctaDisabled = !legCount || !!busy || !!amountError;
  const willExecute = signReady && deskMode === 'live';
  const ctaTitle = willExecute
    ? 'Review and sign this order in your connected wallet'
    : deskMode === 'sim'
      ? 'Try this order with $10,000 play money'
      : 'Preview route and fees on mainnet before connecting a wallet';
  return (
    <>
      <div className="tk-cta">
        <button
          type="button"
          className="btn"
          data-testid="ticket-cta-btn"
          data-variant={legCount > 0 && !ctaDisabled ? 'primary' : undefined}
          data-size="lg"
          disabled={ctaDisabled}
          onClick={() => onRun(willExecute ? 'execute' : 'simulate')}
          title={ctaTitle}
        >
          <span className="ellipsis">{ctaLabel}</span>
          {!busy && legCount > 0 && (
            <span className="tk-parts-chip">
              {legCount} {legCount === 1 ? 'part' : 'parts'}
            </span>
          )}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Share setup"
          title="Share this setup"
          disabled={!legCount}
          onClick={onShare}
        >
          <Icon.Share />
        </button>
        <button type="button" className="icon-btn" aria-label="Receipt and Blink" title="Receipt & Blink / Embed" onClick={onOpenReceipt}>
          <Icon.Receipt />
        </button>
      </div>
      <div className="row between micro">
        <span className="faint">{walletHint}</span>
        {willExecute && !busy && <button type="button" className="link-btn" disabled={!!amountError} onClick={() => onRun('simulate')}>Re-check preview</button>}
      </div>
    </>
  );
}

export function AdvancedSlippageHeader({ costs, slipBps, setSlipBps }: { costs: TicketCosts; slipBps: number; setSlipBps: (bps: number) => void }) {
  return (
    <>
      <div className="row between">
        <span className="muted">Slippage</span>
        <Seg label="Slippage tolerance" size="sm" value={slipBps} onChange={setSlipBps} options={SLIPPAGE_OPTIONS} />
      </div>
      {costs.ioc && costs.iocLimit !== null && (
        <div className="row between micro">
          <span className="faint">IOC limit</span>
          <span className="num" title={`${fixed(costs.ioc.price)} ${costs.ioc.side === 'REDUCE SELL IOC' ? '−' : '+'} ${slipBps} bps`}>{fixed(costs.iocLimit, 4)}</span>
        </div>
      )}
    </>
  );
}

function formatLegSubtitle(l: TxLeg): string {
  if (l.program === 'phoenix_rise') {
    const qty = fixed(l.qty, l.qty < 10 ? 2 : 1);
    return `${qty} SOL at $${fixed(l.price)}`;
  }
  if (l.program === 'predict_pm_amm') {
    const shares = fixed(l.qty, l.qty < 10 ? 2 : 0);
    const px = l.price <= 1 ? `${Math.round(l.price * 100)}¢` : `$${fixed(l.price)}`;
    return `${shares} shares at ${px}`;
  }
  const units = fixed(l.qty, l.qty < 10 ? 2 : 0);
  const px = l.price < 2 ? `$${fixed(l.price, 3)}` : `$${fixed(l.price)}`;
  return `${units} units at ${px}`;
}

export function LegList({ legs }: { legs: TxLeg[] }) {
  if (!legs.length) return <span className="micro faint">No order parts staged.</span>;
  return (
    <ul className="tk-leglist">
      {legs.map((l, i) => {
        const isShield = l.program === 'predict_pm_amm' && l.market.includes('(shield)');
        const sideTone = /BUY YES|LONG|DEPOSIT/.test(l.side) ? 'up' : /NO|SHORT|WITHDRAW|SELL/.test(l.side) ? 'down' : '';
        const marketTitle = l.market.replace(/\s*\(shield\)$/i, '');
        return (
          <li key={`${l.market}-${i}`} className="tk-leg" data-shield={isShield ? '' : undefined}>
            <span className="tk-leg-idx num" aria-hidden="true">
              {isShield ? <Icon.ShieldFill /> : i + 1}
            </span>
            <div className="tk-leg-main">
              <div className="tk-leg-head">
                <span className={`leg-side ${sideTone}`}>{l.side}</span>
                <span className="tk-mkt" title={l.market}>{marketTitle}</span>
              </div>
              <span className="tk-leg-sub micro muted num">{formatLegSubtitle(l)}</span>
            </div>
            <span className="tk-leg-val num">{usd(l.notionalUsd, l.notionalUsd >= 100 ? 0 : 2)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function AmountOrExitSection({
  amountSpec, amountRaw, amountValid, amountError, onAmountChange, onAmountFocus, onAmountBlur, exitIntent, side, deskMode, wallet,
}: {
  amountSpec: TicketAmount | undefined;
  amountRaw: string;
  amountValid: boolean;
  amountError: string | null;
  onAmountChange: (text: string) => void;
  onAmountFocus?: () => void;
  onAmountBlur?: () => void;
  exitIntent: TicketIntent | null;
  side: Side;
  deskMode: DeskMode;
  wallet: WalletSession | null;
}) {
  const realWallet = !!wallet && wallet.kind !== 'demo';
  const capPrefix = deskMode === 'sim' ? 'Play money' : realWallet ? 'Available' : 'Preview limit';
  if (amountSpec) {
    const chip = (f: number) => Math.round(amountSpec.max * f * 100) / 100;
    return (
      <div className="stack tight">
        <div className="row between">
          <span className="label">{amountSpec.label}</span>
          <span className={`micro num ${amountSpec.value > amountSpec.max ? 'warn' : 'faint'}`}>{capPrefix} {usd(amountSpec.max, 0)}</span>
        </div>
        <label className="amount field-cut">
          <span className="sym" aria-hidden="true">$</span>
          <input
            inputMode="decimal"
            aria-label={`${amountSpec.label} in USDC`}
            aria-invalid={!amountValid || undefined}
            aria-describedby={amountError ? 'ticket-amount-error' : undefined}
            value={amountRaw}
            placeholder="0.00"
            onChange={(e) => onAmountChange(e.target.value)}
            onFocus={onAmountFocus}
            onBlur={onAmountBlur}
          />
          <span className="ccy">USDC</span>
        </label>
        {amountError && <p id="ticket-amount-error" role="alert" className="micro down">{amountError}</p>}
        <div className="chips" role="group" aria-label="Quick size">
          {[0.25, 0.5, 0.75, 1].map((f) => (
            <button key={f} type="button" className="chip" aria-pressed={Math.abs(amountSpec.value - chip(f)) < 0.005} onClick={() => onAmountChange(formatAmountDisplay(chip(f)))}>
              {f === 1 ? 'MAX' : `${f * 100}%`}
            </button>
          ))}
        </div>
      </div>
    );
  }
  if (!exitIntent || side !== 'sell') return null;
  return (
    <div className="note" data-tone="success">
      <span className="dot" data-tone="success" />
      <span>
        {exitIntent.title}. Closes only, never opens.
        {exitIntent.onCancel && (
          <>
            {' '}
            <button type="button" className="link-btn" onClick={exitIntent.onCancel}>Back to a new order</button>
          </>
        )}
      </span>
    </div>
  );
}

export function CrashShieldRow({
  perp, shield, shieldLeg, shieldOn, setShieldOn,
}: {
  perp: NonNullable<TicketIntent['perp']>;
  shield: TicketIntent['shield'];
  shieldLeg: TxLeg | null;
  shieldOn: boolean;
  setShieldOn: (on: boolean) => void;
}) {
  const isShort = perp.side === 'short';
  const shieldSide: 'YES' | 'NO' = shield?.shieldSide ?? (isShort ? 'YES' : 'NO');
  const shieldUnitPrice = shield?.shieldPrice ?? shield?.noPrice ?? 0;
  const outsideCloseOut = shieldOn && !!shield && (isShort ? shield.strike > shield.liqPrice : shield.strike < shield.liqPrice);
  const worseThanUnshielded = shieldOn && perp.worstWith < perp.worstWithout - 0.5;
  const ticketCostUsd = shield
    ? shield.maxLossUsd * shieldUnitPrice * 1.02
    : shieldLeg
      ? shieldLeg.notionalUsd * 1.02
      : 0;
  const shieldBaseUsd = shieldLeg ? shieldLeg.notionalUsd : 0;
  const shieldFeeUsd = Math.round(shieldBaseUsd * 0.02);
  const shieldTotalUsd = Math.round(shieldBaseUsd + shieldBaseUsd * 0.02);
  const marginUsd = shield?.maxLossUsd ?? Math.abs(perp.worstWithout);
  const legNote = shieldLeg
    ? `Shield: ${usd(Math.round(shieldBaseUsd), 0)} + ${usd(shieldFeeUsd, 0)} fee (${usd(shieldTotalUsd, 0)})`
    : shieldOn
      ? 'No live quote'
      : 'Off';
  return (
    <div className="tk-shield" data-on={shieldLeg && !outsideCloseOut ? '' : undefined} data-warn={outsideCloseOut || worseThanUnshielded ? '' : undefined}>
      <span className="tk-shield-l"><Icon.ShieldFill /><span className="strong">{isShort ? 'Squeeze Shield' : 'Crash Shield'}</span></span>
      <label className="switch-row">
        <input type="checkbox" role="switch" className="sr" checked={shieldOn} onChange={(e) => setShieldOn(e.target.checked)} aria-label="Crash Shield for this order" />
        <span className="switch" data-on={shieldOn || undefined} data-signal="" aria-hidden="true" />
        <span className="strong tk-onoff">{shieldOn ? 'On' : 'Off'}</span>
      </label>
      <Info label={isShort ? 'About Squeeze Shield' : 'About Crash Shield'}>
        {shield ? (
          <span>
            Adds {fixed(shield.maxLossUsd, 0)} $PREDICT {shieldSide} on SOL ≥ ${shield.strike} at {(shieldUnitPrice * 100).toFixed(1)}¢. Pays{' '}
            {usd(shield.maxLossUsd, 0)} if SOL ends {isShort ? 'at or above' : 'below'} ${shield.strike}. The position can still be closed at ${fixed(shield.liqPrice)} before settlement.
          </span>
        ) : (
          <span>The Shield buys a live $PREDICT {shieldSide} on a listed SOL threshold. The live feed has no SOL threshold ladder, so no shield part is staged: this order is not protected. Snapshot mints are never substituted on a live path.</span>
        )}
      </Info>
      <div className="tk-shield-line micro">
        <span>
          {perp.scenario && <Pill tone="scen">Scenario</Pill>}{' '}
          Max loss <b className={`num ${outsideCloseOut || worseThanUnshielded ? 'warn' : shieldOn ? 'strong' : 'down'}`}>{usdSigned(shieldOn ? perp.worstWith : perp.worstWithout)}</b>
          {shieldOn ? <> vs <span className="num">{usdSigned(perp.worstWithout)}</span></> : ' if wiped out'}
        </span>
        <span className="faint num">{legNote}</span>
      </div>
      {(outsideCloseOut || worseThanUnshielded) && (
        <p className="tk-shield-warn micro" role="status">
          <span className="dot" data-tone="warning" aria-hidden="true" />
          <span>
            {outsideCloseOut ? (
              isShort ? (
                <>
                  <b className="strong">Above your ${fixed(perp.closeOut)} wipe-out price.</b> Your position closes before this shield pays, risking your{' '}
                  <b className="strong num">{usd(marginUsd, 0)}</b> margin plus the <b className="strong num">{usd(ticketCostUsd, 0)}</b> shield cost (never extra debt). Drag the chart ceiling below ${fixed(perp.closeOut)} or lower leverage.
                </>
              ) : (
                <>
                  <b className="strong">Below your ${fixed(perp.closeOut)} wipe-out price.</b> Your position closes before this shield pays, risking your{' '}
                  <b className="strong num">{usd(marginUsd, 0)}</b> margin plus the <b className="strong num">{usd(ticketCostUsd, 0)}</b> shield cost (never extra debt). Drag the chart floor above ${fixed(perp.closeOut)} or lower leverage.
                </>
              )
            ) : (
              <>
                <b className="strong">Shield costs more than it saves here.</b> You risk your <b className="strong num">{usd(marginUsd, 0)}</b> margin plus{' '}
                <b className="strong num">{usd(ticketCostUsd, 0)}</b> shield cost (never extra debt). {isShort ? 'Lower the ceiling on the chart' : 'Raise the floor on the chart'} or lower leverage.
              </>
            )}
          </span>
        </p>
      )}
    </div>
  );
}

export function ThinPoolWarning({
  thinWorst,
  legCount,
  zeroStakeHold = false,
}: {
  thinWorst: TicketCosts['thinWorst'];
  legCount: number;
  zeroStakeHold?: boolean;
}) {
  if (!thinWorst) return null;
  const depthUsd = thinWorst.pool.reserveYes * thinWorst.pool.priceYes + thinWorst.pool.reserveNo * thinWorst.pool.priceNo;
  const orderUsd = thinWorst.leg.notionalUsd;
  const depthText = usd(depthUsd, depthUsd < 100 ? 2 : 0);
  const orderText = usd(orderUsd, orderUsd < 100 ? 2 : 0);
  return (
    <div className="status tk-thin" data-tone="warning" role="status">
      <span className="dot" data-tone="warning" />
      <span>
        <b className="strong">Only {depthText} is available at this price.</b>{' '}
        {legCount > 1
          ? `A larger order moves the price against you. Lower your size or preview anyway. ${legCount === 2 ? 'Both parts' : 'All parts'} fill together, or neither does.`
          : zeroStakeHold || orderUsd <= 0
            ? `A larger stake moves the price against you. Stake ${depthText} or less for this exact quote.`
            : `A ${orderText} stake moves the price against you. Stake ${depthText} or less for this exact quote.`}
      </span>
    </div>
  );
}

export function StagedContextDetails({
  amountSpec, intent, ctaTitle, ctxHint, legs,
}: {
  amountSpec: TicketAmount | undefined;
  intent: TicketIntent | null;
  ctaTitle: string;
  ctxHint: string;
  legs: TxLeg[];
}) {
  // Show the context hint when empty or non-perp (perp legs already show clean 2-line rows without middot clutter).
  const showHint = legs.length === 0 || !intent?.perp;
  const cleanHint = ctxHint.replace(/\s*·\s*/g, ' · ');
  return (
    <details className="tk-ctx" open={!amountSpec || undefined}>
      <summary className="disclosure">
        <span className="chev"><Icon.Chevron /></span>
        <span className="tk-ctx-title ellipsis" title={intent?.subtitle}>{ctaTitle}</span>
        {intent?.riskless && intent.legs.length > 0 && <Badge tone="success">Pays in every outcome</Badge>}
      </summary>
      <div className="stack tight" style={{ paddingBottom: 6 }}>
        {showHint && <span className="micro muted">{cleanHint}</span>}
        <LegList legs={legs} />
        {intent?.note && <span className="micro faint">{intent.note}</span>}
      </div>
    </details>
  );
}

export function TicketReceiptSummary({
  costs, takerFeeBps, perp, shieldOn, shieldLeg, intent,
}: {
  costs: TicketCosts;
  takerFeeBps: number;
  perp: TicketIntent['perp'];
  shieldOn: boolean;
  shieldLeg: TxLeg | null;
  intent: TicketIntent | null;
}) {
  const maxPayoutText =
    intent?.note?.startsWith('Modeled parlay') && costs.maxPayout / costs.predictNotional > 1000
      ? 'Extreme longshot (>1,000×)'
      : costs.maxPayout > 0 ? usd(costs.maxPayout, 0) : '—';
  const isShort = perp?.side === 'short';
  const showSetup = !costs.closing && costs.setupUsd > 0;
  const shieldCoversWipeOut =
    !!shieldLeg && (!intent?.shield || (isShort ? intent.shield.strike <= intent.shield.liqPrice : intent.shield.strike >= intent.shield.liqPrice));
  const floorLabel = intent?.shield ? `$${fixed(intent.shield.strike, intent.shield.strike % 1 ? 1 : 0)}` : null;
  return (
    <dl className="kv tk-receipt">
      <div>
        <dt>Route</dt>
        <dd className="ellipsis" title={costs.route}>
          <span className="ellipsis">{costs.routeVenue}</span>
          {costs.partCount > 0 && (
            <span className="tk-route-chip">
              {costs.partCount} {costs.partCount === 1 ? 'part' : 'parts'}
            </span>
          )}
        </dd>
      </div>
      <div>
        <dt>Fees</dt>
        <dd>
          <span className="num">{usd(costs.feesUsd, 2)}</span>
          <Info label="Fee breakdown" wide>
            <span>Swapping YES↔NO is free. USDC swaps cost 2%: <b className="num">1% protocol, 1% market creator, 0% depositors</b>. Liquidity providers receive none of it.</span>
            <dl className="kv">
              <div><dt>$PREDICT order</dt><dd>{usd(costs.predictNotional)}</dd></div>
              <div><dt>Fee · protocol + creator + depositors</dt><dd>{usd(costs.predictDaoFee)} + {usd(costs.predictCreatorFee)} + {usd(0)}</dd></div>
              <div><dt>Direct YES ↔ NO flip</dt><dd>0% · {usd(0)}</dd></div>
              <div><dt>Via USDC (two ${COMPARATOR_LEG_NOTIONAL} swaps)</dt><dd>4% · {usd(costs.usdcFlipFeePerLeg)} + {usd(costs.usdcFlipFeePerLeg)}</dd></div>
              {costs.phoenixNotional > 0 && <div><dt>Phoenix taker ({takerFeeBps} bps)</dt><dd>{usd(costs.phoenixFee)}</dd></div>}
            </dl>
            <span className="micro faint">A fee statement, not a claimed realized saving.</span>
          </Info>
        </dd>
      </div>
      {showSetup && (
        <div title={`${costs.ataCount} token account${costs.ataCount === 1 ? '' : 's'} deposit + Solana network fee`}>
          <dt>Network &amp; setup</dt>
          <dd className="num">{usd(costs.setupUsd, 2)}</dd>
        </div>
      )}
      {perp && !costs.closing ? (
        <div>
          <dt>Wipe-out price</dt>
          <dd className="num">
            ${fixed(perp.closeOut)}{' '}
            {shieldOn && shieldLeg ? (
              shieldCoversWipeOut ? (
                <span className="faint">
                  {floorLabel
                    ? `(shield pays ${isShort ? 'above' : 'below'} ${floorLabel})`
                    : `(shield pays ${isShort ? 'above ceiling' : 'below floor'})`}
                </span>
              ) : (
                <span className="warn">
                  {isShort ? '(ceiling above wipe-out, unprotected)' : '(floor below wipe-out, unprotected)'}
                </span>
              )
            ) : (
              <span className="faint">(unprotected)</span>
            )}
          </dd>
        </div>
      ) : (
        <div><dt>Max payout</dt><dd>{maxPayoutText}</dd></div>
      )}
      <div data-total>
        <dt>Total</dt>
        <dd className="num">{usd(costs.total)}{costs.marginDebit > 0 && <span className="faint"> (incl. {usd(costs.marginDebit, 0)} margin)</span>}</dd>
      </div>
    </dl>
  );
}

export function AccountSummaryHeader({ view, perp, deskMode, wallet }: { view: ViewId; perp: TicketIntent['perp']; deskMode: DeskMode; wallet: WalletSession | null }) {
  const realWallet = wallet && wallet.kind !== 'demo' ? wallet : null;
  const isPractice = deskMode === 'sim';
  const sectionTitle = isPractice ? 'Practice balance' : 'Account';
  const accountTag = isPractice
    ? '$10,000 play money'
    : realWallet
      ? realWallet.name
      : 'Not connected';
  const showBalance = isPractice || !!realWallet;
  const showMarginUsed = view !== 'predict' && showBalance;
  return (
    <>
      <div className="row between">
        <span className="label">{sectionTitle}</span>
        <span className="micro faint">{accountTag}</span>
      </div>
      <dl className="kv">
        <div>
          <dt>Available</dt>
          <dd className="num">{showBalance ? usd(DEMO_ACCOUNT.availableUsdc, 0) : '—'}</dd>
        </div>
        {showMarginUsed && (
          <div>
            <dt>Margin used</dt>
            <dd className="tk-meter-dd">
              <span className="tk-meter" aria-hidden="true"><i style={{ width: `${DEMO_ACCOUNT.marginUsagePct}%` }} /></span>
              <span className="num">{DEMO_ACCOUNT.marginUsagePct}%</span>
            </dd>
          </div>
        )}
        {perp && (
          <div>
            <dt>Holding fee</dt>
            <dd title={perp.bleedNote}><Pill tone={perp.bleedFlagged ? 'danger' : 'safe'}>{perp.bleedFlagged ? 'Warning' : 'OK'}</Pill></dd>
          </div>
        )}
      </dl>
    </>
  );
}

export function AdvancedCostList({ costs, slipBps }: { costs: TicketCosts; slipBps: number }) {
  return (
    <dl className="kv tk-kv">
      {costs.predictNotional > 0 && <div><dt>$PREDICT stake</dt><dd className="num">{usd(costs.predictNotional)}</dd></div>}
      <div title="2% on USDC swaps"><dt>$PREDICT fee</dt><dd className="num">{usd(costs.predictFee)}</dd></div>
      {costs.phoenixNotional > 0 && (
        <div title={costs.closing ? 'Estimated taker fee · no new margin' : undefined}>
          <dt>{costs.closing ? 'Close fee' : 'Margin'}</dt>
          <dd className="num">{usd(costs.closing ? costs.phoenixFee : costs.marginDebit)}</dd>
        </div>
      )}
      {costs.phoenixNotional > 0 && !costs.closing && (
        <div><dt>Phoenix fee</dt><dd className="num">{usd(costs.phoenixFee)}</dd></div>
      )}
      {costs.lpNotional > 0 && <div><dt>{costs.closing ? 'Est. returned' : 'LP deposit'}</dt><dd className="num">{usd(costs.lpNotional)}</dd></div>}
      {costs.externalNotional > 0 && <div><dt>Off-chain parts</dt><dd className="num">{usd(costs.externalNotional)}</dd></div>}
      <div title={`${costs.ataCount} token account${costs.ataCount === 1 ? '' : 's'} × 0.00204 SOL`}><dt>Account rent</dt><dd className="num">{usd(costs.ataUsd)}</dd></div>
      <div title="Network + priority fee"><dt>Network fee</dt><dd className="num">{usd(costs.networkUsd, 4)}</dd></div>
      <div title={`Tokens received at ${slipBps} bps slippage · worst-case slippage cost`}>
        <dt>Min received</dt><dd className="num">{costs.minOut.toFixed(1)} · ≤ {usd(costs.maxSlipUsd)}</dd>
      </div>
      <div data-total><dt>Total</dt><dd className="num">{usd(costs.total)}</dd></div>
    </dl>
  );
}
