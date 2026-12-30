import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mic, MicOff } from 'lucide-react';
import VoiceControls from './VoiceControls';
import VoiceRibbon from './VoiceRibbon';
import VoiceWords from './VoiceWords';
import useVoiceMode from '../lib/useVoiceMode';
import { useCursorState } from '../lib/agentCursor';
import { CRISIS_REST_HINT, PRIVACY_NOTE, micHelp } from '../lib/voiceMode.mjs';

// Tutor voice mode (F11): a full-screen view over the chat, started from the composer. This file is the view and its layout:
// focus, keys, taps, the fade and what fits in a short window. What it holds are three parts that don't know where they
// sit: the ribbon (VoiceRibbon.js), the live words of both sides (VoiceWords.js) and one bar with the microphone button,
// the state and End (VoiceControls.js). Tap anywhere or press Space to interrupt; Escape or End returns to the chat, where
// every turn is already saved as a normal message. The engine is lib/useVoiceMode.js.
// tutor: lib/useTutorChat.js (the one Tutor client). onClose: back to the chat.

const STATE = {
  starting: 'Turning on the microphone',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  resting: 'Microphone off',
  muted: 'Microphone off',
  blocked: 'Microphone off', // the words say what is wrong
};
const CUE = { stopped: 'Stopped. Go ahead.', missed: "Didn't catch that. Go ahead." };
const MISSED_OFF = "Didn't catch that. Mic is off.";
const HINT = {
  listening: 'Pause when you finish, or tap anywhere to send now.',
  speaking: 'Tap anywhere or press Space to interrupt.',
  muted: 'Turn it on when you want to talk.',
  resting: CRISIS_REST_HINT,
};
const RIBBON = { listening: 'hear', thinking: 'think', speaking: 'speak' }; // anything else: off
const PROBLEM = {
  blocked: { title: "Cordia can't hear you", text: 'The microphone is blocked for this site.' },
  missing: { title: 'No microphone found', text: 'Plug in or turn on a microphone.', steps: ['Then press Try again.'] },
  busy: { title: 'The microphone is busy', text: 'Another app is using it. Close that app.', steps: ['Then press Try again.'] },
  unsupported: { title: "Voice mode doesn't work in this browser", text: 'Try the latest Chrome, Edge or Safari.', steps: [] },
  failed: { title: "The microphone didn't start", text: 'Check that a microphone is connected.', steps: ['Then press Try again.'] },
};

const LEAVE_MS = 180; // the view fades out over the chat (DESIGN-SPEC 6.1: exits a quarter shorter than enters)

export default function VoiceMode({ tutor, onClose }) {
  // End turns the microphone and voice off at once (useVoiceMode end()); the view then fades out and the chat is back.
  const [leaving, setLeaving] = useState(false);
  // The view fades in by a transition (not a keyframe animation), so End during the fade-in turns it around from
  // wherever its opacity is now instead of jumping to full first.
  const [open, setOpen] = useState(false);
  const leave = () => {
    setLeaving(true);
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setTimeout(onClose, still ? 0 : LEAVE_MS);
  };
  const voice = useVoiceMode({ tutor, onClose: leave });
  const { phase, heard, said, cue, note, error, problem, crisis, meterRef, start, interrupt, end } = voice;
  // While Cordia's cursor opens a page, the view steps aside so the student sees where it goes, and the cursor can press what
  // is under it. Any tap, key or word stops the cursor and the view is back. A crisis reply never steps aside.
  const { running } = useCursorState();
  const aside = running && voice.travelling && !crisis;
  const rootRef = useRef(null);
  const stageRef = useRef(null);
  const cardRef = useRef(null); // the card already brought into view

  // The microphone goes on now, after the student opened voice mode, and off when it closes.
  useEffect(() => { start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Two frames after it is on the page at opacity 0, so the browser has drawn the start of the fade.
  useEffect(() => {
    let inner = 0;
    const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => setOpen(true)); });
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner); };
  }, []);

  // The view holds focus (so Space interrupts), keeps Tab inside it, and stops the page under it scrolling.
  useEffect(() => {
    const root = rootRef.current;
    root?.focus({ preventScroll: true });
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = overflow; };
  }, []);

  // The tap that stops the cursor only stops it: it never also presses what the view had uncovered. (The cursor's own events
  // are untrusted; its Stop and OK buttons work as always.)
  useEffect(() => {
    if (!aside) return undefined;
    const swallow = event => { if (event.isTrusted) { event.preventDefault(); event.stopPropagation(); } };
    const over = () => {
      window.removeEventListener('pointerup', lift, true);
      window.removeEventListener('pointercancel', lift, true);
      window.removeEventListener('pointerdown', over, true);
      window.removeEventListener('click', swallow, true);
    };
    const lift = () => setTimeout(over, 50); // the click comes right after
    const onDown = event => {
      if (!event.isTrusted || event.button !== 0 || event.target.closest?.('.agent-cursor-stop')) return;
      window.addEventListener('click', swallow, true);
      window.addEventListener('pointerup', lift, true);
      window.addEventListener('pointercancel', lift, true);
      setTimeout(() => window.addEventListener('pointerdown', over, true), 0); // a press that never ended: the next one is their own
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [aside]);

  // A button that goes away while it has focus (the microphone button when a crisis reply comes, Talk again once it is
  // pressed) hands focus back to the view, so Space and Escape keep working.
  useEffect(() => {
    if (!aside && !rootRef.current?.contains(document.activeElement)) rootRef.current?.focus({ preventScroll: true });
  }, [phase, crisis, aside]);

  // In a short window the words scroll: what matters now is brought into view. A card (a crisis reply, a microphone
  // problem) comes to the top of the space once, when it appears, and is then the student's to scroll. Captions move only
  // when they would be cut; one taller than the space shows the student's newest words, or the start of the Tutor's sentence.
  useEffect(() => {
    const stage = stageRef.current;
    const card = stage?.querySelector('.voice-crisis, .voice-problem') || null;
    if (card) {
      if (card !== cardRef.current) card.scrollIntoView({ block: 'start' });
    } else {
      const words = stage?.querySelector(said ? '.voice-said' : '.voice-heard');
      if (words) words.scrollIntoView({ block: words.offsetHeight < stage.clientHeight ? 'nearest' : said ? 'start' : 'end' });
      else if (stage) stage.scrollTop = 0;
    }
    cardRef.current = card;
  }, [said, heard, phase, crisis]);

  // The view is drawn in a portal, but React still passes its events up to the composer's form: they stop here.
  function onKeyDown(event) {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); end(); return; }
    if (event.key === ' ' && !event.target.closest?.('button, a, input, textarea')) { event.preventDefault(); if (!event.repeat) interrupt(); return; } // holding Space is one press: it never stops a crisis reply and then turns the microphone on
    if (event.key === 'Enter' && event.repeat) { event.preventDefault(); return; } // held Enter is one press too: the microphone button doesn't flicker
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // The captions scroll from the keyboard too (focus stays on the view, so Space keeps interrupting).
    const step = { ArrowDown: 60, ArrowUp: -60, PageDown: 240, PageUp: -240 }[event.key];
    if (step) { event.preventDefault(); stageRef.current?.scrollBy({ top: step }); return; }
    if (event.key === 'Tab') {
      const items = [...rootRef.current.querySelectorAll('button:not(:disabled), a[href]')];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !items.includes(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }

  function onClick(event) {
    event.stopPropagation();
    if (event.target.closest('button, a')) {
      // After a click (not a key press) focus goes back to the view, so Space interrupts instead of pressing the button again.
      if (event.detail > 0) rootRef.current?.focus({ preventScroll: true });
      return;
    }
    interrupt();
  }

  const help = PROBLEM[problem] || PROBLEM.failed;
  const steps = help.steps || micHelp(typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const stateLine = phase === 'listening' && CUE[cue] ? CUE[cue] : phase === 'muted' && cue === 'missed' ? MISSED_OFF : STATE[phase];

  const view = (
    <div ref={node => { rootRef.current = node; meterRef.current = node; }} className={`voice-view is-${phase}${open && !leaving ? ' is-open' : ''}${leaving ? ' is-leaving' : ''}${aside ? ' is-aside' : ''}`} role="dialog" aria-modal="true" inert={aside} aria-labelledby="voice-title" aria-describedby="voice-privacy"
      tabIndex={-1} onKeyDown={onKeyDown} onClick={onClick}>
      <h2 id="voice-title" className="sr-only">Voice mode</h2>

      <div ref={stageRef} className="voice-stage" tabIndex={-1}>
        <VoiceRibbon mode={RIBBON[phase] || 'off'} levelRef={meterRef} />
        <VoiceWords voice={voice} thinking={tutor.thinking} help={help} steps={steps} />
      </div>

      <footer className="voice-bottom">
        {note && <p className="voice-note" role="status">{note}</p>}
        {error && <p className="voice-note is-error" role="alert">{error}</p>}
        <VoiceControls voice={voice} stateLine={stateLine || ''} hint={HINT[phase] || ''} canRetry={problem !== 'unsupported'} onAgain={interrupt} onRetry={start} />
        <p id="voice-privacy" className="voice-privacy">{PRIVACY_NOTE}</p>
      </footer>

      <style jsx>{`
        .voice-view {
          position: fixed; inset: 0; z-index: 450; isolation: isolate;
          display: grid; grid-template-rows: minmax(180px, 1fr) auto; justify-items: center;
          padding: max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom));
          background: linear-gradient(var(--overlay-fill), var(--overlay-fill));
          -webkit-backdrop-filter: var(--overlay-frost); backdrop-filter: var(--overlay-frost);
          color: var(--ink); font-family: var(--font-sans); cursor: default; overflow-y: auto;
          opacity: 0; transition: opacity var(--dur-enter) var(--ease);
        }
        .voice-view.is-open { opacity: 1; }
        .voice-view::before { content: ''; position: absolute; inset: 0; z-index: -1; pointer-events: none; background: var(--glass-grain) repeat; background-size: 180px 180px; opacity: var(--glass-grain-opacity); }
        .voice-view.voice-view:focus-visible { outline: none !important; }
        @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) { .voice-view { background: var(--surface-raised); } }
        @media (prefers-reduced-transparency: reduce) { .voice-view { background: var(--glass-solid); -webkit-backdrop-filter: none; backdrop-filter: none; } }

        /* Anchored from the top, not centred: a longer caption grows downward and the ribbon never moves between states.
           Words too long for the window scroll here, over the controls, which stay put. */
        .voice-stage {
          display: flex; flex-direction: column; align-items: center; gap: 32px; width: 100%; max-width: 800px; min-height: 0; padding: clamp(24px, 25vh, 300px) 0 32px;
          overflow-y: auto; scrollbar-width: thin; outline: none;
          -webkit-mask-image: linear-gradient(black calc(100% - 24px), transparent); mask-image: linear-gradient(black calc(100% - 24px), transparent);
        }
        .voice-stage > :global(*) { flex-shrink: 0; }
        .voice-bottom { display: grid; justify-items: center; gap: 12px; width: 100%; max-width: 640px; padding-bottom: 12px; text-align: center; }
        .voice-note { margin: 0; color: var(--ink); font: 500 var(--fs-15)/1.45 var(--font-sans); text-wrap: balance; }
        .voice-note.is-error { color: var(--error); }
        .voice-privacy { margin: 0; color: var(--muted-strong); font: 500 var(--fs-13)/1.4 var(--font-sans); }

        /* A short window: the space over the ribbon gives way to the words. */
        @media (max-height: 720px) {
          .voice-stage { gap: 16px; padding-top: 12px; }
          .voice-bottom { gap: 6px; padding-bottom: 0; }
        }
        .voice-view.is-aside { opacity: 0; transition: opacity ${LEAVE_MS}ms var(--ease-exit); pointer-events: none; }
        .voice-view.is-leaving { opacity: 0; transition: opacity ${LEAVE_MS}ms var(--ease-exit); pointer-events: none; }
        @media (prefers-reduced-motion: reduce) {
          .voice-view, .voice-view.is-leaving, .voice-view.is-aside { transition: none; }
          .voice-view { opacity: 1; }
          .voice-view.is-leaving, .voice-view.is-aside { opacity: 0; }
        }
      `}</style>
    </div>
  );

  return typeof document === 'undefined' ? null : createPortal(<>{view}{aside && !leaving && <VoiceAside on={voice.micOn} />}</>, document.body);
}

// The microphone never listens unseen: while the view is aside, this says whether it is on. Beside the cursor's own line
// at the top ("Cordia is working"), which has Stop.
function VoiceAside({ on }) {
  const Icon = on ? Mic : MicOff;
  return (
    <p className="voice-aside" role="status">
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />{on ? 'Listening' : 'Microphone off'}
      <style jsx>{`
        .voice-aside {
          position: fixed; left: 50%; bottom: max(16px, env(safe-area-inset-bottom)); translate: -50% 0; z-index: 300; pointer-events: none;
          display: inline-flex; align-items: center; gap: 8px; margin: 0; min-height: 40px; padding: 0 16px 0 12px; border-radius: var(--r-pill);
          background: var(--lg-sheen), var(--cursor-top-fill); box-shadow: var(--cursor-top-shadow), var(--lg-highlight);
          color: var(--ink); font: 600 var(--fs-15)/1.2 var(--font-sans); white-space: nowrap;
        }
        @media (max-width: 767px) { .voice-aside { bottom: calc(88px + env(safe-area-inset-bottom)); } }
        /* Above the cursor's own note when that floats at the bottom too (styles/cursor.css). */
        :global(body:has(.cordia-cursor-note.is-floating)) .voice-aside { bottom: calc(76px + env(safe-area-inset-bottom)); }
        @media (max-width: 767px) { :global(body:has(.cordia-cursor-note.is-floating)) .voice-aside { bottom: calc(168px + env(safe-area-inset-bottom)); } }
      `}</style>
    </p>
  );
}
