// Detailed 3D models finish in time, or keep the parts they finished (PR #425, the detailed car engine that
// timed out at 110 s with nothing to show). Drives writeVisual with a fake Claude: no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeVisual, keptParts } from '../lib/server/claudeVisual.mjs';
import { cleanSpec, KINDS_ALL } from '../lib/visualSpec.mjs';
import { readPartial } from '../lib/visualStream.mjs';

const ENV = { ANTHROPIC_API_KEY: 'sk-ant-test' };
const PLAN = JSON.stringify({ kind: 'scene3d', title: 'Car engine', parts: Array.from({ length: 24 }, (_, i) => ({ name: `Part ${i + 1}`, build: 'lathe', count: 2 })) });
const MODEL = JSON.stringify({ kind: 'scene3d', title: 'Car engine', alt: 'An engine.', scene: { objects: Array.from({ length: 12 }, (_, i) => ({ shape: 'box', size: [0.4, 0.4, 0.4], position: [i * 0.5 - 3, 0, 0], label: `Part ${i}` })) } });

const events = (text, stop = 'end_turn') => [
  ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } }],
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ...(text.match(/[\s\S]{1,40}/g) || []).map(piece => ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }]),
  ...(stop ? [['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]] : []),
].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');

// A stream that sends `text` and then breaks off (as when the call's own timer aborts it), or ends normally.
const stream = (text, { breaks = false, onSent = null } = {}) => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(events(text, breaks ? null : 'end_turn')));
    if (breaks) setTimeout(() => { onSent?.(); controller.error(new Error('Request was aborted.')); }, 5);
    else controller.close();
  },
}), { headers: { 'content-type': 'text/event-stream' } });

const message = text => new Response(JSON.stringify({ id: 'p', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });

function claude({ plans = [PLAN], builds = [], clock = null, repairs = [], adds = [] }) {
  const seen = { plans: 0, checks: 0, builds: 0 };
  const repaired = [];
  const added = [];
  const fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    const system = body.system?.[0]?.text || '';
    // The repair of a model built short of its plan (counted apart from the builds).
    // The parts of plan entries the build left out (counted apart too).
    if (system.startsWith('You add the parts')) { added.push(body.messages[0].content); return message(adds.shift() || '{"parts": []}'); }
    if (system.startsWith('You place the missing copies')) { repaired.push(body.messages[0].content); return message(repairs.shift() || '{"add": []}'); }
    if (system.startsWith('You plan one visual')) { seen.plans += 1; clock?.tick(55000); return message(plans.shift() || '{}'); }
    if (system.startsWith('You check the plan')) { seen.checks += 1; return new Response(JSON.stringify({ id: 'k', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', content: [{ type: 'text', text: '{"ok": false, "problems": ["Add the oil pan."]}' }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } }); }
    seen.builds += 1;
    const next = builds.shift();
    return typeof next === 'function' ? next() : stream(next || 'not json');
  };
  return { fetch, seen, repaired, added };
}

test('a build cut off by its timer keeps the parts it finished', async () => {
  const half = MODEL.slice(0, -150);
  const fake = claude({ builds: [() => stream(half, { breaks: true })] });
  const made = await writeVisual({ text: 'A car engine', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: fake.fetch, timeoutMs: 75000, budgetMs: 140000, now: (() => { let t = 0; return () => (t += 1); })() });
  // the fake clock barely moves, but the build's own timer is what broke the stream: the kept parts are returned
  assert.equal(made.partial, true);
  assert.ok(made.spec.scene.objects.length >= 8 && made.spec.scene.objects.length < 12, 'the finished parts, not the cut one');
  assert.match(made.spec.alt, /partly built/);
});

test('a student who left gets no kept model', async () => {
  const left = new AbortController();
  const fake = claude({ builds: [() => stream(MODEL.slice(0, -150), { breaks: true, onSent: () => left.abort() })] });
  const made = await writeVisual({ text: 'A car engine', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: fake.fetch, timeoutMs: 75000, budgetMs: 140000, signal: left.signal });
  assert.equal(made.spec, undefined);
  assert.ok(made.fallback);
});

test('a slow plan never leaves the build too little time: no plan check or second plan then', async () => {
  let t = 0;
  const clock = { tick: ms => { t += ms; } };
  const fake = claude({ builds: [MODEL], clock });
  const made = await writeVisual({ text: 'A car engine', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: fake.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => t });
  assert.ok(made.spec);
  assert.deepEqual(fake.seen, { plans: 1, checks: 0, builds: 1 }, 'a 55 s plan leaves 85 s: straight to the build');
  // A quick plan is checked, and planned again when the check finds a problem.
  let quick = 0;
  const fast = claude({ plans: [PLAN, PLAN], builds: [MODEL] });
  await writeVisual({ text: 'A car engine', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: fast.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (quick += 10) });
  assert.deepEqual(fast.seen, { plans: 2, checks: 1, builds: 1 });
});

test('a plan too long to build in time is cut when there is no time to plan it again', async () => {
  let t = 0;
  const long = JSON.stringify({ kind: 'scene3d', title: 'Car engine', parts: Array.from({ length: 60 }, (_, i) => ({ name: `Part ${i + 1}`, build: 'lathe' })) });
  let built = '';
  const fake = claude({ plans: [long], builds: [MODEL], clock: { tick: ms => { t += ms; } } });
  const spy = async (url, init) => { const body = JSON.parse(init.body); if (!(body.system?.[0]?.text || '').startsWith('You plan')) built = body.messages[0].content; return fake.fetch(url, init); };
  await writeVisual({ text: 'A car engine', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: spy, timeoutMs: 75000, budgetMs: 140000, now: () => t });
  assert.match(built, /Part 40:/);
  assert.doesNotMatch(built, /Part 41:/);
});

test('kept parts are not cut at 120 entries, keep their names, and a model-written # never collides with a copy', () => {
  const big = JSON.stringify({ kind: 'scene3d', title: 'Fan', alt: 'a', scene: { objects: Array.from({ length: 70 }, (_, i) => ({ shape: 'box', size: [0.1, 0.1, 0.1], position: [i * 0.1 - 3, 0, 0], repeat: { count: 2, step: [0, 0.3, 0] } })) } });
  const streamed = readPartial(big.slice(0, -40)).objects.length;
  assert.ok(streamed > 120);
  assert.equal(keptParts(big.slice(0, -40), KINDS_ALL).scene.objects.length, streamed, 'every part the student watched appear is kept');
  const ids = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [
    { shape: 'box', id: 'rod', size: [0.1, 1, 0.1], repeat: { count: 3, step: [1, 0, 0] } },
    { shape: 'box', id: 'rod#2', size: [0.1, 1, 0.1], position: [0, 3, 0] },
    { shape: 'box', id: 'link', size: [0.1, 1, 0.1], motion: { type: 'join', from: 'rod', to: 'rod#2' }, repeat: { count: 2 } },
  ] } }, KINDS_ALL).scene.objects.map(item => item.id);
  assert.deepEqual(ids, ['rod', 'rod#2', 'rod#3', undefined, 'link', undefined], 'a written id that a copy already has is dropped; only the first joined copy keeps its own id');
});

test('a spec cleaned twice (server, then the page) comes out the same, over 120 parts and with joins naming copies', () => {
  const objects = [
    { shape: 'cylinder', id: 'pin', size: [0.1, 0.3], position: [-1.5, -1, 0.3], motion: { type: 'spin', axis: 'x', about: [-1.5, -1, 0], seconds: 1 }, repeat: { count: 4, step: [1, 0, 0], phase_step: 0.25 } },
    { shape: 'cylinder', id: 'piston', size: [0.4, 0.5], position: [-1.5, 1, 0], motion: { type: 'slide', axis: 'y', distance: 0.5, seconds: 1 }, repeat: { count: 4, step: [1, 0, 0], phase_step: 0.25 } },
    { shape: 'box', size: [0.1, 2, 0.1], label: 'Rod 3', motion: { type: 'join', from: 'pin#3', to: 'piston#3' } },
    { shape: 'cylinder', id: 'pin2', size: [0.1, 0.3], position: [4, 0, 0] },
    ...Array.from({ length: 70 }, (_, i) => ({ shape: 'box', size: [0.1, 0.1, 0.1], position: [i * 0.1 - 3, 3, 0], repeat: { count: 2, step: [0, 0.3, 0] } })),
  ];
  const once = cleanSpec({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects } }, KINDS_ALL);
  const twice = cleanSpec(once, KINDS_ALL);
  assert.ok(once.scene.objects.length > 120);
  assert.deepEqual(twice, once);
  assert.deepEqual(once.scene.objects[8].motion, { type: 'join', from: 'pin#3', to: 'piston#3' }, 'a join can name one copy');
  assert.equal(new Set(once.scene.objects.map(item => item.id).filter(Boolean)).size, once.scene.objects.filter(item => item.id).length, 'no two parts share an id');
});

test('a cut-off molecule is never kept as a partial model', () => {
  const molecule = JSON.stringify({ kind: 'scene3d', title: 'Water', alt: 'a', scene: { molecule: { atoms: [{ el: 'O' }, { el: 'H' }, { el: 'H' }], bonds: [[0, 1, 1], [0, 2, 1]] } } });
  assert.equal(keptParts(molecule.slice(0, -10), KINDS_ALL), null);
});

test('the plan lays the model out, the build copies it at low effort, and the frame shows only as many labels as read well', async () => {
  const { readPlan, planText } = await import('../lib/server/claudeVisual.mjs');
  const plan = readPlan({ kind: 'scene3d', title: 'Engine', parts: [{ name: 'Block', build: 'box with rounded edges', where: 'centre [0, 0, 0], 4 wide, 3 tall', count: 1 }] }, ['scene3d']);
  assert.match(planText(plan), /- Block: box with rounded edges; at centre \[0, 0, 0\], 4 wide, 3 tall/);
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../lib/server/claudeVisual.mjs', import.meta.url), 'utf8');
  assert.match(source, /"where": ""/, 'the plan asks where each part goes');
  assert.doesNotMatch(source, /detailed \? \{ effort: 'medium' \}/, 'the build no longer thinks at medium');
  const scene = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  assert.match(scene, /const budget = Math\.max\(6, Math\.min\(14, Math\.round\(\(width \* height\) \/ 24000\)\)\);/);
  assert.match(scene, /!shown\.has\(item\.i\)/, 'labels past the budget are hidden (and take no click)');
});

test('with no plan (it timed out), the build thinks for itself at medium effort; with one, it writes at low', async () => {
  const efforts = [];
  const run = async plans => {
    const fake = claude({ plans, builds: [MODEL] });
    const spy = async (url, init) => { const body = JSON.parse(init.body); if (!/^You (plan|check|place|add)/.test(body.system?.[0]?.text || '')) efforts.push(body.output_config?.effort); return fake.fetch(url, init); };
    let t = 0;
    return writeVisual({ text: 'A car engine', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: spy, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10) });
  };
  await run(['not a plan']);
  await run([PLAN, PLAN]);
  assert.deepEqual(efforts, ['medium', 'low'], 'a plan that failed fast leaves time to think; a plan writes at low');
  // A plan that used its whole time (timed out): the build writes at low, or it would think past the limit.
  efforts.length = 0;
  let t = 0;
  const slow = claude({ plans: ['not a plan'], builds: [MODEL], clock: { tick: () => { t += 50000; } } });
  const spy = async (url, init) => { const body = JSON.parse(init.body); if (!/^You (plan|place|add)/.test(body.system?.[0]?.text || '')) efforts.push(body.output_config?.effort); return slow.fetch(url, init); };
  await writeVisual({ text: 'A car engine', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: spy, timeoutMs: 75000, budgetMs: 140000, now: () => t });
  assert.deepEqual(efforts, ['low']);
  const { readPlan, planText } = await import('../lib/server/claudeVisual.mjs');
  const plan = readPlan({ kind: 'scene3d', title: 'T', parts: [{ name: 'Fan', build: 'extrude', where: { centre: [0, 1, 0] } }], facts: ['22 blades'] }, ['scene3d']);
  assert.match(planText(plan), /Facts:\n- 22 blades\nParts:\n- Fan: extrude; at \{"centre":\[0,1,0\]\}/, 'facts first; a where given as an object is kept readable');
});

test('a model built short of its plan gets the missing copies, placed as the first one, added at the end', async () => {
  const plan = JSON.stringify({ kind: 'scene3d', title: 'Moon', parts: [{ name: 'Body', build: 'sphere', count: 1 }, { name: 'Craters', build: 'sphere cap', count: 4 }] });
  const model = JSON.stringify({ kind: 'scene3d', title: 'Moon', alt: 'The Moon.', scene: { objects: [
    { shape: 'sphere', size: [3], position: [0, 0, 0], color: 'grey', label: 'Body' },
    { shape: 'sphere', size: [3.02], cap: 8, position: [0, 0, 0], rotation: [90, 0, 0], color: 'muted', label: 'Craters' },
  ] } });
  const places = JSON.stringify({ add: [{ set: 'Craters', places: [{ position: [0, 0, 0], rotation: [40, 0, 20] }, { position: [0, 0, 0], rotation: [120, 0, -30] }, { position: [0, 0, 0], rotation: [10, 0, 0] }, { position: [0, 0, 0], rotation: [-60, 0, 0] }] }] });
  const fake = claude({ plans: [plan, plan], builds: [model], repairs: [places] });
  const parts = [];
  let t = 0;
  const { countProblems, readPlan } = await import('../lib/server/claudeVisual.mjs');
  const made = await writeVisual({ text: 'The Moon', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: fake.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10), onEvent: event => { if (event.type === 'part') parts.push(event.objects.length); } });
  assert.equal(fake.repaired.length, 1);
  assert.match(fake.repaired[0], /"Craters": 3 missing \(1 of 4 built\)/);
  const objects = made.spec.scene.objects;
  assert.equal(objects.length, 5, 'only as many as were missing');
  assert.deepEqual(objects.slice(2).map(part => [part.label, part.cap, part.size[0]]), [['', 8, 3.02], ['', 8, 3.02], ['', 8, 3.02]], 'each a copy of the first');
  assert.deepEqual(objects[2].rotation, [40, 0, 20]);
  assert.deepEqual(objects[4].rotation, [10, 0, 0], 'the extra fourth place is left out');
  assert.equal(parts.at(-1), 5, 'the page is sent the added copies');
  assert.deepEqual(countProblems(readPlan(JSON.parse(plan), KINDS_ALL), made.spec), []);
  // A place given only as a turn keeps the first one's position (a patch stays centred on its body).
  const turnsOnly = claude({ plans: [plan, plan], builds: [model], repairs: [JSON.stringify({ add: [{ set: 'Craters', places: [{ rotation: [40, 0, 20] }, { rotation: [120, 0, -30] }, { rotation: [10, 0, 0] }] }] })] });
  const turned = await writeVisual({ text: 'The Moon', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: turnsOnly.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10) });
  assert.equal(turned.spec.scene.objects.length, 5);
  assert.ok(turned.spec.scene.objects.slice(2).every(part => part.position.every(v => v === 0)));
  // A patch on a body given surface positions stays centred on the body, turned toward each one.
  const patchModel = JSON.stringify({ kind: 'scene3d', title: 'Moon', alt: 'Moon', scene: { objects: [
    { shape: 'sphere', size: [3.5], position: [0, 0, 0], color: 'grey', label: 'Moon' },
    { shape: 'sphere', size: [3.53], cap: 12, position: [0, 0, 0], color: 'black', label: 'Craters' } ] } });
  const onBody = claude({ plans: [plan, plan], builds: [patchModel], repairs: [JSON.stringify({ add: [{ set: 'Craters', places: [{ position: [3.5, 0, 0] }, { position: [0, 0, 3.5] }, { position: [0, -3.5, 0] }] }] })] });
  const patched = await writeVisual({ text: 'The Moon', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: onBody.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10) });
  const added = patched.spec.scene.objects.slice(2);
  assert.equal(added.length, 3);
  assert.ok(added.every(part => part.position.every(v => v === 0) && part.size[0] === 3.53));
  assert.deepEqual(added[0].rotation.map(v => Math.round(v) + 0), [0, 0, -90]);
  // A model built in full is never repaired.
  const whole = claude({ plans: [PLAN, PLAN], builds: [JSON.stringify({ kind: 'scene3d', title: 'T', alt: 'a', scene: { objects: [{ shape: 'box', size: [1, 1, 1], position: [0, 0, 0], label: 'Part 1', repeat: { count: 2, step: [1, 0, 0] } }] } })] });
  await writeVisual({ text: 'T', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: whole.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10) });
  assert.equal(whole.repaired.length, 0);
});

test('plan entries the build left out get their parts from one short call, added after the model and streamed', async () => {
  const plan = JSON.stringify({ kind: 'scene3d', title: 'Earth', parts: [{ name: 'Crust', build: 'sphere', count: 1 }, { name: 'Continents', build: 'sphere cap', count: 3 }, { name: 'Partial melt layer', build: 'sphere', count: 1 }] });
  const model = JSON.stringify({ kind: 'scene3d', title: 'Earth', alt: 'Earth', scene: { camera: [0, 2, 12], objects: [
    { shape: 'sphere', size: [4], position: [0, 0, 0], color: 'grey', label: 'Crust' },
    { shape: 'sphere', size: [2], position: [0, 0, 0], color: 'red', label: 'Partial melt' } ] } });
  const parts = JSON.stringify({ parts: [{ shape: 'sphere', size: [4.04], cap: 25, position: [0, 0, 0], rotation: [70, 0, 0], color: 'green', label: 'Continents', repeat: { at: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] } }] });
  const fake = claude({ plans: [plan, plan], builds: [model], adds: [parts] });
  const streamed = [];
  let t = 0;
  const made = await writeVisual({ text: 'Earth', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: fake.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10), onEvent: event => { if (event.type === 'part') streamed.push(event.objects.length); } });
  assert.equal(fake.added.length, 1, 'one call');
  assert.match(fake.added[0], /MISSING ENTRIES:\n- Continents ×3$/, '"Partial melt" counts as "Partial melt layer"');
  assert.equal(made.spec.scene.objects.at(-1).label, 'Continents');
  assert.equal(streamed.at(-1), made.spec.scene.objects.length);
  // Nothing left out: no call.
  const whole = claude({ plans: [plan, plan], builds: [JSON.stringify({ kind: 'scene3d', title: 'Earth', alt: 'Earth', scene: { objects: [...JSON.parse(model).scene.objects, JSON.parse(parts).parts[0]] } })] });
  await writeVisual({ text: 'Earth', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: whole.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10) });
  assert.equal(whole.added.length, 0);
});

test('a part the add call draws again over one the model has is left out', async () => {
  const plan = JSON.stringify({ kind: 'scene3d', title: 'Earth', parts: [{ name: 'Crust', build: 'sphere', count: 1 }, { name: 'Crust shell', build: 'sphere', count: 1 }, { name: 'Continents', build: 'sphere cap', count: 3 }] });
  const model = JSON.stringify({ kind: 'scene3d', title: 'Earth', alt: 'Earth', scene: { camera: [0, 2, 12], objects: [{ shape: 'sphere', size: [4], position: [0, 0, 0], color: 'grey', label: 'Crust', cutaway: 90 }] } });
  const flat = (extra) => ({ shape: 'sphere', label: '', color: 'grey', opacity: 1, position: [0, 0, 0], size: [4], rotation: [0, 0, 0], cap: 0, points: [], at: [], ...extra });
  const parts = JSON.stringify({ parts: [flat({ label: 'Crust shell', size: [4.04] }), flat({ label: 'Continents', color: 'green', size: [4.05], cap: 25, rotation: [70, 0, 0] })] });
  const fake = claude({ plans: [plan, plan], builds: [model], adds: [parts] });
  let t = 0;
  const made = await writeVisual({ text: 'Earth', detail: 'detailed', kinds: KINDS_ALL, env: ENV, fetch: fake.fetch, timeoutMs: 75000, budgetMs: 140000, now: () => (t += 10) });
  assert.deepEqual(made.spec.scene.objects.map(part => part.label), ['Crust', 'Continents']);
});
