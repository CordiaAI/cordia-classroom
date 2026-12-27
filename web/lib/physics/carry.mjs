import { Mover, clamp, still } from './engine.mjs';
import { Hang } from './hang.mjs';

// A list row picked up with the browser's own drag and drop: the row itself comes off the page where it is held,
// gathers into a card, swings behind the pointer, and is swallowed by what it is dropped on, which springs from it.
// Let go anywhere else it swings home. It takes the place of the browser's flat, half-clear picture of the row. Mouse
// only, and not with reduced motion: there the browser's picture stays.
const WIDEST = 340; // px: a wide row gathers to this
const NO_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
let blank = null; // loaded ahead: a drag image has to be ready when the drag starts
if (typeof window !== 'undefined') { blank = new Image(); blank.src = NO_IMAGE; }

// The place a dragged thing can be dropped on (data-dropzone), opening a little under it.
class Zone extends Mover {
  constructor(node) {
    super();
    this.node = node;
    const { width, height } = node.getBoundingClientRect();
    this.grow = [Math.min(0.07, 16 / width), Math.min(0.12, 14 / height)]; // a wide section gives as many px as a small tile
    this.open = this.spring(0, 0.3, 0.45, 0.003);
  }
  aim(open) { this.open.to(open ? 1 : 0); this.wake(); }
  swallow() { this.open.to(0).kick(-9); this.wake(); }
  draw() { this.node.style.scale = `${1 + this.open.x * this.grow[0]} ${1 + this.open.x * this.grow[1]}`; }
  rest() { if (!this.open.t) this.node.style.scale = ''; }
}

class Carried extends Mover {
  constructor(row, press, scope) {
    super();
    this.row = row;
    const box = row.getBoundingClientRect();
    this.grab = { x: press.clientX - box.left, y: press.clientY - box.top };
    this.full = box;
    this.host = document.createElement('div');
    this.host.className = 'c-carried';
    this.host.setAttribute('aria-hidden', 'true');
    this.host.inert = true;
    this.host.innerHTML = `<div class="${scope}"><div class="c-carried-card"><div class="c-carried-face"></div></div></div>`;
    this.card = this.host.querySelector('.c-carried-card');
    this.face = this.host.querySelector('.c-carried-face');
    const copy = row.cloneNode(true);
    for (const node of [copy, ...copy.querySelectorAll('*')]) for (const name of ['id', 'data-agent-target', 'data-row', 'name', 'draggable']) node.removeAttribute(name);
    Object.assign(copy.style, { width: `${box.width}px`, height: `${box.height}px` });
    this.face.append(copy);
    Object.assign(this.face.style, { height: `${box.height}px`, borderRadius: getComputedStyle(row).borderRadius });
    document.body.append(this.host);
    row.dataset.carried = ''; // there is only one of it: its place stays empty until it lands

    this.x = this.spring(press.clientX, 0.46, 0.62); // where the finger holds it, in the window
    this.y = this.spring(press.clientY, 0.46, 0.62);
    this.w = this.spring(box.width, 0.36, 0.8, 0.2);
    this.size = this.spring(1, 0.36, 0.6, 0.003);
    this.hang = new Hang(this);
    this.hang.lift();
    this.w.to(Math.min(box.width, WIDEST));
    this.held = true;
    this.last = press;
    this.speed = { x: 0, y: 0 };
    this.draw();
    this.wake();
  }
  move(event) {
    if (!event.clientX && !event.clientY) return; // some browsers send a last empty position
    const dt = Math.max(1, event.timeStamp - this.last.timeStamp) / 1000;
    const moved = Math.hypot(event.clientX - this.last.clientX, event.clientY - this.last.clientY);
    if (!moved) return; // dragover repeats while nothing moves
    const blend = 1 - Math.exp(-dt / 0.03);
    this.speed.x += ((event.clientX - this.last.clientX) / dt - this.speed.x) * blend;
    this.speed.y += ((event.clientY - this.last.clientY) / dt - this.speed.y) * blend;
    this.last = event;
    this.movedAt = this.time;
    this.x.set(event.clientX);
    this.y.set(event.clientY);
    this.hang.pull(this.speed.x, this.speed.y, 0.65 + clamp((this.full.width / 2 - this.grab.x) / this.full.width, -0.5, 0.5) * 0.7, 11);
    const zone = event.target.closest?.('[data-dropzone]');
    this.over(zone?.contains(this.row) ? null : zone); // over its own place it is simply going home
    this.wake();
  }
  over(node) {
    if (this.zone?.node === node) return;
    this.zone?.aim(false);
    this.zone = node ? new Zone(node) : null;
    this.zone?.aim(true);
    this.size.to(node ? 0.72 : 1);
  }
  step() {
    if (this.held && this.time - (this.movedAt || 0) > 0.05) this.hang.calm();
    if (this.zone && this.taken && this.size.x < 0.12) { this.zone.swallow(); this.zone = null; delete this.row.dataset.carried; }
  }
  release(taken) {
    this.held = false;
    this.hang.drop();
    if (taken && this.zone) {
      this.taken = true;
      this.size.tune(0.3, 1).to(0.05);
      const box = this.zone.node.getBoundingClientRect(); // into its heading, or its middle when it is small
      this.x.tune(0.3, 0.9).to(clamp(this.x.x, box.left + 40, box.right - 40));
      this.y.tune(0.3, 0.9).to(Math.min(box.top + 30, box.top + box.height / 2));
    } else {
      this.over(null);
      const box = this.row.isConnected ? this.row.getBoundingClientRect() : this.full;
      this.size.to(1);
      this.w.to(box.width);
      this.x.to(box.left + this.grab.x);
      this.y.to(box.top + this.grab.y);
      if (Math.abs(this.speed.x) + Math.abs(this.speed.y) > 60 && this.time - this.movedAt < 0.08) { this.x.v = this.speed.x; this.y.v = this.speed.y; }
    }
    this.wake();
  }
  draw() {
    const { x, y, w, size, hang, grab, full } = this;
    const at = grab.x * (w.x / full.width); // the held point stays the same share of the way along as it gathers
    const up = clamp(hang.up.x, 0, 1.2);
    this.card.style.transformOrigin = `${at}px ${grab.y}px`;
    this.card.style.transform = `translate(${x.x - at}px, ${y.x - grab.y}px) scale(${Math.max(0.05, size.x) * (1 + hang.up.x * 0.045)}) rotate(${hang.z.x}deg)`;
    this.face.style.width = `${w.x}px`;
    this.face.style.transform = `perspective(560px) rotateX(${hang.rx.x * 1.2}deg) rotateY(${hang.ry.x * 0.5}deg)`;
    this.face.style.boxShadow = `var(--glass-shadow-edge), ${-hang.ry.x * 0.7}px ${1 + up * 16}px ${5 + up * 26}px ${-up * 5}px rgba(var(--cast-rgb), ${0.08 + up * 0.18})`;
    if (this.taken && size.x < 0.12) this.card.style.visibility = 'hidden';
  }
  rest() {
    this.host.remove();
    delete this.row.dataset.carried;
  }
}

// Call from onDragStart. scope: the class names the row's own styles need around it.
export function carryRow(event, scope = '') {
  if (still() || !blank?.complete || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  event.dataTransfer.setDragImage(blank, 0, 0);
  const carried = new Carried(event.currentTarget, event.nativeEvent || event, scope);
  const follow = move => carried.move(move);
  const finish = taken => {
    document.removeEventListener('dragover', follow, true);
    window.removeEventListener('dragend', ended, true);
    window.removeEventListener('drop', dropped);
    window.removeEventListener('pointermove', over, true);
    carried.release(taken);
  };
  const ended = end => finish(end.dataTransfer?.dropEffect !== 'none');
  // A row that has left the page (it moved, or the page changed) never says its drag ended. The drop does, and so does the
  // first ordinary move of the mouse, which the browser holds back while something is dragged.
  const dropped = drop => finish(drop.defaultPrevented);
  const over = move => { if (!move.buttons) finish(false); };
  document.addEventListener('dragover', follow, true);
  window.addEventListener('dragend', ended, true);
  window.addEventListener('drop', dropped);
  window.addEventListener('pointermove', over, true);
}
