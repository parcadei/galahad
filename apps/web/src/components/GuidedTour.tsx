import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useApp, type ViewId } from '../store';
import { Icon } from '../ui';
import { VIEW_META } from './TopBar';

interface TourStep {
  view: ViewId;
  target: string;
  title: string;
  body: ReactNode;
  action: string;
  /** Confirmation once you try the action (defaults to DONE). */
  done?: string;
}

const DONE = 'Nice — saw it update';

/** One control per step, on the desk where it lives: before→after contrast, plain English, one live action. */
const STEPS: readonly TourStep[] = [
  {
    view: 'trade',
    target: 'position',
    title: 'Start unprotected, then turn on Shield',
    body: (
      <>
        We turned protection off for a second: a small drop wipes out all <b>$6,000</b>. Flip <b>Crash Shield On</b> here to watch your worst loss drop nearly in half.
      </>
    ),
    action: 'Flip Crash Shield On',
    done: 'Your worst loss just dropped!',
  },
  {
    view: 'trade',
    target: 'chart',
    title: 'Drag your green floor anywhere',
    body: (
      <>
        That green line is your safety floor: below it, a live $PREDICT bet pays out to offset your trade. Drag it up or down to trade cost against protection.
      </>
    ),
    action: 'Drag the green floor pill',
    done: 'Your worst case shifted!',
  },
  {
    view: 'trade',
    target: 'exit',
    title: 'Check if you can bail out fast',
    body: (
      <>
        Shield pays at expiry, so a sudden crash still needs a real exit. <b>Exit Safety</b> discounts the live order book for fake orders to show true exit depth.
      </>
    ),
    action: 'Slide Trusted depth to 10%',
  },
  {
    view: 'trade',
    target: 'ticket',
    title: 'Dry-run before risking a cent',
    body: (
      <>
        Set your margin, then hit <b>Simulate Order</b> to preview your route and fees first. Nothing is ever sent or signed without you.
      </>
    ),
    action: 'Click Simulate Order',
  },
  {
    view: 'predict',
    target: 'predict-sizing',
    title: "Size your bet so a streak can't wipe you",
    body: (
      <>
        Now on <b>Predict</b>: slide <b>Your odds</b> to what you think the true chance is. Galahad caps your bet size automatically (and you can tap <b>Browse 25 markets</b> anytime to switch).
      </>
    ),
    action: 'Slide Your odds left or right',
  },
  {
    view: 'learn',
    target: 'protect-odds',
    title: 'Spot odds that contradict each other',
    body: (
      <>
        Now on <b>How it works</b>: check whether linked SOL prices add up, or click <b>Scenario examples</b> at top-right to see a broken 107% market with locked-in profit.
      </>
    ),
    action: 'Click Scenario examples above',
    done: 'You found the broken-odds profit!',
  },
  {
    view: 'learn',
    target: 'protect-stress-labs',
    title: 'Crash replay & honest settlement',
    body: (
      <>
        See how Galahad&apos;s glidepath cuts bad debt from <b>−$42,796</b> to <b>$0</b> on an overnight price cliff, and click any sample in <b>Proof of Close</b> to verify missing data delays settlement instead of flipping it.
      </>
    ),
    action: 'Click Replay or tap any sample below',
    done: 'Verified crash replay and honest settlement!',
  },
  {
    view: 'portfolio',
    target: 'portfolio-lp',
    title: 'See honest pool returns',
    body: (
      <>
        Now on <b>Portfolio</b>. On $PREDICT, pool depositors earn <b>0% of swap fees</b>. Slide Deposit or toggle Creator rebate to see real returns.
      </>
    ),
    action: 'Slide Deposit or toggle rebate',
    done: 'Honest returns, zero hype!',
  },
  {
    view: 'profile',
    target: 'profile-crest',
    title: 'Track your Shield Tier & share plays',
    body: (
      <>
        Last stop: <b>Profile</b>. Every shielded run, bet preview, and risk preference lives here. Load sample activity or share any entry in one tap.
      </>
    ),
    action: 'Explore your Shield Tier card',
    done: 'Your desk is ready!',
  },
];

type Side = 'left' | 'right' | 'top' | 'bottom' | 'overlay';
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Place {
  top: number;
  left: number;
  /** Where the card sits relative to the spotlight; the caret points back at it. */
  side: Side;
  /** Caret offset along the card edge, px. */
  arrow: number;
}

const GAP = 12; // card ↔ spotlight
const EDGE = 12; // viewport margin
const HEAD = 68; // first row below the sticky header
const PAD = 6; // spotlight ring around the target
const CARD_W = 320;
const MOBILE_TOP = 62; // phone sheet top, under the 56px header
const ARROW_MIN = 20;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Place the card beside the spotlight (right, left, below, above), else over it; aim the caret at the visible target centre. */
function placeCard(b: Box | null, w: number, h: number, vw: number, vh: number, mobile: boolean): Place {
  if (!b)
    return {
      top: Math.max(HEAD, Math.round((vh - h) / 2)),
      left: Math.max(EDGE, Math.round((vw - w) / 2)),
      side: 'overlay',
      arrow: 0,
    };
  const cx = b.left + b.width / 2;
  const cy = (Math.max(b.top, HEAD) + Math.min(b.top + b.height, vh - EDGE)) / 2;
  const across = (side: Side, left: number): Place => {
    const top = Math.round(clamp(cy - h / 2, HEAD, vh - h - EDGE));
    return {
      side,
      left: Math.round(left),
      top,
      arrow: Math.round(clamp(cy - top, ARROW_MIN, h - ARROW_MIN)),
    };
  };
  const stacked = (side: Side, top: number): Place => {
    const left = Math.round(clamp(cx - w / 2, EDGE, vw - w - EDGE));
    return {
      side,
      left,
      top: Math.round(top),
      arrow: Math.round(clamp(cx - left, ARROW_MIN, w - ARROW_MIN)),
    };
  };

  if (mobile) {
    // Phones dock the sheet under the header or above the 5-tab safe-area bar, whichever side leaves the target clear.
    const lowTop = Math.max(MOBILE_TOP, vh - 102 - h);
    if (MOBILE_TOP + h + 4 <= b.top) return stacked('top', MOBILE_TOP);
    if (lowTop >= b.top + b.height + 4) return stacked('bottom', lowTop);
    return {
      ...stacked('top', cy > vh * 0.45 ? MOBILE_TOP : lowTop),
      side: 'overlay',
    };
  }
  if (b.left + b.width + GAP + w <= vw - EDGE) return across('right', b.left + b.width + GAP);
  if (b.left - GAP - w >= EDGE) return across('left', b.left - GAP - w);
  if (b.top + b.height + GAP + h <= vh - EDGE) return stacked('bottom', b.top + b.height + GAP);
  if (b.top - GAP - h >= HEAD) return stacked('top', b.top - GAP - h);
  return {
    side: 'overlay',
    left: Math.round(clamp(b.left + 8, EDGE, vw - w - EDGE)),
    top: Math.max(HEAD, vh - h - 18),
    arrow: 0,
  };
}

/** The visible part of the target, padded for the ring; null when it is off screen or not rendered. */
function visibleBox(el: HTMLElement | null, vw: number, vh: number): Box | null {
  const r = el?.getBoundingClientRect();
  if (!r || r.width === 0) return null;
  const left = Math.max(4, r.left - PAD);
  const top = Math.max(4, r.top - PAD);
  const right = Math.min(vw - 4, r.right + PAD);
  const bottom = Math.min(vh - 4, r.bottom + PAD);
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
}

/**
 * Scroll the least distance that shows the target under the header; a target taller than the screen lands top-first.
 * Phones park the target just below the docked sheet (cardH tall).
 */
function bringIntoView(el: HTMLElement, mobile: boolean, cardH: number) {
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight;
  const behavior: ScrollBehavior =
    window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reduceMotion === 'on' ? 'auto' : 'smooth';
  let dy = 0;
  if (mobile) {
    dy = r.top - Math.min(MOBILE_TOP + cardH + 18, vh * 0.55);
  } else if (r.top < HEAD || r.height > vh - EDGE - HEAD - 8) {
    dy = r.top - (HEAD + 8);
  } else if (r.bottom > vh - EDGE) {
    dy = r.bottom - (vh - EDGE - 12);
  }
  if (Math.abs(dy) > 36 || (!mobile && Math.abs(dy) > 4)) window.scrollBy({ top: dy, behavior });
}

/** Measures the spotlight and card placement; re-measures on scroll, resize and target resize. */
function useSpotlight(on: boolean, target: string, cardRef: RefObject<HTMLDivElement | null>, deps: readonly unknown[]) {
  const [state, setState] = useState<{
    box: Box | null;
    place: Place;
    mobile: boolean;
  }>({
    box: null,
    place: { top: 96, left: 24, side: 'overlay', arrow: 0 },
    mobile: typeof window !== 'undefined' && window.innerWidth <= 760,
  });

  useLayoutEffect(() => {
    if (!on) return;
    const find = () =>
      document.querySelector<HTMLElement>(`[data-tour="${target}"]`) ??
      document.querySelector<HTMLElement>(`[data-component="${target}"]`) ??
      (target === 'portfolio-lp' ? document.querySelector<HTMLElement>('[data-component="portfolio-equity"], .main section.card') : null);
    const measure = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const mobile = vw <= 760;
      const box = visibleBox(find(), vw, vh);
      const w = mobile ? vw - 24 : Math.min(CARD_W, vw - 24);
      const h = cardRef.current?.offsetHeight ?? 220;
      setState({ box, place: placeCard(box, w, h, vw, vh, mobile), mobile });
    };
    measure();
    // After the frame: App resets scroll on a desk switch in its own effect, so scroll once that has run.
    const raf = requestAnimationFrame(() => {
      const el = find();
      if (el instanceof HTMLDetailsElement && !el.open) el.open = true;
      if (el) bringIntoView(el, window.innerWidth <= 760, cardRef.current?.offsetHeight ?? 220);
      measure();
    });
    const t = window.setTimeout(measure, 420);
    const el = find();
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
    // deps: the caller's step, desk and sidebar keys
  }, [on, target, ...deps]);

  return state;
}

/** True once you press, change or type inside the spotlighted target on this step. */
function useTried(on: boolean, target: string, idx: number) {
  const [mask, setMask] = useState(0);
  useEffect(() => {
    if (!on) {
      setMask(0);
      return;
    }
    const hit = (e: Event) => {
      if (e.target instanceof Element && e.target.closest(`[data-tour="${target}"], [data-component="${target}"]`)) {
        setMask((m) => m | (1 << idx));
      }
    };
    const kinds = ['pointerdown', 'change', 'keydown'] as const;
    kinds.forEach((k) => document.addEventListener(k, hit, true));
    return () => kinds.forEach((k) => document.removeEventListener(k, hit, true));
  }, [on, target, idx]);
  return ((mask >> idx) & 1) === 1;
}

/** Escape closes; ← → move between steps unless you are using a slider or field inside the page. */
function useTourKeys(on: boolean, go: (d: number) => void, close: () => void) {
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.target instanceof Element && e.target.closest('input, select, textarea, [role="slider"]')) return;
      e.preventDefault();
      go(e.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on, go, close]);
}

/** Pauses the tour while a native modal <dialog open> sits on top (e.g. the Simulation drawer). */
function useModalOpen(on: boolean) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!on) {
      setOpen(false);
      return;
    }
    const sync = () => setOpen(Boolean(document.querySelector('dialog[open]')));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.body, {
      attributes: true,
      subtree: true,
      childList: true,
      attributeFilter: ['open'],
    });
    return () => obs.disconnect();
  }, [on]);
  return open;
}

/**
 * Nine-step spotlight walk across Trade → Predict → How it works → Portfolio → Profile. Each step switches to its desk,
 * points a caret from the card at one live control, and confirms the moment you try it.
 */
export function GuidedTour() {
  const { tourOpen, closeTour, view, setView, sidebarCollapsed, shieldOn, setShieldOn } = useApp();
  const [idx, setIdx] = useState(0);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const shieldRef = useRef(shieldOn);
  const prevShieldRef = useRef(shieldOn);
  shieldRef.current = shieldOn;
  const step = STEPS[idx];
  const modalOpen = useModalOpen(tourOpen);
  const live = tourOpen && !modalOpen;
  const close = useCallback(() => {
    setShieldOn(prevShieldRef.current);
    closeTour(true);
  }, [closeTour, setShieldOn]);
  const go = useCallback((d: number) => setIdx((i) => clamp(i + d, 0, STEPS.length - 1)), []);
  const tried = useTried(tourOpen, step.target, idx);
  const { box, place, mobile } = useSpotlight(live, step.target, cardRef, [idx, view, sidebarCollapsed]);
  useTourKeys(live, go, close);

  // Start Step 1 unprotected so the user feels the before → after Shield drop; restore prior Shield state on close.
  useEffect(() => {
    if (!tourOpen) return;
    const prev = document.activeElement as HTMLElement | null;
    prevShieldRef.current = shieldRef.current;
    setShieldOn(false);
    const t = window.setTimeout(() => cardRef.current?.focus({ preventScroll: true }), 40);
    return () => {
      window.clearTimeout(t);
      setIdx(0);
      setShieldOn(prevShieldRef.current);
      prev?.focus?.({ preventScroll: true });
    };
  }, [tourOpen, setShieldOn]);

  // Each step lives on one desk; advancing past Step 1 guarantees Shield is back ON for the green floor demo.
  useEffect(() => {
    if (!tourOpen) return;
    if (view !== STEPS[idx].view) setView(STEPS[idx].view);
    if (idx >= 1) setShieldOn(true);
    // deps leave out `view` on purpose: follow the step, not the desk
  }, [tourOpen, idx, setShieldOn]);

  if (!live) return null;
  const last = idx === STEPS.length - 1;

  return (
    <div className="tour-layer" role="dialog" aria-modal="false" aria-label={`Galahad walkthrough, step ${idx + 1} of ${STEPS.length}`}>
      {box ? <div className="tour-spot" aria-hidden="true" style={box} /> : <div className="tour-dim" aria-hidden="true" />}
      <div
        ref={cardRef}
        tabIndex={-1}
        className="tour-card"
        data-side={place.side}
        data-mobile={mobile || undefined}
        style={
          {
            top: place.top,
            left: place.left,
            '--arrow-pos': `${place.arrow}px`,
          } as CSSProperties
        }
      >
        <div className="tour-head">
          <span className="tour-desk">{VIEW_META[step.view].label}</span>
          <span className="tour-count num">
            {idx + 1} / {STEPS.length}
          </span>
          <button type="button" className="icon-btn" data-size="sm" aria-label="Close walkthrough" onClick={close}>
            <Icon.Close />
          </button>
        </div>
        <div className="tour-progress" aria-hidden="true">
          <i style={{ width: `${((idx + 1) / STEPS.length) * 100}%` }} />
        </div>
        <h3>{step.title}</h3>
        <p className="small">{step.body}</p>
        <p className="tour-act" data-done={tried || undefined} aria-live="polite">
          <span className="tour-act-ic" aria-hidden="true">
            {tried ? <Icon.Check /> : <Icon.Chevron />}
          </span>
          {tried ? (step.done ?? DONE) : step.action}
        </p>
        <div className="tour-foot">
          <button type="button" className="link-btn micro" onClick={close}>
            Skip tour
          </button>
          <span className="sp" />
          {idx > 0 && (
            <button type="button" className="btn" data-size="sm" data-variant="ghost" onClick={() => go(-1)}>
              Back
            </button>
          )}
          <button type="button" className="btn" data-size="sm" onClick={() => (last ? close() : go(1))}>
            {last ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}
