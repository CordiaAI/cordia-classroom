// Claude's visuals (/api/visual with the default engine): the spec checks, the stored SVG, and the
// service with a fake model, database and storage.
import assert from 'node:assert/strict';
import { KINDS_2D, KINDS_ALL, cleanSpec, cleanSvgSource, svgPaint } from '../lib/visualSpec.mjs';
import { LIGHT_PALETTE, bakeSvg, visualPrompt } from '../lib/server/claudeVisual.mjs';
import { createVisualService } from '../lib/server/napkinVisual.mjs';
import { niceTicks, formatValue } from '../components/visuals/chartMath.mjs';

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

function world(replies, env = ENV) {
  const state = { prompts: [], stored: [], cache: new Map(), records: 0 };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init = {}) => {
    if (url === 'https://api.example.com/billing/status') return json({ plan: 'free' });
    if (url.endsWith('/rest/v1/rpc/feature_usage_counts')) return json([{ feature: 'visual', used: state.records }]);
    if (url.endsWith('/rest/v1/rpc/record_feature_usage')) { state.records += 1; return json(true); }
    if (url.includes('/rest/v1/visual_cache?key=eq.')) { const key = url.split('eq.')[1].split('&')[0]; return json(state.cache.has(key) ? [state.cache.get(key)] : []); }
    if (url.endsWith('/rest/v1/visual_cache')) { const row = JSON.parse(init.body); state.cache.set(row.key, row); return json(null, 201); }
    if (url.includes('/storage/v1/object/visuals/')) { state.stored.push({ url, body: init.body }); return json({ Key: 'ok' }); }
    if (url === 'https://api.openai.com/v1/chat/completions') {
      const body = JSON.parse(init.body);
      state.prompts.push(body.messages);
      return json({ choices: [{ message: { content: replies.shift() }, finish_reason: 'stop' }] });
    }
    if (String(url).startsWith('https://api.anthropic.com/v1/messages')) {
      const body = JSON.parse(init.body);
      state.prompts.push(body.messages);
      return json({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: replies.shift() }], usage: { input_tokens: 1, output_tokens: 1 } });
    }
    throw new Error(`unexpected ${init.method || 'GET'} ${url}`);
  };
  return { state, service: createVisualService({ env, fetch }) };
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
  const scene = JSON.stringify({ kind: 'scene3d', title: 'Water molecule', alt: 'Oxygen bonded to two hydrogens.', scene: { objects: [{ shape: 'sphere', position: [0, 0, 0], size: [1], color: 'c6', label: 'O' }] } });
  const { state, service } = world([scene, scene]);
  const flat = await service.generate({ authorization: AUTH, text: 'A water molecule', request: 'show me a 3D water molecule' });
  assert.equal(flat.body.status, 'fallback', 'a 3D answer to a 2D-only request is not used');
  assert.equal(flat.body.reason, 'model_error');
  assert.equal(state.records, 0, 'a visual that was not drawn is not counted');
  const solid = await service.generate({ authorization: AUTH, text: 'A water molecule', request: 'show me a 3D water molecule', allow3d: true });
  assert.equal(solid.body.visuals[0].spec.kind, 'scene3d');
  assert.match(state.prompts[1][1].content, /STUDENT ASKED FOR:\nshow me a 3D water molecule/);
  console.log('ok   3D only where allowed');
}

{
  const { state, service } = world(['not json']);
  const made = await service.generate({ authorization: AUTH, text: 'Something to draw here' });
  assert.deepEqual(made.body, { status: 'fallback', reason: 'model_error' });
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
