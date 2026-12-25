import { springStep, tiltFor } from './motionMath.mjs';
import { prefersReducedMotion } from './motion';

const NO_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
let blank = null; // loaded ahead: a drag image has to be ready when the drag starts
if (typeof window !== 'undefined') { blank = new Image(); blank.src = NO_IMAGE; }

// A dragged thing leans with its speed and swings back to level when it slows or is let go. apply(degrees) draws it.
//   moved(position)  on every pointer move, along the axis that leans it
//   drop()           let go: it settles and stops
// With reduced motion it never leans.
export function createTilt(apply, most = 8) {
  let state = { angle: 0, speed: 0 };
  let target = 0;
  let last = null;
  let held = true;
  let frame = 0;
  let before = 0;
  const still = prefersReducedMotion();

  function tick(now) {
    state = springStep(state, target, before ? now - before : 16);
    before = now;
    target *= 0.86; // a pointer that stops sends nothing: the lean runs out by itself
    if (Math.abs(state.angle) < 0.05 && Math.abs(state.speed) < 0.5 && Math.abs(target) < 0.05) {
      state = { angle: 0, speed: 0 };
      frame = 0;
      before = 0;
      apply(0);
      return;
    }
    apply(state.angle);
    frame = requestAnimationFrame(tick);
  }
  return {
    moved(position) {
      if (still || !held) return;
      const now = performance.now();
      if (last && now > last.now) {
        target = target * 0.4 + tiltFor((position - last.position) / (now - last.now), most) * 0.6;
        if (!frame) frame = requestAnimationFrame(tick);
      }
      last = { position, now };
    },
    drop() { held = false; target = 0; },
    stop() { held = false; cancelAnimationFrame(frame); },
  };
}

// The card that follows the pointer while a row is dragged with the browser's own drag and drop, in place of the
// browser's flat, half-clear picture of the row: it leans with the drag, then drops into place or, when nothing took
// it, goes back to its row. Mouse only, and not with reduced motion: there the browser's picture stays.
// Call from onDragStart with the row, its title and its icon's <svg>.
export function dragCard(event, { title, icon }) {
  if (prefersReducedMotion() || !blank?.complete || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const row = event.currentTarget;
  const home = row.getBoundingClientRect();
  event.dataTransfer.setDragImage(blank, 0, 0);

  const card = document.createElement('div');
  card.className = 'c-drag-card';
  card.setAttribute('aria-hidden', 'true');
  const face = document.createElement('div');
  if (icon) face.append(icon.cloneNode(true));
  const name = document.createElement('span');
  name.textContent = title;
  face.append(name);
  card.append(face);
  document.body.append(card);

  const place = (x, y) => { card.style.transform = `translate(${x}px, ${y}px)`; };
  const tilt = createTilt(degrees => { face.style.rotate = `${degrees}deg`; }, 9);
  let at = { x: event.clientX, y: event.clientY };
  place(at.x, at.y);
  const follow = move => {
    if (!move.clientX && !move.clientY) return; // some browsers send a last empty position
    at = { x: move.clientX, y: move.clientY };
    place(at.x, at.y);
    tilt.moved(at.x);
  };
  const end = finish => {
    document.removeEventListener('dragover', follow, true);
    window.removeEventListener('dragend', end, true);
    tilt.drop();
    const taken = finish.dataTransfer?.dropEffect !== 'none';
    const back = row.isConnected ? row.getBoundingClientRect() : home;
    const to = taken ? at : { x: back.left + 24, y: back.top + back.height / 2 };
    const leaving = card.animate([
      { transform: `translate(${at.x}px, ${at.y}px)`, opacity: 1 },
      { transform: `translate(${to.x}px, ${to.y}px) scale(${taken ? 0.9 : 1})`, opacity: 0 },
    ], { duration: taken ? 180 : 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' });
    leaving.onfinish = () => { tilt.stop(); card.remove(); };
  };
  document.addEventListener('dragover', follow, true);
  window.addEventListener('dragend', end, true);
}
