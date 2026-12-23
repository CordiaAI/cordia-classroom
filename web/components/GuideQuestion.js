import { useState } from 'react';
import { Check, ListTree, Sparkles, X } from 'lucide-react';
import StudyAidPanel from './StudyAidPanel';
import { walkthroughEvent } from '../lib/walkthrough';

// One of the guide's questions with its answer, Got it and Explain. In the Questions list under the outline, and as a
// card over the outline (onClose) for the question a missed quiz answer came from (?find=) or the first one (?learn=1).
// onShow, when the outline covers it, goes to that line. Explain opens Learn it your way when it's on, else asks the Tutor. Got it only ever adds: progress never goes back.
export default function GuideQuestion({ guide, pairs, index, style, aids, got = false, onGot, explaining = false, onAsk, onClose, onShow }) {
  const [open, setOpen] = useState(explaining);
  const pair = pairs[index];
  if (!pair) return null;
  const Tag = onClose ? 'section' : 'li';
  const Heading = onClose ? 'h2' : 'h4';
  return (
    <Tag className={'guide-question' + (onClose ? ' c-card' : '')} aria-label={onClose ? 'The question you came from' : undefined}>
      <header>
        <Heading className="guide-question-text">{pair.question}</Heading>
        {onClose && <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close question"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>}
      </header>
      <p className="c-study guide-question-answer">{pair.answer}</p>
      {pair.image && <img src={pair.image} alt="" />}
      <div className="guide-question-actions">
        <button type="button" className={'c-btn c-btn--secondary c-btn--sm guide-got' + (got ? ' is-got' : '')} aria-pressed={got} onClick={() => onGot(index)}><Check size={16} strokeWidth={got ? 2.5 : 1.75} aria-hidden="true" />Got it</button>
        <button type="button" className="c-btn c-btn--secondary c-btn--sm" aria-expanded={aids ? open : undefined} onClick={() => { walkthroughEvent('explain'); if (aids) setOpen(value => !value); else onAsk(pair); }}><Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />Explain</button>
        {onShow && <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={onShow}><ListTree size={16} strokeWidth={1.75} aria-hidden="true" />Show in outline</button>}
      </div>
      {aids && open && <StudyAidPanel guideId={guide.id} number={pair.index} style={style} onClose={() => setOpen(false)} section={{ ...pair, before: pairs[index - 1], after: pairs[index + 1], guideTitle: guide.title }} />}
      <style jsx>{`
        .guide-question { display: grid; gap: 12px; justify-items: start; overflow-wrap: anywhere; list-style: none; }
        .guide-question.c-card { padding: 24px 40px; }
        .guide-question > :global(*) { min-width: 0; max-width: 100%; }
        .guide-question > :global(.study-aid-panel) { justify-self: stretch; }
        header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; justify-self: stretch; }
        .guide-question-text { margin: 0; max-width: 68ch; font: 600 var(--fs-17)/1.4 var(--font-sans); letter-spacing: 0; }
        .c-card .guide-question-text { padding-top: 6px; font: 600 var(--fs-20)/1.3 var(--font-sans); }
        .guide-question-answer { margin: 0; max-width: 68ch; white-space: pre-wrap; }
        img { max-width: 100%; border-radius: var(--r-input); }
        .guide-question-actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .guide-got.is-got { color: var(--success); }
        .guide-got.is-got :global(svg) { animation: got-tick 300ms var(--ease); }
        @keyframes got-tick { from { transform: scale(0.6); } }
        @media (prefers-reduced-motion: reduce) { .guide-got.is-got :global(svg) { animation: none; } }
        @media (max-width: 767px) { .guide-question.c-card { padding: 18px; } }
      `}</style>
    </Tag>
  );
}
