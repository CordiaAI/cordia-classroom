import { useCallback, useEffect, useMemo, useState } from 'react';

// For a drawing that is wider than its frame (a phone): which sides have more to scroll to, for the soft fade on
// those edges, and a one-line hint under the frame until the student first scrolls it. Call refresh() after the
// drawing inside changes; resizes and scrolls are followed on their own. A new `drawing` key (new content, or the
// frame element remounted) starts over: listeners move to the current element and the hint shows again.
export default function useScrollMore(ref, drawing = '') {
  const [state, setState] = useState({ start: false, end: false, scrolled: false, touch: false });

  const refresh = useCallback(() => {
    const frame = ref.current;
    if (!frame) return;
    const room = frame.scrollWidth - frame.clientWidth;
    const start = room > 1 && frame.scrollLeft > 1;
    const end = room > 1 && frame.scrollLeft < room - 1;
    const touch = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    setState(old => (old.start === start && old.end === end && old.touch === touch ? old : { ...old, start, end, touch }));
  }, [ref]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return undefined;
    setState(old => (old.scrolled ? { ...old, scrolled: false } : old));
    // A scroll the page makes (opening a mind map on its centre) is not the student's; only a drag or wheel counts.
    const moved = () => setState(old => (old.scrolled ? old : { ...old, scrolled: true }));
    frame.addEventListener('scroll', refresh, { passive: true });
    frame.addEventListener('pointerdown', moved, { passive: true });
    frame.addEventListener('wheel', moved, { passive: true });
    frame.addEventListener('touchstart', moved, { passive: true });
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh);
    watch?.observe(frame);
    refresh();
    return () => {
      frame.removeEventListener('scroll', refresh);
      frame.removeEventListener('pointerdown', moved);
      frame.removeEventListener('wheel', moved);
      frame.removeEventListener('touchstart', moved);
      watch?.disconnect();
    };
  }, [ref, refresh, drawing]);

  const side = state.start && state.end ? 'both' : state.start ? 'start' : state.end ? 'end' : undefined;
  return useMemo(() => ({
    props: side ? { 'data-more': side } : {},
    hint: side && !state.scrolled
      ? <p className="cv-more" aria-hidden="true">{state.touch ? 'Swipe sideways to see the rest' : 'Scroll sideways to see the rest'}</p>
      : null,
    refresh,
  }), [side, state.scrolled, state.touch, refresh]);
}
