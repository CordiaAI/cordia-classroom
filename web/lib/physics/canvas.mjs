// What the drawn motions share: a sharp canvas in the page's own pixels, the app's colours as they are now, a frosted
// card, and a sheet of paper that bends. The springs and the clock are engine.mjs.
import { clamp } from './engine.mjs';

const token = (style, name, fallback) => style.getPropertyValue(name).trim() || fallback;

// The theme's colours for something drawn: ink and accent are the student's own (Make it yours), the paper is the
// dense glass of the theme they are in. Read when a motion starts, not on every frame.
export function colours() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const dark = root.dataset.theme === 'dark';
  return {
    dark,
    ink: token(style, '--ink', 'CanvasText'),
    soft: token(style, '--muted-strong', 'CanvasText'),
    faint: token(style, '--sheet-line', 'transparent'),
    accent: solid(token(style, '--olive-ink', 'CanvasText')),
    top: token(style, '--sheet-top', 'Canvas'),
    low: token(style, '--sheet-low', 'Canvas'),
    back: token(style, '--sheet-back', 'Canvas'),
    edge: token(style, '--sheet-edge', 'transparent'),
    drop: token(style, '--drop-base', 'Canvas'),
    shine: token(style, '--shine-rgb', '255, 255, 255'),
    globe: Object.fromEntries(['lit', 'mid', 'rim', 'ring', 'tag'].map(name => [name, token(style, `--globe-${name}`, 'transparent')])),
    shade: dark ? '0,0,0' : '34,48,30',
    sans: token(style, '--font-sans', 'system-ui, sans-serif'),
    display: token(style, '--font-display', 'Georgia, serif'),
  };
}

// Any colour the browser understands (a mix() of tokens too), as 'r,g,b'; a see-through one as it looks on `under`.
let probe = null;
export function solid(colour, under = 'transparent') {
  probe ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = under;
  probe.fillRect(0, 0, 1, 1);
  probe.fillStyle = colour;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return `${r},${g},${b}`;
}

const sharpness = () => Math.min(2, window.devicePixelRatio || 1);

// A canvas w by h page pixels, with `out` more on every side so nothing is cut off at its edge.
export class Layer {
  constructor(canvas, out = 0) {
    this.canvas = canvas; this.out = out; this.x = canvas.getContext('2d'); this.w = 0; this.h = 0;
    if (!this.x) { if (canvas.classList.contains('motion-overlay')) canvas.remove(); throw new Error('No canvas to draw on'); } // Safari, out of canvas memory
  }
  size(w, h) {
    const k = sharpness();
    if (w === this.w && h === this.h && k === this.k) return;
    Object.assign(this, { w, h, k });
    this.canvas.width = Math.round((w + this.out * 2) * k);
    this.canvas.height = Math.round((h + this.out * 2) * k);
    Object.assign(this.canvas.style, { width: `${w + this.out * 2}px`, height: `${h + this.out * 2}px` });
  }
  wipe() {
    const { x, k, out } = this;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, this.canvas.width, this.canvas.height);
    x.setTransform(k, 0, 0, k, out * k, out * k);
    return x;
  }
}

// A canvas over the page for something that leaves its own place: nothing on it can be pressed or read out.
export function overlay(name) {
  const canvas = document.createElement('canvas');
  canvas.className = `motion-overlay ${name}`;
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  return canvas;
}

// A small picture drawn once, for something that is then bent, sliced or moved.
export function picture(w, h, paint) {
  const canvas = document.createElement('canvas');
  const k = sharpness();
  canvas.width = Math.ceil(w * k);
  canvas.height = Math.ceil(h * k);
  const x = canvas.getContext('2d');
  x.scale(k, k);
  paint(x);
  return { canvas, k, w, h };
}

export function round(x, left, top, w, h, r) { x.beginPath(); x.roundRect(left, top, w, h, Math.max(0, Math.min(r, w / 2, h / 2))); }

// up: 0 lies on the page, 1 is held well above it
export function shadow(x, c, up, strength = 0.2) {
  const k = x.getTransform().a;
  x.shadowColor = `rgba(${c.shade},${(c.dark ? strength * 2 : strength).toFixed(3)})`;
  x.shadowBlur = (6 + up * 26) * k;
  x.shadowOffsetY = (2 + up * 15) * k;
}
export function noShadow(x) { x.shadowColor = 'transparent'; x.shadowBlur = 0; x.shadowOffsetY = 0; }

export function card(x, c, left, top, w, h, r, { up = 0, strength = 0.18, from = c.top, to = c.low } = {}) {
  const fill = x.createLinearGradient(0, top, 0, top + h);
  fill.addColorStop(0, from);
  fill.addColorStop(1, to);
  x.save();
  if (strength) shadow(x, c, up, strength);
  x.fillStyle = fill;
  round(x, left, top, w, h, r);
  x.fill();
  noShadow(x);
  x.strokeStyle = c.edge;
  x.lineWidth = 0.75;
  x.stroke();
  x.restore();
}

export function wrapWords(x, text, width, most = Infinity) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && x.measureText(next).width > width) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > most) { lines.length = most; lines[most - 1] = `${lines[most - 1].replace(/[\s,.;:]+$/, '')}…`; }
  return lines.map(each => {
    if (x.measureText(each).width <= width) return each;
    let cut = each.replace(/…$/, '');
    while (cut.length > 1 && x.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
    return `${cut}…`;
  });
}

// A sheet bent along its length: at(s) says where each point along it is, s from 0 to 1. Drawn in n slices.
export function bent(x, face, at, n) {
  let a = at(0);
  const step = face.w / n;
  for (let i = 0; i < n; i += 1) {
    const b = at((i + 1) / n);
    const extra = Math.min(0.7, step * 0.5);
    x.save();
    x.transform((b.x - a.x) / step, (b.y - a.y) / step, 0, 1, a.x, a.y);
    const from = i * step * face.k;
    x.drawImage(face.canvas, from, 0, Math.min((step + extra) * face.k, face.canvas.width - from), face.canvas.height, 0, 0, step + extra, face.h);
    x.restore();
    a = b;
  }
}

export const inView = (box, room = 0) => box.width > 0 && box.bottom > room && box.top < window.innerHeight - room && clamp(box.left, 0, window.innerWidth) < Math.min(box.right, window.innerWidth);

// A picture of something on the page, made of a copy of it: it can't be found, focused or read out. scope: the class
// names its own styles need around it.
export function copyOf(node, scope, { w = node.offsetWidth, h = node.offsetHeight } = {}) {
  const copy = node.cloneNode(true);
  for (const each of [copy, ...copy.querySelectorAll('*')]) for (const name of ['id', 'data-agent-target', 'data-row', 'name', 'draggable']) each.removeAttribute(name);
  copy.style.cssText = `width:${w}px;height:${h}px;margin:0;box-sizing:border-box;background:none;box-shadow:none`;
  const host = document.createElement('div');
  host.className = 'motion-copy';
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  host.innerHTML = `<div class="${scope}" style="display:contents !important"></div>`;
  host.firstChild.append(copy);
  return host;
}
