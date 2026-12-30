// Ready-made 3D models (lib/preparedModels.mjs, lib/models/): what the files hold is what the app says they hold, every
// bone has its right name and side, and an ask no model covers is still built from shapes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { MODELS, modelContents, modelLines, preparedModel, readModel } from '../lib/preparedModels.mjs';
import { modelParts, partAsks, partGroups, partsNear } from '../lib/modelExplorer.mjs';
import { KINDS_ALL, cleanSpec, specProblem } from '../lib/visualSpec.mjs';
import { checkVisual } from '../lib/server/visualCheck.mjs';
import { keptParts, planProblems, planText, readPlan, visualPrompt } from '../lib/server/claudeVisual.mjs';

const spec = model => cleanSpec({ kind: 'scene3d', title: 'T', alt: 'Seen from the front.', scene: { model } }, KINDS_ALL);
const shown = model => modelContents(readModel(model)).parts.map(part => part.name);

// Each part of a .glb with its box in the scene (x: the figure's left, y: up, z: front) and its triangles.
function fileParts(model) {
  const bytes = readFileSync(new URL(`../public${model.file}`, import.meta.url));
  assert.equal(bytes.toString('latin1', 0, 4), 'glTF');
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  return gltf.nodes.filter(node => node.mesh !== undefined).map(node => {
    assert.ok(!node.rotation && !node.matrix, `${node.name} is only moved and scaled`);
    const [shape] = gltf.meshes[node.mesh].primitives;
    const { min, max, type } = gltf.accessors[shape.attributes.POSITION];
    assert.equal(type, 'VEC3');
    // Whole numbers standing for 0 to 1 (or -1 to 1), unless the accessor says they are plain values.
    const { componentType, normalized } = gltf.accessors[shape.attributes.POSITION];
    const unit = normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[componentType] : 1;
    const at = values => values.map((value, i) => (value / unit) * (node.scale?.[i] ?? 1) + (node.translation?.[i] ?? 0));
    const [low, high] = [at(min), at(max)];
    return { node: node.name, low, high, middle: low.map((value, i) => (value + high[i]) / 2), triangles: gltf.accessors[shape.indices].count / 3 };
  });
}
const files = new Map(MODELS.map(model => [model.id, fileParts(model)]));
const boxes = new Map(files.get('human-skeleton').map(part => [part.node, part]));

test('each file holds exactly the parts the app names, each name once, within the size every model keeps to', () => {
  for (const model of MODELS) {
    const inFile = files.get(model.id);
    assert.deepEqual(inFile.map(part => part.node).sort(), model.parts.map(part => part.node).sort(), model.id);
    assert.equal(new Set(model.parts.map(part => part.name)).size, model.parts.length, `${model.id}: a name used twice`);
    assert.ok(statSync(new URL(`../public${model.file}`, import.meta.url)).size < 2.5e6, `${model.id} is under 2.5 MB`);
    assert.ok(inFile.reduce((sum, part) => sum + part.triangles, 0) < 200000, `${model.id} is under 200,000 triangles`);
    const nodes = new Set(model.parts.map(part => part.node));
    const groups = new Set(model.parts.map(part => part.group));
    for (const { name = model.id, keys = [], groups: ofView = [], nodes: more = [] } of [model, ...(model.views || [])]) {
      for (const node of [...keys, ...more]) assert.ok(nodes.has(node), `${name}: ${node}`);
      for (const group of ofView) assert.ok(groups.has(group), `${name}: ${group}`);
    }
    for (const field of ['title', 'author', 'licence', 'licenceUrl', 'sourceUrl', 'changed']) assert.ok(model.credit[field], `${model.id} credits its ${field}`);
    assert.ok(model.simplified, `${model.id} says what it leaves out`);
  }
});

test('the skeleton has the bones of an adult, counted region by region (206, less the 7 it says it leaves out)', () => {
  const { parts, simplified } = preparedModel('human-skeleton');
  const count = pattern => parts.filter(part => pattern.test(part.node)).length;
  assert.equal(count(/^c\d$/), 7);
  assert.equal(count(/^t\d+$/), 12);
  assert.equal(count(/^l\d$/), 5);
  assert.equal(count(/^rib\d+-/), 24);
  assert.equal(count(/^(sacrum|coccyx)$/), 2);
  assert.equal(count(/^hip-/), 2);
  assert.equal(count(/^(clavicle|scapula|humerus|radius|ulna|femur|patella|tibia|fibula)-/), 18);
  assert.equal(count(/^(scaphoid|lunate|triquetrum|pisiform|trapezium|trapezoid|capitate|hamate)-/), 16);
  assert.equal(count(/^(talus|calcaneus|navicular|cuboid|cuneiform-\w+)-/), 14);
  assert.equal(count(/^metacarpal\d-/), 10);
  assert.equal(count(/^metatarsal\d-/), 10);
  assert.equal(count(/^finger-/), 28);
  assert.equal(count(/^toe-/), 28);
  const skull = parts.filter(part => part.group === 'Skull' && part.tone !== 'tooth').length;
  assert.equal(skull, 18); // 22, with the two palatines and the two inferior nasal conchae in the maxillae
  // The sternum is one bone in two parts here; the discs and teeth are not bones.
  const bones = parts.length - count(/^disc-/) - count(/^teeth-/) - 1;
  assert.equal(bones + 4, 206 - 7);
  for (const left of ['hyoid', 'ear bones', 'palatine', 'nasal conchae', 'xiphoid']) assert.match(simplified, new RegExp(left));
});

test('left and right are the skeleton\'s own, and each bone sits where it does in a body', () => {
  for (const model of MODELS) {
    const centre = model.id === 'human-skull' ? 0 : boxes.get('sternum-body').middle[0];
    for (const { node, middle } of files.get(model.id)) {
      const { name } = model.parts.find(part => part.node === node);
      if (/^Left /.test(name)) assert.ok(middle[0] > centre && node.endsWith('-l'), `${model.id}: ${name}`);
      if (/^Right /.test(name)) assert.ok(middle[0] < centre && node.endsWith('-r'), `${model.id}: ${name}`);
    }
  }
  const x = node => boxes.get(node).middle[0];
  const y = node => boxes.get(node).middle[1];
  const z = node => boxes.get(node).middle[2];
  const falling = nodes => nodes.slice(1).forEach((node, i) => assert.ok(y(node) < y(nodes[i]), `${node} is below ${nodes[i]}`));
  falling([...[1, 2, 3, 4, 5, 6, 7].map(i => `c${i}`), ...Array.from({ length: 12 }, (_, i) => `t${i + 1}`), ...[1, 2, 3, 4, 5].map(i => `l${i}`), 'sacrum', 'coccyx']);
  falling(['frontal', 'mandible', 'manubrium', 'sternum-body', 'hip-l', 'femur-l', 'patella-l', 'tibia-l', 'talus-l', 'calcaneus-l']);
  for (const s of ['l', 'r']) {
    const out = s === 'l' ? 1 : -1;
    falling([`clavicle-${s}`, `humerus-${s}`, `radius-${s}`, `scaphoid-${s}`, `metacarpal3-${s}`, `finger-proximal3-${s}`, `finger-middle3-${s}`, `finger-distal3-${s}`]);
    for (let i = 2; i <= 10; i += 1) assert.ok(boxes.get(`rib${i}-${s}`).high[1] < boxes.get(`rib${i - 1}-${s}`).high[1], `rib ${i} is below rib ${i - 1}`);
    assert.ok((x(`fibula-${s}`) - x(`tibia-${s}`)) * out > 0, 'the fibula is on the outside of the tibia');
    assert.ok(z(`patella-${s}`) > z(`femur-${s}`), 'the kneecap is in front');
    assert.ok(z(`calcaneus-${s}`) < z(`talus-${s}`), 'the heel is at the back');
    assert.ok(z(`scapula-${s}`) < z(`clavicle-${s}`), 'the shoulder blade is at the back');
    assert.ok((x(`metatarsal1-${s}`) - x(`metatarsal5-${s}`)) * out < 0, 'the big toe is on the inside');
    assert.ok((x(`cuneiform-medial-${s}`) - x(`cuboid-${s}`)) * out < 0, 'the cuboid is on the outside');
    // The forearm: the ulna's hook reaches higher and further back at the elbow; the radius ends over the thumb side of the wrist.
    assert.ok(boxes.get(`ulna-${s}`).high[1] > boxes.get(`radius-${s}`).high[1], 'the ulna reaches past the radius at the elbow');
    assert.ok(boxes.get(`ulna-${s}`).low[2] < boxes.get(`radius-${s}`).low[2], 'the ulna is at the back of the elbow');
    assert.ok(z(`radius-${s}`) > z(`ulna-${s}`), 'the radius is on the thumb side');
    // Fingers and toes in order, each with its bones in order.
    for (let i = 2; i <= 5; i += 1) {
      assert.ok(z(`metacarpal${i}-${s}`) < z(`metacarpal${i - 1}-${s}`), `metacarpal ${i} is behind metacarpal ${i - 1}`);
      assert.ok((x(`metatarsal${i}-${s}`) - x(`metatarsal${i - 1}-${s}`)) * out > 0, `metatarsal ${i} is outside metatarsal ${i - 1}`);
      falling([`metacarpal${i}-${s}`, `finger-proximal${i}-${s}`, `finger-middle${i}-${s}`, `finger-distal${i}-${s}`]);
      const toes = [`metatarsal${i}-${s}`, `toe-proximal${i}-${s}`, `toe-middle${i}-${s}`, `toe-distal${i}-${s}`];
      toes.slice(1).forEach((node, k) => assert.ok(z(node) > z(toes[k]), `${node} is in front of ${toes[k]}`));
    }
    falling([`metacarpal1-${s}`, `finger-proximal1-${s}`, `finger-distal1-${s}`]);
    // The hands hang with the thumb to the front: the radius and the scaphoid are on the thumb's side, the pisiform on the palm (toward the body).
    assert.ok(z(`metacarpal1-${s}`) > z(`metacarpal5-${s}`), 'the thumb is to the front');
    assert.ok(z(`scaphoid-${s}`) > z(`triquetrum-${s}`) && z(`trapezium-${s}`) > z(`hamate-${s}`), 'wrist bones run thumb side to little finger side');
    assert.ok(y(`lunate-${s}`) > y(`capitate-${s}`), 'the lunate is in the row nearer the arm');
    assert.ok((x(`pisiform-${s}`) - x(`triquetrum-${s}`)) * out < 0, 'the pisiform is on the palm side of the triquetrum');
  }
});

test('a skeleton is shown whole, by region, by bone, or by both sides of a pair, and a second clean changes nothing', () => {
  assert.equal(shown({ id: 'human-skeleton' }).length, 202);
  assert.equal(shown({ id: 'human-skeleton', only: ['Left hand'] }).length, 27);
  assert.ok(shown({ id: 'human-skeleton', only: ['Left hand'] }).every(name => name.startsWith('Left ')));
  assert.equal(shown({ id: 'human-skeleton', only: ['hand'] }).length, 54);
  assert.deepEqual(shown({ id: 'human-skeleton', only: ['femurs'] }), ['Left femur', 'Right femur']);
  assert.deepEqual(shown({ id: 'human-skeleton', only: ['Pelvis'] }).sort(), ['Coccyx', 'Left hip bone', 'Right hip bone', 'Sacrum']);
  for (const model of [{ id: 'human-skeleton' }, { id: 'human-skeleton', only: ['hand'], labels: ['scaphoid'] }, { id: 'human-skull', only: ['Mandible'] }]) {
    const once = spec(model);
    assert.deepEqual(cleanSpec(JSON.parse(JSON.stringify(once)), KINDS_ALL), once);
    assert.deepEqual(checkVisual(once).spec.scene, once.scene);
    assert.equal(once.scene.measured, true); // no "More detail": there is nothing more to build
    assert.equal(once.scene.spin, false);
  }
  assert.match(spec({ id: 'human-skeleton' }).alt, /^Human skeleton, a ready-made model\. Leaves out the hyoid/);
});

test('the usual names for bones and groups of bones are understood, by side too', () => {
  const size = (id, ...only) => shown({ id, only }).length;
  const counts = { Sternum: 2, Ribs: 24, 'Left ribs': 12, Vertebrae: 24, 'Cervical vertebrae': 7, 'Thoracic vertebrae': 12, Atlas: 1, Axis: 1, Carpals: 16, 'Left carpals': 8, Tarsals: 14,
    Metacarpals: 10, Phalanges: 56, Wrist: 16, Feet: 52, Teeth: 2, Cranium: 8, 'Vertebral column': 30, Scapulae: 2, Patellae: 2, Maxillae: 2, 'Index finger': 6, 'Right index finger': 3, 'Left kneecap': 1, 'Left forearm': 2, Skull: 20, Jaw: 1, 'Temporal bones': 2,
    'Seventh cervical vertebra': 1, 'Twelfth thoracic vertebra': 1, '5th lumbar vertebra': 1, 'First rib': 2, 'Left first rib': 1, 'Right twelfth rib': 1, 'First metacarpal': 2, 'Left first metatarsal': 1, 'Second toe': 6, 'Little toe': 6, 'Big toe': 4, Femora: 2, Tibiae: 2, Fibulae: 2, Humeri: 2, Radii: 2, Ulnae: 2,
    'True ribs': 14, 'False ribs': 10, 'Floating ribs': 4, 'Proximal phalanges': 20, 'Distal phalanges': 20, 'Pelvic girdle': 2, Ribcage: 26, 'Axial skeleton': 76, 'Appendicular skeleton': 126 };
  for (const [name, count] of Object.entries(counts)) assert.equal(size('human-skeleton', name), count, name);
  assert.equal(size('human-skull', 'Skull'), 20);
  assert.deepEqual(readModel({ id: 'human-skeleton', only: ['Skeleton'] }).only, []);
  assert.deepEqual(readModel({ id: 'human-skeleton', only: ['Vertebral column'] }).only, ['Spine'], 'the piece it is, with its own view');
  assert.deepEqual(readModel({ id: 'human-skeleton', labels: ['Atlas', 'Left femur'] }).labels, ['Atlas (C1 vertebra)', 'Left femur']);
  // Every name in the list stands for something.
  for (const model of MODELS) for (const { names } of model.also || []) for (const name of names) {
    if (model.id === 'human-skeleton') assert.ok(size(model.id, name) > 0, name);
  }
});

test('names asked for are spread over the body, and the view opens on a small region only when all of them are in it', () => {
  const open = (labels, only = []) => modelContents(readModel({ id: 'human-skeleton', labels, only }));
  const places = ({ keys }) => new Set(keys.slice(0, 6).map(part => part.group.replace(/^(Left|Right) /, ''))).size;
  // Groups by name: each gets its turn, so the six names a phone has room for are not all on the skull.
  for (const labels of [['Axial skeleton', 'Appendicular skeleton'], ['Skull', 'Spine', 'Rib cage', 'Pelvis', 'Left arm', 'Left leg'], ['Frontal bone', 'Mandible', 'Maxilla', 'Parietal bone', 'Temporal bone', 'Clavicle', 'Sternum', 'Femur']]) {
    const view = open(labels);
    assert.ok(places(view) >= 4, labels.join());
    assert.equal(view.close, undefined, labels.join());
    assert.ok(view.keys.length <= 12);
  }
  // All in one small region: the view opens on it, from the side that region is best seen from.
  for (const [labels, size, name] of [[['Skull'], 20, 'Frontal bone'], [['Frontal bone', 'Left maxilla', 'Vomer'], 20, 'Frontal bone'], [['Right scaphoid', 'Right lunate', 'Right hamate'], 27, 'Right hamate'], [['Hand'], 27, 'Left hamate'], [['Ribs'], 26, 'Left 1st rib'], [['Hip', 'Sacrum', 'Coccyx'], 4, 'Sacrum']]) {
    const view = open(labels);
    assert.equal(view.close?.length, size, labels.join());
    assert.ok(view.close.includes(name), labels.join());
    assert.equal(view.parts.length, 202, 'the rest of the body is still there');
  }
  assert.deepEqual(open(['Skull']).keys.slice(0, 4).map(part => part.name), ['Frontal bone', 'Mandible', 'Left parietal bone', 'Left maxilla'], 'the best known first');
  // Both hands: it opens on the first one named. Different bones of each hand: none is left out of view. Without a side, one of each pair is enough.
  const hands = open(['Right hand', 'Left hand']);
  assert.ok(hands.close.includes('Right lunate') && hands.keys.length >= 6 && hands.keys.every(part => hands.close.includes(part.name)));
  for (const labels of [['Left scaphoid', 'Right lunate', 'Right hamate'], ['Left hand', 'Right foot']]) assert.equal(open(labels).close, undefined, labels.join());
  assert.deepEqual(open(['scaphoid', 'lunate', 'hamate']).keys.map(part => part.name), ['Left scaphoid', 'Left lunate', 'Left hamate']);
  assert.equal(open(['scaphoid', 'lunate', 'hamate']).close?.length, 27);
  assert.ok(open(['Right scaphoid', 'lunate', 'hamate']).close.includes('Right lunate'), 'the side one of them names');
  assert.equal(new Set(open(['Ribs']).keys.map(part => part.node.split('-')[0])).size, 12, 'twelve different ribs');
  // One or two names, or names on a long limb, read well on the whole body; a region shown alone fills the frame anyway.
  for (const view of [open([]), open(['Mandible']), open(['Left femur', 'Left tibia', 'Left patella']), open(['scaphoid', 'lunate', 'hamate'], ['Left hand'])]) assert.equal(view.close, undefined);
  // A list saved before names were shared out (cut off at 17, all skull) gets the usual names, read again or not.
  const saved = preparedModel('human-skeleton').parts.slice(0, 17).map(part => part.name);
  const usual = open([]).keys;
  assert.deepEqual(open(saved).keys, usual);
  assert.deepEqual(modelContents({ id: 'human-skeleton', only: [], labels: saved }).keys, usual);
});

test('what no model holds is not shown as if it did: the reason tells the next try to build it from shapes', () => {
  for (const model of [{ id: 'human-muscles' }, { id: 'human-skeleton', only: ['Biceps'] }, { id: 'human-skeleton', only: ['Left femur', 'Biceps brachii'] }, { id: 'human-skull', only: ['Brain'] }, {}]) {
    assert.equal(spec(model), null);
    assert.match(specProblem({ kind: 'scene3d', scene: { model } }), /from shapes/);
  }
});

test('the models are offered to Claude by what they cover, and a plan can choose one', () => {
  const prompt = visualPrompt(KINDS_ALL);
  for (const model of MODELS) assert.ok(prompt.includes(`"${model.id}": ${model.covers}`), model.id);
  assert.ok(modelLines().includes('no muscles'));
  assert.ok(!visualPrompt(KINDS_ALL.filter(kind => kind !== 'scene3d')).includes('human-skeleton'));
  const plan = readPlan({ kind: 'scene3d', title: 'Skeleton', model: 'human-skeleton', parts: [{ name: 'Femur', build: 'label' }] }, KINDS_ALL);
  assert.equal(plan.model, 'human-skeleton');
  assert.deepEqual(planProblems(plan), []);
  assert.match(planText(plan), /scene\.model with id "human-skeleton"/);
  assert.equal(readPlan({ kind: 'scene3d', title: 'Arm', model: 'human-muscles', parts: [{ name: 'Biceps', build: 'lathe' }] }, KINDS_ALL).model, undefined);
  assert.equal(keptParts('{"kind": "scene3d", "title": "S", "scene": {"model": {"id": "human-skel', KINDS_ALL), null, 'one cut off is never kept');
});

test('the explorer lists every bone under its region, and asks about one among its neighbours', () => {
  const { scene } = spec({ id: 'human-skeleton' });
  const groups = partGroups(scene);
  assert.equal(modelParts(scene).length, 202);
  assert.deepEqual(groups.flatMap(group => group.parts), modelParts(scene));
  assert.equal(groups[0].name, 'Skull');
  assert.ok(partsNear(scene, 'Left lunate').includes('Left scaphoid'));
  assert.ok(partsNear(scene, 'Left lunate').length <= 60);
  assert.equal(partGroups(spec({ id: 'human-skeleton', only: ['Pelvis'] }).scene), null, 'a few parts need no headings');
});

test('a statue has named points with a sourced fact each, a line about the work, and what the scan was made from', () => {
  const statues = MODELS.filter(model => model.work);
  assert.equal(statues.length, 7);
  for (const statue of statues) {
    const { scene, alt } = spec({ id: statue.id });
    assert.deepEqual(modelParts(scene).sort(), statue.spots.map(item => item.name).sort(), 'the points are listed, not the scan');
    for (const field of ['artist', 'date', 'material', 'location', 'scanOf']) assert.ok(statue.work[field], `${statue.id}: ${field}`);
    assert.ok(alt.includes(statue.work.artist), statue.id);
    const [{ low, high }] = files.get(statue.id);
    const long = Math.max(...high.map((value, i) => value - low[i]));
    for (const { name, at, note, noteSource } of statue.spots) {
      assert.ok(note.endsWith('.') && noteSource.length && noteSource.every(url => url.startsWith('https://')), `${statue.id}: ${name}`);
      at.forEach((value, i) => assert.ok(value > low[i] - long * 0.02 && value < high[i] + long * 0.02, `${statue.id}: ${name} is on the statue`));
      assert.deepEqual(partAsks(name, statue.name, note).map(ask => ask.key), ['cards', 'quiz']);
      assert.ok(partAsks(name, statue.name, note)[0].text.includes(note));
    }
    assert.deepEqual(cleanSpec(JSON.parse(JSON.stringify(spec({ id: statue.id, only: [statue.spots[1].name] }))), KINDS_ALL), spec({ id: statue.id, only: [statue.spots[1].name] }));
    assert.equal(modelContents(spec({ id: statue.id, only: [statue.spots[1].name] }).scene.model).spots[0].name, statue.spots[1].name, 'the point asked about is named first');
  }
});

test('a nude statue says so first, is loaded only after a yes, and is never offered unasked', () => {
  const nude = MODELS.filter(model => model.notice).map(model => model.id);
  assert.deepEqual(nude.sort(), ['greek-slave-powers', 'venus-de-milo']);
  for (const model of MODELS) if (/^(Full|Bare to)/.test(model.work?.nudity || '')) assert.ok(model.notice, model.id);
  const lines = modelLines().split(/(?="[a-z0-9-]+": )/);
  for (const model of MODELS) {
    const line = lines.find(text => text.startsWith(`"${model.id}"`));
    assert.equal(line.includes('never as an example of your own choosing'), nude.includes(model.id), model.id);
  }
  const scene = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  // The one way in: without a yes the scene that loads the file is never rendered.
  assert.match(scene, /export default function Scene3D\(props\) \{[\s\S]*if \(!model\?\.notice \|\| agreed\.has\(model\.id\)\) return <Scene \{\.\.\.props\}/);
  assert.ok(!/export function Scene\b/.test(scene));
  assert.match(scene, /agreed\.add\(model\.id\); setPresses\(n => n \+ 1\)/, 'each press redraws, also after the notice came back');
  assert.match(scene, /const agreed = new Set\(\);\nonStudentReset\(\(\) => agreed\.clear\(\)\);/);
});

test('the file is fetched only for a ready-made model, and if it fails the student gets the parts and a way to try again', () => {
  const scene = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  assert.match(scene, /contents \? import\('\.\/readyModel'\)/);
  assert.ok(!/^import .*readyModel/m.test(scene));
  assert.match(scene, /This 3D model didn/);
});
