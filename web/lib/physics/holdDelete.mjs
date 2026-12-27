import { Mover, clamp, smooth, still, track } from './engine.mjs';
import { Paper } from './paper.mjs';

// Hold to delete. The button fills like a glass while it is held, and the thing being deleted buckles with it; let go
// early and both spring back. Held to the end, it is crushed into a ball, hops and drops into the button. Undo plays it
// the other way. Nobody has to hold: a short press asks for a second one, and the keyboard or a screen reader just presses.
const HOLD = 0.85; // s
const FLIGHT = 0.9; // s, crushed to landed
const QUICK = 250; // ms: shorter than this was a press, not a hold let go
export const ASK_AFTER = 500; // ms: a second press counts only once the button has been asking for it this long
const ASK_FOR = 4500; // ms

export class HoldDelete extends Mover {
  // parts: { item, canvas, button, red }. onPhase('hold' | 'ask' | 'gone' | 'undo'): what the words should say
  constructor(parts, onPhase) {
    super();
    Object.assign(this, parts, { onPhase });
    this.paper = new Paper(parts.canvas);
    this.icons = [...this.button.querySelectorAll('svg')];
    this.lids = [...this.button.querySelectorAll('[data-lid]')];
    this.words = [...this.button.querySelectorAll('.hold-btn-words')];
    this.fill = this.spring(0, 0.42, 0.75, 0.002);
    this.hold = this.spring(0, 0.5, 0.3, 0.002); // the item's own strain
    this.size = this.spring(1, 0.3, 0.38, 0.001);
    this.dip = this.spring(0, 0.36, 0.34);
    this.slosh = this.spring(0, 0.34, 0.16, 0.02);
    this.lid = this.spring(0, 0.2, 0.42, 0.1);
    this.wordY = this.spring(0, 0.3, 0.6);
    this.out = 0;
    this.way = 0; // 1: into the button, -1: on its way back
    this.born = performance.now();
    this.release = track(this.button, { onDown: () => this.press(), onMove: at => this.slide(at), onUp: at => this.lift(at) });
  }
  say(phase) { this.onPhase(phase); this.wordY.x = still() ? 0 : 9; this.wordY.v = 0; }
  press() {
    if (this.gone || this.way) return false;
    this.pressedAt = performance.now();
    if (still()) return true; // one plain press: see lift()
    this.held = true;
    this.size.tune(0.3, 0.6).to(0.965);
    this.slosh.kick(70);
    this.hold.tune(0.16, 0.9);
    this.wake();
    return true;
  }
  slide(at) { if (this.held && !at.inside) this.letGo(); }
  lift(at) {
    if (this.gone) return;
    const quick = performance.now() - this.pressedAt < QUICK;
    const was = this.held;
    this.letGo();
    if (!at.ok || !at.inside) return;
    if (still()) { if (performance.now() - this.born > ASK_AFTER) this.finish(); return; }
    if (!quick || !was) return;
    if (this.asked) { if (performance.now() - this.asked > ASK_AFTER) this.finish(); return; }
    this.asked = performance.now();
    this.say('ask');
    this.asking = this.after(ASK_FOR, () => { this.asked = 0; this.say('hold'); });
    this.lid.kick(500);
  }
  letGo() {
    if (!this.held) return;
    this.held = false;
    this.size.tune(0.3, 0.38).to(1);
    this.fill.tune(0.5, 0.8).to(0).kick(0.8 / HOLD);
    this.slosh.kick(-160);
    this.hold.tune(0.46, 0.3).to(0);
    this.wake();
  }
  finish() {
    if (this.gone || this.way) return;
    this.held = false;
    this.gone = true;
    this.landed = false;
    this.asked = 0;
    this.cancel(this.asking);
    this.fill.tune(0.2, 0.9).to(1);
    this.size.tune(0.3, 0.6).to(0.965);
    this.hold.tune(0.12, 1).to(1);
    this.way = 1;
    this.wake();
  }
  // It arrives: the button takes the weight, and the lid claps shut.
  land() {
    this.landed = true;
    this.dip.kick(190);
    this.lid.kick(-900);
    this.size.tune(0.34, 0.3).to(1).kick(-2.2);
    this.slosh.kick(150);
    this.say('gone');
    this.after(460, () => { this.fill.tune(0.6, 0.85).to(0); this.onPhase('undo'); });
  }
  restore() {
    if (!this.gone || this.way) return;
    this.gone = false;
    this.way = -1;
    this.dip.kick(-90);
    this.lid.kick(700);
    this.fill.to(0);
    this.hold.set(1);
    this.say('hold');
    this.wake();
  }
  busy() { return super.busy() || this.way !== 0; }
  step(h) {
    if (this.held) {
      // A clock, not a spring, until it is let go.
      this.fill.set(Math.min(1, this.fill.x + h / HOLD));
      this.size.to(0.965 - this.fill.x * 0.03);
      this.hold.to(this.fill.x ** 1.25);
      if (this.fill.x >= 1) this.finish();
    }
    if (this.way) {
      const time = this.way > 0 ? FLIGHT : FLIGHT * 0.8;
      this.out = clamp(this.out + (this.way * h) / (still() ? h : time), 0, 1);
      if (this.way > 0 && !this.landed && this.out >= 0.9) this.land();
      if (this.way > 0 && this.out >= 1) this.way = 0;
      if (this.way < 0 && this.out <= 0) { this.way = 0; this.hold.tune(0.5, 0.32).to(0); this.size.kick(1); }
    }
    this.lid.to(this.landed && this.gone ? 0 : this.way ? 62 : clamp(this.fill.x, 0, 1) * 40 + (this.asked ? 12 : 0));
  }
  draw() {
    const { button, time } = this;
    const width = button.offsetWidth;
    const height = button.offsetHeight;
    const full = clamp(this.fill.x, 0, 1);
    // The front of the red is a liquid's edge: a standing slosh, and a small ripple running along it.
    const ripple = 1.6 * smooth(0, 0.06, full) * (1 - smooth(0.96, 1, full));
    const slosh = this.slosh.x * 1.15 * smooth(0, 0.08, full) * (1 - smooth(0.93, 1, full));
    const front = full * (width + 14) - 7;
    let edge = 'M-2 -2';
    for (let i = 0; i <= 12; i++) {
      const y = i / 12;
      const x = front + slosh * Math.cos(y * Math.PI) + ripple * Math.sin(y * 8 - time * 17);
      edge += `L${Math.max(-2, x).toFixed(1)} ${(y * (height + 4) - 2).toFixed(1)}`;
    }
    this.red.style.clipPath = full <= 0.001 ? '' : `path('${edge}L-2 ${height + 2}Z')`;
    const strain = this.held ? full ** 2.2 : 0;
    for (const icon of this.icons) icon.style.transform = `translateX(${strain * 1.5 * Math.sin(time * 74)}px) rotate(${strain * 5 * Math.sin(time * 61)}deg)`;
    for (const lid of this.lids) lid.style.transform = `rotate(${clamp(this.lid.x, -4, 70)}deg)`;
    for (const word of this.words) Object.assign(word.style, { transform: `translateY(${this.wordY.x}px)`, opacity: 1 - clamp(Math.abs(this.wordY.x) / 9, 0, 1) });
    const s = this.size.x;
    button.style.transform = `translateY(${this.dip.x}px) scale(${s + (1 - s) * 0.3}, ${s - (1 - s) * 0.5})`;

    // The item itself: the page's own at rest, the sheet of paper whenever it moves.
    const moves = this.paper.ready && !still() && this.out < 1 && (this.held || this.way !== 0 || Math.abs(this.hold.x) > 0.002);
    if (moves) {
      if (!this.moving) this.take(width, height);
      this.paper.draw({ to: this.to, by: this.by, hold: this.hold.x, out: this.out, strain, t: time });
    }
    this.moving = moves;
    this.canvas.style.visibility = moves ? 'visible' : 'hidden';
    this.canvas.style.clipPath = this.gone ? '' : `inset(0 0 ${this.under || 0}px 0)`; // on the way back the button is clear glass again, and shows nothing inside it
    this.item.style.visibility = moves || this.out >= 1 ? 'hidden' : '';
    if (!this.paper.ready) this.item.style.opacity = 1 - this.out;
  }
  take(width, height) {
    const { item, button } = this;
    const from = item.getBoundingClientRect();
    const box = button.getBoundingClientRect(); // it may be pressed in by now, so its middle is what counts
    this.to = box.left - from.left + box.width / 2;
    this.by = box.top - from.top + (box.height - height) / 2;
    this.under = height + 19;
    this.paper.take(item, item.offsetWidth, this.by + height);
  }
  rest() {
    this.red.style.clipPath = '';
    for (const node of [this.button, ...this.icons, ...this.lids, ...this.words]) node.removeAttribute('style');
  }
  destroy() { this.release(); this.stop(); }
}
