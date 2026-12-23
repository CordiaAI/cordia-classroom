import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createAnnouncer } from '../lib/announcer.mjs';
import { middleCut } from '../lib/middleCut.mjs';
import { focusHold, toasts, useToastHost } from '../lib/toasts';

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
// useLayoutEffect in the browser only (the server render has nothing to measure).
const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// The chip's label on screen, cut in the MIDDLE to the room the slot gives the chip, so the start and the end of the
// item's name both show (lib/middleCut.mjs; F3 review M-3). The room is read from .c-toast-chip-room, an empty box that
// fills the chip's grid column, so the cut never depends on the label itself. The cut is drawn by CSS (data-cut);
// the label's own text, its title and the button's accessible name stay whole.
let measuring = null;
function textWidth(el, text) {
  measuring = measuring || document.createElement('canvas').getContext('2d');
  const style = getComputedStyle(el);
  measuring.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return measuring.measureText(text).width;
}
const px = value => parseFloat(value) || 0;
function ChipLabel({ text, leaving, room }) {
  const ref = useRef(null);
  const [cut, setCut] = useState('');
  useBrowserLayoutEffect(() => {
    const el = ref.current;
    const box = room.current;
    if (!el || !box || leaving) return undefined;
    const fit = () => {
      const button = el.closest('.c-toast-undo');
      const chip = el.closest('.c-toast-chip');
      if (!button || !chip) return;
      const b = getComputedStyle(button);
      const c = getComputedStyle(chip);
      const chrome = px(b.paddingLeft) + px(b.paddingRight) + px(c.paddingLeft) + px(c.paddingRight) + px(c.borderLeftWidth) + px(c.borderRightWidth);
      // What the whole label needs: the slot gives the chip at least this (up to min(220px, 44vw)) beside a long
      // message, and the message the rest (styles/system.css --chip-need), so no room goes unused between them.
      el.closest('.c-toast-host')?.style.setProperty('--chip-need', `${Math.ceil(textWidth(el, text) + chrome + 1)}px`);
      const roomPx = box.getBoundingClientRect().width - chrome - 1;
      const shown = middleCut(text, part => textWidth(el, part) <= roomPx, 'Undo ');
      setCut(shown === text ? '' : shown);
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [text, leaving]);
  return (
    <span ref={ref} className="c-toast-chip-label" data-leaving={leaving || undefined} data-cut={cut || undefined}>
      <span className="c-toast-chip-full">{text}</span>
    </span>
  );
}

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
  const roomRef = useRef(null); // the chip's grid column, empty: how much room its label has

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

  // Focus goes to the chip once it is shown, when its action asked for it (made from the keyboard, F3 M5). Until then
  // lib/toasts.js holds it where it was (the row, the menu's button, or the nearest row left: review L-1). If the
  // student moved focus themselves meanwhile (a Tab, a click), it stays where they put it.
  useEffect(() => {
    if (!ready || !undo?.focus) return;
    const hold = focusHold(undo.id);
    hold?.stop();
    if (hold?.moved) return;
    chipRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [ready, undo?.id]);

  // What a screen reader hears: every message, in order (lib/toastHost.mjs `said`), through two regions that are
  // always in the page (a region added with its text is often not read): polite for messages and Undo, assertive for
  // failures. lib/announcer.mjs: one lane a region (a failure never waits behind messages), each line held briefly,
  // then the region emptied a moment, so the next line (or the same words again) is heard as new.
  const [spoken, setSpoken] = useState({ polite: '', alert: '' });
  const announcer = useRef(null);
  if (!announcer.current) announcer.current = createAnnouncer({ show: (kind, text) => setSpoken(now => (now[kind] === text ? now : { ...now, [kind]: text })) });
  const heard = useRef(0);
  useEffect(() => {
    announcer.current.resume();
    return () => announcer.current.pause();
  }, []);
  useEffect(() => {
    const fresh = (said || []).filter(entry => entry.n > heard.current);
    if (!fresh.length) return;
    heard.current = fresh.at(-1).n;
    for (const entry of fresh) announcer.current.add(entry.kind, entry.shortcut ? `${entry.text}. Press ${mac() ? 'Command' : 'Control'} Z to undo.` : entry.text);
  }, [said]);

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
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-toast-said="polite">{spoken.polite}</div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="true" data-toast-said="alert">{spoken.alert}</div>
      <div className="c-toast-host" data-toast-slot="" onKeyDown={onKeyDown}>
        {messages.map(item => (
            <div key={item.id} data-toast-id={item.id} data-slot="message" data-toast={item.kind} className={'c-toast c-toast-message' + (item.className ? ' ' + item.className : '')}
              data-leaving={item.leaving || undefined} inert={item.leaving || undefined} aria-hidden={item.leaving || undefined}>
              <span className="c-toast-text">{item.text}</span>
              {item.kind === 'problem' && (
                <button type="button" className="c-icon-btn c-toast-dismiss" aria-label="Dismiss" onClick={() => toasts.dismiss(item.id)}>
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                </button>
              )}
            </div>
        ))}
        {chip && <span ref={roomRef} className="c-toast-chip-room" aria-hidden="true" />}
        {chip && (
          <div ref={chipRef} key="chip" data-toast-id={chip.id} data-slot="undo" data-toast="undo"
            className={'c-toast c-toast-chip' + (chip.className ? ' ' + chip.className : '')}
            data-ready={(ready && !chipLeaving) || undefined} data-replaced={(undo?.replaced && !ready) || undefined}
            data-leaving={chipLeaving || undefined} inert={chipLeaving || undefined} aria-hidden={chipLeaving || undefined}
            {...(chipLeaving ? {} : holdProps)}>
            <button type="button" className="c-toast-undo" data-agent-target="toast.undo" aria-disabled={!ready || undefined}
              aria-label={undo ? undo.label : chip.label} title={undo ? undo.label : chip.label} onClick={() => undo && press(undo.id)}
              aria-keyshortcuts={undo?.shortcut ? 'Control+Z Meta+Z' : undefined}>
              <span className="c-toast-chip-labels" aria-hidden="true">
                {labels.map(item => <ChipLabel key={item.id} text={item.label} leaving={item.leaving} room={roomRef} />)}
              </span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
