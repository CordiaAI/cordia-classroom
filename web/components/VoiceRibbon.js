import { useEffect, useId, useRef } from 'react';

// Voice mode's one picture: Cordia's infinity line, drawn as a ribbon. Its thickness is the state:
//   hear: follows the student's voice (--voice-level on the view, set each frame by lib/useVoiceMode.js);
//   speak: a talking rhythm while the Tutor's voice plays (the browser's own voice has no level to follow);
//   think: one swell travels the line; off: a thin, quiet line that holds still.
// Every change eases from what is on screen now, so a state can turn around at any moment. Reduced motion: each state is one
// still drawing. Decoration only: the words and the state line say everything this shows.
// levelRef: the element that carries --voice-level.

const W = 340;
const H = 136;
const POINTS = 140;
const HALF_WIDTH = W * 0.44;
const HEIGHT = H * 1.02;
const THIN = H * 0.026;
const SWELL = H * 0.085;
const STILL = { hear: { talk: 0.35, travel: 0 }, speak: { talk: 0.6, travel: 0 }, think: { talk: 0, travel: 1 }, off: { talk: 0, travel: 0 } };

const FULL = Math.PI * 2;
const at = angle => {
  const spread = 1 + Math.sin(angle) ** 2;
  return [W / 2 + (HALF_WIDTH * Math.cos(angle)) / spread, H / 2 + (HEIGHT * Math.sin(angle) * Math.cos(angle)) / spread];
};
// The line itself never moves, only its thickness: each point and the direction across the line are worked out once.
const LINE = Array.from({ length: POINTS + 1 }, (_, index) => {
  const angle = (index / POINTS) * FULL;
  const [x, y] = at(angle);
  const [nextX, nextY] = at(angle + 0.001);
  const length = Math.hypot(nextX - x, nextY - y) || 1;
  return { angle, x, y, acrossX: -(nextY - y) / length, acrossY: (nextX - x) / length };
});
const pathOf = points => `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`;
const LIGHT = pathOf(LINE.map(({ x, y }) => [x - H * 0.008, y - H * 0.016]));

// The ribbon's outline for one moment: `talk` is how loud (0 to 1), `travel` how much of the thinking swell shows.
function outline(seconds, talk, travel) {
  const left = [];
  const right = [];
  for (const { angle, x, y, acrossX, acrossY } of LINE) {
    const wave = 0.35 + 0.65 * Math.abs(Math.sin(angle * 5 + seconds * 2.2) * Math.sin(angle * 2 - seconds * 1.3));
    const from = Math.abs(((((angle - seconds * 2.4) % FULL) + FULL) % FULL) - Math.PI); // from the swell's middle
    const width = THIN + SWELL * (talk * wave + travel * Math.exp(-from * from * 3));
    left.push([x + acrossX * width, y + acrossY * width]);
    right.push([x - acrossX * width, y - acrossY * width]);
  }
  return `${pathOf(left)}L${pathOf(right.reverse()).slice(1)}Z`;
}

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
    <svg className={`voice-ribbon is-${mode}`} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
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
        .voice-ribbon { display: block; width: ${W}px; max-width: 76%; height: auto; overflow: visible; pointer-events: none; will-change: opacity; transition: opacity var(--dur-enter) var(--ease); }
        .voice-ribbon.is-off { opacity: .42; }
        .voice-ribbon-light { fill: none; stroke: var(--ribbon-light); stroke-width: 2; stroke-linecap: round; filter: blur(1.2px); }
        /* A short window: the ribbon gives way to the words. */
        @media (max-height: 720px) { .voice-ribbon { width: 190px; } }
        @media (max-height: 560px) { .voice-ribbon { width: 120px; } }
        @media (prefers-reduced-motion: reduce) { .voice-ribbon { transition: none; } }
      `}</style>
    </svg>
  );
}
