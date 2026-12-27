import { Mover, clamp, mix, smooth, still } from './engine.mjs';

// A small shape that fills like a glass: the surface is a row of points tied to their neighbours, so a tap sends a real
// wave across it, it sloshes off the sides and stays level when the shape is tipped. Full, it beats once and throws off
// a few drops. Everything is in the icon's own 24 by 24 units.
const POINTS = 25;
const NS = 'http://www.w3.org/2000/svg';
let made = 0;

export class Liquid extends Mover {
  // svg: the icon (components/LiquidIcon.js), whose resting picture hides while this one is drawn.
  constructor(svg, shape, on) {
    super();
    Object.assign(this, { svg, shape, on });
    this.y = new Float64Array(POINTS);
    this.vy = new Float64Array(POINTS);
    this.calm = true;
    this.level = this.spring(on ? 1 : 0, 1.2, 0.8, 0.002);
    this.tip = this.spring(0, 0.5, 0.3, 0.04);
    this.lag = this.spring(0, 0.62, 0.3, 0.04); // the liquid finds its level a moment after the shape
    this.size = this.spring(1, 0.3, 0.34, 0.001);
    this.flat = this.spring(0, 0.3, 0.3, 0.001);
    this.bubbles = Array.from({ length: 6 }, () => ({ r: 0 }));
    this.drops = Array.from({ length: 9 }, () => ({ life: 0 }));
    this.beaten = on;
  }
  build() {
    if (this.live) return;
    const id = `liquid-${++made}`;
    this.live = document.createElementNS(NS, 'g');
    this.live.setAttribute('class', 'liquid-live');
    this.live.innerHTML = `<clipPath id="${id}"><path d="${this.shape}"/></clipPath><g><path class="liquid-back" d="${this.shape}"/><g clip-path="url(#${id})"><path class="liquid-deep"/><path class="liquid-main"/>${'<circle class="liquid-bubble" r="0"/>'.repeat(6)}</g><path class="liquid-edge" d="${this.shape}"/></g>${'<circle class="liquid-drop" r="0"/>'.repeat(9)}`;
    const all = name => [...this.live.querySelectorAll(name)];
    this.all = this.live.querySelector(':scope > g');
    [this.deep] = all('.liquid-deep');
    [this.main] = all('.liquid-main');
    all('.liquid-bubble').forEach((node, i) => { this.bubbles[i].node = node; });
    all('.liquid-drop').forEach((node, i) => { this.drops[i].node = node; });
    this.svg.append(this.live);
    this.svg.dataset.moving = '';
    this.draw();
  }
  press() { this.build(); this.size.tune(0.2, 0.7).to(0.88); this.flat.tune(0.22, 0.6).to(0.1); this.wake(); }
  // dx, vx: in icon units, how far the finger has gone since the press and how fast it goes
  tilt(dx, vx) {
    if (Math.abs(dx) < 5) return;
    this.tip.tune(0.2, 0.6).to(clamp(dx * 4, -48, 48));
    this.splash(vx > 0 ? 24 : 0, clamp(Math.abs(vx) * 0.022, 0, 2.4));
    this.wake();
  }
  let() { this.size.tune(0.3, 0.34).to(1); this.flat.tune(0.3, 0.3).to(0); this.tip.tune(0.5, 0.3).to(0); this.wake(); }
  splash(x, speed) {
    if (still()) return;
    for (let i = 0; i < POINTS; i++) { const d = ((i / (POINTS - 1)) * 24 - x) / 3.4; this.vy[i] += speed * (1 - d * d * 0.9) * Math.exp(-d * d * 0.7); }
    this.calm = false;
  }
  // x: where it was tapped, in icon units; the wave starts there
  turn(on, x = 12) {
    if (on === this.on) return;
    this.on = on;
    this.build();
    this.timers = [];
    this.beaten = still();
    if (this.beaten) this.level.to(on ? 1 : 0);
    else if (on) {
      this.level.tune(0.85, 0.82).to(1);
      this.level.kick(1.6);
      this.splash(x, 100);
      this.bubbles.forEach((bubble, i) => this.after(60 + i * 55, () => Object.assign(bubble, { r: 0.35 + ((i * 7) % 4) * 0.16, x: 7 + ((i * 5) % 11), y: 21, v: 17 + ((i * 3) % 5) * 3 })));
    } else {
      this.level.tune(0.8, 0.95).to(0);
      this.splash(24 - x, -70);
      this.tip.kick(120);
      this.lag.kick(-160);
    }
    this.wake();
  }
  beat() {
    this.beaten = true;
    this.size.tune(0.3, 0.42).kick(5.2);
    this.flat.kick(1.2);
    this.after(190, () => this.size.kick(2.4));
    this.drops.forEach((drop, i) => {
      const angle = -Math.PI / 2 + (i - 4) * 0.42 + Math.sin(i * 9) * 0.12;
      const speed = 27 + ((i * 5) % 4) * 6;
      Object.assign(drop, { x: 12 + Math.cos(angle) * 9, y: 11.5 + Math.sin(angle) * 9, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 6, life: 1, r: 0.55 + ((i * 3) % 4) * 0.2 });
    });
  }
  busy() { return super.busy() || !this.calm || this.drops.some(drop => drop.life > 0) || this.bubbles.some(bubble => bubble.r > 0); }
  step(h) {
    if (this.on && !this.beaten && this.level.x > 0.9) this.beat();
    this.lag.to(this.tip.x);
    if (!this.calm) this.ripple(h);
    const top = mix(23.6, 0.2, this.level.x);
    for (const bubble of this.bubbles) if (bubble.r > 0) { bubble.y -= bubble.v * h; bubble.x += Math.sin(this.time * 11 + bubble.v) * h * 3; if (bubble.y < top + 1) bubble.r = 0; }
    for (const drop of this.drops) if (drop.life > 0) { drop.vy += 95 * h; drop.vx *= 1 - 1.6 * h; drop.x += drop.vx * h; drop.y += drop.vy * h; drop.life -= h / 0.62; }
  }
  ripple(h) {
    const { y, vy } = this;
    for (let i = 0; i < POINTS; i++) vy[i] += (2600 * (y[i ? i - 1 : 1] + y[i < POINTS - 1 ? i + 1 : POINTS - 2] - 2 * y[i]) - 55 * y[i] - 3.4 * vy[i]) * h;
    let mean = 0;
    for (let i = 0; i < POINTS; i++) { y[i] += vy[i] * h; mean += y[i] / POINTS; }
    let left = 0;
    for (let i = 0; i < POINTS; i++) { y[i] = clamp(y[i] - mean, -7, 7); left += Math.abs(y[i]) + Math.abs(vy[i]) * 0.05; }
    if (left < 0.35) { y.fill(0); vy.fill(0); this.calm = true; }
  }
  draw() {
    if (!this.live) return;
    const level = clamp(this.level.x, 0, 1.1);
    const amount = smooth(0, 0.12, level) * (1 - smooth(0.9, 1.04, level));
    const base = mix(23.4, -1, level);
    const lean = Math.tan((-this.lag.x * Math.PI) / 180) * 0.8 * amount;
    const surface = (gain, off, phase) => {
      let d = 'M-3 26';
      for (let i = 0; i < POINTS; i++) {
        const x = (i / (POINTS - 1)) * 24;
        const swell = Math.sin(x * 0.55 + this.time * 7 + phase) * 0.35;
        const edge = i === 0 ? -3 : i === POINTS - 1 ? 27 : x;
        d += `L${edge.toFixed(2)} ${(base + off + (this.y[phase ? POINTS - 1 - i : i] * gain + swell) * amount + lean * (x - 12)).toFixed(2)}`;
      }
      return `${d}L27 26Z`;
    };
    this.deep.setAttribute('d', level < 0.004 ? '' : surface(0.75, -0.9 * amount, 2));
    this.main.setAttribute('d', level < 0.004 ? '' : surface(1, 0, 0));
    const size = this.size.x;
    const flat = this.flat.x;
    this.all.setAttribute('transform', `translate(12 ${12 + flat * 5}) rotate(${this.tip.x}) scale(${size * (1 + flat)} ${size * (1 - flat)}) translate(-12 -12)`);
    for (const { node, r, x, y } of this.bubbles) { node.setAttribute('r', r); if (r) { node.setAttribute('cx', x); node.setAttribute('cy', y); } }
    for (const { node, life, r, x, y } of this.drops) {
      node.setAttribute('r', life > 0 ? r * Math.min(1, life * 1.8) * 1.5 : 0);
      if (life > 0) { node.setAttribute('cx', x); node.setAttribute('cy', y); }
    }
  }
  rest() {
    this.live?.remove();
    this.live = null;
    delete this.svg.dataset.moving;
  }
}
