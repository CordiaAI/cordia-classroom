// The Earth and the Moon drawn by the app (lib/globe.mjs): real surface photo, measured layers, one clean cut, places by
// latitude and longitude, lines that stop at the cut. The model only names what to show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { BODIES, GLOBES, globeScene, readGlobe } from '../lib/globe.mjs';
import { KINDS_ALL, cleanSpec } from '../lib/visualSpec.mjs';
import { checkVisual } from '../lib/server/visualCheck.mjs';
import { keptParts, planProblems, planText, readPlan, visualPrompt } from '../lib/server/claudeVisual.mjs';

const EARTH = { body: 'earth', cut: true, layers: ['inner core', 'outer core', 'lower mantle', 'upper mantle', 'crust'], features: [{ label: 'Mount Everest', lat: 27.99, lon: 86.93 }], lines: ['equator', 'tropics', 'polar circles', 'prime meridian'], axis: true };
const MOON = { body: 'moon', cut: true, layers: ['inner core', 'outer core', 'partial melt', 'mantle', 'crust'], features: [{ label: 'Copernicus', lat: 9.62, lon: -20.08 }, { label: 'Tycho', lat: -43.31, lon: -11.36 }] };
const spec = globe => cleanSpec({ kind: 'scene3d', title: 'T', alt: 'Cut open.', scene: { globe } }, KINDS_ALL);
const radius = (scene, label) => scene.objects.find(part => part.label === label)?.size[0];

test('each body has its photo in the app, and only those bodies are drawn as globes', () => {
  for (const body of GLOBES) assert.ok(existsSync(new URL(`../public/visuals/globes/${body}.jpg`, import.meta.url)), body);
  assert.match(readGlobe({ body: 'mars' }).problem, /earth or moon/);
  assert.equal(spec({ body: 'mars' }), null);
});

test('layers are drawn at their measured sizes; a crust too thin to see is thickened and the alt says so', () => {
  const earth = spec(EARTH);
  assert.equal(radius(earth.scene, 'Crust'), 5);
  assert.ok(Math.abs(radius(earth.scene, 'Outer core') - (3480 / 6371) * 5) < 0.01);
  assert.ok(Math.abs(radius(earth.scene, 'Inner core') - (1221 / 6371) * 5) < 0.01);
  assert.ok(5 - radius(earth.scene, 'Upper mantle') >= 0.1 - 1e-9, 'the crust band shows');
  assert.match(earth.alt, /^Earth, radius 6,371 km; layers drawn to scale except the crust, thickened to be seen\. Cut open\./);
  const moon = spec(MOON);
  // The Moon's core stays small (about a fifth of its radius), never the oversized core a hand-built plan drew.
  assert.ok(radius(moon.scene, 'Outer core') / 5 < 0.2);
  assert.ok(Math.abs(radius(moon.scene, 'Partial melt') - (480 / 1737.4) * 5) < 0.01);
  assert.equal(moon.scene.objects[0].surface, 'moon');
  assert.ok(moon.scene.objects.filter(part => part.cutaway).every(part => part.cutaway === 90 && part.rotation[1] === moon.scene.objects[0].rotation[1]), 'one cut');
});

test('a whole layer stands for its parts only when none of them is asked for; the outer band is always there', () => {
  const both = readGlobe({ body: 'earth', layers: ['mantle', 'upper mantle', 'crust'] });
  assert.deepEqual(both.layers.map(layer => layer.name), ['Upper mantle', 'Crust']);
  const whole = spec({ body: 'earth', layers: ['core', 'mantle'] });
  assert.deepEqual(whole.scene.objects.filter(part => part.cutaway).map(part => part.label), ['Crust', 'Mantle', 'Core']);
  // No layers asked for: the surface only, never cut.
  assert.equal(spec({ body: 'moon', features: MOON.features }).scene.objects.some(part => part.cutaway), false);
});

test('places sit on the surface; lines run over it and stop at the cut', () => {
  const scene = spec(EARTH).scene;
  const everest = scene.objects.find(part => part.label === 'Mount Everest');
  assert.ok(Math.abs(Math.hypot(...everest.position) - 5) < 0.01);
  const body = scene.objects[0];
  const tubes = scene.objects.filter(part => part.shape === 'tube');
  assert.deepEqual(tubes.filter(part => part.label).map(part => part.label), ['Equator', 'Tropic of Cancer', 'Tropic of Capricorn', 'Arctic Circle', 'Antarctic Circle', 'Prime meridian']);
  for (const tube of tubes) {
    for (const [x, y, z] of tube.points) {
      assert.ok(Math.abs(Math.hypot(x, y, z) - 5.03) < 0.05, 'on the surface');
      const azimuth = (Math.atan2(x, z) * 180) / Math.PI;
      const off = Math.abs(((azimuth - body.rotation[1] + 540) % 360) - 180);
      if (Math.abs(y) < 4.9) assert.ok(off >= 45, `${tube.label || 'a line'} crosses the cut`);
    }
  }
  assert.equal(readGlobe({ body: 'moon', lines: ['equator'] }).lines.length, 0, 'lines are drawn on the Earth only');
  assert.equal(readGlobe({ body: 'earth', features: Array.from({ length: 30 }, (_, i) => ({ label: `P${i}`, lat: 0, lon: i })) }).places.length, 16);
});

test('a globe cleaned twice (server, then page) and checked keeps every part, its photo and every line', () => {
  const once = spec(EARTH);
  const twice = cleanSpec(once, KINDS_ALL);
  assert.deepEqual(twice.scene, once.scene);
  const checked = checkVisual(once).spec;
  assert.equal(checked.scene.objects.length, once.scene.objects.length, 'tubes along different paths are different parts');
  assert.equal(checked.scene.measured, true);
  // A photo is only ever one of the app's own: any other surface is dropped.
  const other = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [{ shape: 'sphere', size: [2], surface: 'https://example.com/x.jpg' }] } }, KINDS_ALL);
  assert.equal(other.scene.objects[0].surface, undefined);
  assert.deepEqual(globeScene(EARTH), globeScene(JSON.parse(JSON.stringify(EARTH))));
  assert.equal(BODIES.earth.layers.length, 5);
});

test('the model picks the globe from the request (no word list): it is offered in the prompt and the plan', () => {
  assert.match(visualPrompt(KINDS_ALL), /"globe": \{"body": "earth" \| "moon"/);
  const plan = readPlan({ kind: 'scene3d', title: 'Moon', globe: 'moon', parts: [{ name: 'Crust', build: 'layer' }, { name: 'Copernicus', build: 'place at 9.6 N, 20.1 W' }] }, KINDS_ALL);
  assert.equal(plan.globe, 'moon');
  assert.deepEqual(planProblems(plan), [], 'a globe plan is not held to the 20 parts of a model built from shapes');
  assert.match(planText(plan), /Build it as scene\.globe with body "moon"/);
  assert.equal(readPlan({ kind: 'scene3d', title: 'Mars', globe: 'mars', parts: [{ name: 'Crust', build: 'sphere' }] }, KINDS_ALL).globe, undefined);
  assert.equal(keptParts('{"kind": "scene3d", "title": "Moon", "scene": {"globe": {"body": "moon", "layers": ["crust"', KINDS_ALL), null, 'a globe cut off is never kept');
});

test('a cut globe names its layers in a column, each with a dot on its own band, and makes room on a phone', () => {
  const scene = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  assert.match(scene, /const placeColumns = /);
  assert.match(scene, /onOwnFace\(cut, \[x, y\], width, height\)/); // a dot shows only on its own band of the cut face
  assert.match(scene, /if \(column\.has\(item\.i\)\) continue;/); // column names never also placed as loose labels
  assert.match(scene, /camera\.setViewOffset\(width, height, view\.shift, 0, width, height\)/); // the body moves aside for the column
  const css = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.cv-3d-leaders circle \{/);
});

test('a line is one ring on a whole globe, and on a cut one its unnamed pieces follow the named one, alike', () => {
  const whole = globeScene({ body: 'earth', cut: false, layers: [], lines: ['equator', 'prime meridian'] });
  const rings = whole.objects.filter(item => item.shape === 'tube');
  assert.ok(rings.every(item => new Set(item.points.map(String)).size > 2)); // no zero-length piece
  assert.equal(rings.filter(item => item.label === 'Equator').length, 1);
  const cut = globeScene({ body: 'earth', cut: true, layers: ['outer core'], lines: ['equator'] });
  const pieces = cut.objects.filter(item => item.shape === 'tube');
  assert.equal(pieces[0].label, 'Equator');
  pieces.slice(1).forEach(item => {
    assert.equal(item.label, '');
    assert.equal(item.color, pieces[0].color);
    assert.deepEqual(item.size, pieces[0].size);
  });
  // The second piece starts where the first ends (Scene3D joins pieces that meet).
  assert.deepEqual(pieces[1].points[0], pieces[0].points.at(-1));
});

test('a globe is framed with room round it for its names (it never fills the frame)', () => {
  const scene = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  assert.match(scene, /if \(item\.surface\) globeBody = \{ mesh, radius: item\.size\[0\] \};/);
  assert.match(scene, /const framed = globeRoom\(view\.distance\);/);
  assert.match(scene, /const room = columnRoom\(globeRoom\(view\.distance\), view\.position, view\.target\);/); // and again on a resize
  assert.match(scene, /view\.distance = home\.position\.distanceTo\(home\.target\);\n\s*limits\(\);\n\s*resize\(\);/); // and after Reset
});
