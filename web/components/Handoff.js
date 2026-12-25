import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../lib/motion';

const FADE_MS = 260; // styles/controls-motion.css, handoff-out

// A skeleton that becomes its content: the content arrives in the very place the skeleton holds, and the skeleton
// dissolves over it, so there is no empty frame between them and nothing moves. The skeleton has to be drawn at the
// content's size (components/PlanSkeleton.js). Content that is there from the start just shows.
export default function Handoff({ ready, skeleton, children }) {
  const waited = useRef(!ready);
  const [leaving, setLeaving] = useState(!ready);
  useEffect(() => {
    if (!ready) { waited.current = true; setLeaving(true); return undefined; }
    if (!waited.current) return undefined;
    const timer = setTimeout(() => { waited.current = false; setLeaving(false); }, prefersReducedMotion() ? 0 : FADE_MS);
    return () => clearTimeout(timer);
  }, [ready]);
  return (
    <div className="handoff">
      {ready && <div className={'handoff-content' + (leaving ? ' is-arriving' : '')}>{children}</div>}
      {(!ready || leaving) && <div className={'handoff-skeleton' + (ready ? ' is-leaving' : '')} inert={ready || undefined} aria-hidden={ready || undefined}>{skeleton}</div>}
    </div>
  );
}
