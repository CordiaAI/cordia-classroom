// Every 3D visual the server sends must draw something you can see: parts with a size and links with a
// length. Regression: the check snapped a molecule's half bonds onto the atoms, folding every bond to
// a point, so water reached the browser as three bare atoms with nothing joining them.
import assert from 'node:assert/strict';
import { KINDS_ALL, cleanSpec } from '../lib/visualSpec.mjs';
import { checkVisual } from '../lib/server/visualCheck.mjs';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function served(raw) {
  const { spec, problems } = checkVisual(cleanSpec(raw, KINDS_ALL));
  return { scene: cleanSpec(spec, KINDS_ALL).scene, problems }; // the browser cleans it again
}

function assertVisible(name, scene, { bonds = 0 } = {}) {
  assert.ok(scene.objects.length > 0, `${name}: has parts`);
  for (const item of scene.objects) assert.ok(item.size.every(v => v > 0.01), `${name}: every part has a size`);
  const drawn = scene.links.filter(link => dist(link.from, link.to) > 0.05);
  assert.equal(drawn.length, scene.links.length, `${name}: no link is folded to a point`);
  assert.ok(drawn.length >= bonds, `${name}: at least ${bonds} sticks drawn`);
}

const MOLECULES = {
  water: { atoms: [{ el: 'O', label: 'Oxygen' }, { el: 'H', label: 'Hydrogen' }, { el: 'H' }], bonds: [[0, 1, 1], [0, 2, 1]] },
  co2: { atoms: [{ el: 'C' }, { el: 'O' }, { el: 'O' }], bonds: [[0, 1, 2], [0, 2, 2]] },
  methane: { atoms: [{ el: 'C' }, { el: 'H' }, { el: 'H' }, { el: 'H' }, { el: 'H' }], bonds: [[0, 1, 1], [0, 2, 1], [0, 3, 1], [0, 4, 1]] },
};
for (const [name, molecule] of Object.entries(MOLECULES)) {
  const { scene, problems } = served({ kind: 'scene3d', title: name, alt: name, scene: { molecule } });
  assert.deepEqual(problems, [], `${name}: passes the check`);
  // Each bond is two half sticks, each from an atom to the bond's middle.
  assertVisible(name, scene, { bonds: molecule.bonds.length * 2 });
  const atoms = scene.objects.map(item => item.position);
  for (const [a, b, order] of molecule.bonds) {
    const middle = atoms[a].map((v, i) => (v + atoms[b][i]) / 2);
    const near = order > 1 ? 0.4 : 1e-2; // double and triple bonds are side-by-side sticks, offset a little
    assert.ok(scene.links.some(link => dist(link.from, atoms[a]) < near && dist(link.to, middle) < near), `${name}: bond ${a}-${b} reaches its middle`);
  }
}

// A hand-built object (a car: wheels, axles, body) keeps every part and link visible.
const CAR = { kind: 'scene3d', title: 'Car', alt: 'A simplified car.', scene: { objects: [
  { shape: 'box', position: [0, 0.7, 0], size: [2, 0.4, 7], color: 'grey', label: 'Chassis' },
  { shape: 'box', position: [0, 1.2, 2.3], size: [1.1, 0.7, 1.1], color: 'c3', label: 'Engine' },
  { shape: 'box', position: [0, 1.2, 0], size: [1.8, 1, 4], color: 'c1', opacity: 0.3, label: 'Body' },
  ...[[-1.35, -2.4], [1.35, -2.4], [-1.35, 2.4], [1.35, 2.4]].map(([x, z], i) => ({ shape: 'cylinder', position: [x, 0.6, z], size: [0.6, 0.5], rotation: [0, 0, 90], color: 'black', label: i ? '' : 'Tyre' })),
  { shape: 'cylinder', position: [0, 0.6, -2.4], size: [0.07, 2.7], rotation: [0, 0, 90], color: 'metal', label: 'Front axle' },
] } };
{
  const { scene, problems } = served(CAR);
  assert.deepEqual(problems, []);
  assertVisible('car', scene);
  assert.equal(scene.objects.length, CAR.scene.objects.length, 'car: no part dropped or turned into a link');
}

// A scene with nothing to see fails the check, so it is retried rather than shown empty.
{
  const { problems } = checkVisual({ kind: 'scene3d', title: 'Empty', alt: 'x', scene: { objects: [], links: [{ from: [0, 0, 0], to: [0, 0, 0], color: 'muted', arrow: false, label: '' }], tags: [] } });
  assert.ok(problems.some(p => /Nothing in this scene is visible/.test(p)));
}
