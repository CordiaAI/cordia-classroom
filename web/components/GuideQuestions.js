import { useMemo, useRef, useState } from 'react';
import { ChevronDown, Layers, MessageCircle } from 'lucide-react';
import { gotCount, questionTopics } from '../lib/guideQuestions.mjs';
import GuideQuestion from './GuideQuestion';
import HighlightMenu, { useTextSelection } from './HighlightMenu';

const MENU_ITEMS = [
  { kind: 'ask', label: 'Ask', Icon: MessageCircle },
  { kind: 'card', label: 'Make card', Icon: Layers },
];

// Every question of the guide, under the outline it belongs to: one quiet row per topic that opens to its questions,
// each with Got it and Explain. `got` holds the ticked questions' indexes; `progress` is the guide's saved 0-1.
export default function GuideQuestions({ guide, pairs, got, progress = 0, onGot, style, aids, onAsk, onSelection }) {
  const groups = useMemo(() => questionTopics(guide.notes, pairs), [guide.notes, guide.study_guide]);
  const [open, setOpen] = useState(() => new Set(groups.length === 1 ? [groups[0].topic] : []));
  const rootRef = useRef(null);
  const [selection, setSelection, dismiss] = useTextSelection(rootRef);
  // By topic name, so the same one stays open when the outline is edited.
  const toggle = topic => setOpen(current => { const next = new Set(current); if (!next.delete(topic)) next.add(topic); return next; });

  function act(kind) {
    const text = selection?.text;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    if (text) onSelection(kind, text);
  }

  return (
    <section ref={rootRef} id="guide-questions" className="c-card guide-questions" aria-labelledby="guide-questions-title">
      <header>
        <h2 id="guide-questions-title" className="c-section-title">Questions</h2>
        <span className="c-meta guide-questions-count" role="status">{gotCount(got.size, progress, pairs.length)} of {pairs.length} got it</span>
      </header>
      <ul className="groups">
        {groups.map((group, at) => {
          const done = group.indexes.filter(index => got.has(index)).length;
          const total = group.indexes.length;
          const shown = open.has(group.topic);
          return (
            <li key={at}>
              <h3>
                <button type="button" className="group" aria-expanded={shown} aria-controls={`guide-questions-${at}`} onClick={() => toggle(group.topic)}>
                  <span className="group-name">{group.topic || (groups.length === 1 ? 'All questions' : 'More questions')}</span>
                  <span className="c-meta">{done ? `${done} of ${total} got it` : `${total} ${total === 1 ? 'question' : 'questions'}`}</span>
                  <ChevronDown size={20} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </h3>
              {shown && (
                <ol id={`guide-questions-${at}`} className="group-list">
                  {group.indexes.map(index => (
                    <GuideQuestion key={index} guide={guide} pairs={pairs} index={index} style={style} aids={aids} got={got.has(index)} onGot={onGot} onAsk={onAsk} />
                  ))}
                </ol>
              )}
            </li>
          );
        })}
      </ul>
      <HighlightMenu selection={selection} items={MENU_ITEMS} lead="ask" onAction={act} onDismiss={dismiss} columnRef={rootRef} />
      <style jsx>{`
        .guide-questions { display: grid; gap: 12px; min-width: 0; padding: 24px 40px; scroll-margin-top: calc(var(--bar-h) + 16px); }
        header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 16px; }
        header h2 { margin: 0; }
        .guide-questions-count, .group .c-meta { font-variant-numeric: tabular-nums; }
        .groups { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; margin: 0 -12px; padding: 0; list-style: none; }
        h3 { margin: 0; font: inherit; }
        .group { display: grid; grid-template-columns: minmax(0, 1fr) auto 20px; gap: 12px; align-items: center; width: 100%; min-height: 44px; padding: 10px 12px; border: 0; border-radius: var(--r-input); background: none; color: var(--ink); text-align: left; font: 600 var(--fs-15)/1.4 var(--font-sans); cursor: pointer; }
        .group-name { font-size: var(--fs-17); overflow-wrap: anywhere; }
        .group :global(svg) { color: var(--muted); transition: transform var(--dur) var(--ease); }
        .group[aria-expanded='true'] :global(svg) { transform: rotate(180deg); }
        @media (hover: hover) { .group:hover { background: var(--olive-tint); } }
        .group-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 28px; margin: 0; padding: 12px 12px 24px; list-style: none; }
        @media (prefers-reduced-motion: reduce) { .group :global(svg) { transition: none; } }
        @media (max-width: 767px) { .guide-questions { padding: 18px; } }
      `}</style>
    </section>
  );
}
