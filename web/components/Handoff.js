import { useRef, useState } from 'react';
import { still } from '../lib/physics/engine.mjs';
import { Handoff as Writing } from '../lib/physics/handoff.mjs';
import useMover, { useIsoLayoutEffect } from '../lib/physics/useMover';

// A skeleton that becomes its content: the content arrives in the very place the skeleton holds, and each bar writes
// the line it stood for (lib/physics/handoff.mjs). The skeleton has to be drawn at the content's size, with its bars
// marked data-bone (components/PlanSkeleton.js). Content that is there from the start just shows.
export default function Handoff({ ready, skeleton, children }) {
  const waited = useRef(!ready);
  const [writing, setWriting] = useState(!ready);
  const root = useRef(null);
  const content = useRef(null);
  const layer = useRef(null);
  const motion = useMover(() => new Writing({ root: root.current, content: content.current, layer: layer.current, onDone: () => setWriting(false) }));
  useIsoLayoutEffect(() => {
    if (!ready) { waited.current = true; setWriting(true); return; }
    if (!waited.current) return;
    waited.current = false;
    if (still()) { setWriting(false); return; }
    motion().content = content.current;
    motion().start();
  }, [ready, motion]);
  return (
    <div ref={root} className="handoff">
      {ready && <div ref={content}>{children}</div>}
      {(!ready || writing) && <div className={'handoff-skeleton' + (ready ? ' is-leaving' : '')} inert={ready || undefined} aria-hidden={ready || undefined}>{skeleton}</div>}
      <div ref={layer} className="handoff-bars" aria-hidden="true" />
    </div>
  );
}
