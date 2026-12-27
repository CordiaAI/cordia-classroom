import { Mover, clamp, smooth } from './engine.mjs';

const WHEEL = 40; // px: the round button's size
const TURN = Math.PI * WHEEL; // px it rolls in one turn

// A search button that rolls to the left and lays its field out behind it, letter by letter, and rolls it back up.
// At rest the stylesheet has everything in its place (styles/controls-motion.css); here it is only moved.
export class Unroll extends Mover {
  // parts: { root, paper, words, button, glyph, close }
  constructor(parts, open) {
    super();
    Object.assign(this, { parts, open });
    this.at = this.spring(0, 0.5, 0.74); // the wheel's left edge
    this.squash = this.spring(0, 0.3, 0.32, 0.003);
    this.cross = this.spring(open ? 1 : 0, 0.32, 0.5, 0.004);
    this.shine = this.spring(open ? 0 : 1, 0.16, 1, 0.004); // the wheel's own glass; on the laid field only its icon is left
    this.letters = [...parts.words.children].map(node => ({ node, k: this.spring(open ? 1 : 0, 0.34, 0.6, 0.004) }));
  }
  measure() {
    if (this.parts.root.dataset.moving !== undefined) return;
    this.end = this.parts.root.clientWidth - WHEEL;
    for (const letter of this.letters) letter.left = this.parts.words.offsetLeft + letter.node.offsetLeft;
    this.turns = Math.max(1, Math.round(this.end / TURN)) * 360; // whole turns, so the glass lands upright
    this.at.set(this.open ? 0 : this.end);
    this.parts.root.dataset.moving = '';
  }
  press() { if (this.open) return; this.measure(); this.squash.tune(0.2, 0.7).to(-0.09); this.wake(); }
  let() { this.squash.tune(0.3, 0.32).to(0); this.wake(); }
  toggle(open) {
    this.measure();
    this.open = open;
    if (open) { this.at.tune(0.52, 0.74).to(0); this.cross.tune(0.34, 0.5); }
    else { this.at.tune(0.44, 0.8).to(this.end); this.cross.tune(0.16, 0.9).to(0); }
    this.wake();
  }
  limit() {
    const { at, end } = this;
    if (at.x > end + 2) { // home: it knocks against its end and takes the knock
      at.x = end + 2;
      if (at.v > 60) this.squash.kick(at.v * 0.006);
      at.v *= -0.15;
    }
    for (const letter of this.letters) letter.k.to(at.x + WHEEL < letter.left ? 1 : 0);
    if (this.open) for (const letter of this.letters) if (at.t === 0 && at.x < 8) letter.k.to(1);
    if (this.open && at.x < end * 0.3) this.cross.to(1);
    this.shine.to(this.open ? smooth(40, 170, Math.abs(at.x - at.t)) : 1);
  }
  draw() {
    const { root, paper, words, button, glyph, close } = this.parts;
    const x = this.at.x;
    const speed = Math.abs(this.at.v);
    const closed = smooth(this.end * 0.66, this.end - 2, x);
    const thin = clamp(speed / 5200, 0, 0.2) * (1 - closed); // a fast roll pulls the field thinner
    paper.style.width = `${Math.max(0, this.end + WHEEL - x)}px`;
    paper.style.height = `${WHEEL * (1 - thin)}px`;
    paper.style.transform = `translate(${x}px, ${(WHEEL * thin) / 2}px)`;
    paper.style.opacity = smooth(this.end, this.end - 12, x);
    const size = 1 + this.squash.x + clamp(speed / 6000, 0, 0.12) * (this.open || closed < 0.9 ? 1 : 0);
    button.style.transform = `translateX(${x - this.end}px) scale(${size})`;
    button.style.opacity = this.shine.x;
    glyph.style.transform = `translateX(${x - this.end}px) scale(${size}) rotate(${-((this.end - x) / Math.max(1, this.end)) * this.turns}deg)`;
    for (const { node, k } of this.letters) {
      node.style.opacity = clamp(k.x * 1.5, 0, 1);
      node.style.transform = `translate(${(1 - k.x) * -9}px, ${(1 - k.x) * 9}px) rotate(${(1 - k.x) * -40}deg)`;
    }
    words.style.clipPath = `inset(-9px -9px -9px ${x + WHEEL / 2 - words.offsetLeft}px)`; // rolling up, it takes the words along
    close.style.transform = `scale(${Math.max(0, this.cross.x)}) rotate(${(1 - this.cross.x) * -120}deg)`;
    root.style.setProperty('--halo', smooth(60, 0, x));
  }
  rest() {
    const { root, paper, words, button, glyph, close } = this.parts;
    delete root.dataset.moving;
    for (const node of [root, paper, words, button, glyph, close, ...this.letters.map(letter => letter.node)]) node.removeAttribute('style');
  }
}
