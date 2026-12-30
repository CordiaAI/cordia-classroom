import { Mover, clamp, mix, smooth } from './engine.mjs';

// A skeleton that writes its own content. Each grey bar reaches out to the length of the line that belongs there, then
// its tail follows and leaves the words behind it, until the bar has written the line and is gone. Small round bones
// give way to the icons they held a place for. Nothing is faded or swapped, and the cards underneath stay as they are.
const WHOLE = 'button, a.c-btn, svg, img, input, .c-bar, .plan-badge, .c-seg'; // drawn as one thing, not as lines of words
const NEAR = 70; // px: how far off a bar may be and still belong to a line

// bones: elements in the skeleton marked data-bone. content: what arrived. layer: an empty box over both for the bars.
export class Handoff extends Mover {
  constructor({ root, content, layer, onDone }) {
    super();
    Object.assign(this, { root, content, layer, onDone });
  }
  start() {
    const origin = this.root.getBoundingClientRect();
    const bones = [...this.root.querySelectorAll('[data-bone]')].flatMap(node => {
      const opacity = Number(getComputedStyle(node).opacity);
      return [...node.getClientRects()].map(box => ({ ...local(box, origin), opacity, round: box.width < 24 }));
    });
    const lines = this.lines(origin).sort((a, b) => a.y - b.y || a.x - b.x);
    const seen = new Map(); // how many lines of each card have started
    this.bars = lines.map(line => {
      const bone = nearest(line, bones);
      const nth = seen.get(line.card) || 0;
      seen.set(line.card, nth + 1);
      return this.bar(line, bone, Math.min(420, nth * 45));
    });
    for (const bone of bones) if (!bone.used) this.bars.push(this.bar(null, bone, 60)); // a bar with no line of its own draws itself in
    this.holders = new Map();
    for (const bar of this.bars) if (bar.line && !bar.pops) this.holders.set(bar.line.holder, [...(this.holders.get(bar.line.holder) || []), bar]);
    // An icon popping in shares its holder with words that are still hidden, and has to show before they do.
    for (const { pops, line } of this.bars) if (pops) this.holders.get(line.holder)?.push({ line, tail: { x: line.w } });
    this.boxes = new Map([...this.holders.keys()].map(node => [node, local(node.getBoundingClientRect(), origin)]));
    this.layer.replaceChildren(...this.bars.map(bar => bar.node));
    this.size = this.content.offsetHeight;
    this.watch = new ResizeObserver(() => { if (Math.abs(this.content.offsetHeight - this.size) > 1) this.finish(); }); // more arrived: just show it all
    this.watch.observe(this.content);
    this.draw();
    this.wake();
  }
  bar(line, bone, wait) {
    const node = document.createElement('i');
    const from = bone ? bone.w : 0;
    const bar = { node, line, bone: bone || { x: line.x, y: line.y + line.h * 0.17, w: 0, h: line.h * 0.66, opacity: 0.72 }, pops: Boolean(line?.icon && bone?.round) };
    if (bar.pops) {
      bar.pop = this.spring(0, 0.46, 0.55, 0.004);
      this.after(wait + 30, () => bar.pop.to(1));
      return bar;
    }
    const to = line ? line.w : 0;
    bar.tail = this.spring(0, 0.3, 0.75, 0.2);
    bar.head = this.spring(from, 0.34, 0.62, 0.2);
    this.after(wait, () => bar.head.tune(0.3, 0.72).to(to));
    this.after(wait + (line ? 100 : 0), () => bar.tail.tune(0.4, 0.84).to(to));
    return bar;
  }
  // Every line of words, and every whole thing, in what arrived.
  lines(origin) {
    const found = [];
    const add = (box, node, extra) => {
      const card = node.closest('.c-card') || this.content;
      let holder = node;
      while (holder.parentElement !== card && holder.parentElement !== this.content) holder = holder.parentElement;
      const line = { ...local(box, origin), card, holder, ...extra };
      const before = found.at(-1);
      if (!extra && before && !before.whole && before.holder === holder && Math.abs(before.y + before.h / 2 - line.y - line.h / 2) < line.h / 2 && line.x - before.x - before.w < 14 && line.x >= before.x) {
        const right = Math.max(before.x + before.w, line.x + line.w);
        const bottom = Math.max(before.y + before.h, line.y + line.h);
        before.y = Math.min(before.y, line.y); before.w = right - before.x; before.h = bottom - before.y;
      } else found.push(line);
    };
    for (const node of this.content.querySelectorAll(WHOLE)) {
      if (node.parentElement.closest(WHOLE)) continue;
      const box = node.getBoundingClientRect();
      if (box.width) add(box, node, { whole: node, icon: node.matches('svg') });
    }
    const walker = document.createTreeWalker(this.content, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (!text.data.trim() || text.parentElement.closest(WHOLE)) continue;
      range.selectNodeContents(text);
      for (const box of range.getClientRects()) if (box.width > 1) add(box, text.parentElement);
    }
    return found;
  }
  limit() { for (const { head, tail } of this.bars) if (head && head.t === tail.t && head.x - tail.x < 4) { head.set(head.t); tail.set(tail.t); } }
  draw() {
    for (const { node, line, bone, pop, tail, head, pops } of this.bars) {
      if (pops) {
        const k = pop.x;
        line.whole.style.transform = `scale(${Math.max(0, k)})`;
        Object.assign(node.style, { width: `${bone.w}px`, height: `${bone.h}px`, opacity: bone.opacity, transform: `translate(${bone.x}px, ${bone.y}px) scale(${clamp(1 - k * 1.5, 0, 1)})` });
        continue;
      }
      const start = clamp(tail.x, 0, 9999);
      const w = Math.max(0, head.x - start);
      const t = line ? smooth(0, 1, clamp(start / Math.max(1, line.w), 0, 1)) : 0;
      const x = line ? mix(bone.x, line.x, Math.min(1, t * 3)) : bone.x;
      const middle = line ? mix(bone.y + bone.h / 2, line.y + line.h / 2, Math.min(1, t * 3)) : bone.y + bone.h / 2;
      const h = Math.min(bone.h, w);
      Object.assign(node.style, { width: `${w}px`, height: `${h}px`, opacity: mix(bone.opacity, 0.72, Math.min(1, this.time * 5)), transform: `translate(${x + start}px, ${middle - h / 2}px)` });
      node.style.setProperty('--ink-on', smooth(0, 40, start));
    }
    for (const [holder, bars] of this.holders) {
      if (bars.every(({ tail, line }) => tail.x >= line.w)) { holder.style.clipPath = 'none'; continue; }
      const box = this.boxes.get(holder);
      holder.style.clipPath = `path('${bars.map(({ line, tail }) => {
        const all = tail.x >= line.w;
        const pad = line.whole ? 8 : 3;
        const left = line.x - box.x - pad;
        const right = line.x - box.x + (all ? line.w + pad : clamp(tail.x, 0, line.w) || -pad);
        const top = line.y - box.y - pad;
        return `M${left.toFixed(1)} ${top.toFixed(1)}H${right.toFixed(1)}V${(top + line.h + pad * 2).toFixed(1)}H${left.toFixed(1)}Z`;
      }).join('')}')`;
    }
  }
  finish() { this.stop(); this.rest(); }
  rest() {
    this.watch?.disconnect();
    for (const holder of this.holders?.keys() || []) holder.style.clipPath = '';
    for (const { pops, line } of this.bars || []) if (pops) line.whole.style.transform = '';
    this.layer.replaceChildren();
    this.onDone();
  }
}

const local = (box, origin) => ({ x: box.left - origin.left, y: box.top - origin.top, w: box.width, h: box.height });

function nearest(line, bones) {
  let best = null;
  let least = NEAR;
  for (const bone of bones) {
    if (bone.used || (bone.round && !line.icon)) continue;
    const far = Math.abs(bone.y + bone.h / 2 - line.y - line.h / 2) + Math.abs(bone.x - line.x) * 0.5;
    if (far < least) { least = far; best = bone; }
  }
  if (best) best.used = true;
  return best;
}
