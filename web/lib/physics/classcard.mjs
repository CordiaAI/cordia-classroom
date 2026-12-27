import { Mover, clamp, guard, mix, smooth, still } from './engine.mjs';

// A class card opens into its page, and the page draws back into its card. The card's own glass is pulled out to the
// edges of the page and moves its neighbours aside; the big icon rolls up into the header's cover, the name grows into
// the heading, the two small icons open into study tools, and the count goes to the tab that lists what it counted.
// The page is opened by its ordinary link and never waited for or held up: the pieces head for where the header will be,
// and once the page is there they and the page's own parts finish the way together. Nothing here can be clicked.
const HEAD = 72; // px: a class name's distance from its cover
const PATIENCE = 1100; // ms the open glass waits for a slow page before it clears off
const RECENT = 1600; // ms after leaving a class that Library still counts as going back

let moving = null;
let left = null; // the class page that was just left: { id, at, seats }

const box = node => { const at = node.getBoundingClientRect(); return { x: at.left, y: at.top, w: at.width, h: at.height, cx: at.left + at.width / 2, cy: at.top + at.height / 2 }; };
const make = (tag, css, parent) => { const node = document.createElement(tag); node.style.cssText = css; parent?.append(node); return node; };
const size = node => parseFloat(getComputedStyle(node).fontSize);
const fresh = node => { const copy = node.cloneNode(true); for (const each of [copy, ...copy.querySelectorAll('*')]) for (const name of ['id', 'data-agent-target', 'href', 'aria-expanded']) each.removeAttribute(name); return copy; };
const plain = nodes => { for (const node of nodes) for (const name of ['transform', 'transform-origin', 'opacity', 'visibility', 'transition']) node?.style.removeProperty(name); };

// A page's styles leave with it, and the cards outlive theirs by a moment.
function cardStyles() {
  let text = '';
  for (const sheet of document.styleSheets) {
    try { for (const rule of sheet.cssRules) if (/\.(cc|ca)(-|[\s,{:.])/.test(rule.cssText)) text += rule.cssText; } catch { /* another site's sheet */ }
  }
  return text;
}

// The page's own way in stands aside for good: put back afterwards, it would play then.
const calm = node => { for (let at = node; at && at !== document.body; at = at.parentElement) if (at.matches('.c-reveal, .workspace-route')) at.style.animation = 'none'; };

// Words lifted off the page as they look there.
function words(node, parent) {
  const look = getComputedStyle(node);
  const at = box(node);
  const copy = make('span', `position:absolute;left:0;top:0;width:${Math.ceil(at.w) + 1}px;transform-origin:0 0;color:${look.color};font:${look.font};letter-spacing:${look.letterSpacing};background:${look.background};border-radius:${look.borderRadius};padding:${look.padding};box-sizing:border-box;${node.matches('.cc-title') ? '' : `height:${at.h}px;display:flex;align-items:center;white-space:nowrap`}`, parent);
  copy.textContent = node.textContent;
  return copy;
}

class ClassOpen extends Mover {
  constructor(id, card) {
    super();
    this.id = id;
    this.card = card;
    this.grid = card.parentElement;
    this.main = document.getElementById('classroom-main');
    const at = box(this.main);
    const bar = document.querySelector('.c-topbar');
    const roof = bar?.offsetHeight ? Math.max(0, box(bar).y + bar.offsetHeight / 2) : 0; // the glass goes behind a phone's top bar
    this.view = { x: at.x, y: roof, w: at.w, h: window.innerHeight - roof };
    this.host = make('div', `position:fixed;left:${this.view.x}px;top:${this.view.y}px;width:${this.view.w}px;height:${this.view.h}px;z-index:20;overflow:hidden;pointer-events:none`, document.body);
    this.host.className = 'cc-opening';
    this.host.setAttribute('aria-hidden', 'true');
    this.host.inert = true;
    const S = (x, response = 0.46, damping = 0.76, eps) => this.spring(x, response, damping, eps);
    this.glass = S(1, 0.42, 1, 0.004);
    this.seen = S(1, 0.3, 1, 0.004);
    this.spin = S(0, 0.6, 0.72, 0.05);
    this.disc = { x: S(0, 0.5, 0.8), y: S(0, 0.5, 0.8), s: S(0, 0.5, 0.7), k: S(0, 0.5, 1, 0.004) };
    this.name = { x: S(0, 0.3, 0.84), y: S(0, 0.52, 0.84), k: S(1, 0.46, 0.84, 0.002) };
    this.code = { x: S(0, 0.32, 0.84), y: S(0, 0.5, 0.84), k: S(1, 0.46, 0.84, 0.002) };
    this.count = { x: S(0, 0.44, 0.86), y: S(0, 0.52, 0.86), k: S(1, 0.4, 1, 0.004) };
    this.small = [0, 1].map(() => ({ x: S(0, 0.48, 0.78), y: S(0, 0.48, 0.78), k: S(0, 0.5, 1, 0.004) }));
    this.edge = { L: S(0), T: S(0), R: S(0), B: S(0) };
    this.near = [];
    this.parts = []; // the page's own, once it is there
  }
  off(at) { return { ...at, x: at.x - this.view.x, y: at.y - this.view.y, cx: at.cx - this.view.x, cy: at.cy - this.view.y }; }
  // The card as it is: where every piece sits in it.
  read(card) {
    const find = what => card.querySelector(what);
    const seat = what => { const node = find(what); return node ? this.off(box(node)) : null; };
    const cover = seat('.cc-cover');
    return { card: this.off(box(card)), big: seat('.ca-i1'), disc: cover.h * 0.62, cx: cover.cx, cy: cover.y + cover.h * 0.52, icons: [seat('.ca-i2'), seat('.ca-i3')], code: seat('.cc-code'), name: seat('.cc-title'), count: seat('.cc-count:not(.is-empty)') };
  }
  // The pieces, drawn from the card itself.
  build(card) {
    this.was = this.read(card);
    const tint = card.style.getPropertyValue('--cc-tint');
    const tone = tint.match(/\d+/)?.[0] || 1;
    const ink = `var(--cover-ink-${tone})`;
    make('style', '', this.host).textContent = cardStyles();
    this.crowd = make('div', 'position:absolute;inset:0', this.host);
    this.pane = make('div', `position:absolute;left:0;top:0;--cc-tint:${tint}`, this.host);
    this.pane.className = 'c-card cc-card';
    const discs = make('div', `position:absolute;left:0;top:0;color:${ink}`, this.host);
    this.soft = make('i', `position:absolute;inset:0;border-radius:50%;background:color-mix(in srgb, ${ink} 12%, transparent)`, discs);
    this.tile = make('i', `position:absolute;inset:0;background:var(--cover-${tone});box-shadow:var(--glass-inner-shadow)`, discs);
    this.pip = make('i', 'position:absolute;left:50%;top:50%;width:38px;height:38px;margin:-19px', discs);
    const icon = what => { const svg = card.querySelector(`${what} svg`)?.cloneNode(true); if (svg) svg.style.cssText = 'display:block;width:100%;height:100%'; return svg; };
    this.pip.append(icon('.ca-i1') || '');
    this.discs = discs;
    this.icons = ['.ca-i2', '.ca-i3'].map((what, i) => { const seat = this.was.icons[i]; if (!seat) return null; const node = make('i', `position:absolute;left:0;top:0;width:${seat.w}px;height:${seat.h}px;color:${ink}`, this.host); node.append(icon(what)); return node; });
    this.said = ['.cc-count:not(.is-empty)', '.cc-code', '.cc-title'].map(what => { const node = card.querySelector(what); return node && words(node, this.host); });
    this.type = size(card.querySelector('.cc-title'));
    this.typed = card.querySelector('.cc-code') ? size(card.querySelector('.cc-code')) : 13;
  }
  neighbours(card, copies) {
    const mine = this.was.card;
    for (const node of this.grid.children) {
      if (node === card || !node.matches('.cc-card')) continue;
      const at = this.off(box(node));
      if (at.y > this.view.h || at.y + at.h < 0) continue;
      let body = node;
      if (copies) { body = fresh(node); body.style.cssText += `;position:absolute;left:0;top:0;margin:0;width:${at.w}px;height:${at.h}px`; this.crowd.append(body); }
      const h = Math.abs(at.cx - mine.cx) < 4 ? 0 : Math.sign(at.cx - mine.cx);
      const v = Math.abs(at.cy - mine.cy) < 4 ? 0 : Math.sign(at.cy - mine.cy);
      const spring = (x, eps) => this.spring(x, 0.55, 0.9, eps);
      this.near.push({ body, at, copies, h, v, x: spring(0), y: spring(0), turn: spring(0, 0.02) });
    }
  }
  apart(on) {
    for (const each of this.near) { each.x.to(on ? each.h * (this.view.w * 0.7) : 0); each.y.to(on ? each.v * (this.view.h * 0.6) : 0); each.turn.to(on ? each.h * 4 : 0); }
  }
  // Every piece to its seat in the card, or set down there.
  toCard(seat, set = false) {
    const go = (spring, x) => (set ? spring.set(x) : spring.to(x));
    const { card } = seat;
    go(this.edge.L, card.x); go(this.edge.T, card.y); go(this.edge.R, card.x + card.w); go(this.edge.B, card.y + card.h);
    go(this.disc.x, seat.cx); go(this.disc.y, seat.cy); go(this.disc.s, seat.disc); go(this.disc.k, 0); go(this.spin, 0);
    go(this.name.x, seat.name.x); go(this.name.y, seat.name.y); go(this.name.k, 1);
    if (seat.code) { go(this.code.x, seat.code.x); go(this.code.y, seat.code.y); go(this.code.k, 1); }
    if (seat.count) { go(this.count.x, seat.count.cx); go(this.count.y, seat.count.cy); go(this.count.k, 1); }
    this.small.forEach((each, i) => { const at = seat.icons[i]; if (at) { go(each.x, at.cx); go(each.y, at.cy); } go(each.k, 0); });
  }
  toPage(seat, set = false) {
    const go = (spring, x) => (set ? spring.set(x) : spring.to(x));
    go(this.disc.x, seat.cover.cx); go(this.disc.y, seat.cover.cy); go(this.disc.s, seat.cover.w); go(this.disc.k, 1); go(this.spin, -360);
    go(this.name.x, seat.name.x); go(this.name.y, seat.name.y); go(this.name.k, seat.name.size / this.type);
    if (seat.code) { go(this.code.x, seat.code.x); go(this.code.y, seat.code.y); go(this.code.k, seat.code.size / this.typed); }
    go(this.count.x, seat.count.cx); go(this.count.y, seat.count.cy); go(this.count.k, 0);
    this.small.forEach((each, i) => { const at = seat.tools[i] || seat.count; go(each.x, at.cx); go(each.y, at.cy); go(each.k, 1); });
  }
  // Where a class page's header will be, before there is one to measure.
  guess() {
    const wide = window.innerWidth >= 768;
    const x = (wide ? 16 : 14);
    const y = wide ? 12 : 88 - this.view.y;
    const words = x + (wide ? HEAD : 44);
    return { cover: { cx: x + (wide ? 28 : 18), cy: y + 28, w: wide ? 56 : 40 }, name: { x: words, y, size: wide ? 40 : 28 }, code: { x: words, y: y + 50, size: 13 }, count: { cx: x + 150, cy: wide ? 350 : 250 }, tools: [{ cx: x + 170, cy: wide ? 246 : 180 }, { cx: x + 270, cy: wide ? 246 : 180 }] };
  }
  open(card) {
    this.build(card);
    this.neighbours(card, true);
    this.toCard(this.was, true);
    this.grid.style.visibility = 'hidden';
    this.apart(true);
    const pull = (spring, to) => spring.tune(0.38 + Math.min(0.2, Math.abs(to - spring.x) / 2600), 0.74).to(to); // the near edges arrive first
    pull(this.edge.L, 0); pull(this.edge.R, this.view.w); pull(this.edge.T, 0); pull(this.edge.B, this.view.h);
    this.toPage(this.guess());
    this.patience = this.after(PATIENCE, () => this.clearOff());
    this.draw();
    this.wake();
  }
  // The page is here: the pieces go to its own header, and its parts come out of them.
  land(page) {
    this.cancel(this.patience);
    this.landed = true;
    calm(page);
    const seats = readPage(page, at => this.off(at));
    if (!seats) { this.clearOff(); return; }
    this.toPage(seats);
    const S = (x, response, damping) => this.spring(x, response, damping, 0.004);
    const show = this.show = S(0, 0.26, 1);
    this.after(60, () => { show.to(1); this.glass.to(0); });
    this.real = seats;
    // what the pieces turn into
    seats.toolNodes.forEach((node, i) => {
      const spare = !this.icons[i];
      const t = S(0, 0.46, 0.78);
      const from = this.small[Math.min(i, 1)];
      const to = this.off(box(node));
      this.parts.push({ node, t, draw: () => { const p = t.x; node.style.transform = `translate(${mix(from.x.x - to.cx, 0, clamp(p, 0, 1.2)).toFixed(2)}px, ${mix(from.y.x - to.cy, 0, clamp(p, 0, 1.2)).toFixed(2)}px) scale(${mix(0.35, 1, p).toFixed(4)})`; node.style.opacity = smooth(spare ? 0.3 : 0.1, 0.7, p); } });
      this.after(40 + i * 40, () => t.to(1));
    });
    seats.rest.forEach((node, i) => {
      const t = S(0, 0.56, 0.86);
      this.parts.push({ node, t, draw: () => { node.style.transform = `translateY(${((1 - t.x) * 26).toFixed(2)}px)`; node.style.opacity = smooth(0, 0.8, t.x); } });
      this.after(30 + i * 55, () => t.to(1));
    });
    this.draw();
    this.wake();
  }
  // The page is slow or isn't one we know: the glass goes, and what is there shows.
  clearOff() { this.landed = true; this.glass.to(0); this.seen.to(0); this.wake(); }
  // Library is back: the page that was left draws in to its card.
  close(card, seats) {
    this.build(card);
    this.neighbours(card, false);
    this.closing = true;
    this.real = null;
    for (const [side, x] of [['L', 0], ['T', 0], ['R', this.view.w], ['B', this.view.h]]) this.edge[side].set(x);
    this.toPage(seats, true);
    this.apart(true);
    for (const each of this.near) { each.x.set(each.x.t); each.y.set(each.y.t); each.turn.set(each.turn.t); }
    this.glass.tune(0.24, 1).set(0.1).to(1);
    this.seen.tune(0.2, 1).set(0).to(1);
    card.style.visibility = 'hidden';
    this.toCard(this.was);
    this.apart(false);
    this.draw();
    this.wake();
  }
  draw() {
    const { L, T, R, B } = this.edge;
    const { disc, name, code, count, was } = this;
    const all = clamp(this.seen.x, 0, 1);
    this.pane.style.transform = `translate(${L.x.toFixed(2)}px, ${T.x.toFixed(2)}px)`;
    this.pane.style.width = `${Math.max(0, R.x - L.x).toFixed(2)}px`;
    this.pane.style.height = `${Math.max(0, B.x - T.x).toFixed(2)}px`;
    this.pane.style.opacity = clamp(this.glass.x, 0, 1);
    for (const each of this.near) {
      let x = each.at.x + each.x.x;
      let y = each.at.y + each.y.x;
      // pushed by the glass, never through it
      if (each.v === 0) x = each.h > 0 ? Math.max(x, R.x + each.at.x - was.card.x - was.card.w) : Math.min(x, L.x + each.at.x - was.card.x);
      else y = each.v > 0 ? Math.max(y, B.x + each.at.y - was.card.y - was.card.h) : Math.min(y, T.x + each.at.y - was.card.y);
      if (!each.copies) { x -= each.at.x; y -= each.at.y; }
      each.body.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${each.turn.x.toFixed(2)}deg)`;
    }
    // on the glass, never off its edge: the glass arrives a moment after the words set out
    const inX = (x, by = 14) => Math.max(x, Math.min(L.x + by, x + 400));
    const inY = (y, by = 10) => Math.max(y, Math.min(T.x + by, y + 400));
    const across = clamp((name.k.x - 1) / 1.2, 0, 1); // the name and the code change places on the way: the code steps back
    const shown = this.real ? clamp(this.show.x, 0, 1) : 0; // how far the page's own header has taken over
    const s = Math.max(1, disc.s.x);
    const k = clamp(disc.k.x, 0, 1);
    this.discs.style.width = this.discs.style.height = `${s.toFixed(2)}px`;
    this.discs.style.transform = `translate(${inX(disc.x.x - s / 2).toFixed(2)}px, ${inY(disc.y.x - s / 2).toFixed(2)}px)`;
    this.discs.style.opacity = this.real?.coverNode && !this.real.sameCover ? all * (1 - shown) : all;
    this.soft.style.opacity = 1 - k;
    this.tile.style.opacity = k;
    this.tile.style.borderRadius = `${mix(50, 28.6, k)}%`;
    this.pip.style.transform = `rotate(${this.spin.x.toFixed(2)}deg) scale(${((s * mix(38 / 62, 0.5, k)) / 38).toFixed(4)})`;
    this.icons.forEach((node, i) => {
      if (!node) return;
      const each = this.small[i];
      const seat = was.icons[i];
      node.style.transform = `translate(${inX(each.x.x - seat.w / 2).toFixed(2)}px, ${inY(each.y.x - seat.h / 2).toFixed(2)}px)`;
      node.style.opacity = 0.8 * all * (this.real ? 1 - shown : 1) * (this.closing ? 1 - smooth(0.4, 0.9, each.k.x) : 1);
    });
    const [tally, small, title] = this.said;
    if (tally) { const seat = was.count; const n = clamp(count.k.x, 0, 1.1); tally.style.transform = `translate(${(count.x.x - (seat.w / 2) * n).toFixed(2)}px, ${(count.y.x - (seat.h / 2) * n).toFixed(2)}px) scale(${n.toFixed(4)})`; tally.style.opacity = all * smooth(0, 0.35, n); }
    const put = (node, spot, real, size, step = 1) => {
      const x = inX(spot.x.x);
      const y = inY(spot.y.x);
      if (node) { node.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${spot.k.x.toFixed(4)})`; node.style.opacity = all * step * (real ? 1 - smooth(0.1, 0.7, shown) : 1); }
      if (!real) return;
      const to = real.seat;
      real.node.style.transformOrigin = '0 0';
      real.node.style.transform = `translate(${(x - to.x).toFixed(2)}px, ${(y - to.y).toFixed(2)}px) scale(${((spot.k.x * size) / to.size).toFixed(4)})`;
      real.node.style.opacity = step * smooth(0.3, 0.9, shown);
    };
    put(small, code, this.real?.code && { node: this.real.codeNode, seat: this.real.code }, this.typed, smooth(0.45, 0.95, Math.abs(across * 2 - 1)) * (this.real && !this.real.code ? 1 - shown : 1));
    put(title, name, this.real && { node: this.real.nameNode, seat: this.real.name }, this.type);
    if (this.real?.coverNode) this.real.coverNode.style.opacity = this.real.sameCover ? 0 : shown;
    for (const part of this.parts) part.draw();
  }
  rest() { if (!this.closing && !this.landed) return; this.finish(); }
  broke() { this.finish(); }
  finish() {
    this.stop();
    this.host.remove();
    if (this.grid) plain([this.grid]);
    plain([this.card, ...this.near.filter(each => !each.copies).map(each => each.body), ...this.parts.map(part => part.node)]);
    if (this.real) plain([this.real.coverNode, this.real.nameNode, this.real.codeNode]);
    if (moving === this) moving = null;
  }
}

// A class page's header and what is under it. The parts are marked data-open in the page.
function readPage(page, off = at => at) {
  const find = what => page.querySelector(`[data-open="${what}"]`);
  const name = find('name');
  const cover = find('cover');
  if (!name || !cover) return null;
  const code = find('code');
  const count = find('count') || name;
  const seat = node => off(box(node));
  const toolNodes = [...page.querySelectorAll('[data-open="tools"] > *')];
  return {
    cover: seat(cover), coverNode: cover, sameCover: cover.dataset.cover !== undefined,
    name: { ...seat(name), size: size(name) }, nameNode: name,
    code: code?.textContent ? { ...seat(code), size: size(code) } : null, codeNode: code,
    count: seat(count), tools: toolNodes.map(seat), toolNodes,
    rest: [...page.querySelectorAll('[data-open="rest"]')],
  };
}

const clear = () => { moving?.finish(); moving = null; };
// One of these failed: no glass is left over the page, and the cards show.
const drop = () => { document.querySelectorAll('.cc-opening').forEach(node => node.remove()); clear(); };

// A class card was clicked; its link is opening the page.
export function openClass(card, id) {
  guard(() => {
    clear();
    left = null;
    if (still() || !document.getElementById('classroom-main') || !card.querySelector('.cc-cover')) return;
    moving = new ClassOpen(id, card);
    moving.open(card);
  }, drop);
}
// The class page is drawn. Called before paint; does nothing unless its card was just clicked.
export function landClass(id, page) {
  guard(() => {
    if (!moving || moving.closing) return;
    if (moving.id === id && page) moving.land(page); else clear();
  }, drop);
}
// The class page is going.
export function leaveClass(id, page) {
  guard(() => {
    if (moving && !moving.closing && moving.landed) clear();
    const seats = page?.isConnected && !still() ? readPage(page) : null;
    left = seats && seats.name.y > -40 ? { id, at: Date.now(), seats } : null;
  }, drop);
}
// Library's cards are drawn: if a class was just left, it draws in to its card.
export function closeClass(grid) {
  guard(() => {
    const from = left;
    left = null;
    if (moving && !moving.landed) return;
    if (!from || Date.now() - from.at > RECENT || still()) return;
    const card = [...grid.querySelectorAll('.cc-card')].find(node => node.querySelector(`a[href="/folder/${from.id}"]`));
    if (!card) return;
    clear();
    calm(grid);
    const at = box(card);
    if (at.y > window.innerHeight - 40 || at.y + at.h < 40) return;
    moving = new ClassOpen(from.id, card);
    const { off } = moving;
    const move = seat => (seat ? { ...off.call(moving, { cx: 0, cy: 0, ...seat }), size: seat.size, w: seat.w } : null);
    const { seats } = from;
    moving.close(card, { ...seats, cover: move(seats.cover), name: move(seats.name), code: move(seats.code), count: move(seats.count), tools: seats.tools.map(move) });
  }, drop);
}
