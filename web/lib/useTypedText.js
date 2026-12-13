import { useEffect, useRef, useState } from 'react';
import { nextShown } from './typedText.mjs';

// The part of `text` to show now: it types toward the whole text one animation frame at a time (lib/typedText.mjs).
// Reduced motion shows the text as it arrives.
export default function useTypedText(text) {
  const [shown, setShown] = useState(0);
  const frame = useRef(0);
  const target = text.length;
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setShown(target); return undefined; }
    const tick = () => setShown(current => {
      const next = nextShown(current > target ? 0 : current, target);
      if (next < target) frame.current = requestAnimationFrame(tick);
      return next;
    });
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [target]);
  return text.slice(0, Math.min(shown, target));
}
