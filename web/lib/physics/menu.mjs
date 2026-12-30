import { Mover, clamp, mix, smooth, still } from './engine.mjs';

// A menu that is its button. The pane starts as the button's own shape and size and runs out to its place, far edges
// last, so it is one piece of glass from the first frame to the last; closing runs it back in and the button takes the
// knock. Under a ⋯ button the three dots leave the button and become the rows' icons, and come back.
//
// The pane is the menu itself. While it moves its size and place are set here and its contents stay where they will be,
// shown as the glass reaches them; at rest nothing is left on it and the stylesheet has it again.
const NEAR = 14; // px: an edge that has no further than this to go only gets a nudge
const TURN_MS = 250; // a second tap this soon is the end of a double tap, not a choice
const ROWS = 9; // rows that arrive one by one; any after them come with the last
const PANE = ['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'overflow', 'transform', 'transform-origin', 'border-radius', 'opacity', 'transition', 'animation'];
const INSIDE = ['width', 'height', 'flex-shrink', 'transform', 'opacity', 'transition', 'animation'];
const PINNED = ['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'overflow', 'transition', 'animation'];
const clear = (node, names) => names.forEach(name => node.style.removeProperty(name));
const pin = (node, name, value) => node.style.setProperty(name, value, 'important');

export const dotsOf = button => button?.querySelector(':scope > .lucide-ellipsis') || null;

export class MenuMorph extends Mover {
  // covers: the menu opens over its button, so the button is hidden while it is open
  constructor(menu, button, { covers = false } = {}) {
    super();
    this.menu = menu;
    this.button = button;
    this.covers = covers;
    this.edge = { l: this.spring(0, 0.36, 0.7), r: this.spring(0, 0.3, 0.5), t: this.spring(0, 0.3, 0.5), b: this.spring(0, 0.42, 0.64) };
    this.pop = this.spring(0, 0.3, 0.34, 0.002);
    this.waits = [];
    this.state = 'closed';
  }
  later(ms, fn) { this.waits.push(this.after(ms, fn)); }
  drop() { this.waits.forEach(wait => this.cancel(wait)); this.waits = []; }
  hideButton(on) { if (this.covers) this.button.style.opacity = on ? '0' : ''; }

  // The finished menu, measured once: its box, which corner it hangs from, and where each row's icon and words are.
  measure() {
    const { menu, button } = this;
    this.release();
    const css = getComputedStyle(menu);
    const box = menu.getBoundingClientRect();
    const from = button.getBoundingClientRect();
    this.full = { l: box.left, r: box.right, t: box.top, b: box.bottom };
    this.home = { l: from.left, r: from.right, t: from.top, b: from.bottom };
    this.round = [Math.min(parseFloat(getComputedStyle(button).borderTopLeftRadius) || 0, from.width / 2, from.height / 2), parseFloat(css.borderTopLeftRadius) || 0];
    this.border = parseFloat(css.borderLeftWidth) || 0;
    this.scroll = menu.scrollTop;
    this.inside = [...menu.children].map(node => ({ node, w: node.offsetWidth, h: node.offsetHeight }));
    const dots = dotsOf(button);
    const at = dots?.getBoundingClientRect();
    const dot = i => ({ x: at.left + (at.width * [5, 12, 19][Math.min(i, 2)]) / 24, y: at.top + at.height / 2 });
    const old = this.rows || [];
    this.rows = this.inside.filter(({ node }) => node.tagName !== 'HR').slice(0, 40).map(({ node }, i) => {
      const icon = node.querySelector(':scope > svg');
      const spot = icon?.getBoundingClientRect();
      const lead = i < ROWS;
      const start = at && icon && lead ? dot(i) : null;
      return {
        node, icon, start, spot: spot && { x: spot.left + spot.width / 2, y: spot.top + spot.height / 2 }, words: [...node.children].filter(child => child !== icon),
        ...(!lead ? null : old[i]?.x ? { x: old[i].x, y: old[i].y, q: old[i].q, w: old[i].w } : { x: this.spring(start?.x ?? 0, 0.34, 0.78), y: this.spring(start?.y ?? 0, 0.44, 0.68), q: this.spring(0, 0.32, 0.6, 0.004), w: this.spring(0, 0.34, 0.8, 0.004) }),
      };
    });
    this.own = PANE.map(name => [name, menu.style.getPropertyValue(name), menu.style.getPropertyPriority(name)]); // sizes the page gave it
    // Which corner stays put when the size changes depends on how the menu was placed (top or bottom, left or right).
    pin(menu, 'min-width', '0'); pin(menu, 'min-height', '0'); pin(menu, 'max-width', 'none'); pin(menu, 'max-height', 'none'); pin(menu, 'transition', 'none'); pin(menu, 'animation', 'none');
    pin(menu, 'width', `${box.width - 20}px`); pin(menu, 'height', `${box.height - 20}px`); pin(menu, 'overflow', 'hidden');
    const probe = menu.getBoundingClientRect();
    this.hangs = { right: Math.abs(probe.right - box.right) < 1, bottom: Math.abs(probe.bottom - box.bottom) < 1 };
    for (const { node, w, h } of this.inside) { pin(node, 'width', `${w}px`); pin(node, 'height', `${h}px`); pin(node, 'flex-shrink', '0'); pin(node, 'transition', 'none'); pin(node, 'animation', 'none'); }
    this.marks = this.rows.map(row => {
      if (!row.start) return null;
      const mark = document.createElement('i');
      mark.className = 'c-menu-dot';
      mark.setAttribute('aria-hidden', 'true');
      menu.append(mark);
      return mark;
    });
  }
  // At rest: nothing of the morph is left on the menu.
  release() {
    if (!this.inside) return;
    const top = this.menu.scrollTop;
    this.marks?.forEach(mark => mark?.remove());
    for (const [name, value, priority] of this.own) {
      if (PINNED.includes(name) && !this.menu.style.getPropertyPriority(name)) continue; // the page has set it again since
      if (value) this.menu.style.setProperty(name, value, priority); else this.menu.style.removeProperty(name);
    }
    for (const { node } of this.inside) clear(node, INSIDE);
    for (const row of this.rows) { if (row.icon) clear(row.icon, INSIDE); row.words.forEach(word => clear(word, INSIDE)); }
    this.menu.scrollTop = Math.max(top, this.scroll || 0);
    this.inside = null;
  }

  // While the glass is still over its button, a second tap on the button lands on the glass, or between the two. It is meant
  // for the button. (A menu that covers its button for good sees to this itself, in Menu.js.)
  guard() {
    this.unguard?.();
    if (this.covers) return;
    const turn = event => {
      if (event.target.closest?.('.crisis-card-host')) return; // a 988 reply on top of it: that tap is for its links
      const { left, right, top, bottom } = this.button.getBoundingClientRect(); // where it is by now: the page may have scrolled
      if (!event.detail || event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom || this.button.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      // Passed on as the press it was: button.click() reads as the keyboard's, and that closes with no motion.
      this.button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: event.detail, clientX: event.clientX, clientY: event.clientY }));
    };
    const wait = setTimeout(() => this.unguard?.(), TURN_MS);
    this.unguard = () => { clearTimeout(wait); window.removeEventListener('click', turn, true); this.unguard = null; };
    window.addEventListener('click', turn, true);
  }

  open(instant) {
    const again = this.state === 'closing'; // turned round halfway: carry on from here
    this.drop();
    this.state = 'open';
    this.hideButton(true);
    if (instant || still()) { this.release(); this.stop(); return; }
    this.guard();
    if (!again) {
      this.measure();
      for (const key of ['l', 'r', 't', 'b']) this.edge[key].set(this.home[key]);
      for (const row of this.rows) if (row.x) { row.x.set(row.start?.x ?? row.spot?.x ?? 0); row.y.set(row.start?.y ?? row.spot?.y ?? 0); row.q.set(0); row.w.set(0); }
      this.pop.set(0);
    }
    const { full, home, edge } = this;
    const tall = clamp((full.b - full.t - 192) / 200, 0, 1); // a long menu would overshoot further, so it is held tighter
    for (const [key, out] of [['l', -1], ['r', 1], ['t', -1], ['b', 1]]) {
      const spring = edge[key];
      const upright = key === 't' || key === 'b';
      const way = (full[key] - home[key]) * out; // how far it has to go outward
      if (Math.abs(way) < NEAR) spring.tune(0.3, 0.5).to(full[key]).kick(again ? 0 : out * (upright ? 110 : 150));
      else if (way < 0) spring.tune(0.44, 0.8).to(full[key]); // the edge it leaves the button with, dragging behind
      else if (!upright) spring.tune(0.36, mix(0.7, 0.8, tall)).to(full[key]);
      else { spring.tune(0.3, 0.8); this.later(again ? 0 : 40, () => spring.tune(0.44, mix(0.62, 0.84, tall)).to(full[key])); }
    }
    this.rows.forEach((row, i) => {
      if (!row.x) return;
      const n = Math.min(i, 6);
      if (row.start) { row.x.tune(0.36, 0.78); row.y.tune(0.46, 0.66); this.later(15 + n * 22, () => { row.x.to(row.spot.x); row.y.to(row.spot.y); }); }
      this.later(90 + n * 34, () => row.q.tune(0.34, 0.55).to(1));
      this.later(105 + n * 34, () => row.w.tune(0.34, 0.8).to(1));
    });
    this.wake();
    this.draw();
  }
  close(done, instant) {
    this.unguard?.();
    this.done = done;
    if (this.state === 'closing') return;
    this.drop();
    if (instant || still() || !this.menu.isConnected || !this.button.isConnected) { this.stop(); this.release(); this.state = 'closed'; this.hideButton(false); done(); return; }
    if (!this.inside) {
      this.measure();
      for (const key of ['l', 'r', 't', 'b']) this.edge[key].set(this.full[key]);
      for (const row of this.rows) if (row.x) { row.x.set(row.spot?.x ?? 0); row.y.set(row.spot?.y ?? 0); row.q.set(1); row.w.set(1); }
    }
    this.state = 'closing';
    this.since = this.time;
    const { home, edge } = this;
    edge.t.tune(0.3, 0.86).to(home.t); edge.b.tune(0.3, 0.86).to(home.b);
    this.later(30, () => { edge.l.tune(0.3, 0.84).to(home.l); edge.r.tune(0.3, 0.84).to(home.r); });
    for (const row of this.rows) {
      if (!row.x) continue;
      row.q.tune(0.16, 0.95).to(0); row.w.tune(0.14, 1).to(0);
      if (row.start) { row.x.tune(0.29, 0.86).to(row.start.x); row.y.tune(0.27, 0.86).to(row.start.y); }
    }
    this.wake();
  }
  // Something else moved the menu (a scroll, new rows): show it finished, now.
  settle() {
    if (this.state !== 'open') return;
    this.drop();
    this.stop();
    this.release();
  }
  gone() {
    this.drop();
    this.state = 'closed';
    this.hideButton(false);
    this.pop.tune(0.3, 0.34).to(0).kick(3.2);
    const { done } = this;
    this.done = null;
    done?.(); // React takes it off the page a moment later; opened again before that, measure() clears what is pinned on it
  }

  limit() {
    if (!this.inside) return;
    const { l, r, t, b } = this.edge;
    const least = Math.min(38, this.home.b - this.home.t);
    if (b.x - t.x < least) { const half = (b.x + t.x) / 2; t.x = half - least / 2; b.x = half + least / 2; if (b.v < t.v) b.v = t.v; }
    if (r.x - l.x < 34) { const half = (l.x + r.x) / 2; l.x = half - 17; r.x = half + 17; if (r.v < l.v) r.v = l.v; }
  }
  draw() {
    this.button.style.scale = Math.abs(this.pop.x) > 0.001 ? 1 + this.pop.x : '';
    if (!this.inside || this.state === 'closed') return;
    const { menu, full, home, hangs } = this;
    const [l, r, t, b] = ['l', 'r', 't', 'b'].map(key => this.edge[key].x);
    const grown = clamp(Math.max((r - l - (home.r - home.l)) / Math.max(1, full.r - full.l - (home.r - home.l)), (b - t - (home.b - home.t)) / Math.max(1, full.b - full.t - (home.b - home.t))), 0, 1);
    if (this.state === 'closing') {
      const far = Math.max(Math.abs(l - home.l), Math.abs(r - home.r), Math.abs(t - home.t), Math.abs(b - home.b));
      if (far < 1 || this.time - this.since > 0.5) { this.gone(); return; }
    }
    pin(menu, 'width', `${r - l}px`); pin(menu, 'height', `${b - t}px`);
    pin(menu, 'border-radius', `${Math.min(mix(this.round[0], this.round[1], smooth(0, 0.5, grown)), (r - l) / 2, (b - t) / 2)}px`);
    menu.style.transform = `translate(${hangs.right ? r - full.r : l - full.l}px, ${hangs.bottom ? b - full.b : t - full.t}px)`;
    // A button that keeps its own face (words, a picture) hands over to the glass and takes it back; ⋯ is the glass.
    menu.style.opacity = this.covers ? 1 : smooth(0, 0.12, grown);
    const dx = full.l - l;
    const dy = full.t - t;
    for (const { node } of this.inside) node.style.transform = `translate(${dx}px, ${dy}px)`;
    const last = this.rows.findLast(row => row.w);
    this.rows.forEach((row, i) => {
      const q = (row.q || last.q).x;
      const w = (row.w || last.w).x;
      const mark = this.marks[i];
      if (row.icon) {
        row.icon.style.transform = `${mark ? `translate(${row.x.x - row.spot.x}px, ${row.y.x - row.spot.y}px) ` : ''}scale(${Math.max(0.1, q)}) rotate(${(1 - q) * -50}deg)`;
        row.icon.style.opacity = clamp(q * 2.5 - 0.3, 0, 1);
      }
      if (mark) {
        const full01 = clamp(q, 0, 1);
        mark.style.transform = `translate(${row.x.x - l - this.border}px, ${row.y.x - t - this.border}px) scale(${Math.max(0, 1 + 0.5 * Math.sin(Math.PI * full01) - full01)})`;
      }
      for (const word of row.words) { word.style.transform = `translateX(${(1 - w) * 22}px)`; word.style.opacity = clamp(w, 0, 1); }
      if (!row.words.length && !row.icon) row.node.style.opacity = clamp(w, 0, 1);
    });
  }
  rest() { if (this.state === 'open') this.release(); this.button.style.scale = ''; }
  end() { this.unguard?.(); this.drop(); this.stop(); this.hideButton(false); this.button.style.scale = ''; }
}
