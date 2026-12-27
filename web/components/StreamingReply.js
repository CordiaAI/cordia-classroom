import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { RotateCcw, Square } from 'lucide-react';
import AcademicInfinityMark from './AcademicInfinityMark';
import { drawable, nextShown, wholeWords } from '../lib/tutorStream.mjs';

const FOLLOW_PX = 120; // this close to the end of the chat, the student is reading along

// The characters of `text` to show now: it writes toward the whole text a frame at a time. Reduced motion shows it as it arrives.
function useWriting(text) {
  const [shown, setShown] = useState(0);
  const target = text.length;
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setShown(target); return undefined; }
    let frame = 0;
    const tick = () => setShown(current => {
      const next = current > target ? target : nextShown(current, target);
      if (next < target) frame = requestAnimationFrame(tick);
      return next;
    });
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return wholeWords(text, Math.min(shown, target));
}

// The answer while it is written (lib/tutorStream.mjs), in place of "thinking" (children) once there are words; the saved reply takes
// its place. When the rest never came, a line says so, with Retry.
// hidden: the standing 988 reply is on screen, so nothing moves above it: "thinking" shows until the answer is done.
export default function StreamingReply({ tutor, avatar, hidden, draw, children }) {
  const live = useSyncExternalStore(tutor.live.subscribe, tutor.live.snapshot, tutor.live.snapshot);
  const { cut } = tutor;
  const text = hidden ? '' : cut?.text || live.text;
  const length = useWriting(text);
  const shown = drawable(text.slice(0, cut ? undefined : length));
  const rootRef = useRef(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => { tutor.live.shown = length; }, [length]);

  // The chat follows the words only while the student is at its end: scrolling up to read is left alone.
  const height = useRef(0);
  useEffect(() => {
    const thread = rootRef.current?.closest('.cordia-tutor-messages');
    if (!thread) return;
    const was = height.current || thread.scrollHeight;
    height.current = thread.scrollHeight;
    tutor.live.following = was - thread.scrollTop - thread.clientHeight < FOLLOW_PX;
    if (tutor.live.following) thread.scrollTop = thread.scrollHeight;
  }, [shown, cut]);

  if (!shown.trim()) return tutor.busy ? children : null;

  async function retry() {
    setAsking(true);
    await tutor.retryAnswer();
    setAsking(false);
  }
  return (
    <div ref={rootRef} className="cordia-tutor-message ai" aria-busy={!cut}>
      {avatar && <span className="cordia-tutor-avatar" aria-hidden="true"><AcademicInfinityMark title="" /></span>}
      <div className={`cordia-tutor-body${cut || live.stopped ? '' : ' is-writing'}`}>{draw(shown)}</div>
      {cut && (
        <div className="tutor-cut" role="status">
          <span className="c-meta">This answer was cut off. Here is what arrived.</span>
          <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={retry} disabled={asking}>
            <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />Retry
          </button>
        </div>
      )}
    </div>
  );
}

// Stop, beside Send in the message box while an answer is written. Send shows again as soon as something is typed.
export function StopButton({ tutor, className }) {
  const live = useSyncExternalStore(tutor.live.subscribe, tutor.live.snapshot, tutor.live.snapshot);
  if (!tutor.canStop || tutor.cut || !live.text || live.whole || live.stopped) return null;
  function stop(event) {
    if (!event.detail) event.currentTarget.parentElement.parentElement.querySelector('textarea, input')?.focus(); // from the keyboard: this button goes
    tutor.stopAnswer();
  }
  return (
    <button type="button" className={`${className} is-stop`} aria-label="Stop" onClick={stop}>
      <Square size={13} fill="currentColor" strokeWidth={0} aria-hidden="true" />
    </button>
  );
}
