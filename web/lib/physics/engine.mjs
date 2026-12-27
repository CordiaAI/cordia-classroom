// The app's motion engine: real springs on one shared clock. Every moving control is a Mover, drawn from its springs on
// each frame, so it can be grabbed, turned round or repeated halfway and carries on from the place and speed it has.
// The parts built on it are the other files in this folder; components own a part and tell it what happened.
//
//   to move something new: extend Mover, make springs with this.spring(), aim them with .to(), draw them in draw()
//   it runs only while something moves: wake() starts it, and it stops itself once every spring is at rest (rest())
//   with reduced motion every spring is simply at its target, so a part ends in the same place without travelling
const STEP = 1 / 240; // s: the springs are worked out this often, whatever the screen's own rate
const LONGEST = 0.1; // s: a stalled page picks up where it was instead of leaping ahead

const active = new Set();
let frame = 0;
let last = 0;

function loop(now) {
  const dt = Math.min(LONGEST, last ? (now - last) / 1000 : 1 / 60);
  last = now;
  for (const mover of [...active]) {
    guard(() => mover.advance(dt), () => { active.delete(mover); mover.broke(); }); // one broken part must not stop the others
  }
  frame = active.size ? requestAnimationFrame(loop) : 0;
  if (!frame) last = 0;
}

// Motion is decoration. Whatever starts one from a component goes through here, so a motion that fails is only a motion that
// doesn't play: the click, the message or the page it belongs to carries on. undo: puts back what it had begun.
export function guard(run, undo) {
  try { return run(); } catch (error) {
    console.error(error);
    if (undo) guard(undo);
    return undefined;
  }
}

let query = null;
export function still() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  query ||= window.matchMedia('(prefers-reduced-motion: reduce)');
  return query.matches;
}

export const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// Elastic pull: how far something moves when it is pulled `over` px past its end. It follows at first, gives less and
// less, and never reaches `most`.
export const rubber = (over, most) => Math.sign(over) * most * (1 - 1 / ((Math.abs(over) * 0.6) / most + 1));

// response: about how long, in seconds, it takes to get there. damping: 1 arrives without passing, less overshoots.
// eps: how close to its target counts as there.
export class Spring {
  constructor(x, response, damping, eps = 0.02) { this.x = x; this.t = x; this.v = 0; this.eps = eps; this.tune(response, damping); }
  tune(response, damping) { const w = (2 * Math.PI) / response; this.k = w * w; this.c = 2 * damping * w; return this; }
  to(target) { this.t = target; return this; }
  kick(speed) { if (!still()) this.v += speed; return this; }
  set(x) { this.x = x; this.t = x; this.v = 0; return this; }
  step(h) {
    this.v += (this.k * (this.t - this.x) - this.c * this.v) * h;
    this.x += this.v * h;
    if (this.resting()) { this.x = this.t; this.v = 0; }
  }
  resting() { return Math.abs(this.t - this.x) < this.eps && Math.abs(this.v) < this.eps * 12; }
}

export class Mover {
  constructor() { this.springs = []; this.timers = []; this.time = 0; this.held = false; }
  spring(...args) { const spring = new Spring(...args); this.springs.push(spring); return spring; }
  after(ms, fn) { const timer = { at: this.time + ms / 1000, fn }; this.timers.push(timer); this.wake(); return timer; }
  cancel(timer) { this.timers = this.timers.filter(other => other !== timer); }
  wake() { active.add(this); if (!frame) frame = requestAnimationFrame(loop); }
  stop() { active.delete(this); this.timers = []; this.held = false; }
  // It threw on a frame. A part that hides or covers something puts it back here.
  broke() { this.stop(); }
  busy() { return this.held || this.timers.length > 0 || this.springs.some(spring => !spring.resting()); }
  // Everything where it is going, now.
  jump() { for (const spring of this.springs) spring.set(spring.t); }

  // For a part: step(h) runs before the springs, limit(h) after them (walls), draw() once a frame, rest() at the end.
  advance(dt) {
    const calm = still();
    for (let left = dt; left > 1e-6; left -= STEP) {
      const h = Math.min(STEP, left);
      this.time += h;
      for (const timer of [...this.timers]) if (timer.at <= this.time && this.timers.includes(timer)) { this.cancel(timer); timer.fn(); }
      this.step?.(h);
      if (calm) this.jump(); else for (const spring of this.springs) spring.step(h);
      this.limit?.(h);
    }
    this.draw();
    if (!this.busy()) { active.delete(this); this.rest?.(); }
  }
}

// A finger or the mouse on an element, for a mover: onDown, onMove, onUp each get { x, y, vx, vy, dx, dy, inside, ok, event },
// in px from the element's corner as it was when pressed, speeds in px/s. ok is false when the browser took the touch
// away (a scroll). The press is followed on the window, so the element's own click stays an ordinary click; after a drag,
// swallowClick() keeps that click from doing anything. Returns a function that lets go of the element.
export function track(element, { onDown, onMove, onUp }) {
  let press = null;
  function point(event, extra) {
    const { box, speed, from } = press;
    const inside = event.clientX >= box.left - 8 && event.clientX <= box.right + 8 && event.clientY >= box.top - 8 && event.clientY <= box.bottom + 8;
    return { x: event.clientX - box.left, y: event.clientY - box.top, dx: event.clientX - from.x, dy: event.clientY - from.y, vx: speed.x, vy: speed.y, inside, event, ...extra };
  }
  function down(event) {
    if (event.button !== 0 || press || event.isPrimary === false) return;
    press = { id: event.pointerId, box: element.getBoundingClientRect(), from: { x: event.clientX, y: event.clientY }, last: event, speed: { x: 0, y: 0 } };
    if (onDown(point(event)) === false) { press = null; return; }
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', drop);
  }
  function move(event) {
    if (event.pointerId !== press?.id) return;
    if (event.pointerType === 'mouse' && !(event.buttons & 1)) { end(event, false); return; } // the button came up somewhere we never heard about
    const dt = Math.max(1, event.timeStamp - press.last.timeStamp) / 1000;
    const blend = 1 - Math.exp(-dt / 0.03);
    press.speed.x += ((event.clientX - press.last.clientX) / dt - press.speed.x) * blend;
    press.speed.y += ((event.clientY - press.last.clientY) / dt - press.speed.y) * blend;
    press.last = event;
    onMove?.(point(event));
  }
  function end(event, ok) {
    if (!press) return;
    if (event.timeStamp - press.last.timeStamp > 80) press.speed = { x: 0, y: 0 }; // it stopped before it let go
    const at = point(event, { ok });
    release();
    onUp(at);
  }
  const up = event => { if (event.pointerId === press?.id) end(event, true); };
  const cancel = event => { if (event.pointerId === press?.id) end(event, false); };
  const drop = () => { if (press) end(press.last, false); };
  function release() {
    press = null;
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    window.removeEventListener('blur', drop);
  }
  element.addEventListener('pointerdown', down);
  return () => { release(); element.removeEventListener('pointerdown', down); };
}

// The click may come a good moment after the finger has left (Safari on a phone), so it is waited for until the next press.
// A click from the keyboard, a screen reader or code (detail 0) is never the one.
export function swallowClick() {
  const done = () => {
    clearTimeout(timer);
    window.removeEventListener('click', stop, true);
    window.removeEventListener('pointerdown', done, true);
  };
  const stop = event => { if (!event.detail) return; event.preventDefault(); event.stopPropagation(); done(); };
  const timer = setTimeout(done, 400);
  window.addEventListener('click', stop, true);
  window.addEventListener('pointerdown', done, true);
}
