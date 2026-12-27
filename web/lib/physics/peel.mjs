import { Mover, clamp, guard, mix, smooth, still } from './engine.mjs';
import { Layer, card, colours, overlay, picture, round, wrapWords } from './canvas.mjs';

// Highlighted words peel off the page and become a flashcard. "Make card" lifts them as a thin sheet: one corner first,
// rolling up until the last corner lets go, then it sails into the new card's Front box, which is open and can be typed
// in all along. Once the card is saved, the window it was written in draws in to a card, and the card drops into the
// guide's Flashcards tab. Drawn over the page only; what it shows has always happened already.
const R = 13; // px: how tightly the sheet rolls
const PAD = { x: 8, y: 5 };
const WAIT = 900; // ms a loose sheet looks for its Front box
const CARD = { w: 320, h: 190 };

let sheet = null;
let flying = null;

// The marked words, each where it stands on the page and in its own type.
function wordsIn(range) {
  const words = [];
  const top = range.commonAncestorContainer;
  const walk = document.createTreeWalker(top.nodeType === 3 ? top.parentNode : top, NodeFilter.SHOW_TEXT);
  const one = document.createRange();
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!range.intersectsNode(node) || !node.parentElement) continue;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.length;
    const look = getComputedStyle(node.parentElement);
    for (const match of node.data.slice(from, to).matchAll(/\S+/g)) {
      one.setStart(node, from + match.index);
      one.setEnd(node, from + match.index + match[0].length);
      const at = one.getClientRects()[0];
      if (at?.width) words.push({ text: match[0], x: at.left, y: at.top + at.height / 2, l: at.left, t: at.top, r: at.right, b: at.bottom, font: `${look.fontStyle} ${look.fontWeight} ${look.fontSize} ${look.fontFamily}`, colour: look.color });
    }
    if (words.length > 160) break;
  }
  return words;
}

class Peel extends Mover {
  constructor(range) {
    super();
    const words = wordsIn(range);
    const edge = (key, pick) => pick(...words.map(word => word[key]));
    this.ok = words.length > 0;
    if (!this.ok) return;
    this.l = edge('l', Math.min) - PAD.x;
    this.t = edge('t', Math.min) - PAD.y;
    this.w = edge('r', Math.max) + PAD.x - this.l;
    this.h = edge('b', Math.max) + PAD.y - this.t;
    const seen = Math.min(window.innerHeight, this.t + this.h);
    if (this.h > window.innerHeight * 0.7 || seen < 40) { this.ok = false; return; }
    this.c = colours();
    const { c, w, h } = this;
    const face = (x, from, to) => { const fill = x.createLinearGradient(0, 0, 0, h); fill.addColorStop(0, from); fill.addColorStop(1, to); x.fillStyle = fill; round(x, 0, 0, w, h, 10); x.fill(); x.strokeStyle = c.edge; x.lineWidth = 0.75; x.stroke(); };
    this.front = picture(w, h, x => { face(x, c.top, c.low); x.textBaseline = 'middle'; for (const word of words) { x.font = word.font; x.fillStyle = word.colour; x.fillText(word.text, word.x - this.l, word.y - this.t + 1); } });
    this.back = picture(w, h, x => face(x, c.low, c.back));
    this.layer = new Layer(overlay('peel'));
    this.layer.size(window.innerWidth, window.innerHeight);
    this.d = this.spring(0, 0.62, 0.92, 0.05); // px of it that has come away
    this.film = this.spring(0, 0.12, 1, 0.01).to(1);
    this.gone = this.spring(0, 0.2, 1, 0.01);
    this.phase = 'peel';
    this.loose = this.h * 1.02 + 30;
    this.d.to(this.loose);
    this.after(WAIT, () => { if (!this.box) this.gone.to(1); });
  }
  // The Front box it goes to. It keeps moving while its window opens, so it is looked up on every frame.
  into(box) { this.box = box; box.dataset.landing = ''; box.dataset.peeled = ''; this.wake(); }
  limit() {
    if (this.box && !this.box.isConnected && !this.gone.t) this.gone.to(1); // its window was closed
    if (this.phase === 'peel' && this.box?.isConnected && this.d.x > this.loose - 5) this.free();
    if (this.phase === 'fly' && this.go.x > 0.985) { this.land(); this.gone.to(1); }
  }
  free() {
    this.phase = 'fly';
    this.go = this.spring(0, 0.54, 0.9, 0.002);
    this.go.to(1);
    this.lift = this.spring(1, 0.6, 0.9, 0.004);
    this.lift.to(0);
    this.tilt = this.spring(0, 0.5, 0.6, 0.01);
    this.tilt.kick(-26);
    const look = getComputedStyle(this.box);
    this.type = { font: look.font, colour: look.color, line: parseFloat(look.lineHeight) || 24, x: parseFloat(look.paddingLeft), y: parseFloat(look.paddingTop) };
    const x = this.layer.x;
    x.save();
    x.font = this.type.font;
    this.lines = wrapWords(x, this.box.value, this.box.clientWidth - this.type.x * 2, 8);
    x.restore();
  }
  land() { if (this.box) delete this.box.dataset.landing; }
  draw() {
    const x = this.layer.wipe();
    x.globalAlpha = clamp(this.film.x, 0, 1) * (1 - clamp(this.gone.x, 0, 1));
    x.save();
    if (this.phase === 'peel') this.roll(x); else this.sail(x);
    x.restore();
  }
  // Still on the page up to a fold that runs across at a slant; past it the sheet rolls over a small drum and lies back.
  roll(x) {
    const { l, t, w, h, c } = this;
    const d = this.d.x;
    const low = t + h;
    const place = (q, away) => {
      if (q >= away) return { y: low - q, z: 0, on: 1, a: 0 };
      const s = away - q;
      const a = s / R;
      if (a < Math.PI) return { y: low - away + R * Math.sin(a), z: R * (1 - Math.cos(a)), on: Math.cos(a), a };
      return { y: low - away - (s - Math.PI * R), z: 2 * R, on: -1, a };
    };
    const slant = 46 * smooth(2, 24, d) * (1 - smooth(h * 0.55, h + 18, d));
    const columns = slant > 0.5 ? Math.ceil(w / 9) : 1;
    const wide = w / columns;
    const rows = Math.ceil(h / 3);
    const step = h / rows;
    const middle = l + w / 2;
    const bits = [];
    for (let j = 0; j < columns; j += 1) {
      const away = Math.max(0, d + ((j + 0.5) / columns - 0.5) * slant);
      const fold = low - away;
      if (away > 1 && fold > t - 40) {
        const k = smooth(0, 18, away) * (1 - smooth(h * 0.95, h + 30, away));
        const dark = x.createLinearGradient(0, fold - 22, 0, fold + 34);
        dark.addColorStop(0, `rgba(${c.shade},0)`); dark.addColorStop(0.42, `rgba(${c.shade},${0.26 * k})`); dark.addColorStop(1, `rgba(${c.shade},0)`);
        x.fillStyle = dark;
        x.fillRect(l + j * wide, fold - 22, wide, 56);
      }
      for (let i = 0; i < rows; i += 1) { const a = place(i * step, away); const b = place((i + 1) * step, away); bits.push({ z: a.z + b.z, j, q: i * step, a, b }); }
    }
    bits.sort((a, b) => a.z - b.z);
    for (const { z, j, q, a, b } of bits) {
      const y0 = a.y - a.z * 0.42;
      const y1 = b.y - b.z * 0.42;
      const over = y1 > y0;
      const face = over ? this.back : this.front;
      const top = Math.min(y0, y1);
      const tall = Math.abs(y0 - y1) + 0.7;
      const grow = 1 + z / 1240;
      const left = middle + (l + j * wide - middle) * grow;
      const across = wide * grow + (j < columns - 1 ? 0.6 : 0);
      x.drawImage(face.canvas, j * wide * face.k, (h - q - step) * face.k, Math.min(wide * face.k + 1, face.canvas.width - j * wide * face.k), step * face.k, left, top, across, tall);
      if (a.a > 0 && a.a < Math.PI + 0.6) {
        const on = (a.on + b.on) / 2;
        x.fillStyle = `rgba(${c.shade},${0.34 * Math.sin(Math.min(Math.PI, a.a)) ** 1.5 * (on > 0 ? 1 : 0.6)})`;
        x.fillRect(left, top, across, tall);
      }
    }
  }
  sail(x) {
    const { c, w, h } = this;
    if (this.box.isConnected) this.seat = this.box.getBoundingClientRect();
    const to = this.seat;
    const t = this.go.x;
    const from = { x: this.l + w / 2, y: this.t - 20 - h / 2 };
    const cx = mix(from.x, to.left + to.width / 2, t);
    const cy = mix(from.y, to.top + to.height / 2, t) - Math.sin(Math.PI * clamp(t, 0, 1)) * 46;
    const wide = mix(w, to.width, t);
    const tall = mix(h, to.height, t);
    x.translate(cx, cy);
    x.rotate(this.tilt.x * 0.012);
    card(x, c, -wide / 2, -tall / 2, wide, tall, mix(10, 14, t), { up: clamp(1 - t, 0, 1) * 0.7, strength: 0.22 * (1 - smooth(0.7, 1, t)) });
    // turned over, the words are on it again, set as they will be in the box
    round(x, -wide / 2, -tall / 2, wide, tall, 12);
    x.clip();
    x.globalAlpha *= smooth(0, 0.3, t);
    x.font = this.type.font;
    x.fillStyle = this.type.colour;
    x.textBaseline = 'middle';
    this.lines.forEach((line, i) => x.fillText(line, -wide / 2 + this.type.x, -tall / 2 + this.type.y + (i + 0.5) * this.type.line + 1));
  }
  rest() { if (this.gone.x > 0.9) this.finish(); }
  broke() { this.finish(); }
  finish() { this.land(); this.stop(); this.layer?.canvas.remove(); if (sheet === this) sheet = null; }
}

// The saved card: out of the window it was written in, into the tab.
class Drop extends Mover {
  constructor(from, tab, text, done) {
    super();
    this.tab = tab;
    this.done = done;
    this.c = colours();
    this.text = text;
    this.layer = new Layer(overlay('peel'));
    this.layer.size(window.innerWidth, window.innerHeight);
    const small = Math.min(1, (window.innerWidth - 60) / CARD.w);
    this.x = this.spring(from.left + from.width / 2, 0.46, 0.95);
    this.y = this.spring(from.top + from.height / 2, 0.4, 0.86);
    this.w = this.spring(from.width, 0.36, 0.78).to(CARD.w * small);
    this.h = this.spring(from.height, 0.36, 0.74).to(CARD.h * small);
    this.k = this.spring(1, 0.52, 0.95, 0.003);
    this.tilt = this.spring(0, 0.5, 0.6, 0.02);
    this.words = this.spring(0, 0.22, 1, 0.01).to(1);
    this.y.to(clamp(from.top + from.height / 2 - 30, 140, window.innerHeight - 140));
    const x = this.layer.x;
    x.save();
    for (this.size = 22; this.size >= 18; this.size -= 2) {
      x.font = `500 ${this.size}px ${this.c.display}`;
      this.lines = wrapWords(x, text, CARD.w * small - 48);
      if (this.lines.length * this.size * 1.24 < CARD.h * small - 36) break;
    }
    this.size = Math.max(18, this.size);
    this.lines = wrapWords(x, text, CARD.w * small - 48, Math.floor((CARD.h * small - 36) / (this.size * 1.24)));
    x.restore();
    this.after(420, () => {
      const at = this.seat();
      this.tilt.kick(70);
      this.x.to(at.x);
      this.y.tune(0.54, 0.92).to(at.y);
      this.k.to(0.07);
    });
  }
  seat() { const at = this.tab.getBoundingClientRect(); return { x: at.left + at.width / 2, y: at.top + at.height / 2 }; }
  limit() { if (this.k.x < 0.13 && !this.in) { this.in = true; this.finish(); knock(this.tab); } }
  draw() {
    const x = this.layer.wipe();
    const w = this.w.x;
    const h = this.h.x;
    x.globalAlpha = 1;
    x.translate(this.x.x, this.y.x);
    x.rotate(this.tilt.x * 0.012);
    x.scale(this.k.x, this.k.x);
    card(x, this.c, -w / 2, -h / 2, w, h, 20, { up: 0.8, strength: 0.24 });
    x.globalAlpha = clamp(this.words.x, 0, 1);
    x.font = `500 ${this.size}px ${this.c.display}`;
    x.fillStyle = this.c.ink;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    this.lines.forEach((line, i) => x.fillText(line, 0, (i - (this.lines.length - 1) / 2) * this.size * 1.24));
  }
  rest() { this.finish(); }
  broke() { this.finish(); }
  finish() { this.stop(); this.layer.canvas.remove(); if (flying === this) flying = null; const { done } = this; this.done = null; done?.(); }
}

// The tab takes the card: it dips and springs back.
class Knock extends Mover {
  constructor(node) { super(); this.node = node; this.give = this.spring(0, 0.34, 0.42, 0.003); this.give.kick(9); this.wake(); }
  draw() { const g = this.give.x; this.node.style.transform = `translateY(${(g * 7).toFixed(2)}px) scale(${(1 + g * 0.14).toFixed(4)}, ${(1 - g * 0.18).toFixed(4)})`; }
  rest() { this.node.style.removeProperty('transform'); }
}
const knock = node => { if (node.isConnected) new Knock(node); };

// Make card was pressed with these words marked.
export function peelWords(range) {
  guard(() => {
    sheet?.finish();
    if (still()) return;
    const made = new Peel(range);
    if (!made.ok) return;
    sheet = made;
    sheet.draw();
    sheet.wake();
  }, () => sheet?.finish());
}
// The new card's Front box is on the page. Before paint; does nothing if no words were lifted.
export function peelInto(box) { if (sheet && box) guard(() => sheet.into(box), () => sheet?.finish()); }
// Someone types in the Front box, or its window closed: the words are simply there.
export function peelDone() { guard(() => sheet?.finish()); }
// The card is saved, and its window is about to close. done: it is in the tab. Returns false if nothing will move.
export function dropCard(from, tab, text, done) {
  return Boolean(guard(() => {
    flying?.finish();
    const at = tab?.getBoundingClientRect();
    if (still() || !from || !at?.width || at.bottom < 0 || at.top > window.innerHeight || !String(text || '').trim()) return false;
    flying = new Drop(from.getBoundingClientRect(), tab, text, done);
    flying.draw();
    flying.wake();
    return true;
  }, () => { if (!flying) return; flying.done = null; flying.finish(); }));
}
