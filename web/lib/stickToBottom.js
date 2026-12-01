import { useEffect, useRef } from 'react';

// A chat thread that was at its end stays at its end while it changes width: the tool pane opening beside it
// narrows it over 240ms, the words wrap taller, and the newest reply (with its tool card) would otherwise end
// up under the composer. Each width the thread passes through, and the width it settles at, pins it again.
// A new message (`latest` changes) means the thread is going to its end (lib/useTutorChat.js scrolls there);
// scrolling up away from the end lets go until the student is back at the end.
export function useStickToBottom(element, latest) {
  const pinned = useRef(true);
  useEffect(() => { pinned.current = true; }, [latest]);
  useEffect(() => {
    if (!element) return undefined;
    const gap = () => element.scrollHeight - element.scrollTop - element.clientHeight;
    let lastTop = element.scrollTop;
    let lastWidth = element.clientWidth;
    const onScroll = () => {
      const top = element.scrollTop;
      if (gap() <= 2) pinned.current = true;
      else if (top < lastTop - 1) pinned.current = false;
      lastTop = top;
    };
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      if (pinned.current && gap() > 1) {
        element.scrollTop = element.scrollHeight;
        lastTop = element.scrollTop;
      }
    });
    observer.observe(element);
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => { observer.disconnect(); element.removeEventListener('scroll', onScroll); };
  }, [element]);
}
