// The motion engine (lib/physics) and the parts whose movement decides something: what a thrown tab chooses, and when
// a held delete goes through. How it all looks on the real pages is checked by tests/qa/controls-motion-check.cjs.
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
const { HoldDelete } = await import('../lib/physics/holdDelete.mjs');
const { place, point } = await import('../lib/physics/paper.mjs');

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

test('a tab that cannot be chosen is passed over', () => {
  const moving = tabs();
  moving.press(); moving.drag(150, 0); moving.drag(250, 0); run(moving, 200);
  const blocked = moving.seg[2].node;
  assert.notEqual(moving.release(0, each => each !== blocked), 2);
});

function hold() {
  const phases = [];
  now += 5000;
  const parts = { item: node(), canvas: node(), button: node({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 48, width: 200, height: 48 }) }), red: node() };
  const made = new HoldDelete(parts, phase => phases.push(phase));
  now += 1000;
  return { made, phases };
}
const inside = { ok: true, inside: true };

test('hold to delete: held to the end it goes, let go early it stays', () => {
  const { made, phases } = hold();
  made.press(); run(made, 600); made.lift(inside);
  assert.ok(!made.gone);
  run(made, 1500);
  assert.equal(made.fill.x, 0);
  assert.deepEqual(phases, []);
  made.press(); run(made, 900);
  assert.ok(made.gone);
  run(made, 1600);
  assert.deepEqual(phases, ['gone', 'undo']);
  made.restore(); run(made, 1500);
  assert.ok(!made.gone && made.out === 0);
  assert.equal(phases.at(-1), 'hold');
});

test('hold to delete: a quick double tap cannot delete, a second press after the words changed can', () => {
  const { made, phases } = hold();
  const tap = () => { made.press(); run(made, 60); made.lift(inside); };
  tap(); run(made, 120); tap();
  assert.ok(!made.gone);
  assert.deepEqual(phases, ['ask']);
  run(made, 600); tap();
  assert.ok(made.gone);

  const late = hold();
  late.made.press(); run(late.made, 60); late.made.lift(inside);
  run(late.made, 4700);
  assert.deepEqual(late.phases, ['ask', 'hold'], 'it stops asking');
});

test('hold to delete: sliding off or losing the touch deletes nothing; with reduced motion one plain press does it', () => {
  const { made } = hold();
  made.press(); run(made, 400); made.slide({ inside: false }); run(made, 900);
  assert.ok(!made.gone);
  made.press(); run(made, 60); made.lift({ ok: false, inside: true }); run(made, 900);
  assert.ok(!made.gone && !made.asked);
  calm = true;
  made.press(); run(made, 20);
  assert.ok(!made.gone, 'not before it is let go');
  made.lift(inside); run(made, 50);
  assert.ok(made.gone);
  calm = false;
});

test('the paper lies exactly over its row before it moves, and is all inside the button at the end', () => {
  const s = { w: 352, h: 56, to: 230, by: 120, hold: 0, out: 0, strain: 0, t: 0 };
  const o = {};
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    place(point(u, v, 7, true), s, o);
    assert.ok(Math.abs(o.x - u * s.w) < 1e-6 && Math.abs(o.y - v * s.h) < 1e-6 && Math.abs(o.z) < 1e-6);
  }
  for (let n = 0; n < 60; n += 1) {
    place(point((n % 10) / 9, Math.floor(n / 10) / 5, n, false), { ...s, hold: 1, out: 1 }, o);
    assert.ok(Math.abs(o.x - s.to) < 24 && o.y > s.by && o.y < s.by + 52, `${o.x} ${o.y}`);
  }
});

test('a delete from a dialog is held and can be undone; what can simply be put back stays a tap', () => {
  for (const file of ['pages/library.js', 'pages/guide/[id].js', 'pages/lecture/[id].js', 'components/ClassProject.js', 'components/ClassPageLegacy.js', 'components/AIChatWidget.js', 'components/MemorySettings.js']) {
    assert.match(read(file), /<DeleteDialog/, file);
    assert.doesNotMatch(read(file), /ConfirmDialog/, file);
  }
  for (const file of ['components/ConnectorsSettings.js', 'components/ConnectedApps.js']) assert.match(read(file), /<ConfirmDialog/, file);
  const dialog = read('components/DeleteDialog.js');
  assert.match(dialog, /data-dialog-start onClick=\{close\}/, 'the safe button has the focus');
  assert.match(dialog, /setTimeout\(\(\) => closing\.current\(\), UNDO_MS\)/);
  assert.match(dialog, /if \(event\.detail === 0\) motion\.finish\(\)/, 'Enter, Space and a screen reader press it');
});
