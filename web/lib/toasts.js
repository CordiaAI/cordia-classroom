import { useSyncExternalStore } from 'react';
import { createToastHost } from './toastHost.mjs';

export { UNDO_MS } from './toastHost.mjs';

// The app's one toast host (lib/toastHost.mjs has the rules; components/ToastHost.js draws it, once, in the layout).
// Pages keep no toast state: they call
//   toasts.say('Cover saved')                      a plain message
//   toasts.problem("That guide wasn't moved: …")    something that did not go through
//   toasts.undo({ title, verb, onUndo, onFinal })   an Undo: an "Undo <item>" chip (one live at a time, app-wide)
// One host for the whole app, so an Undo outlives the page that made it.
const host = createToastHost();

// Was the last thing the student did a key press (not a pointer)? An action made from the keyboard puts focus on its
// Undo so the keyboard reaches it at once; one made with the mouse leaves focus where it is (F3 r4).
let keyboard = false;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', event => { if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) keyboard = true; }, true);
  window.addEventListener('pointerdown', () => { keyboard = false; }, true);
}
export const fromKeyboard = () => keyboard;

const focusSoon = find => requestAnimationFrame(() => requestAnimationFrame(() => {
  const active = document.activeElement;
  // Only when nothing took focus meanwhile (it went to the page when the toast left).
  if (active && active !== document.body && !active.closest('.c-toast-host [data-leaving]')) return;
  (find() || document.getElementById('classroom-main'))?.focus({ preventScroll: true });
}));

// Between an action and its chip being ready (about 300ms), focus must not fall to the page's top (a Tab there starts
// at "Skip to content"; F3 review L-1). While an Undo that will take focus is coming in, focus is held where it was:
// the element the action left it on (the row, or the menu's button once the menu closes), or, when that is gone (the
// row was deleted or moved), the place its owner names (focusAfter('expired'): the nearest row left), or the main
// area. It ends when the chip takes focus, the Undo leaves, or after 3s. A Tab or a click meanwhile is the student's
// own move: focus goes from the held element, and the chip does not take focus after it (focusHold(id).moved).
let held = null; // { id, last, action, stop }
// "The student moved focus" belongs to the ACTION, not to the hold: some Undos are made only when the server answers
// (a move learns then that it made a shared guide private), so a Tab can come before the hold starts, and the hold
// can end (3s, or the chip appearing) before the chip is ready. Each activation (Enter, Space, a click: the action
// itself) starts a new record; a Tab after it marks that record. An Undo keeps the record of the action that made it
// (movedFor below), whatever happens to its hold. Records are compared by identity, never by time, so a Tab pressed
// in the same millisecond as the Enter before it still counts (F3 review, finding 5).
let action = { at: 0, moved: false };
const ACTION_MS = 3000; // an Undo made later than this after its action starts a record of its own
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', event => {
    if (event.key === 'Tab') action.moved = true;
    else if (event.key === 'Enter' || event.key === ' ') action = { at: Date.now(), moved: false };
  }, true);
  window.addEventListener('pointerdown', () => { action = { at: Date.now(), moved: false }; }, true);
}
const actions = new Map(); // Undo id -> the record of the action that made it (until the Undo leaves)
// Did the student move focus themselves (a Tab, a click) after the action that made this Undo?
export const movedFor = id => Boolean(actions.get(id)?.moved);
const usable = el => Boolean(el && el !== document.body && el.isConnected && !el.closest('[role="menu"], [inert], [hidden], .c-toast-host') && el.getClientRects().length);
function holdFocus(id, fallback) {
  held?.stop();
  let frame = 0;
  const until = Date.now() + 3000;
  const record = actions.get(id);
  const me = { id, last: usable(document.activeElement) ? document.activeElement : null, action: record, get moved() { return record.moved; } };
  const place = () => {
    const target = [me.last].find(usable) || fallback?.('expired') || document.getElementById('classroom-main');
    if (target && target !== document.activeElement) target.focus({ preventScroll: true });
    if (usable(document.activeElement)) me.last = document.activeElement;
  };
  const keep = () => {
    if (held !== me) return;
    const active = document.activeElement;
    if (Date.now() > until || active?.closest?.('.c-toast-host')) { me.stop(); return; }
    if (!active || active === document.body) place();
    else if (usable(active)) me.last = active;
    frame = requestAnimationFrame(keep);
  };
  // A key or a click before the next frame: put focus back first, so Tab goes on from the held element.
  const onKey = event => {
    if (held !== me || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    if (!document.activeElement || document.activeElement === document.body) place();
    if (event.key === 'Tab') record.moved = true;
  };
  const onPointer = () => { if (held === me) record.moved = true; };
  // The row or the menu leaving the page drops focus to the body: put it back in the same task, before anything is
  // painted or a key is read (a frame later was too late: 50ms on the body).
  const watch = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
    if (held !== me) return;
    const active = document.activeElement;
    if (!active || active === document.body) place();
  });
  watch?.observe(document.body, { childList: true, subtree: true });
  me.stop = () => {
    watch?.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pointerdown', onPointer, true);
    if (held === me) held = null;
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointerdown', onPointer, true);
  held = me;
  frame = requestAnimationFrame(keep);
}
// The hold for this Undo, if focus is still being held for it (components/ToastHost.js ends it).
export const focusHold = id => (held && held.id === id ? held : null);
const afters = new Map(); // Undo id -> its focusAfter (Escape uses it)

export const toasts = {
  say: (text, options) => host.say(text, options),
  problem: (text, options) => host.problem(text, options),
  // focusAfter(why): where focus goes when this Undo leaves with focus on it (why: 'undone', 'expired', 'withdrawn';
  // a newer Undo takes focus itself). Without one, focus goes to the page's main area, never to the window's top.
  // focus: focus goes to its "Undo <item>" chip as soon as the chip is fully shown and can be pressed
  // (components/ToastHost.js), so the keyboard reaches it; never before, so no key press lands on it half drawn.
  // Until then it is held where it was (holdFocus above).
  undo: ({ focusAfter, onGone, ...options }) => {
    let id = null;
    // The action that made this Undo: the last activation, unless that was long ago (then a record of its own).
    const record = Date.now() - action.at < ACTION_MS ? action : { at: Date.now(), moved: false };
    id = host.undo({
      ...options,
      onGone: why => {
        const had = typeof document !== 'undefined' && Boolean(document.activeElement?.closest?.('.c-toast-host'));
        if (id && held?.id === id) held.stop();
        actions.delete(id);
        afters.delete(id);
        onGone?.(why);
        if (had && why !== 'replaced') focusSoon(() => focusAfter?.(why) || null);
      },
    });
    actions.set(id, record);
    if (focusAfter) afters.set(id, focusAfter);
    if (options.focus && typeof window !== 'undefined') holdFocus(id, focusAfter);
    return id;
  },
  // Escape in the slot: focus goes back to where this Undo would send it when its window ends (its focusAfter
  // ('expired'): the row, or the nearest row left), or to the main area when it names none. The Undo stays.
  leave: id => {
    const target = (id && afters.get(id)?.('expired')) || document.getElementById('classroom-main');
    target?.focus?.({ preventScroll: true });
    return target || null;
  },
  press: id => host.press(id),
  dismiss: id => host.dismiss(id),
  withdraw: id => host.withdraw(id),
  hold: id => host.hold(id),
  release: id => host.release(id),
  live: () => host.live(),
};

// Development only (never in a build): the browser checks (tests/qa/toast-host-check.cjs) put a message and an Undo
// in the slot on any page, to measure the slot against what each page holds.
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') window.__cordiaToasts = toasts;

// The live Undo button, wherever the host draws it (pages move focus to it).
// Only once it is ready (fully shown, pressable): focus never goes to a chip still coming in.
export const UNDO_BUTTON = '.c-toast-host [data-toast="undo"][data-ready] button';

const NONE = { message: null, undo: null, said: [] };
export function useToastHost() {
  return useSyncExternalStore(host.subscribe, host.snapshot, () => NONE);
}
