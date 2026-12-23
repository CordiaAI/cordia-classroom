import { useEffect, useRef } from 'react';
import { Layers, MessageCircle } from 'lucide-react';
import HighlightMenu, { useTextSelection } from './HighlightMenu';
import { walkthroughEvent } from '../lib/walkthrough';
import { finishTip } from '../lib/tips';

const ITEMS = [
  { kind: 'ask', label: 'Ask', Icon: MessageCircle },
  { kind: 'card', label: 'Make card', Icon: Layers },
];

// Text the student can highlight to Ask or Make card, outside the outline itself: the guide's questions and answers.
export default function HighlightArea({ onSelection, children }) {
  const rootRef = useRef(null);
  const [selection, setSelection, dismiss] = useTextSelection(rootRef);
  const selected = Boolean(selection);
  useEffect(() => { if (selected) { walkthroughEvent('selection'); finishTip('highlight'); } }, [selected]);

  function act(kind) {
    const text = selection?.text;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    if (text) onSelection(kind, text);
  }

  return (
    <div ref={rootRef} style={{ minWidth: 0 }}>
      {children}
      <HighlightMenu selection={selection} items={ITEMS} lead="ask" onAction={act} onDismiss={dismiss} columnRef={rootRef} />
    </div>
  );
}
