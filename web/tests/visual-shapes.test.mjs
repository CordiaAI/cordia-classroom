import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSpec, KINDS_ALL, outlineArea } from '../lib/visualSpec.mjs';
import { checkVisual, describeVisual } from '../lib/server/visualCheck.mjs';

const scene = objects => cleanSpec({ kind: 'scene3d', title: 't', alt: 'a', scene: { objects, links: [] } }, KINDS_ALL);

test('tube, lathe and extrude parts keep their paths', () => {
  const spec = scene([
    { shape: 'tube', size: [0.1], points: [[0, 0, 0], [1, 1, 0], [1, 1, 0], [2, 0, 1]], color: 'c1' },
    { shape: 'lathe', profile: [[0, 0], [0.5, 0.2], [0.4, 1], [0, 1.1]], color: 'metal', finish: 'metal' },
    { shape: 'extrude', size: [0.2], outline: [[0, 0], [2, 0], [2, 1], [0, 1]], color: 'grey', finish: 'gloss' },
  ]);
  const [tube, lathe, extrude] = spec.scene.objects;
  assert.equal(tube.points.length, 3, 'repeated point dropped');
  assert.equal(lathe.profile.length, 4);
  assert.equal(lathe.finish, 'metal');
  assert.equal(extrude.outline.length, 4);
  assert.equal(extrude.finish, 'gloss');
});

test('broken paths are dropped, not drawn', () => {
  const spec = scene([
    { shape: 'tube', size: [0.1], points: [[0, 0, 0], [0, 0, 0]] }, // one point
    { shape: 'lathe', profile: [[0, 0], [0, 1]] }, // no radius: nothing to turn
    { shape: 'lathe', profile: [[-1, 0], [1, 1]] }, // negative radius
    { shape: 'extrude', outline: [[0, 0], [1, 1], [2, 2]] }, // a line, no area
    { shape: 'extrude', outline: 'square' },
    { shape: 'sphere', size: [1] },
  ]);
  assert.deepEqual(spec.scene.objects.map(item => item.shape), ['sphere']);
  assert.equal(outlineArea([[0, 0], [2, 0], [2, 1], [0, 1]]), 2);
});

test('motion is read, bounded and never combined with an orbit', () => {
  const spec = scene([
    { shape: 'cylinder', size: [0.5, 0.8], position: [0, 2, 0], motion: { type: 'slide', axis: 'y', distance: 1.2, seconds: 1, phase: 0.5 } },
    { shape: 'box', size: [1, 0.2, 0.2], motion: { type: 'spin', axis: 'z', seconds: 0.1, about: [0, 0, 0] } },
    { shape: 'box', size: [1, 0.2, 0.2], motion: { type: 'slide', axis: 'y' } }, // no distance
    { shape: 'sphere', size: [0.2], orbit: { center: [0, 0, 0], radius: 2 }, motion: { type: 'spin', axis: 'y' } },
    { shape: 'sphere', size: [0.2], motion: { type: 'wobble', axis: 'y' } },
  ]);
  const [piston, crank, still, orbiting, unknown] = spec.scene.objects;
  assert.deepEqual(piston.motion, { type: 'slide', axis: [0, 1, 0], seconds: 1, phase: 0.5, distance: 1.2 });
  assert.equal(crank.motion.seconds, 0.4, 'too fast is slowed to a readable speed');
  assert.deepEqual(crank.motion.about, [0, 0, 0]);
  assert.equal(still.motion, undefined);
  assert.equal(orbiting.motion, undefined);
  assert.equal(unknown.motion, undefined);
});

test('a cylinder may taper, and the checker and fact check understand the new parts', () => {
  const spec = scene([
    { shape: 'cylinder', size: [0.3, 1, 0.6], label: 'Bore' },
    { shape: 'tube', size: [0.05], points: [[0, 0, 0], [0, 3, 0]], label: 'Backbone' },
    { shape: 'cylinder', size: [0.4, 0.6], position: [0, 3, 0], label: 'Piston', motion: { type: 'slide', axis: 'y', distance: 1, seconds: 1 } },
  ]);
  assert.deepEqual(spec.scene.objects[0].size, [0.3, 1, 0.6]);
  const { spec: checked, problems } = checkVisual(spec);
  assert.deepEqual(problems, []);
  assert.equal(checked.scene.objects.length, 3);
  assert.match(describeVisual(spec), /Moving parts: Piston slides 1 along \[0, 1, 0\]/);
});
