import { useSyncExternalStore } from 'react';
import { createToastHost } from './toastHost.mjs';

export { UNDO_MS } from './toastHost.mjs';

// The app's one toast host (lib/toastHost.mjs has the rules; components/ToastHost.js draws it, once, in the layout).
// Pages keep no toast state: they call
//   toasts.say('Cover saved')                      a plain message
//   toasts.problem("That guide wasn't moved: …")    something that did not go through
//   toasts.undo({ title, verb, onUndo, onFinal })   an Undo (one live at a time, app-wide)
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

export const toasts = {
  say: (text, options) => host.say(text, options),
  problem: (text, options) => host.problem(text, options),
  // focusAfter(why): where focus goes when this Undo leaves with focus on it (why: 'undone', 'expired', 'withdrawn';
  // a newer Undo takes focus itself). Without one, focus goes to the page's main area, never to the window's top.
  // focus: focus goes to its Undo two frames after the action (once React has drawn it), so the keyboard reaches it.
  undo: ({ focusAfter, onGone, ...options }) => {
    const id = host.undo({
      ...options,
      onGone: why => {
        const had = typeof document !== 'undefined' && Boolean(document.activeElement?.closest?.('.c-toast-host'));
        onGone?.(why);
        if (had && why !== 'replaced') focusSoon(() => focusAfter?.(why) || null);
      },
    });
    if (options.focus && typeof window !== 'undefined') {
      requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector(`.c-toast-host [data-toast-id="${id}"] button`)?.focus({ preventScroll: true })));
    }
    return id;
  },
  press: id => host.press(id),
  withdraw: id => host.withdraw(id),
  hold: id => host.hold(id),
  release: id => host.release(id),
  live: () => host.live(),
};

// The live Undo button, wherever the host draws it (pages move focus to it).
export const UNDO_BUTTON = '.c-toast-host [data-toast="undo"]:not([data-leaving]) button';

const NONE = { items: [], undo: null };
export function useToastHost() {
  return useSyncExternalStore(host.subscribe, host.snapshot, () => NONE);
}
