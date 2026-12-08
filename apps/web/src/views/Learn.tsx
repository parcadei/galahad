import { useEffect, useRef, useState } from 'react';
import { useFeed } from '../data/adapter';
import { useLeanReceipt, verifiedProofCount } from '../components/ProofSheet';
import { useApp } from '../store';
import { ViewIcon } from '../ui';
import { OddsGraph } from './ArbParlays';
import { FlowGuard } from './CrashLab';
import { ProofOfCloseInspector } from './lab/ProofOfClose';
import { CrashReplay } from './lab/Sigmoid';
import { QuantCrashCourse } from './learn/QuantCrashCourse';
import './lab.css';

const COURSE_OPEN_KEY = 'galahad.course.open.v2';
const COURSE_DONE_KEY = 'galahad.course.done.v2';

function readCourseFlag(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === '1' || (value !== '0' && fallback);
  } catch {
    return fallback;
  }
}

export function Learn() {
  const { snapshot } = useFeed();
  const { intent, setTicketSlot, openProofs } = useApp();
  const proofCount = verifiedProofCount(useLeanReceipt());
  const [courseOpen, setCourseOpen] = useState(() => readCourseFlag(COURSE_OPEN_KEY, true));
  const [courseDone, setCourseDone] = useState(() => readCourseFlag(COURSE_DONE_KEY, false));
  const [startFresh, setStartFresh] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const hasStagedArb = intent?.view === 'learn' && intent.legs.length > 0;
  const sol = snapshot.oracles.find((o) => o.symbol === 'SOL/USD');
  const closeMs = snapshot.pools.find((p) => p.symbol === 'SOL')?.expiryMs ?? Date.now();

  useEffect(() => {
    try {
      localStorage.setItem(COURSE_OPEN_KEY, courseOpen ? '1' : '0');
      localStorage.setItem(COURSE_DONE_KEY, courseDone ? '1' : '0');
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, [courseOpen, courseDone]);

  const changeMode = (open: boolean) => {
    setCourseOpen(open);
    headingRef.current?.focus();
  };

  return (
    <div className={hasStagedArb ? 'learn-page desk learn-desk' : 'learn-page'} data-component="learn-view">
      <div className="learn-stack">
        <header className="view-title learn-head">
          <div>
            <h1 ref={headingRef} tabIndex={-1}>How Galahad works</h1>
            <p>{courseOpen ? 'Nine short steps from leverage basics to live safety labs, each with a quick check.' : 'Test all four live safety labs in any order.'}</p>
          </div>
          <div className="row learn-head-acts">
            {!courseOpen && (
              <button type="button" className="btn" data-size="sm" data-action="open-course" onClick={() => {
                setStartFresh(courseDone);
                changeMode(true);
              }}>
                <ViewIcon.learn />
                <span>{courseDone ? 'Restart walkthrough' : 'Start walkthrough'}</span>
              </button>
            )}
            <button type="button" className="btn" data-size="sm" data-action="open-proofs" onClick={() => openProofs()}>
              <ViewIcon.proof />
              <span>{proofCount != null ? `${proofCount} verified proofs` : 'Verified proofs'}</span>
            </button>
          </div>
        </header>

        {courseOpen ? (
          <QuantCrashCourse
            spot={sol?.price}
            closeMs={closeMs}
            startFresh={startFresh}
            onFinish={() => {
              setCourseDone(true);
              changeMode(false);
            }}
            onExploreAll={() => changeMode(false)}
          />
        ) : (
          <div className="learn-bento">
            <OddsGraph />
            <FlowGuard />
            <div className="learn-labs-stack" data-tour="protect-stress-labs" data-component="protect-stress-labs">
              <CrashReplay />
              {sol && Number.isFinite(sol.price) && sol.price > 0 ? (
                <ProofOfCloseInspector spot={sol.price} closeMs={closeMs} />
              ) : (
                <section className="card" aria-label="Proof of Close">
                  <p className="small">Proof of Close needs a valid SOL/USD price to generate samples.</p>
                </section>
              )}
            </div>
          </div>
        )}
      </div>

      {hasStagedArb && (
        <aside className="desk-col" aria-label="Order">
          <div ref={setTicketSlot} className="ticket-slot" />
        </aside>
      )}
    </div>
  );
}
