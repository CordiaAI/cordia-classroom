import { useEffect, useRef, useState } from 'react';
import { Shapes, X } from 'lucide-react';
import { cardVisualsOn, makeCardVisual, visualsLeft } from '../lib/cardVisual';
import { cardsToDraw, hasPlace, MAX_PER_RUN, runSize } from '../lib/cardVisualsPlan.mjs';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import BodyPortal from './BodyPortal';
import CordiaLoader from './CordiaLoader';

// "Make visuals" for a whole card set (Write cards and Edit guide): one visual on the front of each card that has no
// picture yet, up to the visuals left this month and MAX_PER_RUN at a time, after a sheet that says how many it
// uses. They draw two at a time while the student keeps editing; each lands on its card as it's ready, and the set
// is saved with the page's own Create/Update. Claude visuals accounts only, like Make a visual on one card.
// onPicture({ index, term }, url, dark): put a drawing on that card (the page re-finds it if rows moved).
const AT_ONCE = 2;

export default function CardVisualsBulk({ pairs, onPicture, saveLabel = 'Update' }) {
  const [on, setOn] = useState(false);
  const [ask, setAsk] = useState(null); // { count, left, waiting } while the sheet is open
  const [run, setRun] = useState(null); // { total, done, failed, running, stopped }
  const [note, setNote] = useState('');
  const stop = useRef(false);
  const busy = useRef(false); // asking or drawing: a second press does nothing
  const alive = useRef(true);
  const latest = useRef(pairs);
  latest.current = pairs;
  const stopRef = useRef(null);
  const waiting = cardsToDraw(pairs);

  useEffect(() => {
    alive.current = true;
    cardVisualsOn().then(value => { if (alive.current) setOn(value); });
    // Leaving the page (Back included) stops the run: nothing more is drawn or paid for.
    return () => { alive.current = false; stop.current = true; };
  }, []);
  useEffect(() => { if (run?.running) stopRef.current?.focus({ preventScroll: true }); }, [run?.running]);

  // Leaving mid-run drops what hasn't been saved: the browser asks first.
  useEffect(() => {
    if (!run?.running) return undefined;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [run?.running]);

  async function open() {
    if (busy.current) return;
    busy.current = true;
    setNote('');
    setRun(null);
    const usage = await visualsLeft();
    busy.current = false;
    if (!alive.current) return;
    if (!usage) { setNote("Visuals can't be made right now. Try again in a minute."); return; }
    const count = runSize(waiting.length, usage.left);
    if (!count) { setNote("You've used this month's visuals."); return; }
    setAsk({ count, left: usage.left, waiting: waiting.length });
  }

  async function start(count) {
    if (busy.current) return;
    busy.current = true;
    setAsk(null);
    stop.current = false;
    const jobs = cardsToDraw(latest.current).slice(0, count);
    let done = 0;
    let failed = 0;
    let skipped = 0;
    setRun({ total: jobs.length, done, failed, skipped, running: true });
    let next = 0;
    async function worker() {
      while (next < jobs.length && !stop.current) {
        const job = jobs[next++];
        // The card was deleted or got a picture meanwhile: nothing to draw.
        if (!hasPlace(latest.current, job)) { skipped += 1; if (alive.current) setRun(previous => ({ ...previous, skipped })); continue; }
        try {
          const made = await makeCardVisual({ side: job.term, other: job.other });
          if (!alive.current) return;
          if (hasPlace(latest.current, job)) { onPicture(job, made.image, made.dark); done += 1; } else failed += 1;
        } catch (error) {
          failed += 1;
          // Out of visuals: nothing after this one can be drawn either.
          if (/this month's visuals/.test(error.message)) stop.current = true;
        }
        if (alive.current) setRun(previous => ({ ...previous, done, failed }));
      }
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, jobs.length) }, worker));
    busy.current = false;
    if (alive.current) setRun({ total: jobs.length, done, failed, running: false, stopped: stop.current });
  }

  if (!on || (!waiting.length && !run)) return null;
  const running = run?.running;
  return (
    <>
      {!running && waiting.length > 0 && (
        <button type="button" className="c-btn c-btn--quiet" onClick={open}><Shapes size={18} strokeWidth={1.75} aria-hidden="true" />Make visuals for all cards</button>
      )}
      {(run || note) && (
        <p className="card-visuals-status c-meta">
          {running ? (
            <>
              <CordiaLoader size={20} label="Drawing visuals" />
              <span>Drawing visuals: {run.done + run.failed + (run.skipped || 0)} of {run.total} done. Keep this page open.</span>
              <button ref={stopRef} type="button" className="c-btn c-btn--quiet" onClick={() => { stop.current = true; }}>Stop after these</button>
            </>
          ) : run ? (
            <span role="status">
              {run.done === 1 ? 'Added 1 visual' : `Added ${run.done} visuals`}
              {run.failed ? `; ${run.failed === 1 ? "1 couldn't" : `${run.failed} couldn't`} be drawn` : ''}
              {run.done ? `. Press ${saveLabel} to save ${run.done === 1 ? 'it' : 'them'}.` : '.'}
            </span>
          ) : <span role="status">{note}</span>}
        </p>
      )}
      {ask && <ConfirmSheet ask={ask} onClose={() => setAsk(null)} onStart={() => start(ask.count)} />}
      <style jsx>{`
        .card-visuals-status { flex-basis: 100%; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0; }
      `}</style>
    </>
  );
}

function ConfirmSheet({ ask, onClose, onStart }) {
  const dialogRef = useRef(null);
  useDialogFocus(dialogRef, onClose);
  const { count, left, waiting } = ask;
  return (
    <BodyPortal>
      <div className="c-scrim" onClick={() => { if (isTopDialog(dialogRef.current)) onClose(); }}>
        <div ref={dialogRef} tabIndex={-1} className="c-sheet card-visuals-ask" role="dialog" aria-modal="true" aria-labelledby="card-visuals-title" aria-describedby="card-visuals-copy" onClick={event => event.stopPropagation()}>
          <header className="c-sheet-head">
            <h2 id="card-visuals-title" className="c-title" tabIndex={-1} data-dialog-start>Make visuals</h2>
            <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>
          <p className="card-visuals-copy" id="card-visuals-copy">
            Cordia draws a visual for the front of {count === waiting ? (count === 1 ? 'the 1 card' : `all ${count} cards`) : `the first ${count} of ${waiting} cards`} without a picture.
            {' '}That uses up to {count} of the {left} visuals you have left this month.
            {count < waiting && count === MAX_PER_RUN ? ` It draws ${MAX_PER_RUN} at a time; press Make visuals for all cards again for the rest.` : ''}
          </p>
          <div className="card-visuals-actions">
            <button type="button" className="c-btn c-btn--secondary" onClick={onClose}>Cancel</button>
            <button type="button" className="c-btn c-btn--primary" onClick={onStart}>{count === 1 ? 'Make 1 visual' : `Make ${count} visuals`}</button>
          </div>
          <style jsx>{`
            .card-visuals-ask { display: grid; gap: 16px; width: min(440px, 100%); }
            .card-visuals-ask .c-sheet-head { margin-bottom: 0; }
            .card-visuals-copy { margin: 0; }
            .card-visuals-actions { display: flex; justify-content: flex-end; gap: 8px; }
          `}</style>
        </div>
      </div>
    </BodyPortal>
  );
}
