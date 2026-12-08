import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useLeanReceipt, verifiedProofCount } from '../../components/ProofSheet';
import { useFeed } from '../../data/adapter';
import { useApp, type ViewId } from '../../store';
import { Icon, Pill } from '../../ui';
import { OddsGraph } from '../ArbParlays';
import { FlowGuard } from '../CrashLab';
import { ProofOfCloseInspector } from '../lab/ProofOfClose';
import { CrashReplay } from '../lab/Sigmoid';
import { CourseDiagram } from './CourseDiagrams';

/** Checked step indices, stored as a JSON array such as [0,2,5]. */
const STORE_KEY = 'galahad.course.v2';
const STEP_COUNT = 9;
const LETTERS = ['A', 'B', 'C'] as const;

type Go = ViewId | 'proofs';
type Lab = 'odds' | 'fees' | 'replay' | 'close';
type Stage = 'lesson' | 'check';

interface Choice {
  text: string;
  right?: true;
  /** Diagnostic feedback: 18 to 35 words, praise-free. */
  why: string;
}

interface Step {
  chip: string;
  topic: string;
  hook: string;
  body: ReactNode;
  kpis: ReadonlyArray<readonly [key: string, value: string]>;
  q: string;
  choices: readonly [Choice, Choice, Choice];
  ctas?: ReadonlyArray<{ label: string; go: Go }>;
  lab?: Lab;
}

/** A concrete number inside lesson copy. */
const N = ({ children }: { children: ReactNode }) => <b className="strong num">{children}</b>;

function buildSteps(proofCount: number | null, poolCount: number, poolsLive: boolean, skim: string): Step[] {
  return [
    {
      chip: 'Leverage',
      topic: 'Perpetuals and leverage',
      hook: 'How can a 10% drop in SOL turn $1,000 into $0?',
      body: (
        <p>
          To bet that SOL will rise with no closing date, you open a trade called a perpetual long. Putting <N>$1,000</N> down and borrowing <N>9×</N> more
          lets you control <N>$10,000</N> of SOL, called <N>10×</N> leverage. Because your <N>$10,000</N> position is 10 times your deposit, every <N>1%</N> SOL
          drop cuts <N>10%</N> (<N>$100</N>) from your cash. A <N>10%</N> drop erases all <N>$1,000</N>. Under normal trading, the exchange closes you out at
          that <N>$0</N> mark, called your wipe-out price, though a sudden price gap can still push losses past <N>$0</N>.
        </p>
      ),
      kpis: [
        ['Deposit', '$1,000'],
        ['10× position', '$10,000'],
        ['−10% move', '$0 left'],
      ],
      q: 'You put $1,000 into a 10× SOL long ($10,000 position). Under normal trading, SOL drops 10%. How much of your $1,000 deposit is left?',
      choices: [
        {
          text: '$900 left (you lost $100)',
          why: 'That takes 10% of your $1,000 deposit instead of your full $10,000 position. Next, compute 10% of $10,000 and subtract it from $1,000.',
        },
        {
          text: '$0 left (wiped out)',
          right: true,
          why: 'A 10% drop on a $10,000 position loses $1,000, wiping out your deposit so the exchange closes the trade at $0 under normal trading.',
        },
        {
          text: '−$9,000 owed to the exchange',
          why: 'That assumes the trade stayed open all the way to a $0 SOL price. Under normal trading, the exchange closes you out once your $1,000 deposit hits $0.',
        },
      ],
      ctas: [{ label: 'Try leverage on Trade →', go: 'trade' }],
    },
    {
      chip: 'Odds',
      topic: 'Prediction markets',
      hook: 'Think of a prediction market as a $1 raffle ticket. What sets the price?',
      body: (
        <p>
          A trade can also pay a fixed prize instead of moving with leverage. Picture a <N>$1</N> raffle ticket: the winner pays <N>$1.00</N> and the loser pays{' '}
          <N>$0.00</N>. Unlike a raffle, no random draw or mid-week touch counts: each $PREDICT prediction pool settles on one YES or NO question at close.
          Until close, crowd odds split <N>$1.00</N>. If YES on &quot;Will SOL close above $60?&quot; costs <N>47¢</N>, NO costs <N>53¢</N>. Buy NO for{' '}
          <N>53¢</N>, and if SOL closes at <N>$55</N>, it pays <N>$1.00</N> (<N>+47¢</N> profit).
        </p>
      ),
      kpis: [
        ['Winning ticket', '$1.00'],
        ['Losing ticket', '$0.00'],
        ['NO at 53¢ wins', '+47¢'],
      ],
      q: 'You buy 100 NO tickets on "Will SOL close above $60?" for 53¢ each ($53 total). SOL closes at $55. What pays out?',
      choices: [
        {
          text: '$0, because SOL dropped below $60',
          why: 'That checks YES instead of the NO tickets you bought. Because $55 is not above $60, NO wins: multiply 100 tickets by $1.00.',
        },
        {
          text: '$53 back, breaking even',
          why: 'Winning tickets do not refund your 53¢ purchase price. Check the payout rule: each of your 100 winning tickets pays a fixed $1.00.',
        },
        {
          text: '$100 total (+$47 net profit)',
          right: true,
          why: 'Because $55 is not above $60, all 100 NO tickets win $1.00 each: $100 back minus $53 paid equals +$47 net profit.',
        },
      ],
      ctas: [{ label: `Browse ${poolCount > 0 ? `${poolCount} ` : ''}${poolsLive ? 'live ' : ''}pools on Predict →`, go: 'predict' }],
    },
    {
      chip: 'Shield',
      topic: 'Crash Shield vs a stop-loss',
      hook: 'Why does a normal stop-loss fail during a real crash?',
      body: (
        <>
          <p>
            In a crash, a waiting sell order (a stop-loss) can fail when buyers vanish. Instead, Galahad bundles your long with a $PREDICT NO ticket in one
            all-or-nothing Solana trade: upfront price insurance called a Crash Shield. On a <N>$6,000</N> <N>12×</N> SOL long (wipe-out near <N>$55.60</N>), a{' '}
            <N>$60</N> floor caps closing loss at <N>−$3,244</N> instead of <N>−$6,000</N>, with uncapped upside.
          </p>
          <p>
            Unlike full insurance, this shield lowers loss (not to <N>$0</N>) and pays only at close. Keep the floor above wipe-out to avoid a dead zone where
            the ticket pays <N>$0</N>.
          </p>
        </>
      ),
      kpis: [
        ['Unshielded crash', '−$6,000'],
        ['$60 Shield at close', '−$3,244'],
        ['SOL rally upside', 'Uncapped'],
      ],
      q: 'Your 12× SOL long has a $55.60 wipe-out price. Which Crash Shield floor protects you at close?',
      choices: [
        {
          text: '$50 floor (cheaper ticket)',
          why: '$50 sits below $55.60, leaving a dead zone: if SOL closes at $53, you get wiped out and the $50 ticket pays $0. Pick a floor above $55.60.',
        },
        {
          text: '$60 floor (above $55.60)',
          right: true,
          why: 'Setting the floor above $55.60 removes the dead zone, so any close below your wipe-out price triggers the $60 NO ticket payout.',
        },
        {
          text: 'Either floor works with a stop-loss',
          why: 'A stop-loss can fail when buyers vanish in a crash, leaving a dead zone between $50 and $55.60. Check the floor rule: stay above $55.60.',
        },
      ],
      ctas: [{ label: 'Drag the live floor on Trade →', go: 'trade' }],
    },
    {
      chip: 'Exit',
      topic: 'Exit Safety, bet sizing, and Fair Parlays',
      hook: 'What if SOL crashes past wipe-out today and bounces back before closing day?',
      body: (
        <>
          <p>
            Because a Crash Shield pays only at close, a mid-week dip and rebound above <N>$60</N> can still wipe you out. Escaping early needs live buy orders on
            the Phoenix exchange, yet bots cancel <N>80%</N> of visible orders during panic. Galahad ignores that <N>80%</N> and marks an exit Safe only when
            the trusted <N>20%</N> covers your size by <N>1.6×</N>, called Exit Safety. That check measures current depth, not guaranteed fills.
          </p>
          <p>
            On Predict, Galahad also caps bet size and bundles 2 to 4 picks with <N>0%</N> house cut, called Fair Parlays.
          </p>
        </>
      ),
      kpis: [
        ['Buy orders ignored', '80%'],
        ['Safe exit cover', '≥ 1.6×'],
        ['Parlay house cut', '0%'],
      ],
      q: 'Phoenix shows 500 SOL of buy orders. Exit Safety keeps 20% (100 SOL). Is a 100 SOL exit marked Safe (≥ 1.6×)?',
      choices: [
        {
          text: 'Yes, 500 SOL is 5× your size',
          why: 'That counts visible buy orders that bots cancel in panic. Subtract 80% first, then divide the remaining 100 SOL by your 100 SOL exit.',
        },
        {
          text: 'No, 100 SOL gives 1.0× cover (below 1.6×)',
          right: true,
          why: 'After ignoring 80% of visible buy orders, 100 SOL remains for a 100 SOL exit (1.0× cover), which sits below the 1.6× Safe rule.',
        },
        {
          text: 'Yes, Crash Shield already covers mid-week dips',
          why: 'Crash Shield settles only at close. If SOL dips past wipe-out and rebounds above $60, check whether the remaining 100 SOL meets the 1.6× Safe rule.',
        },
      ],
      ctas: [{ label: 'Inspect live Exit Safety on Protect →', go: 'protect' }],
    },
    {
      chip: 'Pools',
      topic: 'Thin $PREDICT pools',
      hook: 'Why do live $PREDICT pools hold only $4 to $17 today?',
      body: (
        <>
          <p>
            Deep pools need people who deposit cash so others can trade, called pool depositors (LPs). Every $PREDICT trade pays a <N>2%</N> fee: <N>1%</N> to
            the protocol, <N>1%</N> to the creator, and <N>0%</N> to LPs. Earning <N>0%</N>, LPs still lose to bots sniping stale prices (bot skim) and losing
            tickets hitting <N>$0</N> at close (expiry decay), so they stay out.
          </p>
          <p>
            Solana&apos;s <N>400 ms</N> blocks run <N>30×</N> faster than Ethereum&apos;s <N>12 s</N>, cutting bot skim by <N>{skim}×</N>. Sharing Galahad&apos;s{' '}
            <N>1%</N> creator fee helps offset LP losses without holding funds.
          </p>
        </>
      ),
      kpis: [
        ['Current LP fee', '0% of 2%'],
        ['Solana speed', `${skim}× less skim`],
        ['Creator fee pool', '1%'],
      ],
      q: 'Why do $PREDICT depositors stay out of pools today even though every trade pays a 2% fee?',
      choices: [
        {
          text: 'Solana blocks are slower than Ethereum',
          why: `That reverses the speeds: Solana's 400 ms blocks are 30× faster than Ethereum's 12 s blocks, cutting bot skim by ${skim}×. Check where the 2% fee goes instead.`,
        },
        {
          text: 'Depositors get 0% of the fee while absorbing bot skim and expiry decay',
          right: true,
          why: 'Today 1% goes to the protocol and 1% to the creator, leaving 0% for LPs to cover bot skim and expiry decay. Sharing the creator fee helps offset those losses.',
        },
        {
          text: 'Depositors must hand wallet custody to Galahad',
          why: 'Galahad never holds user funds, so wallet custody is not the cause. Check the 2% fee split to see what depositors earn today.',
        },
      ],
      ctas: [{ label: 'Try the LP calculator on Portfolio →', go: 'portfolio' }],
    },
    {
      chip: 'Broken odds',
      topic: 'Broken odds',
      lab: 'odds',
      hook: 'If three outcomes add up to 107%, how do you lock in profit?',
      body: (
        <>
          <p>
            When thin markets drift apart, linked odds stop adding up to <N>100%</N>. Suppose only one Fed outcome can happen: Cut (<N>41¢</N>), Hold (
            <N>55¢</N>), and Hike (<N>11¢</N>), totaling <N>107%</N>. Since NO costs <N>$1.00</N> minus YES, all three NO tickets cost <N>$1.93</N>. One
            outcome occurs, so 2 NO tickets always win, paying <N>$2.00</N> (<N>+7¢</N> before fees, though fees can erase small gaps).
          </p>
          <p>
            Galahad bundles $PREDICT legs into one Solana trade, while Polymarket and Kalshi stay alert-only. Select Scenario examples below to inspect the Fed
            market.
          </p>
        </>
      ),
      kpis: [
        ['3 NO tickets cost', '$1.93'],
        ['2 winners always pay', '$2.00'],
        ['Verified proofs', proofCount != null ? `${proofCount} checked` : 'Audited'],
      ],
      q: 'In Scenario examples, Cut (41¢), Hold (55¢), and Hike (11¢) total 107%. You buy 1 NO ticket on each ($1.93 total). What pays out no matter what the Fed does?',
      choices: [
        {
          text: '$1.00, because only one outcome wins',
          why: 'That counts YES tickets instead of NO. Because only one outcome happens, the other two do not: count how many of your 3 NO tickets win $1.00.',
        },
        {
          text: '$2.00, because 2 of the 3 NO tickets always win',
          right: true,
          why: 'Whether the Fed cuts, holds, or hikes, 2 of your 3 NO tickets always win $1.00 each, returning $2.00 on $1.93 spent (+7¢ before fees).',
        },
        {
          text: '$3.00, if the Fed holds rates',
          why: 'If the Fed holds, your Hold NO ticket loses ($0). Check the other two: Cut NO and Hike NO win $1.00 each, so add only winning tickets.',
        },
      ],
      ctas: [{ label: 'Open verified proofs', go: 'proofs' }],
    },
    {
      chip: 'Fee guard',
      topic: 'Anti-bot fee guard',
      lab: 'fees',
      hook: 'How do you slow fast bots without raising fees on calm trades?',
      body: (
        <p>
          Solana&apos;s <N>400 ms</N> blocks cut bot skim by <N>{skim}×</N>, yet fast bots still pile in together when sudden news leaves prices stale. To
          protect depositors without taxing calm traders, Galahad works like a rush-hour toll: it spots clustered orders and briefly lifts the fee from{' '}
          <N>0.30%</N> up to a <N>1.00%</N> cap. Unlike a fixed toll, it drops back to the <N>0.30%</N> base fee once the burst passes, though it cannot spot
          slow, isolated trades. Tap Test a bot rush below to watch the fee jump and cool off.
        </p>
      ),
      kpis: [
        ['Base fee', '0.30%'],
        ['Bot-rush cap', '1.00%'],
        ['Fast-block edge', `${skim}× less skim`],
      ],
      q: 'You tap Test a bot rush in the lab, watch the fee spike toward 1.00%, and then the burst ends. Where should the trading fee settle?',
      choices: [
        {
          text: 'Stay near the 1.00% cap for every later trade',
          why: 'Holding the 1.00% cap after orders stop clustering would overcharge calm traders. Check the chart baseline: the surcharge exists only while a bot rush is active.',
        },
        {
          text: 'Return to the 0.30% base fee',
          right: true,
          why: 'The surge fee targets clustered bot orders during a news spike. Once order flow calms down, the pool drops back to the 0.30% base fee.',
        },
        {
          text: 'Drop all the way to 0.00%',
          why: 'Ending a rush removes only the temporary surge, not normal pool fees. Check the chart label below the curve: calm trading still pays the 0.30% base fee.',
        },
      ],
    },
    {
      chip: 'Crash',
      topic: 'Crash replay',
      lab: 'replay',
      hook: 'What happens if the price crashes before an exit can fill?',
      body: (
        <p>
          Fee guards slow bot rushes, yet leveraged markets face a sharper cliff on result day. In Election cliff below, odds drop from <N>80%</N> to{' '}
          <N>0%</N> overnight, leaving a typical <N>5×</N> bet with <N>−$42,796</N> in unpaid debt that cuts winners&apos; payouts. Like a plane descending
          before the runway ends, Galahad steps leverage down to a plain <N>1×</N> holding before result day, called Glidepath, holding bad debt at <N>$0</N>.
          That safe landing requires unwind sales to fill first: toggle Price jumps before you can sell to see the shortfall if a shock hits early.
        </p>
      ),
      kpis: [
        ['Typical 5× unpaid', '−$42,796'],
        ['Glidepath bad debt', '$0'],
        ['Before result day', '1× holding'],
      ],
      q: 'You turn on Price jumps before you can sell in the lab, so the market gaps straight to 0% before any unwind sale fills. Does Glidepath still guarantee $0 bad debt?',
      choices: [
        {
          text: 'Yes, scheduling a Glidepath unwind is enough',
          why: 'A scheduled unwind does not reduce leverage until its sales actually fill. Check the stress banner in the lab: without filled sales, an uncovered shortfall remains.',
        },
        {
          text: 'Yes, because a price gap cannot push losses below $0',
          why: "A sudden gap can jump straight past your wipe-out price before an exit fills, leaving losses larger than your deposit and cutting winners' payouts.",
        },
        {
          text: 'No, the $0 result holds only after the 1× unwind fills',
          right: true,
          why: 'A bet can never owe more than its deposit only once it converts to a plain 1× holding. If the price gaps before those sales fill, a shortfall remains.',
        },
      ],
    },
    {
      chip: 'Close',
      topic: 'Proof of Close',
      lab: 'close',
      hook: 'What if a closing price bar drops out or touches the target?',
      body: (
        <p>
          Once a market reaches closing time, Galahad must prove whether SOL cleared the target. Like a photo-finish camera with a built-in margin of error, it
          checks <N>9</N> snapshots from the Pyth price feed, each drawn as an error bar, called Proof of Close. Under All 9 bars, every full bar must clear the
          target line to pay YES. This check cannot invent missing prices: if a bar drops out or touches the target, Galahad holds at HOLD · UNCLEAR rather
          than guessing. Click any bar below to drop it and watch the verdict hold.
        </p>
      ),
      kpis: [
        ['Closing checks', '9 Pyth bars'],
        ['To pay YES', 'All 9 clear'],
        ['Missing or touching', 'HOLD · UNCLEAR'],
      ],
      q: 'Under the All 9 bars payout rule, eight full bars clear the target line, but you click the ninth bar to drop it. What happens to the verdict?',
      choices: [
        {
          text: 'It pauses at HOLD · UNCLEAR',
          right: true,
          why: 'The All 9 bars rule requires every closing snapshot to clear the target. A dropped bar pauses the payout at HOLD · UNCLEAR instead of guessing.',
        },
        {
          text: 'It pays YES from the eight remaining bars',
          why: 'Eight clear bars cannot prove what happened during the missing ninth snapshot. Check the rule: every required bar must clear the target before YES pays.',
        },
        {
          text: 'It flips the verdict to NO',
          why: 'A dropped bar can only pause a payout, never flip it. To settle NO under All 9 bars, at least one full bar must sit below the target.',
        },
      ],
    },
  ];
}

function readChecked(): number[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return [...new Set(raw)].filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < STEP_COUNT).sort((a, b) => a - b);
  } catch {
    return [];
  }
}

interface CourseProps {
  spot: number | undefined;
  closeMs: number;
  startFresh: boolean;
  onFinish: () => void;
  onExploreAll: () => void;
}

export function QuantCrashCourse({ spot, closeMs, startFresh, onFinish, onExploreAll }: CourseProps) {
  const { setView, openProofs } = useApp();
  const { seawall, snapshot, sources } = useFeed();
  const proofCount = verifiedProofCount(useLeanReceipt());
  const uid = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const focusStageRef = useRef(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [stage, setStage] = useState<Stage>('lesson');
  const [checked, setChecked] = useState<number[]>(() => (startFresh ? [] : readChecked()));
  const [picks, setPicks] = useState<Partial<Record<number, number>>>({});

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(checked));
    } catch {
      // Storage blocked or full: progress still lives in memory for this visit.
    }
  }, [checked]);

  useEffect(() => {
    if (!focusStageRef.current) return;
    focusStageRef.current = false;
    panelRef.current?.focus();
  }, [stage]);

  // Use the same ratio as the Fee Guard lab.
  const skimX = seawall.nezlobinEth12sLvrBpsPerDay / Math.max(seawall.nezlobinSolana400msLvrBpsPerDay, 1e-12);
  const skimText = Number.isFinite(skimX) ? skimX.toFixed(1) : '4.7';
  const steps = buildSteps(proofCount, snapshot.pools.length, sources.pools === 'live', skimText);
  const step = steps[stepIdx];
  const labs: Record<Lab, ReactNode> = {
    odds: <OddsGraph />,
    fees: <FlowGuard />,
    replay: <CrashReplay />,
    close: spot !== undefined && Number.isFinite(spot) && spot > 0 ? (
      <ProofOfCloseInspector spot={spot} closeMs={closeMs} />
    ) : (
      <section className="card" aria-label="Proof of Close">
        <p className="small">Proof of Close needs a valid SOL/USD price to generate samples.</p>
      </section>
    ),
  };
  const count = checked.length;
  const isChecked = checked.includes(stepIdx);
  const pick = picks[stepIdx] ?? (isChecked ? step.choices.findIndex((c) => c.right) : undefined);
  const picked = pick === undefined ? undefined : step.choices[pick];
  const tone = picked ? (picked.right ? 'success' : 'warning') : undefined;
  const status = !picked ? 'Tap an answer' : picked.right ? 'Checked' : 'Try again';

  const focusTab = (i: number) => document.getElementById(`${uid}-tab-${i}`)?.focus();
  const goToStep = (i: number, shouldFocus = true) => {
    setStepIdx(i);
    setStage('lesson');
    if (shouldFocus) focusTab(i);
  };
  const changeStage = (next: Stage) => {
    focusStageRef.current = true;
    setStage(next);
  };

  const choose = (i: number) => {
    setPicks((p) => ({ ...p, [stepIdx]: i }));
    if (step.choices[i].right) setChecked((c) => (c.includes(stepIdx) ? c : [...c, stepIdx].sort((a, b) => a - b)));
  };

  const reset = () => {
    setChecked([]);
    setPicks({});
    goToStep(0);
  };

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const moves: Record<string, number | undefined> = { ArrowLeft: (i + STEP_COUNT - 1) % STEP_COUNT, ArrowRight: (i + 1) % STEP_COUNT, Home: 0, End: STEP_COUNT - 1 };
    const next = moves[e.key];
    if (next === undefined) return;
    e.preventDefault();
    goToStep(next);
  };

  const jump = (go: Go) => {
    if (go === 'proofs') return openProofs();
    setView(go);
  };

  return (
    <section className="card learn-course" data-component="quant-crash-course" data-beam="emerald" aria-label="Galahad walkthrough">
      <div className="card-h course-head">
        <h2 className="lg">Galahad in {STEP_COUNT} steps</h2>
        <div className="row course-head-meta">
          <Pill tone={count === STEP_COUNT ? 'safe' : 'model'}>{`${count} / ${STEP_COUNT} checked`}</Pill>
          {count > 0 && (
            <button type="button" className="btn" data-size="sm" data-variant="ghost" onClick={reset}>
              Reset
            </button>
          )}
          <button type="button" className="btn" data-size="sm" data-variant="ghost" data-action="skip-course" onClick={onExploreAll}>
            Explore all labs →
          </button>
        </div>
      </div>

      <div
        className="course-progress course-progress-track"
        role="progressbar"
        aria-label="Steps checked"
        aria-valuemin={0}
        aria-valuemax={STEP_COUNT}
        aria-valuenow={count}
        aria-valuetext={`${count} of ${STEP_COUNT} steps checked`}
      >
        <span className="course-progress-fill" style={{ width: `${(count / STEP_COUNT) * 100}%` }} />
      </div>

      <div className="course-steps" role="tablist" aria-label="Walkthrough steps">
        {steps.map((s, i) => (
          <button
            key={s.chip}
            id={`${uid}-tab-${i}`}
            type="button"
            role="tab"
            className="course-step"
            aria-selected={i === stepIdx}
            aria-controls={`${uid}-panel`}
            tabIndex={i === stepIdx ? 0 : -1}
            onClick={() => goToStep(i, false)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            <span className="course-step-n num">
              <span className={checked.includes(i) ? 'sr' : undefined}>{i + 1}</span>
              {checked.includes(i) && <Icon.Check />}
            </span>
            <span className="course-step-l">{s.chip}</span>
            {checked.includes(i) && <span className="sr">, checked</span>}
          </button>
        ))}
      </div>

      <div className="course-panel" ref={panelRef} tabIndex={-1} role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${stepIdx}`}>
        <div className="course-grid">
          {stage === 'lesson' ? (
            <>
              <div className="group course-lesson">
                <div className="course-lesson-main">
                  <div className="course-lesson-copy">
                    <p className="course-eyebrow">
                      Step {stepIdx + 1} of {STEP_COUNT} · {step.topic}
                    </p>
                    <h3 className="course-title">{step.hook}</h3>
                    <div className="course-body">{step.body}</div>
                  </div>
                  {(!step.lab || step.lab === 'odds') && (
                    <figure className="course-fig">
                      <CourseDiagram stepIdx={stepIdx} skim={skimText} />
                    </figure>
                  )}
                </div>
                <dl className="course-kpis">
                  {step.kpis.map(([k, v]) => (
                    <div className="course-kpi" key={k}>
                      <dt className="course-kpi-k">{k}</dt>
                      <dd className="course-kpi-v num">{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>

              {step.lab && <div className="course-lab-embed">{labs[step.lab]}</div>}
            </>
          ) : (
            <div className="group course-quiz">
              <div className="row between course-quiz-head">
                <p className="course-eyebrow">
                  Step {stepIdx + 1} of {STEP_COUNT} · {step.topic} · Quick check
                </p>
                <span className="course-status" data-tone={tone}>
                  {tone === 'success' && <Icon.Check />}
                  {status}
                </span>
              </div>
              <p className="course-q" id={`${uid}-q`}>
                {step.q}
              </p>
              <div className="course-opts" role="group" aria-labelledby={`${uid}-q`}>
                {step.choices.map((c, i) => (
                  <button
                    key={c.text}
                    type="button"
                    className="course-opt"
                    aria-pressed={pick === i}
                    data-verdict={pick === i ? (c.right ? 'right' : 'wrong') : undefined}
                    onClick={() => choose(i)}
                  >
                    <span className="course-opt-key" aria-hidden="true">
                      {LETTERS[i]}
                    </span>
                    <span>{c.text}</span>
                  </button>
                ))}
              </div>
              <div className="course-live" role="status">
                {picked ? (
                  <p className="note" data-tone={tone}>
                    <span className="sr">{picked.right ? 'Checked. ' : 'Try again. '}</span>
                    {picked.why}
                  </p>
                ) : (
                  <p className="note">Pick an answer to see the reasoning. You can try again.</p>
                )}
                {count === STEP_COUNT && (
                  <p className="note course-done" data-tone="success">
                    <Icon.Safe />
                    {stepIdx === STEP_COUNT - 1
                      ? `All ${STEP_COUNT} steps checked. Select Finish walkthrough below to open all four labs side by side.`
                      : `All ${STEP_COUNT} steps checked. Select Explore all labs above to test all four tools side by side.`}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="course-foot">
          <div className="row course-nav">
            {stage === 'lesson' ? (
              <>
                <button type="button" className="btn" data-size="sm" data-variant="ghost" disabled={stepIdx === 0} onClick={() => goToStep(stepIdx - 1)}>
                  <Icon.Back />
                  Previous
                </button>
                <button type="button" className="btn" data-size="sm" onClick={() => changeStage('check')}>
                  Quick check
                  <Icon.Chevron />
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn" data-size="sm" data-variant="ghost" onClick={() => changeStage('lesson')}>
                  <Icon.Back />
                  Back to lesson
                </button>
                {stepIdx === STEP_COUNT - 1 ? (
                  <button type="button" className="btn" data-size="sm" data-action="finish-course" disabled={!isChecked} onClick={onFinish}>
                    Finish walkthrough
                    <Icon.Check />
                  </button>
                ) : (
                  <button type="button" className="btn" data-size="sm" disabled={!isChecked} onClick={() => goToStep(stepIdx + 1)}>
                    Next step
                    <Icon.Chevron />
                  </button>
                )}
              </>
            )}
          </div>
          <div className="row course-ctas">
            {step.ctas?.map((c) => (
              <button key={c.label} type="button" className="btn" data-size="sm" data-variant="ghost" onClick={() => jump(c.go)}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
