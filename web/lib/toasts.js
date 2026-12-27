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
let held = null; // { id, last, moved, stop }
// Some Undos are made only when the server answers (a move learns then that it made a shared guide private), so a Tab
// can come before the hold starts. The last activation (Enter, Space, a click: the action itself) and the last Tab
// are noted here; a Tab after the last activation, a moment ago, is the student's own move.
const recent = { act: 0, tab: 0 };
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', event => {
    if (event.key === 'Tab') recent.tab = Date.now();
    else if (event.key === 'Enter' || event.key === ' ') recent.act = Date.now();
  }, true);
  window.addEventListener('pointerdown', () => { recent.act = Date.now(); }, true);
}
const tabbedSinceAction = () => recent.tab > recent.act && Date.now() - recent.act < 3000;
const usable = el => Boolean(el && el !== document.body && el.isConnected && !el.closest('[role="menu"], [inert], [hidden], .c-toast-host') && el.getClientRects().length);
function holdFocus(id, fallback) {
  held?.stop();
  let frame = 0;
  const until = Date.now() + 3000;
  const me = { id, last: usable(document.activeElement) ? document.activeElement : null, moved: tabbedSinceAction() };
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
    if (event.key === 'Tab') me.moved = true;
  };
  const onPointer = () => { if (held === me) me.moved = true; };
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
    id = host.undo({
      ...options,
      onGone: why => {
        const had = typeof document !== 'undefined' && Boolean(document.activeElement?.closest?.('.c-toast-host'));
        if (id && held?.id === id) held.stop();
        onGone?.(why);
        if (had && why !== 'replaced') focusSoon(() => focusAfter?.(why) || null);
      },
    });
    if (options.focus && typeof window !== 'undefined') holdFocus(id, focusAfter);
    return id;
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

// Said instead of opening what was just made, when a 988 reply keeps the student where they are (lib/crisisStay.mjs): a plain,
// quiet message that stays a little longer, never an alert (an alert would cut into a screen reader reading the reply).
export const sayKept = (text = 'It’s saved in your Library') => toasts.say(text, { ms: 8000 });
