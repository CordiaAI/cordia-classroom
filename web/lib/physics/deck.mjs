import { Mover, clamp, smooth } from './engine.mjs';
import { Hang } from './hang.mjs';

// A flashcard in the hand, with the next ones under it. It swings from where it is held, can be thrown, and turns over
// on a spring. An answered card is let go of at once: the answer counts and the next card rises while the old one is
// still flying, so a quick run through a deck never waits for a card to land.
const FLICK = 0.12; // s of its own speed a thrown card is given toward the line it has to pass
const FAR = 1.07; // of the deck's width: out of the way

export class Card extends Mover {
  // node: the card's moving box (.fc-top). rank: how many cards lie on it, now.
  constructor(node, rank = 0, from = rank) {
    super();
    this.node = node;
    this.tilt = node.querySelector('.fc-card');
    [this.front, this.back] = node.querySelectorAll('.fc-face');
    [this.knows, this.learns] = node.querySelectorAll('.fc-lean');
    this.x = this.spring(0, 0.5, 0.66);
    this.y = this.spring(0, 0.5, 0.66);
    this.rank = this.spring(from, 0.42, 0.6, 0.004).to(rank);
    this.flip = this.spring(0, 0.55, 0.7, 0.1);
    this.hang = new Hang(this);
    this.measure();
  }
  measure() {
    this.w = this.node.offsetWidth;
    this.h = this.node.offsetHeight;
    this.ease = clamp(430 / this.w, 0.5, 1); // a wide card swings through as many px as a small one, not as many degrees
  }
  turn(over) { this.flip.to(over ? 180 : 0); this.hang.up.kick(5 * this.ease); this.wake(); }
  grab(at) {
    this.measure();
    this.held = true;
    this.from = { x: this.x.x, y: this.y.x };
    const arm = (this.h / 2 - at.y) / (this.h * 0.32);
    this.arm = Math.sign(arm || 1) * clamp(Math.abs(arm), 0.35, 1);
    this.pivot = { x: at.x - this.x.x, y: at.y - this.y.x };
    this.hang.lift();
    this.wake();
  }
  pull(at) {
    this.x.set(this.from.x + at.dx);
    this.y.set(this.from.y + at.dy);
    this.movedAt = this.time;
    this.hang.pull(at.vx, at.vy, this.arm, 13 * this.ease, 22 * this.ease);
    this.wake();
  }
  // Which way it was thrown, 1 or -1, or 0 when it goes home. line: px it has to pass.
  thrown(at, line) {
    const reach = this.x.x + at.vx * FLICK;
    return at.ok && Math.abs(this.x.x) > 24 && Math.abs(reach) >= line && Math.sign(reach) === Math.sign(this.x.x) ? Math.sign(reach) : 0;
  }
  let(at) {
    this.held = false;
    this.hang.drop();
    this.x.tune(0.5, 0.55).to(0);
    this.y.tune(0.5, 0.55).to(0);
    if (at) { this.x.v = at.vx; this.y.v = at.vy; }
    this.wake();
  }
  // Off it goes. back: it comes round again and slides under the deck; otherwise it leaves for good. done() when gone.
  leave(way, { back, speed = 0, vy = 0, done }) {
    this.held = false;
    this.away = way;
    this.goesBack = back;
    this.done = done;
    this.reach = this.w * FAR;
    this.hang.drop();
    this.hang.z.kick(way * 90 * this.ease);
    this.x.tune(0.5, 0.9).to(way * this.reach);
    this.x.v = way * Math.max(Math.abs(speed), this.w * 2.8);
    this.y.v = vy;
    this.y.to(clamp(this.y.x + vy * 0.1, -30, 30));
    this.wake();
  }
  tuck() {
    this.away = 0;
    this.tucked = true;
    this.node.dataset.tucked = ''; // blank: it goes under a card that is clear glass
    this.rank.set(3);
    this.y.x -= 36;
    this.flip.to(0);
    this.x.tune(0.55, 0.78).to(0);
    this.y.tune(0.55, 0.78).to(0);
  }
  step() {
    if (this.held && this.time - (this.movedAt || 0) > 0.05) this.hang.calm();
    if (this.away && this.goesBack && this.x.x * this.away > this.reach * 0.87) this.tuck();
  }
  draw() {
    const { hang, x, y, w } = this;
    const up = hang.up.x;
    const gone = this.away ? smooth(0.28, 0.94, (x.x * this.away) / w) : 0;
    const back = Math.max(this.rank.x, this.goesBack ? gone * 3 : 0);
    const size = (1 - Math.min(back, 3) * 0.055) * (1 + up * 0.05 * this.ease);
    const { style } = this.node;
    style.transformOrigin = this.pivot ? `${this.pivot.x}px ${this.pivot.y}px` : '';
    style.transform = `translate(${x.x}px, ${y.x + this.rank.x * (8 + this.h * 0.0275)}px) scale(${size}) rotate(${hang.z.x + (x.x * 6.25 * this.ease) / w}deg)`;
    style.opacity = this.away && !this.goesBack ? 1 - smooth(0.55, 1.02, (x.x * this.away) / w) : this.tucked ? smooth(0, w * 0.3, Math.abs(x.x)) : 1;
    style.setProperty('--up', clamp(up, 0, 1.2));
    style.setProperty('--rx', `${hang.rx.x}deg`);
    style.setProperty('--ry', `${hang.ry.x}deg`);
    style.setProperty('--solid', this.away || this.tucked ? 1 : clamp(Math.max(up, Math.abs(x.x) / 70), 0, 1));
    style.setProperty('--sx', `${-hang.ry.x * 0.9}px`);
    style.setProperty('--shade', `${50 + hang.ry.x * 2.4}%`);
    style.setProperty('--veil', clamp(this.rank.x, 0, 3) * 0.3);
    if (this.tucked) style.zIndex = 0;
    const turn = this.flip.x;
    const over = Math.abs(turn) > 90;
    if (this.back) {
      this.front.style.transform = `rotateX(${hang.rx.x}deg) rotateY(${hang.ry.x - turn}deg)`;
      this.back.style.transform = `rotateX(${hang.rx.x}deg) rotateY(${hang.ry.x + 180 - turn}deg)`;
      // Only the facing side is ever visible, so a face with its own layer can't show through the other.
      this.front.style.visibility = over ? 'hidden' : 'visible';
      this.back.style.visibility = over ? 'visible' : 'hidden';
    }
    if (this.knows) {
      this.knows.style.opacity = this.tucked ? 0 : clamp(x.x / 110, 0, 1);
      this.learns.style.opacity = this.tucked ? 0 : clamp(-x.x / 110, 0, 1);
    }
    this.onDraw?.(Math.abs(x.x));
  }
  rest() {
    if (this.away || this.tucked) { this.node.remove(); this.done?.(); return; }
    this.pivot = null;
    if (!this.rank.t) this.node.removeAttribute('style');
    this.front?.removeAttribute('style');
    this.back?.removeAttribute('style');
    this.knows?.removeAttribute('style');
    this.learns?.removeAttribute('style');
    this.onDraw?.(0);
  }
}
