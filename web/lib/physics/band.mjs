import { Mover, clamp, mix, rubber } from './engine.mjs';

// A slider's lens on an elastic band. Thrown, the lens runs on and knocks against the end; pulled past an end the lens
// squeezes, and the band stretches after it, thinnest halfway, and twangs back.
const GIVE = 34; // px
const LENS = 28; // px

export class Band extends Mover {
  // parts: { root, track, rail, fill, thumb, lens }; at: the value, 0 to 1
  constructor(parts, at) {
    super();
    Object.assign(this, { parts });
    this.v = this.spring(at, 0.34, 0.62, 0.0008);
    this.over = this.spring(0, 0.32, 0.26);
    this.fat = this.spring(0, 0.3, 0.5, 0.004);
    this.smear = this.spring(0, 0.16, 0.7);
  }
  // The value changed: glide there, or be there (a key).
  aim(at, instant) {
    if (instant) this.v.set(at); else if (at !== this.v.t) this.v.tune(0.34, 0.62).to(at);
    this.wake();
  }
  press() { this.fat.to(1); this.held = true; this.movedAt = this.time; this.wake(); }
  // at: where the finger is, 0 to 1; over: px past an end; vx: px/s
  drag(at, over, vx) {
    this.v.tune(0.06, 1).to(at);
    this.over.tune(0.09, 0.8).to(rubber(over, GIVE));
    this.smear.to(clamp(vx / 90, -9, 9));
    this.movedAt = this.time;
    this.wake();
  }
  let(at, vx, width) {
    this.held = false;
    this.fat.to(0);
    this.over.tune(0.3, 0.22).to(0);
    this.smear.to(0);
    this.v.tune(0.34, 0.7).to(at);
    if (vx) this.v.v = (clamp(vx, -900, 900) / width) * 0.5;
    this.wake();
  }
  step() { if (this.time - (this.movedAt || 0) > 0.05) this.smear.to(0); }
  limit() {
    if (this.v.x < 0) { this.over.kick(this.v.v * 40); this.v.x = 0; this.v.v = 0; }
    if (this.v.x > 1) { this.over.kick(this.v.v * 40); this.v.x = 1; this.v.v = 0; }
  }
  draw() {
    const { root, track, rail, fill, thumb, lens } = this.parts;
    if (root.dataset.moving === undefined) { this.width = track.offsetWidth; root.dataset.moving = ''; }
    const over = this.over.x;
    const left = Math.min(0, over) + Math.max(0, over) * 0.16;
    const right = this.width + Math.max(0, over) + Math.min(0, over) * 0.16;
    const x = mix(left, right, this.v.x);
    const smear = Math.abs(this.smear.x);
    const squeeze = clamp(Math.abs(over) / 30, 0, 1);
    const big = LENS * (1 + this.fat.x * 0.12);
    const half = 3 + this.fat.x * 2;
    const thin = half * (1 - 1.1 * squeeze);
    for (const [node, end] of [[rail, right + 3], [fill, Math.max(left, x)]]) {
      const long = end - left + 3;
      Object.assign(node.style, { width: `${long + half * 2}px`, height: `${half * 2}px`, transform: `translate(${left - 3 - half}px, ${-half}px)`, clipPath: `path('${band(half, half + long, half, thin, half)}')` });
    }
    thumb.style.transform = `translateX(${x - this.v.t * this.width}px)`;
    lens.style.transform = `scale(${(big + smear - squeeze * 6) / LENS}, ${(big - smear * 0.7 + squeeze * 6) / LENS})`;
    root.style.setProperty('--slider-seen', `${x}px`);
  }
  rest() {
    const { root, thumb, lens } = this.parts;
    delete root.dataset.moving;
    thumb.style.transform = '';
    lens.style.transform = '';
    root.style.removeProperty('--slider-seen');
  }
}

// A band from left to right around y, `half` thick to each side at its ends and `thin` in the middle.
export function band(left, right, half, thin, y = 0) {
  const middle = (left + right) / 2;
  const f = n => n.toFixed(2);
  return `M${f(left)} ${f(y - half)}Q${f(middle)} ${f(y - thin)} ${f(right)} ${f(y - half)}A${f(half)} ${f(half)} 0 0 1 ${f(right)} ${f(y + half)}Q${f(middle)} ${f(y + thin)} ${f(left)} ${f(y + half)}A${f(half)} ${f(half)} 0 0 1 ${f(left)} ${f(y - half)}Z`;
}
