import { Mover, clamp, rubber } from './engine.mjs';
import { Hang } from './hang.mjs';

// A list whose rows are moved by a handle. The held row follows the finger, and the rows it passes step aside. Pulled
// past the list's end the whole pane gives: the rows spread out, each dragged by the one before, the pane stretches
// after them, and on letting go the snap runs back through the rows.
const GIVE = 56; // px the end of the list gives at most

export class Reorder extends Mover {
  // list: the <ul>. pane: what stretches with it; what is in it before and after the list goes with its two ends.
  constructor({ list, pane }) {
    super();
    Object.assign(this, { list, pane, rows: new Map() });
    this.above = [...pane.children].slice(0, [...pane.children].indexOf(list));
    this.below = [...pane.children].slice([...pane.children].indexOf(list) + 1);
    this.end = this.spring(0, 0.3, 0.7);
    this.pinch = this.spring(0, 0.34, 0.5);
    this.hang = new Hang(this);
    this.way = 1;
  }
  row(node) {
    if (!this.rows.has(node)) this.rows.set(node, { node, y: this.spring(0, 0.3, 0.7), grow: this.spring(0, 0.34, 0.5, 0.003) });
    return this.rows.get(node);
  }
  start(node, clientY) {
    this.nodes = [...this.list.children];
    this.rowsNow = this.nodes.map(each => this.row(each));
    this.from = this.nodes.indexOf(node);
    this.to = this.from;
    this.tall = node.offsetHeight;
    this.held = true;
    if (!this.size) {
      const { height, paddingTop, marginTop, marginBottom } = getComputedStyle(this.pane);
      this.size = [height, paddingTop, marginTop, marginBottom].map(parseFloat);
    }
    this.y0 = clientY - this.rowsNow[this.from].y.x;
    this.scroll = this.list.scrollTop;
    this.last = { y: clientY, at: performance.now() };
    this.list.dataset.moving = '';
    if (this.list.scrollHeight <= this.list.clientHeight + 1) this.list.dataset.whole = ''; // nothing scrolls, so nothing has to be cut off at its edge
    node.dataset.held = '';
    this.hang.lift();
    this.wake();
  }
  move(clientY) {
    if (!this.held) return;
    const now = performance.now();
    const speed = ((clientY - this.last.y) / Math.max(1, now - this.last.at)) * 1000;
    if (clientY !== this.last.y) { this.last = { y: clientY, at: now }; this.movedAt = this.time; this.hang.pull(-speed, 0, 0.35, 3, 6); }
    const travel = clientY - this.y0 + this.list.scrollTop - this.scroll;
    const n = this.nodes.length;
    const y = clamp(travel, -this.from * this.tall, (n - 1 - this.from) * this.tall);
    const pull = rubber(travel - y, GIVE);
    if (pull) this.way = Math.sign(pull);
    this.to = this.from + Math.round(y / this.tall);
    const place = i => (this.way > 0 ? i : n - 1 - i); // counted from the end that stays put
    this.rowsNow.forEach((row, i) => {
      if (i === this.from) { row.y.set(y + pull); return; }
      const aside = i > this.from && i <= this.to ? -this.tall : i < this.from && i >= this.to ? this.tall : 0;
      const seat = i + aside / this.tall;
      const lag = Math.abs(seat - this.to);
      row.y.tune(pull ? 0.12 + lag * 0.04 : 0.3, 0.72).to(aside + (pull * (place(seat) + 1)) / n);
    });
    this.end.tune(0.24, 0.6).to(pull);
    this.pinch.to(Math.abs(pull));
    this.wake();
  }
  // Let go. Returns the row's new place; when the order on the page changes, call settle() once it has.
  drop(keep = true) {
    this.held = false;
    this.hang.drop();
    if (!keep) this.to = this.from;
    this.before = new Map(this.rowsNow.map(({ node, y }) => [node, node.offsetTop + y.x]));
    this.end.tune(0.34, 0.24).to(0);
    this.pinch.tune(0.34, 0.3).to(0);
    this.wake();
    return this.to;
  }
  // The page has the order now: every row goes on from where it was seen, to its new place, one after the other.
  settle() {
    if (!this.before) return;
    const nodes = [...this.list.children];
    nodes.forEach((node, i) => {
      if (!this.before.has(node)) return;
      const row = this.row(node);
      const speed = row.y.v;
      row.y.set(this.before.get(node) - node.offsetTop);
      row.y.v = speed;
      const wave = this.way > 0 ? nodes.length - 1 - i : i;
      row.y.tune(0.36 + wave * 0.03, this.pinch.x > 4 ? 0.3 : 0.62).to(0);
    });
    this.before = null;
    this.wake();
  }
  step() { if (this.held && this.time - (this.movedAt || 0) > 0.05) this.hang.calm(); }
  draw() {
    const held = this.nodes?.[this.from];
    const stretch = clamp(this.pinch.x / GIVE, 0, 1);
    for (const { node, y } of this.rows.values()) {
      const mine = node === held;
      node.style.transform = `translateY(${y.x}px) scale(${1 - stretch * 0.02 + (mine ? this.hang.up.x * 0.03 : 0)}, ${1 + stretch * 0.05 + (mine ? this.hang.up.x * 0.03 : 0)})${mine ? ` rotate(${this.hang.z.x}deg)` : ''}`;
      if (mine) node.style.setProperty('--up', clamp(this.hang.up.x, 0, 1.2));
    }
    // The pane is let out at the end that is pulled, and drawn in a little at the waist, so what is in it keeps its shape.
    const out = this.end.x * this.way;
    const down = this.way > 0;
    const [height, paddingTop, marginTop, marginBottom] = this.size;
    Object.assign(this.pane.style, {
      height: `${height + out}px`,
      maxHeight: 'none',
      paddingTop: `${Math.max(0, paddingTop + (down ? 0 : out))}px`,
      marginTop: `${marginTop - (down ? 0 : out)}px`,
      marginBottom: `${marginBottom - (down ? out : 0)}px`,
      scale: `${1 - clamp(this.pinch.x, -30, GIVE) * 0.0005} 1`,
    });
    for (const node of this.above) node.style.transform = down ? '' : `translateY(${-out}px)`;
    for (const node of this.below) node.style.transform = down ? `translateY(${out}px)` : '';
  }
  rest() {
    delete this.list.dataset.moving;
    delete this.list.dataset.whole;
    for (const { node } of this.rows.values()) { node.style.transform = ''; node.style.removeProperty('--up'); delete node.dataset.held; }
    this.springs = [this.end, this.pinch, this.hang.z, this.hang.rx, this.hang.ry, this.hang.up];
    this.rows.clear();
    for (const node of [this.pane, ...this.above, ...this.below]) node.removeAttribute('style');
    this.size = null;
  }
}
