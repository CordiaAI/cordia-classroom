import { useEffect, useRef, useState } from 'react';
import { useWorkingMark } from './CordiaLoader';

const DONE_MS = 1400;

// A button that turns into its own progress: pressed, it closes to a ring that turns while the work runs, then opens
// again on a check. Work that ends within 300ms never shows the ring (CordiaLoader useWorkingMark).
//   busy, busyLabel   the work is running, and what a screen reader hears meanwhile
//   done, doneLabel   it worked (leave both out where the button goes away when it is done)
// While busy it ignores presses but stays focusable, so the keyboard keeps its place.
export default function ProgressButton({ busy, busyLabel, done = false, doneLabel = '', disabled = false, className = 'c-btn c-btn--primary', type = 'button', onClick, children, ...rest }) {
  const ring = useWorkingMark(busy);
  const [showDone, setShowDone] = useState(false);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) { wasBusy.current = true; setShowDone(false); return undefined; }
    if (ring || !wasBusy.current) return undefined;
    wasBusy.current = false;
    if (!done || !doneLabel) return undefined;
    setShowDone(true);
    return undefined;
  }, [busy, ring, done, doneLabel]);
  useEffect(() => {
    if (!showDone) return undefined;
    const timer = setTimeout(() => setShowDone(false), DONE_MS);
    return () => clearTimeout(timer);
  }, [showDone]);
  const face = ring ? 'busy' : showDone ? 'done' : 'idle';
  const working = busy || ring;
  return (
    <button {...rest} type={type} className={`${className} progress-btn`} data-face={face} disabled={disabled && !working && !showDone}
      aria-disabled={working || undefined} aria-busy={working || undefined}
      onClick={event => { if (working || showDone) { event.preventDefault(); return; } onClick?.(event); }}>
      <span className="progress-btn-idle" aria-hidden={face !== 'idle' || undefined}>{children}</span>
      {face === 'busy' && (
        <span className="progress-btn-over">
          <svg className="progress-btn-ring" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="8.5" /><circle cx="11" cy="11" r="8.5" pathLength="100" /></svg>
          <span className="sr-only">{busyLabel}</span>
        </span>
      )}
      {face === 'done' && (
        <span className="progress-btn-over">
          <svg className="progress-btn-check" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" pathLength="100" /></svg>{doneLabel}
        </span>
      )}
    </button>
  );
}
