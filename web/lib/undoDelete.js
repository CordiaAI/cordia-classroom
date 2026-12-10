import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getToken } from './api';
import { createUndoQueue, pathsOf, sendDeleteFrom, settledLine, settledMs } from './guideActions';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
export const UNDO_MS = 6000;

const NONE = { pending: null, hidden: new Set() };

// Delete with a 6-second Undo: the item disappears at once, the request is sent only when the toast
// runs out (or right away if the page closes first). The item stays hidden until the server answers:
// then onDeleted(item) says it is gone for good, or onFailed(item, message) says why it is back.
// pending: { id, title, path?, also? } (path defaults to the guide; also: more paths deleted with it)
// hidden: ids to leave out of the list (the one waiting and the ones being deleted)
// source: the page that owns the queue; it is named in the announcement so that page does not read its own lists again.
export function useUndoDelete({ onUndo, onDeleted, onFailed, source } = {}) {
  const callbacks = useRef({});
  callbacks.current = { onUndo, onDeleted, onFailed };
  const queue = useMemo(() => {
    const subscribers = new Set();
    const made = createUndoQueue({
      send: sendDeleteFrom(source),
      delay: UNDO_MS,
      onChange: () => subscribers.forEach(listener => listener()),
      onDeleted: item => callbacks.current.onDeleted?.(item),
      onFailed: (item, message) => callbacks.current.onFailed?.(item, message),
    });
    return { ...made, subscribe: listener => { subscribers.add(listener); return () => subscribers.delete(listener); } };
  }, [source]);
  const state = useSyncExternalStore(queue.subscribe, queue.snapshot, () => NONE);

  useEffect(() => {
    const onUnload = () => {
      const item = queue.leave();
      if (!item) return;
      for (const path of pathsOf(item)) {
        fetch(API + path, { method: 'DELETE', keepalive: true, headers: { Authorization: 'Bearer ' + getToken() } });
      }
    };
    window.addEventListener('pagehide', onUnload);
    return () => { window.removeEventListener('pagehide', onUnload); queue.flush(); };
  }, [queue]);

  return {
    pending: state.pending,
    hidden: state.hidden,
    remove: queue.remove,
    // Send what is waiting now: another Undo is taking its place (the class page's Mark done).
    flush: queue.flush,
    undo() {
      const item = queue.undo();
      callbacks.current.onUndo?.(item);
    },
  };
}

// The "became final" line of a page with Undo (lib/guideActions.mjs settledLine): settle(title, verb) when a newer
// action took an Undo away from something that is now done for good. Entries made while the line shows join it;
// it stays SETTLED_MS (4s) from the last one, longer for a long line. Returns [line, settle].
export function useSettledLine() {
  const [entries, setEntries] = useState([]);
  const line = settledLine(entries);
  useEffect(() => {
    if (!entries.length) return undefined;
    const timer = setTimeout(() => setEntries([]), settledMs(line));
    return () => clearTimeout(timer);
  }, [entries]);
  const settle = useCallback((title, verb = 'deleted') => setEntries(current => [...current, { title, verb }]), []);
  return [line, settle];
}
