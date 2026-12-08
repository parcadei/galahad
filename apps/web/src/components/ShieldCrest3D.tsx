import { useEffect, useRef, type RefObject } from 'react';

export const CREST_SIZE_DESKTOP = 116;
export const CREST_SIZE_MOBILE = 68;

export interface ShieldCrest3DProps {
  /** CSS width in px (height scales to ~1.08× to frame the Arthurian heater shield cleanly). */
  size?: number;
  /** Enclosing hero card ref whose pointermove / pointerleave drives smooth tilt + specular light tracking. */
  containerRef?: RefObject<HTMLElement | null>;
  /** App-level Reduce Motion setting (combined with prefers-reduced-motion: reduce). */
  reduceMotion?: boolean;
  /** Shield Tier (1: Silver-Steel, 2: Forged Gold, 3: Royal Emerald-Gold). */
  tier?: 1 | 2 | 3;
  /** Accessible description for screen readers. */
  label?: string;
  className?: string;
}

type Vec3 = [number, number, number];
type MaterialKey =
  | 'side'
  | 'rimOuter'
  | 'rimInner'
  | 'crown'
  | 'steelL'
  | 'steelR'
  | 'crossTrim'
  | 'emA'
  | 'emB'
  | 'gemFacetA'
  | 'gemFacetB'
  | 'gemTable';

interface Material {
  c: Vec3;
  s: Vec3;
  k: number;
  p: number;
  env: number;
  sh: number;
}

interface Face {
  v: number[];
  m: MaterialKey;
  layer: number;
  normal: Vec3;
}

interface TierPalette {
  mats: Record<MaterialKey, Material>;
  haloPrimary: string;
  haloSecondary: string;
  rimHighlight: string;
  rimOuterDark: string;
  rimOuterLight: string;
  innerGroove: string;
  rivetLight: string;
  rivetMid: string;
  rivetDark: string;
  crownGem: string;
  spineGleam: string;
  glintCore: string;
  glintMid: string;
}

/* ---------- Linear algebra helpers ---------- */

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function polygonNormal(pts: Vec3[]): Vec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return normalize([nx, ny, nz]);
}

/* ---------- Static 3D Sir Galahad Arthurian Heater Shield mesh (built once at module load) ---------- */

// Classic 13th–14th c. knightly heater shield half-profile (royal arched chief, Gothic cusp corners,
// broad armored shoulders, graceful curved Gothic taper down to a sharp knightly point).
const HEATER_HALF: ReadonlyArray<[number, number]> = [
  [0.0, 0.98],
  [0.32, 0.95],
  [0.64, 0.91],
  [0.86, 0.95],
  [0.92, 0.81],
  [0.92, 0.52],
  [0.88, 0.2],
  [0.78, -0.14],
  [0.62, -0.48],
  [0.42, -0.78],
  [0.21, -1.01],
  [0.0, -1.2],
];

const OUTLINE: ReadonlyArray<[number, number]> = [
  ...HEATER_HALF,
  ...HEATER_HALF.slice(1, HEATER_HALF.length - 1)
    .reverse()
    .map(([x, y]): [number, number] => [-x, y]),
];

// Authentic bowed armor plate curvature + crisp forged central vertical spine relief.
const shieldCurveZ = (x: number, y: number) => -0.22 * x * x - 0.045 * (y + 0.05) * (y + 0.05);
const fieldSurfaceZ = (x: number, y: number) => {
  const spineLift = 0.175 * Math.max(0, 1 - Math.abs(x) / 0.74);
  return shieldCurveZ(x, y) + 0.05 + spineLift;
};

const VERTICES: Vec3[] = [];
const addVertex = (x: number, y: number, z: number) => VERTICES.push([x, y, z]) - 1;

const FACES: Face[] = [];
const addFace = (v: number[], m: MaterialKey, layer: number, outwardHint: Vec3) => {
  const pts = v.map((idx) => VERTICES[idx]);
  let n = polygonNormal(pts);
  if (dot(n, outwardHint) < 0) n = [-n[0], -n[1], -n[2]];
  FACES.push({ v, m, layer, normal: n });
};

// Layer 0 & 1: Thick forged backing plate + double-chamfered wide metallic armor border rim.
const RING_BACK = OUTLINE.map(([x, y]) => addVertex(x, y, shieldCurveZ(x, y) - 0.14));
const RING_OUTER = OUTLINE.map(([x, y]) => addVertex(x, y, shieldCurveZ(x, y) + 0.02));
const RING_CREST = OUTLINE.map(([x, y]) => {
  const cx = x * 0.915;
  const cy = y * 0.915 - 0.01;
  return addVertex(cx, cy, shieldCurveZ(cx, cy) + 0.15);
});
const RING_INNER = OUTLINE.map(([x, y]) => {
  const ix = x * 0.785;
  const iy = y * 0.785 - 0.015;
  return addVertex(ix, iy, shieldCurveZ(ix, iy) + 0.055);
});

const N = OUTLINE.length;
for (let i = 0; i < N; i++) {
  const j = (i + 1) % N;
  const mx = (OUTLINE[i][0] + OUTLINE[j][0]) * 0.5;
  const my = (OUTLINE[i][1] + OUTLINE[j][1]) * 0.5 + 0.08;
  const outHint = normalize([mx, my, 0.25]);
  const rimOutHint = normalize([mx * 0.55, my * 0.45, 0.85]);
  const rimInHint = normalize([-mx * 0.45, -my * 0.35, 0.88]);

  addFace([RING_BACK[i], RING_BACK[j], RING_OUTER[j], RING_OUTER[i]], 'side', 0, outHint);
  addFace([RING_OUTER[i], RING_OUTER[j], RING_CREST[j], RING_CREST[i]], 'rimOuter', 1, rimOutHint);
  addFace([RING_CREST[i], RING_CREST[j], RING_INNER[j], RING_INNER[i]], 'rimInner', 1, rimInHint);
}
addFace([...RING_BACK].reverse(), 'side', 0, [0, 0, -1]);

// Layer 1 (top finial): Sculpted 3-point Arthurian coronet / pommel peak integrated flush on the chief.
const buildCrownFinial = () => {
  const baseL = addVertex(-0.24, 0.93, shieldCurveZ(-0.24, 0.93) + 0.095);
  const baseMidL = addVertex(-0.1, 0.945, shieldCurveZ(-0.1, 0.945) + 0.15);
  const baseC = addVertex(0, 0.94, shieldCurveZ(0, 0.94) + 0.18);
  const baseMidR = addVertex(0.1, 0.945, shieldCurveZ(0.1, 0.945) + 0.15);
  const baseR = addVertex(0.24, 0.93, shieldCurveZ(0.24, 0.93) + 0.095);

  const valleyL = addVertex(-0.095, 1.005, shieldCurveZ(-0.095, 1.005) + 0.115);
  const valleyR = addVertex(0.095, 1.005, shieldCurveZ(0.095, 1.005) + 0.115);

  const ridgeC = addVertex(0, 1.045, shieldCurveZ(0, 1.045) + 0.21);
  const tipC = addVertex(0, 1.165, shieldCurveZ(0, 1.165) + 0.075);

  const ridgeL = addVertex(-0.155, 1.005, shieldCurveZ(-0.155, 1.005) + 0.175);
  const tipL = addVertex(-0.205, 1.095, shieldCurveZ(-0.205, 1.095) + 0.055);

  const ridgeR = addVertex(0.155, 1.005, shieldCurveZ(0.155, 1.005) + 0.175);
  const tipR = addVertex(0.205, 1.095, shieldCurveZ(0.205, 1.095) + 0.055);

  // Use strong left/right facet dihedrals so the sculpted crown catches dramatic light-vs-shadow metallic relief.
  addFace([baseC, valleyL, ridgeC], 'crown', 2, [-0.58, 0.12, 0.8]);
  addFace([valleyL, tipC, ridgeC], 'crown', 2, [-0.68, 0.34, 0.65]);
  addFace([baseC, ridgeC, valleyR], 'crown', 2, [0.58, 0.12, 0.8]);
  addFace([valleyR, ridgeC, tipC], 'crown', 2, [0.68, 0.34, 0.65]);
  addFace([baseMidL, valleyL, baseC], 'crown', 2, [-0.35, 0.08, 0.93]);
  addFace([baseC, valleyR, baseMidR], 'crown', 2, [0.35, 0.08, 0.93]);

  // Left flanking coronet spire
  addFace([baseL, tipL, ridgeL], 'crown', 2, [-0.74, 0.28, 0.61]);
  addFace([baseL, ridgeL, baseMidL], 'crown', 2, [-0.45, -0.08, 0.89]);
  addFace([ridgeL, tipL, valleyL], 'crown', 2, [0.52, 0.32, 0.79]);
  addFace([ridgeL, valleyL, baseMidL], 'crown', 2, [0.32, 0.08, 0.94]);

  // Right flanking coronet spire
  addFace([baseR, ridgeR, tipR], 'crown', 2, [0.74, 0.28, 0.61]);
  addFace([baseR, baseMidR, ridgeR], 'crown', 2, [0.45, -0.08, 0.89]);
  addFace([ridgeR, valleyR, tipR], 'crown', 2, [-0.52, 0.32, 0.79]);
  addFace([ridgeR, baseMidR, valleyR], 'crown', 2, [-0.32, 0.08, 0.94]);

  return addVertex(0, 1.022, shieldCurveZ(0, 1.022) + 0.215);
};
const CROWN_JEWEL_IDX = buildCrownFinial();

// Layer 2: Deep brushed Damascus Obsidian-Steel inner armor field with 3D central vertical spine.
const HALF_COUNT = HEATER_HALF.length; // 12 (0 = top center, 11 = bottom point)
const SPINE: number[] = [RING_INNER[0]];
for (let k = 1; k < HALF_COUNT - 1; k++) {
  const iy = VERTICES[RING_INNER[k]][1];
  const taper = k === 1 ? 0.8 : k === HALF_COUNT - 2 ? 0.74 : 1.0;
  SPINE.push(addVertex(0, iy, shieldCurveZ(0, iy) + 0.05 + 0.175 * taper));
}
SPINE.push(RING_INNER[HALF_COUNT - 1]);

for (let k = 0; k < HALF_COUNT - 1; k++) {
  const r0 = RING_INNER[k];
  const r1 = RING_INNER[k + 1];
  const l0 = k === 0 ? RING_INNER[0] : RING_INNER[N - k];
  const l1 = k + 1 === HALF_COUNT - 1 ? RING_INNER[HALF_COUNT - 1] : RING_INNER[N - (k + 1)];
  const s0 = SPINE[k];
  const s1 = SPINE[k + 1];

  if (k === 0) {
    addFace([s0, r1, s1], 'steelR', 2, [0.44, 0.06, 0.89]);
    addFace([s0, s1, l1], 'steelL', 2, [-0.44, 0.06, 0.89]);
  } else if (k === HALF_COUNT - 2) {
    addFace([s0, r0, s1], 'steelR', 2, [0.44, -0.06, 0.89]);
    addFace([s0, s1, l0], 'steelL', 2, [-0.44, -0.06, 0.89]);
  } else {
    addFace([s0, r0, r1, s1], 'steelR', 2, [0.46, 0, 0.88]);
    addFace([l0, s0, s1, l1], 'steelL', 2, [-0.46, 0, 0.88]);
  }
}

// 9 evenly spaced symmetrical armor rivets along the forged rim crest (corner cusps, flanks, lower taper, bottom tip).
const RIVET_INDICES: ReadonlyArray<number> = [3, 5, 7, 9, 11, 13, 15, 17, 19];
const RIVET_VERTICES = RIVET_INDICES.map((ringIdx) => {
  const [rx, ry, rz] = VERTICES[RING_CREST[ringIdx]];
  return addVertex(rx, ry, rz + 0.016);
});

// Layer 3 & 4: Embossed 3D Arthurian Emerald Cross Patonce / Fleury with chamfered gold trim.
const CROSS_CY = 0.1;

function buildCrossArm(dx: number, dy: number, len: number) {
  const px = -dy;
  const py = dx;
  const toXY = (u: number, w: number): [number, number] => [dx * u + px * w, CROSS_CY + dy * u + py * w];

  // Classic Cross Patonce / Fleury profile stations: slender waist -> concave flare -> 3-point fleury finial.
  const stations: ReadonlyArray<{ u: number; we: number; wg: number }> = [
    { u: 0.115, we: 0.056, wg: 0.09 },
    { u: len * 0.36, we: 0.048, wg: 0.082 },
    { u: len * 0.62, we: 0.068, wg: 0.104 },
    { u: len * 0.795, we: 0.128, wg: 0.166 },
    { u: len * 0.85, we: 0.054, wg: 0.086 },
  ];

  const goldL: number[] = [];
  const goldR: number[] = [];
  const emL: number[] = [];
  const emR: number[] = [];
  const ridge: number[] = [];

  for (const st of stations) {
    const [glx, gly] = toXY(st.u, st.wg);
    const [grx, gry] = toXY(st.u, -st.wg);
    const [elx, ely] = toXY(st.u, st.we);
    const [erx, ery] = toXY(st.u, -st.we);
    const [cx, cy] = toXY(st.u, 0);

    goldL.push(addVertex(glx, gly, fieldSurfaceZ(glx, gly) + 0.008));
    goldR.push(addVertex(grx, gry, fieldSurfaceZ(grx, gry) + 0.008));
    emL.push(addVertex(elx, ely, fieldSurfaceZ(elx, ely) + 0.058));
    emR.push(addVertex(erx, ery, fieldSurfaceZ(erx, ery) + 0.058));
    ridge.push(addVertex(cx, cy, fieldSurfaceZ(cx, cy) + 0.112));
  }

  const [gtx, gty] = toXY(len * 1.02, 0);
  const [etx, ety] = toXY(len * 0.96, 0);
  const goldTip = addVertex(gtx, gty, fieldSurfaceZ(gtx, gty) + 0.01);
  const emTip = addVertex(etx, ety, fieldSurfaceZ(etx, ety) + 0.062);

  const hintL = normalize([px * 0.65, py * 0.65, 0.76]);
  const hintR = normalize([-px * 0.65, -py * 0.65, 0.76]);
  const hintTipL = normalize([dx * 0.45 + px * 0.45, dy * 0.45 + py * 0.45, 0.78]);
  const hintTipR = normalize([dx * 0.45 - px * 0.45, dy * 0.45 - py * 0.45, 0.78]);

  // Layer 3: Chamfered 3D gold trim walls surrounding each arm & its flared fleury finial.
  for (let i = 0; i < stations.length - 1; i++) {
    const hL = i === 3 ? hintTipL : hintL;
    const hR = i === 3 ? hintTipR : hintR;
    addFace([goldL[i], goldL[i + 1], emL[i + 1], emL[i]], 'crossTrim', 3, hL);
    addFace([emR[i], emR[i + 1], goldR[i + 1], goldR[i]], 'crossTrim', 3, hR);
  }
  addFace([goldL[4], goldTip, emTip, emL[4]], 'crossTrim', 3, hintTipL);
  addFace([emR[4], emTip, goldTip, goldR[4]], 'crossTrim', 3, hintTipR);

  // Layer 4: Faceted 3D emerald crystal arm ridges (split into crisp convex bevel facets).
  for (let i = 0; i < stations.length - 1; i++) {
    if (i === 3) {
      // Faceted fleury lobe bevels from the flared cusp back to the trefoil shoulder notch.
      addFace([emL[3], emL[4], ridge[3]], 'emA', 4, hintTipL);
      addFace([emL[4], ridge[4], ridge[3]], 'emB', 4, hintL);
      addFace([ridge[3], emR[4], emR[3]], 'emB', 4, hintTipR);
      addFace([ridge[3], ridge[4], emR[4]], 'emA', 4, hintR);
    } else {
      addFace([emL[i], emL[i + 1], ridge[i + 1], ridge[i]], 'emA', 4, hintL);
      addFace([ridge[i], ridge[i + 1], emR[i + 1], emR[i]], 'emB', 4, hintR);
    }
  }
  addFace([emL[4], emTip, ridge[4]], 'emA', 4, hintTipL);
  addFace([ridge[4], emTip, emR[4]], 'emB', 4, hintTipR);
}

buildCrossArm(0, 1, 0.56);  // North
buildCrossArm(0, -1, 0.78); // South (gracefully elongated to echo the heater point)
buildCrossArm(1, 0, 0.56);  // East
buildCrossArm(-1, 0, 0.56); // West

// Layer 5: Central chamfered gold collet + 8-facet cut emerald jewel core at the cross hub.
const buildCenterJewel = () => {
  const SIDES = 8;
  const colletOut: number[] = [];
  const gemBase: number[] = [];
  const gemTable: number[] = [];

  for (let i = 0; i < SIDES; i++) {
    const a = (i / SIDES) * Math.PI * 2 + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    const cox = ca * 0.175;
    const coy = CROSS_CY + sa * 0.19;
    const gbx = ca * 0.132;
    const gby = CROSS_CY + sa * 0.145;
    const gtx = ca * 0.066;
    const gty = CROSS_CY + sa * 0.074;

    colletOut.push(addVertex(cox, coy, fieldSurfaceZ(cox, coy) + 0.048));
    gemBase.push(addVertex(gbx, gby, fieldSurfaceZ(gbx, gby) + 0.098));
    gemTable.push(addVertex(gtx, gty, fieldSurfaceZ(gtx, gty) + 0.152));
  }

  for (let i = 0; i < SIDES; i++) {
    const j = (i + 1) % SIDES;
    const a = ((i + 0.5) / SIDES) * Math.PI * 2 + Math.PI / 8;
    const facetHint = normalize([Math.cos(a) * 0.62, Math.sin(a) * 0.62, 0.78]);
    addFace([colletOut[i], colletOut[j], gemBase[j], gemBase[i]], 'crossTrim', 5, facetHint);
    addFace([gemBase[i], gemBase[j], gemTable[j], gemTable[i]], i % 2 === 0 ? 'gemFacetA' : 'gemFacetB', 5, facetHint);
  }
  addFace(gemTable, 'gemTable', 5, [0, 0, 1]);

  return addVertex(0, CROSS_CY, fieldSurfaceZ(0, CROSS_CY) + 0.156);
};
const JEWEL_CENTER_IDX = buildCenterJewel();

// Central vertical spine top/bottom anchors for the brushed steel ridge highlight.
const SPINE_TRACE_INDICES = SPINE;

/* ---------- Tier Metallic & Emerald Palettes (Tier I Silver-Steel · Tier II Forged Gold · Tier III Royal Emerald-Gold) ---------- */

const DAMASCUS_L: Material = { c: [0.115, 0.138, 0.17], s: [0.84, 0.9, 0.98], k: 1.04, p: 32, env: 0.36, sh: 0.48 };
const DAMASCUS_R: Material = { c: [0.068, 0.082, 0.104], s: [0.74, 0.82, 0.92], k: 0.94, p: 34, env: 0.3, sh: 0.42 };
const ARMOR_SIDE: Material = { c: [0.06, 0.072, 0.09], s: [0.72, 0.78, 0.86], k: 0.6, p: 24, env: 0.24, sh: 0.2 };

const TIER_PALETTES: Record<1 | 2 | 3, TierPalette> = {
  // Tier I — Forged Silver-Steel Knight
  1: {
    mats: {
      side: ARMOR_SIDE,
      rimOuter: { c: [0.64, 0.69, 0.76], s: [0.97, 0.99, 1.0], k: 1.28, p: 34, env: 0.48, sh: 0.68 },
      rimInner: { c: [0.43, 0.48, 0.55], s: [0.92, 0.96, 1.0], k: 1.08, p: 38, env: 0.42, sh: 0.55 },
      crown: { c: [0.72, 0.76, 0.82], s: [1.0, 1.0, 1.0], k: 1.32, p: 36, env: 0.5, sh: 0.72 },
      steelL: DAMASCUS_L,
      steelR: DAMASCUS_R,
      crossTrim: { c: [0.78, 0.66, 0.38], s: [1.0, 0.96, 0.8], k: 1.18, p: 34, env: 0.45, sh: 0.62 },
      emA: { c: [0.05, 0.5, 0.33], s: [0.78, 1.0, 0.9], k: 1.06, p: 52, env: 0.34, sh: 0.56 },
      emB: { c: [0.085, 0.62, 0.41], s: [0.84, 1.0, 0.93], k: 1.1, p: 56, env: 0.38, sh: 0.6 },
      gemFacetA: { c: [0.06, 0.58, 0.38], s: [0.88, 1.0, 0.95], k: 1.25, p: 64, env: 0.42, sh: 0.72 },
      gemFacetB: { c: [0.11, 0.74, 0.5], s: [0.92, 1.0, 0.96], k: 1.3, p: 68, env: 0.46, sh: 0.78 },
      gemTable: { c: [0.14, 0.8, 0.55], s: [0.95, 1.0, 0.98], k: 1.38, p: 72, env: 0.5, sh: 0.85 },
    },
    haloPrimary: 'rgba(182, 206, 232, 0.22)',
    haloSecondary: 'rgba(79, 208, 138, 0.11)',
    rimHighlight: 'rgba(242, 248, 255, 0.52)',
    rimOuterDark: 'rgba(220, 232, 246, 0.24)',
    rimOuterLight: 'rgba(24, 32, 42, 0.42)',
    innerGroove: 'rgba(8, 12, 18, 0.58)',
    rivetLight: '#f6f9ff',
    rivetMid: '#9aa6b5',
    rivetDark: '#2c3440',
    crownGem: '#5ee3a0',
    spineGleam: 'rgba(216, 232, 248, 0.26)',
    glintCore: 'rgba(212, 255, 234, 0.68)',
    glintMid: 'rgba(79, 208, 138, 0.22)',
  },
  // Tier II — Burnished Forged Gold Knight
  2: {
    mats: {
      side: ARMOR_SIDE,
      rimOuter: { c: [0.86, 0.65, 0.25], s: [1.0, 0.95, 0.74], k: 1.3, p: 32, env: 0.48, sh: 0.7 },
      rimInner: { c: [0.58, 0.42, 0.15], s: [1.0, 0.92, 0.68], k: 1.08, p: 36, env: 0.4, sh: 0.56 },
      crown: { c: [0.92, 0.71, 0.29], s: [1.0, 0.97, 0.78], k: 1.36, p: 34, env: 0.52, sh: 0.76 },
      steelL: DAMASCUS_L,
      steelR: DAMASCUS_R,
      crossTrim: { c: [0.89, 0.68, 0.27], s: [1.0, 0.96, 0.76], k: 1.26, p: 34, env: 0.48, sh: 0.68 },
      emA: { c: [0.055, 0.56, 0.36], s: [0.82, 1.0, 0.92], k: 1.12, p: 54, env: 0.38, sh: 0.6 },
      emB: { c: [0.1, 0.7, 0.46], s: [0.86, 1.0, 0.94], k: 1.18, p: 58, env: 0.42, sh: 0.66 },
      gemFacetA: { c: [0.07, 0.64, 0.42], s: [0.9, 1.0, 0.95], k: 1.32, p: 66, env: 0.46, sh: 0.76 },
      gemFacetB: { c: [0.12, 0.8, 0.54], s: [0.94, 1.0, 0.97], k: 1.38, p: 70, env: 0.5, sh: 0.82 },
      gemTable: { c: [0.17, 0.86, 0.6], s: [0.97, 1.0, 0.98], k: 1.44, p: 76, env: 0.54, sh: 0.9 },
    },
    haloPrimary: 'rgba(236, 184, 78, 0.28)',
    haloSecondary: 'rgba(79, 208, 138, 0.13)',
    rimHighlight: 'rgba(255, 240, 192, 0.56)',
    rimOuterDark: 'rgba(255, 224, 152, 0.28)',
    rimOuterLight: 'rgba(54, 38, 12, 0.42)',
    innerGroove: 'rgba(12, 10, 8, 0.62)',
    rivetLight: '#fff4cf',
    rivetMid: '#cfa042',
    rivetDark: '#47320d',
    crownGem: '#6ef0ab',
    spineGleam: 'rgba(246, 224, 178, 0.24)',
    glintCore: 'rgba(222, 255, 238, 0.74)',
    glintMid: 'rgba(84, 222, 150, 0.26)',
  },
  // Tier III — Royal Emerald-Gold Sovereign
  3: {
    mats: {
      side: ARMOR_SIDE,
      rimOuter: { c: [0.94, 0.74, 0.3], s: [1.0, 0.97, 0.78], k: 1.38, p: 32, env: 0.52, sh: 0.76 },
      rimInner: { c: [0.13, 0.52, 0.36], s: [0.85, 1.0, 0.9], k: 1.2, p: 44, env: 0.44, sh: 0.68 },
      crown: { c: [0.97, 0.78, 0.34], s: [1.0, 0.98, 0.82], k: 1.42, p: 36, env: 0.56, sh: 0.82 },
      steelL: { ...DAMASCUS_L, c: [0.088, 0.122, 0.14] },
      steelR: { ...DAMASCUS_R, c: [0.075, 0.106, 0.124] },
      crossTrim: { c: [0.96, 0.77, 0.34], s: [1.0, 0.98, 0.8], k: 1.36, p: 36, env: 0.54, sh: 0.76 },
      emA: { c: [0.07, 0.64, 0.42], s: [0.86, 1.0, 0.94], k: 1.24, p: 56, env: 0.42, sh: 0.68 },
      emB: { c: [0.13, 0.8, 0.54], s: [0.9, 1.0, 0.96], k: 1.3, p: 60, env: 0.46, sh: 0.74 },
      gemFacetA: { c: [0.09, 0.72, 0.48], s: [0.92, 1.0, 0.96], k: 1.42, p: 68, env: 0.5, sh: 0.84 },
      gemFacetB: { c: [0.16, 0.88, 0.6], s: [0.96, 1.0, 0.98], k: 1.48, p: 72, env: 0.54, sh: 0.9 },
      gemTable: { c: [0.22, 0.94, 0.66], s: [1.0, 1.0, 1.0], k: 1.54, p: 78, env: 0.58, sh: 0.96 },
    },
    haloPrimary: 'rgba(244, 196, 88, 0.33)',
    haloSecondary: 'rgba(72, 232, 152, 0.2)',
    rimHighlight: 'rgba(255, 246, 206, 0.66)',
    rimOuterDark: 'rgba(130, 245, 188, 0.32)',
    rimOuterLight: 'rgba(34, 48, 36, 0.44)',
    innerGroove: 'rgba(6, 22, 16, 0.65)',
    rivetLight: '#fff8dc',
    rivetMid: '#dfb24a',
    rivetDark: '#3f300d',
    crownGem: '#84ffbe',
    spineGleam: 'rgba(164, 246, 204, 0.32)',
    glintCore: 'rgba(232, 255, 244, 0.84)',
    glintMid: 'rgba(84, 242, 164, 0.34)',
  },
};

const CAM_Z = 4.6;
const FOCAL = 3.6;
const RIM_LIGHT = normalize([0.62, -0.42, 0.48]);
const FILL_LIGHT = normalize([-0.55, -0.35, 0.55]);

function renderCrestFrame(
  canvas: HTMLCanvasElement,
  rotY: number,
  rotX: number,
  lightDir: Vec3,
  sheenX: number | null,
  cursorNx: number,
  cursorNy: number,
  hoverBlend: number,
  tier: 1 | 2 | 3,
) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;

  const dpr = Math.max(2, window.devicePixelRatio || 1);
  const pxW = Math.round(w * dpr);
  const pxH = Math.round(h * dpr);
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const isLight = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  const palette = TIER_PALETTES[tier];

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Ambient metallic-emerald aura (dark mode) or grounded studio drop shadow + soft warm glow (light mode).
  const haloCx = w * 0.5 + cursorNx * hoverBlend * w * 0.08;
  const haloCy = h * 0.5 + cursorNy * hoverBlend * h * 0.08;
  if (isLight) {
    const aura = ctx.createRadialGradient(haloCx, haloCy, 0, w * 0.5, h * 0.5, w * 0.56);
    aura.addColorStop(0, tier === 1 ? 'rgba(92, 118, 146, 0.14)' : 'rgba(186, 134, 28, 0.16)');
    aura.addColorStop(0.55, 'rgba(26, 142, 88, 0.06)');
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, w, h);
  } else {
    const halo = ctx.createRadialGradient(haloCx, haloCy, 0, w * 0.5, h * 0.5, w * 0.58);
    halo.addColorStop(0, palette.haloPrimary);
    halo.addColorStop(0.5, palette.haloSecondary);
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);
  }

  // Rotate vertices & precomputed outward normals: +rotY turns right (+x), +rotX tilts top forward (+y).
  const cy = Math.cos(rotY);
  const sy = Math.sin(rotY);
  const cx = Math.cos(rotX);
  const sx = Math.sin(rotX);

  const rotateVec = ([vx, vy, vz]: Vec3): Vec3 => {
    const x1 = vx * cy + vz * sy;
    const z1 = -vx * sy + vz * cy;
    const y2 = vy * cx + z1 * sx;
    const z2 = -vy * sx + z1 * cx;
    return [x1, y2, z2];
  };

  const transformed = VERTICES.map(rotateVec);
  const scale = Math.min((0.83 * h) / ((2.42 * FOCAL) / CAM_Z), (0.86 * w) / ((1.92 * FOCAL) / CAM_Z));

  const project = (p: Vec3): [number, number] => {
    const k = (FOCAL / (CAM_Z - p[2])) * scale;
    return [w * 0.5 + p[0] * k, h * 0.5 - (p[1] + 0.02) * k];
  };

  // Subtle projected ground shadow behind the shield in light mode for crisp silhouette separation.
  if (isLight) {
    ctx.save();
    ctx.beginPath();
    RING_BACK.forEach((idx, i) => {
      const [px, py] = project(transformed[idx]);
      if (i === 0) ctx.moveTo(px + w * 0.022, py + h * 0.032);
      else ctx.lineTo(px + w * 0.022, py + h * 0.032);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(16, 22, 28, 0.16)';
    ctx.filter = `blur(${Math.max(2.5, w * 0.04)}px)`;
    ctx.fill();
    ctx.restore();
  }

  const halfVec = normalize([lightDir[0], lightDir[1], lightDir[2] + 1]);
  const camPos: Vec3 = [0, 0, CAM_Z];

  const visible: Array<{ pts: Vec3[]; centroid: Vec3; normal: Vec3; mat: Material; key: MaterialKey; layer: number }> = [];
  for (const face of FACES) {
    const pts = face.v.map((idx) => transformed[idx]);
    const inv = 1 / pts.length;
    const centroid: Vec3 = [0, 0, 0];
    for (const p of pts) {
      centroid[0] += p[0] * inv;
      centroid[1] += p[1] * inv;
      centroid[2] += p[2] * inv;
    }
    const normal = rotateVec(face.normal);
    if (dot(normal, sub(camPos, centroid)) <= -0.02) continue;
    visible.push({ pts, centroid, normal, mat: palette.mats[face.m], key: face.m, layer: face.layer });
  }

  // Deterministic layer + back-to-front painter's sort prevents any z-fighting between embossed reliefs.
  visible.sort((a, b) => a.layer - b.layer || a.centroid[2] - b.centroid[2]);

  const drawFace = (f: (typeof visible)[number]) => {
    const { pts, centroid, normal, mat, key } = f;
    const diffuse = Math.max(0, dot(normal, lightDir));
    const fillLight = Math.max(0, dot(normal, FILL_LIGHT)) * 0.22;
    const rim = Math.max(0, dot(normal, RIM_LIGHT)) * 0.28;
    const spec = Math.pow(Math.max(0, dot(normal, halfVec)), mat.p);
    const skyEnv = 0.5 + 0.5 * normal[1];
    const [qx, qy] = project(centroid);
    const sxNorm = (qx - w * 0.5) / (w * 0.5);
    const syNorm = (qy - h * 0.5) / (h * 0.5);

    const sweepWeight = 1 - hoverBlend * 0.65;
    const sweepSheen =
      sheenX == null ? 0 : Math.exp(-((sxNorm - sheenX) ** 2) / 0.038) * mat.sh * Math.max(0, normal[2]) * sweepWeight;
    const ptrDistSq = (sxNorm - cursorNx * 0.76) ** 2 + (syNorm - cursorNy * 0.76) ** 2;
    const pointerSheen = hoverBlend * Math.exp(-ptrDistSq / 0.3) * mat.sh * 0.45 * Math.max(0, normal[2]);
    const totalSheen = sweepSheen + pointerSheen;

    const isEmerald =
      key === 'emA' || key === 'emB' || key === 'gemFacetA' || key === 'gemFacetB' || key === 'gemTable';
    const coreLift = isEmerald ? (tier === 3 ? 0.085 : 0.055) : 0;
    const ambientBase = isLight && (key === 'steelL' || key === 'steelR') ? 0.14 : 0.18;

    const rgb = mat.c.map((base, ch) => {
      const lit =
        base * (ambientBase + 0.9 * diffuse + fillLight + rim + skyEnv * mat.env) +
        mat.s[ch] * spec * mat.k +
        totalSheen +
        (ch === 1 ? coreLift : 0);
      const clamped = clamp(lit, 0, 1);
      return Math.round(255 * Math.pow(clamped, 1 / 1.14));
    });

    const fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const [px, py] = project(p);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();
    ctx.strokeStyle = fillStyle;
    ctx.lineWidth = 0.65;
    ctx.lineJoin = 'round';
    ctx.stroke();
  };

  // Pass 1: Backing, sidewalls, wide beveled metallic border rim, and Damascus steel field.
  // Draw crown faces after rim contours so the top finial integrates cleanly over the rim seam.
  let splitIdx = 0;
  const crownFaces: typeof visible = [];
  while (splitIdx < visible.length && visible[splitIdx].layer <= 2) {
    const f = visible[splitIdx];
    if (f.key === 'crown') crownFaces.push(f);
    else drawFace(f);
    splitIdx++;
  }

  // Pass 2: Subtle brushed Damascus steel forged grain & crisp central vertical spine highlight (clipped inside field).
  ctx.save();
  ctx.beginPath();
  RING_INNER.forEach((idx, i) => {
    const [px, py] = project(transformed[idx]);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.clip();

  const [spineTopX, spineTopY] = project(transformed[SPINE_TRACE_INDICES[0]]);
  const [spineBotX, spineBotY] = project(transformed[SPINE_TRACE_INDICES[SPINE_TRACE_INDICES.length - 1]]);
  const fieldH = Math.max(1, spineBotY - spineTopY);
  const fieldCx = (spineTopX + spineBotX) * 0.5;
  const fieldCy = (spineTopY + spineBotY) * 0.5;

  // Fine diagonal forged Damascus watered-steel grain (chevron folds following left/right armor bevels)
  ctx.lineWidth = Math.max(0.5, w * 0.0055);
  ctx.strokeStyle = isLight ? 'rgba(210, 224, 242, 0.085)' : 'rgba(186, 208, 236, 0.065)';
  const foldShift = rotY * w * 0.1;
  for (let band = -1; band < 9; band++) {
    const yC = spineTopY + (band / 8) * fieldH;
    const drop = fieldH * 0.15;
    const wave = fieldH * 0.032;
    // Left chevron Damascus fold
    ctx.beginPath();
    ctx.moveTo(fieldCx + foldShift, yC);
    ctx.bezierCurveTo(
      fieldCx - w * 0.14 + foldShift,
      yC + drop * 0.35 - wave,
      fieldCx - w * 0.26 + foldShift,
      yC + drop * 0.7 + wave,
      fieldCx - w * 0.44 + foldShift,
      yC + drop,
    );
    ctx.stroke();
    // Right chevron Damascus fold
    ctx.beginPath();
    ctx.moveTo(fieldCx + foldShift, yC);
    ctx.bezierCurveTo(
      fieldCx + w * 0.14 + foldShift,
      yC + drop * 0.35 + wave,
      fieldCx + w * 0.26 + foldShift,
      yC + drop * 0.7 - wave,
      fieldCx + w * 0.44 + foldShift,
      yC + drop,
    );
    ctx.stroke();
  }

  // Subtle recessed ambient shadow halo behind the embossed cross hub for tangible 3D lift off the steel plate.
  const crossShadow = ctx.createRadialGradient(fieldCx, fieldCy - fieldH * 0.08, w * 0.04, fieldCx, fieldCy - fieldH * 0.08, w * 0.34);
  crossShadow.addColorStop(0, 'rgba(3, 6, 10, 0.42)');
  crossShadow.addColorStop(0.65, 'rgba(3, 6, 10, 0.14)');
  crossShadow.addColorStop(1, 'rgba(3, 6, 10, 0)');
  ctx.fillStyle = crossShadow;
  ctx.fillRect(0, 0, w, h);

  // Crisp forged central vertical spine crest highlight separating left & right Damascus armor facets
  const spineGrad = ctx.createLinearGradient(spineTopX, spineTopY, spineBotX, spineBotY);
  spineGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  spineGrad.addColorStop(0.14, palette.spineGleam);
  spineGrad.addColorStop(0.5, palette.spineGleam);
  spineGrad.addColorStop(0.88, palette.spineGleam);
  spineGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.beginPath();
  SPINE_TRACE_INDICES.forEach((idx, i) => {
    const [px, py] = project(transformed[idx]);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = spineGrad;
  ctx.lineWidth = Math.max(0.85, w * 0.0095);
  ctx.stroke();
  ctx.restore();

  // Pass 3: Crisp metallic rim contours (outer edge, gleaming raised ridge, recessed inner armor seam).
  ctx.beginPath();
  RING_OUTER.forEach((idx, i) => {
    const [px, py] = project(transformed[idx]);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.strokeStyle = isLight ? palette.rimOuterLight : palette.rimOuterDark;
  ctx.lineWidth = isLight ? 1.05 : 0.85;
  ctx.stroke();

  ctx.beginPath();
  RING_CREST.forEach((idx, i) => {
    const [px, py] = project(transformed[idx]);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.strokeStyle = palette.rimHighlight;
  ctx.lineWidth = 0.85;
  ctx.stroke();

  ctx.beginPath();
  RING_INNER.forEach((idx, i) => {
    const [px, py] = project(transformed[idx]);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.strokeStyle = palette.innerGroove;
  ctx.lineWidth = 0.95;
  ctx.stroke();

  // Sculpted Arthurian coronet finial seated seamlessly over the top chief rim
  for (const cf of crownFaces) {
    drawFace(cf);
  }

  // Pass 4: Engraved perimeter armor rivets (3D-projected with light-tracked specular domes).
  const rivetR = Math.max(1.1, w * 0.0145);
  const lxOff = clamp(lightDir[0], -1, 1) * rivetR * 0.42;
  const lyOff = clamp(-lightDir[1], -1, 1) * rivetR * 0.42;
  for (const rIdx of RIVET_VERTICES) {
    const [rx, ry] = project(transformed[rIdx]);
    // Recessed engraved bezel socket
    ctx.beginPath();
    ctx.arc(rx, ry, rivetR * 1.32, 0, Math.PI * 2);
    ctx.fillStyle = palette.innerGroove;
    ctx.fill();

    // Domed forged metallic rivet head
    const rg = ctx.createRadialGradient(rx + lxOff, ry + lyOff, rivetR * 0.1, rx, ry, rivetR);
    rg.addColorStop(0, palette.rivetLight);
    rg.addColorStop(0.55, palette.rivetMid);
    rg.addColorStop(1, palette.rivetDark);
    ctx.beginPath();
    ctx.arc(rx, ry, rivetR, 0, Math.PI * 2);
    ctx.fillStyle = rg;
    ctx.fill();
  }

  // Crown centerpiece jewel stud
  const [cjx, cjy] = project(transformed[CROWN_JEWEL_IDX]);
  const cjR = Math.max(1.25, w * 0.017);
  ctx.beginPath();
  ctx.arc(cjx, cjy, cjR * 1.35, 0, Math.PI * 2);
  ctx.fillStyle = palette.innerGroove;
  ctx.fill();
  const cjg = ctx.createRadialGradient(cjx + lxOff * 0.7, cjy + lyOff * 0.7, 0.2, cjx, cjy, cjR);
  cjg.addColorStop(0, '#ffffff');
  cjg.addColorStop(0.45, palette.crownGem);
  cjg.addColorStop(1, '#09452c');
  ctx.beginPath();
  ctx.arc(cjx, cjy, cjR, 0, Math.PI * 2);
  ctx.fillStyle = cjg;
  ctx.fill();

  // Pass 5: Embossed 3D Arthurian Emerald Cross Patonce (chamfered gold trim + faceted emerald ridges + central jewel).
  for (let i = splitIdx; i < visible.length; i++) {
    drawFace(visible[i]);
  }

  // Pass 6: Crisp faceted gemstone specular catchlight steering dynamically with pointer / light direction.
  const [jx, jy] = project(transformed[JEWEL_CENTER_IDX]);
  const glintX = jx + lightDir[0] * w * 0.022;
  const glintY = jy - lightDir[1] * h * 0.022;
  const glintR = w * (tier === 3 ? 0.092 : 0.078);
  const glint = ctx.createRadialGradient(glintX, glintY, 0, glintX, glintY, glintR);
  glint.addColorStop(0, palette.glintCore);
  glint.addColorStop(0.38, palette.glintMid);
  glint.addColorStop(1, 'rgba(79, 208, 138, 0)');
  ctx.fillStyle = glint;
  ctx.beginPath();
  ctx.arc(glintX, glintY, glintR, 0, Math.PI * 2);
  ctx.fill();
}

export function ShieldCrest3D({
  size = CREST_SIZE_DESKTOP,
  containerRef,
  reduceMotion = false,
  tier = 1,
  label = 'Interactive 3D Shield Tier crest',
  className,
}: ShieldCrest3DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const height = Math.round(size * 1.08);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const isReduced = () => Boolean(reduceMotion || mq?.matches || document.documentElement.dataset.reduceMotion === 'on');

    const ptr = {
      tx: 0,
      ty: 0,
      nx: 0,
      ny: 0,
      hovering: false,
      hoverBlend: 0,
    };

    const drawStatic = () => {
      const staticLight = normalize([-0.46, 0.62, 0.88]);
      renderCrestFrame(canvas, -0.18, 0.09, staticLight, -0.14, 0, 0, 0, tier);
    };

    let rafId = 0;
    const t0 = performance.now();
    let lastNow = t0;

    const tick = (now: number) => {
      if (document.hidden || isReduced()) {
        rafId = 0;
        drawStatic();
        return;
      }

      const dt = Math.min(48, Math.max(1, now - lastNow));
      lastNow = now;
      const t = (now - t0) / 1000;

      // Smooth spring lerp (~0.14 per 60Hz frame, frame-rate normalized) toward pointer target with zero lag or drift.
      const k = 1 - Math.pow(1 - 0.14, dt / 16.6667);
      ptr.nx += (ptr.tx - ptr.nx) * k;
      ptr.ny += (ptr.ty - ptr.ny) * k;
      ptr.hoverBlend += ((ptr.hovering ? 1 : 0) - ptr.hoverBlend) * k;

      const idleWeight = 1 - ptr.hoverBlend;
      const idleRotY = idleWeight * (-0.15 + 0.1 * Math.sin(t * 0.65));
      const idleRotX = idleWeight * (0.08 + 0.04 * Math.sin(t * 0.48));

      const rotY = idleRotY + ptr.nx * 0.34;
      const rotX = idleRotX + -ptr.ny * 0.24;

      // Steer directional specular light straight toward the cursor on hover.
      const restLx = -0.44;
      const restLy = 0.6;
      const restLz = 0.88;
      const ptrLx = ptr.nx * 1.15;
      const ptrLy = -ptr.ny * 1.05;
      const ptrLz = 0.92;
      const lightDir = normalize([
        restLx + (ptrLx - restLx) * ptr.hoverBlend,
        restLy + (ptrLy - restLy) * ptr.hoverBlend,
        restLz + (ptrLz - restLz) * ptr.hoverBlend,
      ]);

      const sheen = -1.6 + ((t % 4.4) / 4.4) * 3.6;
      renderCrestFrame(canvas, rotY, rotX, lightDir, sheen, ptr.nx, ptr.ny, ptr.hoverBlend, tier);

      rafId = requestAnimationFrame(tick);
    };

    const syncLoop = () => {
      if (document.hidden || isReduced()) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        drawStatic();
        return;
      }
      if (!rafId) {
        lastNow = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const targetEl: HTMLElement = containerRef?.current ?? canvas;

    const onPointerMove = (e: PointerEvent) => {
      const crestRect = canvas.getBoundingClientRect();
      const cardRect = targetEl.getBoundingClientRect();
      if (!crestRect.width || !crestRect.height) return;
      const crestCx = crestRect.left + crestRect.width * 0.5;
      const crestCy = crestRect.top + crestRect.height * 0.5;
      const spanX = Math.max(crestRect.width * 1.15, cardRect.width * 0.5);
      const spanY = Math.max(crestRect.height * 1.15, cardRect.height * 0.5);
      ptr.tx = clamp((e.clientX - crestCx) / spanX, -1, 1);
      ptr.ty = clamp((e.clientY - crestCy) / spanY, -1, 1);
      ptr.hovering = true;
    };

    const onPointerLeave = () => {
      ptr.tx = 0;
      ptr.ty = 0;
      ptr.hovering = false;
    };

    targetEl.addEventListener('pointermove', onPointerMove, { passive: true });
    targetEl.addEventListener('pointerleave', onPointerLeave, { passive: true });
    document.addEventListener('visibilitychange', syncLoop);
    mq?.addEventListener?.('change', syncLoop);

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => (isReduced() ? drawStatic() : undefined)) : null;
    ro?.observe(canvas);

    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => syncLoop())
        : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-reduce-motion'] });

    syncLoop();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      targetEl.removeEventListener('pointermove', onPointerMove);
      targetEl.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', syncLoop);
      mq?.removeEventListener?.('change', syncLoop);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [containerRef, reduceMotion, size, tier]);

  return (
    <canvas
      ref={canvasRef}
      className={className ? `shield-crest-3d ${className}` : 'shield-crest-3d'}
      style={{ width: size, height }}
      role="img"
      aria-label={label}
    />
  );
}
