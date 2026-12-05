import { useEffect, useRef, useState } from 'react';
import { toasts, useToastHost } from '../lib/toasts';

// The app's one toast host (lib/toastHost.mjs has the rules). Mounted once, by the layout, so it outlives every
// page: an Undo made on the guide page is still here, and still works, in Library. Nothing else draws a toast.
//
// ONE FIXED SLOT (F3, Jude 2026-12-02): at the top of the page column, where no composer, disclaimer, tab bar or
// Tutor bubble ever is. Where it goes is pure CSS from the layout (styles/system.css, .c-toast-host): centred in the
// column between the sidebar and the tool rail; at the chat's left when a tool pane is open beside it; over the top
// bar on phones. Panes that would reach the top of the column (the tool pane over the chat, the Tutor panel) start
// below it. Nothing is measured, so nothing that shows, opens or leaves can move it.
// It holds the current message and, beside it, the "Undo <item>" chip. A newer message replaces the current one in
// place (a short cross-fade; none with reduced motion). The chip keeps its place at the slot's end.

const FADE_MS = 160; // the cross-fade (tokens.css --dur-exit is 200; this is shorter so a swap reads as one change)
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const mac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '');
// A text box that holds text keeps its own Undo (typing); an empty one has nothing to undo.
const editing = target => {
  if (!target || target.nodeType !== 1) return false;
  if (target.isContentEditable) return true;
  if (target.matches?.('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"])')) return Boolean(target.value);
  return false;
};
// How long an announcement stays in its region before the next one replaces it: long enough for a screen reader
// to read it out (about 15 characters a second, at least 1.5s, at most 5s).
export const sayMs = text => Math.min(5000, Math.max(1500, Math.round(String(text).length * 65)));

// What was just there, kept a moment for its fade. Worked out while rendering, so the old one is never missing for
// a frame: it is the same element from its last frame to the end of its fade.
function useFading(current, key) {
  const seen = useRef(current);
  const gone = useRef([]);
  const [, setDone] = useState(0);
  const id = current ? key(current) : null;
  if ((seen.current ? key(seen.current) : null) !== id) {
    const was = seen.current;
    gone.current = gone.current.filter(item => key(item) !== id);
    if (was && !reducedMotion()) gone.current = [...gone.current, { ...was, fadingAt: Date.now() }];
    seen.current = current;
  } else seen.current = current;
  const fading = gone.current;
  useEffect(() => {
    if (!fading.length) return undefined;
    const timer = setTimeout(() => { gone.current = gone.current.filter(item => Date.now() - item.fadingAt < FADE_MS); setDone(count => count + 1); }, FADE_MS + 20);
    return () => clearTimeout(timer);
  }, [fading.length, fading.at(-1)?.fadingAt]);
  return fading;
}

export default function ToastHost() {
  const { message, undo, said } = useToastHost();
  const fadingMessages = useFading(message, item => item.id);
  const fadingChip = useFading(undo, () => 'chip'); // the chip leaves (its item changing is not a leave)
  const chipLabels = useFading(undo, item => item.id); // its label cross-fades when it changes to a newer item
  const chipRef = useRef(null);

  // The chip takes no press, and gets no focus, until it is fully shown: its rise (or its new label) has finished,
  // and, when it just changed to a newer item, until the host's guard is over (lib/toastHost.mjs REPLACE_GUARD_MS).
  const [readyId, setReadyId] = useState('');
  const ready = Boolean(undo) && readyId === undo.id;
  useEffect(() => {
    if (!undo) return undefined;
    let cancelled = false;
    let frame = 0;
    const timer = setTimeout(() => {
      const chip = chipRef.current;
      const running = chip ? chip.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running') : [];
      Promise.all(running.map(animation => animation.finished.catch(() => {}))).then(() => {
        // One painted frame at full opacity before it counts as shown.
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { if (!cancelled) setReadyId(undo.id); }); });
      });
    }, Math.max(0, undo.pressableAt - Date.now()));
    return () => { cancelled = true; clearTimeout(timer); cancelAnimationFrame(frame); };
  }, [undo?.id]);
  const readyRef = useRef(false);
  readyRef.current = ready;
  const press = id => { if (readyRef.current) toasts.press(id); };

  // Focus goes to the chip once it is shown, when its action asked for it (made from the keyboard, F3 M5).
  useEffect(() => {
    if (!ready || !undo?.focus) return;
    chipRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [ready, undo?.id]);

  // What a screen reader hears: every message, in order, one after the other (lib/toastHost.mjs `said`). Polite for
  // messages and Undo, assertive for failures. Both regions are always in the page (a region added with its text is
  // often not read); each line stays sayMs, then the region is emptied for a frame, so the next line (or the same
  // words again) is heard as new.
  const [line, setLine] = useState({ n: 0, kind: '', text: '' });
  const heard = useRef(0);
  const queue = useRef([]);
  const speaking = useRef(false);
  const [tick, setTick] = useState(0);
  // The line being said and its timers live in refs: a newer line joining the queue must not cut it short (only
  // unmounting does, and then the line goes back to the front of the queue, so a remount says it again).
  const speakingNow = useRef(null);
  const speakTimers = useRef({ timer: 0, frame: 0 });
  useEffect(() => () => {
    clearTimeout(speakTimers.current.timer);
    cancelAnimationFrame(speakTimers.current.frame);
    if (speakingNow.current) queue.current.unshift(speakingNow.current);
    speakingNow.current = null;
    speaking.current = false;
  }, []);
  useEffect(() => {
    const fresh = (said || []).filter(entry => entry.n > heard.current);
    if (!fresh.length) return;
    heard.current = fresh.at(-1).n;
    queue.current.push(...fresh.map(entry => ({ ...entry, text: entry.shortcut ? `${entry.text}. Press ${mac() ? 'Command' : 'Control'} Z to undo.` : entry.text })));
    setTick(count => count + 1);
  }, [said]);
  useEffect(() => {
    if (speaking.current || !queue.current.length) return;
    const next = queue.current.shift();
    speaking.current = true;
    speakingNow.current = next;
    setLine({ n: next.n, kind: next.kind, text: next.text });
    speakTimers.current.timer = setTimeout(() => {
      speakingNow.current = null;
      setLine({ n: 0, kind: '', text: '' });
      speakTimers.current.frame = requestAnimationFrame(() => { speaking.current = false; setTick(count => count + 1); });
    }, sayMs(next.text));
  }, [tick]);

  // Ctrl+Z / Command+Z presses an Undo that offers it, from anywhere except a box that holds text.
  useEffect(() => {
    if (!undo?.shortcut) return undefined;
    const onKey = event => {
      if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.defaultPrevented) return;
      if (editing(event.target)) return;
      event.preventDefault();
      press(undo.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo?.id, undo?.shortcut]);

  // Escape in the slot takes focus back to the page without pressing anything; the Undo stays for its window.
  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    document.getElementById('classroom-main')?.focus({ preventScroll: true });
  }

  const messages = [...fadingMessages.filter(item => item.id !== message?.id).map(item => ({ ...item, leaving: true })), ...(message ? [message] : [])];
  const chip = undo || fadingChip[0] || null;
  const chipLeaving = !undo && Boolean(chip);
  const labels = undo ? [...chipLabels.filter(item => item.id !== undo.id).map(item => ({ ...item, leaving: true })), undo] : chip ? [{ ...chip, leaving: true }] : [];
  const holdProps = undo?.hold ? {
    onMouseEnter: () => toasts.hold(undo.id), onMouseLeave: () => toasts.release(undo.id),
    onFocus: event => { if (!event.currentTarget.contains(event.relatedTarget)) toasts.hold(undo.id); },
    onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) toasts.release(undo.id); },
  } : {};

  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-toast-said="polite">{line.kind === 'polite' ? line.text : ''}</div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="true" data-toast-said="alert">{line.kind === 'alert' ? line.text : ''}</div>
      <div className="c-toast-host" data-toast-slot="" onKeyDown={onKeyDown}>
        {messages.map(item => (
            <div key={item.id} data-toast-id={item.id} data-slot="message" data-toast={item.kind} className={'c-toast c-toast-message' + (item.className ? ' ' + item.className : '')}
              data-leaving={item.leaving || undefined} inert={item.leaving || undefined} aria-hidden={item.leaving || undefined}>
              <span className="c-toast-text">{item.text}</span>
              {item.kind === 'problem' && (
                <button type="button" className="c-toast-dismiss" aria-label="Dismiss" onClick={() => toasts.dismiss(item.id)}>
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                </button>
              )}
            </div>
        ))}
        {chip && (
          <div ref={chipRef} key="chip" data-toast-id={chip.id} data-slot="undo" data-toast="undo" data-agent-target="toast.chip"
            className={'c-toast c-toast-chip' + (chip.className ? ' ' + chip.className : '')}
            data-ready={(ready && !chipLeaving) || undefined} data-replaced={(undo?.replaced && !ready) || undefined}
            data-leaving={chipLeaving || undefined} inert={chipLeaving || undefined} aria-hidden={chipLeaving || undefined}
            {...(chipLeaving ? {} : holdProps)}>
            <button type="button" className="c-toast-undo" data-agent-target="toast.undo" aria-disabled={!ready || undefined}
              aria-label={undo ? undo.label : chip.label} title={undo ? undo.label : chip.label} onClick={() => undo && press(undo.id)}
              aria-keyshortcuts={undo?.shortcut ? 'Control+Z Meta+Z' : undefined}>
              <span className="c-toast-chip-labels" aria-hidden="true">
                {labels.map(item => (
                  <span key={item.id} className="c-toast-chip-label" data-leaving={item.leaving || undefined}>{item.label}</span>
                ))}
              </span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
