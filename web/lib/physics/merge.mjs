import { Mover, clamp, mix, smooth } from './engine.mjs';
import { Layer, colours, shadow, wrapWords } from './canvas.mjs';

// Lectures merge like mercury. While the parts are being joined on the server they are drops of one liquid, leaning
// toward each other. Once they really are one, their skins meet, each join races outward from the middle, and the one
// drop that is left rocks, keeps the volume of them all, then draws in to the size of a row.
const GAP = 15; // px between drops that haven't met
const MEET = 9.5; // px: near enough for the skins to jump
const IN = 24; // px of canvas around the list, for shadows and rocking

export class MergeMotion extends Mover {
  constructor(canvas) {
    super();
    this.layer = new Layer(canvas, IN);
    this.here = this.spring(0, 0.3, 1, 0.004);
    this.pull = this.spring(0, 0.5, 1, 0.003);
    this.waist = this.spring(0, 0.42, 0.22, 0.05);
    this.shrink = this.spring(0, 0.52, 0.55, 0.003);
    this.word = this.spring(0, 0.5, 0.8, 0.003);
    this.sum = this.spring(0, 0.7, 1, 0.01);
    this.gleam = this.spring(0, 0.8, 1, 0.003);
    this.state = 'idle';
  }
  // parts: [{ title, sub, minutes, top, height }] in the order they will be joined, where each one is now
  gather(parts, w, h) {
    this.c = colours();
    this.layer.size(w, h);
    Object.assign(this, { w, h, state: 'waiting', began: this.time });
    const n = parts.length;
    this.tall = clamp((h - (n - 1) * GAP) / n, 26, 58);
    const top = Math.max(0, (h - n * this.tall - (n - 1) * GAP) / 2);
    this.drops = parts.map((part, i) => ({ ...part, y: this.spring(part.top, 0.5, 0.78), h: this.spring(part.height, 0.5, 0.9), join: this.spring(0, 0.44, 0.85, 0.002), met: false, seat: top + i * (this.tall + GAP) }));
    for (const drop of this.drops) { drop.y.to(drop.seat); drop.h.to(this.tall); }
    this.here.to(1);
    this.wake();
  }
  // It wasn't merged: they go back to where they were in the list.
  part(done) {
    this.done = done;
    this.state = 'parting';
    this.timers = [];
    this.pull.to(0);
    for (const drop of this.drops) { drop.y.to(drop.top); drop.h.to(drop.height); }
    this.after(260, () => { this.here.to(0); this.finish(); });
  }
  // They are one lecture now. done is called once the student has seen it, about a second later.
  merge(title, minutes, done) {
    this.state = 'merging';
    this.title = title;
    this.minutes = minutes;
    this.done = done;
    this.pull.tune(0.3, 0.9).to(1);
    const middle = (this.drops.length - 1) / 2;
    this.drops.forEach((drop, i) => drop.y.tune(0.46, 0.8).to(drop.seat - (i - middle) * (GAP - 2)));
    this.wake();
  }
  gap(i) { return this.drops[i + 1].y.x - this.drops[i].y.x - this.drops[i].h.x; }
  step() {
    if (this.state === 'waiting') this.pull.to(0.42 + 0.4 * Math.sin((this.time - this.began) * 2.7));
    if (this.state !== 'merging') return;
    const next = this.drops.findIndex((drop, i) => i < this.drops.length - 1 && !drop.met);
    if (next < 0 || this.gap(next) > MEET || this.waiting) return;
    this.waiting = true; // one join after the other, quicker when there are many
    this.drops[next].met = true;
    this.drops[next].join.to(1);
    const middle = this.h / 2 - (this.drops.length * this.tall) / 2;
    this.drops.forEach((drop, i) => drop.y.tune(0.34, 0.66).to(middle + i * this.tall));
    this.waist.kick(-1300 / Math.sqrt(this.drops.length - 1));
    if (next < this.drops.length - 2) { this.after(110, () => { this.waiting = false; }); return; }
    this.gleam.to(1);
    this.after(80, () => this.word.to(1));
    this.after(120, () => this.sum.to(1));
    this.after(320, () => { this.shrink.to(1); this.waist.kick(480); });
    this.after(980, () => this.finish());
  }
  broke() { this.stop(); this.finish(); }
  finish() { const { done } = this; this.done = null; done?.(); }
  busy() { return this.state === 'waiting' || super.busy(); }

  // Some drops that have met, as one outline: from `t` to `d`, notched at each height in `notches` where the join is
  // still racing outward, bowed by `belly` as it rocks, with a bulge toward a neighbour it hasn't met yet.
  outline(x, { t, d, notches, belly, lean, up, down, r }) {
    const { w } = this;
    const tall = d - t;
    const R = Math.min(r, tall / 2);
    const smin = (p, q, k) => { const h = clamp(0.5 + (q - p) / (2 * k), 0, 1); return mix(q, p, h) - k * h * (1 - h); };
    const inset = v => {
      const e = Math.min(v - t, d - v);
      let much = e < R ? R - Math.sqrt(Math.max(0, R * R - (R - e) * (R - e))) : 0;
      for (const { y, dent, open } of notches) {
        if (dent < 0.05) continue;
        const u = Math.abs(v - y) - open;
        const cut = u >= R ? 0 : u <= 0 ? (dent > R ? R + (dent - R) * (1 - ((u + open) / (open || 1)) ** 2) : dent) : R - Math.sqrt(Math.max(0, R * R - (R - u) * (R - u)));
        much += Math.max(0, smin(cut, dent, Math.min(6, dent * 0.5)));
      }
      return much - belly * Math.sin(Math.PI * clamp((v - t) / tall, 0, 1));
    };
    const ys = [0, 0.15, 0.6, 1.4];
    for (let v = 2.5; v < tall - 2; v += 1) ys.push(v);
    for (const { y, open } of notches) for (let q = -20; q <= 20; q += 1) ys.push(y - t + (open * q) / 20);
    ys.push(tall - 1.4, tall - 0.6, tall - 0.15, tall);
    ys.sort((p, q) => p - q);
    const edge = (y, by, from, to) => { const m = (from + to) / 2, q = (to - from) / 4; x.bezierCurveTo(from + q, y, m - q, y + by, m, y + by); x.bezierCurveTo(m + q, y + by, to - q, y, to, y); };
    x.beginPath();
    x.moveTo(R, t);
    edge(t, -lean - up, R, w - R);
    for (const v of ys) x.lineTo(w - inset(t + v), t + v);
    x.lineTo(w - R, d);
    edge(d, -lean + down, w - R, R);
    for (let q = ys.length; q; q -= 1) x.lineTo(inset(t + ys[q - 1]), t + ys[q - 1]);
    x.closePath();
  }
  runs() {
    const all = [];
    this.drops.forEach((drop, i) => { if (i && this.drops[i - 1].met) all.at(-1).push(i); else all.push([i]); });
    return all;
  }
  draw() {
    const x = this.layer.wipe();
    if (!this.drops || this.here.x < 0.005) return;
    const { w, drops } = this;
    const s = this.shrink.x;
    x.globalAlpha = clamp(this.here.x, 0, 1);
    for (const run of this.runs()) {
      const [a, z] = [run[0], run.at(-1)];
      const whole = run.length === drops.length;
      let t = drops[a].y.x;
      let d = drops[z].y.x + drops[z].h.x;
      const notches = run.slice(0, -1).map(i => {
        const n = smooth(0, 1, clamp(drops[i].join.x, 0, 1));
        const dent = Math.max(0, w / 2 - mix(26, w / 2, n));
        return { y: (drops[i].y.x + drops[i].h.x + drops[i + 1].y.x) / 2, dent, open: Math.max(0, this.gap(i) / 2) * (1 - n) + dent * 0.03 };
      });
      if (whole) { const m = (t + d) / 2; const half = mix((d - t) / 2, 37, clamp(s, -0.1, 1.15)); t = m - half; d = m + half; }
      const loose = run.length < 2 ? 0 : 1;
      const lean = (i, on) => (on ? this.pull.x * clamp(this.gap(i) / 2 + 0.6, 0, 9) : 0);
      const shape = { t, d, notches, belly: clamp(this.waist.x * 0.5, -18, 16) * loose, lean: clamp(this.waist.x * 0.3, -8, 8) * loose, up: lean(a - 1, a > 0), down: lean(z, z < drops.length - 1), r: whole ? mix(16, 22, clamp(s, 0, 1)) : 16 };
      x.globalAlpha = clamp(this.here.x, 0, 1) * this.above(t);
      this.liquid(x, () => this.outline(x, shape), t, d);
    }
    x.globalAlpha = clamp(this.here.x, 0, 1);
    this.words(x);
  }
  above(y) { return smooth(-22, -4, y); } // the part that isn't in the list comes and goes over its top edge
  liquid(x, path, t, d) {
    const { c, w } = this;
    const part = share => `color-mix(in srgb, rgb(${c.accent}) ${share}%, ${c.drop})`;
    const fill = x.createLinearGradient(0, t, 0, d);
    fill.addColorStop(0, part(c.dark ? 25 : 6)); fill.addColorStop(0.45, part(c.dark ? 17 : 17)); fill.addColorStop(1, part(c.dark ? 10 : 28));
    x.save(); shadow(x, c, 0.15, 0.2); x.fillStyle = fill; path(); x.fill(); x.restore();
    x.save(); path(); x.clip();
    const e = this.gleam.x;
    const at = mix(-160, w + 60, e);
    const shine = x.createLinearGradient(at, 0, at + 150, 40);
    const white = alpha => `rgba(${c.shine}, ${alpha})`;
    shine.addColorStop(0, white(0)); shine.addColorStop(0.5, white((c.dark ? 0.2 : 0.6) * Math.sin(Math.PI * clamp(e, 0, 1)))); shine.addColorStop(1, white(0));
    x.fillStyle = shine; x.fillRect(-IN, t - 30, w + IN * 2, d - t + 60);
    path(); x.strokeStyle = white(c.dark ? 0.2 : 0.75); x.lineWidth = 2.5; x.stroke();
    x.restore();
    path(); x.strokeStyle = c.edge; x.lineWidth = 0.75; x.stroke();
  }
  // The words of every part glide into the middle and become the one title; the minutes count up to the whole.
  words(x) {
    const { c, w, drops } = this;
    const k = clamp(this.word.x, 0, 1.06);
    const base = x.globalAlpha;
    const middle = (drops[0].y.x + drops.at(-1).y.x + drops.at(-1).h.x) / 2;
    const room = w - 100;
    const line = (title, sub, y, alpha, two) => {
      x.globalAlpha = base * alpha;
      x.textAlign = 'left'; x.textBaseline = 'middle';
      x.font = `600 15px ${c.sans}`; x.fillStyle = c.ink;
      x.fillText(wrapWords(x, title, room, 1)[0] || '', 18, y - (two ? 9 : 0));
      if (!two) return;
      x.font = `500 13px ${c.sans}`; x.fillStyle = c.soft;
      x.fillText(wrapWords(x, sub, room, 1)[0] || '', 18, y + 11);
    };
    const minutes = (text, y, alpha) => { x.globalAlpha = base * alpha; x.textAlign = 'right'; x.font = `600 14px ${c.sans}`; x.fillStyle = c.ink; x.fillText(text, w - 18, y); };
    drops.forEach((drop, i) => {
      const y = mix(drop.y.x + drop.h.x / 2, middle, clamp(k, 0, 1));
      const alpha = (1 - smooth(0.1, 0.5, k)) * this.above(drop.y.x);
      if (alpha < 0.01) return;
      line(drop.title, drop.sub, y, alpha, drop.h.x > 42);
      if (drop.minutes) minutes(`${drop.minutes} min`, y, alpha);
    });
    if (k > 0.3 && this.title) {
      line(this.title, `${drops.length} parts, one lecture`, middle, smooth(0.35, 0.85, k), true);
      const from = drops[0].minutes || 0;
      if (this.minutes) minutes(`${Math.round(mix(from, this.minutes, clamp(this.sum.x, 0, 1)))} min`, middle, smooth(0.35, 0.85, k));
    }
    x.globalAlpha = base;
  }
}
