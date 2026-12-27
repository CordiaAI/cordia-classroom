import { Mover, clamp, smooth, still, track } from './engine.mjs';
import { Paper } from './paper.mjs';

// Hold to delete. The button fills like a glass while it is held, and the thing being deleted crumples with it. Let go
// early and both run backwards: the paper opens out and springs flat. Held to the end, the paper closes into a ball and
// drops into the button. A tap never deletes: the button says to keep holding. Nobody has to hold: the keyboard and a
// screen reader press it, and with reduced motion so does a finger or the mouse (nothing moves, so nothing is held).
const HOLD = 0.85; // s
const FLIGHT = 0.86; // s, from let go of to landed
const QUICK = 250; // ms: shorter than this was a tap, not a hold let go
const SAY_FOR = 2600; // ms
const SETTLED = 500; // ms: with reduced motion a press counts only once the question has been there this long, so a double tap can't answer it
const AFTER = 420; // ms: long enough to see that it is gone

export class HoldDelete extends Mover {
  // parts: { item, canvas, button, red }. onPhase('hold' | 'keep' | 'gone'): what the words should say; onDone: it is gone
  constructor(parts, { onPhase, onDone }) {
    super();
    Object.assign(this, parts, { onPhase, onDone });
    this.icons = [...this.button.querySelectorAll('svg')];
    this.lids = [...this.button.querySelectorAll('[data-lid]')];
    this.words = [...this.button.querySelectorAll('.hold-btn-words')];
    this.fill = this.spring(0, 0.42, 0.75, 0.002);
    this.hold = this.spring(0, 0.5, 0.5, 0.002); // how crumpled the item is
    this.size = this.spring(1, 0.3, 0.38, 0.001);
    this.dip = this.spring(0, 0.36, 0.34);
    this.slosh = this.spring(0, 0.34, 0.16, 0.02);
    this.lid = this.spring(0, 0.2, 0.42, 0.1);
    this.wordY = this.spring(0, 0.3, 0.6);
    this.out = 0;
    this.born = performance.now();
    this.release = track(this.button, { onDown: () => this.press(), onMove: at => this.slide(at), onUp: at => this.lift(at) });
  }
  say(phase) { this.onPhase(phase); this.wordY.x = still() ? 0 : 9; this.wordY.v = 0; }
  press() {
    if (this.gone) return false;
    this.pressedAt = performance.now();
    if (still()) return true; // see lift()
    this.held = true;
    this.sheet();
    this.size.tune(0.3, 0.6).to(0.965);
    this.slosh.kick(70);
    this.hold.tune(0.16, 0.9);
    this.wake();
    return true;
  }
  sheet() { if (!still()) this.paper ||= new Paper(this.canvas); } // made once it is needed: most questions are cancelled
  slide(at) { if (this.held && !at.inside) this.letGo(); }
  lift(at) {
    if (this.gone) return;
    if (still()) { if (at.ok && at.inside && this.pressedAt - this.born > SETTLED) this.finish(); return; }
    if (!this.held) return;
    this.letGo();
    if (!at.ok || !at.inside || performance.now() - this.pressedAt >= QUICK) return;
    this.lid.kick(500);
    this.cancel(this.saying);
    if (!this.saying) this.say('keep');
    this.saying = this.after(SAY_FOR, () => { this.saying = null; this.say('hold'); });
  }
  letGo() {
    if (!this.held) return;
    this.held = false;
    this.size.tune(0.3, 0.38).to(1);
    this.fill.tune(0.5, 0.8).to(0).kick(0.8 / HOLD);
    this.slosh.kick(-160);
    this.hold.tune(0.8, 0.5).to(0); // slow enough to see it open, loose enough to pop past flat
    this.wake();
  }
  finish() {
    if (this.gone) return;
    this.held = false;
    this.gone = true;
    this.sheet();
    this.cancel(this.saying);
    this.fill.tune(0.2, 0.9).to(1);
    this.size.tune(0.3, 0.6).to(0.965);
    this.hold.tune(this.hold.x > 0.8 ? 0.12 : 0.5, 1).to(1); // from the keyboard it starts flat, and takes its time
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
    this.after(AFTER, () => this.tell());
    window.addEventListener('pagehide', this.tell);
    document.addEventListener('visibilitychange', this.tell); // nothing moves on a hidden page, this clock included
  }
  tell = () => {
    if (this.told) return;
    this.told = true;
    window.removeEventListener('pagehide', this.tell);
    document.removeEventListener('visibilitychange', this.tell);
    this.onDone();
  };
  busy() { return super.busy() || (this.gone && this.out < 1); }
  step(h) {
    if (this.held) {
      // A clock, not a spring, until it is let go.
      this.fill.set(Math.min(1, this.fill.x + h / HOLD));
      this.size.to(0.965 - this.fill.x * 0.03);
      this.hold.to(this.fill.x ** 1.15);
      if (this.fill.x >= 1) this.finish();
    }
    if (this.gone) {
      this.out = Math.min(1, this.out + h / (still() ? h : FLIGHT));
      if (!this.landed && this.out >= 0.93) this.land();
    }
    this.lid.to(this.landed ? 0 : this.gone ? 62 : clamp(this.fill.x, 0, 1) * 40 + (this.saying ? 12 : 0));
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
    const paper = this.paper?.ready;
    const moves = paper && !still() && this.out < 1 && (this.held || this.gone || Math.abs(this.hold.x) > 0.002);
    if (moves) {
      if (!this.moving) this.take(width, height);
      this.paper.draw({ to: this.to, by: this.by, hold: this.hold.x, out: this.out });
    }
    this.moving = moves;
    this.canvas.style.visibility = moves ? 'visible' : 'hidden';
    this.item.style.visibility = moves || this.out >= 1 ? 'hidden' : '';
    if (!paper) this.item.style.opacity = 1 - this.out;
  }
  take(width, height) {
    const { item, button } = this;
    const from = item.getBoundingClientRect();
    const box = button.getBoundingClientRect(); // it may be pressed in by now, so its middle is what counts
    this.to = box.left - from.left + box.width / 2;
    this.by = box.top - from.top + (box.height - height) / 2;
    this.paper.take(item, item.offsetWidth, this.by + height);
  }
  rest() {
    this.red.style.clipPath = '';
    for (const node of [this.button, ...this.icons, ...this.lids, ...this.words]) node.removeAttribute('style');
  }
  destroy() {
    this.release();
    this.stop();
    this.paper?.destroy();
    if (this.landed) this.tell(); // the button said it is gone, so it goes, also when the page is left right then
  }
}
