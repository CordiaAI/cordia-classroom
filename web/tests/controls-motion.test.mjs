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
globalThis.document = { addEventListener() {}, removeEventListener() {} };
const { Mover, Spring, rubber } = await import('../lib/physics/engine.mjs');
const { TabsMotion } = await import('../lib/physics/tabs.mjs');
const { HoldDelete } = await import('../lib/physics/holdDelete.mjs');
const { frame, place, point } = await import('../lib/physics/paper.mjs');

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

function hold() {
  const phases = [];
  let done = 0;
  const parts = { item: node(), canvas: node({ getContext: () => null }), button: node(), red: node() };
  const made = new HoldDelete(parts, { onPhase: phase => phases.push(phase), onDone: () => { done += 1; } });
  return { made, phases, done: () => done };
}
const inside = { ok: true, inside: true };

test('hold to delete: held to the end it goes, once; let go early it opens out again and stays', () => {
  const { made, phases, done } = hold();
  made.press(); run(made, 600);
  assert.ok(made.hold.x > 0.4, 'it crumples as it is held');
  made.lift(inside);
  let past = 0;
  for (let i = 0; i < 90; i += 1) { run(made, 16); past = Math.min(past, made.hold.x); }
  assert.ok(past < -0.02, 'it pops open a little past flat');
  run(made, 1500);
  assert.ok(!made.gone && made.fill.x === 0 && made.hold.x === 0);
  assert.deepEqual(phases, []);
  made.press(); run(made, 900);
  assert.ok(made.gone);
  run(made, 1600);
  assert.deepEqual(phases, ['gone']);
  assert.equal(done(), 1);
});

test('hold to delete: no tap deletes, however many; it says to keep holding, and then stops saying it', () => {
  const { made, phases, done } = hold();
  for (let i = 0; i < 6; i += 1) { made.press(); run(made, 60); made.lift(inside); run(made, 120 * i); }
  assert.ok(!made.gone);
  assert.deepEqual(phases, ['keep']);
  run(made, 2800);
  assert.deepEqual(phases, ['keep', 'hold']);
  assert.equal(done(), 0);
});

test('hold to delete: sliding off or losing the touch deletes nothing; the keyboard presses it; with reduced motion one plain press does, but no double tap', () => {
  const { made } = hold();
  made.press(); run(made, 400); made.slide({ inside: false }); run(made, 900);
  made.press(); run(made, 60); made.lift({ ok: false, inside: true }); run(made, 900);
  assert.ok(!made.gone && !made.saying);
  const keyed = hold();
  keyed.made.finish(); keyed.made.finish(); run(keyed.made, 2000);
  assert.equal(keyed.done(), 1);
  // Left right after it said it is gone: it still goes. Left while it was on its way: it stays.
  const left = hold();
  left.made.finish(); while (!left.made.landed) run(left.made, 16);
  left.made.destroy(); left.made.destroy();
  assert.equal(left.done(), 1);
  const shut = hold();
  shut.made.finish(); while (!shut.made.landed) run(shut.made, 16);
  shut.made.tell(); shut.made.destroy(); // the page closed or hidden: tell() is what those events call
  assert.equal(shut.done(), 1);
  const early = hold();
  early.made.finish(); run(early.made, 200); early.made.destroy();
  assert.equal(early.done(), 0);
  calm = true;
  const quiet = hold();
  quiet.made.press(); run(quiet.made, 60); quiet.made.lift(inside); run(quiet.made, 600);
  assert.ok(!quiet.made.gone, 'the second tap of a double tap');
  quiet.made.press(); run(quiet.made, 60); quiet.made.lift({ ok: true, inside: false });
  assert.ok(!quiet.made.gone, 'let go beside it');
  quiet.made.press(); quiet.made.lift(inside); run(quiet.made, 800);
  assert.equal(quiet.done(), 1);
  calm = false;
});

test('the paper lies exactly over its row before it moves, is all inside the button at the end, and never jumps between', () => {
  const s = { w: 352, h: 56, to: 230, by: 120, hold: 0, out: 0 };
  const at = (p, more) => place(p, { ...s, ...more }, frame({ ...s, ...more }), {});
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const o = at(point(u, v, 7, true), {});
    assert.ok(Math.abs(o.x - u * s.w) < 1e-6 && Math.abs(o.y - v * s.h) < 1e-6 && Math.abs(o.z) < 1e-6);
  }
  for (let n = 0; n < 60; n += 1) {
    const p = point((n % 10) / 9, Math.floor(n / 10) / 5, n, false);
    const end = at(p, { hold: 1, out: 1 });
    assert.ok(Math.abs(end.x - s.to) < 24 && end.y > s.by && end.y < s.by + 52, `${end.x} ${end.y}`);
    let before = null;
    for (let i = 0; i <= 200; i += 1) {
      const o = at(p, i <= 100 ? { hold: i / 100 } : { hold: 1, out: (i - 100) / 100 });
      if (before) assert.ok(Math.hypot(o.x - before.x, o.y - before.y, o.z - before.z) < 16, `point ${n} at ${i}`);
      before = o;
    }
  }
});

// Every place that deletes something of the student's asks with this dialog. What only takes a link or a setting away
// keeps the plain question (components/ConfirmDialog.js).
test('a delete anywhere asks to be held; the safe button has the focus', () => {
  for (const file of ['pages/library.js', 'pages/home.js', 'pages/guide/[id].js', 'pages/lecture/[id].js', 'components/ClassProject.js', 'components/ClassPageLegacy.js', 'components/SidebarChats.js', 'components/AIChatWidget.js', 'components/TutorMessages.js', 'components/MemorySettings.js', 'components/SavedRecordings.js', 'components/OutlineEditor.js', 'components/AssignmentSheet.js', 'components/assistant/AssistantData.js', 'components/assistant/AssistantPersonality.js']) {
    const text = read(file);
    assert.match(text, /askDelete\(\{/, file);
    assert.match(text, /\{deleteDialog\}/, `${file} draws it`);
    assert.match(text, /const \[askDelete, deleteDialog\] = useDeleteDialog\(\);/, `${file} has it`);
    assert.doesNotMatch(text, /ConfirmDialog/, file);
  }
  for (const file of ['components/ConnectorsSettings.js', 'components/ConnectedApps.js']) assert.match(read(file), /<ConfirmDialog/, file);
  const dialog = read('components/DeleteDialog.js');
  assert.match(dialog, /cancel\.current\.focus/);
  assert.match(dialog, /event\.detail === 0 \|\| madeUp\.current\) motion\.current\.finish\(\)/, 'Enter, Space and a screen reader press it');
});
