// Richer 3D parts (12-21, Jude's car engine came out as grey rods and boxes): prisms, coils, gears, ids and
// parts joined between two moving parts (lib/visualSpec.mjs, drawn by components/visuals/Scene3D.js), and the
// explorer's Model this part, which the server draws itself (never left to the model).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanSpec, KINDS_ALL } from '../lib/visualSpec.mjs';
import { partAsks } from '../lib/modelExplorer.mjs';
import { checkVisual } from '../lib/server/visualCheck.mjs';

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const scene = objects => cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects } }, KINDS_ALL).scene;

test('a prism, a coil and a gear keep what shapes them, within limits', () => {
  const [nut, spring, gear, bad] = scene([
    { shape: 'cylinder', size: [0.6, 0.4], sides: 6, label: 'Hex nut' },
    { shape: 'coil', size: [0.3, 0.04, 1.2], turns: 9, label: 'Valve spring' },
    { shape: 'gear', size: [1, 0.2], teeth: 32, hole: 0.3, label: 'Timing gear' },
    { shape: 'gear', size: [1, 0.2], teeth: 500, hole: 5 },
  ]).objects;
  assert.equal(nut.sides, 6);
  assert.equal(spring.turns, 9);
  assert.deepEqual([gear.teeth, gear.hole], [32, 0.3]);
  assert.equal(bad.teeth, 80, 'teeth are capped');
  assert.equal(bad.hole, 0.7, 'a hole is held inside the tooth roots');
  assert.equal(scene([{ shape: 'cylinder', size: [1, 1] }]).objects[0].sides, undefined, 'a plain cylinder stays round');
});

test('a part joined between two named parts keeps the join; a bad join is dropped; a repeated join joins copy n of each end', () => {
  const objects = scene([
    { shape: 'cylinder', id: 'pin', size: [0.1, 0.3], position: [0, -1, 0.4], motion: { type: 'spin', axis: 'z', about: [0, -1, 0], seconds: 1 } },
    { shape: 'cylinder', id: 'piston', size: [0.5, 0.6], position: [0, 1, 0], motion: { type: 'slide', axis: 'y', distance: 0.8, seconds: 1 } },
    { shape: 'box', size: [0.12, 2, 0.08], label: 'Connecting rod', motion: { type: 'join', from: 'pin', to: 'piston' }, repeat: { count: 4, step: [1, 0, 0] } },
    { shape: 'box', size: [0.1, 1, 0.1], motion: { type: 'join', from: 'pin', to: 'pin' } },
  ]).objects;
  assert.equal(objects.length, 7, 'the joined rod is copied 4 times');
  assert.deepEqual(objects.slice(2, 6).map(item => item.motion), [
    { type: 'join', from: 'pin', to: 'piston' }, { type: 'join', from: 'pin#2', to: 'piston#2' },
    { type: 'join', from: 'pin#3', to: 'piston#3' }, { type: 'join', from: 'pin#4', to: 'piston#4' },
  ]);
  assert.deepEqual(objects.slice(2, 6).map(item => item.label), ['Connecting rod', '', '', ''], 'labelled once');
  assert.equal(objects[6].motion, undefined, 'a part joined to itself has no join');
  assert.equal(objects[0].id, 'pin');
  const copies = scene([{ shape: 'box', id: 'blade', size: [0.1, 1, 0.02], repeat: { count: 3, axis: 'z' } }]).objects;
  assert.deepEqual(copies.map(item => item.id), ['blade', 'blade#2', 'blade#3'], 'each copy of a named part has its own name');
  // Four pistons, four crank pins and four rods written as three parts: every rod finds both its ends.
  const engine = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [
    { shape: 'cylinder', id: 'piston', size: [0.4, 0.5], position: [-1.5, 1, 0], motion: { type: 'slide', axis: 'y', distance: 0.5, seconds: 1 }, repeat: { count: 4, step: [1, 0, 0], phase_step: 0.25 } },
    { shape: 'cylinder', id: 'pin', size: [0.1, 0.3], position: [-1.5, -1, 0.3], motion: { type: 'spin', axis: 'x', about: [-1.5, -1, 0], seconds: 1 }, repeat: { count: 4, step: [1, 0, 0], phase_step: 0.25 } },
    { shape: 'box', size: [0.1, 2, 0.1], label: 'Connecting rod', motion: { type: 'join', from: 'piston', to: 'pin' }, repeat: { count: 4 } },
  ] } }, KINDS_ALL);
  const built = checkVisual(engine).spec.scene.objects;
  assert.equal(built.filter(item => item.motion?.type === 'join').length, 4, 'no rod is dropped as dangling');
});

test('a joined rod labelled as a connector is not snapped or flagged as a loose stick', () => {
  const spec = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [
    { shape: 'sphere', id: 'a', size: [0.2], position: [0, 0, 0] },
    { shape: 'sphere', id: 'b', size: [0.2], position: [0, 2, 0] },
    { shape: 'cylinder', size: [0.05, 2], position: [5, 5, 5], label: 'Connecting rod', motion: { type: 'join', from: 'a', to: 'b' } },
  ] } }, KINDS_ALL);
  const { spec: checked, problems } = checkVisual(spec);
  assert.deepEqual(problems, []);
  assert.equal(checked.scene.objects.length, 3);
});

test('the renderer draws the new shapes, rounds box edges and moves joined parts with reduced motion too', () => {
  const scene3d = source('components/visuals/Scene3D.js');
  assert.match(scene3d, /RoundedBoxGeometry/);
  assert.match(scene3d, /case 'coil'/);
  assert.match(scene3d, /case 'gear'/);
  assert.match(scene3d, /CylinderGeometry\(a, c, b, sides \|\| 48\)/);
  // The joins are placed outside the reduced-motion branch.
  const draw = scene3d.slice(scene3d.indexOf('const draw = time =>'));
  assert.ok(draw.indexOf('placeJoins();') > draw.indexOf('for (const item of orbiting)'));
  assert.match(scene3d, /placeJoins\(\); \/\/ in place before the view is measured\n\s*fit\(\);/);
  assert.match(scene3d, /item\.mesh\.visible = Boolean\(from && to\)/);
});

test('a label with no leader sits only over its own part', () => {
  const scene3d = source('components/visuals/Scene3D.js');
  assert.match(scene3d, /const onOwnPart = /);
  assert.match(scene3d, /const usable = index => \(index > 0 \|\| own\) && free/);
});

test('Model this part is a press the server draws, the other asks stay ordinary messages', () => {
  const asks = partAsks('Threaded section', 'Spark Plug Metal Shell Parts');
  assert.equal(asks.find(item => item.key === 'model').make, 'visual');
  assert.equal(asks.find(item => item.key === 'quiz').make, undefined);
  assert.match(source('components/visuals/ModelExplorer.js'), /onAsk\(item\.text, item\.make \? \{ make: item\.make \} : undefined\)/);
  assert.match(source('lib/useTutorChat.js'), /\.\.\.\(make === 'visual' \? \{ make: 'visual' \} : \{\}\)/);
});

test('the build prompt names the new shapes and the plan asks a detailed model for sub-parts', () => {
  const prompt = source('lib/server/claudeVisual.mjs');
  assert.match(prompt, /"coil" \| "gear"/);
  assert.match(prompt, /"type": "join", "from": id, "to": id/);
  assert.match(prompt, /40 to 120 in all, each major part split into the sub-parts/);
  assert.match(prompt, /written as 20 to 35 entries/);
  assert.match(prompt, /joins copy n of each end/);
});

test('four joined rods stay four, and a join with a missing end is left out', () => {
  const ends = [0, 1, 2, 3].flatMap(i => [
    { shape: 'cylinder', id: `pin${i}`, size: [0.1, 0.3], position: [i, -1, 0] },
    { shape: 'cylinder', id: `piston${i}`, size: [0.4, 0.5], position: [i, 1, 0] },
  ]);
  const rods = [0, 1, 2, 3].map(i => ({ shape: 'box', size: [0.1, 2, 0.1], motion: { type: 'join', from: `pin${i}`, to: `piston${i}` } }));
  const spec = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [...ends, ...rods, { shape: 'box', size: [0.1, 2, 0.1], motion: { type: 'join', from: 'pin0', to: 'nowhere' } }] } }, KINDS_ALL);
  assert.equal(spec.scene.objects.filter(item => item.motion?.type === 'join').length, 5, 'cleaning keeps it: its ends may still be streaming in');
  const { spec: checked } = checkVisual(spec);
  assert.equal(checked.scene.objects.filter(item => item.motion?.type === 'join').length, 4, 'the finished model drops the rod to nowhere, and keeps rods left at the same spot');
  assert.equal(checked.scene.objects.filter(item => item.id).length, 8);
});

test('a Model this part press while the Tutor is answering is refused, not queued as text', () => {
  assert.match(source('lib/useTutorChat.js'), /if \(busy && !fromQueue && make\) return \{ ok: false/);
});

test('a model streaming in only ever grows at its end, joins written before their ends included', async () => {
  const { readPartial } = await import('../lib/visualStream.mjs');
  const parts = [
    { shape: 'cylinder', id: 'pin', size: [0.1, 0.3], position: [0, -1, 0] },
    { shape: 'box', size: [0.1, 2, 0.1], motion: { type: 'join', from: 'pin', to: 'piston' } },
    { shape: 'box', size: [2, 1, 1], position: [0, -2, 0], label: 'Block' },
    { shape: 'cylinder', id: 'piston', size: [0.4, 0.5], position: [0, 1, 0] },
  ];
  const full = JSON.stringify({ kind: 'scene3d', title: 'T', alt: 'a', scene: { camera: [6, 4, 8], objects: parts, links: [] } });
  let before = [];
  for (let cut = 20; cut <= full.length; cut += 7) {
    const objects = readPartial(full.slice(0, cut))?.objects || [];
    assert.deepEqual(objects.slice(0, before.length), before, `parts already drawn never shift (at ${cut})`);
    before = objects;
  }
});

test('a dangling join takes no label from a real part, and a hidden part shows no label or click', () => {
  const spec = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [
    { shape: 'box', size: [0.1, 2, 0.1], label: 'Rod', motion: { type: 'join', from: 'x', to: 'y' } },
    { shape: 'box', size: [0.1, 2, 0.1], position: [2, 0, 0], label: 'Rod' },
  ] } }, KINDS_ALL);
  const { spec: checked } = checkVisual(spec);
  assert.deepEqual(checked.scene.objects.map(item => item.label), ['Rod']);
  const scene3d = source('components/visuals/Scene3D.js');
  assert.match(scene3d, /labelled\[item\.i\]\.object\.parent\?\.visible === false/);
  assert.match(scene3d, /found\.object\.userData\.part && found\.object\.visible/);
});

test('a scene of nothing but joins with missing ends is sent back, not shown empty', () => {
  const spec = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [{ shape: 'box', size: [0.1, 2, 0.1], motion: { type: 'join', from: 'x', to: 'y' } }] } }, KINDS_ALL);
  assert.ok(checkVisual(spec).problems.some(problem => /Nothing in this scene is visible/.test(problem)));
});
