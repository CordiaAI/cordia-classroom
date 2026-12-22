// Known objects come out countably and visibly correct (chess set, Moon and Earth, 12-22): grids and alternating
// colors in one entry, real colors, layered bodies cut open, surface patches, and a plan's counts checked against
// what was built.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanScene, REAL_ROLES } from '../lib/visualSpec.mjs';
import { REAL_COLORS } from '../lib/visualPalette.mjs';
import { countProblems, visualPrompt } from '../lib/server/claudeVisual.mjs';
import { KINDS_ALL } from '../lib/visualSpec.mjs';

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const square = { shape: 'box', size: [1, 0.06, 1], position: [-3.5, 0, -3.5], color: 'tan', label: 'Squares', repeat: { count: 8, step: [1, 0, 0], rows: 8, row_step: [0, 0, 1], alternate: 'ivory' } };

test('a grid is one entry: every cell, in rows, every other one in the second color', () => {
  const { objects } = cleanScene({ objects: [square] });
  assert.equal(objects.length, 64);
  assert.deepEqual(objects[9].position, [-2.5, 0, -2.5]);
  assert.deepEqual(objects[63].position, [3.5, 0, 3.5]);
  assert.equal(objects.filter(part => part.color === 'tan').length, 32);
  assert.equal(objects[0].color, 'tan');
  assert.equal(objects[1].color, 'ivory');
  assert.equal(objects[8].color, 'ivory', 'the next row starts on the other color');
  assert.equal(objects.filter(part => part.label).length, 1);
  // Cleaned again in the page: the same model.
  assert.deepEqual(cleanScene({ objects }).objects, objects);
});

test('a grid stays bounded, and a plain line repeat is unchanged', () => {
  assert.equal(cleanScene({ objects: [{ ...square, repeat: { count: 64, step: [1, 0, 0], rows: 64, row_step: [0, 0, 1] } }] }).objects.length, 100);
  const row = cleanScene({ objects: [{ ...square, repeat: { count: 8, step: [1, 0, 0] } }] }).objects;
  assert.equal(row.length, 8);
  assert.ok(row.every(part => part.color === 'tan'));
  assert.equal(cleanScene({ objects: [{ ...square, repeat: { count: 4, step: [1, 0, 0], alternate: 'not a color' } }] }).objects[1].color, 'tan');
});

test('real colors include light wood, ivory and plain hues, the same in every theme', () => {
  for (const name of ['ivory', 'tan', 'red', 'green', 'blue', 'yellow']) {
    assert.ok(REAL_ROLES.includes(name));
    assert.ok(REAL_COLORS[name]);
  }
  assert.match(visualPrompt(KINDS_ALL), /a real object is drawn in its real colors, never in c1 to c6/);
});

test('a layered body is cut open; a surface feature is a cap of the surface', () => {
  const [cut, cap, both] = cleanScene({ objects: [
    { shape: 'sphere', size: [3], cutaway: 90, label: 'Crust' },
    { shape: 'sphere', size: [3.01], cap: 20, label: 'Maria' },
    { shape: 'sphere', size: [2], cutaway: 400, cap: 1 },
  ] }).objects;
  assert.equal(cut.cutaway, 90);
  assert.equal(cap.cap, 20);
  assert.equal(both.cutaway, 180, 'clamped');
  assert.equal(both.cap, undefined, 'one or the other');
  const scene = source('components/visuals/Scene3D.js');
  assert.match(scene, /new THREE\.RingGeometry\(next, cut\.radius, 48, 1, -Math\.PI \/ 2, Math\.PI\)/, 'each layer\'s cut face is its own band');
  assert.match(scene, /offset: item\.cutaway \? 0\.05/, 'a cut layer is named on its band');
});

test('labels: a set is named on a copy that shows, and nothing hidden is named', () => {
  const scene = source('components/visuals/Scene3D.js');
  assert.match(scene, /if \(!item\.label && set && set\.sig === sig\) \{\n\s+mesh\.userData\.part = set\.entry\.text;/, 'a copy opens its set');
  assert.match(scene, /const better = tried\.find\(shows\);/);
  assert.match(scene, /\(found\.object\.material\?\.opacity \?\? 1\) >= 0\.85/, 'a see-through shell never hides what is inside');
  assert.match(scene, /disc\.userData\.part = item\.label \|\| '';/, 'a click on a cut face opens the layer');
  assert.match(scene, /\(!labelled\[i\]\.covered \|\| tags\[i\]\.classList\.contains\('is-active'\)\)/);
  assert.match(scene, /sight\.far = far \* 0\.98;/, 'only what stands in front of the part hides it');
  assert.match(scene, /\(found\.object\.material\?\.opacity \?\? 1\) >= 0\.85/, 'a see-through shell never hides what is inside');
});

test('the build is told to show the whole object, only what was asked, its layers cut open', () => {
  const prompt = visualPrompt(KINDS_ALL);
  assert.match(prompt, /a board all its squares, a set all its pieces in their real places\. A simple model uses simpler shapes, never fewer of them\./);
  assert.match(prompt, /when it asks for just one part of something bigger \(just the Earth from a solar system, just one organ\), the rest is left out/);
  assert.match(prompt, /is cut open with cutaway instead, every layer opaque and its own color/);
  assert.match(prompt, /any part known by its outline from the side/);
  assert.match(source('lib/server/claudeVisual.mjs'), /where gives each one's place in that order/);
});

test('a plan\'s counted sets are checked against what was built', () => {
  const plan = { kind: 'scene3d', parts: [{ name: 'Bishops', count: 4 }, { name: 'Pawns', count: 16 }, { name: 'Board', count: 1 }, { name: 'Unnamed set', count: 6 }] };
  const piece = { shape: 'lathe', size: [1], profile: [[0, 0], [0.3, 0], [0, 1]], position: [0, 0, 0], color: 'white' };
  const spec = { kind: 'scene3d', scene: cleanScene({ objects: [
    { ...piece, label: 'White bishop' }, { ...piece, label: 'Black bishops' },
    { ...piece, profile: [[0, 0], [0.2, 0], [0, 0.6]], label: 'Pawns', repeat: { count: 8, step: [1, 0, 0] } },
    { ...piece, profile: [[0, 0], [0.2, 0], [0, 0.6]], label: 'Pawns', repeat: { count: 8, step: [1, 0, 0] } },
  ] }) };
  assert.deepEqual(countProblems(plan, spec), [], 'white and black bishops are not "Bishops"; 16 pawns is right');
  const short = { kind: 'scene3d', scene: cleanScene({ objects: [{ ...piece, label: 'Bishops' }, { ...piece, position: [1, 0, 0] }, { ...piece, label: 'Pawns', profile: [[0, 0], [0.2, 0], [0, 0.6]], repeat: { count: 7, step: [1, 0, 0] } }] }) };
  assert.deepEqual(countProblems(plan, short), ['Bishops: 2 of 4 built', 'Pawns: 7 of 16 built']);
  assert.deepEqual(countProblems(null, short), []);
});
