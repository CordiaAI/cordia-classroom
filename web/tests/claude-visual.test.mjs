// Claude's visuals (/api/visual with the default engine): the spec checks, the stored SVG, and the
// service with a fake model, database and storage.
import assert from 'node:assert/strict';
import { KINDS_2D, KINDS_ALL, cleanSpec, cleanSvgSource, svgPaint } from '../lib/visualSpec.mjs';
import { LIGHT_PALETTE, bakeSvg, visualPrompt } from '../lib/server/claudeVisual.mjs';
import { createVisualService } from '../lib/server/napkinVisual.mjs';
import { niceTicks, formatValue } from '../components/visuals/chartMath.mjs';
import { partialReader, readPartial } from '../lib/visualStream.mjs';
import { fakeBudget } from './helpers/budget-fake.mjs';

const SVG = '<svg viewBox="0 0 800 500"><rect class="box-c1" x="20" y="20" width="200" height="80" rx="12"/><text class="ink" x="120" y="66" text-anchor="middle">Nucleus</text><line class="arrow line-c2" x1="220" y1="60" x2="400" y2="60"/></svg>';

// ---- spec checks ----
{
  const flow = cleanSpec({ kind: 'mermaid', title: 'Water cycle', alt: 'A loop.', mermaid: '%%{init: {"theme":"dark"}}%%\nflowchart LR\n  A["Evaporation"] --> B["Condensation"]\n  click A callback\n  style A fill:#f00' });
  assert.equal(flow.code, 'flowchart LR\n  A["Evaporation"] --> B["Condensation"]', 'init, click and style lines are dropped');
  assert.equal(cleanSpec({ kind: 'mermaid', mermaid: 'alert(1)' }), null, 'only known diagram types');
  assert.equal(cleanSpec({ kind: 'mermaid', mermaid: '```mermaid\ntimeline\n  1914 : War begins\n```' }).code, 'timeline\n  1914 : War begins', 'code fences are removed');

  assert.ok(cleanSpec({ kind: 'svg', svg: SVG }), 'a plain labeled SVG passes');
  for (const bad of [
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"><rect/></svg>',
    '<svg><a href="https://x.test"><text>hi</text></a></svg>',
    '<svg><foreignObject><div/></foreignObject></svg>',
    '<svg><image href="https://x.test/a.png"/></svg>',
    '<svg><rect style="fill:url(https://x.test/t)"/></svg>',
    '<svg><use xlink:href="#a"/></svg>',
    '<svg><style>*{}</style></svg>',
    '<div>not svg</div>',
  ]) assert.equal(cleanSvgSource(bad), '', bad);

  const chart = cleanSpec({ kind: 'chart', chart: { type: 'bar', labels: ['2019', '2020'], series: [{ name: 'Sales', values: [3, '4.5'] }], unit: '%' } });
  assert.deepEqual(chart.chart.series, [{ name: 'Sales', values: [3, 4.5] }]);
  assert.equal(cleanSpec({ kind: 'chart', chart: { type: 'bar', labels: ['a', 'b'], series: [{ values: [1] }] } }), null, 'one value per label');
  assert.equal(cleanSpec({ kind: 'chart', chart: { type: 'pie', labels: ['a', 'b'], series: [{ values: [1, -1] }] } }), null, 'no negative slices');
  assert.equal(cleanSpec({ kind: 'chart', chart: { type: 'radar', labels: ['a', 'b'], series: [{ values: [1, 2] }] } }), null);

  const scene = { kind: 'scene3d', scene: { objects: [{ shape: 'sphere', position: [0, 99, 0], size: [1], color: 'c2', label: 'Oxygen' }, { shape: 'teapot' }], links: [{ from: [0, 0, 0], to: [1, 1, 1], arrow: true }] } };
  assert.equal(cleanSpec(scene, KINDS_2D), null, '3D only where the request allows it');
  const built = cleanSpec(scene, KINDS_ALL);
  assert.equal(built.scene.objects.length, 1, 'unknown shapes are dropped');
  assert.deepEqual(built.scene.objects[0].position, [0, 12, 0], 'positions are kept inside the scene');
  assert.equal(built.scene.links[0].color, 'muted');
  console.log('ok   spec checks');
}

// ---- colors and the stored file ----
{
  assert.deepEqual(svgPaint('arrow line-c2', LIGHT_PALETTE), { fill: 'none', stroke: LIGHT_PALETTE.c2, 'stroke-width': '1.75', arrow: true });
  assert.equal(svgPaint('label-c3', LIGHT_PALETTE).fill, LIGHT_PALETTE.c3);
  const baked = bakeSvg(SVG);
  assert.match(baked, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 800 500"><style>/);
  assert.match(baked, /\.arrow\.line-c2\{fill:none;stroke:#A2570E;stroke-width:1.75;marker-end:url\(#cv-arrow\)\}/);
  assert.match(baked, /<marker id="cv-arrow"/);
  assert.deepEqual(niceTicks(3, 87), [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(niceTicks(-4, 9), [-5, 0, 5, 10]);
  assert.equal(formatValue(12500, '%'), '12.5k%');
  assert.equal(formatValue(0.5, 'kg'), '0.5 kg');
  console.log('ok   colors, stored file, chart axes');
}

// ---- prompts ----
{
  assert.ok(!visualPrompt(KINDS_2D).includes('"scene3d"'), 'no 3D unless allowed');
  assert.ok(visualPrompt(KINDS_ALL).includes('"scene3d"'));
  assert.ok(!visualPrompt(['svg']).includes('"mermaid"'), 'covers are SVG only');
  console.log('ok   prompts');
}

// ---- the service, with a fake model ----
const USER = '11111111-2222-4333-8444-555555555555';
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const AUTH = `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: USER })}.sig`;
const ENV = { VISUAL_CLAUDE_USERS: ` ${'11111111-2222-4333-8444-555555555555'.toUpperCase()} , someone-else`, OPENAI_API_KEY: 'sk_test', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_API_URL: 'https://api.example.com' };

// Claude's streamed answer, as the API sends it: the text in small pieces.
function sse(model, text, stopReason = 'end_turn') {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ...(text.match(/[\s\S]{1,9}/g) || []).map(piece => ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }]),
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}

function world(replies, env = ENV) {
  const budget = fakeBudget();
  const state = { prompts: [], systems: [], stored: [], cache: new Map(), records: 0, checks: [], verdicts: [], plans: [], planReplies: [], planChecks: [], planVerdicts: [] };
  const fail = { store: () => false };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init = {}) => {
    const spent = budget.handle(String(url), init);
    if (spent) return spent;
    if (url === 'https://api.example.com/billing/status') return json({ plan: 'free' });
    if (url.endsWith('/rest/v1/rpc/feature_usage_counts')) return json([{ feature: 'visual', used: state.records }]);
    if (url.endsWith('/rest/v1/rpc/record_feature_usage')) { state.records += 1; return json(true); }
    // The shared reserve-before-run metering (lib/server/aiMeter.mjs reserveUnits): one ledger row per use.
    if (url.endsWith('/rest/v1/rpc/reserve_feature_usage')) {
      if (state.noReserve) return json({ code: 'PGRST202', message: 'not found' }, 404);
      const ask = JSON.parse(init.body);
      // Another draw takes some visuals between the count and the reserve.
      if (state.takenMeanwhile) { state.records += state.takenMeanwhile; state.takenMeanwhile = 0; }
      state.ledger ??= new Set();
      if (state.ledger.has(ask.p_request_key)) return json(true);
      if (state.records >= ask.p_limit) return json(false);
      state.ledger.add(ask.p_request_key); state.records += 1; state.reserved = [...(state.reserved || []), ask];
      return json(true);
    }
    if (url.endsWith('/rest/v1/rpc/release_feature_usage')) {
      const ask = JSON.parse(init.body);
      if (state.ledger?.delete(ask.p_request_key)) state.records -= 1;
      state.released = [...(state.released || []), ask.p_request_key];
      return json(null);
    }
    if (url.includes('/rest/v1/visual_cache?key=eq.')) { const key = url.split('eq.')[1].split('&')[0]; return json(state.cache.has(key) ? [state.cache.get(key)] : []); }
    if (url.endsWith('/rest/v1/visual_cache')) { const row = JSON.parse(init.body); state.cache.set(row.key, row); return json(null, 201); }
    if (url.includes('/storage/v1/object/visuals/') && init.method === 'DELETE') { state.removed = [...(state.removed || []), url]; return json({}); }
    if (url.includes('/storage/v1/object/visuals/') && fail.store(url)) return json({ error: 'down' }, 500);
    if (url.includes('/storage/v1/object/visuals/')) { state.stored.push({ url, body: init.body }); return json({ Key: 'ok' }); }
    if (url === 'https://api.openai.com/v1/chat/completions') {
      const body = JSON.parse(init.body);
      // The accuracy check (lib/server/visualCheck.mjs): answered from state.verdicts, ok by default.
      if (body.messages[0].content.startsWith('You plan one visual')) { state.plans.push(body.messages[1].content); return json({ choices: [{ message: { content: state.planReplies.shift() || '{}' }, finish_reason: 'stop' }] }); }
      if (body.messages[0].content.startsWith('You check the plan')) { state.planChecks.push(body.messages[1].content); return json({ choices: [{ message: { content: state.planVerdicts.shift() || '{"ok": true}' }, finish_reason: 'stop' }] }); }
      if (body.messages[0].content.startsWith('You check a study visual')) { state.checks.push(body.messages[1].content); return json({ choices: [{ message: { content: state.verdicts.shift() || '{"ok": true}' }, finish_reason: 'stop' }] }); }
      state.prompts.push(body.messages); (state.maxTokens ??= []).push(body.max_tokens ?? body.max_completion_tokens);
      return json({ choices: [{ message: { content: replies.shift() }, finish_reason: 'stop' }] });
    }
    if (String(url).startsWith('https://api.anthropic.com/v1/messages')) {
      const body = JSON.parse(init.body);
      // The plan (lib/server/claudeVisual.mjs planVisual): from state.plans, else none (the visual is built without one).
      if ((body.system?.[0]?.text || '').startsWith('You plan one visual')) {
        state.plans.push(body.messages[0].content);
        const plan = state.planReplies.shift() || '{}';
        if (body.stream) return sse(body.model, plan);
        return json({ id: 'msg_p', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: plan }], usage: { input_tokens: 1, output_tokens: 1 } });
      }
      if ((body.system?.[0]?.text || '').startsWith('You check the plan')) {
        state.planChecks.push(body.messages[0].content);
        const verdict = state.planVerdicts.shift() || '{"ok": true}';
        return json({ id: 'msg_k', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: verdict }], usage: { input_tokens: 1, output_tokens: 1 } });
      }
      if ((body.system?.[0]?.text || '').startsWith('You check a study visual')) {
        state.checks.push(body.messages[0].content);
        const verdict = state.verdicts.shift() || '{"ok": true}';
        if (body.stream) return sse(body.model, verdict);
        return json({ id: 'msg_c', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: verdict }], usage: { input_tokens: 1, output_tokens: 1 } });
      }
      state.prompts.push(body.messages); (state.maxTokens ??= []).push(body.max_tokens); (state.efforts ??= []).push(body.output_config?.effort);
      state.systems.push(body.system?.[0]?.text || '');
      if (body.stream) return sse(body.model, replies.shift(), state.stopReasons?.shift() || 'end_turn');
      return json({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: replies.shift() }], usage: { input_tokens: 1, output_tokens: 1 } });
    }
    throw new Error(`unexpected ${init.method || 'GET'} ${url}`);
  };
  const service = createVisualService({ env, fetch });
  // As /api/visual calls it: with time for one more try (note covers pass none).
  return { state, budget: budget.state, fail, service: { ...service, generate: ask => service.generate({ budgetMs: 140000, ...ask }) } };
}

{
  const mermaid = JSON.stringify({ kind: 'mermaid', title: 'Stages of mitosis', alt: 'Four stages in order.', mermaid: 'flowchart LR\n  A["Prophase"] --> B["Metaphase"]' });
  const { state, service } = world([mermaid]);
  assert.equal(service.engine, 'napkin', 'everyone else keeps Napkin');
  assert.equal(service.engineFor(USER), 'claude', 'the listed account gets Claude');
  const first = await service.generate({ authorization: AUTH, text: 'Prophase: chromosomes condense.\nMetaphase: they line up.' });
  assert.equal(first.body.status, 'ok');
  assert.deepEqual(first.body.visuals, [{ spec: { kind: 'mermaid', title: 'Stages of mitosis', alt: 'Four stages in order.', code: 'flowchart LR\n  A["Prophase"] --> B["Metaphase"]' } }]);
  assert.equal(first.body.alt, 'Four stages in order.');
  assert.equal(first.body.title, 'Stages of mitosis');
  assert.equal(state.records, 1, 'a drawn visual counts once');
  assert.equal(state.stored.length, 0, 'a Mermaid visual is drawn in the page, nothing stored');
  const again = await service.generate({ authorization: AUTH, text: 'Prophase: chromosomes condense.\nMetaphase: they line up.', theme: 'dark' });
  assert.equal(again.body.cached, true, 'the same text in the other theme comes from the cache');
  assert.equal(state.prompts.length, 1);
  console.log('ok   Mermaid visual, cached across themes');
}

{
  const svg = JSON.stringify({ kind: 'svg', title: 'Parts of a cell', alt: 'A cell with its nucleus.', svg: SVG });
  const { state, service } = world([svg]);
  const made = await service.generate({ authorization: AUTH, text: 'The nucleus holds the DNA.', variations: 1, kinds: ['svg'] });
  assert.equal(made.body.status, 'ok');
  assert.equal(state.stored.length, 1, 'an SVG is also kept as a file (covers, Outline)');
  assert.match(state.stored[0].body, /<style>/);
  assert.match(made.body.visuals[0].url, /^https:\/\/db.example.co\/storage\/v1\/object\/public\/visuals\/.+\/0\.svg$/);
  assert.match(state.prompts[0][0].content, /"svg"/);
  assert.doesNotMatch(state.prompts[0][0].content, /"mermaid": steps/, 'a cover asks for SVG only');
  console.log('ok   SVG visual stored as a file');
}

{
  // A flashcard's visual: SVG only, stored twice (light and dark colors), its own cache entry, Claude accounts only.
  const svg = JSON.stringify({ kind: 'svg', title: 'Parts of a cell', alt: 'A cell with its nucleus.', svg: SVG });
  const { state, service } = world([svg]);
  const made = await service.generate({ authorization: AUTH, text: 'Nucleus', context: 'Holds the DNA', forCard: true });
  assert.equal(made.body.status, 'ok');
  assert.equal(state.stored.length, 2, 'light and dark files');
  const { DARK_PALETTE, LIGHT_PALETTE } = await import('../lib/visualPalette.mjs');
  assert.ok(state.stored[0].body.includes(LIGHT_PALETTE.ink) && state.stored[1].body.includes(DARK_PALETTE.ink));
  assert.match(made.body.visuals[0].url, /\/0\.svg$/);
  assert.match(made.body.visuals[0].darkUrl, /\/1\.svg$/);
  assert.match(state.prompts[0][0].content, /"svg"/);
  assert.doesNotMatch(state.prompts[0][0].content, /"mermaid": steps/, 'a card asks for SVG only');
  assert.equal(state.records, 1, 'counts as one visual');
  const again = await service.generate({ authorization: AUTH, text: 'Nucleus', context: 'Holds the DNA', forCard: true });
  assert.equal(again.body.cached, true);
  assert.equal(again.body.visuals[0].darkUrl, made.body.visuals[0].darkUrl, 'the cache keeps the dark file');
  const OTHER = '99999999-2222-4333-8444-555555555555';
  const other = `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: OTHER })}.sig`;
  assert.equal((await service.generate({ authorization: other, text: 'Nucleus', forCard: true })).httpStatus, 403, 'Napkin accounts get no card visuals');
  assert.equal(state.records, 1, 'a refused card visual is not counted');
  const { cacheKey } = await import('../lib/server/napkinVisual.mjs');
  const ask = { text: 'Nucleus', context: 'Holds the DNA', engine: 'claude', kinds: ['svg'], theme: 'light' };
  assert.notEqual(cacheKey({ ...ask, forCard: true }), cacheKey(ask), 'a card visual has its own cache entry');
  console.log('ok   flashcard visual: SVG, light and dark, Claude accounts only');
}

{
  // A card keeps only stored files: when the dark file can't be stored, nothing is charged or cached.
  const svg = JSON.stringify({ kind: 'svg', title: 'Parts of a cell', alt: 'A cell with its nucleus.', svg: SVG });
  const { state, service, fail } = world([svg, svg]);
  fail.store = path => path.endsWith('/1.svg');
  const made = await service.generate({ authorization: AUTH, text: 'Nucleus', forCard: true });
  assert.deepEqual(made.body, { engine: 'claude', status: 'fallback', reason: 'store' });
  assert.equal(state.records, 0, 'not counted');
  assert.equal(state.cache.size, 0, 'not cached, so Try again draws again');
  assert.match(String(state.removed), /\/0\.svg$/, 'the stored light file is removed');
  console.log('ok   flashcard visual: a storage failure costs nothing');
}

{
  const scene = JSON.stringify({ kind: 'scene3d', title: 'Water molecule', alt: 'Oxygen bonded to two hydrogens.', scene: { objects: [{ shape: 'sphere', position: [0, 0, 0], size: [1], color: 'c6', label: 'O' }] } });
  const { state, service } = world([scene, scene, scene]);
  const flat = await service.generate({ authorization: AUTH, text: 'A water molecule', request: 'show me a 3D water molecule' });
  assert.equal(flat.body.status, 'fallback', 'a 3D answer to a 2D-only request is not used, even on the second try');
  assert.equal(flat.body.reason, 'model_error');
  assert.equal(state.prompts.length, 2, 'one more try, no more');
  assert.equal(state.records, 0, 'a visual that was not drawn is not counted');
  const solid = await service.generate({ authorization: AUTH, text: 'A water molecule', request: 'show me a 3D water molecule', allow3d: true });
  assert.equal(solid.body.visuals[0].spec.kind, 'scene3d');
  assert.equal(solid.body.engine, 'claude');
  assert.match(state.prompts[2][1].content, /STUDENT ASKED FOR:\nshow me a 3D water molecule/);
  console.log('ok   3D only where allowed');
}

{
  const { state, service } = world(['not json', 'still not json']);
  const made = await service.generate({ authorization: AUTH, text: 'Something to draw here', budgetMs: 0 });
  assert.deepEqual(made.body, { engine: 'claude', status: 'fallback', reason: 'model_error' });
  assert.equal(state.prompts.length, 1, 'no second try unless the route gave time for one (note covers)');
  const roomy = world(['not json', 'still not json']);
  await roomy.service.generate({ authorization: AUTH, text: 'Something to draw here' });
  assert.equal(roomy.state.prompts.length, 2, '/api/visual allows one more try');
  assert.equal(state.records, 0);
  console.log('ok   a broken answer falls back');
}

{
  const chart = JSON.stringify({ kind: 'chart', title: 'Votes', alt: 'Bar chart.', chart: { type: 'bar', labels: ['A', 'B'], series: [{ name: 'Votes', values: [10, 20] }] } });
  const { state, service } = world([chart], { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' });
  const made = await service.generate({ authorization: AUTH, text: 'A got 10 votes and B got 20.' });
  assert.equal(made.body.visuals[0].spec.kind, 'chart');
  assert.equal(state.prompts.length, 1, 'Claude wrote it');
  const bare = createVisualService({ env: { VISUAL_ENGINE: 'claude', NEXT_PUBLIC_API_URL: 'https://api.example.com' }, fetch: async () => new Response(JSON.stringify({ plan: 'free' })) });
  assert.deepEqual((await bare.generate({ authorization: AUTH, text: 'Some text here' })).body, { status: 'fallback', reason: 'not_configured', missing: ['ANTHROPIC_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] });
  console.log('ok   Claude call and configuration');
}

{
  // Only the listed account: another student signed in gets Napkin, which isn't set up in this test.
  const OTHER = '99999999-2222-4333-8444-555555555555';
  const other = `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: OTHER })}.sig`;
  const { state, service } = world([]);
  const made = await service.generate({ authorization: other, text: 'Something to draw here' });
  assert.deepEqual(made.body, { status: 'fallback', reason: 'not_configured', missing: ['NAPKIN_API_KEY'] });
  assert.equal(state.prompts.length, 0, 'no Claude call for an account not in the list');
  assert.equal(createVisualService({ env: { ...ENV, VISUAL_CLAUDE_USERS: '', VISUAL_ENGINE: 'claude' } }).engineFor(OTHER), 'claude', 'VISUAL_ENGINE=claude is everyone');
  console.log('ok   only the listed accounts get Claude');
}

// ---- streaming: a 3D model readable piece by piece ----
const WATER = { kind: 'scene3d', title: 'Water molecule', alt: 'Oxygen bonded to two hydrogens at 104.5 degrees.', scene: { camera: [0, 2, 9], spin: true, objects: [
  { shape: 'sphere', position: [0, 0, 0], size: [1], color: 'c6', label: 'Oxygen "O"' },
  { shape: 'sphere', position: [-1.6, -1.2, 0], size: [0.6], color: 'c1', label: 'H' },
  { shape: 'sphere', position: [1.6, -1.2, 0], size: [0.6], color: 'c1', label: 'H' },
], links: [{ from: [0, 0, 0], to: [-1.6, -1.2, 0], label: 'bond {1}' }, { from: [0, 0, 0], to: [1.6, -1.2, 0] }] } };
// Not a molecule: a scene the checks pass as it is (the Moon's orbit around the Earth).
const ORBIT = { kind: 'scene3d', title: 'The Moon orbits the Earth', alt: 'The Moon circles the Earth; sizes not to scale.', scene: { camera: [0, 4, 12], spin: true, objects: [
  { shape: 'sphere', position: [0, 0, 0], size: [1.2], color: 'c1', label: 'Earth' },
  { shape: 'sphere', position: [4, 0, 0], size: [0.35], color: 'muted', label: 'Moon', orbit: { center: [0, 0, 0], radius: 4, seconds: 20, tilt: 5 } },
  { shape: 'torus', position: [0, 0, 0], size: [4, 0.02], rotation: [90, 0, 0], color: 'muted', opacity: 0.4 },
], links: [{ from: [0, 0, 0], to: [0, 2.2, 0], arrow: true, label: 'Axis' }, { from: [5.2, 0, 0], to: [4.4, 0, 0], arrow: true }] } };
const WATER_MOLECULE = { kind: 'scene3d', title: 'Water molecule', alt: 'Oxygen bonded to two hydrogens.', scene: { spin: true, molecule: { atoms: [{ el: 'O', label: 'Oxygen' }, { el: 'H', label: 'Hydrogen' }, { el: 'H' }], bonds: [[0, 1, 1], [0, 2, 1]] } } };
{
  const text = '```json\n' + JSON.stringify(WATER, null, 1);
  const events = [];
  const reader = partialReader(event => events.push(event));
  for (let at = 0; at < text.length; at += 5) reader.push(text.slice(at, at + 5));
  assert.deepEqual([events[0].type, events[0].kind], ['start', 'scene3d'], 'started as soon as the kind is known');
  assert.equal(events.at(-1).title, 'Water molecule');
  assert.equal(events.filter(event => event.type === 'start').length, 1);
  const parts = events.filter(event => event.type === 'part');
  assert.deepEqual(parts.map(part => part.objects.length + part.links.length), [1, 2, 3, 4, 5], 'one more piece each time, only whole pieces');
  assert.deepEqual(parts.at(-1).objects, cleanSpec(WATER, KINDS_ALL).scene.objects, 'braces and quotes inside labels are read correctly');
  assert.deepEqual(parts.at(-1).camera, [0, 2, 9]);
  assert.deepEqual(readPartial('{"kind": "mermaid", "title": "Steps"').objects, [], 'only a 3D model is built in pieces');
  assert.equal(readPartial('{"kind": "scene3d", "scene": {"spin": false, "objects": [{"shape": "box"}').spin, false);
  console.log('ok   a 3D model is read piece by piece');
}

{
  // Planned, the plan checked, then built in front of the student from it: progress events, then the result.
  const { state, service } = world([JSON.stringify(ORBIT)], { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' });
  state.planReplies.push(JSON.stringify({ kind: 'scene3d', title: 'The Moon orbits the Earth', molecule: false, parts: [
    { name: 'Earth', build: 'sphere' }, { name: 'Moon', build: 'sphere', moves: 'orbits the Earth' }, { name: 'Orbit path', build: 'torus' },
    { name: 'Axis', build: 'arrow link' }, { name: 'Sunlight', build: 'arrow link' }, { name: 'Atmosphere', build: 'sphere, clear' },
    { name: 'Equator', build: 'torus' }, { name: 'Craters', build: 'sphere', count: 6 },
  ], facts: ['The Moon orbits about every 27.3 days'] }));
  const events = [];
  const made = await service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true, detail: 'detailed', onEvent: event => events.push(event) });
  assert.equal(made.body.status, 'ok');
  assert.equal(made.body.visuals[0].spec.scene.objects.length, 3);
  assert.deepEqual(events.slice(0, 3).map(event => event.type), ['plan', 'planned', 'start'], 'planned and checked before anything is built');
  assert.deepEqual(events[1].parts.slice(0, 2), ['Earth', 'Moon']);
  assert.equal(events.filter(event => event.type === 'part').length, 5);
  assert.ok(!events.some(event => event.type === 'check' || event.type === 'retry'), 'nothing is checked, redone or replaced after it is shown');
  assert.equal(state.planChecks.length, 1, 'the plan was checked once');
  assert.match(state.planChecks[0], /- Moon: sphere; moves: orbits the Earth/);
  assert.equal(state.checks.length, 0, 'no check of the finished model');
  assert.equal(state.prompts.length, 2, 'the build, then one short call for the entries it left out');
  assert.match(state.systems[1], /^You add the parts/);
  assert.match(state.prompts[0].at(-1).content, /PLAN \(already checked; build exactly this/);
  assert.match(state.prompts[0].at(-1).content, /- Craters ×6: sphere/);
  assert.match(state.systems[0], /"scene3d"/);
  assert.doesNotMatch(state.systems[0], /"mermaid": steps/, 'built as the kind the plan chose');
  console.log('ok   planned, checked, then built in front of the student');
}

{
  // A plan the check finds wrong is planned again, out of sight, before anything is built.
  const { state, service } = world([JSON.stringify(ORBIT)], { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' });
  const thin = JSON.stringify({ kind: 'scene3d', title: 'Jet engine', parts: [{ name: 'Engine', build: 'box' }, { name: 'Fan', build: 'box' }] });
  const rich = JSON.stringify({ kind: 'scene3d', title: 'Jet engine', parts: Array.from({ length: 14 }, (_, i) => ({ name: `Part ${i + 1}`, build: 'lathe profile', count: i === 3 ? 22 : 1 })) });
  state.planReplies.push(thin, rich);
  const events = [];
  await service.generate({ authorization: AUTH, text: 'A jet engine', request: 'make me a detailed 3d jet engine', allow3d: true, detail: 'detailed', onEvent: event => events.push(event) });
  assert.equal(state.plans.length, 2, 'planned again');
  assert.match(state.plans[1], /A CHECK OF YOUR LAST PLAN FOUND THESE PROBLEMS[\s\S]*Only 2 distinct parts/);
  assert.equal(events.filter(event => event.type === 'planned').length, 1, 'the student sees one plan being built');
  assert.equal(events.find(event => event.type === 'planned').parts.length, 14);
  console.log('ok   a thin plan is redone before anything is built');
}

{
  // A 3D model that can't be built: the second try is a flat diagram.
  const diagram = JSON.stringify({ kind: 'mermaid', title: 'Water', alt: 'O bonded to two H.', mermaid: 'flowchart TD\n  O["Oxygen"] --> H1["Hydrogen"]' });
  const { state, service } = world(['{"kind": "scene3d", "title": "Water", "scene": {"objects": [', diagram], { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' });
  const events = [];
  const made = await service.generate({ authorization: AUTH, text: 'A water molecule', allow3d: true, onEvent: event => events.push(event) });
  assert.equal(made.body.visuals[0].spec.kind, 'mermaid');
  assert.deepEqual(events.find(event => event.type === 'retry'), { type: 'retry', flat: true, fix: false });
  assert.match(state.prompts[0].at(-1).content, /./);
  assert.equal(state.records, 1, 'counted once');
  console.log('ok   a 3D model that fails becomes a flat diagram');
}

{
  // "make me a 3d model": the model reads the request and chooses (no word list on the server); a flat
  // diagram only when a 3D answer fails.
  const env = { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' };
  const { state, service } = world([JSON.stringify(WATER_MOLECULE)], env);
  const made = await service.generate({ authorization: AUTH, text: 'Water is a bent molecule.', request: 'make me a 3d model of a water molecule', allow3d: true });
  assert.equal(made.body.visuals[0].spec.kind, 'scene3d');
  assert.match(state.systems[0], /when they ask for something in 3D[^"]*"scene3d"/);
  assert.match(state.systems[0], /"mermaid": steps/, 'every allowed kind is offered; the model decides');
  assert.match(state.prompts[0].at(-1).content, /STUDENT ASKED FOR:\nmake me a 3d model of a water molecule/);
  const flatOnly = world([JSON.stringify(ORBIT)], env);
  await flatOnly.service.generate({ authorization: AUTH, text: 'Water is a bent molecule.', request: 'make me a 3d model' });
  assert.doesNotMatch(flatOnly.state.systems[0], /"scene3d"/, 'no 3D where the page does not allow it, whatever was asked');
  const failing = world(['{"kind": "scene3d"', JSON.stringify({ kind: 'mermaid', title: 'Water', alt: 'O and two H.', mermaid: 'flowchart TD\n  O --> H' })], env);
  const events = [];
  const flat = await failing.service.generate({ authorization: AUTH, text: 'Water is a bent molecule.', request: 'show it in 3D', allow3d: true, onEvent: event => events.push(event) });
  assert.equal(flat.body.visuals[0].spec.kind, 'mermaid', 'a failed 3D model falls back to a flat diagram');
  assert.deepEqual(events.find(event => event.type === 'retry'), { type: 'retry', flat: true, fix: false });
  assert.match(failing.state.systems[1], /"mermaid": steps/);
  assert.doesNotMatch(failing.state.systems[1], /"scene3d"/);
  console.log('ok   the model chooses 3D from the request, flat only on failure');
}

{
  // Molecules: atoms and bonds in, real geometry out.
  const { readMolecule, layoutMolecule } = await import('../lib/molecule.mjs');
  const angle = (p, c, q) => { const u = p.map((v, i) => v - c[i]); const w = q.map((v, i) => v - c[i]); const dot = u.reduce((t, v, i) => t + v * w[i], 0); return Math.acos(dot / Math.hypot(...u) / Math.hypot(...w)) * 180 / Math.PI; };
  const dist = (p, q) => Math.hypot(...p.map((v, i) => v - q[i]));
  const lay = molecule => { const read = readMolecule(molecule); assert.ok(!read.problem, read.problem); return layoutMolecule(read); };
  const at = (layout, i) => layout.atoms[i].position;
  const water = lay({ atoms: ['O', 'H', 'H'], bonds: [[0, 1, 1], [0, 2, 1]] });
  assert.ok(Math.abs(angle(at(water, 1), at(water, 0), at(water, 2)) - 104.5) < 0.2, 'water is bent at 104.5°');
  assert.ok(Math.abs(dist(at(water, 0), at(water, 1)) - 0.958) < 0.01, 'O–H is 0.958 Å');
  assert.match(water.facts, /Water, H₂O · bent · H–O–H 104.5° · O–H 0.96 Å/);
  const co2 = lay({ atoms: ['C', 'O', 'O'], bonds: [[0, 1, 2], [0, 2, 2]] });
  assert.ok(Math.abs(angle(at(co2, 1), at(co2, 0), at(co2, 2)) - 180) < 0.2, 'CO₂ is linear');
  assert.ok(Math.abs(dist(at(co2, 0), at(co2, 1)) - 1.16) < 0.01);
  const methane = lay({ atoms: ['C', 'H', 'H', 'H', 'H'], bonds: [[0, 1, 1], [0, 2, 1], [0, 3, 1], [0, 4, 1]] });
  for (const [p, q] of [[1, 2], [1, 3], [2, 4], [3, 4]]) assert.ok(Math.abs(angle(at(methane, p), at(methane, 0), at(methane, q)) - 109.47) < 0.3, 'methane is tetrahedral');
  const ammonia = lay({ atoms: ['N', 'H', 'H', 'H'], bonds: [[0, 1, 1], [0, 2, 1], [0, 3, 1]] });
  assert.ok(Math.abs(angle(at(ammonia, 1), at(ammonia, 0), at(ammonia, 2)) - 106.7) < 0.3, 'ammonia is pyramidal at 106.7°');
  const benzene = lay({ atoms: [...'CCCCCCHHHHHH'], bonds: [[0, 1, 1.5], [1, 2, 1.5], [2, 3, 1.5], [3, 4, 1.5], [4, 5, 1.5], [5, 0, 1.5], ...[0, 1, 2, 3, 4, 5].map(i => [i, i + 6, 1])] });
  assert.ok(benzene.atoms.every(atom => Math.abs(atom.position[2]) < 0.05), 'benzene is flat');
  assert.ok([0, 1, 2, 3, 4, 5].every(i => Math.abs(dist(at(benzene, i), at(benzene, (i + 1) % 6)) - 1.397) < 0.01), 'its ring bonds are equal');
  const cyclohexane = lay({ atoms: [...'CCCCCC', ...'HHHHHHHHHHHH'], bonds: [[0, 1, 1], [1, 2, 1], [2, 3, 1], [3, 4, 1], [4, 5, 1], [5, 0, 1], ...[0, 1, 2, 3, 4, 5].flatMap(i => [[i, 6 + 2 * i, 1], [i, 7 + 2 * i, 1]])] });
  assert.ok([0, 1, 2, 3, 4, 5].every(i => Math.abs(angle(at(cyclohexane, (i + 5) % 6), at(cyclohexane, i), at(cyclohexane, (i + 1) % 6)) - 109.5) < 1.5), 'cyclohexane puckers into a chair');
  assert.match(readMolecule({ atoms: ['C', 'H', 'H', 'H'], bonds: [[0, 1, 1], [0, 2, 1], [0, 3, 1]] }).problem, /carbon 0 .* 3/, 'a missing hydrogen is caught');
  assert.match(readMolecule({ atoms: ['O', 'H', 'H'], bonds: [[0, 1, 1], [0, 2, 1], [1, 2, 1]] }).problem, /hydrogen 1 has 2 bonds/);
  assert.match(readMolecule({ atoms: ['Qq'], bonds: [] }).problem, /unknown element/);
  // As a scene: CPK spheres, sticks that start and end inside their two atoms, the angle marked.
  const spec = cleanSpec(WATER_MOLECULE, KINDS_ALL);
  assert.deepEqual(spec.scene.objects.map(item => item.color), ['el-O', 'el-H', 'el-H']);
  assert.ok(spec.scene.objects[0].size[0] > spec.scene.objects[1].size[0], 'oxygen is drawn bigger than hydrogen');
  const [oxygen, hydrogen] = spec.scene.objects;
  const stick = spec.scene.links.filter(link => link.color === 'el-O' || link.color === 'el-H');
  assert.equal(stick.length, 4, 'two half-sticks per bond');
  assert.ok(stick.some(link => dist(link.from, oxygen.position) < 1e-6) && stick.some(link => dist(link.to, hydrogen.position) < 1e-6), 'bonds run centre to centre');
  assert.equal(spec.scene.tags[0].text, '104.5°');
  assert.match(spec.alt, /^Water, H₂O · bent · H–O–H 104.5°/, 'the alt text leads with what was measured');
  assert.deepEqual(cleanSpec(spec, KINDS_ALL), spec, 'checking a built model again changes nothing');
  const streamed = readPartial(JSON.stringify(WATER_MOLECULE));
  assert.equal(streamed.objects.length, 3, 'a molecule appears whole once its atoms and bonds are written');
  assert.equal(readPartial(JSON.stringify(WATER_MOLECULE).slice(0, -12)).objects.length, 0);
  console.log('ok   molecules from real geometry');
}

{
  const { checkVisual } = await import('../lib/server/visualCheck.mjs');
  const scene = cleanSpec({ kind: 'scene3d', title: 'Bond', alt: '', scene: { objects: [
    { shape: 'sphere', position: [0, 0, 0], size: [1], color: 'c1', label: 'Nucleus' },
    { shape: 'sphere', position: [2.5, 0, 0], size: [0.6], color: 'c2', label: 'Vesicle' },
    { shape: 'cylinder', position: [1.25, 0, 0], size: [0.1, 1.4], rotation: [0, 0, 90], color: 'muted', label: 'Link' },
    { shape: 'sphere', position: [0, 3, 0], size: [0.3], color: 'c3', label: 'Ribosome' },
    { shape: 'sphere', position: [0, -3, 0], size: [0.3], color: 'c3', label: 'Ribosome' },
  ], links: [{ from: [0.3, 0.2, 0], to: [2.4, 0.1, 0] }] } }, KINDS_ALL);
  const fixed = checkVisual(scene);
  assert.deepEqual(fixed.problems, []);
  assert.equal(fixed.spec.scene.objects.length, 4, 'a hand-placed stick becomes a link');
  assert.deepEqual(fixed.spec.scene.links.map(link => [link.from, link.to]), [[[0, 0, 0], [2.5, 0, 0]], [[0, 0, 0], [2.5, 0, 0]]], 'links snap to the centres of the parts they join');
  assert.deepEqual(fixed.spec.scene.objects.map(item => item.label), ['Nucleus', 'Vesicle', 'Ribosome', ''], 'a label shows once');
  assert.match(checkVisual(cleanSpec(WATER, KINDS_ALL)).problems[0], /atoms placed by hand/);
  const crowded = cleanSpec({ kind: 'svg', title: 'x', alt: '', svg: '<svg viewBox="0 0 800 500"><text x="100" y="100" font-size="24">Mitochondrion</text><text x="120" y="104" font-size="24">Nucleus</text><text x="790" y="300" font-size="24">Membrane</text></svg>' });
  const svgProblems = checkVisual(crowded).problems;
  assert.match(svgProblems[0], /"Mitochondrion" and "Nucleus" overlap/);
  assert.match(svgProblems[1], /"Membrane" runs outside/);
  console.log('ok   checks fix bonds and find overlaps');
}

{
  // Planned as a molecule, it is built as one: the build is told never to place atoms by hand.
  const env = { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' };
  const { state, service } = world([JSON.stringify(WATER_MOLECULE)], env);
  state.planReplies.push(JSON.stringify({ kind: 'scene3d', title: 'Water', molecule: true, parts: [{ name: 'Oxygen', build: 'atom O' }, { name: 'Hydrogen', build: 'atom H', count: 2 }] }));
  const events = [];
  const made = await service.generate({ authorization: AUTH, text: 'Water is a bent molecule.', request: 'make me a 3d model of a water molecule', allow3d: true, detail: 'detailed', onEvent: event => events.push(event) });
  assert.deepEqual(made.body.visuals[0].spec.scene.objects.map(item => item.color), ['el-O', 'el-H', 'el-H']);
  assert.ok(!events.some(event => event.type === 'retry'));
  assert.match(state.prompts[0].at(-1).content, /Build it as scene\.molecule[\s\S]*Never place atoms by hand/);
  assert.equal(state.checks.length, 0, 'no check of the finished model');
  // A molecule with a mistake (a missing hydrogen) is refused before any of it shows, and built again in 3D, not dropped to a flat diagram.
  const methyl = JSON.stringify({ kind: 'scene3d', title: 'Methane', alt: 'Methane.', scene: { molecule: { atoms: ['C', 'H', 'H', 'H'], bonds: [[0, 1, 1], [0, 2, 1], [0, 3, 1]] } } });
  const methane = JSON.stringify({ kind: 'scene3d', title: 'Methane', alt: 'Methane.', scene: { molecule: { atoms: ['C', 'H', 'H', 'H', 'H'], bonds: [[0, 1, 1], [0, 2, 1], [0, 3, 1], [0, 4, 1]] } } });
  const second = world([methyl, methane], env);
  const fixedEvents = [];
  const fixed = await second.service.generate({ authorization: AUTH, text: 'Methane is tetrahedral.', request: 'methane in 3d', allow3d: true, detail: 'detailed', onEvent: event => fixedEvents.push(event) });
  assert.equal(fixed.body.visuals[0].spec.scene.objects.length, 5);
  assert.deepEqual(fixedEvents.find(event => event.type === 'retry'), { type: 'retry', flat: false, fix: true });
  assert.ok(!fixedEvents.slice(0, fixedEvents.findIndex(event => event.type === 'retry')).some(event => event.type === 'part'), 'nothing was shown before the fix');
  assert.match(second.state.prompts[1].at(-1).content, /carbon 0 has bond orders adding to 3/);
  assert.match(second.state.systems[1], /"scene3d"/, 'the second try is still 3D');
  // 2D only (notes, outlines: nothing shown until done): a factual error the check finds goes back once with what to fix.
  const STEPS = { kind: 'mermaid', title: 'Stages of mitosis', alt: 'Four stages in order.', mermaid: 'flowchart LR\n  A["Prophase"] --> B["Metaphase"]' };
  const third = world([JSON.stringify(STEPS), JSON.stringify(STEPS)], env);
  third.state.verdicts.push('{"ok": false, "problems": ["Step 2 comes before step 1."]}');
  await third.service.generate({ authorization: AUTH, text: 'Mitosis has four phases' });
  assert.equal(third.state.prompts.length, 2);
  assert.match(third.state.prompts[1].at(-1).content, /Step 2 comes before step 1/);
  assert.equal(third.state.checks.length, 1, 'checked once; the fixed version is not checked again');
  assert.equal(third.state.plans.length, 0, '2D is not planned');
  // Without time for a second try (a note cover), no fact check at all.
  const quick = world([JSON.stringify(STEPS)], env);
  await quick.service.generate({ authorization: AUTH, text: 'Mitosis has four phases', budgetMs: 0 });
  assert.equal(quick.state.checks.length, 0);
  console.log('ok   checked visuals go back once with what to fix');
}

{
  // The OpenAI-compatible path takes a signal too (the streamed route always passes one).
  const { aiChat } = await import('../lib/server/aiChat.mjs');
  const reply = await aiChat({ name: 'openai', key: 'sk', base: 'https://api.openai.com/v1', chatModel: 'm' }, {
    system: 's', user: 'u', maxTokens: 10, signal: new AbortController().signal,
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] })),
  });
  assert.deepEqual(reply, { text: 'hi', cutOff: false });
  console.log('ok   a signal on the OpenAI path');
}

{
  // A crafted SVG never reaches storage as written: only the rebuilt, allowlisted markup does.
  const evil = '<svg viewBox="0 0 10 10"><x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script><text class="ink" x="1" y="5">A &amp; B</text></svg>';
  assert.equal(cleanSvgSource(evil), '', 'namespaced elements are refused');
  const sneaky = '<svg viewBox="0 0 10 10"><g><desc>&lt;script&gt;alert(1)&lt;/script&gt;</desc><rect x="1" y="1" width="2" height="2" fill="red"/></g><svg><rect/></svg></svg>';
  const rebuilt = cleanSvgSource(sneaky);
  assert.equal(rebuilt, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g><desc>&lt;script&gt;alert(1)&lt;/script&gt;</desc><rect x="1" y="1" width="2" height="2"/></g></svg>');
  assert.equal(cleanSvgSource('<svg viewBox="0 0 9 9"><text x="1" y="2">A &amp; B °</text></svg>'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><text x="1" y="2">A &amp; B °</text></svg>');
  // Characters XML forbids would make the stored file unparseable: they're dropped, not kept.
  assert.equal(cleanSvgSource('<svg><text>a&#0;&#xD800;&#1;&#xFFFE;\u0001\uFFFF\uD800b &#x1F600;</text></svg>'), '<svg xmlns="http://www.w3.org/2000/svg"><text>ab \u{1F600}</text></svg>');
  console.log('ok   SVG rebuilt from the allowlist');
}

// Real-object colors (black tyres, white bone) stay fixed in every theme; theme roles still pass.
{
  const spec = cleanSpec({ kind: 'scene3d', title: 'Car', alt: 'A car.', scene: { objects: [
    { shape: 'cylinder', position: [2, 0, 1], size: [0.6, 0.4], rotation: [90, 0, 0], color: 'black', label: 'Tyre' },
    { shape: 'box', position: [0, 0.5, 0], size: [4, 1, 2], color: 'ink', label: 'Body' },
    { shape: 'sphere', position: [0, 2, 0], size: [0.3], color: 'neon' },
  ] } }, KINDS_ALL);
  assert.deepEqual(spec.scene.objects.map(o => o.color), ['black', 'ink', 'c1']);
  assert.match(visualPrompt(KINDS_ALL), /black, white, grey, metal, brown, gold, ivory, tan, red, green, blue or yellow/);
}

// Science conventions: dashed attractions and element-colored atoms in SVG, the rules in the prompt,
// and a fact check that sees where shapes are and how they are drawn.
{
  const { describeVisual } = await import('../lib/server/visualCheck.mjs');
  assert.equal(svgPaint('line dash', LIGHT_PALETTE)['stroke-dasharray'], '7 6');
  assert.equal(svgPaint('atom-O', LIGHT_PALETTE).fill, '#FF0D0D');
  assert.deepEqual(svgPaint('atom-Qq', LIGHT_PALETTE), {}, 'unknown elements get no color');
  assert.match(bakeSvg('<svg viewBox="0 0 10 10"><line class="line dash" x1="0" y1="0" x2="5" y2="5"/></svg>'), /\.line\.dash\{[^}]*stroke-dasharray:7 6/);
  const prompt = visualPrompt(KINDS_ALL);
  assert.match(prompt, /Hydrogen bonds and other attractions between molecules are dashed/);
  assert.match(prompt, /each arrow starts on the object it acts on/);
  const described = describeVisual({ kind: 'svg', title: 'T', alt: 'A', svg: '<svg viewBox="0 0 800 500"><circle class="atom-H" cx="40" cy="50" r="10"/><line class="line dash" x1="50" y1="50" x2="120" y2="60"/><path class="arrow line-c2" d="M40 40 L40 0"/></svg>' });
  assert.match(described, /circle \[atom-H\] at 40,50 r 10/);
  assert.match(described, /line \[line dash\] 50,50 to 120,60/);
  assert.match(described, /path \[arrow line-c2\] from 40,40 to 40,0/);
}

// Dashed 3D links (hydrogen bonds) survive cleaning; a picture of many molecules with dashed attractions
// is not sent back as "atoms placed by hand", and a built molecule is marked as measured.
{
  const { checkVisual } = await import('../lib/server/visualCheck.mjs');
  const raw = { kind: 'scene3d', title: 'H bond', alt: 'Two water molecules.', scene: { objects: [
    { shape: 'sphere', position: [0, 0, 0], size: [0.4], color: 'el-O', label: 'Oxygen' },
    { shape: 'sphere', position: [0.75, 0.3, 0], size: [0.25], color: 'el-H', label: 'Hydrogen' },
    { shape: 'sphere', position: [2.6, 0.5, 0], size: [0.4], color: 'el-O' },
  ], links: [{ from: [0.75, 0.3, 0], to: [2.6, 0.5, 0], color: 'c1', dashed: true, label: 'Hydrogen bond' }] } };
  const spec = cleanSpec(raw, KINDS_ALL);
  assert.equal(spec.scene.links[0].dashed, true);
  assert.equal(spec.scene.measured, undefined, 'only the molecule builder marks a scene as measured');
  assert.deepEqual(checkVisual(spec).problems, []);
  const built = cleanSpec({ kind: 'scene3d', title: 'W', alt: 'w', scene: { molecule: { atoms: [{ el: 'O' }, { el: 'H' }, { el: 'H' }], bonds: [[0, 1, 1], [0, 2, 1]] } } }, KINDS_ALL);
  assert.equal(built.scene.measured, true);
  assert.equal(cleanSpec(built, KINDS_ALL).scene.measured, true, 'kept when a stored spec is cleaned again');
}

{
  // Two levels. Basic (the default): one build, no plan, the smaller budget, 1 of the month's visuals.
  // Detailed (the Tutor model picked it, or More detail): planned, checked, built from the plan, 4 visuals.
  const { cacheKey, DETAILED_UNITS } = await import('../lib/server/napkinVisual.mjs');
  const env = { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' };
  const plan = JSON.stringify({ kind: 'scene3d', title: 'The Moon orbits the Earth', parts: Array.from({ length: 24 }, (_, i) => ({ name: `Part ${i + 1}`, build: 'sphere', count: 2 })) });
  const basic = world([JSON.stringify(ORBIT)], env);
  const made = await basic.service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true });
  assert.equal(made.body.status, 'ok');
  assert.equal(made.body.detail, 'basic');
  assert.equal(basic.state.plans.length, 0, 'basic is never planned');
  assert.equal(basic.state.records, 1, 'basic uses 1 visual');
  assert.equal(basic.state.reserved.length, 1, 'charged before the model ran');
  // More detail on the same model: its own cache entry, planned, the larger budget, 4 visuals.
  basic.state.planReplies.push(plan);
  basic.state.replies = null;
  const detailed = world([JSON.stringify(ORBIT)], env);
  detailed.state.planReplies.push(plan);
  const deep = await detailed.service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true, detail: 'detailed' });
  assert.equal(deep.body.detail, 'detailed');
  assert.equal(detailed.state.plans.length, 1);
  assert.equal(Math.max(...detailed.state.maxTokens) - basic.state.maxTokens[0], 8000, 'basic 3D keeps the smaller budget (8000 against 16000)');
  assert.equal(detailed.state.efforts[detailed.state.maxTokens.indexOf(Math.max(...detailed.state.maxTokens))], 'low', 'a detailed build writes at low effort: its plan, at medium, already laid it out');
  assert.equal(basic.state.efforts[0], 'low', 'a basic build stays at low effort');
  assert.equal(DETAILED_UNITS, 4);
  // A detailed build that stops before it is done (out of time, or out of room) keeps the parts it finished, which
  // the student already watched appear: a usable model, charged as 1 visual, said in a note.
  const cut = world([JSON.stringify({ kind: 'scene3d', title: 'Engine block', alt: 'a', scene: { objects: Array.from({ length: 12 }, (_, i) => ({ shape: 'box', size: [0.4, 0.4, 0.4], position: [i * 0.5 - 3, 0, 0], label: `Part ${i}` })) } }).slice(0, -120)], env);
  cut.state.planReplies.push(plan);
  cut.state.stopReasons = ['max_tokens'];
  const kept = await cut.service.generate({ authorization: AUTH, text: 'A car engine', allow3d: true, detail: 'detailed' });
  assert.equal(kept.body.status, 'ok', 'the finished parts are shown, not an error');
  assert.equal(kept.body.partial, true);
  assert.ok(kept.body.visuals[0].spec.scene.objects.length >= 8 && kept.body.visuals[0].spec.scene.objects.length < 12);
  assert.match(kept.body.alt, /partly built/);
  assert.equal(cut.state.records, 1, 'a partial model is charged as 1 visual, the other 3 go back');
  const few = world([JSON.stringify({ kind: 'scene3d', title: 'Engine block', alt: 'a', scene: { objects: Array.from({ length: 12 }, (_, i) => ({ shape: 'box', size: [0.4, 0.4, 0.4], position: [i * 0.5 - 3, 0, 0] })) } }).slice(0, 300), 'not json'], env); // the cut model, then the flat diagram it is tried as, which fails too
  few.state.planReplies.push(plan);
  few.state.stopReasons = ['max_tokens'];
  const none = await few.service.generate({ authorization: AUTH, text: 'A car engine', allow3d: true, detail: 'detailed' });
  assert.equal(none.body.status, 'fallback', 'too few finished parts is not a model');
  assert.equal(few.state.records, 0, 'and nothing is charged');
  assert.equal(few.state.prompts.length, 2, 'the flat retry ran and failed on its own reply');
  assert.equal(detailed.state.records, 4, 'detailed uses 4 visuals');
  assert.equal(detailed.state.reserved[0].p_limit, 10 - 3, 'the first unit is taken only if all 4 fit');
  assert.equal(deep.body.left, 10 - 4);
  const key = level => cacheKey({ text: 't', engine: 'claude', kinds: KINDS_ALL, request: 'r', theme: 'light', detail: level });
  assert.notEqual(key('basic'), key('detailed'), 'basic and detailed are cached apart');
  assert.equal(key('basic'), cacheKey({ text: 't', engine: 'claude', kinds: KINDS_ALL, request: 'r', theme: 'light' }), 'basic is the default key');
  // A detailed ask from a 2D-only place (notes, covers) is just a visual.
  assert.equal(cacheKey({ text: 't', engine: 'claude', kinds: KINDS_2D, detail: 'basic' }), cacheKey({ text: 't', engine: 'claude', kinds: KINDS_2D }));
  console.log('ok   basic by default, detailed planned and charged 4');
}

{
  // Fewer than 4 left: a detailed ask gets the basic model (1 visual) instead of a refusal, and says so.
  const env = { ...ENV, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'sk-ant-test' };
  const low = world([JSON.stringify(ORBIT)], env);
  low.state.records = 8; // 2 of 10 left
  const made = await low.service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true, detail: 'detailed' });
  assert.equal(made.body.status, 'ok');
  assert.equal(made.body.detail, 'basic');
  assert.equal(made.body.downgraded, true);
  assert.equal(low.state.plans.length, 0);
  assert.equal(low.state.records, 9, 'charged 1, not 4');
  // None left: refused as before.
  const none = world([JSON.stringify(ORBIT)], env);
  none.state.records = 10;
  assert.equal((await none.service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true, detail: 'detailed' })).httpStatus, 402);
  // Nothing drawn: every unit taken is given back.
  const broken = world(['not json', 'still not json'], env);
  broken.state.planReplies.push(JSON.stringify({ kind: 'scene3d', title: 'X', parts: Array.from({ length: 12 }, (_, i) => ({ name: `P${i}`, build: 'lathe' })) }));
  const failed = await broken.service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true, detail: 'detailed' });
  assert.equal(failed.body.status, 'fallback');
  assert.equal(broken.state.records, 0, 'all 4 given back');
  assert.equal(broken.state.released.length, 4);
  // Before the reserve function is deployed: drawn, then recorded once, as before.
  const old = world([JSON.stringify(ORBIT)], env);
  old.state.noReserve = true;
  const drawn = await old.service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true });
  assert.equal(drawn.body.status, 'ok');
  assert.equal(old.state.records, 1);
  // The count said 10 left, but another draw took 8 before the 4 could be reserved: basic, not a refusal.
  const race = world([JSON.stringify(ORBIT)], env);
  race.state.takenMeanwhile = 8;
  const raced = await race.service.generate({ authorization: AUTH, text: 'The Moon orbits the Earth', allow3d: true, detail: 'detailed' });
  assert.equal(raced.body.status, 'ok');
  assert.equal(raced.body.detail, 'basic');
  assert.equal(raced.body.downgraded, true);
  assert.equal(race.state.plans.length, 0, 'not planned');
  assert.equal(race.state.records, 9, 'charged 1');
  assert.equal(raced.body.left, 1, 'the count left is read again');
  console.log('ok   detailed falls back to basic when fewer than 4 are left; failures give back');
}

{
  // reserveUnits: all or nothing. A unit refused part way gives back the ones already taken.
  const { reserveUnits } = await import('../lib/server/aiMeter.mjs');
  const rows = new Set();
  let room = 2;
  const rpc = async (name, params) => {
    if (name === 'reserve_feature_usage') { if (room <= 0) return new Response('false', { status: 200 }); room -= 1; rows.add(params.p_request_key); return new Response('true', { status: 200 }); }
    if (name === 'release_feature_usage') { rows.delete(params.p_request_key); room += 1; return new Response('null', { status: 200 }); }
    throw new Error(name);
  };
  const refused = await reserveUnits(rpc, { userId: 'u', feature: 'visual', month: '2026-12', key: 'visual:k', limit: 10, units: 4 });
  assert.deepEqual(refused, { limit: true });
  assert.equal(rows.size, 0, 'nothing kept');
  room = 4;
  const taken = await reserveUnits(rpc, { userId: 'u', feature: 'visual', month: '2026-12', key: 'visual:k', limit: 10, units: 4 });
  assert.deepEqual(taken.keys, ['visual:k', 'visual:k:2', 'visual:k:3', 'visual:k:4']);
  await taken.release();
  assert.equal(rows.size, 0);
  console.log('ok   reserveUnits takes all or nothing');
}

{
  // The More detail action: shown on a finished 3D model, with its cost, greyed when fewer than 4 are left.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../components/NapkinVisual.js', import.meta.url), 'utf8');
  assert.match(src, /make\(state\.redraws \|\| 0, true\)[^\n]*More detail<span className="nv-cost">\{detailFits \? ` · uses \$\{DETAILED_UNITS\}` : ` · needs \$\{DETAILED_UNITS\}, \$\{usage\.left\} left`\}<\/span>/, 'the cost on the button, and why it is greyed');
  assert.match(src, /spec\?\.kind === 'scene3d' && !spec\.scene\?\.measured && !state\.visuals\.some\(item => item\.detail === 'detailed' \|\| item\.key\?\.startsWith\('d'\)\)/, 'only on a 3D model (not a molecule) without a detailed version yet');
  assert.match(src, /disabled=\{!detailFits\}/);
  assert.match(src, /detail === 'detailed' \? \{ detail \} : \{\}/, 'the level goes to /api/visual');
  const tutor = readFileSync(new URL('../components/TutorMessages.js', import.meta.url), 'utf8');
  assert.match(tutor, /detail=\{message\.visual\.detail === 'detailed' \? 'detailed' : 'basic'\}/, "the Tutor model's pick reaches the visual");
  // A failed More detail goes back to basic, and Regenerate shows its cost while the level is detailed.
  assert.match(src, /if \(more\) level\.current = before;/);
  assert.match(src, /Regenerate\{level\.current === 'detailed' && <span className="nv-cost"> · uses \{DETAILED_UNITS\}<\/span>\}/);
  // Asked from More detail with fewer than 4 left: the basic one already shown stays, with the reason.
  assert.match(src, /if \(data\.downgraded && data\.cached && more && earlier\) \{ setState\(\{ \.\.\.earlier, note: data\.saver \? 'ai_saver' : 'downgraded' \}\); return; \}/);
  assert.match(src, /if \(data\.downgraded \|\| data\.detail === 'basic'\) level\.current = 'basic';/, 'a flat or molecule result keeps Regenerate basic');
  assert.match(src, /const base = `\$\{asked === 'detailed' \? 'd' : ''\}\$\{redraw\}-\$\{at\}`; return shown\.has\(base\)/, 'keyed by the level asked, like the streaming frame');
  console.log('ok   More detail action');
}

{
  // Review fixes: each try reserves under its own key (one request's give-back can't refund another's),
  // a flat result from a detailed ask is charged 1, and a request the student already left starts nothing.
  const { readFileSync } = await import('node:fs');
  const server = readFileSync(new URL('../lib/server/napkinVisual.mjs', import.meta.url), 'utf8');
  assert.match(server, /key: `visual:\$\{key\.slice\(0, 40\)\}:\$\{randomUUID\(\)\}`/);
  assert.match(server, /if \(units > 1 && \(flat \|\| partial\)\) \{ await hold\?\.release\(hold\.keys\.slice\(1\)\); charged = 1; \}/);
  const { aiChat } = await import('../lib/server/aiChat.mjs');
  let called = 0;
  const gone = new AbortController(); gone.abort();
  const out = await aiChat({ name: 'anthropic', key: 'k', model: 'm' }, { system: 's', user: 'u', maxTokens: 10, signal: gone.signal, fetchImpl: async () => { called += 1; throw new Error('should not run'); } });
  assert.equal(out, null); assert.equal(called, 0);
  // A plain redraw reuses one plain material per shared original, and later parts are plain too.
  const scene = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  assert.match(scene, /if \(!swapped\.has\(old\)\) \{ swapped\.set\(old, flat\(old\)\); old\.dispose\(\); \}/);
  assert.match(scene, /if \(look\.plain && material\.isMeshStandardMaterial\) \{ used = flat\(material\); material\.dispose\(\); \}/);
  console.log('ok   review fixes: own reservation keys, flat charged 1, aborted starts nothing, plain redraw');
}
