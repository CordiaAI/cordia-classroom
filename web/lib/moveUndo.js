import { useEffect, useRef, useState } from 'react';
import { MOVE_UNDO_MS } from './guideActions';

// The Undo toast of a move that made a shared guide private ("Moved to FILM 201. Now private."). One at a time:
// a newer move replaces it, as a second delete takes the first one's Undo. It stays MOVE_UNDO_MS (never under
// UNDO_MIN_MS) and nothing else on the page hides it: pages draw it through toastStack's moveUndo.
// offer({ id, from, unsharedFrom, text }) shows it; run(send) clears it and calls send(offer) once, answering
// { offer, result } (or null when there is nothing to undo), the page doing the rest: the message, and
// where the guide is now.
export function useMoveUndo() {
  const [offered, setOffered] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    offered,
    text: offered ? offered.text : '',
    offer(next) {
      clearTimeout(timer.current);
      setOffered(next);
      timer.current = setTimeout(() => setOffered(null), MOVE_UNDO_MS);
    },
    clear() { clearTimeout(timer.current); setOffered(null); },
    async run(send) {
      const current = offered;
      if (!current) return null;
      clearTimeout(timer.current);
      setOffered(null);
      return { offer: current, result: await send(current) };
    },
  };
}
