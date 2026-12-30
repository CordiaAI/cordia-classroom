import { Mover, clamp } from './engine.mjs';

// The switch. Its thumb is two edges, each on its own spring: the front edge leaves first and the back edge drags behind
// (stretch), the front hits the end of the track, the back runs into it (squash), and the track takes the knock.
// Sizes are the track's: 44 by 26 with a 20px thumb (styles/system.css, .c-toggle-track).
const OFF = [3, 23];
const ON = [21, 41];
const HALF = 22;

export class ToggleMotion extends Mover {
  constructor(track, thumb, on) {
    super();
    this.track = track;
    this.thumb = thumb;
    this.on = on;
    const [left, right] = on ? ON : OFF;
    this.left = this.spring(left, 0.3, 0.6);
    this.right = this.spring(right, 0.3, 0.6);
    this.nudge = this.spring(0, 0.26, 0.32, 0.01);
  }
  aim() {
    const wide = this.pressed ? 6 : 0;
    const left = this.on ? ON[0] - wide : OFF[0];
    const right = this.on ? ON[1] : OFF[1] + wide;
    const way = left + right - this.left.x - this.right.x;
    if (this.pressed || Math.abs(way) < 12) { this.left.tune(0.24, 0.62); this.right.tune(0.24, 0.62); }
    else {
      (way > 0 ? this.right : this.left).tune(0.25, 0.8);
      (way > 0 ? this.left : this.right).tune(0.44, 0.5);
    }
    this.left.to(left);
    this.right.to(right);
    this.wake();
  }
  set(on) { this.on = on; this.aim(); }
  press() { this.pressed = true; this.held = true; this.grab = null; this.aim(); }
  // x: the pointer, from the track's left edge
  drag(x, speed) {
    this.grab ??= (this.left.x + this.right.x) / 2 - x;
    const middle = clamp(x + this.grab, 14, 30);
    const lead = clamp(speed / 60, -7, 7);
    this.left.tune(lead > 0 ? 0.16 : 0.07, 0.8).to(clamp(middle - 12, 3, 20));
    this.right.tune(lead > 0 ? 0.07 : 0.16, 0.8).to(clamp(middle + 12, 24, 41));
    this.wake();
  }
  // Let go: where a drag leaves it, on or off. The caller switches it, or it goes back.
  release(speed = 0) {
    this.pressed = false;
    this.held = false;
    const to = this.grab == null ? this.on : (this.left.x + this.right.x) / 2 + speed * 0.08 > HALF;
    if (this.grab != null && to === this.on) { this.left.v = speed * 0.3; this.right.v = speed * 0.3; }
    this.aim();
    return to;
  }
  limit() {
    for (const [edge, wall, way] of [[this.right, 42, 1], [this.left, 2, -1]]) {
      if ((edge.x - wall) * way <= 0) continue;
      edge.x = wall;
      if (edge.v * way > 0) { if (Math.abs(edge.v) > 40) this.nudge.kick(edge.v * 0.16); edge.v *= -0.18; }
    }
    if (this.right.x - this.left.x < 12.5) { if (this.on) this.left.x = this.right.x - 12.5; else this.right.x = this.left.x + 12.5; }
  }
  draw() {
    const width = this.right.x - this.left.x;
    const height = clamp(20 * (20 / width) ** 0.62, 12.5, 24.5); // as it lengthens it thins
    const middle = (this.left.x + this.right.x) / 2;
    // The thumb sits inside the track's 1px border.
    Object.assign(this.thumb.style, { width: `${width}px`, height: `${height}px`, transform: `translate(${this.left.x - 1}px, ${12 - height / 2}px)` });
    this.track.style.setProperty('--at', `${middle - 1}px`);
    this.track.style.setProperty('--fill', `${clamp((middle - 13) / 18, 0, 1) ** 1.5 * 44}px`);
    this.track.style.transform = `translateX(${this.nudge.x}px)`;
    this.track.dataset.moving = '';
  }
  // At rest the stylesheet draws it again.
  rest() {
    this.thumb.removeAttribute('style');
    this.track.removeAttribute('style');
    delete this.track.dataset.moving;
  }
}
