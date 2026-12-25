// The numbers behind the app's physical motion, with no page in them, so tests can read them.

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Elastic pull: how far something moves when it is pulled `over` px past its edge. It follows at first, gives less
// and less, and never reaches `most`.
export function rubberBand(over, most) {
  const pull = Math.abs(over);
  return Math.sign(over) * (1 - 1 / ((pull * 0.55) / most + 1)) * most;
}

// Frames for something small and round that slides from one place to another: it stretches along its travel, lands
// squashed against the side it arrived at, and settles. Volume is kept (scaleX times scaleY is 1).
//   from  { x, sx, sy }: where it is and how it is shaped now, so a change of mind turns round from there
//   to, y, width (px); stretch and squash: the most it lengthens on the way and flattens on landing
export function glideFrames({ from, to, y = 0, width, stretch = 0.2, squash = 0, steps = 16 }) {
  const land = squash ? 0.62 : 1; // the share of the time spent travelling
  const way = Math.sign(to - from.x);
  return Array.from({ length: steps + 1 }, (_, step) => {
    const t = step / steps;
    const travel = Math.min(1, t / land);
    const after = squash ? clamp((t - land) / (1 - land), 0, 1) : 0;
    const start = (1 - travel) ** 3; // the shape it was already in fades out over the travel
    const x = from.x + (to - from.x) * (1 - start);
    const sx = 1 + stretch * Math.sin(Math.PI * travel) - squash * Math.sin(Math.PI * after) + (from.sx - 1) * start;
    const sy = 1 / (1 + stretch * Math.sin(Math.PI * travel) - squash * Math.sin(Math.PI * after)) + (from.sy - 1) * start;
    const lean = after ? (way * width * (1 - sx)) / 2 : 0; // flattened against the edge, not around its middle
    return { offset: t, transform: `translate(${(x + lean).toFixed(2)}px, ${y}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})` };
  });
}

// Drag tilt: the lean, in degrees, for a speed in px/ms, and one step of the spring that carries the lean there and
// back to level with a small swing.
export const tiltFor = (speed, most) => clamp(speed * most * 0.9, -most, most);
export function springStep({ angle, speed }, target, ms) {
  const dt = Math.min(ms, 32) / 1000;
  const next = speed + (260 * (target - angle) - 20 * speed) * dt;
  return { angle: angle + next * dt, speed: next };
}
