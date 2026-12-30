import { Mover, clamp, mix, smooth, still } from './engine.mjs';

// A button that becomes its own progress: its edge starts to fill at the press, the pill gathers into the ring, the mark
// inside turns into a tick, and the ring opens out again around the done word. One shape the whole way. All of it is
// drawn over the button, which keeps its place and size, and nothing of it is left at rest.
const ARROW = [[5, 12], [12, 5], [19, 12], [12, 5], [12, 19]]; // lucide's ArrowUp, in two strokes: the head, then the stem
const TICK = [[4.5, 12.5], [9.8, 17.8], [19.5, 7], [9.8, 17.8], [9.8, 17.8]];
const DOT = [[12, 12], [12, 12], [12, 12], [12, 12], [12, 12]];
const LEAST = 0.62; // s: a ring that has started is seen before it closes, however fast the work was
const SHOWS = 1540; // ms the done word stays

export class ProgressMotion extends Mover {
  // parts: { idle, face, tint, ring, clip, word, mark } inside the button. onFace('idle' | 'busy' | 'done')
  constructor(button, parts, { arrow = false, onFace }) {
    super();
    Object.assign(this, { button, parts, from: arrow ? ARROW : DOT, onFace });
    [this.rail, this.line] = parts.ring.children;
    this.state = 'idle';
    this.w = this.spring(0, 0.4, 0.68);
    this.p = this.spring(0, 0.34, 0.9, 0.05); // how much of the edge is filled, 0 to 100
    this.edge = this.spring(0, 0.24, 0.8, 0.003);
    this.tick = this.spring(0, 0.34, 0.55, 0.003);
    this.ink = this.spring(0, 0.4, 0.9, 0.003); // the deeper glass of done
    this.pop = this.spring(0, 0.32, 0.36, 0.002);
    this.said = this.spring(1, 0.32, 0.72, 0.004); // the word: 1 is there
    this.spin = 0;
  }
  show(state) { this.state = state; this.onFace(state); }
  measure() {
    this.full = this.button.offsetWidth;
    this.tall = this.button.offsetHeight;
    this.k = this.tall / 44;
    this.idleBox = { left: this.parts.idle.offsetLeft, right: this.full - this.parts.idle.offsetLeft - this.parts.idle.offsetWidth };
    const own = this.from === ARROW && this.parts.idle.querySelector('svg'); // the arrow it already shows is the one that bends
    this.iconAt = own ? this.parts.idle.offsetLeft + own.getBoundingClientRect().width / 2 : 0;
  }
  // value: 0 to 100 when the work reports how far it is; otherwise a quarter of the edge goes round
  start(value) {
    if (this.state === 'busy') { this.known(value); return; }
    this.timers = [];
    if (!this.button.hasAttribute('data-moving')) { this.measure(); this.w.set(this.full); this.said.set(1); this.tick.set(0); this.ink.set(0); }
    this.p.set(0);
    this.since = this.time;
    this.button.dataset.moving = '';
    this.edge.tune(0.24, 0.8).to(1);
    this.said.tune(0.2, 0.95).to(0);
    this.tick.to(0); this.ink.to(0);
    this.w.tune(0.4, 0.66).to(48 * this.k);
    this.show('busy');
    this.known(value);
    this.wake();
  }
  known(value) { this.sure = value != null; this.p.to(this.sure ? Math.max(7, value) : 24); this.wake(); }
  // The work is over. word: what to say when it went well; without one the button just opens again.
  finish(ok, word) {
    if (this.state !== 'busy') return;
    const wait = Math.max(0, LEAST - (this.time - this.since)) * 1000;
    if (!ok) { this.after(wait, () => this.reopen()); return; }
    this.after(wait, () => this.p.to(100));
    this.after(wait + 230, () => {
      this.parts.word.textContent = word || '';
      this.tick.to(1); this.ink.to(1); this.pop.kick(3.4);
      this.show('done');
      if (word) this.after(210, () => { this.w.tune(0.44, 0.56).to(64 * this.k + this.parts.word.offsetWidth); this.edge.to(0); this.said.tune(0.36, 0.7).to(1); });
      this.after(word ? SHOWS : 500, () => { this.said.tune(0.16, 1).to(0); this.ink.to(0); });
      this.after((word ? SHOWS : 500) + 130, () => this.reopen());
    });
  }
  reopen() {
    this.show('idle');
    this.tick.to(0); this.edge.to(0);
    this.w.tune(0.4, 0.7).to(this.full);
    this.said.tune(0.34, 0.75).to(1);
    this.wake();
  }
  busy() { return super.busy() || this.state === 'busy'; }
  step(h) { if (this.state === 'busy' && !this.sure) this.spin += h * (still() ? 260 : 400) * (1 - smooth(80, 100, this.p.x)); }
  draw() {
    const { parts, k, full, tall } = this;
    const w = Math.max(40 * k, this.w.x);
    const flat = clamp(tall + this.w.v * 0.0085, tall * 0.86, tall * 1.18); // as wide as it is thin: the glass keeps its amount
    const round = smooth(76 * k, 48 * k, w); // 1 when it is the ring
    const h = mix(flat, Math.max(flat, w), round);
    const x = (full - w) / 2;
    const y = (tall - h) / 2;
    const pop = 1 + this.pop.x;
    for (const node of [parts.face, parts.tint, parts.clip]) Object.assign(node.style, { width: `${w}px`, height: `${h}px`, transform: `translate(${x}px, ${y}px)` });
    parts.tint.style.opacity = this.ink.x;
    parts.over.style.transform = `scale(${pop})`;

    const edge = clamp(this.edge.x, 0, 1.2);
    const path = stadium(x + 1.7, y + 1.7, w - 3.4, h - 3.4);
    for (const line of [this.rail, this.line]) { line.setAttribute('d', path); line.style.strokeWidth = 3.4 * edge; }
    this.line.style.strokeDasharray = `${clamp(this.p.x, 0, 100)} 200`;
    this.line.style.opacity = edge > 0.02 ? 1 : 0;
    this.rail.style.opacity = clamp(edge, 0, 1) * 0.2;
    parts.ring.style.transform = this.sure ? '' : `rotate(${(this.spin * round) % 360}deg)`;

    // The mark: an upload's arrow bends into the tick; anything else opens the tick out of a point.
    const lift = this.state === 'busy' && this.from === ARROW ? Math.sin(this.time * 9) * 1.3 * round : 0;
    const t = this.tick.x;
    const [a, b, c, d, e] = this.from.map((point, i) => [mix(point[0], TICK[i][0], t), mix(point[1], TICK[i][1], t)]);
    parts.mark.firstChild.setAttribute('d', `M${a}L${b}L${c}M${d}L${e}`);
    const done = this.state === 'done';
    const middle = mix(done ? x + 27 * k : this.iconAt ? x + this.iconAt : full / 2, full / 2, round);
    parts.mark.style.transform = `translate(${middle - 10}px, ${tall / 2 - 10 + lift}px) scale(${(1 + this.pop.x * 0.6) * k})`;
    parts.mark.style.opacity = this.iconAt || done ? 1 : this.from === ARROW ? smooth(0, 0.5, round) : smooth(0.02, 0.3, t);

    const said = clamp(this.said.x, 0, 1.1);
    const shown = clamp(said * 1.6 - 0.3, 0, 1);
    parts.word.style.opacity = done ? shown : 0;
    parts.word.style.transform = `translateX(${44 * k - (1 - said) * 16}px)`;
    parts.idle.style.opacity = done ? 0 : shown;
    const shift = (this.iconAt ? x : 0) - (1 - said) * 12; // words beside the arrow travel with the button's edge
    parts.idle.style.transform = `translateX(${shift}px)`;
    parts.idle.style.clipPath = `inset(-9px ${Math.max(-9, x - this.idleBox.right + shift)}px -9px ${Math.max(-9, x - this.idleBox.left - shift)}px)`;
  }
  rest() {
    delete this.button.dataset.moving;
    for (const node of Object.values(this.parts)) node.removeAttribute('style');
  }
}

// A pill's outline, clockwise from the middle of its top, so it fills from there.
export function stadium(x, y, w, h, r = Math.min(w, h) / 2) {
  const f = n => n.toFixed(2);
  const right = x + w;
  const bottom = y + h;
  return `M${f(x + w / 2)} ${f(y)}H${f(right - r)}A${f(r)} ${f(r)} 0 0 1 ${f(right)} ${f(y + r)}V${f(bottom - r)}A${f(r)} ${f(r)} 0 0 1 ${f(right - r)} ${f(bottom)}H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(bottom - r)}V${f(y + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z`;
}
