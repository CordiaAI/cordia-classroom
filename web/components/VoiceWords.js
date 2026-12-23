import TutorThinking from './TutorThinking';
import CrisisReply from './CrisisReply';

// Voice mode's words, whatever holds them (components/VoiceMode.js lays them out): what the student said, small, over what
// the Tutor is saying, large; T4b's thinking line while it works; the spoken quiz's place and verdict; the 988 card for a
// crisis reply; or what is wrong with the microphone. The buttons are in components/VoiceControls.js.

export default function VoiceWords({ voice, thinking, help, steps }) {
  const { phase, heard, sent, said, quiz, crisis } = voice;
  const live = phase === 'listening' && !said; // the student is talking: their words are the large ones
  const tutor = { thinking };
  // One size per sentence: a long one is set a step smaller, so it stays inside the window.
  const long = (live ? heard : said).length > 120;

  return (
    <div className={`voice-words${long ? ' is-long' : ''}`}>
      {quiz && (
        <p className="voice-quiz" aria-label="Spoken quiz">
          <span className="voice-quiz-title">{quiz.title ? `Quiz: ${quiz.title}` : 'Quiz'}</span>
          <span className="voice-quiz-step">{quiz.offer ? 'Summary offered' : quiz.progress}</span>
        </p>
      )}
      {/* What was heard, read out once when Thinking starts (the captions below change too often to be live). */}
      <p className="sr-only" aria-live="polite" aria-atomic="true">{sent ? `You said: ${sent}` : ''}</p>

      {phase === 'blocked' ? (
        <div className="voice-problem" role="alert">
          <h3 className="voice-problem-title">{help.title}</h3>
          <p className="voice-problem-text">{help.text}</p>
          {steps.length > 0 && <ol className="voice-problem-steps">{steps.map(step => <li key={step}>{step}</li>)}</ol>}
        </div>
      ) : (
        <div className="voice-captions">
          {/* Keyed by size, so the words fade in again when they go from large (talking) to small (sent) instead of jumping. */}
          {heard && <p key={live ? 'live' : 'sent'} className={`voice-caption is-you${live ? ' is-live' : ''}`}><span className="sr-only">You: </span><span className="voice-heard">{heard}</span></p>}
          {crisis ? <div className="voice-crisis"><CrisisReply text={crisis} /></div> : <p className="voice-caption is-tutor">
            {(phase === 'thinking' || said) && <span className="sr-only">Tutor: </span>}
            {quiz?.verdict && said && phase !== 'thinking' ? <span className={`voice-verdict is-${quiz.verdict.split(' ')[0].toLowerCase()}`}>{quiz.verdict}</span> : null}
            {phase === 'thinking'
              ? <span className="voice-thinking"><TutorThinking steps={tutor.thinking?.steps} lines={tutor.thinking?.lines} mark={false} /></span>
              : said && <span key={said} className="voice-said">{said}</span>}
          </p>}
        </div>
      )}

      <style jsx>{`
        .voice-words { display: grid; justify-items: center; gap: 12px; width: 100%; text-align: center; }
        .voice-captions { display: grid; justify-items: center; gap: 12px; width: 100%; }
        .voice-caption { display: grid; justify-items: center; gap: 12px; margin: 0; max-width: 100%; }

        .voice-said, .voice-thinking, .is-live .voice-heard {
          color: var(--ink); font: 400 2.375rem/1.28 var(--font-display); letter-spacing: -0.012em; overflow-wrap: anywhere; text-wrap: balance; scroll-margin-bottom: 28px;
        }
        .is-long :is(.voice-said, .is-live .voice-heard) { font-size: 1.75rem; line-height: 1.36; letter-spacing: -0.008em; }
        .voice-said, .is-you { animation: voice-said-in 150ms var(--ease) both; }
        .voice-thinking { display: flex; justify-content: center; min-width: 0; color: var(--muted-strong); }
        .voice-heard { max-width: 600px; color: var(--muted-strong); font: 500 var(--fs-17)/1.5 var(--font-sans); overflow-wrap: anywhere; text-wrap: pretty; scroll-margin-bottom: 28px; }
        .is-live .voice-heard { max-width: none; }

        /* A spoken quiz: its name and place on one quiet line over the words. */
        .voice-quiz { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 12px; margin: 0; max-width: 100%; color: var(--muted-strong); font: 500 var(--fs-15)/1.4 var(--font-sans); font-variant-numeric: tabular-nums; }
        .voice-quiz-title { overflow-wrap: anywhere; }
        .voice-quiz-step { color: var(--ink); font-weight: 600; }
        .voice-verdict { padding: 6px 13px; border-radius: var(--r-pill); background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); color: var(--muted-strong); font: 600 var(--fs-15)/1 var(--font-sans); animation: voice-said-in 150ms var(--ease) both; }
        .voice-verdict.is-right { background: var(--selected-glass); box-shadow: var(--selected-glass-shadow); color: var(--olive-ink); }

        .voice-crisis { width: 100%; max-width: 600px; text-align: left; }
        .voice-crisis :global(.crisis-reply) { margin: 0; }

        .voice-problem { display: grid; gap: 8px; width: 100%; max-width: 560px; text-align: left; text-wrap: pretty; }
        .voice-problem-title { margin: 0; color: var(--ink); font: 500 var(--fs-28)/1.25 var(--font-display); }
        .voice-problem-text { margin: 0; color: var(--muted-strong); font: 500 var(--fs-17)/1.5 var(--font-sans); }
        .voice-problem-steps { margin: 0; padding-left: 1.25em; color: var(--ink); font: 500 var(--fs-17)/1.6 var(--font-sans); }

        @media (max-width: 520px), (max-height: 720px) {
          .voice-said, .voice-thinking, .is-live .voice-heard, .is-long :is(.voice-said, .is-live .voice-heard) { font-size: 1.5rem; line-height: 1.36; letter-spacing: 0; }
        }
        /* Each new sentence fades in, so the eye sees the caption move on. */
        @keyframes voice-said-in { from { opacity: 0; } to { opacity: 1; } }
        @media (prefers-reduced-motion: reduce) { .voice-said, .is-you, .voice-verdict { animation: none; } }
      `}</style>
    </div>
  );
}
