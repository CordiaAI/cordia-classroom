import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../lib/motion';
import { outlineTopics, readTopics } from '../lib/outlineTopics.mjs';

const READ_TICK_MS = 4000;
const headings = () => [...document.querySelectorAll('.oe-page h2')];

// The outline's jump list: every topic, in full, beside the outline as it scrolls; the one being read is lit.
// It also keeps the guide's reading progress (the "Read 40%" in Library): a topic is read once its end has been on
// screen for a moment. onProgress gets 0-1 and is called only when it grows.
export default function OutlineTopics({ notes, progress = 0, onProgress }) {
  const topics = outlineTopics(notes);
  const total = topics.length;
  const [current, setCurrent] = useState(0);
  const listRef = useRef(null);
  const report = useRef(onProgress);
  report.current = onProgress;
  const start = useRef(progress);
  const picked = useRef(null); // the topic just jumped to stays lit, even one too near the end to reach the top

  useEffect(() => {
    if (!total) return undefined;
    let frame = 0;
    const place = () => {
      const line = window.innerHeight * 0.3;
      const at = headings().findLastIndex(heading => heading.getBoundingClientRect().top <= line);
      const ended = at >= 0 && document.querySelector('.oe-page').getBoundingClientRect().bottom <= window.innerHeight;
      setCurrent(picked.current ?? (ended ? total - 1 : Math.max(0, Math.min(total - 1, at))));
    };
    const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
    const letGo = () => { picked.current = null; };
    const LET_GO = ['wheel', 'touchmove', 'keydown', 'pointerdown'];
    place();
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    LET_GO.forEach(type => window.addEventListener(type, letGo, { capture: true, passive: true }));
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      LET_GO.forEach(type => window.removeEventListener(type, letGo, true));
    };
  }, [total]);

  // A long list keeps the current topic in sight without moving the page.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[current];
    if (!row || list.scrollHeight <= list.clientHeight) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [current]);

  useEffect(() => {
    if (!total) return undefined;
    let read = Math.floor(start.current * total + 1e-6);
    const timer = setInterval(() => {
      if (document.hidden || read >= total) return;
      const page = document.querySelector('.oe-page');
      if (!page) return;
      const ends = [...headings().slice(1).map(heading => heading.getBoundingClientRect().top), page.getBoundingClientRect().bottom];
      const next = readTopics(read, ends.filter(end => end <= window.innerHeight).length, total);
      if (next === read) return;
      read = next;
      report.current?.(read / total);
    }, READ_TICK_MS);
    return () => clearInterval(timer);
  }, [total]);

  if (total < 2) return null;

  function jump(index) {
    const heading = headings()[index];
    if (!heading) return;
    picked.current = index;
    setCurrent(index);
    heading.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }

  return (
    <nav className="c-card outline-topics" aria-label="Topics">
      <ol ref={listRef}>
        {topics.map((topic, index) => (
          <li key={index}>
            <button type="button" className={'topic-row' + (index === current ? ' is-active' : '')} aria-current={index === current ? 'location' : undefined} onClick={() => jump(index)}>
              <span className="c-meta">{index + 1}</span><span>{topic}</span>
            </button>
          </li>
        ))}
      </ol>
      <style jsx>{`
        .outline-topics { position: sticky; top: calc(var(--bar-h) + 16px); display: grid; max-height: calc(100vh - var(--bar-h) - 32px); padding: 8px; }
        ol { position: relative; display: grid; gap: 4px; align-content: start; min-height: 0; overflow-y: auto; margin: 0; padding: 0; list-style: none; border-radius: var(--r-input); }
        .topic-row { display: grid; grid-template-columns: 1.5em minmax(0, 1fr); gap: 4px; align-items: baseline; width: 100%; min-height: 40px; padding: 10px 12px 10px 16px; border: 0 solid transparent; border-radius: var(--r-input); background: none; color: var(--ink); text-align: left; overflow-wrap: anywhere; font: 600 0.8125rem/1.5 var(--font-sans); cursor: pointer; }
        .topic-row .c-meta { font: inherit; font-variant-numeric: tabular-nums; }
        .topic-row.is-active { color: var(--current-ink); }
        @media (hover: hover) { .topic-row:not(.is-active):hover { background: var(--olive-tint); } }
        @media (max-width: 1199px) { .outline-topics { display: none; } }
      `}</style>
    </nav>
  );
}
