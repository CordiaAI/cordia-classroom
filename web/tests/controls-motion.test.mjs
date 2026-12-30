// The motion engine (lib/physics) and the parts whose movement decides something: what a thrown tab chooses. How
// it all looks on the real pages is checked by tests/qa/controls-motion-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let now = 1000;
let calm = false;
performance.now = () => now;
globalThis.requestAnimationFrame = () => 1;
globalThis.window = { matchMedia: () => ({ get matches() { return calm; } }), addEventListener() {}, removeEventListener() {} };
const { Mover, Spring, rubber } = await import('../lib/physics/engine.mjs');
const { TabsMotion } = await import('../lib/physics/tabs.mjs');

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const node = more => ({
  style: { setProperty() {}, removeProperty() {} }, dataset: {}, offsetLeft: 0, offsetTop: 0, offsetWidth: 200, offsetHeight: 48,
  addEventListener() {}, removeEventListener() {}, removeAttribute() {}, setAttribute() {}, querySelectorAll: () => [], getContext: () => null, ...more,
});
// ms of the clock and the engine together, a frame at a time
function run(mover, ms) { for (let t = 0; t < ms; t += 1000 / 60) { now += 1000 / 60; mover.advance(1 / 60); } }

test('elastic pull follows at first, gives less and less, and never passes its limit', () => {
  assert.equal(rubber(0, 20), 0);
  const steps = [10, 20, 40, 80, 1000].map(over => rubber(over, 20));
  steps.reduce((before, next) => { assert.ok(next > before && next < 20); return next; }, 0);
  assert.ok(steps[1] - steps[0] < steps[0]);
  assert.equal(rubber(-40, 20), -steps[2]);
});

test('a spring arrives exactly, and turned round halfway it carries on from the place and speed it had', () => {
  const spring = new Spring(0, 0.3, 0.7).to(100);
  for (let i = 0; i < 24; i += 1) spring.step(1 / 240);
  const { x, v } = spring;
  assert.ok(x > 5 && x < 95 && v > 0);
  spring.to(0);
  spring.step(1 / 240);
  assert.ok(Math.abs(spring.x - x) < 3 && spring.v > 0, 'no jump: it is still going the old way');
  for (let i = 0; i < 480; i += 1) spring.step(1 / 240);
  assert.deepEqual([spring.x, spring.v], [0, 0]);
});

test('a mover rests by itself once everything is there, and with reduced motion it is there on the next frame', () => {
  class Dot extends Mover { constructor() { super(); this.x = this.spring(0, 0.3, 0.7); this.rests = 0; } draw() {} rest() { this.rests += 1; } }
  const dot = new Dot();
  dot.x.to(50);
  run(dot, 100);
  assert.equal(dot.rests, 0);
  while (dot.busy()) run(dot, 17);
  assert.equal(dot.x.x, 50);
  assert.equal(dot.rests, 1);
  calm = true;
  dot.x.to(0);
  run(dot, 1);
  assert.equal(dot.x.x, 0);
  calm = false;
});

function tabs() {
  const segments = [0, 1, 2, 3].map(i => node({ offsetLeft: i * 100, offsetWidth: 100, offsetHeight: 36 }));
  const moving = new TabsMotion(node(), node({ firstChild: node() }));
  moving.measure(segments);
  moving.place(1);
  return moving;
}

test('a dragged tab chooses the segment it ends on, a throw carries it further, and it gives at the ends', () => {
  const dragged = tabs();
  dragged.press(); dragged.drag(150, 0); dragged.drag(290, 0); run(dragged, 200);
  assert.equal(dragged.release(0), 2);
  const thrown = tabs();
  thrown.press(); thrown.drag(150, 0); thrown.drag(200, 1500); run(thrown, 50);
  assert.ok(thrown.release(1500) >= 2);
  const past = tabs();
  past.press(); past.drag(150, 0); past.drag(2000, 0); run(past, 600);
  assert.ok(past.right.x > 400 && past.right.x < 440, `${past.right.x}`);
  assert.equal(past.release(0), 3);
});

test('the gleam on the chosen tab shows on the way and is out at rest, so it never dims the word', () => {
  const moving = tabs();
  moving.go(3); run(moving, 80);
  assert.ok(Number(moving.pill.firstChild.style.opacity) > 0.5);
  run(moving, 3000);
  assert.equal(Number(moving.pill.firstChild.style.opacity), 0);
  moving.go(0); run(moving, 80);
  moving.place(2); // a key, before it lands
  assert.equal(Number(moving.pill.firstChild.style.opacity), 0);
});

test('a tab that cannot be chosen is passed over', () => {
  const moving = tabs();
  moving.press(); moving.drag(150, 0); moving.drag(250, 0); run(moving, 200);
  const blocked = moving.seg[2].node;
  assert.notEqual(moving.release(0, each => each !== blocked), 2);
});

