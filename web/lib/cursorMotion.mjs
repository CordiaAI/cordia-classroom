// Cordia's cursor: the numbers and the curves (docs/redesign/AGENT-CURSOR.md, "The motion"). Pure, so
// web/tests/cursor-motion.test.mjs checks them; lib/cursorEngine.mjs drives the pointer with them.
//
// Storyboard of one step (Normal speed):
//    0ms   the pointer leaves on a fresh gentle arc (bulge 8-14% of the distance, a new side each move)
//  ~80%    it re-measures the target and, if the layout moved, bends the rest of the path to the new spot
//  move    350ms (a short hop) to 700ms (across the screen), DESIGN-SPEC easing, transform only
//  +120ms  it has overshot by 3-6px and settles back
//  +250ms  it hovers, so the real element's own hover (a rail popover) shows
//  click   the 0.97 press on the real element, the accent ring spreads from the tip over 300ms, the soft click
// Fast: half the durations, an 80ms hover, no overshoot, no trail. Demo (?cursor=demo): 1.6x slower, no overshoot.

export const TIMING = {
  moveMin: 350, moveMax: 700, moveFarPx: 1000,
  settle: 120, overshootMin: 3, overshootMax: 6,
  hover: 250, hoverFast: 80,
  press: 90, ripple: 300, ring: 600,
  reducedFade: 150, captionFade: 150,
  // A step's target is waited for up to 10s (a class page loads its guides, Canvas and chats before it draws; TU4a-fix8),
  // with "Loading…" shown after 700ms. Covered by a layer (a dialog's scrim) it is only waited for 3s.
  waitForTarget: 10000, waitUncovered: 3000, loadingAfter: 700, loadingHold: 500, revealSettle: 450, turnWatch: 1500,
  fadeOut: 1500, demoScale: 1.6, fastScale: 0.5,
  trailMinSpeed: 0.35, // px per ms: slower than this, no trail
};

// The DESIGN-SPEC easing (styles/tokens.css --ease): cubic-bezier(0.2, 0.8, 0.2, 1).
export const EASE_CURVE = [0.2, 0.8, 0.2, 1];

// A CSS cubic-bezier as a function of time (Newton steps, then bisection).
export function cubicBezier(x1, y1, x2, y2) {
  const ax = 3 * x1 - 3 * x2 + 1, bx = 3 * x2 - 6 * x1, cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1, by = 3 * y2 - 6 * y1, cy = 3 * y1;
  const x = t => ((ax * t + bx) * t + cx) * t;
  const y = t => ((ay * t + by) * t + cy) * t;
  const dx = t => (3 * ax * t + 2 * bx) * t + cx;
  return progress => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    let t = progress;
    for (let i = 0; i < 6; i++) {
      const err = x(t) - progress;
      const slope = dx(t);
      if (Math.abs(err) < 1e-5) return y(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= err / slope;
    }
    let lo = 0, hi = 1;
    t = progress;
    for (let i = 0; i < 30; i++) {
      const value = x(t);
      if (Math.abs(value - progress) < 1e-5) break;
      if (value < progress) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return y(t);
  };
}
export const ease = cubicBezier(...EASE_CURVE);

export const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

// The speed settings (Settings › Tutor › Cordia's cursor), plus demo mode and reduced motion on top.
export function motionProfile({ speed = 'normal', demo = false, reduced = false, touch = false } = {}) {
  const fast = speed === 'fast';
  return {
    speed,
    scale: (fast ? TIMING.fastScale : 1) * (demo ? TIMING.demoScale : 1),
    glide: !reduced,
    overshoot: !fast && !demo && !reduced,
    trail: !fast && !reduced && speed !== 'instant',
    hover: touch ? 0 : fast ? TIMING.hoverFast : TIMING.hover,
    hoverEvents: !touch,
    arcJitter: !demo,
    touch,
  };
}

// 350ms for a short hop up to 700ms across the screen, scaled by the profile.
export function moveDuration(px, profile = motionProfile()) {
  const t = Math.min(1, Math.max(0, px / TIMING.moveFarPx));
  return Math.round((TIMING.moveMin + (TIMING.moveMax - TIMING.moveMin) * t) * profile.scale);
}

// A fresh gentle arc each move: the control point sits off the straight line by 8-14% of the distance, on the
// side `side` picks (+1 or -1). `random` in [0, 1) varies the bulge; demo mode passes 0.5 for an even arc.
export function arcControl(from, to, side = 1, random = 0.5) {
  const d = distance(from, to);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  if (d < 1) return mid;
  const bulge = d * (0.08 + 0.06 * random) * (side < 0 ? -1 : 1);
  const nx = -(to.y - from.y) / d, ny = (to.x - from.x) / d;
  return { x: mid.x + nx * bulge, y: mid.y + ny * bulge };
}

export function quadratic(from, control, to, t) {
  const u = 1 - t;
  return { x: u * u * from.x + 2 * u * t * control.x + t * t * to.x, y: u * u * from.y + 2 * u * t * control.y + t * t * to.y };
}

// The point `px` past the target along the direction of travel (the overshoot before settling).
export function overshootPoint(from, to, px) {
  const d = distance(from, to);
  if (d < 1) return { ...to };
  return { x: to.x + ((to.x - from.x) / d) * px, y: to.y + ((to.y - from.y) / d) * px };
}
export const overshootPx = (random = 0.5) => TIMING.overshootMin + (TIMING.overshootMax - TIMING.overshootMin) * random;

// The trail is one tapered streak (components/AgentCursor.js, STREAK_MS), not copies of the arrow.

// Typing (item 6): up to 60 characters, 25ms each; longer text types faster the longer it is, the delay shrinking
// smoothly toward 4ms and several characters landing per frame, never more than about 2.5 seconds in all.
// Returns the ticks: [{ chars, delay }] (delay is the wait before that tick's characters land).
export const TYPING = { short: 60, perChar: 25, floor: 4, frame: 16, maxTotal: 2500 };
export function typingPlan(length) {
  const n = Math.max(0, Math.floor(length));
  if (n <= TYPING.short) return Array.from({ length: n }, () => ({ chars: 1, delay: TYPING.perChar }));
  // The per-character delay falls from 25ms toward 4ms as the text grows (25 * 60 / n, never under 4).
  const perChar = Math.max(TYPING.floor, (TYPING.perChar * TYPING.short) / n);
  // Below a frame, several characters land per tick; and the whole is held to the 2.5 second ceiling.
  let chars = Math.max(1, Math.round(TYPING.frame / perChar));
  let delay = Math.max(TYPING.floor, perChar * chars);
  while (Math.ceil(n / chars) * delay > TYPING.maxTotal) chars += 1;
  delay = Math.min(delay, TYPING.maxTotal / Math.ceil(n / chars));
  const ticks = [];
  for (let done = 0; done < n; done += chars) ticks.push({ chars: Math.min(chars, n - done), delay });
  return ticks;
}
export const typingTotal = plan => plan.reduce((sum, tick) => sum + tick.delay, 0);

// The Cordia pill sits 14px right of and 18px below the tip, and flips left or above at the edges.
export const PILL_OFFSET = { x: 14, y: 18 };
export function pillPlacement(tip, size, viewport, margin = 8) {
  let x = tip.x + PILL_OFFSET.x;
  let y = tip.y + PILL_OFFSET.y;
  let flipX = false, flipY = false;
  if (x + size.width > viewport.width - margin) { x = tip.x - PILL_OFFSET.x - size.width; flipX = true; }
  if (y + size.height > viewport.height - margin) { y = tip.y - PILL_OFFSET.y - size.height; flipY = true; }
  return { x: Math.max(margin, x), y: Math.max(margin, y), flipX, flipY };
}

// Where the tip aims on a target: a little inside its centre, so the arrow never covers the label's start.
export function aimPoint(rect) {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

// Is the rect off screen (or under the edges), so it must be scrolled into view first?
export function offScreen(rect, viewport, margin = 24) {
  return rect.bottom < margin || rect.top > viewport.height - margin || rect.right < 0 || rect.left > viewport.width;
}
