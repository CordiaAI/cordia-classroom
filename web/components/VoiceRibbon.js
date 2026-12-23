import { useEffect, useId, useRef } from 'react';
import { CROSSINGS, markLine, markOutline } from '../lib/cordiaMark.mjs';

// Voice mode's one picture: the infinity shape of the Cordia mark, open ends and all, drawn as a ribbon from the logo's own
// path (lib/cordiaMark.mjs). At rest it is exactly the mark. Its thickness, never its line, is the state:
//   hear: follows the student's voice (--voice-level on the view, set each frame by lib/useVoiceMode.js);
//   speak: a talking rhythm while the Tutor's voice plays (the browser's own voice has no level to follow);
//   think: one swell travels from one open end to the other; off: the mark, quiet, holding still.
// Every change eases from what is on screen now, so a state can turn around at any moment. Reduced motion: each state is one
// still drawing. Decoration only: the words and the state line say everything this shows.
// levelRef: the element that carries --voice-level.

const STILL = { hear: { talk: 0.35, travel: 0 }, speak: { talk: 0.6, travel: 0 }, think: { talk: 0, travel: 1 }, off: { talk: 0, travel: 0 } };
const FULL = Math.PI * 2;
const THINK_SECONDS = 2.6; // one swell, end to end
const BOX = '-40 146 2020 1184'; // the mark in the logo's own units, with room for a swell

// How thick the ribbon is at one place and moment, 1 = as in the logo: `talk` is how loud (0 to 1), `travel` how much of the
// thinking swell shows. The open ends move least, so the gap between them always stays open; where the strands cross they keep
// the logo's width, so their edges run straight through and it still reads as one strand over the other.
const calmAtCrossing = place => CROSSINGS.reduce((calm, at) => calm * (1 - Math.exp(-(((place - at) / 0.085) ** 2))), 1);
const widthFor = (seconds, talk, travel) => {
  const swell = ((seconds / THINK_SECONDS) % 1) * 1.6 - 0.3; // starts and ends past the ends, so it never jumps
  return place => {
    const angle = place * FULL;
    const wave = (0.5 + 0.5 * Math.sin(angle * 4 + seconds * 3.2)) * (0.6 + 0.4 * Math.sin(angle * 2 - seconds * 1.9));
    const from = (place - swell) / 0.11;
    const inner = Math.min(1, Math.min(place, 1 - place) / 0.14);
    return 1 + (0.3 + 0.7 * inner) * calmAtCrossing(place) * (talk * (wave * 0.95 - 0.36) + travel * (0.8 * Math.exp(-from * from) - 0.32));
  };
};
const outline = (seconds, talk, travel) => markOutline(widthFor(seconds, talk, travel));
const LIGHT = markLine(-0.3);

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
      draw();
      // Off and settled: nothing moves, so nothing is drawn.
      if (mode !== 'off' || s.talk > 0.004 || s.travel > 0.004) frame = requestAnimationFrame(step);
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
      <path ref={pathRef} d={outline(1.1, 0, 0)} fill={`url(#${id})`} />
      <path className="voice-ribbon-light" d={LIGHT} />
      <style jsx>{`
        .voice-ribbon { display: block; width: 300px; max-width: 76%; height: auto; overflow: visible; pointer-events: none; will-change: opacity; transition: opacity var(--dur-enter) var(--ease); }
        .voice-ribbon.is-off { opacity: .56; }
        .voice-ribbon-light { fill: none; stroke: var(--ribbon-light); stroke-width: 14; stroke-linecap: round; filter: blur(7px); }
        /* A short window: the ribbon gives way to the words. */
        @media (max-height: 720px) { .voice-ribbon { width: 190px; } }
        @media (max-height: 560px) { .voice-ribbon { width: 120px; } }
        @media (prefers-reduced-motion: reduce) { .voice-ribbon { transition: none; } }
      `}</style>
    </svg>
  );
}
