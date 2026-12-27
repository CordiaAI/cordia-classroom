import { Layer, overlay, round } from './canvas.mjs';
import { Mover, clamp, mix, smooth, still } from './engine.mjs';
import { liquid } from './glass.mjs';
import { onCrisisShown } from '../crisisStay.mjs';

// A message sent to the Tutor glides to the right inside the box, then rises out of its top edge, held for a moment by a
// neck of the same glass, up to its place in the chat. The message is sent, and in the page, before any of this starts;
// this only covers its bubble until the drawn one is there.
//
//   leave(form, field, words)  as Send is pressed: where the words are in the box
//   arrive(bubble, words)      once the message is in the chat
const LONGEST = 240; // characters: a longer message is just there, as with reduced motion
const TIGHT = 27; // px between box and bubble when the neck lets go

// Nothing playful plays on a message that may be about someone's safety. This decides only whether a message moves: what
// is a crisis, and what the student then sees, is decided by the server's screen as always. Broad on purpose, since a
// message left still costs nothing.
const HEAVY = /\b(?:988|911|suicid\w*|self[- ]?harm\w*|kill\w*|die[ds]?|dying|dead|death|hurt\w*|harm\w*|overdos\w*|pills?|cut(?:ting)? (?:my|me)\w*|bleed\w*|abus\w*|assault\w*|rap(?:e|ed|ist)|unsafe|emergency|crisis|hopeless|worthless|pointless|numb|lonely|alone|depress\w*|panic\w*|scared|afraid|terrified|cry(?:ing)?|goodbye|burden|disappear\w*|give up|giving up|end(?:ing)? (?:it|my|me|things)|(?:can.?t|cannot|don.?t want to|do not want to|wanna) (?:go on|do this|take|keep|live|be here|wake)\w*|not (?:worth|be here)|no (?:point|reason|way out)|want to (?:live|leave)|hate (?:my|me)\w*|better off|sleep forever|unalive\w*|kms|matar\w*|morir\w*|muert\w*|suicidar\w*)\b/i;
export const mayRise = words => Boolean(words) && words.length <= LONGEST && words.split('\n').length <= 4 && !HEAVY.test(words);

const rgba = text => { const [r = 0, g = 0, b = 0, a = 1] = (text.match(/[\d.]+(?:e-?\d+)?/g) || []).map(Number); const top = /^color\(/.test(text) ? 1 : 255; return [r / top, g / top, b / top, a]; };

// Each word of a text node's element and the middle of where it stands.
function wordsOf(element) {
  const found = [];
  const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walk.nextNode()) {
    for (const match of walk.currentNode.data.matchAll(/\S+/g)) {
      range.setStart(walk.currentNode, match.index);
      range.setEnd(walk.currentNode, match.index + match[0].length);
      const box = range.getClientRects()[0];
      if (box) found.push({ text: match[0], x: box.left + box.width / 2, y: box.top + box.height / 2 });
    }
  }
  return found;
}

// The words of a message box: a textarea can't be measured, so the same words are laid out the same way over it.
function wordsIn(field, text) {
  const style = getComputedStyle(field);
  const box = field.getBoundingClientRect();
  const twin = document.createElement('div');
  ['font', 'letterSpacing', 'padding', 'textAlign', 'borderWidth', 'borderStyle'].forEach(name => { twin.style[name] = style[name]; });
  Object.assign(twin.style, { position: 'fixed', visibility: 'hidden', boxSizing: 'border-box', left: `${box.left}px`, top: `${box.top - field.scrollTop}px`, width: `${box.width}px`, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  twin.textContent = text;
  document.body.append(twin);
  const words = wordsOf(twin);
  twin.remove();
  return { words, font: style.font, ink: style.color };
}

const middle = words => {
  const xs = words.map(word => word.x);
  const ys = words.map(word => word.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
};

let leaving = null; // the message on its way out of the box, until its bubble is there
let rising = null;

class Rise extends Mover {
  constructor(from, bubble) {
    super();
    Object.assign(this, from, { bubble });
    this.p = this.spring(0, 0.92, 1, 0.0006).to(1);
    this.cut = this.spring(0, 0.34, 1, 0.002);
    this.tint = this.spring(0, 0.5, 1, 0.003);
    this.show = this.spring(1, 0.16, 1, 0.01);
    this.fills = [rgba(getComputedStyle(this.form).backgroundColor), rgba(getComputedStyle(bubble).backgroundColor)];
    this.inks = [this.ink, getComputedStyle(bubble).color];
    this.dark = document.documentElement.dataset.theme === 'dark';
    this.round = parseFloat(getComputedStyle(this.form).borderTopLeftRadius) || 0;
    this.glassy = liquid.begin();
    this.layer = new Layer(overlay(''));
    const box = bubble.getBoundingClientRect();
    this.to = wordsOf(bubble.querySelector('.cordia-tutor-text') || bubble).map(word => ({ ...word, x: word.x - box.left, y: word.y - box.top }));
    if (this.to.length !== this.words.length) this.words = this.to.map((word, i) => ({ ...(this.words[Math.min(i, this.words.length - 1)]), text: word.text }));
    this.type = getComputedStyle(bubble.querySelector('.cordia-tutor-text') || bubble).font;
    this.scale = (parseFloat(this.font.match(/([\d.]+)px/)?.[1]) || 1) / (parseFloat(this.type.match(/([\d.]+)px/)?.[1]) || 1); // the box may write larger than the chat
    const [now, then] = [middle(this.words), middle(this.to)];
    // Where the bubble's own middle is when its words lie exactly over those in the box.
    this.heart = { x: now.x + (box.width / 2 - then.x) * this.scale, y: now.y + (box.height / 2 - then.y) * this.scale };
    this.same = this.to.every((word, i) => Math.hypot((word.x - box.width / 2) * this.scale - this.words[i].x + this.heart.x, (word.y - box.height / 2) * this.scale - this.words[i].y + this.heart.y) < 5); // no line breaks elsewhere
    this.room = Math.max(4, 2 * (this.heart.y - this.form.getBoundingClientRect().top - 16)); // as tall as a bubble in the box can be unseen
    bubble.dataset.rising = '';
    this.form.dataset.sending = '';
    this.quick = () => this.p.tune(0.45, 1); // the student is typing the next one already
    this.form.addEventListener('input', this.quick);
    this.wake();
  }

  // Where the bubble's middle is, p from 0 in the box to 1 in the chat: across first, then up, as one curve.
  place(p, box) {
    const across = smooth(0, 0.42, p);
    const up = clamp((p - 0.16) / 0.84, 0, 1);
    const rise = (up * up * (3 - 2 * up) * 0.55 + up * 0.45) * (0.4 + 0.6 * smooth(0, 0.2, up));
    return { across, x: mix(this.heart.x, box.left + box.width / 2, across), y: mix(this.heart.y, box.top + box.height / 2, rise) };
  }

  step() {
    if (!this.bubble.isConnected || !this.form.isConnected) { this.finish(); return; }
    if (this.free) this.cut.to(1);
    this.tint.to(this.free ? 1 : 0);
    if (this.p.x > 0.9 && this.left < 0.8 && this.cut.x > 0.98 && !this.landed) { this.landed = true; this.bubble.dataset.rising = 'landed'; this.after(130, () => this.show.to(0)); }
  }

  draw() {
    if (this.over) return;
    const box = this.bubble.getBoundingClientRect();
    const form = this.form.getBoundingClientRect();
    const { top } = form;
    const p = clamp(this.p.x, 0, 1);
    const at = this.place(p, box);
    const high = mix(Math.min(this.room, box.height), box.height, smooth(0.08, 0.42, p));
    const gap = top - at.y - high / 2;
    this.left = Math.hypot(at.x - box.left - box.width / 2, at.y - box.top - box.height / 2);
    this.free ||= gap > TIGHT;
    if (gap > -10) delete this.form.dataset.sending;
    const area = { x: Math.floor(Math.min(form.left, box.left)) - 26, y: Math.floor(Math.min(box.top, top)) - 26, w: 0, h: 0 };
    area.w = Math.ceil(Math.max(form.right, box.right)) + 26 - area.x;
    area.h = Math.ceil(form.bottom) - area.y;
    const show = clamp(this.show.x, 0, 1);
    const out = at.y - high / 2 < top + 8;
    const shapes = [{ x: form.left + form.width / 2, y: top + form.height / 2, w: form.width, h: form.height, r: this.round }];
    if (out) { // the bubble, and the neck that still holds it
      const k = clamp(this.cut.x, 0, 1);
      const tint = clamp(this.tint.x, 0, 1);
      const v = clamp(this.p.v * 3, 0, 5);
      const thin = clamp((gap + 22) / (TIGHT + 22), 0, 1);
      const half = mix(box.width / 2 - 18, 5, 1 - (1 - thin) ** 2.2);
      const from = at.y + high / 2 - 8;
      const to = top + 14;
      shapes.push({ x: at.x, y: at.y, w: box.width - v, h: high + v, r: 20, k: mix(12, 0.01, smooth(0.6, 1, k)), tint });
      if (gap > -20 && k < 0.98) {
        const mid = (from + to) / 2;
        const upper = mix(mid + 1, from - 4, k);
        const lower = mix(mid - 1, to + 6, k);
        const w = half * 2 * (1 - k * 0.55);
        shapes.push({ x: at.x, y: (from + upper) / 2, w, h: Math.max(0.3, upper - from + 2), r: 5, k: 24, tint }, { x: at.x, y: (to + lower) / 2, w, h: Math.max(0.3, to - lower + 2), r: 5, k: 24 });
      }
    }
    if (this.glassy) liquid.draw({ area, shapes, hole: { ...shapes[0] }, glass: this.fills[0], film: this.fills[1], dark: this.dark, calm: smooth(0.75, 1, p), show, cast: [6, 20, 0.15], under: this.layer.canvas });
    this.layer.size(area.w, area.h);
    this.layer.canvas.style.transform = `translate(${area.x}px, ${area.y}px)`;
    const x = this.layer.wipe();
    x.translate(-area.x, -area.y);
    if (!this.glassy && out) { // no necks without WebGL, but the same way out of the box
      x.save();
      x.beginPath();
      x.rect(area.x, area.y, area.w, top - area.y);
      x.clip();
      const [r, g, b, a] = this.fills[1];
      x.globalAlpha = show;
      x.fillStyle = `rgba(${r * 255},${g * 255},${b * 255},${a})`;
      round(x, at.x - box.width / 2, at.y - high / 2, box.width, high, 20);
      x.fill();
      x.restore();
    }
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    // With its lines broken elsewhere in the bubble, one setting of the words gives way to the other as they glide.
    const [old, set] = this.same ? [0, 1] : [1 - smooth(0.2, 0.5, at.across), smooth(0.5, 0.9, at.across)];
    const size = mix(this.scale, 1, at.across);
    const words = (ink, alpha) => {
      x.fillStyle = ink;
      [[this.words, this.heart.x, this.heart.y, old, this.font, size / this.scale], [this.to, box.width / 2, box.height / 2, set, this.type, size]].forEach(([list, cx, cy, share, font, by]) => {
        if (share * alpha <= 0) return;
        x.globalAlpha = share * alpha * show;
        x.save();
        x.translate(at.x, at.y + 0.5);
        x.scale(by, by);
        x.font = font;
        list.forEach(word => x.fillText(word.text, word.x - cx, word.y - cy));
        x.restore();
      });
    };
    const turned = this.inks[0] === this.inks[1] ? 0 : clamp(this.tint.x, 0, 1);
    words(this.inks[0], 1 - turned);
    words(this.inks[1], turned);
  }

  rest() { this.finish(); }

  // The bubble in the page, as it always was.
  finish() {
    if (this.over) return;
    this.over = true;
    this.stop();
    this.layer.canvas.remove();
    liquid.end();
    delete this.bubble.dataset.rising;
    delete this.form.dataset.sending;
    this.form.removeEventListener('input', this.quick);
    if (rising === this) rising = null;
  }
}

// The 988 reply is on its way: whatever is still moving is in its place now.
onCrisisShown(() => { leaving = null; rising?.finish(); });

export function leave(form, field, words) {
  leaving = null;
  if (!form || !field || still() || !mayRise(words)) return;
  rising?.finish();
  leaving = { form, ...wordsIn(field, words), said: words, at: performance.now() };
}

export function arrive(bubble, words) {
  const from = leaving;
  leaving = null;
  if (!bubble || !from?.words.length || from.said !== words || performance.now() - from.at > 400) return;
  if (!from.form.isConnected || bubble.getBoundingClientRect().height > 140) return;
  rising = new Rise(from, bubble);
  rising.draw();
}
