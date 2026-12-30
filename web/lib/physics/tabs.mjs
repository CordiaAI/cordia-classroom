import { Mover, clamp, mix, rubber, smooth } from './engine.mjs';

// The segmented control's drop of glass: two edges on separate springs. It stretches to where it is going, thins as it
// stretches, and gathers itself on arrival. The words swell and light up as it passes under them, not when it lands.
const PAST = 26; // px: the most it gives when it is dragged past either end

export class TabsMotion extends Mover {
  constructor(root, pill) {
    super();
    this.root = root;
    this.pill = pill;
    this.seg = [];
    this.at = -1;
    this.left = this.spring(0, 0.3, 0.7);
    this.right = this.spring(0, 0.3, 0.7);
    this.top = this.spring(0, 0.34, 0.8);
    this.tall = this.spring(0, 0.34, 0.8);
    this.swell = this.spring(0, 0.28, 0.5, 0.003);
    this.light = this.spring(0, 0.5, 0.42);
  }
  // Where the segments are now; true when any of them moved.
  measure(nodes) {
    const next = nodes.map(node => ({ node, l: node.offsetLeft, r: node.offsetLeft + node.offsetWidth, y: node.offsetTop, h: node.offsetHeight }));
    const same = next.length === this.seg.length && next.every((s, i) => { const o = this.seg[i]; return s.node === o.node && s.l === o.l && s.r === o.r && s.y === o.y && s.h === o.h; });
    if (!same) this.seg = next;
    return !same;
  }
  aim(index) {
    this.at = index;
    const { l, r, y, h } = this.seg[index];
    this.left.to(l); this.right.to(r); this.top.to(y); this.tall.to(h);
  }
  // There at once: the first placement, a resize, a key.
  place(index) { this.aim(index); this.light.to(0); this.jump(); this.draw(); if (!this.held) { this.stop(); this.rest(); } }
  go(index, speed = 0) {
    const way = this.seg[index].l + this.seg[index].r - this.left.x - this.right.x;
    (way >= 0 ? this.right : this.left).tune(0.3, 0.74);
    (way >= 0 ? this.left : this.right).tune(0.42 + Math.min(0.1, Math.abs(way) / 4800), 0.68);
    this.aim(index);
    if (speed) { this.left.v = speed; this.right.v = speed; }
    this.wake();
  }
  press() { this.held = true; this.grab = null; this.swell.to(1); this.wake(); }
  // x: the pointer, on any fixed scale
  drag(x, speed) {
    this.grab ??= (this.left.x + this.right.x) / 2 - x;
    const [first, last] = [this.seg[0], this.seg.at(-1)];
    const min = (first.l + first.r) / 2;
    const max = (last.l + last.r) / 2;
    let middle = x + this.grab;
    if (middle < min) middle = min + rubber(middle - min, PAST);
    if (middle > max) middle = max + rubber(middle - max, PAST);
    const width = this.widthAt(middle);
    this.left.tune(speed > 0 ? 0.17 : 0.06, 0.8).to(middle - width / 2);
    this.right.tune(speed > 0 ? 0.06 : 0.17, 0.8).to(middle + width / 2);
    this.wake();
  }
  // Let go: the segment a drag or a throw ends on, among those that can be chosen.
  release(speed, choosable = () => true) {
    this.held = false;
    this.swell.to(0);
    this.wake();
    if (this.grab == null) return this.at;
    const middle = (this.left.x + this.right.x) / 2 + clamp(speed, -1600, 1600) * 0.09;
    let best = this.at;
    let near = Infinity;
    this.seg.forEach((s, i) => { const d = Math.abs((s.l + s.r) / 2 - middle); if (d < near && choosable(s.node)) { near = d; best = i; } });
    this.go(best, clamp(speed, -900, 900));
    return best;
  }
  widthAt(middle) {
    const spots = this.seg.map(s => [(s.l + s.r) / 2, s.r - s.l]);
    if (middle <= spots[0][0]) return spots[0][1];
    for (let i = 1; i < spots.length; i += 1) if (middle <= spots[i][0]) return mix(spots[i - 1][1], spots[i][1], (middle - spots[i - 1][0]) / (spots[i][0] - spots[i - 1][0] || 1));
    return spots.at(-1)[1];
  }
  limit() {
    if (this.held && this.grab != null) return;
    const low = this.seg[0].l - 2;
    const high = this.seg.at(-1).r + 2;
    if (this.left.x < low) { this.left.x = low; if (this.left.v < 0) this.left.v *= -0.2; }
    if (this.right.x > high) { this.right.x = high; if (this.right.v > 0) this.right.v *= -0.2; }
    if (this.right.x - this.left.x < 34) this.right.x = this.left.x + 34;
    this.light.to(clamp((this.left.v + this.right.v) / -30, -26, 26));
  }
  draw() {
    const swell = this.swell.x;
    const width = this.right.x - this.left.x;
    const middle = (this.left.x + this.right.x) / 2;
    const tall = this.tall.x;
    const height = clamp(tall * (this.widthAt(middle) / width) ** 0.7, tall * 0.7, tall * 1.16) * (1 + swell * 0.14);
    const wide = width + swell * 8;
    Object.assign(this.pill.style, { width: `${wide}px`, height: `${height}px`, transform: `translate(${middle - wide / 2}px, ${this.top.x + (tall - height) / 2}px)` });
    // The gleam is there while the drop travels, and out at rest: left on, it dims the chosen word in dark mode.
    Object.assign(this.pill.firstChild.style, { opacity: Math.min(1, Math.abs(this.light.x) / 10).toFixed(3), transform: `translateX(${this.light.x}%)` });
    const moving = this.held ? (this.grab == null ? 'press' : 'drag') : 'go';
    if (this.root.dataset.moving !== moving) this.root.dataset.moving = moving;
    for (const s of this.seg) {
      const own = s.r - s.l;
      const under = Math.abs(s.y - this.top.x) < tall / 2 ? clamp((Math.min(s.r, middle + wide / 2) - Math.max(s.l, middle - wide / 2)) / own, 0, 1) : 0;
      const close = under && smooth(wide * 0.62, 6, Math.abs((s.l + s.r) / 2 - middle));
      s.node.style.scale = 1 + 0.09 * close * (1 + swell * 0.6);
      s.node.style.setProperty('--lit', under.toFixed(3));
    }
  }
  // At rest the drop stays where it is; the words are the stylesheet's again, over the same frame.
  rest() {
    delete this.root.dataset.moving;
    for (const { node } of this.seg) { node.style.scale = ''; node.style.removeProperty('--lit'); }
  }
}
