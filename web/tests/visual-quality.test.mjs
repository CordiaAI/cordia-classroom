// Rich 3D: repeated parts, a solid read, and plans that are too thin for what was asked.
import assert from 'node:assert/strict';
import { cleanSpec, KINDS_ALL, MAX_PARTS } from '../lib/visualSpec.mjs';
import { checkVisual } from '../lib/server/visualCheck.mjs';
import { readPlan, planProblems, planText } from '../lib/server/claudeVisual.mjs';
import { readFileSync } from 'node:fs';

const scene = objects => cleanSpec({ kind: 'scene3d', title: 'T', alt: 'A model.', scene: { objects } }, KINDS_ALL);

{
  // A ring of blades: one written part, the rest copied around the axis; only the first keeps its label.
  const fan = scene([
    { shape: 'box', position: [0, 1, 0], size: [0.2, 1.2, 0.05], color: 'metal', label: 'Fan blade',
      repeat: { count: 4, axis: 'z' }, motion: { type: 'spin', axis: [0, 0, 1], about: [0, 0, 0], speed: 1 } },
  ]);
  const blades = fan.scene.objects;
  assert.equal(blades.length, 4);
  assert.deepEqual(blades.map(b => b.label), ['Fan blade', '', '', '']);
  const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 0.01);
  assert.ok(near(blades[1].position, [-1, 0, 0]), `90 degrees round z: ${blades[1].position}`);
  assert.ok(near(blades[2].position, [0, -1, 0]));
  assert.ok(near(blades[3].position, [1, 0, 0]));
  assert.ok(near(blades[1].rotation, [0, 0, 90]), `turned with the ring: ${blades[1].rotation}`);
  assert.ok(blades.every(b => near(b.motion.axis, [0, 0, 1])), 'all spin on the shaft');
  console.log('ok   radial repeat');
}

{
  // A row of cylinders: copied along a step, each a little later in its stroke.
  const row = scene([
    { shape: 'cylinder', position: [-1.5, 0, 0], size: [0.4, 1], color: 'metal', label: 'Piston',
      repeat: { count: 4, step: [1, 0, 0], phase_step: 0.25 }, motion: { type: 'slide', axis: [0, 1, 0], distance: 0.5, speed: 1 } },
  ]);
  const pistons = row.scene.objects;
  assert.deepEqual(pistons.map(p => p.position[0]), [-1.5, -0.5, 0.5, 1.5]);
  assert.deepEqual(pistons.map(p => p.motion.phase), [0, 0.25, 0.5, 0.75]);
  // No runaway counts: the whole model stays within the part limit.
  const many = scene(Array.from({ length: 10 }, (_, i) => ({ shape: 'box', position: [i, 0, 0], size: [0.1, 0.1, 0.1], color: 'metal', repeat: { count: 64, axis: 'y' } })));
  assert.equal(many.scene.objects.length, MAX_PARTS);
  // A repeat with nothing to repeat along is just the one part.
  assert.equal(scene([{ shape: 'box', position: [0, 0, 0], size: [1, 1, 1], color: 'metal', repeat: { count: 5 } }]).scene.objects.length, 1);
  console.log('ok   linear repeat, phases and the part limit');
}

{
  // Nearly all see-through (Jude's jet engine showed only labels): inner parts become solid, the biggest shell stays clear.
  const glassy = scene([
    { shape: 'cylinder', position: [0, 0, 0], size: [2, 6], color: 'metal', opacity: 0.25, label: 'Casing' },
    { shape: 'cylinder', position: [0, 0, 0], size: [0.3, 5], color: 'metal', opacity: 0.3, label: 'Shaft' },
    { shape: 'sphere', position: [0, 2, 0], size: [0.6], color: 'c1', finish: 'glass', label: 'Spinner' },
    { shape: 'box', position: [0, -2, 0], size: [1, 0.2, 0.2], color: 'c2', opacity: 0.4, label: 'Vane' },
  ]);
  const fixed = checkVisual(glassy).spec.scene.objects;
  const byLabel = Object.fromEntries(fixed.map(o => [o.label, o]));
  assert.equal(byLabel.Casing.opacity, 0.25, 'the shell stays clear');
  assert.equal(byLabel.Shaft.opacity, 1);
  assert.equal(byLabel.Vane.opacity, 1);
  assert.equal(byLabel.Spinner.finish, 'satin');
  // A model already mostly solid is left as it was.
  const solid = scene([
    { shape: 'cylinder', position: [0, 0, 0], size: [2, 6], color: 'metal', opacity: 0.25, label: 'Casing' },
    { shape: 'cylinder', position: [0, 0, 0], size: [0.3, 5], color: 'metal', label: 'Shaft' },
    { shape: 'sphere', position: [0, 2, 0], size: [0.6], color: 'c1', label: 'Spinner' },
  ]);
  assert.deepEqual(checkVisual(solid).spec.scene.objects.map(o => o.opacity), solid.scene.objects.map(o => o.opacity));
  console.log('ok   a see-through model is made to read as solid');
}

{
  // Plans: read safely, and too-thin plans named before anything is built.
  assert.equal(readPlan({ kind: 'svg', parts: [{ name: 'x' }] }, ['scene3d']), null, 'only an allowed kind');
  assert.equal(readPlan({ kind: 'scene3d', parts: [] }, ['scene3d']), null);
  const thin = readPlan({ kind: 'scene3d', title: 'Car engine', parts: [{ name: 'Block', build: 'box' }, { name: 'Cylinders', build: 'cylinder', count: 4 }] }, ['scene3d']);
  assert.match(planProblems(thin)[0], /Only 2 distinct parts/);
  const boxy = readPlan({ kind: 'scene3d', title: 'Engine', parts: Array.from({ length: 24 }, (_, i) => ({ name: `P${i}`, build: i < 12 ? (i % 2 ? 'box' : 'cylinder, 7.2 long') : 'lathe', count: 2 })) }, ['scene3d']);
  assert.ok(planProblems(boxy).some(p => /plain box or rod/.test(p)), 'a detailed plan of plain blocks and rods is sent back');
  const shaped = readPlan({ kind: 'scene3d', title: 'Engine', parts: Array.from({ length: 24 }, (_, i) => ({ name: `P${i}`, build: i < 12 ? 'cylinder with 6 sides' : 'cylinder joined between the crank pin and the piston', count: 2 })) }, ['scene3d']);
  assert.deepEqual(planProblems(shaped), [], 'a prism or a joined rod is not a plain rod');
  const long = readPlan({ kind: 'scene3d', title: 'Engine', parts: Array.from({ length: 50 }, (_, i) => ({ name: `P${i}`, build: 'lathe' })) }, ['scene3d']);
  assert.ok(planProblems(long).some(p => /more than the build can write in time/.test(p)), 'a plan too long to build in time is sent back');
  // The build keeps its time: planning, checking and planning again only use what is left over.
  const visualSource = readFileSync(new URL('../lib/server/claudeVisual.mjs', import.meta.url), 'utf8');
  assert.match(visualSource, /const BUILD_MS = 100000;/);
  assert.match(visualSource, /const spare = \(\) => left\(\) - BUILD_MS - 5000;/);
  const fewDetailed = readPlan({ kind: 'scene3d', title: 'Engine', parts: Array.from({ length: 12 }, (_, i) => ({ name: `P${i}`, build: 'lathe', count: 2 })) }, ['scene3d']);
  assert.match(planProblems(fewDetailed)[0], /Only 12 distinct parts for a detailed model/);
  const rich = readPlan({ kind: 'scene3d', title: 'Jet engine', parts: Array.from({ length: 24 }, (_, i) => ({ name: `P${i}`, build: 'lathe profile', count: i === 2 ? 22 : 1, moves: i === 2 ? 'spins' : '' })) }, ['scene3d']);
  assert.deepEqual(planProblems(rich), []);
  assert.equal(rich.parts[2].count, 22);
  const water = readPlan({ kind: 'scene3d', title: 'Water', molecule: true, parts: [{ name: 'O', build: 'atom' }] }, ['scene3d']);
  assert.deepEqual(planProblems(water), [], 'a molecule is never "too few parts"');
  assert.match(planText(water), /scene\.molecule/);
  assert.equal(readPlan({ kind: 'scene3d', parts: [{ name: 'X', count: 9999 }] }, ['scene3d']).parts[0].count, 64, 'counts are capped');
  console.log('ok   plans read safely and thin ones are named');
}

{
  // The draw check reads the model alone (a shadow on the floor is not a model), and a model that
  // drew nothing is redrawn once in plain materials before the frame gives up.

  const src = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  const verify = src.slice(src.indexOf('const verify = () =>'), src.indexOf('const timer = new THREE.Timer()'));
  assert.ok(verify.indexOf('floor.visible = false') > -1 && verify.indexOf('floor.visible = false') < verify.indexOf('gl.readPixels'), 'the floor is hidden while the frame is read');
  assert.match(verify, /!check\.plain[\s\S]*plainer\(\)[\s\S]*setBlank\(true\)/, 'plain materials are tried before the frame gives up');
  assert.match(src, /MeshLambertMaterial/);
  console.log('ok   the draw check ignores the shadow and retries plain');
}
