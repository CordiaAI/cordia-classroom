import { useEffect, useId, useRef } from 'react';
import { markLine, markOutline, widthFor } from '../lib/cordiaMark.mjs';

// Voice mode's one picture: the infinity shape of the Cordia mark, open ends and all, drawn as a ribbon from the logo's own
// path (lib/cordiaMark.mjs). At rest it is the mark. Its thickness, never its line, is the state:
//   hear: follows the student's voice (--voice-level on the view, set each frame by lib/useVoiceMode.js);
//   speak: a talking rhythm while the Tutor's voice plays (the browser's own voice has no level to follow);
//   think: one swell travels from one open end to the other; off: the mark, quiet, holding still.
// Every change eases from what is on screen now, so a state can turn around at any moment. Reduced motion: each state is one
// still drawing. Decoration only: the words and the state line say everything this shows.
// `seconds` in STILL: the moment a still drawing shows (for think, the swell full on the first loop, clear of the crossing).
// levelRef: the element that carries --voice-level.

const STILL = {
  hear: { talk: 0.35, travel: 0, seconds: 1.1 },
  speak: { talk: 0.6, travel: 0, seconds: 1.1 },
  think: { talk: 0, travel: 1, seconds: 0.8 },
  off: { talk: 0, travel: 0, seconds: 1.1 },
};
const BOX = '-40 146 2020 1184'; // the mark in the logo's own units, with room for a swell

const outline = (seconds, talk, travel) => markOutline(widthFor(seconds, talk, travel));
const LIGHT = markLine(-0.3);
const AT_REST = markOutline();

export default function VoiceRibbon({ mode, levelRef }) {
  const pathRef = useRef(null);
  const now = useRef({ talk: 0, travel: 0, seconds: 1.1 });
  const id = `voice-ribbon-${useId().replace(/:/g, '')}`;

  useEffect(() => {
    const s = now.current;
    const draw = () => pathRef.current?.setAttribute('d', outline(s.seconds, s.talk, s.travel));
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { Object.assign(s, STILL[mode]); draw(); return undefined; }
    let frame = 0;
    let last = 0;
    const step = time => {
      const passed = last ? Math.min(0.05, (time - last) / 1000) : 0;
      last = time;
      s.seconds += passed;
      const level = mode === 'hear' ? Number(levelRef.current?.style.getPropertyValue('--voice-level')) || 0
        : mode === 'speak' ? 0.35 + 0.45 * Math.abs(Math.sin(s.seconds * 3.1) * Math.sin(s.seconds * 1.7 + 1)) : 0;
      s.talk += (level - s.talk) * Math.min(1, passed * 9);
      s.travel += ((mode === 'think' ? 1 : 0) - s.travel) * Math.min(1, passed * 5);
      // Off and settled: the mark itself, and nothing more is drawn.
      const settled = mode === 'off' && s.talk < 0.004 && s.travel < 0.004;
      if (settled) Object.assign(s, { talk: 0, travel: 0 });
      draw();
      if (!settled) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [mode, levelRef]);

  return (
    <svg className={`voice-ribbon is-${mode}`} viewBox={BOX} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="var(--ribbon-edge)" />
          <stop offset="0.55" stopColor="var(--ribbon-deep)" />
          <stop offset="1" stopColor="var(--ribbon-edge)" />
        </linearGradient>
      </defs>
      <path ref={pathRef} d={AT_REST} fill={`url(#${id})`} />
      <path className="voice-ribbon-light" d={LIGHT} />
      <style jsx>{`
        .voice-ribbon { display: block; width: 300px; max-width: 76%; height: auto; overflow: visible; pointer-events: none; will-change: opacity; transition: opacity var(--dur-enter) var(--ease); }
        .voice-ribbon.is-off { opacity: .56; }
        .voice-ribbon-light { fill: none; stroke: var(--ribbon-light); stroke-width: 14; stroke-linecap: round; filter: blur(7px); }
        /* A short window: the ribbon gives way to the words. */
        @media (max-height: 720px) { .voice-ribbon { width: 130px; } }
        @media (max-height: 560px) { .voice-ribbon { width: 82px; } }
        @media (prefers-reduced-motion: reduce) { .voice-ribbon { transition: none; } }
      `}</style>
    </svg>
  );
}
