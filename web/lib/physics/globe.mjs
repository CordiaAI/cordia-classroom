import { Mover, clamp, mix, smooth, still } from './engine.mjs';
import { Layer, card, colours, picture, round, solid, wrapWords } from './canvas.mjs';

// The knowledge map as a globe of points with weight: it is turned and flung by hand, points swing out when it spins, and
// a flashcard studied today is thrown in. The card folds down to a point of light, strikes its own guide's cluster, shoves
// the points around it and gives the whole globe a push. Its point isn't on the globe until it has landed.
const DRIFT = 0.12; // rad/s, when nobody is touching it
const TILT = 0.25;
const FLIGHT = 0.62; // s
const GAP = 210; // ms between throws
const HOLD = 1150; // ms the cards are seen before the first is thrown

export class Globe extends Mover {
  constructor(canvas, { clusters, points }) {
    super();
    this.layer = new Layer(canvas);
    this.hubs = clusters;
    this.points = points.map(point => ({ ...point, out: 0, v: 0, glow: 0, away: false }));
    this.cards = [];
    this.ay = 0.6; this.ax = TILT; this.vy = DRIFT; this.vx = 0;
    this.seen = false;
    this.paint();
  }
  paint() {
    this.c = colours();
    const style = getComputedStyle(document.documentElement);
    this.tone = Object.fromEntries([['new', '--muted'], ['learning', '--warning'], ['known', '--olive-ink'], ['mastered', '--success']].map(([level, name]) => [level, solid(style.getPropertyValue(name).trim(), this.c.low)]));
    this.names = this.hubs.map(({ guide }) => { const title = guide.title || 'Untitled guide'; return title.length > 26 ? `${title.slice(0, 25)}…` : title; });
    this.cards.forEach(each => { each.face = this.face(each); });
  }
  size(w, h) {
    this.layer.size(w, h);
    this.w = w; this.h = h;
    this.wide = w >= 620;
    this.R = Math.min(w * 0.36, h * 0.38);
    this.gx = w / 2; this.gy = h / 2;
    this.kw = this.wide ? 132 : 88; this.kh = this.wide ? 72 : 60;
    this.paint();
    this.draw();
  }
  show(seen) { this.seen = seen; if (seen) this.wake(); }
  busy() { return (this.seen && !still()) || super.busy(); }

  // cards: [{ point, title, word }], the ones studied today. They wait beside the globe, then go in one after another.
  add(cards) {
    if (still() || !cards.length) return;
    if (!this.wide) cards = cards.slice(0, 4); // as many as can be read side by side on a phone
    this.cards = cards.map((each, i) => {
      const point = this.points.find(other => other.cluster === each.cluster && other.card === each.card);
      point.away = true;
      return { ...each, point, i, t: 0, going: false, here: this.spring(0, 0.5, 0.72, 0.004) };
    });
    this.cards.forEach(each => { each.face = this.face(each); this.after(120 + each.i * 70, () => each.here.to(1)); });
    [...this.cards].reverse().forEach((each, i) => this.after(HOLD + i * GAP, () => { each.going = true; }));
    this.wake();
  }
  face({ title, word }) {
    const { c, kw, kh } = this;
    return picture(kw + 8, kh + 12, x => {
      x.translate(4, 3);
      card(x, c, 0, 0, kw, kh, 10, { up: 0.02, strength: 0.2 });
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.font = `600 ${this.wide ? 12.5 : 11.5}px ${c.sans}`;
      x.fillStyle = c.ink;
      const lines = wrapWords(x, title, kw - 16, 2);
      lines.forEach((line, i) => x.fillText(line, kw / 2, 17 + i * 15));
      x.font = `500 11px ${c.sans}`;
      x.fillStyle = c.soft;
      x.fillText(word, kw / 2, kh - 13);
    });
  }
  seat({ i }) {
    const n = i - (this.cards.length - 1) / 2;
    return this.wide ? [this.w - this.kw / 2 - 26 + n * 3, this.h / 2 + n * 32, n * 3] : [this.w / 2 + n * Math.min(66, (this.w - this.kw - 24) / this.cards.length), this.h - this.kh / 2 - 10 + Math.abs(n) * 3, n * 5];
  }
  strike(each) {
    const at = each.point;
    at.away = false;
    at.glow = 1;
    for (const p of this.points) {
      const d = Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z);
      p.v += p === at ? -3 : 7.5 * Math.exp(-d * d * 5) - 5 * Math.exp(-((d - 0.1) ** 2) * 40);
    }
    this.vy += this.wide ? -0.45 : 0.35;
    this.vx += each.i % 2 ? 0.4 : -0.4;
    this.ring = { p: at, t: 0 };
  }

  down() { this.held = true; this.vy = 0; this.vx = 0; this.from = { x: 0, y: 0 }; this.wake(); }
  move(at) {
    this.ay -= ((at.dx - this.from.x) / this.R) * 0.85;
    this.ax = clamp(this.ax - ((at.dy - this.from.y) / this.R) * 0.7, -1.2, 1.2);
    this.from = { x: at.dx, y: at.dy };
    if (still()) this.wake();
  }
  up(at) {
    this.held = false;
    if (!still()) { this.vy = clamp((-at.vx / this.R) * 0.85, -14, 14); this.vx = clamp((-at.vy / this.R) * 0.7, -4, 4); }
    this.wake();
  }
  step(h) {
    if (still()) return;
    if (!this.held) {
      const slow = Math.exp(-h * 1.3);
      this.vy = (this.vy - DRIFT) * slow + DRIFT;
      this.vx = this.vx * slow - (this.ax - TILT) * 2.2 * h;
      this.ay += this.vy * h;
      this.ax += this.vx * h;
    }
    const wide = Math.min(0.2, Math.abs(this.vy) * 0.022); // spinning throws the points outwards
    for (const p of this.points) {
      p.v += ((wide * (1 - p.y * p.y) - p.out) * 190 - p.v * 7) * h;
      p.out = clamp(p.out + p.v * h, -0.35, 0.6);
      p.glow = Math.max(0, p.glow - h * 0.8);
    }
    for (const each of this.cards) if (each.going && each.t < 1) { each.t = Math.min(1, each.t + h / FLIGHT); if (each.t === 1) this.strike(each); }
    if (this.ring && (this.ring.t += h) > 0.7) this.ring = null;
  }
  put(p, out = 0) {
    const cy = Math.cos(this.ay), sy = Math.sin(this.ay), cx = Math.cos(this.ax), sx = Math.sin(this.ax), s = 1 + out;
    const x = p.x * s, y = p.y * s, z = p.z * s;
    const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
    const y1 = y * cx - z1 * sx, z2 = y * sx + z1 * cx;
    const k = 2.9 / (2.9 + z2);
    return { x: this.gx + x1 * this.R * k, y: this.gy + y1 * this.R * k, k, z: z2 };
  }
  // The point under x, y on the canvas, nearest the viewer first.
  at(x, y) { return [...(this.drawn || [])].reverse().find(({ s }) => (s.x - x) ** 2 + (s.y - y) ** 2 <= Math.max(6, 8 * s.k) ** 2)?.p || null; }

  draw() {
    if (!this.w) return;
    const { c, gx, gy, R, tone } = this;
    const x = this.layer.wipe();
    const halo = x.createRadialGradient(gx - R * 0.3, gy - R * 0.4, R * 0.1, gx, gy, R * 1.2);
    halo.addColorStop(0, c.dark ? 'rgba(255,255,255,.09)' : 'rgba(246,249,246,.72)');
    halo.addColorStop(0.82, c.dark ? 'rgba(255,255,255,.035)' : 'rgba(226,234,226,.5)');
    halo.addColorStop(1, c.dark ? 'rgba(255,255,255,0)' : 'rgba(226,234,226,0)');
    x.fillStyle = halo;
    x.beginPath(); x.arc(gx, gy, R * 1.2, 0, 7); x.fill();

    const hubs = this.hubs.map(hub => this.put(hub));
    this.drawn = this.points.filter(p => !p.away).map(p => ({ p, s: this.put(p, p.out) })).sort((a, b) => b.s.z - a.s.z);
    x.lineWidth = 1;
    x.strokeStyle = c.dark ? 'rgba(255,255,255,.10)' : 'rgba(40,52,40,.13)';
    x.beginPath();
    for (const { p, s } of this.drawn) { x.moveTo(hubs[p.cluster].x, hubs[p.cluster].y); x.lineTo(s.x, s.y); }
    x.stroke();
    const dot = (at, r, colour, alpha) => { x.fillStyle = `rgba(${colour},${alpha.toFixed(3)})`; x.beginPath(); x.arc(at.x, at.y, r, 0, 7); x.fill(); };
    for (const { p, s } of this.drawn) {
      const r = (p.level === 'mastered' ? 5 : 4.2) * s.k * (1 + p.glow * 0.7);
      const alpha = 0.22 + 0.78 * smooth(0.76, 1.2, s.k);
      if (p.level === 'mastered' || p.glow) dot(s, r * (1.9 + p.glow * 0.7), tone[p.level], 0.2 * alpha + p.glow * 0.3);
      dot(s, r, tone[p.level], alpha);
    }
    if (this.ring) {
      const { p, t } = this.ring;
      const s = this.put(p, p.out);
      const q = 1 - (1 - t / 0.7) ** 2;
      x.strokeStyle = `rgba(${tone[p.level]},${0.8 * (1 - q)})`;
      x.lineWidth = 3 * (1 - q) + 0.4;
      x.beginPath(); x.arc(s.x, s.y, 6 + q * 44, 0, 7); x.stroke();
    }
    this.label(x, hubs);
    for (const each of this.cards) if (each.t < 1 && each.here.x > 0.01) this.throwCard(x, each);
  }
  // Guide names on the clusters facing the viewer.
  label(x, hubs) {
    const { c } = this;
    x.font = `600 13px ${c.sans}`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    hubs.forEach((s, i) => {
      if (s.z > -0.25) return;
      x.globalAlpha = smooth(-0.25, -0.6, s.z);
      const w = x.measureText(this.names[i]).width + 16;
      const left = clamp(s.x, w / 2, this.w - w / 2);
      const top = Math.max(13, s.y - 34 * s.k);
      x.fillStyle = c.dark ? 'rgba(48,48,51,.82)' : 'rgba(236,241,235,.82)';
      round(x, left - w / 2, top - 11, w, 22, 11);
      x.fill();
      x.fillStyle = c.ink;
      x.fillText(this.names[i], left, top + 1);
    });
    x.globalAlpha = 1;
  }
  throwCard(x, each) {
    const { kw, kh, tone } = this;
    const [left, top, lean] = this.seat(each);
    const to = this.put(each.point, each.point.out);
    const far = this.wide ? 74 : 40;
    const along = t => { const e = t * t * (1.7 - 0.7 * t); return { x: mix(left, to.x, e), y: mix(top, to.y, e) - Math.sin(Math.PI * t) * far }; };
    const { t } = each;
    const small = smooth(0.34, 0.86, t);
    const colour = tone[each.point.level];
    if (small > 0.02) for (let j = 5; j > 0; j -= 1) { const s = along(Math.max(0, t - j * 0.022)); x.fillStyle = `rgba(${colour},${0.1 * small})`; x.beginPath(); x.arc(s.x, s.y, (6 - j) * 1.2 * small + 1, 0, 7); x.fill(); }
    const s = along(t);
    const w = mix(kw, 9, small);
    const h = mix(kh, 9, small);
    const here = clamp(each.here.x, 0, 1);
    x.save();
    x.translate(s.x, s.y + (1 - each.here.x) * 26);
    x.rotate(((lean + smooth(0, 1, t) * 300 * (each.i % 2 ? 1 : -1) * (1 - small * 0.4)) * Math.PI) / 180);
    if (small < 0.98) { x.globalAlpha = (1 - smooth(0.7, 1, small)) * here; x.drawImage(each.face.canvas, -w / 2 - (4 * w) / kw, -h / 2 - (3 * h) / kh, (each.face.w * w) / kw, (each.face.h * h) / kh); }
    if (small > 0.4) { x.globalAlpha = smooth(0.4, 0.95, small); x.fillStyle = `rgb(${colour})`; round(x, -w / 2, -h / 2, w, h, Math.min(w, h) / 2); x.fill(); }
    x.restore();
  }
}
