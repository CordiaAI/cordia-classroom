// Known objects come out countably and visibly correct (chess set, Moon and Earth, 12-22): grids and alternating
// colors in one entry, real colors, layered bodies cut open, surface patches, and a plan's counts checked against
// what was built.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanScene, REAL_ROLES } from '../lib/visualSpec.mjs';
import { REAL_COLORS } from '../lib/visualPalette.mjs';
import { countProblems, missingEntries, visualPrompt } from '../lib/server/claudeVisual.mjs';
import { KINDS_ALL, cleanSpec } from '../lib/visualSpec.mjs';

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
  assert.match(scene, /const owner = item\.label \? null : sets\.get\(sig\);\n\s+if \(owner\) \{\n\s+mesh\.userData\.part = owner\.text;/, 'a copy opens its set, wherever it stands');
  assert.match(scene, /\.filter\(point => !cutOff\(mesh, point\)\)/, 'a feature cut away with its body is not named');
  assert.match(scene, /feature\.mesh\.material\.clipIntersection = true;/, 'surface features are cut with the body they lie on');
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

test('a set at known places is built at those places; features scattered over a surface lie on it, facing out', () => {
  const spec = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [
    { shape: 'lathe', profile: [[0.3, 0], [0.2, 1]], position: [-3.5, 0, 3.5], label: 'Rook', repeat: { at: [[3.5, 0, 3.5], [-3.5, 0, -3.5], [3.5, 0, -3.5]], count: 9, step: [1, 0, 0] } },
    { shape: 'cone', size: [0.2, 0.4], position: [0, 3, 0], label: 'Peaks', repeat: { count: 12, scatter: true, about: [0, 0, 0] } },
    { shape: 'sphere', size: [3.02], cap: 8, position: [0, 0, 0], rotation: [90, 0, 0], label: 'Craters', repeat: { count: 6, scatter: true, spread: 60 } },
  ] } }, KINDS_ALL);
  const objects = spec.scene.objects;
  assert.deepEqual(objects.slice(0, 4).map(part => part.position), [[-3.5, 0, 3.5], [3.5, 0, 3.5], [-3.5, 0, -3.5], [3.5, 0, -3.5]], 'the places, not a step');
  const peaks = objects.filter((part, i) => i >= 4 && i < 16);
  assert.equal(peaks.length, 12);
  for (const part of peaks) assert.ok(Math.abs(Math.hypot(...part.position) - 3) < 1e-3, 'on the surface');
  assert.equal(new Set(peaks.map(part => part.position.join())).size, 12, 'each in its own place');
  const craters = objects.slice(16);
  assert.equal(craters.length, 6);
  assert.ok(craters.every(part => part.cap === 8 && part.position.every(v => v === 0)), 'a cap stays centred on its body, only turned');
  assert.equal(new Set(craters.map(part => part.rotation.join())).size, 6);
  assert.deepEqual(cleanSpec(spec, KINDS_ALL), spec, 'cleaned twice, the same');
  const prompt = visualPrompt(KINDS_ALL);
  assert.match(prompt, /\{"at": \[\[x, y, z\], \.\.\.\]\}, each copy's own place/);
  assert.match(prompt, /"scatter": true/);
});

test('sets of one shape stay apart: a copy counts for the nearest named part before it', () => {
  const plan = { kind: 'scene3d', title: 'Head', parts: [{ name: 'Inlet valves', build: 'lathe', count: 4 }, { name: 'Exhaust valves', build: 'lathe', count: 4 }] };
  const valve = (x, label = '') => ({ shape: 'cylinder', size: [0.1, 1], position: [x, 0, 0], label });
  const spec = { kind: 'scene3d', scene: { objects: [valve(0, 'Inlet valves'), valve(1), valve(2), valve(3), valve(0.5, 'Exhaust valves'), valve(1.5), valve(2.5), valve(3.5)] } };
  assert.deepEqual(countProblems(plan, spec), []);
  const scene = source('components/visuals/Scene3D.js');
  assert.match(scene, /if \(item\.label && item\.shape !== 'tube'\) sets\.set\(sig, labelled\[labelled\.length - 1\]\);/);
});

test('a moving copy placed and turned elsewhere turns about its own axle', async () => {
  const { copyAt } = await import('../lib/visualSpec.mjs');
  const blade = { shape: 'box', size: [0.2, 1, 0.05], position: [0, 1, 0], rotation: [0, 0, 0], motion: { type: 'spin', axis: [0, 0, 1], about: [0, 0, 0], seconds: 2, phase: 0 } };
  const moved = copyAt(blade, [5, 0, 0], [0, 0, -90]);
  assert.deepEqual(moved.position, [5, 0, 0]);
  assert.deepEqual(moved.motion.about.map(v => Math.round(v * 1000) / 1000 + 0), [4, 0, 0], 'the hub moved and turned with the blade');
  assert.deepEqual(moved.motion.axis.map(v => Math.round(v * 1000) / 1000 + 0), [0, 0, 1]);
  const still = copyAt(blade, [0, 1, 3]);
  assert.deepEqual(still.motion.about, [0, 0, 3], 'no turn: the axle only moves');
});

test('a real object keeps its real colors: a part left in a theme color takes the color of its finish', () => {
  const part = (color, finish) => ({ shape: 'box', size: [1, 1, 1], position: [0, 0, 0], color, ...(finish ? { finish } : {}) });
  const engine = cleanScene({ objects: [part('metal', 'metal'), part('grey'), part('metal', 'metal'), part('black'), part('c1'), part('c2', 'metal')] });
  assert.deepEqual(engine.objects.map(item => item.color), ['metal', 'grey', 'metal', 'black', 'grey', 'metal']);
  assert.deepEqual(cleanScene(engine), engine, 'cleaned twice, the same');
  const idea = cleanScene({ objects: [part('c1'), part('c2'), part('c3'), part('grey')] });
  assert.deepEqual(idea.objects.map(item => item.color), ['c1', 'c2', 'c3', 'grey'], 'a model of an idea keeps its theme colors');
  const scene = source('components/visuals/Scene3D.js');
  assert.match(scene, /part\.paints\.forEach\(entry => \{ entry\.role = item\.color; \}\);/, 'a part streamed in a theme color is repainted');
  assert.match(visualPrompt(KINDS_ALL), /never in c1 to c6/);
});

test('a diagram in red, green, blue and yellow is not taken for a real object; a repaint only reaches the same part', () => {
  const part = color => ({ shape: 'sphere', size: [1], position: [0, 0, 0], color });
  const idea = cleanScene({ objects: [part('red'), part('green'), part('blue'), part('yellow'), part('c1')] });
  assert.equal(idea.objects[4].color, 'c1');
  assert.match(source('components/visuals/Scene3D.js'), /part\.shape !== item\.shape \|\| part\.at !== \[item\.position, item\.size, item\.rotation\]\.join\('\|'\)/);
});

test('a living object mostly in real colors, with a few materials, draws its theme-colored parts in its commonest color', () => {
  const part = color => ({ shape: 'sphere', size: [1], position: [0, 0, 0], color });
  const heart = cleanScene({ objects: [part('c5'), part('red'), part('c5'), part('red'), part('red'), part('blue'), part('blue'), part('ivory'), part('ivory'), part('brown'), part('red')] });
  assert.deepEqual(heart.objects.map(item => item.color), ['red', 'red', 'red', 'red', 'red', 'blue', 'blue', 'ivory', 'ivory', 'brown', 'red']);
  assert.deepEqual(cleanScene(heart), heart, 'cleaned twice, the same');
});

test('a named tube counts the tubes of its width written right after it (a vessel and its branches)', () => {
  const plan = { kind: 'scene3d', title: 'Heart', parts: [{ name: 'Pulmonary veins', build: 'tube', count: 4 }, { name: 'Coronary arteries', build: 'tube', count: 2 }] };
  const tube = (label, r = 0.4) => ({ shape: 'tube', size: [r], position: [0, 0, 0], points: [[0, 0, 0], [1, 1, 0]], label });
  const spec = { kind: 'scene3d', scene: { objects: [tube('Pulmonary veins'), tube(''), tube(''), tube(''), tube('Coronary arteries', 0.12), tube('', 0.3)] } };
  assert.deepEqual(countProblems(plan, spec), ['Coronary arteries: 1 of 2 built'], 'four veins; a wider tube after the artery is another part');
});

test('a patch drawn as a dome standing on a body is moved onto its surface; "cutaway": true is a quarter cut', () => {
  const scene = cleanScene({ objects: [
    { shape: 'sphere', size: [3.5], position: [0, 0, 0], color: 'grey', cutaway: true, label: 'Crust' },
    { shape: 'sphere', size: [1.1], cap: 40, position: [0, 3.5, 0], color: 'black', label: 'Maria' },
  ] });
  assert.equal(scene.objects[0].cutaway, 90);
  const patch = scene.objects[1];
  assert.deepEqual(patch.position, [0, 0, 0], 'centred on the body');
  assert.ok(patch.size[0] > 3.5 && patch.size[0] < 3.6, 'just over its surface');
  assert.ok(Math.abs(patch.cap - (Math.asin((1.1 * Math.sin(40 * Math.PI / 180)) / 3.5) * 180) / Math.PI) < 0.1, 'as wide across as it was');
  assert.deepEqual(patch.rotation.map(v => Math.round(v) + 0), [0, 0, 0], 'facing where it stood (straight up)');
  assert.deepEqual(cleanScene(scene), scene, 'cleaned twice, the same');
});

test('plan fields are cut at a whole word, never mid-word', async () => {
  const { readPlan } = await import('../lib/server/claudeVisual.mjs');
  const where = `5 patches placed at about lat/long: ${'North America (45N, 100W), South America (15S, 60W), '.repeat(6)}`;
  const plan = readPlan({ kind: 'scene3d', title: 'Earth', parts: [{ name: 'Continents', build: 'cap', where, count: 5 }] }, ['scene3d']);
  assert.ok(plan.parts[0].where.length <= 240);
  assert.match(plan.parts[0].where, /\)$/, 'ends at the end of a clause');
});

test('a bulge standing out from a body (a cornea) is left as it is; a patch moved once is not moved again', () => {
  const eye = cleanScene({ objects: [
    { shape: 'sphere', size: [3], position: [0, 0, 0], color: 'white', label: 'Eyeball' },
    { shape: 'sphere', size: [1.6], cap: 50, position: [0, 0, 2.2], rotation: [90, 0, 0], color: 'grey', opacity: 0.4, label: 'Cornea' },
  ] });
  assert.deepEqual(eye.objects[1].position, [0, 0, 2.2]);
  const nested = cleanScene({ objects: [
    { shape: 'sphere', size: [6], position: [0, 0, 0], color: 'grey', label: 'Planet' },
    { shape: 'sphere', size: [2], position: [6, 0, 0], color: 'grey', label: 'Moon' },
    { shape: 'sphere', size: [0.8], cap: 40, position: [8, 0, 0], color: 'black', label: 'Mare' },
  ] });
  assert.deepEqual(nested.objects[2].position, [6, 0, 0], 'onto the small body it stood on');
  assert.deepEqual(cleanScene(nested), nested);
});

test('a see-through shell laid over a solid body of the same size is left out; an atmosphere above it stays', () => {
  const sphere = (r, opacity = 1, label = '') => ({ shape: 'sphere', size: [r], position: [0, 0, 0], color: 'grey', opacity, cutaway: 90, label });
  const moon = cleanScene({ objects: [sphere(2, 1, 'Core'), sphere(4, 1, 'Crust'), sphere(4.02, 0.3), sphere(4.4, 0.3, 'Atmosphere')] });
  assert.deepEqual(moon.objects.map(item => item.size[0]), [2, 4, 4.4]);
  assert.deepEqual(cleanScene(moon), moon);
  assert.match(source('lib/server/claudeVisual.mjs'), /the count is how many copies of the one shape its build draws/);
});

test('layers of one body cut open alike share its centre, so their cut faces never overlap', () => {
  const layer = (r, position = [0, 0, 0]) => ({ shape: 'sphere', size: [r], position, color: 'grey', cutaway: 90 });
  const body = cleanScene({ objects: [layer(1), layer(3), layer(4, [0, 0.1, 0]), layer(1, [5, 0, 0])] });
  assert.deepEqual(body.objects.map(item => item.position), [[0, 0, 0], [0, 0, 0], [0, 0, 0], [5, 0, 0]]);
  assert.deepEqual(cleanScene(body), body);
});

test('a body\'s centre is settled once (cleaning again never moves a layer), its patches move with it; a named or colored shell stays', () => {
  const layer = (r, x) => ({ shape: 'sphere', size: [r], position: [x, 0, 0], color: 'grey', cutaway: 90 });
  const once = cleanScene({ objects: [layer(1, 0), layer(1, 0.04), layer(4, 0), layer(4, 0.1), { shape: 'sphere', size: [4.04], cap: 20, position: [0.1, 0, 0], color: 'black' }] });
  assert.deepEqual(once.objects.map(item => item.position[0]), [0, 0, 0, 0, 0]);
  assert.deepEqual(cleanScene(cleanScene(once)), once);
  const earth = cleanScene({ objects: [{ shape: 'sphere', size: [4], position: [0, 0, 0], color: 'brown' }, { shape: 'sphere', size: [4.03], position: [0, 0, 0], color: 'blue', opacity: 0.6, label: 'Ocean' }] });
  assert.equal(earth.objects.length, 2);
});

test('a cut body\'s centre is followed to its first layer; a patch on a layer that stays is left there; a skin recolored to its body goes', () => {
  const layer = (r, x) => ({ shape: 'sphere', size: [r], position: [x, 0, 0], color: 'grey', cutaway: 90 });
  const twice = objects => { const once = cleanScene({ objects }); assert.deepEqual(cleanScene(once), once); return once.objects; };
  assert.deepEqual(twice([layer(1, 0), layer(1, 0.08), layer(4, 0.25)]).map(item => item.position[0]), [0, 0.08, 0]);
  assert.deepEqual(twice([layer(1, 0), layer(1, 0.08), layer(4, 0.08), { shape: 'sphere', size: [1.01], cap: 20, position: [0.08, 0, 0], color: 'black' }]).map(item => item.position[0]), [0, 0.08, 0, 0.08]);
  const box = { shape: 'box', size: [1, 1, 1], position: [3, 0, 0], color: 'metal', finish: 'metal' };
  assert.equal(twice([{ shape: 'sphere', size: [2], position: [0, 0, 0], color: 'c1' }, { shape: 'sphere', size: [2.01], position: [0, 0, 0], color: 'c2', opacity: 0.3 }, box, box, box, box]).length, 5);
});

test('the repair asks for structured output and still reads its JSON when working is written first', async () => {
  const { repairJson } = await import('../lib/server/claudeVisual.mjs');
  const json = '{"add":[{"set":"Valve flaps","places":[{"position":[2,-0.3,-0.3]}]}]}';
  assert.equal(repairJson(json).add[0].set, 'Valve flaps');
  assert.equal(repairJson(`Valve flaps: the plan has 3 under one valve and 2 under the other.\n\n${json}`).add[0].places.length, 1);
  assert.equal(repairJson('only prose, no places'), null);
  assert.match(source('lib/server/claudeVisual.mjs'), /schema: REPAIR_SCHEMA/);
  assert.match(source('lib/server/aiChat.mjs'), /format: \{ type: 'json_schema', schema \}/);
});

test('a see-through layer over a body (an ocean over the crust) is not taken for a copy of the body', async () => {
  const { checkVisual } = await import('../lib/server/visualCheck.mjs');
  const layer = (r, color, opacity = 1, label) => ({ shape: 'sphere', size: [r], position: [0, 0, 0], color, opacity, cutaway: 90, label });
  const spec = { kind: 'scene3d', title: 'Earth', alt: 'Earth', scene: { objects: [layer(6.4, 'grey', 1, 'Crust'), layer(6.43, 'blue', 0.55, 'Ocean')] } };
  assert.equal(checkVisual(cleanSpec(spec, KINDS_ALL)).spec.scene.objects.length, 2);
});

test('a plan entry counts as built when a part, a link or a tag carries its name; unnamed pieces of their own may stand for it', () => {
  const plan = { parts: [{ name: 'Crust', count: 1 }, { name: 'Rotation axis', count: 1 }, { name: 'Batteries', count: 2 }, { name: 'Ties', count: 2 }, { name: 'Maria', count: 5 }, { name: 'Moon craters', count: 3 }] };
  const scene = objects => ({ kind: 'scene3d', scene: { objects, links: [{ from: [0, -5, 0], to: [0, 5, 0], label: 'Axis of rotation' }], tags: [{ position: [0, 0, 0], text: 'Tie' }, { position: [0, 1, 0], text: 'Moon' }] } });
  const some = [{ shape: 'sphere', size: [4], label: 'Crust' }, { shape: 'box', size: [1, 1, 1], label: 'Battery' }];
  assert.deepEqual(missingEntries(plan, scene(some)).map(part => part.name), ['Maria', 'Moon craters']);
  // Copies of a named part (a 64-square board) never stand for another entry.
  assert.equal(missingEntries(plan, scene([...some, ...Array.from({ length: 64 }, () => ({ shape: 'sphere', size: [4] }))])).length, 2);
  // One unnamed set (64 squares of one shape) stands for one entry at most, never for two.
  assert.equal(missingEntries(plan, scene([...some, ...Array.from({ length: 64 }, () => ({ shape: 'box', size: [2, 0.2, 2] }))])).length, 2);
  // Two unnamed sets of their own, enough pieces: they may be the 8 left-out parts, so nothing is called missing.
  const sets = [...Array.from({ length: 5 }, () => ({ shape: 'sphere', size: [0.3] })), ...Array.from({ length: 3 }, () => ({ shape: 'sphere', size: [0.2] }))];
  assert.deepEqual(missingEntries(plan, scene([...some, ...sets])), []);
  assert.deepEqual(missingEntries({ ...plan, molecule: true }, scene(some)), [], 'a molecule is never added to by hand');
});

test('a part named by the word its entry ends in counts for the entry; patches of one body are one set', () => {
  const plan = { parts: [{ name: 'Lower mantle', count: 1 }, { name: 'Near-side maria', count: 5 }, { name: 'Tycho crater', count: 1 }, { name: 'Tycho rays', count: 8 }, { name: 'Highlands', count: 1 }] };
  const body = [{ shape: 'sphere', size: [4.6], cutaway: 90, label: 'Mantle' }, { shape: 'sphere', size: [7.9], cap: 40, label: 'Maria' },
    ...[25, 22, 18, 15].map(cap => ({ shape: 'sphere', size: [7.9], cap })), { shape: 'torus', size: [0.6, 0.15], label: 'Tycho' }];
  const spec = { kind: 'scene3d', scene: { objects: body } };
  // "Tycho" is not "Tycho rays"; the four unnamed maria are copies of Maria, so the set is whole.
  assert.deepEqual(missingEntries(plan, spec).map(part => part.name), ['Tycho crater', 'Tycho rays', 'Highlands']);
  assert.deepEqual(countProblems(plan, spec), []);
  assert.deepEqual(countProblems(plan, { kind: 'scene3d', scene: { objects: body.slice(0, 3) } }), ['Near-side maria: 2 of 5 built']);
});

test('a last word shared by two entries stands for neither; unnamed patches after a named one on its body are its copies', () => {
  const plan = { parts: [{ name: 'Inner core', count: 1 }, { name: 'Outer core', count: 1 }, { name: 'Large craters', count: 3 }, { name: 'Small craters', count: 10 }] };
  const spec = { kind: 'scene3d', scene: { objects: [{ shape: 'sphere', size: [2], label: 'Core' }, { shape: 'torus', size: [0.6, 0.1], label: 'Craters' }] } };
  assert.deepEqual(missingEntries(plan, spec).map(part => part.name), ['Inner core', 'Outer core', 'Large craters', 'Small craters']);
  assert.deepEqual(countProblems(plan, spec), [], 'neither crater set is matched to the one built under "Craters"');
});
