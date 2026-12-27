// How a 3D model comes together and opens to a part (lib/physics/assemble.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { Assembly, howItOpens, isNew, markSeen, shellsOf } from '../lib/physics/assemble.mjs';
import { KINDS_ALL, cleanSpec } from '../lib/visualSpec.mjs';

const scene = raw => cleanSpec({ kind: 'scene3d', title: 't', alt: 'a', scene: raw }, KINDS_ALL).scene;
const box = (label, position, size = [1, 1, 1], more = {}) => ({ shape: 'box', label, color: 'c1', size, position, ...more });
const ball = (label, radius, more = {}) => ({ shape: 'sphere', label, color: 'c1', size: [radius], position: [0, 0, 0], ...more });

const earth = scene({ globe: { body: 'earth', layers: ['inner core', 'mantle', 'crust'], features: [{ label: 'Cairo', lat: 30, lon: 31 }], lines: ['equator'], axis: true } });
const house = scene({ objects: [box('Floor', [0, 0, 0], [8, 0.3, 6]), box('Wall', [0, 1.5, 2.5], [8, 3, 0.2]), box('Table', [0, 0.8, 0]), box('Roof', [0, 3.5, 0], [9, 0.6, 7])] });

test('each kind of model comes together in its own way, and some are left alone', () => {
  assert.equal(howItOpens(earth), 'layers');
  assert.equal(howItOpens(scene({ objects: [ball('Membrane', 4, { opacity: 0.25 }), ball('Nucleus', 1), box('Golgi', [2, 0, 0])] })), 'layers');
  assert.equal(howItOpens(house), 'parts');
  assert.equal(howItOpens(scene({ objects: [ball('Sun', 1.5), ...[3, 5].map(radius => ball(`At ${radius}`, 0.3, { position: [radius, 0, 0], orbit: { center: [0, 0, 0], radius, seconds: 6 } }))] })), 'orbits');
  assert.equal(howItOpens(scene({ objects: [box('One', [0, 0, 0])] })), '');
  assert.equal(howItOpens(scene({ objects: [0, 1, 2, 3].map(x => ball(`Atom ${x}`, 0.4, { position: [x, 0, 0] })) })), '', 'a row of balls stays as it is');
  const bonded = [0, 1, 2].map(x => box(`Unit ${x}`, [x * 2, 0, 0]));
  assert.equal(howItOpens({ objects: scene({ objects: bonded }).objects, links: [{ from: [0, 0, 0], to: [2, 0, 0] }, { from: [2, 0, 0], to: [4, 0, 0] }] }), '', 'bonds are not pulled apart');
});

test('the innermost layer is the core the shells close round', () => {
  const { shells, core } = shellsOf(earth.objects);
  assert.ok(shells.length >= 2);
  assert.ok(shells.every(shell => shell.size[0] > core.size[0]));
});

test('a model is put together once, not each time it scrolls back', () => {
  assert.equal(isNew(house), true);
  markSeen(house);
  assert.equal(isNew(house), false);
});

// A scene as components/visuals/Scene3D.js hands it over, with plain shapes.
function put(objects, kind) {
  const group = new THREE.Group();
  const cuts = [];
  const made = objects.map(item => {
    const geometry = item.shape === 'sphere' ? new THREE.SphereGeometry(item.size[0], 32, 16) : item.shape === 'tube' ? new THREE.TubeGeometry(new THREE.CatmullRomCurve3(item.points.map(p => new THREE.Vector3(...p))), 24, 0.03, 6) : new THREE.BoxGeometry(...item.size);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    mesh.position.set(...item.position);
    mesh.userData.part = item.label;
    group.add(mesh);
    if (item.cutaway) cuts.push({ mesh, radius: item.size[0], next: 0 });
    return { item, mesh, root: mesh };
  });
  group.updateMatrixWorld(true);
  return { group, made, build: new Assembly({ THREE, group, made, cuts, joined: new Set(), kind, moves: false, extras: { eye: () => new THREE.Vector3(0, 3, 14), wall: () => new THREE.MeshStandardMaterial() } }) };
}
const run = (build, seconds) => { for (let t = 0; t < seconds; t += 1 / 60) { build.lift(); build.advance(1 / 60); build.place(); } };
global.requestAnimationFrame ||= () => 0;

test('the parts end exactly where the model has them, and measuring always sees the finished model', () => {
  for (const [objects, kind] of [[house.objects, 'parts'], [earth.objects, 'layers']]) {
    const { made, group, build } = put(objects, kind);
    const home = made.map(({ mesh }) => mesh.position.clone());
    build.begin(10);
    build.start();
    run(build, 0.5);
    if (kind === 'parts') assert.ok(made.some(({ mesh }, i) => mesh.position.distanceTo(home[i]) > 0.5), 'on their way');
    build.lift();
    made.forEach(({ mesh }, i) => assert.ok(mesh.position.distanceTo(home[i]) < 1e-9 && mesh.scale.x === 1));
    run(build, 5);
    assert.equal(build.built, true);
    made.forEach(({ mesh }, i) => assert.ok(mesh.position.distanceTo(home[i]) < 1e-6 && mesh.visible));
    assert.ok(Math.abs(group.scale.x - 1) < 1e-6 && group.position.length() < 1e-6);
  }
});

test('picking a layer slides open the shells above it and no others; going back closes them', () => {
  const { build } = put(earth.objects, 'layers');
  const names = build.shells.map(shell => shell.mesh.userData.part);
  build.pick(names[1]);
  run(build, 3);
  assert.ok(build.shells[0].open.x > 1);
  assert.equal(build.shells[1].open.x, 0);
  assert.equal(build.shells[0].mesh.geometry.drawRange.count, 0, 'its halves stand in for it');
  build.pick('Cairo');
  run(build, 3);
  assert.ok(build.shells.every(shell => shell.open.x === 0), 'a place on the surface keeps the body whole');
  assert.equal(build.shells[0].mesh.geometry.drawRange.count, Infinity);
});

test('a wall between the student and the picked part moves out of the way', () => {
  const { made, build } = put(house.objects, 'parts');
  build.pick('Table');
  run(build, 3);
  const wall = made.find(({ item }) => item.label === 'Wall').mesh;
  const table = made.find(({ item }) => item.label === 'Table').mesh;
  const eye = new THREE.Vector3(0, 3, 14);
  const sight = new THREE.Ray(eye, table.position.clone().sub(eye).normalize());
  assert.equal(sight.intersectBox(new THREE.Box3().setFromObject(wall), new THREE.Vector3()), null);
  build.pick('');
  run(build, 3);
  assert.ok(wall.position.distanceTo(new THREE.Vector3(0, 1.5, 2.5)) < 1e-6);
});
