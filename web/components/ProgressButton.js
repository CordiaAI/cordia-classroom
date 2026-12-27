import { useEffect, useRef, useState } from 'react';
import { ProgressMotion } from '../lib/physics/progress.mjs';
import useMover from '../lib/physics/useMover';

// A button that turns into its own progress (lib/physics/progress.mjs): its edge fills while the work runs, and it opens
// again on a tick and the done word.
//   busy, busyLabel   the work is running, and what a screen reader hears meanwhile
//   value             0 to 100 when the work knows how far it is; without it a part of the edge goes round
//   done, doneLabel   it worked (leave both out where the button goes away when it is done)
//   upload            the mark inside is an arrow going up that bends into the tick
// While busy it ignores presses (the done word doesn't stop the next one) but stays focusable, so the keyboard keeps its place.
export default function ProgressButton({ busy, busyLabel, value = null, done = false, doneLabel = '', upload = false, disabled = false, className = 'c-btn c-btn--primary', type = 'button', onClick, children, ...rest }) {
  const root = useRef(null);
  const parts = useRef({});
  const part = name => node => { parts.current[name] = node; };
  const [face, setFace] = useState('idle'); // idle | busy | done
  const motion = useMover(() => new ProgressMotion(root.current, parts.current, { arrow: upload, onFace: setFace }));
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) { wasBusy.current = true; motion().start(value); return; }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    motion().finish(done, doneLabel);
  }, [busy, value, done, doneLabel, motion]);
  const working = busy || face === 'busy';
  return (
    <button {...rest} ref={root} type={type} className={`${className} progress-btn`} data-face={face} disabled={disabled && !working && face === 'idle'}
      aria-disabled={working || undefined} aria-busy={working || undefined}
      onClick={event => { if (working || disabled) { event.preventDefault(); return; } onClick?.(event); }}>
      <span ref={part('over')} className="progress-btn-over" aria-hidden="true">
        <span ref={part('face')} className={`${className} progress-btn-face`} />
        <span ref={part('tint')} className="progress-btn-tint" />
        <svg ref={part('ring')} className="progress-btn-ring"><path pathLength="100" /><path pathLength="100" /></svg>
        <span ref={part('clip')} className="progress-btn-clip"><span ref={part('word')} className="progress-btn-word" /></span>
        <svg ref={part('mark')} className="progress-btn-mark" width="20" height="20" viewBox="0 0 24 24"><path /></svg>
      </span>
      <span ref={part('idle')} className="progress-btn-idle" aria-hidden={face !== 'idle' || undefined}>{children}</span>
      <span className="sr-only">{working ? busyLabel : face === 'done' ? doneLabel : ''}</span>
    </button>
  );
}
