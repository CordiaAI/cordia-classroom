import { Mover, clamp, guard, mix, smooth } from './engine.mjs';

// A month opens into a week, and a week draws back into its month. The week's row is stretched open and its hours were
// inside it all along: the dates climb out to head their columns, each deadline glides up to the Due strip, study time
// grows out of its day's count into the hours it takes, and the other weeks slide off above and below. Both views are on
// the page while it happens and only one of them can be used; `open` says how far it has got, so it can turn round.
const APART = 26; // ms from one day to the next

export class MonthWeek extends Mover {
  constructor(find) { super(); this.find = find; this.open = this.spring(0, 0.56, 0.86, 0.002); this.rows = []; this.goods = []; }
  // to: the view that is wanted, "week" or "month". week: a day (its key) in the row that opens. Called before paint, both
  // views laid out.
  go(to, week, done) { guard(() => this.start(to, week, done), () => this.finish()); }
  start(to, week, done) {
    this.done = done;
    this.root = this.find();
    const month = this.root.querySelector('.mo');
    const page = this.root.querySelector('.wk');
    const row = month?.querySelector(`[data-day="${week}"]`)?.closest('.mo-row');
    if (!page || !row) { this.finish(); return; }
    const goal = to === 'week' ? 1 : 0;
    if (!this.live || this.week !== week) { this.clear(); this.measure(month, page, row); this.open.set(1 - goal); this.week = week; this.live = true; for (const each of [...this.rows, ...this.goods]) each.at.set(1 - goal); }
    this.timers = [];
    this.goal = goal;
    this.open.to(goal);
    for (const each of this.rows) this.after(goal ? Math.abs(each.far) * 24 : 0, () => each.at.to(goal));
    for (const each of this.goods) this.after(goal ? 40 + each.day * APART : (6 - each.day) * 6, () => each.at.to(goal));
    this.draw();
    this.wake();
  }
  measure(month, page, row) {
    const home = this.root.getBoundingClientRect();
    const seat = node => { const box = node.getBoundingClientRect(); return { x: box.left - home.left, y: box.top - home.top, w: box.width, h: box.height }; };
    const all = (node, what) => [...node.querySelectorAll(what)];
    const rows = all(month, '.mo-row:not(.mo-head)');
    const cells = all(row, '.mo-cell');
    const names = all(month, '.mo-dow');
    const strips = all(page, '.wk-strip-day');
    const body = page.querySelector('.wk-body');
    Object.assign(this, { month, page, row, card: month.querySelector('.mo-grid-card'), panel: month.querySelector('.mo-panel'), grid: page.querySelector('.wk-grid') });
    this.was = seat(this.card);
    this.is = seat(page);
    this.band = seat(row);
    this.hours = seat(body);
    this.rows = rows.map((node, i) => ({ node, far: i - rows.indexOf(row), at: this.spring(0, 0.5, 0.92, 0.003) })).filter(each => each.far);
    this.lines = all(page, '.wk-col');
    this.labels = all(page, '.wk-gutter span').map(node => ({ node, y: seat(node).y + seat(node).h / 2 - this.hours.y }));
    this.quiet = [page.querySelector('.wk-strip-label'), ...all(page, '.wk-band, .wk-more')].filter(Boolean);
    this.late = page.querySelector('.wk-empty'); // the dates fly right through where it stands
    const good = (node, day, from, { grow = false, damping = 0.86, response = 0.44 } = {}) => this.goods.push({ node, day, grow, from, to: seat(node), at: this.spring(0, response, damping, 0.003), inside: grow ? [...(node.firstElementChild?.children || [])] : [] });
    this.goods = [];
    all(page, '.wk-day').forEach((node, day) => {
      const name = node.querySelector('.wk-day-name');
      const over = seat(names[day]);
      const tall = seat(name).h;
      good(name, day, { ...over, y: over.y + (over.h - tall) / 2, h: tall }, { damping: 1 });
      good(node.querySelector('.wk-day-num'), day, seat(cells[day].querySelector('.mo-num')));
    });
    strips.forEach((node, day) => {
      const chips = all(cells[day], '.mo-chip').map(seat);
      const more = cells[day].querySelector('.mo-more') || cells[day];
      all(node, '.cal-chip').forEach((chip, i) => good(chip, day, chips[i] || seat(more)));
    });
    all(page, '.wk-item').forEach(node => {
      const to = seat(node);
      const day = clamp(Math.floor((to.x + 6 - this.hours.x) / (this.hours.w / 7)), 0, 6);
      const cell = seat(cells[day]);
      const count = seat(cells[day].querySelector('.mo-study') || cells[day].querySelector('.mo-top') || cells[day]);
      good(node, day, { x: cell.x + 5, y: count.y, w: cell.w - 10, h: 14 }, { grow: true, damping: 0.72, response: 0.5 });
    });
    this.root.dataset.moving = '';
  }
  draw() {
    if (!this.live) return;
    const { was, is, band, hours } = this;
    const p = this.open.x;
    const q = clamp(p, 0, 1);
    // one card: the week's, cut to the month's while it is a month
    const cut = (a, b) => (q > 0.995 ? -40 : mix(a - b, 0, q));
    this.page.style.clipPath = `inset(${Math.min(-40, was.y - is.y)}px ${cut(is.x + is.w, was.x + was.w)}px ${mix(is.y + is.h - was.y - was.h, 0, q) - (q > 0.995 ? 40 : 0)}px ${cut(was.x, is.x)}px round 20px)`;
    // the hours, folded up inside the week's own row
    const top = mix(band.y, hours.y, p);
    const tall = mix(band.h, hours.h, p);
    for (const line of this.lines) { line.style.transformOrigin = '0 0'; line.style.transform = `translateY(${top - hours.y}px) scaleY(${tall / hours.h})`; line.style.opacity = smooth(0.02, 0.5, q); }
    for (const { node, y } of this.labels) { node.style.transform = `translateY(calc(-50% + ${top - hours.y + y * (tall / hours.h - 1)}px))`; node.style.opacity = smooth(0.45, 0.95, q); }
    for (const node of this.quiet) node.style.opacity = smooth(0.5, 1, q);
    if (this.late) this.late.style.opacity = smooth(0.97, 1, Math.min(q, ...this.goods.map(each => each.at.x)));
    this.row.style.transformOrigin = '50% 0';
    this.row.style.transform = `translateY(${top - band.y}px) scaleY(${tall / band.h})`;
    this.row.style.opacity = 1 - smooth(0, 0.2, q);
    const lift = band.y - was.y;
    const drop = was.y + was.h - band.y - band.h;
    for (const { node, far, at } of this.rows) {
      const t = clamp(at.x, 0, 1.1);
      node.style.transform = `translateY(${far < 0 ? -lift * 0.55 * t : (drop * 0.55 + 40) * t}px) scale(${1 - 0.04 * t})`;
      node.style.opacity = 1 - smooth(0.05, 0.7, t);
    }
    this.month.querySelector('.mo-head').style.opacity = 1 - smooth(0, 0.12, q); // the week's own day names take over
    if (this.panel) { this.panel.style.opacity = 1 - smooth(0, 0.5, q); this.panel.style.transform = `translateX(${36 * q}px)`; }
    for (const each of this.goods) this.move(each);
  }
  move({ node, from, to, at, grow, inside }) {
    const t = at.x;
    const x = mix(from.x + from.w / 2, to.x + to.w / 2, t) - to.x - to.w / 2;
    const y = mix(from.y + from.h / 2, to.y + to.h / 2, t) - to.y - to.h / 2;
    const sy = Math.max(0.02, mix(from.h / to.h, 1, t));
    const sx = grow ? Math.max(0.02, mix(from.w / to.w, 1, t)) : sy;
    node.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    node.style.opacity = smooth(0.02, 0.2, t);
    for (const words of inside) words.style.opacity = smooth(0.55, 0.95, t);
  }
  clear() {
    if (!this.live) return;
    const plain = node => { for (const name of ['transform', 'transform-origin', 'opacity', 'clip-path']) node?.style.removeProperty(name); };
    [this.page, this.row, this.panel, this.month?.querySelector('.mo-head'), ...this.lines, ...this.quiet, this.late, ...this.labels.map(each => each.node), ...this.rows.map(each => each.node), ...this.goods.flatMap(each => [each.node, ...each.inside])].forEach(plain);
    this.springs = [this.open];
    this.rows = [];
    this.goods = [];
    this.live = false;
    delete this.root.dataset.moving;
  }
  finish() { this.clear(); const { done } = this; this.done = null; done?.(); }
  rest() { this.finish(); }
  broke() { this.finish(); }
  stop() { super.stop(); this.clear(); }
}
