import { Mover, clamp, mix, smooth, still } from './engine.mjs';
import { Layer, bent, card, colours, copyOf, inView, noShadow, picture, round, shadow, wrapWords } from './canvas.mjs';

// The pages of a guide being made. Each one flutters down onto the Building notice, which dips under it; the last is the
// title page, and it lands when the guide is ready. The pile is then knocked square, and if the Library is on screen it
// leaves the notice and stretches out into the guide's own row while the others make room.
export const PAGE = { w: 58, h: 74 };
const { w: PW, h: PH } = PAGE;
const LAST = 5;
const ABOVE = 210; // px: how far above the notice a page is first seen

export class PagesMotion extends Mover {
  // canvas: in the notice, over its left end; note: the notice itself, which gives
  constructor(canvas, note) {
    super();
    this.layer = new Layer(canvas, 30);
    this.note = note;
    this.dip = this.spring(0, 0.34, 0.34, 0.02);
    this.tip = this.spring(0, 0.4, 0.4, 0.02);
    this.here = this.spring(1, 0.2, 1, 0.004); // the pile as a whole: 0 once it has gone
    this.sheets = Array.from({ length: LAST + 1 }, (_, i) => ({ i, on: false, landed: false, x: this.spring(0, 0.6, 0.5), y: this.spring(0, 0.5, 0.9), rot: this.spring(0, 0.5, 0.5), bend: this.spring(0, 0.4, 0.3) }));
    this.layer.size(PW + 60, PH + ABOVE);
  }
  paint(title) {
    this.c = colours();
    this.title = title;
    this.faces = this.sheets.map(sheet => picture(PW, PH, x => page(x, this.c, sheet.i, title)));
  }
  start(title) {
    this.paint(title);
    if (still()) { this.sheets.forEach(sheet => { if (sheet.i < LAST) this.lay(sheet); }); this.wake(); return; }
    this.sheets.forEach(sheet => { if (sheet.i < LAST) this.after(160 + sheet.i * 270, () => this.fall(sheet)); });
  }
  fall(sheet) {
    Object.assign(sheet, { on: true, landed: false, t: sheet.i * 1.7, v: 240 });
    sheet.x.set(0); sheet.y.set(-ABOVE - 20); sheet.rot.set(0); sheet.bend.set(0);
    this.wake();
  }
  lay(sheet) { const side = sheet.i % 2 ? 1 : -1; Object.assign(sheet, { on: true, landed: true }); sheet.y.set(-sheet.i * 2.4); sheet.x.set(side * 1.6); sheet.rot.set(this.rest_(sheet)); sheet.bend.set(0); }
  rest_(sheet) { return (sheet.i % 2 ? 1 : -1) * (2.5 + ((sheet.i * 7) % 5)); }
  busy() { return super.busy() || this.sheets.some(sheet => sheet.on && !sheet.landed); }
  // Paper: it slides off to one side, stalls, bends and slides back, until the pile stops it.
  step(h) {
    for (const sheet of this.sheets) {
      if (!sheet.on || sheet.landed) continue;
      if (still()) { this.lay(sheet); continue; }
      const side = sheet.i % 2 ? 1 : -1;
      sheet.t += h;
      const phase = sheet.t * 8.4;
      const high = clamp(-sheet.y.x / 120, 0, 1);
      sheet.v += (1500 * (0.72 + 0.5 * Math.abs(Math.cos(phase))) - sheet.v * 3.7) * h;
      const y = sheet.y.x + sheet.v * h;
      const floor = -sheet.i * 2.4;
      sheet.x.set(high * 24 * Math.sin(phase) + side * 1.6);
      sheet.rot.set(high * 20 * Math.cos(phase) + this.rest_(sheet));
      sheet.bend.set(high * 15 * Math.sin(phase + 0.9));
      if (y < floor) { sheet.y.set(y); continue; }
      sheet.y.set(floor);
      sheet.landed = true;
      sheet.bend.tune(0.2, 0.34).kick(-130).to(0);
      sheet.rot.tune(0.24, 0.5).kick(side * 30).to(this.rest_(sheet));
      sheet.x.to(side * 1.6);
      this.dip.kick(200);
      this.tip.kick(-80);
      if (sheet.i === LAST) this.after(240, () => this.square());
    }
  }
  // The guide is ready: the title page comes down, whatever is still in the air with it.
  finish() {
    if (this.finished) return;
    this.finished = true;
    this.timers = [];
    this.sheets.forEach((sheet, k) => { if (!sheet.on) { if (k < LAST) this.lay(sheet); else this.fall(sheet); } });
    if (still()) this.square();
  }
  square() {
    this.sheets.forEach(sheet => { sheet.x.tune(0.2, 0.5).to(0); sheet.rot.tune(0.2, 0.5).to(0); });
    this.dip.kick(-130);
    this.squared = true;
    this.wake();
    if (this.row) this.after(still() ? 0 : 420, () => this.leave());
  }
  // row: the guide's own row, just put into a list on screen. It waits for the pile, open but empty.
  land(row) {
    if (this.row || this.done || still() || !inView(row.getBoundingClientRect())) return false;
    this.row = row;
    this.size = { w: row.offsetWidth, h: row.offsetHeight };
    this.room = this.spring(0, 0.46, 0.8, 0.002);
    this.make();
    if (this.squared) this.leave();
    this.wake();
    return true;
  }
  make() { // the others make room, a row's height at a time; the row's own words wait for the pile
    const open = clamp(this.room.x, 0, 1.1);
    Object.assign(this.row.style, { height: `${this.size.h * open}px`, minHeight: '0px', paddingBlock: '0px', overflow: 'hidden', opacity: this.book?.gone.t ? 1 : 0 });
  }
  leave() {
    if (this.book) return;
    const seat = this.layer.canvas.getBoundingClientRect();
    if (!this.row.isConnected) { this.clear(); return; }
    const x = seat.left + 30 + 30 + PW / 2;
    const y = seat.bottom - 30 - PH / 2 - LAST * 2.4;
    this.sheet = document.createElement('div');
    this.sheet.className = 'pages-book';
    this.sheet.setAttribute('aria-hidden', 'true');
    this.sheet.style.backgroundImage = `linear-gradient(${this.c.top}, ${this.c.low})`;
    this.sheet.append(this.faces[LAST].canvas, copyOf(this.row, 'library', this.size));
    document.body.append(this.sheet);
    this.book = { x: this.spring(x, 0.6, 0.86), y: this.spring(y, 0.56, 0.82), w: this.spring(PW, 0.5, 0.8), h: this.spring(PH, 0.46, 0.84), rot: this.spring(0, 0.5, 0.66), t: this.spring(0, 0.42, 0.95, 0.004), gone: this.spring(0, 0.34, 1, 0.01) };
    this.book.rot.kick(-90);
    this.book.y.kick(-520);
    this.here.to(0);
    this.here.x = 0; this.here.v = 0; // the pile is the book now
    this.dip.kick(-170);
    this.tip.kick(90);
    this.room.to(1);
    this.after(170, () => { this.book.w.to(this.size.w); this.book.h.to(this.size.h); this.book.t.to(1); });
    this.after(760, () => this.book.gone.to(1));
    this.onLeave?.();
  }
  clear() {
    this.sheet?.remove();
    this.sheet = null;
    if (this.row) for (const name of ['height', 'min-height', 'padding-block', 'overflow', 'opacity']) this.row.style.removeProperty(name);
    this.done = true;
  }
  limit() {
    if (!this.book || this.done) return;
    const box = this.target;
    if (box) { this.book.x.to(box.left + this.size.w / 2); this.book.y.to(box.top + this.size.h / 2); }
  }
  draw() {
    const { c, layer } = this;
    if (this.row && !this.done) {
      if (!this.row.isConnected) this.clear();
      else { this.make(); this.target = this.row.getBoundingClientRect(); }
    }
    const dip = this.dip.x * 0.5;
    this.note.style.transform = Math.abs(dip) + Math.abs(this.tip.x) > 0.02 ? `translateY(${dip.toFixed(2)}px) rotate(${(this.tip.x * 0.1).toFixed(3)}deg)` : '';
    const x = layer.wipe();
    if (this.here.x > 0.01 && c) {
      x.globalAlpha = clamp(this.here.x, 0, 1);
      for (const sheet of this.sheets) if (sheet.on) this.drawSheet(x, sheet);
      x.globalAlpha = 1;
    }
    if (this.book && !this.done) this.drawBook();
  }
  drawSheet(x, sheet) {
    const { c } = this;
    const bend = sheet.bend.x;
    const w = PW - Math.abs(bend) * 0.9;
    x.save();
    x.globalAlpha *= smooth(-ABOVE, -ABOVE + 60, sheet.y.x); // it comes out of nothing, not out of a cut edge
    x.translate(30 + PW / 2 + sheet.x.x, this.layer.h - PH / 2 + sheet.y.x);
    x.rotate((sheet.rot.x * Math.PI) / 180);
    x.save();
    shadow(x, c, clamp(-sheet.y.x / 160, 0, 1), 0.2);
    x.fillStyle = c.low;
    round(x, -w / 2 + 2, -PH / 2 + 3 + Math.abs(bend) * 0.3, w - 4, PH - 6, 7);
    x.fill();
    noShadow(x);
    x.restore();
    x.translate(-w / 2, -PH / 2);
    if (Math.abs(bend) > 0.25) bent(x, this.faces[sheet.i], s => ({ x: s * w, y: Math.sin(s * Math.PI) * bend * 0.8 }), 14);
    else x.drawImage(this.faces[sheet.i].canvas, 0, 0, PW, PH);
    x.restore();
  }
  drawBook() {
    const { book, sheet } = this;
    const t = clamp(book.t.x, 0, 1);
    const w = Math.max(20, book.w.x);
    const h = Math.max(20, book.h.x);
    Object.assign(sheet.style, { width: `${w}px`, height: `${h}px`, borderRadius: `${mix(8, 16, t)}px`, opacity: 1 - clamp(book.gone.x, 0, 1), transform: `translate(${book.x.x - w / 2}px, ${book.y.x - h / 2}px) rotate(${book.rot.x}deg)` });
    sheet.firstChild.style.opacity = 1 - smooth(0.04, 0.3, t);
    sheet.lastChild.style.opacity = smooth(0.25, 0.7, t);
    if (book.gone.x > 0.99) this.clear();
  }
  broke() { this.stop(); this.layer.canvas.style.visibility = 'hidden'; this.note.style.transform = ''; this.onLeave?.(); }
  stop() { super.stop(); this.clear(); }
}

// Five pages of a study guide (words, a heading, a drawing, a chart) and its title page.
function page(x, c, i, title) {
  card(x, c, 0.75, 0.75, PW - 1.5, PH - 1.5, 7, { strength: 0 });
  const line = (y, w, alpha = 0.3) => { x.fillStyle = `rgba(${c.accent},${alpha})`; round(x, 9, y, w, 3, 1.5); x.fill(); };
  if (i === LAST) {
    x.font = `700 10px ${c.sans}`;
    x.fillStyle = c.ink;
    x.textBaseline = 'middle';
    wrapWords(x, title, PW - 16, 4).forEach((words, k) => x.fillText(words, 8.5, 14 + k * 11.5));
    line(PH - 13, 20, 0.75);
    return;
  }
  line(10, 23, 0.75);
  if (i === 1) { x.strokeStyle = `rgb(${c.accent})`; x.lineWidth = 1.5; x.beginPath(); x.arc(PW / 2, 34, 10.5, 0.5, 6); x.stroke(); x.fillStyle = `rgb(${c.accent})`; x.beginPath(); x.arc(PW / 2 + 9.2, 28.7, 2.1, 0, 7); x.fill(); }
  if (i === 3) [9, 18, 12, 22].forEach((tall, k) => { x.fillStyle = `rgba(${c.accent},${0.35 + k * 0.12})`; round(x, 11 + k * 9.6, 45 - tall, 6.4, tall, 1.8); x.fill(); });
  for (let y = i === 1 || i === 3 ? 51 : 19, k = 0; y < PH - 9; y += 7, k += 1) line(y, [39, 35, 40, 26][(k + i) % 4]);
}
