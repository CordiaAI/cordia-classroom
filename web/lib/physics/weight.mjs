import { Mover, guard, smooth, still } from './engine.mjs';

// The week has weight. On the Board every day hangs from one rail, lower the more study it holds; study time that is
// found flies in from where it waited and lands with its hours, and a day it is taken from springs back up. In the
// Agenda, a list, each row only drops into its place and its day gives a little. A day at rest is plain CSS (--sag), so nothing here is needed to read it.
//
//   the page marks a day with data-weigh="<day>", study time with data-lands="<key>" (data-item: what it is for), and
//   where study time comes from with data-from="<item>", or data-from="" for the button that finds it
const GAP = 105; // ms between landings
const AIR = 230; // ms before one is down

export class Weight extends Mover {
  constructor(root, { sag = 0 } = {}) { super(); this.root = root; this.per = sag; this.days = new Map(); this.moving = new Map(); }
  day(node) {
    const id = node.dataset.weigh;
    let day = this.days.get(id);
    if (!day) { day = { sag: this.spring(0, 0.62, 0.3, 0.02), tilt: this.spring(0, 0.5, 0.32, 0.01) }; day.sag.set(this.load(node)); this.days.set(id, day); }
    day.node = node;
    return day;
  }
  load(node) { return Math.min(8, Number(node.dataset.hours) || 0) * this.per; }
  // Where everything is now, as the page has laid it out.
  read() {
    const home = this.root.getBoundingClientRect();
    const seat = node => { const box = node.getBoundingClientRect(); return { x: box.left - home.left, y: box.top - home.top, w: box.width, h: box.height }; };
    const blocks = new Map();
    for (const node of this.root.querySelectorAll('[data-weigh]')) {
      const top = seat(node).y;
      for (const each of node.querySelectorAll('[data-lands]')) { const at = seat(each); blocks.set(each.dataset.lands, { ...at, inner: at.y - top, day: node.dataset.weigh, node: each, item: each.dataset.item }); }
    }
    const from = new Map([...this.root.querySelectorAll('[data-from]')].map(node => [node.dataset.from, seat(node)]));
    return { blocks, from };
  }
  // Called after every change to the week, before it is painted. scope: which week it is; another one just appears.
  settle(scope) { guard(() => this.weigh(scope), () => this.broke()); }
  weigh(scope) {
    for (const { node } of this.moving.values()) node.style.transform = '';
    for (const { node } of this.days.values()) node.style.transform = '';
    const before = this.last;
    const now = this.read();
    this.last = now;
    const days = [...this.root.querySelectorAll('[data-weigh]')].map(node => this.day(node));
    if (!before || this.scope !== scope || still()) {
      this.scope = scope;
      this.timers = [];
      this.rest();
      this.moving.clear();
      for (const day of days) { day.sag.set(this.load(day.node)); day.tilt.set(0); }
      return;
    }
    const landing = [];
    for (const [key, at] of now.blocks) {
      const was = before.blocks.get(key);
      if (was?.day === at.day) { if (Math.abs(was.inner - at.inner) > 1) { const one = this.one(key, at); one.y.x += was.inner - at.inner; one.y.to(0); } else if (this.moving.has(key)) this.moving.get(key).node = at.node; continue; }
      if (!was && at.node.dataset.still !== undefined) continue; // finished work shown again: nothing landed
      const dropped = this.dropped === at.item;
      const from = !this.per ? { ...at, y: at.y - 34 } : was || (dropped ? { ...at, y: at.y - 22 } : before.from.get(at.item) || before.from.get('') || { ...at, y: at.y - 60 });
      landing.push({ key, at, from, dropped });
    }
    this.dropped = null;
    for (const [key, one] of this.moving) if (!now.blocks.has(key)) this.moving.delete(key);
    const heavier = new Set(landing.map(({ at }) => at.day));
    for (const [id, day] of this.days) if (!heavier.has(id) && day.node.isConnected) { const load = this.load(day.node); if (load < day.sag.t) day.sag.kick(-140); day.sag.to(load); }
    landing.forEach(({ key, at, from, dropped }, i) => {
      const one = this.one(key, at);
      const side = i % 2 ? 1 : -1;
      one.hidden = !dropped;
      one.start = { x: from.x + from.w / 2 - at.x - at.w / 2, y: from.y + from.h / 2 - at.y - at.h / 2 };
      one.x.set(one.start.x).to(0);
      one.y.set(one.start.y).to(0);
      one.wait = true;
      const quiet = dropped || !this.per;
      this.after(dropped ? 0 : i * GAP, () => { one.wait = false; one.hidden = false; one.since = this.time; if (!quiet) { one.y.kick(-330); one.r.kick(side * 300); } });
      this.after((dropped ? 0 : i * GAP) + (dropped ? 60 : AIR), () => {
        if (!at.node.isConnected) return;
        const day = this.days.get(at.day);
        const hours = Number(at.node.dataset.hours) || 1;
        if (day) { day.sag.to(this.load(day.node)).kick(this.per ? Math.min(3, hours) * 95 : 60); if (this.per) day.tilt.kick(side * 30); }
        if (!this.per) return;
        one.sq.kick(7);
        for (const [other, beside] of this.moving) if (other !== key && beside.day === at.day && !beside.wait) beside.sq.kick(3);
      });
    });
    this.draw();
    this.wake();
  }
  one(key, at) {
    let one = this.moving.get(key);
    if (!one) { one = { x: this.spring(0, 0.5, 0.86), y: this.spring(0, 0.44, 0.78), r: this.spring(0, 0.44, 0.5), sq: this.spring(0, 0.26, 0.4, 0.003) }; this.moving.set(key, one); }
    one.node = at.node;
    one.day = at.day;
    return one;
  }
  limit() { for (const { wait, start, x, y } of this.moving.values()) if (wait) { x.set(start.x).to(0); y.set(start.y).to(0); } } // its turn hasn't come
  draw() {
    const flying = new Set();
    for (const one of this.moving.values()) {
      const { node, x, y, r, sq } = one;
      const seen = one.hidden ? 0 : one.since === undefined ? 1 : smooth(0, 0.09, this.time - one.since);
      node.style.opacity = seen;
      node.style.transform = `translate(${x.x.toFixed(2)}px, ${y.x.toFixed(2)}px) rotate(${r.x.toFixed(2)}deg) scale(${(1 + sq.x * 0.12).toFixed(4)}, ${(1 - sq.x * 0.2).toFixed(4)})`;
      if (Math.abs(x.x) + Math.abs(y.x) > 2) flying.add(one.day);
    }
    for (const [id, { node, sag, tilt }] of this.days) {
      const lean = tilt.x * 0.05 * 57.3;
      node.style.transform = `translateY(${sag.x.toFixed(2)}px) rotate(${lean.toFixed(3)}deg)`;
      node.style.setProperty('--sag', sag.x.toFixed(2));
      node.style.zIndex = flying.has(id) ? 3 : '';
    }
  }
  broke() { this.stop(); this.rest(); }
  rest() {
    for (const { node } of this.moving.values()) node.style.transform = node.style.opacity = '';
    for (const { node } of this.days.values()) { node.style.transform = node.style.zIndex = ''; node.style.setProperty('--sag', this.load(node)); }
    this.springs = this.springs.filter(spring => [...this.days.values()].some(day => day.sag === spring || day.tilt === spring));
    this.moving.clear();
  }
}
