import useAfter from '../lib/useAfter';

export const STEP_AFTER = 3000;

// What a long wait is doing, in one plain line, once it has run for three seconds. The space is taken from the start
// (by a hidden copy of the words, so a wrapped line fits too) and nothing moves when they appear. Say only what the
// app knows: never a stage or a percentage it can't see.
export default function StepLine({ text, active = true }) {
  const late = useAfter(active, STEP_AFTER);
  return (
    <span className="step-line c-meta">
      <span className="step-line-size" aria-hidden="true">{text}</span>
      <span className={late ? 'step-line-text is-late' : 'step-line-text'} aria-live="polite">{late ? text : ''}</span>
      <style jsx global>{`
        .step-line { display: grid; max-width: min(36ch, 100%); margin: 0; text-align: center; text-wrap: balance; }
        .step-line > span { grid-area: 1 / 1; }
        .step-line-size { visibility: hidden; }
        .step-line-text.is-late { animation: step-line-in 200ms var(--ease) both; }
        @keyframes step-line-in { from { opacity: 0; } to { opacity: 1; } }
        @media (prefers-reduced-motion: reduce) { .step-line-text.is-late { animation: none; } }
      `}</style>
    </span>
  );
}
