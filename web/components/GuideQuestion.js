import { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import StudyAidPanel from './StudyAidPanel';

// One question over the outline: the one a missed quiz answer came from (?find=), or the guide's first (?learn=1).
// Explain opens Learn it your way when it's on, else asks the Tutor.
export default function GuideQuestion({ guide, pairs, index, style, aids, explaining = false, onAsk, onClose }) {
  const [open, setOpen] = useState(explaining);
  const pair = pairs[index];
  if (!pair) return null;
  return (
    <section className="c-card guide-question" aria-label="The question you came from">
      <header>
        <h2 className="guide-question-text">{pair.question}</h2>
        <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close question"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
      </header>
      <p className="c-study guide-question-answer">{pair.answer}</p>
      {pair.image && <img src={pair.image} alt="" />}
      {aids && open
        ? <StudyAidPanel guideId={guide.id} number={pair.index} style={style} onClose={() => setOpen(false)} section={{ ...pair, before: pairs[index - 1], after: pairs[index + 1], guideTitle: guide.title }} />
        : <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={() => (aids ? setOpen(true) : onAsk(pair))}><Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />Explain</button>}
      <style jsx>{`
        .guide-question { display: grid; gap: 12px; justify-items: start; padding: 24px 40px; }
        .guide-question > :global(*) { min-width: 0; max-width: 100%; }
        .guide-question > :global(.study-aid-panel) { justify-self: stretch; }
        header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; justify-self: stretch; }
        .guide-question-text { margin: 0; max-width: 68ch; padding-top: 6px; font: 600 var(--fs-20)/1.3 var(--font-sans); letter-spacing: 0; overflow-wrap: break-word; }
        .guide-question-answer { margin: 0; white-space: pre-wrap; }
        img { max-width: 100%; border-radius: var(--r-input); }
        @media (max-width: 767px) { .guide-question { padding: 18px; } }
      `}</style>
    </section>
  );
}
