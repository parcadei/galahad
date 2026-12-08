import type { ReactNode } from 'react';

/** Dojo Obsidian palette, literal so every <text> contrast is auditable (all >= 4.5:1 on the dark fills). */
const INK = '#f4f5f7';
const INK2 = '#b4b9c2';
const UP = '#6ee7a8';
const DOWN = '#ff8a80';
const WATCH = '#f59e3b';
const INSET = '#0e1115';
const EDGE = '#3a404a';
const RIM = 'rgba(255,255,255,0.08)';
const LIP = 'rgba(255,255,255,0.16)';

const ariaFor = (stepIdx: number, skim: string): string =>
  [
    'Leverage: a $1,000 deposit controls a $10,000 SOL long at 10×. A 10% SOL drop takes the $1,000 deposit to $0, the wipe-out line.',
    'Odds: a $1 raffle ticket. YES costs 47¢, NO costs 53¢. If SOL closes at $55, NO pays $1.00 for a +47¢ profit.',
    'Crash Shield versus no shield: without a shield the loss falls to −$6,000. A $60 Crash Shield floor, right of the $55.60 wipe-out price, flattens the loss at −$3,244 and keeps upside uncapped.',
    'Exit Safety: 80% of visible buy orders are canceled in a crash. Only the 20% trusted core, 100 SOL, counts, and an exit is Safe at 1.6× cover.',
    `Thin pools: the 2% swap fee splits 1% protocol, 1% creator shared with LPs, 0% LP today. Solana at 0.4 seconds versus Ethereum at 12 seconds gives ${skim}× less skim.`,
    'Broken odds: Cut 41¢, Hold 55¢, Hike 11¢ sum to 107%. Three NO tickets cost $1.93 and two always win, paying $2.00.',
  ][stepIdx] ?? '';

/** Obsidian backdrop: base fill, hairline dot grid at 6% and one ambient glow orb behind the hero element. */
function Canvas({ p, gx, gy, gr, glow }: { p: string; gx: number; gy: number; gr: number; glow: string }): ReactNode {
  return (
    <>
      <defs>
        <pattern id={`${p}-dots`} width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="0.7" fill="#ffffff" />
        </pattern>
        <radialGradient id={`${p}-glow`} cx={gx} cy={gy} r={gr} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={glow} stopOpacity="0.24" />
          <stop offset="1" stopColor={glow} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${p}-glass`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1c2129" />
          <stop offset="1" stopColor="#12161c" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="460" height="144" rx="8" fill={INSET} />
      <rect x="0" y="0" width="460" height="144" rx="8" fill={`url(#${p}-dots)`} opacity="0.06" />
      <rect x="0" y="0" width="460" height="144" rx="8" fill={`url(#${p}-glow)`} />
    </>
  );
}

/** Double-bezel machined surface: outer rim, inner dark glass, 1px top specular lip. */
function Glass({
  p, x, y, w, h, r = 10, stroke = 'rgba(255,255,255,0.06)', sw = 1, dash,
}: { p: string; x: number; y: number; w: number; h: number; r?: number; stroke?: string; sw?: number; dash?: string }): ReactNode {
  return (
    <g>
      <rect x={x - 2} y={y - 2} width={w + 4} height={h + 4} rx={r + 2} fill="rgba(255,255,255,0.03)" stroke={RIM} />
      <rect x={x} y={y} width={w} height={h} rx={r} fill={`url(#${p}-glass)`} stroke={stroke} strokeWidth={sw} strokeDasharray={dash} />
      <line x1={x + r} y1={y + 0.5} x2={x + w - r} y2={y + 0.5} stroke={LIP} strokeLinecap="round" />
    </g>
  );
}

function Leverage(): ReactNode {
  const p = 'cd0';
  const bx = (i: number) => 16 + i * 43.2;
  return (
    <>
      <Canvas p={p} gx={36} gy={66} gr={110} glow={UP} />
      <defs>
        <linearGradient id={`${p}-mint`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={UP} stopOpacity="0.4" />
          <stop offset="1" stopColor={UP} stopOpacity="0.1" />
        </linearGradient>
        <linearGradient id={`${p}-floor`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={DOWN} stopOpacity="1" />
          <stop offset="1" stopColor={DOWN} stopOpacity="0.35" />
        </linearGradient>
      </defs>
      <text x="16" y="24" fontSize="12" fontWeight="650" fill={INK}>
        $10,000 SOL long at 10×
      </text>
      <text x="16" y="42" fontSize="11" fontWeight="650" fill={UP}>
        $1,000 yours
      </text>
      <text x="252" y="42" textAnchor="middle" fontSize="11" fill={INK2}>
        9× borrowed
      </text>

      {Array.from({ length: 9 }, (_, i) => (
        <g key={i}>
          <rect x={bx(i + 1)} y="50" width="39.2" height="32" rx="6" fill={`url(#${p}-glass)`} stroke="rgba(255,255,255,0.1)" />
          <line x1={bx(i + 1) + 6} y1="50.5" x2={bx(i + 1) + 33.2} y2="50.5" stroke={LIP} strokeLinecap="round" />
        </g>
      ))}
      <rect x="14" y="48" width="43.2" height="36" rx="8" fill={UP} fillOpacity="0.1" stroke={UP} strokeOpacity="0.35" />
      <rect x="16" y="50" width="39.2" height="32" rx="6" fill={`url(#${p}-mint)`} stroke={UP} strokeWidth="1.5" />
      <line x1="22" y1="50.5" x2="49.2" y2="50.5" stroke="rgba(255,255,255,0.4)" strokeLinecap="round" />

      <line x1="35.6" y1="86" x2="35.6" y2="116" stroke={DOWN} strokeWidth="1.5" strokeDasharray="3 3" />
      <polygon points="31,115 40.2,115 35.6,122" fill={DOWN} />
      <line x1="36" y1="105" x2="62" y2="105" stroke={DOWN} strokeOpacity="0.6" strokeDasharray="2 3" />
      <rect x="62" y="94" width="146" height="22" rx="11" fill={DOWN} fillOpacity="0.14" stroke={DOWN} strokeWidth="1.2" />
      <text x="135" y="109" textAnchor="middle" fontSize="11" fontWeight="650" fill={DOWN}>
        −10% drop = −$1,000
      </text>

      <text x="444" y="118" textAnchor="end" fontSize="11" fontWeight="650" fill={DOWN}>
        $0 wipe-out
      </text>
      <rect x="14" y="121" width="432" height="10" rx="5" fill={DOWN} fillOpacity="0.1" />
      <rect x="16" y="123" width="428" height="6" rx="3" fill={`url(#${p}-floor)`} />
    </>
  );
}

/** Notched raffle ticket: side punch notches, perforation notches top and bottom, dashed stub line. */
function ticketPath(x: number, y: number, w: number, h: number, px: number): string {
  const r = 10;
  const my = y + h / 2;
  return [
    `M${x + r},${y} H${px - 5} A5 5 0 0 0 ${px + 5},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r}`,
    `V${my - 7} A7 7 0 0 0 ${x + w},${my + 7} V${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h}`,
    `H${px + 5} A5 5 0 0 0 ${px - 5},${y + h} H${x + r} Q${x},${y + h} ${x},${y + h - r}`,
    `V${my + 7} A7 7 0 0 0 ${x},${my - 7} V${y + r} Q${x},${y} ${x + r},${y} Z`,
  ].join(' ');
}

function Odds(): ReactNode {
  const p = 'cd1';
  const y = 20;
  const h = 104;
  const w = 210;
  const ticket = (x: number, win: boolean) => {
    const px = x + 128;
    const accent = win ? UP : EDGE;
    return (
      <g>
        <path d={ticketPath(x, y, w, h, px)} fill="none" stroke={win ? UP : '#ffffff'} strokeOpacity={win ? 0.18 : 0.08} strokeWidth="5" strokeLinejoin="round" />
        <path d={ticketPath(x, y, w, h, px)} fill={`url(#${p}-glass)`} stroke={accent} strokeWidth={win ? 1.5 : 1} strokeLinejoin="round" />
        <line x1={x + 14} y1={y + 0.5} x2={px - 10} y2={y + 0.5} stroke={LIP} strokeLinecap="round" />
        <line x1={px} y1={y + 10} x2={px} y2={y + h - 10} stroke={win ? UP : INK2} strokeOpacity={win ? 0.55 : 0.4} strokeDasharray="3 4" />
      </g>
    );
  };
  return (
    <>
      <Canvas p={p} gx={339} gy={72} gr={120} glow={UP} />
      {ticket(16, false)}
      <text x="34" y="52" fontSize="13" fontWeight="650" fill={INK2}>
        YES · 47¢
      </text>
      <text x="34" y="78" fontSize="11" fill={INK2}>
        Pays $1.00 if SOL
      </text>
      <text x="34" y="94" fontSize="11" fill={INK2}>
        closes above $60
      </text>
      <text x="177" y="76" textAnchor="middle" fontSize="14" fontWeight="650" fill={DOWN}>
        $0.00
      </text>
      <text x="177" y="94" textAnchor="middle" fontSize="10.5" fill={INK2}>
        at $55
      </text>

      {ticket(234, true)}
      <text x="252" y="52" fontSize="13" fontWeight="650" fill={UP}>
        NO · 53¢
      </text>
      <text x="252" y="78" fontSize="11" fill={INK}>
        SOL closes at $55
      </text>
      <text x="252" y="94" fontSize="11" fontWeight="650" fill={UP}>
        Pays $1.00 (+47¢)
      </text>
      <rect x="368" y="30" width="70" height="20" rx="10" fill={UP} fillOpacity="0.18" stroke={UP} strokeWidth="1.2" />
      <text x="403" y="44" textAnchor="middle" fontSize="10.5" fontWeight="650" fill={UP}>
        WIN · $1.00
      </text>
      <text x="403" y="82" textAnchor="middle" fontSize="16" fontWeight="650" fill={UP}>
        +47¢
      </text>
      <text x="403" y="100" textAnchor="middle" fontSize="10.5" fill={INK2}>
        profit
      </text>
    </>
  );
}

function Shield(): ReactNode {
  const p = 'cd2';
  return (
    <>
      <Canvas p={p} gx={150} gy={92} gr={140} glow={UP} />
      <defs>
        <linearGradient id={`${p}-save`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={UP} stopOpacity="0.36" />
          <stop offset="1" stopColor={UP} stopOpacity="0.06" />
        </linearGradient>
      </defs>
      <line x1="50" y1="19" x2="64" y2="19" stroke={UP} strokeWidth="2.5" strokeLinecap="round" />
      <text x="70" y="23" fontSize="11" fill={UP}>
        Crash Shield
      </text>
      <line x1="170" y1="19" x2="184" y2="19" stroke={DOWN} strokeWidth="2" strokeDasharray="4 3" />
      <text x="190" y="23" fontSize="11" fill={DOWN}>
        No shield
      </text>

      <line x1="50" y1="62" x2="440" y2="62" stroke="#ffffff" strokeOpacity="0.07" />
      <line x1="50" y1="93" x2="440" y2="93" stroke="#ffffff" strokeOpacity="0.07" />
      <line x1="50" y1="46" x2="440" y2="46" stroke={EDGE} />
      <text x="44" y="49" textAnchor="end" fontSize="10.5" fill={INK2}>
        $0
      </text>
      <line x1="224" y1="30" x2="224" y2="126" stroke={WATCH} strokeOpacity="0.8" strokeDasharray="2 3" />
      <line x1="273" y1="30" x2="273" y2="126" stroke={UP} strokeOpacity="0.7" strokeDasharray="2 3" />

      <polygon points="50,78 273,78 273,88.9 224,108 50,108" fill={`url(#${p}-save)`} />
      <text x="137" y="97" textAnchor="middle" fontSize="11" fontWeight="650" fill={UP}>
        Saves $2,756
      </text>

      <polyline points="50,108 224,108 440,24" fill="none" stroke={DOWN} strokeOpacity="0.14" strokeWidth="6" strokeDasharray="5 4" strokeLinejoin="round" />
      <polyline points="50,108 224,108 440,24" fill="none" stroke={DOWN} strokeWidth="2" strokeDasharray="5 4" strokeLinejoin="round" />
      <polyline points="50,78 273,78 440,36" fill="none" stroke={UP} strokeOpacity="0.2" strokeWidth="7" strokeLinejoin="round" strokeLinecap="round" />
      <polyline points="50,78 273,78 440,36" fill="none" stroke={UP} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />

      <circle cx="224" cy="108" r="8" fill={WATCH} fillOpacity="0.2" />
      <circle cx="224" cy="108" r="3.5" fill={WATCH} stroke={INSET} strokeWidth="1" />
      <circle cx="273" cy="78" r="8" fill={UP} fillOpacity="0.22" />
      <circle cx="273" cy="78" r="3.5" fill={UP} stroke={INSET} strokeWidth="1" />

      <text x="56" y="72" fontSize="11" fontWeight="650" fill={UP}>
        −$3,244
      </text>
      <text x="56" y="122" fontSize="11" fontWeight="650" fill={DOWN}>
        −$6,000
      </text>

      <text x="50" y="135" fontSize="10.5" fill={INK2}>
        $40
      </text>
      <text x="220" y="135" textAnchor="end" fontSize="10.5" fill={WATCH}>
        $55.60 wipe-out
      </text>
      <text x="277" y="135" fontSize="10.5" fill={UP}>
        $60 floor
      </text>
      <text x="444" y="135" textAnchor="end" fontSize="10.5" fill={INK2}>
        $75
      </text>
    </>
  );
}

function Exit(): ReactNode {
  const p = 'cd3';
  const ghost = 'M100,96 V52 H150 V58 H200 V66 H250 V74 H300 V80 H350 V86 H400 V90 H444 V96 Z';
  return (
    <>
      <Canvas p={p} gx={60} gy={74} gr={120} glow={UP} />
      <defs>
        <pattern id={`${p}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke={DOWN} strokeOpacity="0.45" strokeWidth="2" />
        </pattern>
        <linearGradient id={`${p}-core`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={UP} stopOpacity="0.5" />
          <stop offset="1" stopColor={UP} stopOpacity="0.14" />
        </linearGradient>
        <linearGradient id={`${p}-wash`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={DOWN} stopOpacity="0.2" />
          <stop offset="1" stopColor={DOWN} stopOpacity="0.03" />
        </linearGradient>
        <linearGradient id={`${p}-laser`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={INK} />
          <stop offset="1" stopColor={UP} />
        </linearGradient>
      </defs>
      <text x="16" y="22" fontSize="11" fill={INK2}>
        500 SOL of visible buy orders
      </text>
      <text x="16" y="40" fontSize="11" fontWeight="650" fill={UP}>
        20% trusted core
      </text>
      <text x="444" y="40" textAnchor="end" fontSize="11" fontWeight="650" fill={DOWN}>
        80% canceled in crash
      </text>

      <path d={ghost} fill={`url(#${p}-wash)`} />
      <path d={ghost} fill={`url(#${p}-hatch)`} stroke={DOWN} strokeOpacity="0.6" strokeDasharray="4 3" strokeLinejoin="round" />
      <rect x="14" y="50" width="89.6" height="48" rx="8" fill={UP} fillOpacity="0.12" stroke={UP} strokeOpacity="0.3" />
      <rect x="16" y="52" width="85.6" height="44" rx="6" fill={`url(#${p}-core)`} stroke={UP} strokeWidth="1.5" />
      <line x1="22" y1="52.5" x2="95.6" y2="52.5" stroke="rgba(255,255,255,0.4)" strokeLinecap="round" />
      <text x="59" y="78" textAnchor="middle" fontSize="11.5" fontWeight="650" fill={INK}>
        100 SOL
      </text>

      <line x1="16" y1="106" x2="444" y2="106" stroke="rgba(255,255,255,0.18)" />
      {Array.from({ length: 25 }, (_, k) => (
        <line key={k} x1={16 + k * 17.25} y1="106" x2={16 + k * 17.25} y2={k % 5 === 0 ? 111 : 108.5} stroke="rgba(255,255,255,0.22)" />
      ))}
      <line x1="154" y1="46" x2="154" y2="112" stroke={UP} strokeOpacity="0.25" strokeWidth="7" strokeLinecap="round" />
      <line x1="154" y1="46" x2="154" y2="112" stroke={`url(#${p}-laser)`} strokeWidth="1.6" strokeLinecap="round" />
      <polygon points="154,40 159.5,46 154,52 148.5,46" fill={INK} stroke={UP} strokeWidth="1" strokeLinejoin="round" />

      <text x="16" y="127" fontSize="10.5" fill={INK2}>
        0×
      </text>
      <text x="102" y="127" textAnchor="middle" fontSize="10.5" fill={INK2}>
        1.0×
      </text>
      <text x="154" y="127" textAnchor="middle" fontSize="10.5" fontWeight="650" fill={UP}>
        1.6× Safe
      </text>
    </>
  );
}

function Pools({ skim }: { skim: string }): ReactNode {
  const p = 'cd4';
  return (
    <>
      <Canvas p={p} gx={190} gy={44} gr={150} glow={UP} />
      <defs>
        <linearGradient id={`${p}-rib`} x1="250" y1="0" x2="391" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={UP} stopOpacity="0.35" />
          <stop offset="1" stopColor={UP} stopOpacity="1" />
        </linearGradient>
        <linearGradient id={`${p}-sol`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={UP} stopOpacity="0.45" />
          <stop offset="1" stopColor={UP} stopOpacity="1" />
        </linearGradient>
        <linearGradient id={`${p}-eth`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={DOWN} stopOpacity="0.4" />
          <stop offset="1" stopColor={DOWN} stopOpacity="0.9" />
        </linearGradient>
      </defs>
      <text x="16" y="17" fontSize="11" fill={INK2}>
        2% swap fee
      </text>

      <Glass p={p} x={16} y={24} w={100} h={34} r={9} />
      <text x="28" y="45" fontSize="12" fontWeight="650" fill={INK}>
        1% Protocol
      </text>
      <rect x="120" y="22" width="158" height="38" rx="11" fill={UP} fillOpacity="0.1" stroke={UP} strokeOpacity="0.3" />
      <Glass p={p} x={124} y={24} w={150} h={34} r={9} stroke={UP} sw={1.5} />
      <text x="136" y="45" fontSize="12" fontWeight="650" fill={INK}>
        1% Creator
      </text>
      <Glass p={p} x={338} y={24} w={106} h={34} r={9} stroke={DOWN} dash="4 3" />
      <text x="350" y="40" fontSize="12" fontWeight="650" fill={DOWN}>
        0% LP
      </text>
      <text x="350" y="52" fontSize="10.5" fill={INK2}>
        today
      </text>

      <path d="M250,62 C270,86 372,86 390,67" fill="none" stroke={UP} strokeOpacity="0.2" strokeWidth="9" strokeLinecap="round" />
      <path d="M250,62 C270,86 372,86 390,67" fill="none" stroke={`url(#${p}-rib)`} strokeWidth="3.5" strokeLinecap="round" />
      <polygon points="383,70 395.5,69 391,60" fill={UP} />
      <text x="320" y="91" textAnchor="middle" fontSize="10.5" fill={UP}>
        shared with LPs
      </text>

      <text x="16" y="110" fontSize="11.5" fill={UP}>
        Solana 0.4s
      </text>
      <rect x="112" y="98" width="332" height="16" rx="8" ry="8" fill="#0a0c10" stroke={RIM} />
      <rect x="114" y="100" width="40" height="12" rx="6" ry="6" fill={`url(#${p}-sol)`} />
      <text x="164" y="110" fontSize="11" fontWeight="650" fill={UP}>
        {`${skim}× less skim`}
      </text>

      <text x="16" y="130" fontSize="11.5" fill={DOWN}>
        Ethereum 12s
      </text>
      <rect x="112" y="118" width="332" height="16" rx="8" ry="8" fill="#0a0c10" stroke={RIM} />
      <rect x="114" y="120" width="328" height="12" rx="6" ry="6" fill={`url(#${p}-eth)`} />
    </>
  );
}

function Broken(): ReactNode {
  const p = 'cd5';
  const node = (cx: number, cy: number, label: string) => (
    <g key={label}>
      <Glass p={p} x={cx - 42} y={cy - 12} w={84} h={24} r={12} stroke="rgba(255,255,255,0.18)" />
      <circle cx={cx - 29} cy={cy} r="5" fill={WATCH} fillOpacity="0.25" />
      <circle cx={cx - 29} cy={cy} r="2.2" fill={WATCH} />
      <text x={cx - 20} y={cy + 4} fontSize="11.5" fontWeight="650" fill={INK}>
        {label}
      </text>
    </g>
  );
  return (
    <>
      <Canvas p={p} gx={118} gy={80} gr={96} glow={WATCH} />
      <defs>
        <radialGradient id={`${p}-halo`} cx="118" cy="82" r="62" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={WATCH} stopOpacity="0.28" />
          <stop offset="0.7" stopColor={UP} stopOpacity="0.07" />
          <stop offset="1" stopColor={UP} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${p}-pay`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={UP} stopOpacity="0.3" />
          <stop offset="1" stopColor={UP} stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <polygon points="118,30 62,114 174,114" fill={`url(#${p}-halo)`} />
      <polygon points="118,30 62,114 174,114" fill="none" stroke={WATCH} strokeOpacity="0.18" strokeWidth="6" strokeLinejoin="round" />
      <polygon points="118,30 62,114 174,114" fill="none" stroke={EDGE} strokeWidth="1.5" strokeLinejoin="round" />
      {node(118, 30, 'Hold 55¢')}
      {node(62, 114, 'Cut 41¢')}
      {node(174, 114, 'Hike 11¢')}
      <rect x="84" y="74" width="68" height="24" rx="12" fill={WATCH} fillOpacity="0.2" />
      <rect x="86" y="75" width="64" height="22" rx="11" fill={INSET} stroke={WATCH} strokeWidth="1.5" />
      <text x="118" y="90" textAnchor="middle" fontSize="12" fontWeight="650" fill={WATCH}>
        Σ 107%
      </text>

      <path d="M152,86 C192,86 214,66 256,66" fill="none" stroke={WATCH} strokeOpacity="0.6" strokeWidth="1.2" strokeDasharray="3 3" />
      <polygon points="251,62 251,70 259,66" fill={WATCH} fillOpacity="0.8" />

      <Glass p={p} x={264} y={16} w={180} h={110} r={12} />
      <text x="280" y="38" fontSize="11" fill={INK2}>
        3 NO tickets cost
      </text>
      <text x="280" y="58" fontSize="16" fontWeight="650" fill={INK}>
        $1.93
      </text>
      <line x1="280" y1="68" x2="428" y2="68" stroke={INK2} strokeOpacity="0.4" strokeDasharray="3 4" />
      <text x="280" y="84" fontSize="11" fill={INK2}>
        2 always win, paying
      </text>
      <rect x="274" y="92" width="160" height="26" rx="13" fill={`url(#${p}-pay)`} stroke={UP} strokeWidth="1.2" />
      <text x="286" y="110" fontSize="16" fontWeight="650" fill={UP}>
        $2.00
      </text>
      <text x="338" y="109" fontSize="10.5" fill={UP}>
        · +7¢ before fees
      </text>
    </>
  );
}

/** One schematic per crash-course step; static, no animation, text colors are AA on the dark fills. */
export function CourseDiagram({ stepIdx, skim }: { stepIdx: number; skim: string }) {
  const body = [<Leverage key="0" />, <Odds key="1" />, <Shield key="2" />, <Exit key="3" />, <Pools key="4" skim={skim} />, <Broken key="5" />][stepIdx] ?? null;
  return (
    <svg
      viewBox="0 0 460 144"
      className="course-svg"
      role="img"
      aria-label={ariaFor(stepIdx, skim)}
      fontFamily="inherit"
      style={{ fontVariantNumeric: 'tabular-nums' }}
    >
      {body}
    </svg>
  );
}
