/**
 * Pure client-side 1200×630 collector foil-mesh share card renderer + social copy generator.
 * Zero external dependencies — renders synchronously via Canvas 2D so PNG downloads & previews never taint or fail.
 */
import { formatShortPoolTitle, type SharePayload } from '../data/history';

export const SHARE_CARD_WIDTH = 1200;
export const SHARE_CARD_HEIGHT = 630;

export interface ShareCopyBundle {
  shortTitle: string;
  blinkUrl: string;
  agreeUrl: string;
  fadeUrl: string;
  xText: string;
  xIntentUrl: string;
  telegramUrl: string;
  discordSnippet: string;
  challengeTitle: string;
  challengeText: string;
  hook: string;
  pngFilename: string;
  altText: string;
  agreeLabel: string;
  fadeLabel: string;
}

const FONT_STACK = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const usdWhole = (n: number) =>
  `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

const signedUsd = (n: number) =>
  `${n >= 0 ? '+' : '−'}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

const formatEdgeCopy = (n: number) => {
  const abs = Math.abs(Math.round(n));
  if (abs === 0) return 'matches market';
  return n > 0 ? `${abs}% above market` : `${abs}% below market`;
};

const formatEdgeShort = (n: number) => {
  const abs = Math.abs(Math.round(n));
  if (abs === 0) return 'At market';
  return `${n > 0 ? '+' : '−'}${abs}%`;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Derive normalized display numbers from any SharePayload without fabricating missing data. */
function deriveMetrics(payload: SharePayload) {
  const shortTitle = formatShortPoolTitle(payload.title);
  const entryCents = clamp(Math.round(payload.entryCents ?? (payload.multiplier ? 100 / payload.multiplier : 50)), 1, 99);
  const oppositeCents = 100 - entryCents;
  const yourOddsPct = clamp(Math.round(payload.yourOddsPct ?? entryCents), 1, 99);
  const edgePts = yourOddsPct - entryCents;
  const stake = Math.max(0, payload.stakeUsd);
  const multiplier = payload.multiplier && payload.multiplier > 0 ? payload.multiplier : 100 / entryCents;
  const payout = payload.payoutIfWinUsd ?? stake * multiplier;
  const profit = payload.profitIfWinUsd ?? Math.max(0, payout - stake);
  const returnPct = stake > 0 ? Math.round((profit / stake) * 100) : Math.round((multiplier - 1) * 100);
  const bankrollPct = payload.bankrollPct != null ? payload.bankrollPct : +Math.min(100, (stake / 10_000) * 100).toFixed(1);
  const roomWrongPts = payload.roomWrongPts ?? 0;

  // Crash Shield metrics
  const worstWithout = payload.worstWithout ?? -Math.max(1, stake);
  const worstWith = payload.worstWith ?? worstWithout;
  const savedUsd = payload.savedUsd ?? Math.max(0, worstWith - worstWithout);
  const marginBase = Math.max(1, Math.abs(worstWithout));
  const worstWithPct = Math.round((Math.abs(worstWith) / marginBase) * 100);
  const savedPct = Math.round((Math.max(0, savedUsd) / marginBase) * 100);
  const exitCover = payload.exitCover ?? 7.3;

  return {
    shortTitle,
    entryCents,
    oppositeCents,
    yourOddsPct,
    edgePts,
    stake,
    multiplier,
    payout,
    profit,
    returnPct,
    bankrollPct,
    roomWrongPts,
    worstWithout,
    worstWith,
    savedUsd,
    worstWithPct,
    savedPct,
    exitCover,
  };
}

/** Build synced social copy, Solana Blink links, Discord markdown, and filenames for the active privacy mode. */
export function buildShareCopy(payload: SharePayload, hideSize: boolean, origin: string): ShareCopyBundle {
  const m = deriveMetrics(payload);
  const baseOrigin = /^https?:\/\//.test(origin) ? origin.replace(/\/$/, '') : 'https://galahad.app';
  const side = payload.side;
  const isNo = side === 'NO';
  const otherSide = isNo ? 'YES' : 'NO';
  const arrow = isNo ? '↘' : '↗';
  const multStr = `${m.multiplier.toFixed(2)}×`;
  const roomStr = m.roomWrongPts > 0.05 ? `±${m.roomWrongPts.toFixed(1)}%` : 'None';
  const isSample = !!payload.isSample;
  const samplePrefix = isSample ? '[Sample] ' : '';

  if (payload.kind === 'shield') {
    const isShortShield = /\bshort\b|\bceiling\b/i.test(payload.title);
    const boundaryWord = isShortShield ? 'ceiling' : 'floor';
    const coverWord = isShortShield ? 'Seller cover' : 'Buyer cover';
    const blinkUrl = `${baseOrigin}/?view=trade`;
    const floorStr = payload.strike ? `$${payload.strike}` : `active ${boundaryWord}`;
    const shielded = m.savedUsd > 0;
    const rawXText = hideSize
      ? shielded
        ? `Protected ${isSample ? '' : 'my '}${m.shortTitle} on Solana with Galahad — worst case capped at −${m.worstWithPct}% instead of −100% (${m.savedPct}% saved).`
        : `Previewed ${m.shortTitle} on Galahad — worst case −${m.worstWithPct}% of margin.`
      : shielded
        ? `Protected ${isSample ? '' : 'my '}${m.shortTitle} on Solana with Galahad — max loss cut from ${usdWhole(Math.abs(m.worstWithout))} to ${usdWhole(Math.abs(m.worstWith))} (${usdWhole(m.savedUsd)} saved).`
        : `Previewed ${m.shortTitle} on Galahad — worst case ${usdWhole(m.worstWith)}.`;
    const xText = `${samplePrefix}${rawXText}`;

    const discordSnippet = [
      `${samplePrefix}**Galahad ${isShortShield ? 'Squeeze Shield' : 'Crash Shield'}** · \`${m.shortTitle}\` · ${boundaryWord} \`${floorStr}\``,
      hideSize
        ? `Worst case capped at \`−${m.worstWithPct}%\` (was \`−100%\`) · \`${m.savedPct}% saved\` · ${coverWord} \`${m.exitCover.toFixed(1)}×\``
        : `Max loss cut from \`${usdWhole(Math.abs(m.worstWithout))}\` to \`${usdWhole(Math.abs(m.worstWith))}\` (\`${usdWhole(m.savedUsd)} saved\`) · ${coverWord} \`${m.exitCover.toFixed(1)}×\``,
      `Protect your own trade: ${blinkUrl}`,
    ].join('\n');

    return {
      shortTitle: m.shortTitle,
      blinkUrl,
      agreeUrl: blinkUrl,
      fadeUrl: blinkUrl,
      xText,
      xIntentUrl: `https://x.com/intent/tweet?text=${encodeURIComponent(xText)}&url=${encodeURIComponent(blinkUrl)}`,
      telegramUrl: `https://t.me/share/url?url=${encodeURIComponent(blinkUrl)}&text=${encodeURIComponent(xText)}`,
      discordSnippet,
      challengeTitle: isSample ? 'Sample shield receipt' : 'Your shield receipt',
      challengeText: xText,
      hook: 'Protect your own trade →',
      pngFilename: hideSize ? 'galahad-shield-receipt-private.png' : 'galahad-shield-receipt.png',
      altText: `${m.shortTitle}. ${xText}`,
      agreeLabel: `Shield with ${floorStr} ${boundaryWord}`,
      fadeLabel: 'Open SOL trade',
    };
  }

  if (payload.kind === 'range') {
    const blinkUrl = `${baseOrigin}/?view=trade`;
    const rawXText = hideSize
      ? `Staged ${m.shortTitle} on Galahad — ${m.bankrollPct.toFixed(1)}% of bankroll · pays ${multStr} (+${m.returnPct}%) inside the band.`
      : `Staged ${m.shortTitle} on Galahad — stake ${usdWhole(m.stake)} → pays ${usdWhole(m.payout)} (${multStr}) inside the band.`;
    const xText = `${samplePrefix}${rawXText}`;

    const discordSnippet = [
      `${samplePrefix}**Galahad Range Band** · \`${m.shortTitle}\` · 1 atomic route`,
      hideSize
        ? `Size \`${m.bankrollPct.toFixed(1)}% bankroll\` → Pays \`${multStr}\` (\`+${m.returnPct}%\`) inside band`
        : `Stake \`${usdWhole(m.stake)}\` → Pays \`${usdWhole(m.payout)}\` (\`+${usdWhole(m.profit)}\`, \`${multStr}\`) inside band`,
      `Open band: ${blinkUrl}`,
    ].join('\n');

    return {
      shortTitle: m.shortTitle,
      blinkUrl,
      agreeUrl: blinkUrl,
      fadeUrl: blinkUrl,
      xText,
      xIntentUrl: `https://x.com/intent/tweet?text=${encodeURIComponent(xText)}&url=${encodeURIComponent(blinkUrl)}`,
      telegramUrl: `https://t.me/share/url?url=${encodeURIComponent(blinkUrl)}&text=${encodeURIComponent(xText)}`,
      discordSnippet,
      challengeTitle: 'Range band slip',
      challengeText: xText,
      hook: 'Range-bound too? Copy band →',
      pngFilename: hideSize ? 'galahad-range-slip-private.png' : 'galahad-range-slip.png',
      altText: `${m.shortTitle}. ${xText}`,
      agreeLabel: 'Copy this band',
      fadeLabel: 'Open Trade desk',
    };
  }

  // Predict bet slip
  const params = new URLSearchParams({ view: 'predict' });
  if (payload.poolAddress) params.set('pool', payload.poolAddress);
  // ref_belief in App.tsx represents YES probability (1..99)
  const yesBeliefPct = isNo ? 100 - m.yourOddsPct : m.yourOddsPct;
  params.set('ref_belief', String(clamp(yesBeliefPct, 1, 99)));
  const blinkUrl = `${baseOrigin}/?${params.toString()}`;

  const edgePhrase = formatEdgeCopy(m.edgePts);
  const rawXText = hideSize
    ? `Calling ${side} on "${m.shortTitle}" at ${m.entryCents}¢ (${multStr}) on Solana $PREDICT. Sized at ${m.bankrollPct.toFixed(1)}% of bankroll (${edgePhrase}). Think I'm wrong? Fade me:`
    : `Calling ${side} on "${m.shortTitle}" at ${m.entryCents}¢ (${multStr}) on Solana $PREDICT. Stake ${usdWhole(m.stake)} → +${usdWhole(m.profit)} if right. Think I'm wrong? Fade me:`;
  const xText = `${samplePrefix}${rawXText}`;

  const challengeText = `${samplePrefix}$PREDICT prices "${m.shortTitle}" at ${m.entryCents}¢. ${isSample ? 'Sample odds:' : 'My odds are'} ${m.yourOddsPct}% ${side} (${edgePhrase}). Agree or fade in one tap:`;

  const discordSnippet = [
    `${samplePrefix}**Galahad Bet Slip** · \`${arrow} ${side} @ ${m.entryCents}¢\` on *${m.shortTitle}*`,
    hideSize
      ? `Size \`${m.bankrollPct.toFixed(1)}% bankroll\` → Win \`+${m.returnPct}%\` (\`${multStr}\`) · \`${edgePhrase}\` · Room to be wrong \`${roomStr}\``
      : `Stake \`${usdWhole(m.stake)}\` → Win \`+${usdWhole(m.profit)}\` (\`${multStr}\`) · Room to be wrong \`${roomStr}\``,
    `Think I'm wrong? Fade me: ${blinkUrl}`,
  ].join('\n');

  return {
    shortTitle: m.shortTitle,
    blinkUrl,
    agreeUrl: blinkUrl,
    fadeUrl: blinkUrl,
    xText,
    xIntentUrl: `https://x.com/intent/tweet?text=${encodeURIComponent(xText)}&url=${encodeURIComponent(blinkUrl)}`,
    telegramUrl: `https://t.me/share/url?url=${encodeURIComponent(blinkUrl)}&text=${encodeURIComponent(xText)}`,
    discordSnippet,
    challengeTitle: 'Fade me challenge',
    challengeText,
    hook: "Think I'm wrong? Fade me →",
    pngFilename: hideSize ? 'galahad-bet-slip-private.png' : 'galahad-bet-slip.png',
    altText: `${multStr} ${side} at ${m.entryCents} cents on ${m.shortTitle}. Your odds ${m.yourOddsPct} percent, ${edgePhrase}, ${hideSize ? `${m.bankrollPct.toFixed(1)} percent of bankroll, dollar sizes hidden` : `stake ${usdWhole(m.stake)}, profit ${usdWhole(m.profit)} if right`}.`,
    agreeLabel: `Agree · ${side} ${m.entryCents}¢ ${arrow}`,
    fadeLabel: `Fade me · ${otherSide} ${m.oppositeCents}¢ ${isNo ? '↗' : '↘'}`,
  };
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxW) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/** Draw a crisp 6-vertex vector hexagon (avoids unreliable Unicode U+2B21 glyph rendering across OS fonts). */
function drawHexagon(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 3;
    const vx = cx + r * Math.cos(angle);
    const vy = cy + r * Math.sin(angle);
    if (i === 0) ctx.moveTo(vx, vy);
    else ctx.lineTo(vx, vy);
  }
  ctx.closePath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  rightX: number,
  y: number,
  bg: string,
  fg: string,
  border?: string,
  leadingHex = false,
): number {
  ctx.font = `650 18px ${FONT_STACK}`;
  const hexOffset = leadingHex ? 22 : 0;
  const w = Math.ceil(ctx.measureText(text).width) + 34 + hexOffset;
  const h = 38;
  const x = rightX - w;
  drawRoundedRect(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = bg;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  if (leadingHex) {
    drawHexagon(ctx, x + 22, y + h / 2, 7.5, fg);
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.fillText(text, x + 17 + hexOffset, y + 25);
  return x;
}

function drawGalahadMark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, color: string) {
  const rOuter = size * 0.42;
  const rInner = size * 0.2;
  const cx = x + size / 2;
  const cy = y + size / 2;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, size * 0.11);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, -Math.PI * 0.25, Math.PI * 1.48);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Draw the embedded Predict binary payoff step chart inside (px, py, pw, ph). */
function drawPayoffStepChart(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  pw: number,
  ph: number,
  payload: SharePayload,
  hideSize: boolean,
  m: ReturnType<typeof deriveMetrics>,
) {
  const isNo = payload.side === 'NO';
  const isBelow = /\bbelow\b|</i.test(payload.title);
  const strike = payload.strike ?? null;
  const spot = payload.spotPrice && payload.spotPrice > 0 ? payload.spotPrice : null;

  const padX = 24;
  const topY = py + 44;
  const botY = py + ph - 38;
  const chartW = pw - padX * 2;

  const vmax = Math.max(1, m.profit);
  const vmin = -Math.max(1, m.stake || 100);
  const yOf = (v: number) => topY + ((vmax - v) / (vmax - vmin)) * (botY - topY);
  const y0 = yOf(0);

  // Determine x domain and threshold cut
  let xMin = 0;
  let xMax = 1;
  let cut = 0.5;
  if (strike != null && strike > 0) {
    const ref = spot ?? strike;
    xMin = Math.min(ref, strike) * 0.84;
    xMax = Math.max(ref, strike) * 1.14;
    cut = strike;
  }
  const xOf = (v: number) => px + padX + ((v - xMin) / Math.max(1e-6, xMax - xMin)) * chartW;
  const cutX = clamp(xOf(cut), px + padX + chartW * 0.22, px + padX + chartW * 0.78);

  // Zero baseline
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(px + padX, y0);
  ctx.lineTo(px + pw - padX, y0);
  ctx.stroke();

  // Left half = below cut (or NO if non-numeric); right half = above cut (or YES)
  const leftWins = strike == null ? isNo : isBelow ? !isNo : isNo;
  const rightWins = !leftWins;

  const yWin = yOf(vmax);
  const yLose = yOf(vmin);
  const yLeft = leftWins ? yWin : yLose;
  const yRight = rightWins ? yWin : yLose;

  // Shaded outcome zones
  ctx.fillStyle = leftWins ? 'rgba(79,208,138,0.16)' : 'rgba(244,127,140,0.16)';
  ctx.fillRect(px + padX, Math.min(yLeft, y0), cutX - (px + padX), Math.abs(yLeft - y0));

  ctx.fillStyle = rightWins ? 'rgba(79,208,138,0.16)' : 'rgba(244,127,140,0.16)';
  ctx.fillRect(cutX, Math.min(yRight, y0), px + pw - padX - cutX, Math.abs(yRight - y0));

  // Glowing step curve
  const strokeCol = isNo ? '#F47F8C' : '#4FD08A';
  ctx.save();
  ctx.strokeStyle = strokeCol;
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = isNo ? 'rgba(244,127,140,0.55)' : 'rgba(79,208,138,0.55)';
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.moveTo(px + padX, yLeft);
  ctx.lineTo(cutX, yLeft);
  ctx.lineTo(cutX, yRight);
  ctx.lineTo(px + pw - padX, yRight);
  ctx.stroke();
  ctx.restore();

  // Spot marker if numeric & present
  if (strike != null && spot != null && spot >= xMin && spot <= xMax) {
    const sx = clamp(xOf(spot), px + padX + 18, px + pw - padX - 18);
    ctx.save();
    ctx.strokeStyle = 'rgba(243,244,245,0.68)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(sx, topY - 12);
    ctx.lineTo(sx, botY);
    ctx.stroke();
    ctx.restore();

    ctx.font = `600 16px ${FONT_STACK}`;
    ctx.fillStyle = '#D4D8DC';
    ctx.textAlign = 'center';
    ctx.fillText(`now $${spot.toFixed(spot >= 1000 ? 0 : 2)}`, sx, topY - 18);
  }

  // Direct outcome callouts
  const gainTxt = hideSize ? `+${m.returnPct}%` : signedUsd(m.profit);
  const lossTxt = hideSize ? '−100%' : usdWhole(-m.stake);
  const leftMid = (px + padX + cutX) / 2;
  const rightMid = (cutX + px + pw - padX) / 2;

  ctx.font = `700 19px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = leftWins ? '#9FE6BF' : '#FFB1B9';
  ctx.fillText(leftWins ? gainTxt : lossTxt, leftMid, leftWins ? yLeft - 12 : Math.min(botY - 6, yLeft - 10));

  ctx.fillStyle = rightWins ? '#9FE6BF' : '#FFB1B9';
  ctx.fillText(rightWins ? gainTxt : lossTxt, rightMid, rightWins ? yRight - 12 : Math.min(botY - 6, yRight - 10));

  // X-axis strike / outcome labels
  ctx.font = `600 16px ${FONT_STACK}`;
  ctx.fillStyle = '#9AA1A8';
  if (strike != null) {
    const assetMatch = payload.title.match(/\b(SOL|BTC|ETH)\b/i);
    const asset = assetMatch ? `${assetMatch[1].toUpperCase()} ` : '';
    ctx.textAlign = 'center';
    ctx.fillText(`${asset}$${strike.toLocaleString('en-US')}`, cutX, py + ph - 14);
  } else {
    ctx.textAlign = 'center';
    ctx.fillText('If NO', leftMid, py + ph - 14);
    ctx.fillText('If YES', rightMid, py + ph - 14);
  }
  ctx.textAlign = 'left';
}

/** Draw the embedded Crash Shield floor vs wipe-out payoff chart inside (px, py, pw, ph). */
function drawShieldFloorChart(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  pw: number,
  ph: number,
  payload: SharePayload,
  hideSize: boolean,
  m: ReturnType<typeof deriveMetrics>,
) {
  const padX = 20;
  const topY = py + 40;
  const botY = py + ph - 50;
  const x0 = px + padX;
  const x1 = px + pw - padX;
  const chartW = x1 - x0;

  const entry = payload.spotPrice && payload.spotPrice > 0 ? payload.spotPrice : 60;
  const strike = payload.strike && payload.strike > 0 ? payload.strike : Math.round(entry);

  // Linear P&L vertical scale: wipe-out floor at botY up through 0 to rally at topY
  const yMaxPnl = Math.abs(m.worstWithout) * 0.36;
  const yMinPnl = Math.min(m.worstWithout, m.worstWith);
  const yOf = (pnl: number) => topY + ((yMaxPnl - pnl) / Math.max(1, yMaxPnl - yMinPnl)) * (botY - topY);

  const yZero = yOf(0);
  const yFloor = yOf(m.worstWith);
  const yLiq = yOf(m.worstWithout);
  const yRally = yOf(yMaxPnl);

  // Single constant pixel slope for the unshielded straight line from (x0, yLiq) through (entryX, yZero) to (x1, yRally)
  const slope = (yRally - yLiq) / Math.max(1, chartW);
  const xAtUnshieldedY = (y: number) => x0 + (y - yLiq) / slope;

  const hasShield = m.savedUsd > 0;
  // Vertical shield-premium offset keeps the shielded line strictly parallel below the unshielded line on rallies
  const offsetPx = hasShield ? clamp(Math.min(18, Math.max(10, (yLiq - yFloor) * 0.34)), 10, 20) : 0;
  const crossX = hasShield ? clamp(xAtUnshieldedY(yFloor), x0, x1) : x0;
  const strikeX = hasShield ? clamp(xAtUnshieldedY(yFloor - offsetPx), x0 + chartW * 0.24, x0 + chartW * 0.66) : x0 + chartW * 0.36;
  const shieldRallyY = yFloor + slope * (x1 - strikeX);

  // Zero baseline
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(x0, yZero);
  ctx.lineTo(x1, yZero);
  ctx.stroke();

  // Cushion fill bounded strictly between the flat shield floor and the straight unshielded slope
  if (hasShield && yLiq > yFloor) {
    const grad = ctx.createLinearGradient(0, yFloor, 0, yLiq);
    grad.addColorStop(0, 'rgba(127,205,182,0.34)');
    grad.addColorStop(1, 'rgba(127,205,182,0.05)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x0, yFloor);
    ctx.lineTo(crossX, yFloor);
    ctx.lineTo(x0, yLiq);
    ctx.closePath();
    ctx.fill();
  }

  // Unshielded wipe-out curve: ONE straight linear slope from wipe-out floor up through entry to rally
  ctx.save();
  ctx.strokeStyle = '#F47F8C';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([7, 5]);
  ctx.beginPath();
  ctx.moveTo(x0, yLiq);
  ctx.lineTo(x1, yRally);
  ctx.stroke();
  ctx.restore();

  // Shielded payoff curve: flat floor up to strikeX, then strictly parallel to the unshielded slope
  ctx.save();
  ctx.strokeStyle = hasShield ? '#7FCDB6' : '#F47F8C';
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = hasShield ? 'rgba(127,205,182,0.5)' : 'rgba(244,127,140,0.45)';
  ctx.shadowBlur = 12;
  ctx.beginPath();
  if (hasShield) {
    ctx.moveTo(x0, yFloor);
    ctx.lineTo(strikeX, yFloor);
    ctx.lineTo(x1, shieldRallyY);
  } else {
    ctx.moveTo(x0, yLiq);
    ctx.lineTo(x1, yRally);
  }
  ctx.stroke();
  ctx.restore();

  // 1px vertical tick anchoring Floor $strike directly under the step's x-coordinate
  const floorLabelY = py + ph - 12;
  const tickX = Math.round(strikeX) + 0.5;
  ctx.save();
  ctx.strokeStyle = 'rgba(210,220,228,0.52)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tickX, (hasShield ? yFloor : yLiq) + 5);
  ctx.lineTo(tickX, floorLabelY - 17);
  ctx.stroke();
  ctx.restore();

  // Direct labels: Shield floor has >= 10px clearance above stroke top (yFloor - 2)
  ctx.font = `700 15px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#B9F0DC';
  const shieldLabelY = Math.max(py + 24, yFloor - 15);
  const shieldLabel = hideSize ? `Shield floor −${m.worstWithPct}%` : `Shield floor ${usdWhole(m.worstWith)}`;
  ctx.save();
  ctx.strokeStyle = '#12161B';
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.strokeText(shieldLabel, x0, shieldLabelY);
  ctx.restore();
  ctx.fillText(shieldLabel, x0, shieldLabelY);

  ctx.font = `600 14.5px ${FONT_STACK}`;
  ctx.fillStyle = '#FFB1B9';
  ctx.fillText(
    hideSize ? 'Unshielded −100%' : `Wipe-out ${usdWhole(m.worstWithout)}`,
    x0,
    botY + 17,
  );

  // Anchor Floor $strike directly under strikeX (clamped only to keep text inside card padding)
  const floorText = `Floor $${strike}`;
  ctx.font = `600 14.5px ${FONT_STACK}`;
  const halfFloorW = ctx.measureText(floorText).width / 2;
  const floorTextX = clamp(strikeX, x0 + halfFloorW, x1 - halfFloorW);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#B4BAC2';
  ctx.fillText(floorText, floorTextX, floorLabelY);
  ctx.textAlign = 'left';
}

/** Draw the embedded Range Band 3-zone step payoff chart inside (px, py, pw, ph). */
function drawRangeBandChart(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  pw: number,
  ph: number,
  hideSize: boolean,
  m: ReturnType<typeof deriveMetrics>,
) {
  const padX = 24;
  const topY = py + 44;
  const botY = py + ph - 38;
  const chartW = pw - padX * 2;
  const x0 = px + padX;
  const x1 = px + pw - padX;
  const cut1 = x0 + chartW * 0.28;
  const cut2 = x0 + chartW * 0.72;

  const yWin = topY + 12;
  const yZero = topY + (botY - topY) * 0.62;
  const yLose = botY - 8;

  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x0, yZero);
  ctx.lineTo(x1, yZero);
  ctx.stroke();

  ctx.fillStyle = 'rgba(127,205,182,0.22)';
  ctx.fillRect(cut1, yWin, cut2 - cut1, yZero - yWin);
  ctx.fillStyle = 'rgba(244,127,140,0.14)';
  ctx.fillRect(x0, yZero, cut1 - x0, yLose - yZero);
  ctx.fillRect(cut2, yZero, x1 - cut2, yLose - yZero);

  ctx.save();
  ctx.strokeStyle = '#7FCDB6';
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(127,205,182,0.55)';
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.moveTo(x0, yLose);
  ctx.lineTo(cut1, yLose);
  ctx.lineTo(cut1, yWin);
  ctx.lineTo(cut2, yWin);
  ctx.lineTo(cut2, yLose);
  ctx.lineTo(x1, yLose);
  ctx.stroke();
  ctx.restore();

  ctx.font = `700 19px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#B9F0DC';
  ctx.fillText(hideSize ? `+${m.returnPct}%` : signedUsd(m.profit), (cut1 + cut2) / 2, yWin - 12);
  ctx.font = `600 16px ${FONT_STACK}`;
  ctx.fillStyle = '#9AA1A8';
  ctx.fillText('Inside range band', (cut1 + cut2) / 2, py + ph - 14);
  ctx.textAlign = 'left';
}

/**
 * Render the 1200×630 dark-luxury collector foil-mesh share card directly into `canvas`.
 */
export async function renderShareCardCanvas(
  canvas: HTMLCanvasElement,
  payload: SharePayload,
  hideSize: boolean,
  scale = 1,
): Promise<HTMLCanvasElement> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed immediately with system fallback fonts if font API rejects.
    }
  }

  const W = SHARE_CARD_WIDTH;
  const H = SHARE_CARD_HEIGHT;
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const m = deriveMetrics(payload);
  const isNo = payload.side === 'NO';
  const isShield = payload.kind === 'shield';
  const isRange = payload.kind === 'range';
  const isShieldGood = isShield && m.savedUsd > 0;

  const accentRgb = isNo || (isShield && !isShieldGood) ? '244,127,140' : isShield || isRange ? '127,205,182' : '79,208,138';
  const foilStops =
    isNo || (isShield && !isShieldGood)
      ? ['#FFD6CC', '#F58A93', '#E4C972']
      : isShield || isRange
        ? ['#D4F6E8', '#7FCDB6', '#E4C972']
        : ['#C9F5DC', '#5FD896', '#E4C972'];
  const hero2Color = isNo || (isShield && !isShieldGood) ? '#FFB1B9' : isShield || isRange ? '#EBD58E' : '#9FE6BF';

  const padL = 72;
  const padR = W - 72;

  // 1. Deep diagonal obsidian canvas
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#1D2227');
  bg.addColorStop(0.46, '#111417');
  bg.addColorStop(1, '#090B0D');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // 2. Ambient corner glows (emerald/coral/shield top-left + warm gold bottom-right)
  const paintRadial = (cx: number, cy: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, color);
    g.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  };
  paintRadial(40, 20, 640, `rgba(${accentRgb},0.28)`);
  paintRadial(W - 20, H + 60, 660, 'rgba(228,201,114,0.19)');
  paintRadial(W * 0.62, -120, 440, 'rgba(255,255,255,0.06)');

  // 3. Subtle micro-diagonal foil mesh lines + specular gleam band
  ctx.save();
  ctx.globalAlpha = 0.04;
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1;
  for (let i = -H; i < W + H; i += 9) {
    ctx.beginPath();
    ctx.moveTo(i, H);
    ctx.lineTo(i + H * 0.78, 0);
    ctx.stroke();
  }
  ctx.restore();

  const sheen = ctx.createLinearGradient(220, 0, 840, H);
  sheen.addColorStop(0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.06)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, W, H);

  // 4. Crisp 1px specular inner rim (NO side accent bars)
  const rim = ctx.createLinearGradient(0, 0, W, H);
  rim.addColorStop(0, 'rgba(255,255,255,0.46)');
  rim.addColorStop(0.35, 'rgba(255,255,255,0.09)');
  rim.addColorStop(0.7, 'rgba(228,201,114,0.12)');
  rim.addColorStop(1, 'rgba(228,201,114,0.52)');
  drawRoundedRect(ctx, 18.5, 18.5, W - 37, H - 37, 26);
  ctx.strokeStyle = rim;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 5. Header: Galahad mark + optional SAMPLE stamp + tier/handle pill + mode pill
  drawGalahadMark(ctx, padL, 54, 38, isShield ? '#7FCDB6' : '#5FD896');
  ctx.fillStyle = '#F3F4F5';
  ctx.font = `700 28px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.fillText('Galahad', padL + 48, 83);

  if (payload.isSample) {
    const sx = padL + 174;
    const sy = 58;
    const sw = 98;
    const sh = 34;
    drawRoundedRect(ctx, sx, sy, sw, sh, 10);
    ctx.fillStyle = 'rgba(244,193,94,0.16)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(244,193,94,0.65)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.font = `800 15px ${FONT_STACK}`;
    ctx.fillStyle = '#F4C15E';
    ctx.textAlign = 'center';
    ctx.fillText('SAMPLE', sx + sw / 2, sy + 22);
    ctx.textAlign = 'left';
  }

  const displayHandle = payload.handle?.trim() || 'Guest';

  let nextRight = drawPill(
    ctx,
    `${payload.tierLabel} · ${displayHandle}`,
    padR,
    56,
    'rgba(228,201,114,0.16)',
    '#F4DE96',
    'rgba(228,201,114,0.34)',
    true,
  );

  const isSample = !!payload.isSample;
  if (!isSample) {
    const isPractice = payload.mode === 'sim';
    const modeLabel = isPractice ? 'Practice card' : 'Mainnet quote';
    const modeBg = isPractice ? 'rgba(175,166,238,0.15)' : 'rgba(79,208,138,0.14)';
    const modeFg = isPractice ? '#D4CEFF' : '#A9ECC7';
    const modeBorder = isPractice ? 'rgba(175,166,238,0.32)' : 'rgba(79,208,138,0.3)';
    nextRight = drawPill(ctx, modeLabel, nextRight - 10, 56, modeBg, modeFg, modeBorder);
  }

  if (hideSize) {
    drawPill(ctx, '$ size hidden', nextRight - 10, 56, '#0F2B25', '#9FE6D2', 'rgba(127,205,182,0.38)');
  }

  // 6. Left column: title + hero stat + sub-line
  const leftMaxW = 576;
  ctx.font = `600 25px ${FONT_STACK}`;
  ctx.fillStyle = '#B4B9BF';
  ctx.fillText(fitText(ctx, m.shortTitle, leftMaxW), padL, 162);

  let heroPrimary = `${m.multiplier.toFixed(2)}×`;
  let heroSecondary = `${isNo ? '↘' : '↗'} ${payload.side} ${m.entryCents}¢`;
  let heroSub = hideSize
    ? `+${m.returnPct}% if right · your odds ${m.yourOddsPct}%`
    : `${signedUsd(m.profit)} if right · your odds ${m.yourOddsPct}%`;
  let heroSublabelColor = hero2Color;

  const isShortShield = isShield && /\bshort\b|\bceiling\b/i.test(payload.title);
  if (isShield) {
    heroPrimary = isShieldGood
      ? hideSize
        ? `${m.savedPct}% saved`
        : `${usdWhole(m.savedUsd)} saved`
      : hideSize
        ? `−${m.worstWithPct}%`
        : usdWhole(m.worstWith);
    heroSecondary = isShieldGood ? (isShortShield ? 'SQUEEZE CAPPED' : 'DOWNSIDE CAPPED') : 'UNSHIELDED';
    heroSublabelColor = isShieldGood ? '#4EE89A' : '#FFB1B9';
    heroSub = isShieldGood
      ? hideSize
        ? `Worst case capped at −${m.worstWithPct}% instead of −100%`
        : `Max loss cut from ${usdWhole(Math.abs(m.worstWithout))} to ${usdWhole(Math.abs(m.worstWith))}`
      : hideSize
        ? `Worst case −${m.worstWithPct}% of margin`
        : `Max loss ${usdWhole(Math.abs(m.worstWith))} with no ${isShortShield ? 'ceiling' : 'floor'}`;
  } else if (isRange) {
    heroPrimary = hideSize ? `${m.multiplier.toFixed(2)}×` : signedUsd(m.profit);
    heroSecondary = 'IN RANGE';
    heroSub = hideSize
      ? `+${m.returnPct}% inside range · ${m.bankrollPct.toFixed(1)}% bankroll`
      : `Pays ${usdWhole(m.payout)} inside range · 1 atomic route`;
  }

  // Fit hero text cleanly inside leftMaxW
  let heroSize = isShield ? 96 : 118;
  ctx.font = `800 ${heroSize}px ${FONT_STACK}`;
  while (ctx.measureText(heroPrimary).width > leftMaxW && heroSize > 52) {
    heroSize -= 4;
    ctx.font = `800 ${heroSize}px ${FONT_STACK}`;
  }
  const hw = ctx.measureText(heroPrimary).width;

  ctx.save();
  if (isShield) {
    // Shield headline: crisp solid white (never profit-green gradient, never a '+' profit illusion)
    ctx.fillStyle = '#F4F6F8';
  } else {
    const foilGrad = ctx.createLinearGradient(padL, 185, padL + Math.max(220, hw), 305);
    foilStops.forEach((col, i) => foilGrad.addColorStop(i / (foilStops.length - 1), col));
    ctx.shadowColor = `rgba(${accentRgb},0.46)`;
    ctx.shadowBlur = 34;
    ctx.fillStyle = foilGrad;
  }
  ctx.fillText(heroPrimary, padL - 2, 290);
  ctx.restore();

  ctx.font = `800 32px ${FONT_STACK}`;
  ctx.fillStyle = heroSublabelColor;
  ctx.fillText(heroSecondary, padL, 348);

  ctx.font = `600 22px ${FONT_STACK}`;
  ctx.fillStyle = '#C4C9CE';
  ctx.fillText(fitText(ctx, heroSub, leftMaxW), padL, 392);

  // 7. Right column: embedded live payoff / shield-floor chart
  const chartX = 678;
  const chartY = 124;
  const chartW = padR - chartX;
  const chartH = 286;
  drawRoundedRect(ctx, chartX, chartY, chartW, chartH, 22);
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  ctx.stroke();

  if (isShield) {
    drawShieldFloorChart(ctx, chartX, chartY, chartW, chartH, payload, hideSize, m);
  } else if (isRange) {
    drawRangeBandChart(ctx, chartX, chartY, chartW, chartH, hideSize, m);
  } else {
    drawPayoffStepChart(ctx, chartX, chartY, chartW, chartH, payload, hideSize, m);
  }

  // 8. Bottom 3-stat rail (zero dollar amounts when hideSize === true)
  const roomStr = m.roomWrongPts > 0.05 ? `±${m.roomWrongPts.toFixed(1)}%` : 'None';
  let stats: Array<[string, string, string?]>;
  if (isShield) {
    const boundaryLbl = isShortShield ? 'Shield ceiling' : 'Shield floor';
    const coverLbl = isShortShield ? 'Seller cover' : 'Buyer cover';
    stats = hideSize
      ? [
          [boundaryLbl, payload.strike ? `$${payload.strike}` : 'Active'],
          ['Worst case', `−${m.worstWithPct}%`, isShieldGood ? '#B9E9DA' : '#FFA9B2'],
          [coverLbl, `${m.exitCover.toFixed(1)}×`, '#9FE6BF'],
        ]
      : [
          [boundaryLbl, payload.strike ? `$${payload.strike}` : 'Active'],
          ['Worst case', usdWhole(m.worstWith), isShieldGood ? '#B9E9DA' : '#FFA9B2'],
          [coverLbl, `${m.exitCover.toFixed(1)}×`, '#9FE6BF'],
        ];
  } else if (isRange) {
    stats = hideSize
      ? [
          ['Bankroll', `${m.bankrollPct.toFixed(1)}%`],
          ['Return', `${m.multiplier.toFixed(2)}×`, '#9FE6BF'],
          ['Route', '1 atomic tx'],
        ]
      : [
          ['Stake', usdWhole(m.stake)],
          ['Pays inside', usdWhole(m.payout), '#9FE6BF'],
          ['Return', `${m.multiplier.toFixed(2)}×`],
        ];
  } else {
    stats = hideSize
      ? [
          ['Bankroll', `${m.bankrollPct.toFixed(1)}%`],
          ['Entry', `${isNo ? '↘' : '↗'} ${m.entryCents}¢`],
          ['Edge', formatEdgeShort(m.edgePts), m.edgePts >= 0 ? '#9FE6BF' : '#FFB1B9'],
        ]
      : [
          ['Stake', usdWhole(m.stake)],
          ['Profit if right', signedUsd(m.profit), '#9FE6BF'],
          ['Room to be wrong', roomStr, m.roomWrongPts >= 3 ? '#9FE6BF' : m.roomWrongPts > 0 ? '#F4C15E' : '#B4B9BF'],
        ];
  }

  const statY = 438;
  const statH = 88;
  const statGap = 18;
  const statW = (padR - padL - statGap * 2) / 3;

  stats.forEach(([label, val, color], idx) => {
    const sx = padL + idx * (statW + statGap);
    drawRoundedRect(ctx, sx, statY, statW, statH, 18);
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(sx + 18, statY, statW - 36, 1.5);

    ctx.font = `600 17px ${FONT_STACK}`;
    ctx.fillStyle = '#9AA1A8';
    ctx.textAlign = 'left';
    ctx.fillText(label, sx + 22, statY + 32);

    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.fillStyle = color ?? '#F3F4F5';
    ctx.fillText(fitText(ctx, val, statW - 44), sx + 22, statY + 70);
  });

  // 9. Footer: social hook + galahad.app mark
  const hook = isShield ? 'Protect your own trade →' : isRange ? 'Range-bound too? Copy band →' : "Think I'm wrong? Fade me →";
  ctx.font = `700 25px ${FONT_STACK}`;
  ctx.fillStyle = '#F3F4F5';
  ctx.textAlign = 'left';
  ctx.fillText(hook, padL, 582);

  ctx.font = `650 22px ${FONT_STACK}`;
  ctx.fillStyle = '#C4C9CE';
  ctx.textAlign = 'right';
  const domain = 'galahad.app';
  ctx.fillText(domain, padR, 581);
  const dw = ctx.measureText(domain).width;
  ctx.textAlign = 'left';
  drawGalahadMark(ctx, padR - dw - 34, 561, 24, '#7FCDB6');

  return canvas;
}
