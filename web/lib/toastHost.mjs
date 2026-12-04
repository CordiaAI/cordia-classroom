// The app's ONE toast host (feedback F3): every Undo and every message in the app goes through here, and
// components/ToastHost.js, mounted once in the layout, is the only thing that draws a toast. Pure: no React,
// no DOM, so the rules can be tested (web/tests/toast-host.test.mjs).
//
// The rules (T7's, kept exactly, and made app-wide):
// - One live Undo. A newer Undo, from any page, makes the older one final (its onFinal runs: a waiting delete is
//   sent) and the "became final" line names it ("Related rates deleted") for at least SETTLED_MS.
// - The stack is [problem?, became-final line?, message?, Undo?] from the top (toastStack): nothing takes Undo's
//   place and nothing hides anything else: a failure, the line, a message and the Undo show together.
// - An Undo stays at least UNDO_MIN_MS, and only its own window, its own button, or its owner withdrawing it
//   removes it. Nothing a page does on leaving touches it, so it survives navigation.
import { UNDO_MIN_MS, settledLine, settledMs, toastMs, toastStack, undoLine } from './guideActions.mjs';

export const UNDO_MS = 6000;
// After the pointer or focus leaves a held Undo (one that waits while it is pointed at), at least this long to act.
export const MIN_LEFT_MS = 2000;

export function createToastHost({ setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
  let seq = 0;
  let problem = null; // { id, text }
  let note = null; // { id, text }
  let settled = []; // [{ title, verb }]
  let settledId = 0;
  let undo = null; // the live Undo entry
  const timers = { problem: null, note: null, settled: null, undo: null };
  const listeners = new Set();
  let snapshot = null;

  function build() {
    const line = settledLine(settled);
    const texts = toastStack({ problem: problem?.text || '', settled: line, toast: note?.text || '', undoPending: Boolean(undo), undoText: undo?.text || '' });
    const items = texts.map(item => {
      if (item.kind === 'problem') return { ...item, id: problem.id, className: problem.className || '' };
      if (item.kind === 'undo') return { ...item, id: undo.id, className: undo.className || '', shortcut: Boolean(undo.shortcut) };
      return item.settled ? { ...item, id: `settled-${settledId}` } : { ...item, id: note.id, className: note.className || '' };
    });
    return { items, undo: undo ? { id: undo.id, text: undo.text, focus: Boolean(undo.focus), hold: Boolean(undo.hold), shortcut: Boolean(undo.shortcut), className: undo.className || '' } : null };
  }
  function publish() { snapshot = build(); listeners.forEach(listener => listener()); }
  snapshot = build();

  function timed(slot, ms, done) {
    clearTimer(timers[slot]);
    timers[slot] = setTimer(done, ms);
  }

  function settle(title, verb = 'deleted') {
    // One line while it shows (it grows: "One and Two deleted"), so it keeps its place and its id.
    if (!settled.length) settledId += 1;
    settled = [...settled, { title, verb }];
    // The line stays SETTLED_MS from its last entry (longer when it is long to read).
    timed('settled', settledMs(settledLine(settled)), () => { settled = []; publish(); });
    publish();
  }

  // The live Undo leaves: why = 'undone' | 'expired' | 'replaced' | 'withdrawn'.
  function leave(entry, why) {
    clearTimer(timers.undo);
    if (undo === entry) undo = null;
    publish();
    if (why === 'expired' || why === 'replaced') {
      let result;
      try { result = entry.onFinal?.(why); } catch { result = undefined; }
      // A newer action made it final: the line says so, once it really is (a delete the server took).
      if (why === 'replaced') {
        if (result && typeof result.then === 'function') result.then(answer => { if (answer?.ok) settle(entry.title, entry.verb); }, () => {});
        else settle(entry.title, entry.verb);
      }
    }
    entry.onGone?.(why);
  }

  function arm(entry, ms) {
    entry.left = ms;
    entry.since = now();
    timed('undo', ms, () => { if (undo === entry) leave(entry, 'expired'); });
  }

  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    snapshot: () => snapshot,
    // A plain message. One at a time; it stacks above Undo, never in its place.
    // className: a look of its own (the saved-chats toast is .c-chat-toast).
    say(text, { ms, className = '' } = {}) {
      if (!text) { clearTimer(timers.note); note = null; publish(); return null; }
      const id = `note-${++seq}`;
      note = { id, text: String(text), className };
      timed('note', ms || toastMs(text), () => { if (note?.id === id) { note = null; publish(); } });
      publish();
      return id;
    },
    // Something did not go through. It wins the message slot over a plain message.
    problem(text, { ms, className = '' } = {}) {
      if (!text) { clearTimer(timers.problem); problem = null; publish(); return null; }
      const id = `problem-${++seq}`;
      problem = { id, text: String(text), className };
      timed('problem', ms || toastMs(text), () => { if (problem?.id === id) { problem = null; publish(); } });
      publish();
      return id;
    },
    // An Undo. title names the item ("Related rates"), verb what happened to it ("deleted", "moved", "marked done");
    // text defaults to "<title> <verb>". onUndo: the button (or the shortcut) was pressed. onFinal(why): its window
    // ended, or a newer Undo took its place (return the request's promise when it sends one: the became-final line
    // waits for { ok: true }). onGone(why): it left the stack, for any reason. focus: put focus on it when shown.
    // hold: its time waits while the pointer or focus is on it. shortcut: Ctrl/Cmd+Z presses it.
    undo({ title, verb = 'deleted', text, ms = UNDO_MS, onUndo, onFinal, onGone, focus = false, hold = false, shortcut = false, className = '' } = {}) {
      const entry = { id: `undo-${++seq}`, title, verb, text: text || undoLine(title, verb), onUndo, onFinal, onGone, focus, hold, shortcut, className, held: 0 };
      const earlier = undo;
      if (earlier) leave(earlier, 'replaced');
      undo = entry;
      arm(entry, Math.max(ms, UNDO_MIN_MS));
      publish();
      return entry.id;
    },
    // Its button: the Undo leaves and its owner puts things back. Only the live one answers.
    press(id) {
      const entry = undo;
      if (!entry || (id && entry.id !== id)) return false;
      leave(entry, 'undone');
      try { entry.onUndo?.(); } catch { /* the owner reports its own failure */ }
      return true;
    },
    // The owner says it no longer applies (it was undone somewhere else): it leaves without a word.
    withdraw(id) {
      if (!undo || undo.id !== id) return false;
      leave(undo, 'withdrawn');
      return true;
    },
    // A held Undo's time stops while the pointer or focus is on it, and restarts with at least MIN_LEFT_MS.
    hold(id) {
      const entry = undo;
      if (!entry?.hold || entry.id !== id) return;
      if (!entry.held) { clearTimer(timers.undo); entry.left -= now() - entry.since; }
      entry.held += 1;
    },
    release(id) {
      const entry = undo;
      if (!entry?.hold || entry.id !== id || !entry.held) return;
      entry.held -= 1;
      if (!entry.held) arm(entry, Math.max(entry.left, MIN_LEFT_MS));
    },
    settle,
    live: () => (undo ? { id: undo.id, title: undo.title, verb: undo.verb } : null),
  };
}
