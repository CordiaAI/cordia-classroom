// The numbers behind the shared controls' motion (lib/motionMath.mjs) and what must stay true of the held delete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { glideFrames, rubberBand, springStep, tiltFor } from '../lib/motionMath.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const parts = frame => {
  const [, x, sx, sy] = frame.transform.match(/translate\((-?[\d.]+)px, .*scale\((-?[\d.]+), (-?[\d.]+)\)/).map(Number);
  return { x, sx, sy };
};

test('elastic pull follows at first, gives less and less, and never passes its limit', () => {
  assert.equal(rubberBand(0, 20), 0);
  const steps = [10, 20, 40, 80, 1000].map(over => rubberBand(over, 20));
  steps.reduce((before, now) => { assert.ok(now > before && now < 20); return now; }, 0);
  assert.ok(steps[1] - steps[0] < steps[0]);
  assert.equal(rubberBand(-40, 20), -steps[2]);
});

test('a glide starts where the thumb is, ends exactly in place, and keeps its volume on the way', () => {
  const frames = glideFrames({ from: { x: 0, sx: 1, sy: 1 }, to: 18, width: 20, stretch: 0.28, squash: 0.14 }).map(parts);
  assert.deepEqual(frames[0], { x: 0, sx: 1, sy: 1 });
  assert.deepEqual(frames.at(-1), { x: 18, sx: 1, sy: 1 });
  for (const { sx, sy } of frames) assert.ok(Math.abs(sx * sy - 1) < 0.001);
  assert.ok(Math.max(...frames.map(f => f.sx)) > 1.2, 'it stretches');
  assert.ok(Math.min(...frames.map(f => f.sx)) < 0.9, 'it lands squashed');
});

test('a glide turned round halfway starts from the place and shape it had', () => {
  const [first] = glideFrames({ from: { x: 9, sx: 1.2, sy: 0.8333 }, to: 0, width: 20, stretch: 0.28, squash: 0.14 }).map(parts);
  assert.deepEqual(first, { x: 9, sx: 1.2, sy: 0.8333 });
});

test('the thumb never leaves its track while it squashes', () => {
  for (const [from, to] of [[0, 18], [18, 0]]) {
    for (const { x, sx } of glideFrames({ from: { x: from, sx: 1, sy: 1 }, to, width: 20, stretch: 0.28, squash: 0.14 }).map(parts)) {
      const middle = 2 + x + 10;
      assert.ok(middle - (20 * sx) / 2 > -1 && middle + (20 * sx) / 2 < 43, `${x} ${sx}`);
    }
  }
});

test('a drag leans with its speed up to a limit, and the spring brings it back to level', () => {
  assert.equal(tiltFor(0, 8), 0);
  assert.equal(tiltFor(50, 8), 8);
  assert.equal(tiltFor(-50, 8), -8);
  let state = { angle: 8, speed: 0 };
  for (let frame = 0; frame < 60; frame += 1) state = springStep(state, 0, 16);
  assert.ok(Math.abs(state.angle) < 0.05 && Math.abs(state.speed) < 0.5);
});

test('hold to delete keeps the dialog, and only deletes that cannot be undone are held', () => {
  const dialog = read('components/ConfirmDialog.js');
  assert.match(dialog, /hold = confirmLabel === 'Delete'/);
  assert.match(dialog, /ref=\{cancelRef\}/);
  assert.match(dialog, /cancelRef\.current\?\.focus\(\)/);
  assert.doesNotMatch(read('components/ConnectorsSettings.js'), /\bhold\b/);
});

test('a second press counts only after the button has asked for it for half a second', () => {
  const button = read('components/HoldButton.js');
  assert.match(button, /const ASK_AFTER = 500;/);
  assert.match(button, /useEffect\(\(\) => \{\n    if \(!asking\) return undefined;\n    askedAt\.current = performance\.now\(\)/);
  assert.match(button, /performance\.now\(\) - askedAt\.current >= ASK_AFTER\) confirm\(\)/);
});
