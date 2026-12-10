// The app's ONE toast host (feedback F3): every Undo and every message in the app goes through here, and
// components/ToastHost.js, mounted once in the layout, is the only thing that draws a toast. Pure: no React,
// no DOM, so the rules can be tested (web/tests/toast-host.test.mjs).
//
// One toast at a time, in one fixed slot (Jude, 2026-12-02 and 2026-12-05):
// - The slot holds at most the CURRENT MESSAGE and, beside it, the "Undo <item>" CHIP for the one pending Undo.
// - A newer message replaces the current one. An ordinary message never replaces a FAILURE: the failure stays until
//   it times out or is dismissed, and the ordinary message is not shown (it is still announced). A newer failure
//   replaces an older one.
// - One live Undo, app-wide. A newer Undo replaces the chip, and the older one becomes final silently (its onFinal
//   runs: a waiting delete is sent). The chip stays its whole window (at least UNDO_MIN_MS) whatever messages come
//   and go; only its window, its own press, or its owner withdrawing it removes it, so it survives navigation.
// - A press that lands within REPLACE_GUARD_MS of the chip changing to a newer item undoes nothing.
// - Every message is announced when it appears, in order, even one replaced at once or not shown behind a failure
//   (`said`, which components/ToastHost.js reads out one after the other).
import { UNDO_MIN_MS, fullName, toastMs, undoLine } from './guideActions.mjs';

export const UNDO_MS = 6000;
// After the pointer or focus leaves a held Undo (one that waits while it is pointed at), at least this long to act.
export const MIN_LEFT_MS = 2000;
// After the chip changes to a newer item, presses are ignored this long (Jude: "about 300ms").
export const REPLACE_GUARD_MS = 300;
// How many announcements the snapshot keeps (the reader only needs the ones it has not read yet).
const SAID_KEEP = 20;

export const chipLabel = title => `Undo ${fullName(title)}`; // whole: the chip cuts it in the middle on screen only
// An Undo's own message without the item's name, for phones, where the chip beside it already names the item
// ("Supply chains deleted" -> "Deleted"; "Supply chains moved to FILM 201 Cinema. Now private." -> "Moved to FILM 201
// Cinema. Now private."), so the chip has room to show the whole name (F3 review, finding 3). '' when the message does
// not start with the name (then the whole message shows).
export function withoutName(text, title) {
  const lead = undoLine(title, '');
  if (!text || !text.startsWith(lead) || text.length <= lead.length) return '';
  const rest = text.slice(lead.length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

export function createToastHost({ setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
  let seq = 0;
  let saidSeq = 0;
  let message = null; // { id, kind: 'note' | 'problem', text, className }
  let undo = null; // the live Undo entry
  let said = []; // [{ n, id, kind: 'polite' | 'alert', text, shortcut }]
  const timers = { message: null, undo: null };
  const listeners = new Set();
  let snapshot = null;

  function build() {
    return {
      message: message ? { ...message } : null,
      undo: undo ? {
        id: undo.id, title: undo.title, verb: undo.verb, text: undo.text, label: chipLabel(undo.title),
        focus: Boolean(undo.focus), hold: Boolean(undo.hold), shortcut: Boolean(undo.shortcut), className: undo.className || '',
        replaced: Boolean(undo.replaced), pressableAt: undo.pressableAt,
      } : null,
      said,
    };
  }
  function publish() { snapshot = build(); listeners.forEach(listener => listener()); }
  snapshot = build();

  function timed(slot, ms, done) {
    clearTimer(timers[slot]);
    timers[slot] = setTimer(done, ms);
  }
  function announce(id, kind, text, shortcut = false) {
    said = [...said, { n: ++saidSeq, id, kind, text, shortcut }].slice(-SAID_KEEP);
  }

  // Show a message, or only announce it when a failure holds the slot (a failure gives way only to a newer failure).
  // short: the same message without the item's name (phones, beside the chip that names it); never announced.
  function show(kind, text, { ms, className = '', shortcut = false, short = '', id = `${kind}-${++seq}` } = {}) {
    announce(id, kind === 'problem' ? 'alert' : 'polite', text, shortcut);
    if (kind !== 'problem' && message?.kind === 'problem') { publish(); return id; }
    message = { id, kind, text, className, ...(short ? { short } : {}) };
    timed('message', ms || toastMs(text), () => { if (message?.id === id) { message = null; publish(); } });
    publish();
    return id;
  }
  function clear(kind) {
    if (message?.kind !== kind) return;
    clearTimer(timers.message);
    message = null;
    publish();
  }

  // The live Undo leaves: why = 'undone' | 'expired' | 'replaced' | 'withdrawn'.
  function leave(entry, why) {
    clearTimer(timers.undo);
    if (undo === entry) undo = null;
    if (why !== 'replaced') publish();
    if (why === 'expired' || why === 'replaced') {
      try { entry.onFinal?.(why); } catch { /* the owner reports its own failure */ }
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
    // A plain message. It replaces the current message, unless that is a failure.
    // className: a look of its own (the saved-chats toast is .c-chat-toast).
    say(text, options = {}) {
      if (!text) { clear('note'); return null; }
      return show('note', String(text), options);
    },
    // Something did not go through. It replaces whatever message shows, a failure included.
    problem(text, options = {}) {
      if (!text) { clear('problem'); return null; }
      return show('problem', String(text), options);
    },
    // A message's own close button (a failure stays until then, or until it times out).
    dismiss(id) {
      if (!message || message.id !== id) return false;
      clearTimer(timers.message);
      message = null;
      publish();
      return true;
    },
    // An Undo. title names the item ("Related rates"), verb what happened to it ("deleted", "moved", "marked done");
    // text (the message shown with it) defaults to "<title> <verb>". onUndo: the chip (or the shortcut) was pressed.
    // onFinal(why): its window ended, or a newer Undo took its place. onGone(why): it left, for any reason.
    // focus: put focus on the chip once it is fully shown. hold: its time waits while the pointer or focus is on it.
    // shortcut: Ctrl/Cmd+Z presses it.
    undo({ title, verb = 'deleted', text, ms = UNDO_MS, onUndo, onFinal, onGone, focus = false, hold = false, shortcut = false, className = '' } = {}) {
      const id = `undo-${++seq}`;
      const earlier = undo;
      const entry = { id, title, verb, text: text || undoLine(title, verb), onUndo, onFinal, onGone, focus, hold, shortcut, className, held: 0, replaced: Boolean(earlier) };
      if (earlier) leave(earlier, 'replaced');
      undo = entry;
      arm(entry, Math.max(ms, UNDO_MIN_MS));
      // A press meant for the item the chip named a moment ago must not undo this one.
      entry.pressableAt = earlier ? entry.since + REPLACE_GUARD_MS : entry.since;
      // What happened shows as the current message (unless a failure holds the slot); the chip sits beside it.
      show('note', entry.text, { id: `${id}-said`, className, shortcut, short: withoutName(entry.text, title) });
      return id;
    },
    // The chip: the Undo leaves and its owner puts things back. Only the live one answers, and not in the moment
    // after it changed to a newer item.
    press(id) {
      const entry = undo;
      if (!entry || (id && entry.id !== id)) return false;
      if (now() < entry.pressableAt) return false;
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
      if (!entry.held) { const keep = entry.pressableAt; arm(entry, Math.max(entry.left, MIN_LEFT_MS)); entry.pressableAt = keep; }
    },
    live: () => (undo ? { id: undo.id, title: undo.title, verb: undo.verb } : null),
  };
}
