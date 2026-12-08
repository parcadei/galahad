import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { illustrativeCandles } from '../../data/demo';
import { fixed, lin, ticks, usd, useWidth } from '../../ui';
import { placeAxisTags, sUsd, stepStrikeByKey, useStrikeStepDrag, type DomainFrame, type StrikeDragFrames, type StrikeDragState } from './tradeUtils';

export interface PriceChartProps {
  side?: 'long' | 'short';
  end: number;
  entry: number;
  liq: number;
  floor: number;
  strikes: number[];
  shieldOn: boolean;
  worstWith: number;
  worstWithout: number;
  payout: number;
  onFloor: (v: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  tags: ReactNode;
  reservePx?: number;
}

type Candle = [number, number, number, number];
type ChartLayout = ReturnType<typeof computePriceChartLayout>;

const STAND_H = 40;
const STAND_GAP = 6;
const STAND_PLATE_H = STAND_H + 2;
const STAND_DROP = STAND_PLATE_H + 2 * STAND_GAP;
const CLOSE_H = 18;
const CLOSE_DROP = 21;
const NARROW_H = 38;
const NARROW_FLOOR_GAP = 10;
const STAND_SEARCH_DX = [0, 48, 96, 144, 200, 260, 340] as const;

/**
 * Floor-independent wipe-out pin rule + continuous domain framing:
 * Eliminates the mid-drag 45px pin-flip discontinuity and guarantees 54px headroom
 * so the opaque worst-case plate always sits cleanly clear of the floor/ceiling stroke.
 */
function computeRestDomain(
  side: 'long' | 'short',
  candLo: number,
  candHi: number,
  entry: number,
  liq: number,
  floor: number,
  shieldOn: boolean,
  pBot: number,
  pt: number,
): DomainFrame & { pinRule: boolean; liqPinned: boolean } {
  const isShort = side === 'short';
  const baseLo = Math.min(entry, candLo);
  const baseHi = Math.max(entry, candHi);
  const baseSpan = baseHi - baseLo || 1;
  // Floor-independent pinning prevents wipe-out axis break flips mid-drag.
  const pinRule = isShort ? liq > baseHi + baseSpan * 0.45 : liq < baseLo - baseSpan * 0.45;
  const cLo = Math.min(floor, entry, candLo);
  const cHi = Math.max(floor, entry, candHi);
  const lo0 = !isShort && pinRule ? cLo : Math.min(liq, cLo);
  const hi0 = isShort && pinRule ? cHi : Math.max(liq, cHi);
  const span = hi0 - lo0 || 1;
  const lo = lo0 - span * 0.06;
  const standOn = shieldOn ? floor : pinRule ? (isShort ? hi0 : lo) : liq;
  const plotH = Math.max(60, pBot - pt);
  const headroomPx = Math.min(54, Math.round(plotH * 0.34));
  const kk = headroomPx / plotH;
  const hi = Math.max(hi0 + span * 0.06, (standOn - kk * lo) / (1 - kk));
  const y = lin(lo, hi, pBot, pt);
  const liqPinned = pinRule && (isShort ? liq > hi : liq < lo);
  return { lo, hi, pinRule, liqPinned, fy: y(floor) };
}

function computePriceChartLayout(params: {
  side: 'long' | 'short';
  W: number;
  vw: number;
  vh: number;
  reservePx: number;
  candles: Candle[];
  end: number;
  entry: number;
  liq: number;
  floor: number;
  shieldOn: boolean;
  dragDomain?: { lo: number; hi: number } | null;
  dragTravelPx?: number;
}) {
  const { side, W, vw, vh, reservePx, candles, end, entry, liq, floor, shieldOn, dragDomain, dragTravelPx = 0 } = params;
  const isShort = side === 'short';
  const mobile = vw <= 760;
  const tiny = W < 560;
  const n = candles.length;
  // Lock mobile SVG height to 186px (+ 34px single-row legend = 220px locked .pchart, Scrawl #10).
  // On desktop, scale chart height to fit the full Trade desk cleanly inside one viewport.
  const H = mobile ? 186 : tiny ? 250 : Math.max(250, Math.min(440, Math.round(vh - 615 - reservePx)));
  const pl = 6;
  const pr = tiny ? 68 : 72;
  const pt = mobile ? 10 : 12;
  const pb = mobile ? 20 : 24;
  // A short right offset after the last candle; the axis pills own the 72px column, so the candles span ~88% of the width.
  const room = tiny ? 16 : 20;
  const volH = Math.round((H - pt - pb) * (mobile ? 0.16 : 0.18));
  const pBot = H - pb - volH - (mobile ? 8 : 10);

  const candLo = Math.min(...candles.map((c) => c[2]));
  const candHi = Math.max(...candles.map((c) => c[1]));
  const rest = computeRestDomain(side, candLo, candHi, entry, liq, floor, shieldOn, pBot, pt);
  const lo = dragDomain ? dragDomain.lo : rest.lo;
  const hi = dragDomain ? dragDomain.hi : rest.hi;
  // Unified floor-independent pin predicate in both rest and drag — zero flips on drag start or release.
  const liqPinned = rest.pinRule && (isShort ? liq > hi : liq < lo);

  const y = lin(lo, hi, pBot, pt);
  const cw = (W - pl - pr - room) / n;
  const x = (i: number) => pl + cw * i + cw / 2;
  const bw = Math.max(2, cw * 0.64);
  const fy = y(floor);
  const ly = liqPinned ? (isShort ? pt + 2 : pBot - 2) : y(liq);
  const ey = y(entry);
  const ny = y(end);
  const lx = W - pr - 8;

  const rawTicks = ticks(lo, hi, 5);
  const step = rawTicks.length > 1 ? rawTicks[1] - rawTicks[0] : 1;
  const dp = step < 1 ? 2 : 0;
  // Axis tags never overlap at rest; once actively dragging > 18px, blend the dragged pill cleanly onto fy so crossing now/liq never snaps it 24px off-cursor.
  const restTagsY = placeAxisTags([
    { k: 'now', y: ny },
    { k: 'floor', y: fy },
    { k: 'liq', y: ly },
  ]);
  const dragBlend = dragDomain ? Math.min(1, dragTravelPx / 18) : 0;
  let rawTagsY = restTagsY;
  if (dragBlend > 0) {
    const pinnedFloorTag = Math.max(pt + 11, Math.min(pBot - 11, fy));
    const floorTagY = restTagsY.floor + (pinnedFloorTag - restTagsY.floor) * dragBlend;
    const dodge = (rawY: number) => {
      if (Math.abs(rawY - floorTagY) >= 24) return rawY;
      return rawY <= floorTagY ? Math.max(pt + 11, floorTagY - 24) : Math.min(H - 12, floorTagY + 24);
    };
    const nowY = restTagsY.now + (dodge(ny) - restTagsY.now) * dragBlend;
    let liqY = restTagsY.liq + (dodge(ly) - restTagsY.liq) * dragBlend;
    if (Math.abs(liqY - nowY) < 22) {
      liqY = liqY >= nowY ? Math.min(H - 12, nowY + 22) : Math.max(pt + 11, nowY - 22);
    }
    rawTagsY = { now: nowY, floor: floorTagY, liq: liqY };
  }

  let tagsY = rawTagsY;
  let axisBreakY: number | null = null;
  if (liqPinned && !isShort) {
    const aboveLiqY = Math.max(rawTagsY.now, rawTagsY.floor);
    tagsY = { ...rawTagsY, liq: Math.min(H - 12, Math.max(rawTagsY.liq, aboveLiqY + 36)) };
    axisBreakY =
      tagsY.liq - aboveLiqY >= 30
        ? tagsY.liq - aboveLiqY <= 48
          ? (aboveLiqY + tagsY.liq) / 2
          : tagsY.liq - 20
        : null;
  } else if (liqPinned && isShort) {
    const belowLiqY = Math.min(rawTagsY.now, rawTagsY.floor);
    tagsY = { ...rawTagsY, liq: Math.max(pt + 11, Math.min(rawTagsY.liq, belowLiqY - 36)) };
    axisBreakY =
      belowLiqY - tagsY.liq >= 30
        ? belowLiqY - tagsY.liq <= 48
          ? (tagsY.liq + belowLiqY) / 2
          : tagsY.liq + 20
        : null;
  }
  const grid = rawTicks.filter(
    (v) =>
      y(v) > pt + 6 &&
      y(v) < pBot - 4 &&
      Object.values(tagsY).every((t) => Math.abs(y(v) - t) > 16) &&
      (axisBreakY === null || Math.abs(y(v) - axisBreakY) > 14),
  );
  const vols = candles.map(([o, h, l, c]) => h - l + Math.abs(c - o) * 1.5);
  const vmax = Math.max(...vols, 1e-9);
  // True when no candle (wick or body) crosses the box [x0, x1] x [y0, y1].
  const clear = (x0: number, x1: number, y0: number, y1: number) =>
    candles.every(([, h, l], i) => x(i) + bw / 2 < x0 || x(i) - bw / 2 > x1 || y(h) > y1 || y(l) < y0);

  return { w: W, narrow: W < 480, tiny, n, H, pl, pr, pt, pb, volH, pBot, candLo, candHi, lo, hi, liqPinned, axisBreakY, y, x, bw, fy, ly, ey, ny, lx, dp, tagsY, grid, vols, vmax, clear };
}

/**
 * Vertical shift for a right-aligned label of width w and height h standing on line yy: 0 keeps it above the line,
 * `below` drops it under the line, null means both sides cross a candle (the label then gets a backing plate).
 */
function labelShift(L: ChartLayout, yy: number, w: number, h: number, below: number, avoid: readonly [number, number] | null = null) {
  const free = (y0: number, y1: number) => y1 < L.pBot && L.clear(L.lx - w, L.lx, y0, y1) && (!avoid || y1 < avoid[0] || y0 > avoid[1]);
  if (free(yy - h, yy - 2)) return 0;
  if (free(yy + below - h, yy + below - 2)) return below;
  return null;
}

function AxisTag({ W, pr, yy, text, fill, ink, dashed, shift = 0, opacity }: { W: number; pr: number; yy: number; text: string; fill: string; ink: string; dashed?: boolean; shift?: number; opacity?: number }) {
  return (
    <g style={opacity !== undefined ? { opacity, transition: 'opacity 120ms var(--ease)' } : undefined}>
      <rect x={W - pr + 4} y={yy - 11} width={pr - 8} height={22} rx={11} fill={fill} stroke={dashed ? 'var(--ink-3)' : 'none'} strokeDasharray={dashed ? '3 3' : undefined} />
      <text x={W - pr + 4 + (pr - 8) / 2 + shift} y={yy + 4} textAnchor="middle" style={{ fill: ink, fontWeight: 700, fontSize: text.length > 7 ? 11 : 12 }}>
        {text}
      </text>
    </g>
  );
}

/** Opaque backing plate behind chart labels so candles never ghost or smudge through text. */
function LabelPlate({ x, y, w, h, rx = 7 }: { x: number; y: number; w: number; h: number; rx?: number }) {
  return <rect className="pc-label-plate" x={x} y={y} width={w} height={h} rx={rx} opacity={1} />;
}

/** Rough caption width for collision checks (Inter 11.5px). */
const captionW = (t: string) => t.length * 6.2;

type RectBox = { x0: number; x1: number; y0: number; y1: number };
type DesktopStandPlacement =
  | { kind: 'line'; lx: number; yy: number }
  | { kind: 'topleft'; x: number; y: number; w: number; h: number };

/**
 * Place the desktop worst-case label without covering candles or the 2px floor/ceiling stroke:
 * exact plate bounds are [yy - STAND_GAP - STAND_PLATE_H, yy - STAND_GAP] above the line
 * and [yy + STAND_GAP, yy + STAND_GAP + STAND_PLATE_H] below — guaranteed 6px stroke clearance.
 */
function placeDesktopStand(
  L: ChartLayout,
  yy: number,
  standW: number,
  closeBox: RectBox | null,
  isDragging: boolean,
): DesktopStandPlacement {
  // During active drag, keep the callout locked right above/below the dragged line on the right edge (0 horizontal hopping).
  if (isDragging) {
    const aboveTop = yy - STAND_GAP - STAND_PLATE_H;
    if (aboveTop >= L.pt) return { kind: 'line', lx: L.lx, yy };
    return { kind: 'line', lx: L.lx, yy: yy + STAND_DROP };
  }

  const hOverlapsClose = (x0: number, x1: number) =>
    closeBox !== null && !(x1 < closeBox.x0 - 4 || x0 > closeBox.x1 + 4);
  const clearOfEntry = (y0: number, y1: number) => L.ey < y0 - 6 || L.ey > y1 + 6;
  const clearOfLine = (y0: number, y1: number) => yy < y0 - 4 || yy > y1 + 4;
  const slotClear = (x0: number, x1: number, y0: number, y1: number) =>
    y0 >= L.pt &&
    y1 <= L.pBot - 2 &&
    clearOfEntry(y0, y1) &&
    clearOfLine(y0, y1) &&
    L.clear(x0 - 8, x1 + 8, y0 - 3, y1 + 3) &&
    (!hOverlapsClose(x0, x1) || y1 < closeBox!.y0 - 2 || y0 > closeBox!.y1 + 2);

  for (const dx of STAND_SEARCH_DX) {
    const candLx = L.lx - dx;
    const x0 = candLx - (standW + 16);
    if (x0 < L.pl + 8) break;
    const aboveY0 = yy - STAND_GAP - STAND_PLATE_H;
    const aboveY1 = yy - STAND_GAP;
    if (slotClear(x0, candLx, aboveY0, aboveY1)) {
      return { kind: 'line', lx: candLx, yy };
    }
    const belowY0 = yy + STAND_GAP;
    const belowY1 = yy + STAND_GAP + STAND_PLATE_H;
    if (slotClear(x0, candLx, belowY0, belowY1)) {
      return { kind: 'line', lx: candLx, yy: yy + STAND_DROP };
    }
    const belowEntryY0 = Math.max(belowY0, L.ey + STAND_GAP);
    const belowEntryY1 = belowEntryY0 + STAND_PLATE_H;
    if (slotClear(x0, candLx, belowEntryY0, belowEntryY1)) {
      return { kind: 'line', lx: candLx, yy: belowEntryY1 + STAND_GAP };
    }
  }

  const boxW = standW + 16;
  const boxH = STAND_PLATE_H;
  const x = L.pl + 8;
  const topY = L.pt + 6;
  const clearTop = (y0: number) => clearOfLine(y0, y0 + boxH) && clearOfEntry(y0, y0 + boxH);
  const y = clearTop(topY)
    ? topY
    : Math.min(L.pBot - boxH - 4, Math.max(yy, L.ey) + STAND_GAP + 2);
  return { kind: 'topleft', x, y, w: boxW, h: boxH };
}

/**
 * Place the on-scale wipe-out caption while strictly respecting a [floorY - 12, floorY + 12] keep-out zone
 * around the green floor line so the floor line never slices through caption text.
 */
function placeCloseCaption(L: ChartLayout, floorY: number, closeW: number) {
  const keepOut: readonly [number, number] = [floorY - 12, floorY + 12];
  const shift = labelShift(L, L.ly, closeW, CLOSE_H, CLOSE_DROP, keepOut);
  if (shift !== null) return { y: L.ly + shift, needsPlate: false };

  const yBelow = Math.max(L.ly + CLOSE_DROP, floorY + 12 + CLOSE_H);
  const yAbove = Math.min(L.ly, floorY - 10);
  const belowFits = yBelow - 2 < L.pBot;
  const aboveFits = yAbove - CLOSE_H >= L.pt;
  const y = L.ly >= floorY ? (belowFits ? yBelow : aboveFits ? yAbove : yBelow) : aboveFits ? yAbove : belowFits ? yBelow : yAbove;
  const needsPlate = !L.clear(L.lx - closeW, L.lx, y - CLOSE_H, y - 2);
  return { y, needsPlate };
}

/** Two-line boxed label standing cleanly clear of candles and 6px clear of entry/floor/ceiling strokes. */
function StandLabel({ lx, yy, caption, value, tone, tiny }: { lx: number; yy: number; caption: string; value: string; tone: string; tiny: boolean }) {
  const plateW = Math.max(captionW(caption), value.length * (tiny ? 9.4 : 10.6)) + 16;
  const x = lx - plateW;
  const y = yy - STAND_GAP - STAND_PLATE_H;
  return (
    <g className="pc-stand pc-stand-callout">
      <LabelPlate x={x} y={y} w={plateW} h={STAND_PLATE_H} rx={8} />
      <text x={lx - 8} y={y + 16} textAnchor="end" style={{ fill: 'var(--ink-2)', fontSize: 11.5, fontWeight: 500 }}>
        {caption}
      </text>
      <text x={lx - 8} y={y + 35} textAnchor="end" style={{ fill: tone, fontSize: tiny ? 15 : 17, fontWeight: 660, letterSpacing: '-0.02em' }}>
        {value}
      </text>
    </g>
  );
}

/** Opaque top-left worst-case callout when the floor line is crowded by candles near "Now". */
function DesktopStandCallout({ x, y, w, h, caption, value, tone, tiny }: { x: number; y: number; w: number; h: number; caption: string; value: string; tone: string; tiny: boolean }) {
  return (
    <g className="pc-stand pc-stand-callout">
      <LabelPlate x={x} y={y} w={w} h={h} rx={8} />
      <text x={x + 8} y={y + 15} textAnchor="start" style={{ fill: 'var(--ink-2)', fontSize: 11.5, fontWeight: 500 }}>
        {caption}
      </text>
      <text x={x + 8} y={y + 35} textAnchor="start" style={{ fill: tone, fontSize: tiny ? 15 : 17, fontWeight: 660, letterSpacing: '-0.02em' }}>
        {value}
      </text>
    </g>
  );
}

/** Compute vertical y for NarrowStandBadge with >= 10px clearance from the reference line (never resting on floorY). */
function placeNarrowStandY(pt: number, pBot: number, refY: number): number {
  const defaultY = pt + 2;
  if (refY - (defaultY + NARROW_H) >= NARROW_FLOOR_GAP) return defaultY;
  const liftedY = refY - NARROW_FLOOR_GAP - NARROW_H;
  if (liftedY >= 3) return liftedY;
  const belowY = refY + NARROW_FLOOR_GAP;
  if (belowY + NARROW_H <= pBot - 2) return belowY;
  return refY > (pt + pBot) / 2
    ? Math.max(2, refY - 8 - NARROW_H)
    : Math.min(pBot - NARROW_H - 2, refY + 8);
}

/** Compact opaque worst-case callout plate for narrow/mobile charts with guaranteed clearance from the floor line. */
function NarrowStandBadge({ pl, pt, pBot, refY, caption, value, tone, w }: { pl: number; pt: number; pBot: number; refY: number; caption: string; value: string; tone: string; w: number }) {
  const x = pl + 4;
  const y = placeNarrowStandY(pt, pBot, refY);
  return (
    <g className="pc-stand pc-stand-narrow">
      <LabelPlate x={x} y={y} w={w + 16} h={NARROW_H} rx={8} />
      <text x={x + 8} y={y + 14} textAnchor="start" style={{ fill: 'var(--ink-2)', fontSize: 11, fontWeight: 500 }}>
        {caption}
      </text>
      <text x={x + 8} y={y + 31} textAnchor="start" style={{ fill: tone, fontSize: 15, fontWeight: 660, letterSpacing: '-0.02em' }}>
        {value}
      </text>
    </g>
  );
}

function PriceChartCandles({
  side,
  W,
  L,
  candles,
  floorY,
  outsideLiq,
}: {
  side: 'long' | 'short';
  W: number;
  L: ChartLayout;
  candles: Candle[];
  floorY: number;
  outsideLiq: boolean;
}) {
  const isShort = side === 'short';
  const floorStroke = outsideLiq ? '#f4c15e' : '#01e164';
  const floorGrad = isShort
    ? outsideLiq
      ? 'url(#ceiling-above-warn)'
      : 'url(#ceiling-above)'
    : outsideLiq
      ? 'url(#floor-below-warn)'
      : 'url(#floor-below)';
  const shadeY = isShort ? L.pt : floorY;
  const shadeH = isShort ? Math.max(0, floorY - L.pt) : Math.max(0, L.pBot - floorY);
  return (
    <>
      {L.grid.map((v) => (
        <g key={v}>
          <line className="grid" x1={L.pl} x2={W - L.pr} y1={L.y(v)} y2={L.y(v)} strokeDasharray="2 4" />
          <text x={W - L.pr + 10} y={L.y(v) + 4}>
            ${fixed(v, L.dp)}
          </text>
        </g>
      ))}

      {/* the shield light, drawn first so candles sit in it (below floor for Long, above ceiling for Short) */}
      <g className="pc-floor">
        <rect x={L.pl} y={shadeY} width={W - L.pl - L.pr} height={shadeH} fill={floorGrad} />
        <line x1={L.pl} x2={W - L.pr} y1={floorY} y2={floorY} stroke={floorStroke} strokeWidth={6} opacity={0.5} filter="url(#floor-glow)" />
        <line x1={L.pl} x2={W - L.pr} y1={floorY} y2={floorY} stroke={floorStroke} strokeWidth={2} />
      </g>
      <line className="pc-floor-off" x1={L.pl} x2={W - L.pr} y1={floorY} y2={floorY} stroke="var(--ink-3)" strokeWidth={1.5} strokeDasharray="2 4" />

      {/* volume along the bottom 18% — grounded bars */}
      {candles.map(([o, , , c], i) => {
        const h = Math.max(1.5, (L.vols[i] / L.vmax) * L.volH);
        return <rect key={`v${i}`} className="pc-vol" data-up={c >= o || undefined} x={L.x(i) - L.bw / 2} y={L.H - L.pb - h} width={L.bw} height={h} rx={Math.min(2, L.bw / 2)} />;
      })}

      {/* candles: solid bodies, clean wicks */}
      {candles.map(([o, h, l, c], i) => {
        const col = c >= o ? 'var(--candle-up)' : 'var(--candle-dn)';
        const t = L.y(Math.max(o, c));
        const b = L.y(Math.min(o, c));
        return (
          <g key={i}>
            <line x1={L.x(i)} x2={L.x(i)} y1={L.y(h)} y2={L.y(l)} stroke={col} strokeWidth={1.2} />
            <rect x={L.x(i) - L.bw / 2} y={t} width={L.bw} height={Math.max(1.5, b - t)} rx={1.5} fill={col} />
          </g>
        );
      })}
    </>
  );
}

function PriceChartAnnotations({
  side,
  W,
  L,
  end,
  liq,
  floor,
  fk,
  strikes,
  shieldOn,
  worstWith,
  worstWithout,
  drag,
  onPointerDown,
  onKeyDown,
}: {
  side: 'long' | 'short';
  W: number;
  L: ChartLayout;
  end: number;
  liq: number;
  floor: number;
  fk: string;
  strikes: number[];
  shieldOn: boolean;
  worstWith: number;
  worstWithout: number;
  drag: StrikeDragState | null;
  onPointerDown: (e: ReactPointerEvent<SVGGElement>) => void;
  onKeyDown: (e: KeyboardEvent<SVGGElement>) => void;
}) {
  const isShort = side === 'short';
  const floorY = L.fy;
  const tagY = L.tagsY.floor;
  const liveFloor = drag ? drag.price : floor;
  const outsideLiq = shieldOn && (isShort ? liveFloor > liq : liveFloor < liq);
  const activelyDragging = !!drag && !drag.settling;
  const nearStrike = drag ? Math.abs(drag.price - drag.activeStrike) < 0.15 : true;
  const pillText = drag && !nearStrike ? `$${fixed(drag.price, 1)}` : fk;
  const liqText = `${L.liqPinned ? (isShort ? '↑ ' : '↓ ') : ''}$${fixed(liq)}`;
  const outsidePhrase = isShort ? 'above wipe-out' : 'below wipe-out';
  const standProps = shieldOn
    ? {
        yy: floorY,
        caption: activelyDragging
          ? outsideLiq
            ? L.narrow
              ? `${outsidePhrase} · ${fk}`
              : `${outsidePhrase} · snaps to ${fk}`
            : `snaps to ${fk} pool`
          : outsideLiq
            ? L.narrow
              ? `worst case · ${outsidePhrase}`
              : `your worst case · ${outsidePhrase}`
            : 'your worst case',
        value: sUsd(worstWith),
        tone: outsideLiq ? 'var(--watch)' : 'var(--ink)',
      }
    : { yy: L.ly, caption: 'if wiped out', value: sUsd(worstWithout), tone: 'var(--down)' };
  const pillFill = !shieldOn ? 'var(--raise-2)' : outsideLiq ? '#f4c15e' : '#01e164';
  const pillInk = !shieldOn ? 'var(--ink)' : outsideLiq ? '#231700' : '#00230f';
  const gripStroke = !shieldOn ? 'var(--ink-2)' : outsideLiq ? '#231700' : '#00230f';
  // When wipe-out is pinned off-scale, the right-axis ↓/↑ pill + ≈ break label it — never draw a caption over the shield line.
  const showCloseCaption = shieldOn && !L.liqPinned;
  const closeLabel = L.tiny ? 'Wipe-out' : 'Wipe-out price';
  const closeW = captionW(closeLabel);
  const closePlacement = showCloseCaption ? placeCloseCaption(L, floorY, closeW) : null;
  const closeY = closePlacement ? closePlacement.y : L.ly;
  const closeBox: RectBox | null = closePlacement
    ? { x0: L.lx - closeW - 6, x1: L.lx + 4, y0: closePlacement.y - CLOSE_H - 3, y1: closePlacement.y + 1 }
    : null;
  const standW = Math.max(captionW(standProps.caption), standProps.value.length * 9.8);
  const desktopStand = L.narrow ? null : placeDesktopStand(L, standProps.yy, standW, closeBox, activelyDragging);
  const axisCx = W - L.pr + 4 + (L.pr - 8) / 2;
  const breakY = L.axisBreakY;

  return (
    <>
      <line x1={L.pl} x2={W - L.pr} y1={L.ly} y2={L.ly} stroke={shieldOn ? 'var(--ink-3)' : 'var(--danger)'} strokeWidth={shieldOn ? 1 : 2} strokeDasharray={shieldOn ? '5 5' : undefined} />
      <line x1={L.pl} x2={W - L.pr} y1={L.ey} y2={L.ey} stroke="var(--ink)" strokeOpacity={0.55} strokeDasharray="1 3" />

      {activelyDragging && (
        <g className="pc-detents" aria-hidden="true">
          {strikes.map((strike) => {
            const dy = L.y(strike);
            if (dy <= L.pt + 4 || dy >= L.pBot - 4) return null;
            const active = strike === drag.activeStrike;
            const nearGrid = L.grid.some((gv) => Math.abs(L.y(gv) - dy) < 14);
            const clearOfCandles = L.clear(W - L.pr - 48, W - L.pr - 14, dy - 7, dy + 7);
            const clearOfStand =
              L.narrow ||
              !desktopStand ||
              desktopStand.kind === 'topleft' ||
              desktopStand.lx < W - L.pr - 72 ||
              Math.abs(dy - desktopStand.yy) > 22;
            const clearOfLabels =
              !nearGrid &&
              clearOfCandles &&
              Math.abs(dy - floorY) > 14 &&
              clearOfStand &&
              (!showCloseCaption || Math.abs(dy - closeY) > 16);
            return (
              <g key={strike}>
                <line
                  x1={W - L.pr - 14}
                  x2={W - L.pr}
                  y1={dy}
                  y2={dy}
                  stroke={active ? (outsideLiq ? '#f4c15e' : '#01e164') : 'var(--ink-3)'}
                  strokeWidth={active ? 2 : 1}
                  opacity={active ? 0.95 : 0.45}
                />
                {!active && clearOfLabels && (
                  <text x={W - L.pr - 18} y={dy + 4} textAnchor="end" style={{ fill: 'var(--ink-3)', fontSize: 10.5 }}>
                    ${fixed(strike, strike % 1 ? 1 : 0)}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      )}

      {L.narrow ? (
        <NarrowStandBadge pl={L.pl} pt={L.pt} pBot={L.pBot} refY={standProps.yy} caption={standProps.caption} value={standProps.value} tone={standProps.tone} w={standW} />
      ) : desktopStand?.kind === 'topleft' ? (
        <DesktopStandCallout
          x={desktopStand.x}
          y={desktopStand.y}
          w={desktopStand.w}
          h={desktopStand.h}
          caption={standProps.caption}
          value={standProps.value}
          tone={standProps.tone}
          tiny={L.tiny}
        />
      ) : desktopStand ? (
        <StandLabel lx={desktopStand.lx} tiny={L.tiny} {...standProps} yy={desktopStand.yy} />
      ) : null}
      {closePlacement && closePlacement.needsPlate && <LabelPlate x={L.lx - closeW - 6} y={closeY - CLOSE_H - 3} w={closeW + 10} h={CLOSE_H + 4} rx={6} />}
      {closePlacement && (
        <text x={L.lx} y={closeY - 7} textAnchor="end" style={{ fill: 'var(--ink-2)', fontSize: 11.5 }}>
          {closeLabel}
        </text>
      )}

      <AxisTag
        W={W}
        pr={L.pr}
        yy={L.tagsY.now}
        text={`$${fixed(end)}`}
        fill="var(--ink)"
        ink="var(--g-top)"
        opacity={activelyDragging && drag.travelPx >= 12 ? Math.min(1, Math.abs(L.ny - floorY) / 24) : 1}
      />
      {breakY !== null && (
        <g className="pc-axis-break" aria-hidden="true">
          <line x1={W - L.pr + 8} x2={axisCx - 8} y1={breakY} y2={breakY} stroke="var(--line-2)" strokeWidth={1} />
          <text x={axisCx} y={breakY} textAnchor="middle" dominantBaseline="central" style={{ fill: 'var(--ink-3)', fontSize: 12.5, fontWeight: 600 }}>
            ≈
          </text>
          <line x1={axisCx + 8} x2={W - 8} y1={breakY} y2={breakY} stroke="var(--line-2)" strokeWidth={1} />
        </g>
      )}
      <AxisTag
        W={W}
        pr={L.pr}
        yy={L.tagsY.liq}
        text={liqText}
        fill={shieldOn ? 'var(--panel)' : 'var(--danger)'}
        ink={shieldOn ? 'var(--ink-2)' : '#1a0603'}
        dashed={shieldOn}
        opacity={activelyDragging && drag.travelPx >= 12 ? Math.min(1, Math.abs(L.ly - floorY) / 24) : 1}
      />

      <g
        className="pc-handle"
        tabIndex={0}
        role="slider"
        aria-label={isShort ? 'Squeeze Shield ceiling' : 'Crash Shield floor'}
        aria-valuemin={strikes[0]}
        aria-valuemax={strikes[strikes.length - 1]}
        aria-valuenow={floor}
        aria-valuetext={`$${fixed(floor)}`}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      >
        <title>Drag smoothly up or down — chart grows live to listed $PREDICT strikes</title>
        <rect className="hit" x={L.pl} y={Math.min(floorY, tagY) - 11} width={W - L.pl} height={Math.abs(floorY - tagY) + 22} fill="transparent" />
        <rect className="pc-focus-ring" x={W - L.pr + 2} y={tagY - 13} width={L.pr - 4} height={26} rx={13} fill="none" />
        <AxisTag W={W} pr={L.pr} yy={tagY} text={pillText} fill={pillFill} ink={pillInk} shift={5} />
        <g className="pc-grip" stroke={gripStroke} strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
          {[-3.5, 0, 3.5].map((d) => (
            <line key={d} x1={W - L.pr + 10} x2={W - L.pr + 16} y1={tagY + d} y2={tagY + d} />
          ))}
        </g>
      </g>
    </>
  );
}

/** Price chart: solid candles, volume, the glowing draggable Shield floor/ceiling; line labels stay clear of strokes. */
export function PriceChart({
  side = 'long',
  end,
  entry,
  liq,
  floor,
  strikes,
  shieldOn,
  worstWith,
  worstWithout,
  payout,
  onFloor,
  onDraggingChange,
  tags,
  reservePx = 0,
}: PriceChartProps) {
  const isShort = side === 'short';
  const [wrap, W] = useWidth<HTMLDivElement>(900);
  const [vp, setVp] = useState(() => (typeof window === 'undefined' ? { w: 1280, h: 900 } : { w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const n = W < 560 ? 28 : 48;
  const endKey = Math.round(end * 100);
  const candles = useMemo(() => illustrativeCandles(17, endKey / 100, n), [endKey, n]);
  // Keep latest rest-domain frames in a ref so useStrikeStepDrag snapshots exact grow bounds on pointerdown.
  const framesRef = useRef<StrikeDragFrames>({
    plotH: 180,
    pBot: 192,
    now: { lo: 54, hi: 62, fy: 180 },
    top: { lo: 58, hi: 73, fy: 50 },
    bot: { lo: 49, hi: 62, fy: 180 },
  });
  const restAtStrikeRef = useRef<(strike: number) => DomainFrame>(() => framesRef.current.now);
  const floorDrag = useStrikeStepDrag(
    strikes,
    floor,
    () => framesRef.current,
    onFloor,
    (strike) => restAtStrikeRef.current(strike),
  );
  const isDragging = !!floorDrag.drag && !floorDrag.drag.settling;
  const isBusyDrag = !!floorDrag.drag;
  useEffect(() => {
    onDraggingChange?.(isBusyDrag);
  }, [isBusyDrag, onDraggingChange]);
  const liveFloor = floorDrag.drag ? floorDrag.drag.price : floor;
  const outsideLiq = shieldOn && (isShort ? liveFloor > liq : liveFloor < liq);
  const L = computePriceChartLayout({
    side,
    W,
    vw: vp.w,
    vh: vp.h,
    reservePx,
    candles,
    end,
    entry,
    liq,
    floor: liveFloor,
    shieldOn,
    dragDomain: floorDrag.drag ? { lo: floorDrag.drag.lo, hi: floorDrag.drag.hi } : null,
    dragTravelPx: floorDrag.drag ? floorDrag.drag.travelPx : 0,
  });
  const sMin = strikes[0] ?? floor;
  const sMax = strikes[strikes.length - 1] ?? floor;
  restAtStrikeRef.current = (strike: number) =>
    computeRestDomain(side, L.candLo, L.candHi, entry, liq, strike, shieldOn, L.pBot, L.pt);
  framesRef.current = {
    plotH: L.pBot - L.pt,
    pBot: L.pBot,
    now: computeRestDomain(side, L.candLo, L.candHi, entry, liq, floor, shieldOn, L.pBot, L.pt),
    top: computeRestDomain(side, L.candLo, L.candHi, entry, liq, sMax, shieldOn, L.pBot, L.pt),
    bot: computeRestDomain(side, L.candLo, L.candHi, entry, liq, sMin, shieldOn, L.pBot, L.pt),
  };
  const fk = `$${fixed(floor, floor % 1 ? 1 : 0)}`;
  const onKey = stepStrikeByKey(strikes, floor, onFloor);
  const chartAria = `SOL-PERP illustrative candles and volume ending at the live mark $${fixed(end)}. Your entry $${fixed(entry)}. ${isShort ? 'Squeeze Shield ceiling' : 'Crash Shield floor'} at ${fk}${shieldOn ? ', on' : ', off'}. Wipe-out price at $${fixed(liq)}${L.liqPinned ? (isShort ? ', above the visible range' : ', below the visible range') : ''}. Worst case ${sUsd(shieldOn ? worstWith : worstWithout)}.`;

  return (
    <div ref={wrap} className="pchart" data-on={shieldOn ? '' : undefined} data-below-liq={outsideLiq ? '' : undefined} data-dragging={isDragging ? '' : undefined}>
      <svg ref={svgRef} className="chart" width={W} height={L.H} role="img" aria-label={chartAria}>
        <defs>
          <linearGradient id="floor-below" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#01e164" stopOpacity=".22" />
            <stop offset=".22" stopColor="#01e164" stopOpacity=".08" />
            <stop offset="1" stopColor="#01e164" stopOpacity=".015" />
          </linearGradient>
          <linearGradient id="floor-below-warn" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f4c15e" stopOpacity=".22" />
            <stop offset=".24" stopColor="#f4c15e" stopOpacity=".08" />
            <stop offset="1" stopColor="#f4c15e" stopOpacity=".015" />
          </linearGradient>
          <linearGradient id="ceiling-above" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor="#01e164" stopOpacity=".22" />
            <stop offset=".22" stopColor="#01e164" stopOpacity=".08" />
            <stop offset="1" stopColor="#01e164" stopOpacity=".015" />
          </linearGradient>
          <linearGradient id="ceiling-above-warn" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor="#f4c15e" stopOpacity=".22" />
            <stop offset=".24" stopColor="#f4c15e" stopOpacity=".08" />
            <stop offset="1" stopColor="#f4c15e" stopOpacity=".015" />
          </linearGradient>
          <filter id="floor-glow" x="-10%" y="-400%" width="120%" height="900%">
            <feGaussianBlur stdDeviation="3" />
          </filter>
        </defs>
        <PriceChartCandles side={side} W={W} L={L} candles={candles} floorY={L.fy} outsideLiq={outsideLiq} />
        <PriceChartAnnotations
          side={side}
          W={W}
          L={L}
          end={end}
          liq={liq}
          floor={floor}
          fk={fk}
          strikes={strikes}
          shieldOn={shieldOn}
          worstWith={worstWith}
          worstWithout={worstWithout}
          drag={floorDrag.drag}
          onPointerDown={floorDrag.onPointerDown}
          onKeyDown={onKey}
        />
        <text x={L.x(0)} y={L.H - 6} textAnchor="start">
          {L.n / 2} h ago
        </text>
        <text x={L.x(L.n / 2)} y={L.H - 6} textAnchor="middle">
          {L.n / 4} h ago
        </text>
        <text x={L.x(L.n - 1)} y={L.H - 6} textAnchor="middle">
          Now
        </text>
      </svg>
      <div className="pc-keys">
        <span className="k">
          <i style={{ borderColor: !shieldOn ? 'var(--ink-3)' : outsideLiq ? 'var(--watch)' : '#01e164' }} />
          <span title={`Pays +${usd(payout, 0)} if SOL settles ${isShort ? 'above' : 'below'} ${fk}`}>
            {isShort ? 'Shield ceiling' : 'Shield floor'}
            {shieldOn ? '' : ' · off'}
          </span>
        </span>
        <span className="k">
          <i style={{ borderTopStyle: 'dotted', borderColor: 'var(--ink)' }} />
          Entry
        </span>
        <span className="sp" />
        {tags}
      </div>
    </div>
  );
}
