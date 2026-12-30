import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getToken } from './api';
import { createUndoQueue, pathsOf, sendDeleteFrom, undoLine } from './guideActions';
import { UNDO_MS, toasts } from './toasts';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
export { UNDO_MS };

const NONE = { pending: null, hidden: new Set() };

// Delete with a 6-second Undo, app-wide: ONE queue for the whole app, whose Undo lives in the toast host
// (lib/toasts.js), so it outlives the page that made it. The item disappears at once (from every page: `hidden`),
// and the request goes when its Undo window ends, when a newer Undo anywhere takes the slot, or when the tab closes.
// The item stays hidden until the server answers: then the page that made it hears onDeleted(item), or the host
// says why it is back (and onFailed(item, message) lets that page read its lists again).
// An item: { id, title, path?, also? } (path defaults to the guide; also: more paths deleted with it).
const pages = new Map(); // source -> the mounted page's callbacks
// What the server took stays hidden for the session, on every page: a page mounted after the delete (the student
// went from Library to the class page) may have read its list before the delete went, and must not show the item
// again for a moment when it commits (F3 r4).
const committed = new Set();
let queue = null;
let closing = false; // the page is going: nothing waits any more
function sendWaiting() {
  const item = queue.leave();
  if (!item) return;
  for (const path of pathsOf(item)) fetch(API + path, { method: 'DELETE', keepalive: true, headers: { Authorization: 'Bearer ' + getToken() } });
}
function theQueue() {
  if (queue) return queue;
  const subscribers = new Set();
  const made = createUndoQueue({
    send: async item => {
      const result = await sendDeleteFrom(item.source)(item);
      if (result?.ok || result?.partial) committed.add(item.id);
      return result;
    },
    delay: UNDO_MS,
    // The host owns the window (lib/toastHost.mjs): it sends the item (flush) when its Undo leaves.
    setTimer: () => 0,
    clearTimer: () => {},
    onChange: () => subscribers.forEach(listener => listener()),
    onDeleted: item => pages.get(item.source)?.current.onDeleted?.(item),
    onFailed: (item, message) => { toasts.problem(message); pages.get(item.source)?.current.onFailed?.(item, message); },
  });
  // The queue's own hidden set (waiting and sending) plus what was committed, as one stable snapshot.
  let seen = null;
  let merged = NONE;
  const snapshot = () => {
    const own = made.snapshot();
    if (own !== seen) { seen = own; merged = { ...own, hidden: new Set([...own.hidden, ...committed]) }; }
    return merged;
  };
  queue = { ...made, snapshot, subscribe: listener => { subscribers.add(listener); return () => subscribers.delete(listener); } };
  if (typeof window !== 'undefined') {
    // The tab is closing with a delete waiting: it is sent now (keepalive), as it would have been.
    window.addEventListener('pagehide', () => { closing = true; sendWaiting(); });
    window.addEventListener('pageshow', () => { closing = false; });
  }
  return queue;
}

// source: the page using it ('library', 'class'); its callbacks are heard while it is mounted.
// remove(item, { focusAfter }) hides the item and shows its named Undo, with focus on it; focusAfter(why) says where
// focus goes when that Undo leaves with focus on it ('undone': the row that came back; 'expired': the next row).
export function useUndoDelete({ onUndo, onDeleted, onFailed, source } = {}) {
  const callbacks = useRef({});
  callbacks.current = { onUndo, onDeleted, onFailed };
  const q = theQueue();
  useEffect(() => {
    pages.set(source, callbacks);
    return () => { if (pages.get(source) === callbacks) pages.delete(source); };
  }, [source]);
  const state = useSyncExternalStore(q.subscribe, q.snapshot, () => NONE);

  return {
    pending: state.pending,
    hidden: state.hidden,
    remove(item, { focusAfter } = {}) {
      const mine = { ...item, source };
      // The host first: a newer Undo makes the older one final (a waiting delete is sent, and named once it is gone).
      toasts.undo({
        title: mine.title, verb: 'deleted', text: undoLine(mine.title), ms: UNDO_MS, focus: true, focusAfter,
        onFinal: () => q.flush(),
        onUndo: () => { const back = q.undo(); if (back) pages.get(back.source)?.current.onUndo?.(back); },
      });
      q.remove(mine);
      if (closing) sendWaiting(); // deleted as the page closed (lib/physics/holdDelete.mjs)
    },
  };
}
