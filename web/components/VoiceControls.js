import { Mic, MicOff, X } from 'lucide-react';

// Voice mode's one bar of controls, whatever it sits in (components/VoiceMode.js lays it out): the microphone button, the
// state with the live level, what to do next, and End.
// The microphone button turns the microphone off for real and on again (lib/useVoiceMode.js toggleMic). For a crisis reply
// and after it there is no such button: the microphone is off, and only Talk again (or a tap on the view) turns it on.
// onAgain: Talk again after a crisis reply; onRetry: Try again after a microphone problem ('' hides it).

export default function VoiceControls({ voice, stateLine, hint, canRetry, onAgain, onRetry }) {
  const { phase, micOn, muted, crisis, toggleMic, end } = voice;
  const noButton = Boolean(crisis) || phase === 'resting' || phase === 'blocked';
  const off = noButton || muted;
  const Icon = off ? MicOff : Mic;

  return (
    <div className="voice-dock">
      {noButton
        ? <span className="voice-mic is-off" aria-hidden="true"><MicOff size={22} strokeWidth={1.75} /></span>
        : <button type="button" className={`voice-mic${off ? ' is-off' : ''}${micOn ? ' is-on' : ''}`} onClick={toggleMic}
            aria-label={off ? 'Turn on the microphone' : 'Turn off the microphone'} title={off ? 'Turn on the microphone' : 'Turn off the microphone'}>
            <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
          </button>}
      <div className="voice-dock-text">
        <div className="voice-dock-line">
          <p className="voice-state" aria-live="polite">{stateLine}</p>
          {micOn && <span className="voice-meter" role="img" aria-label="Microphone on"><i /><i /><i /><i /><i /></span>}
          {/* While a reply goes on with the microphone off (always so for a crisis reply), the bar says that too. */}
          <span className="voice-off-note" aria-live="polite">{(muted || crisis) && (phase === 'thinking' || phase === 'speaking') ? 'Microphone off' : ''}</span>
        </div>
        {hint && <p className="voice-hint">{hint}</p>}
      </div>
      {phase === 'resting' && <button type="button" className="c-btn c-btn--primary voice-retry" onClick={onAgain}><Mic size={20} strokeWidth={1.75} aria-hidden="true" />Talk again</button>}
      {phase === 'blocked' && canRetry && <button type="button" className="c-btn c-btn--primary voice-retry" onClick={onRetry}>Try again</button>}
      <button type="button" className="c-btn c-btn--secondary voice-end" onClick={end}>
        <X size={20} strokeWidth={1.75} aria-hidden="true" />End
      </button>

      <style jsx>{`
        /* One pane on the view's own frost, so it never blurs again (GLASS.md: one frost per spot). */
        .voice-dock {
          display: flex; align-items: center; gap: 14px; width: 100%; max-width: 580px; min-height: 72px; padding: 12px;
          border-radius: var(--r-pill); background: var(--glass-sheen), linear-gradient(var(--glass-fill), var(--glass-fill)); box-shadow: var(--glass-shadow);
        }
        :global([data-look]) .voice-dock { box-shadow: 0 0 0 1px var(--line); }
        .voice-mic {
          display: grid; place-items: center; flex: none; width: 48px; height: 48px; padding: 0; border: 0; border-radius: 50%;
          background: var(--glass-sheen), var(--gl-btn-edge), var(--glass-control); box-shadow: var(--gl-btn-shadow), var(--gl-btn-rim); color: var(--ink);
          transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
        }
        button.voice-mic { cursor: pointer; }
        .voice-mic.is-on { background: var(--glass-sheen), var(--gl-btn-edge), linear-gradient(180deg, var(--sea-top), var(--sea-bottom)), var(--glass-control); }
        span.voice-mic { background: var(--glass-inner); box-shadow: none; color: var(--muted-strong); }
        .voice-dock-text { display: grid; gap: 2px; flex: 1 1 auto; min-width: 0; text-align: left; }
        .voice-dock-line { display: flex; align-items: center; gap: 10px; min-height: 24px; }
        .voice-state { margin: 0; color: var(--ink); font: 600 var(--fs-17)/1.3 var(--font-sans); }
        .voice-off-note { color: var(--muted-strong); font: 500 var(--fs-15)/1.3 var(--font-sans); white-space: nowrap; }
        .voice-hint { margin: 0; color: var(--muted-strong); font: 500 var(--fs-13)/1.4 var(--font-sans); text-wrap: pretty; }
        /* The live level (set each frame by lib/useVoiceMode.js): it moves only when the microphone hears something. */
        .voice-meter { display: inline-flex; align-items: center; gap: 3px; height: 24px; }
        .voice-meter i { width: 3px; height: 24px; border-radius: 3px; background: var(--olive-ink); transform: scaleY(calc(0.17 + var(--voice-level, 0) * var(--reach))); transition: transform 80ms linear; }
        .voice-meter i:nth-child(1) { --reach: 0.4; }
        .voice-meter i:nth-child(2) { --reach: 0.72; }
        .voice-meter i:nth-child(3) { --reach: 0.52; }
        .voice-meter i:nth-child(4) { --reach: 0.83; }
        .voice-meter i:nth-child(5) { --reach: 0.32; }
        .voice-end, .voice-retry { flex: none; height: 48px; min-height: 48px; }

        @media (hover: hover) {
          button.voice-mic:hover { transform: var(--lift); box-shadow: var(--gl-btn-shadow-hover), var(--gl-btn-rim); }
        }
        button.voice-mic:active { transform: var(--press); }
        /* A phone: the state on its own line, the buttons under it. */
        @media (max-width: 520px) {
          .voice-dock { flex-wrap: wrap; justify-content: space-between; gap: 10px; border-radius: var(--r-card); }
          .voice-dock-text { order: -1; flex-basis: 100%; min-height: 46px; justify-items: center; text-align: center; }
        }
        @media (prefers-reduced-motion: reduce) { .voice-meter i, .voice-mic { transition: none; } }
      `}</style>
    </div>
  );
}
