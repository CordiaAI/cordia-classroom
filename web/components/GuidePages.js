import { useEffect, useRef } from 'react';
import { guard } from '../lib/physics/engine.mjs';
import { PagesMotion } from '../lib/physics/pages.mjs';
import useMover from '../lib/physics/useMover';

const LOOK_MS = 6000; // the Library reads its list again when a guide is ready; its row is expected within this

// The pages landing on a Building notice (lib/physics/pages.mjs). Drawn only: the notice says it all in words.
export default function GuidePages({ note, title, guideId, ready }) {
  const canvas = useRef(null);
  const pages = useMover(() => new PagesMotion(canvas.current, note.current));

  useEffect(() => { guard(() => pages().start(title)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The theme or the accent changed under them.
  useEffect(() => {
    const watch = new MutationObserver(() => guard(() => { pages().paint(title); pages().draw(); }));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-look'] });
    return () => watch.disconnect();
  }, [title]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return undefined;
    const motion = guard(pages);
    if (!motion) return undefined;
    motion.onLeave = () => note.current?.classList.add('pages-left');
    guard(() => motion.finish());
    const row = () => document.querySelector(`.library .lib-list [data-row="guide:${CSS.escape(String(guideId))}"]`);
    if (!document.querySelector('.library') || row()) return undefined;
    // Seen before it is painted, so the row opens up instead of being there and going again.
    const watch = new MutationObserver(() => { const found = row(); if (found) { stop(); guard(() => motion.land(found), () => motion.stop()); } });
    const timer = setTimeout(() => watch.disconnect(), LOOK_MS);
    const stop = () => { watch.disconnect(); clearTimeout(timer); };
    watch.observe(document.querySelector('.library'), { childList: true, subtree: true });
    return stop;
  }, [ready, guideId]); // eslint-disable-line react-hooks/exhaustive-deps

  return <canvas ref={canvas} className="guide-pages" aria-hidden="true" />;
}
