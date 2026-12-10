import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createAnnouncer } from '../lib/announcer.mjs';
import { middleCut } from '../lib/middleCut.mjs';
import { focusHold, movedFor, toasts, useToastHost } from '../lib/toasts';

// The app's one toast host (lib/toastHost.mjs has the rules). Mounted once, by the layout, so it outlives every
// page: an Undo made on the guide page is still here, and still works, in Library. Nothing else draws a toast.
//
// ONE FIXED SLOT (F3, Jude 2026-12-02): at the top of the page column, where no composer, disclaimer, tab bar or
// Tutor bubble ever is. Where it goes is CSS from the layout (styles/system.css, .c-toast-host): centred in the
// column between the sidebar and the tool rail (and the Tutor panel), below the page's own header (usePageTop: the
// only thing read is the page's header rows, never the slot); at the chat's left when a tool pane is open beside it;
// inside the top bar on phones. Panes that would reach the top of the column (the tool pane over the chat, the Tutor
// panel) start below it. Nothing the slot holds is measured for its place, so nothing that shows, opens or leaves in
// it can move it. It holds the current message and, beside it, the "Undo <item>" chip. A newer message replaces the
// current one in place (the old one fades out, then the new one in; none with reduced motion). The chip keeps its
// place at the slot's end.

const FADE_MS = 160; // a swap: 80ms out, then 80ms in (styles/system.css --toast-fade; tokens.css --dur-exit is 200)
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
function ChipLabel({ text, leaving, swapIn, room }) {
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
    <span ref={ref} className="c-toast-chip-label" data-leaving={leaving || undefined} data-swap-in={swapIn || undefined} data-cut={cut || undefined}>
      <span className="c-toast-chip-full">{text}</span>
    </span>
  );
}

// What was just there, kept a moment for its fade. Worked out while rendering, so the old one is never missing for
// a frame: it is the same element from its last frame to the end of its fade.
// swapIn: the ids that came in while another was still fading out; they fade in only after it (styles/system.css
// [data-swap-in]), so two texts are never drawn over each other (F3 review, finding 8).
function useFading(current, key, swapIn) {
  const seen = useRef(current);
  const gone = useRef([]);
  const [, setDone] = useState(0);
  const id = current ? key(current) : null;
  if ((seen.current ? key(seen.current) : null) !== id) {
    const was = seen.current;
    gone.current = gone.current.filter(item => key(item) !== id && Date.now() - item.fadingAt < FADE_MS);
    if (was && !reducedMotion()) gone.current = [...gone.current, { ...was, fadingAt: Date.now() }];
    if (swapIn && id && gone.current.length) swapIn.current.add(id);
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

// From 768px the slot sits below the page's own header (F3 review, finding 1): a page marks its header rows
// data-toast-below, and --toast-page-top on the root is the lowest of their bottoms, at the top of the page (so the
// same however far the page is scrolled; the slot itself is fixed). styles/system.css uses it from 768px only, and
// not while a tool pane covers the page. It follows the page's header (a new page, the window resized, a header row
// growing), never what the slot holds, so a message, the chip, a menu or a press never moves the slot. Read in one
// frame after the DOM changes; nothing is read on pages without such a header (a chat).
// Phones (under 768px, styles/system.css): beside the chip, the Undo's own message is shown without the item's name
// (the chip names it), so the chip has room for the whole name (F3 review, finding 3). Only the words shown are in
// the page; the whole message is what is announced.
const PHONE = '(max-width: 767px)';
const watchPhone = listener => { const query = window.matchMedia(PHONE); query.addEventListener('change', listener); return () => query.removeEventListener('change', listener); };
const usePhone = () => useSyncExternalStore(watchPhone, () => window.matchMedia(PHONE).matches, () => false);

const BELOW = '[data-toast-below]';
function pageBottom(el) {
  let top = 0;
  for (let node = el; node; node = node.offsetParent) top += node.offsetTop;
  return top + el.offsetHeight;
}
function usePageTop() {
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    let last = '';
    let watched = [];
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule());
    function measure() {
      frame = 0;
      const all = headerRows();
      if (changed(all)) {
        // Each row, and its parent: a row pushed down by something added above it (a chip under the guide's title)
        // changes its parent's size, not its own.
        sizes?.disconnect();
        new Set(all.flatMap(el => [el, el.parentElement].filter(Boolean))).forEach(el => sizes?.observe(el));
        watched = all;
      }
      const rows = all.filter(el => el.getClientRects().length);
      // From layout offsets, not the drawn box: a page's reveal (a short rise) must not shift where the slot goes.
      const bottom = rows.length ? Math.max(...rows.map(pageBottom)) : 0;
      const value = bottom > 0 ? `${Math.ceil(bottom)}px` : '';
      if (value === last) return;
      last = value;
      if (value) root.style.setProperty('--toast-page-top', value);
      else root.style.removeProperty('--toast-page-top');
    }
    const headerRows = () => [...document.querySelectorAll(BELOW)].filter(el => !el.closest('.tool-pane-slot, [hidden], [inert]'));
    const changed = rows => rows.length !== watched.length || rows.some((el, index) => el !== watched[index]);
    function schedule() { if (!frame) frame = requestAnimationFrame(measure); }
    // A DOM change matters only when it adds or removes a header row (a new page); a row's size or place changing is
    // the ResizeObserver's. So most changes (a list re-rendering, the slot itself) cost one query and no layout.
    const pages = new MutationObserver(() => { if (changed(headerRows())) schedule(); });
    pages.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      pages.disconnect();
      sizes?.disconnect();
      window.removeEventListener('resize', schedule);
      root.style.removeProperty('--toast-page-top');
    };
  }, []);
}

export default function ToastHost() {
  const { message, undo, said } = useToastHost();
  const swapIn = useRef(new Set());
  if (swapIn.current.size > 50) swapIn.current.clear();
  const fadingMessages = useFading(message, item => item.id, swapIn);
  const fadingChip = useFading(undo, () => 'chip'); // the chip leaves (its item changing is not a leave)
  const chipLabels = useFading(undo, item => item.id, swapIn); // its label changes (old out, then new in) to a newer item
  usePageTop();
  const phone = usePhone();
  const chipRef = useRef(null);
  const roomRef = useRef(null); // the chip's grid column, empty: how much room its label has

  // The chip takes no press, and gets no focus, until it is fully shown: its rise (or its new label) has finished,
  // and, when it just changed to a newer item, until the host's guard is over (lib/toastHost.mjs REPLACE_GUARD_MS).
  const [readyId, setReadyId] = useState('');
  const ready = Boolean(undo) && readyId === undo.id;
  useEffect(() => {
    if (!undo) return undefined;
    // Two conditions, waited for side by side: (1) every animation in the chip has finished (its rise, or its label
    // changing; one still in its delay counts as running) and then a frame has been painted at full opacity; (2) the
    // guard after a change to a newer item is over (pressableAt). Ready when both hold. Waiting for the frames only
    // after the guard put ready two frames past it (about 390ms at 1440 in a slow renderer, against a 400ms press).
    let cancelled = false;
    let frame = 0;
    let shown = false;
    let guarded = Date.now() >= undo.pressableAt;
    const done = () => { if (!cancelled && shown && guarded) setReadyId(undo.id); };
    const timer = guarded ? 0 : setTimeout(() => { guarded = true; done(); }, undo.pressableAt - Date.now());
    const chip = chipRef.current;
    const running = chip ? chip.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running') : [];
    Promise.all(running.map(animation => animation.finished.catch(() => {}))).then(() => {
      // One painted frame at full opacity before it counts as shown.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { shown = true; done(); }); });
    });
    return () => { cancelled = true; clearTimeout(timer); cancelAnimationFrame(frame); };
  }, [undo?.id]);
  const readyRef = useRef(false);
  readyRef.current = ready;
  const press = id => { if (readyRef.current) toasts.press(id); };

  // Focus goes to the chip once it is shown, when its action asked for it (made from the keyboard, F3 M5). Until then
  // lib/toasts.js holds it where it was (the row, the menu's button, or the nearest row left: review L-1). If the
  // student moved focus themselves meanwhile (a Tab, a click), it stays where they put it.
  // "Moved" is read from the action that made the Undo (lib/toasts.js movedFor), so it holds even when the hold ended
  // first or the Undo was made after the Tab (a move's Undo comes with the server's answer).
  useEffect(() => {
    if (!ready || !undo?.focus) return;
    focusHold(undo.id)?.stop();
    if (movedFor(undo.id)) return;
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

  // Escape in the slot takes focus back to the page without pressing anything; the Undo stays for its window. Focus
  // goes where the Undo itself would send it when its window ends (the row, or the nearest row left), so the next Tab
  // goes on from the list; the main area only when it names no place.
  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    toasts.leave(undo?.id);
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
              data-leaving={item.leaving || undefined} data-swap-in={(!item.leaving && swapIn.current.has(item.id)) || undefined}
              inert={item.leaving || undefined} aria-hidden={item.leaving || undefined}>
              <span className="c-toast-text">{phone && item.short && chip && !chipLeaving ? item.short : item.text}</span>
              {item.kind === 'problem' && (
                <button type="button" className="c-toast-dismiss" aria-label="Dismiss" onClick={() => toasts.dismiss(item.id)}>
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
                {labels.map(item => <ChipLabel key={item.id} text={item.label} leaving={item.leaving} swapIn={!item.leaving && swapIn.current.has(item.id)} room={roomRef} />)}
              </span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
