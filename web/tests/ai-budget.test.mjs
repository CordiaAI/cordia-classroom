// The month's AI budget in the web app's own AI routes (lib/server/aiBudget.mjs): past the cap every job runs on the
// light model, a paused month costs nothing and loses nothing, and every paid call is written down for the student.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeMeterStore } from './helpers/meter-fake.mjs';
import { ESTIMATES, LIGHT_MODEL, createAiBudget, estimateTokens } from '../lib/server/aiBudget.mjs';
import { aiChat } from '../lib/server/aiChat.mjs';
import { createCoverIcons } from '../lib/server/coverIcons.mjs';
import { createGuideNotesService } from '../lib/server/guideNotes.mjs';
import { createLectureLibrary } from '../lib/server/lectureLibrary.mjs';
import { createLectureService } from '../lib/server/lectures.mjs';
import { createNoteMetaService } from '../lib/server/noteMeta.mjs';
import { createVisualService } from '../lib/server/napkinVisual.mjs';
import { createPartExplain } from '../lib/server/partExplain.mjs';

const USER = '11111111-2222-4333-8444-555555555555';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const LECTURE = 'c0000000-0000-4000-8000-000000000001';
const SONNET = 'claude-sonnet-5-5';
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const AUTH = `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: USER })}.sig`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ENV = { NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', ANTHROPIC_API_KEY: 'ak', OPENAI_API_KEY: 'sk', NAPKIN_API_KEY: 'nk' };
const TRANSCRIPT = 'Today we cover supply and demand. This will definitely be on the midterm, so know how the curves shift. '.repeat(4);
const SVG = '<svg viewBox="0 0 800 500"><rect class="box-c1" x="20" y="20" width="200" height="80" rx="12"/><text class="ink" x="120" y="66" text-anchor="middle">Nucleus</text><line class="arrow line-c2" x1="220" y1="60" x2="400" y2="60"/></svg>';
const DRAWING = { kind: 'svg', title: 'Parts of a cell', alt: 'A cell with its nucleus.', svg: SVG };

// The same answer as a stream of events, as Claude sends it when asked to stream.
const streamed = (model, text) => new Response([
  ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 1 } } }],
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } }],
  ['message_stop', { type: 'message_stop' }],
].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
function world({ mode = 'full', status = {}, answer = { title: 'Supply and Demand', summary: ['Prices.'] }, env = {} } = {}) {
  const store = fakeMeterStore({ mode });
  const state = { asked: [], napkin: 0, transcribed: 0, cache: new Map(), titles: [] };
  const fetch = async (address, init = {}) => {
    const url = String(address);
    const metered = store.handle(url, init);
    if (metered) return metered;
    const method = init.method || 'GET';
    if (url === 'https://api.example.com/billing/status') return json({ plan: 'classroom_plus', tier: 'pro', features: { light: { limit: 500 }, tutor: { limit: 10, remaining: 10 }, lecture_minute: { limit: 30 } }, ...status });
    if (url.startsWith('https://api.anthropic.com/v1/messages')) {
      const body = JSON.parse(init.body);
      state.asked.push({ model: body.model, system: body.system?.[0]?.text || '' });
      const text = JSON.stringify(body.system?.[0]?.text?.startsWith('You check a study visual') ? { ok: true } : typeof answer === 'function' ? answer(body.system?.[0]?.text || '') : answer);
      if (body.stream) return streamed(body.model, text); // a visual is streamed as it is written
      return json({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 7 } });
    }
    if (url === 'https://api.openai.com/v1/audio/transcriptions') { state.transcribed += 1; return json({ text: 'The cell makes energy.', duration: 19.6 }); }
    if (url === 'https://api.napkin.ai/v1/visual') { state.napkin += 1; return json({ id: 'r1', status: 'pending' }, 201); }
    if (url.endsWith('/v1/visual/r1/status')) return json({ status: 'completed', generated_files: [{ url: 'https://files.napkin.ai/r1/1.svg', width: 800, height: 600 }] });
    if (url.startsWith('https://files.napkin.ai/')) return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    if (url.includes('/storage/v1/object/visuals/')) return json({ Key: 'ok' });
    if (url.includes('/rest/v1/visual_cache?key=eq.')) { const key = url.split('eq.')[1].split('&')[0]; return json(state.cache.has(key) ? [state.cache.get(key)] : []); }
    if (url.endsWith('/rest/v1/visual_cache')) { const row = JSON.parse(init.body); state.cache.set(row.key, row); return json(null, 201); }
    if (url === 'https://api.example.com/folders') return json({ folders: [] });
    if (url === 'https://api.example.com/smart_notes' && method === 'POST') return json({ note: { id: 'note-1' } });
    if (url === 'https://api.example.com/smart_notes/n1' && method === 'GET') return json({ note: { id: 'n1', title: 'Untitled Notes', content: '<p>The earth is round and spins on its axis once a day.</p><p>It orbits the sun once a year.</p>' } });
    if (url.startsWith('https://api.example.com/smart_notes/')) { if (method === 'PUT') state.titles.push(JSON.parse(init.body).title); return json({ ok: true }); }
    if (url === `https://api.example.com/guides/${GUIDE}`) return json({ guide: { id: GUIDE, title: 'Cells', notes: '', study_guide: 'Q1: What makes ATP?\nA1: The mitochondria make ATP through respiration in cells.' } });
    if (url.startsWith('https://db.example.co/rest/v1/lectures') && method === 'POST') { state.lecture = JSON.parse(init.body); return json([{ id: LECTURE, analysis: {} }], 201); }
    if (url.startsWith('https://db.example.co/rest/v1/')) return json([]);
    throw new Error(`unexpected ${method} ${url}`);
  };
  const full = { ...ENV, ...env };
  return {
    state, fetch, budget: store.state.budget, usage: () => store.state.events.filter(row => !row.feature.startsWith('ai_rate:')), store: store.state,
    models: () => [...new Set(state.asked.map(call => call.model))],
    ai: createAiBudget({ env: full, fetch }),
    library: createLectureLibrary({ env: full, fetch }),
    lectures: createLectureService({ env: full, fetch, sleep: async () => {} }),
    notes: createGuideNotesService({ env: full, fetch }),
    covers: createCoverIcons({ env: full, fetch }),
    meta: createNoteMetaService({ env: full, fetch, sleep: async () => {} }),
    visuals: createVisualService({ env: full, fetch, sleep: async () => {} }),
    parts: createPartExplain({ env: full, fetch }),
  };
}
const WHO = { userId: USER, plan: 'pro', tier: 'pro', budgetTier: 'pro', unlimited: false };
const PROVIDER = { name: 'anthropic', key: 'ak', chatModel: SONNET };
const ask = fetchImpl => aiChat(PROVIDER, { system: 's', user: 'u', maxTokens: 50, retries: 0, fetchImpl });

test('under the cap the usual model runs, its tokens are written down for the student, and the hold is given back', async () => {
  const w = world();
  const spend = await w.ai.start(WHO, { feature: 'visual' });
  assert.equal(spend.mode, 'full');
  await spend.run(() => ask(w.fetch));
  assert.deepEqual(w.models(), [SONNET]);
  assert.deepEqual(w.budget.started.map(({ p_user_id, p_tier, p_full, p_saver }) => [p_user_id, p_tier, p_full, p_saver]), [[USER, 'pro', ...ESTIMATES.visual]]);
  assert.deepEqual(w.budget.finished, [w.budget.started[0].p_key]);
  const { feature, model, user_id, prompt_tokens, cached_tokens, completion_tokens } = w.usage()[0];
  assert.deepEqual({ feature, model, user_id, prompt_tokens, cached_tokens, completion_tokens }, { feature: 'visual', model: SONNET, user_id: USER, prompt_tokens: 120, cached_tokens: 20, completion_tokens: 7 });
});

test('past the cap every call inside the request uses the light model, and only inside it', async () => {
  const w = world({ mode: 'saver' });
  const spend = await w.ai.start(WHO, { feature: 'visual' });
  await spend.run(() => Promise.all([ask(w.fetch), ask(w.fetch)]));
  assert.deepEqual(w.models(), [LIGHT_MODEL]);
  await ask(w.fetch);
  assert.equal(w.state.asked.at(-1).model, SONNET, 'another request is not affected');
  assert.equal(w.usage().length, 2, 'a call outside a budget is nobody\'s usage');
});

test('two students at once keep their own mode and their own usage', async () => {
  const over = world({ mode: 'saver' });
  const under = world();
  const [a, b] = await Promise.all([over.ai.start(WHO, { feature: 'visual' }), under.ai.start(WHO, { feature: 'visual' })]);
  await Promise.all([a.run(() => ask(over.fetch)), b.run(() => ask(under.fetch))]);
  assert.deepEqual([over.models(), under.models()], [[LIGHT_MODEL], [SONNET]]);
  assert.deepEqual([over.usage().length, under.usage().length], [1, 1]);
});

test('a paused month answers 402 with the reset date and the next plan up', async () => {
  for (const [who, next] of [[{ ...WHO, plan: 'free', tier: 'free', budgetTier: 'free' }, 'pro'], [WHO, 'weapon'], [{ ...WHO, budgetTier: 'trial' }, 'weapon'], [{ ...WHO, tier: 'weapon', budgetTier: 'weapon' }, null]]) {
    const { ok, paused, status, body } = await world({ mode: 'stop' }).ai.start(who, { feature: 'visual' });
    assert.deepEqual([ok, paused, status], [false, true, 402]);
    assert.equal(body.detail.code, 'limit_reached');
    assert.equal(body.detail.feature, 'ai_budget');
    assert.equal(body.detail.upgrade_tier, next);
    assert.equal(body.detail.message, "You've hit this month's AI limit.");
    assert.match(body.detail.resets_at, /-01T00:00/);
    assert.doesNotMatch(JSON.stringify(body), /\$|dollar|spent/i, 'no money shown to a student');
  }
});

test('an unreadable budget means the light model; before the migration nothing is capped; a failure still gives the hold back', async () => {
  const error = console.error; console.error = () => {};
  assert.equal((await world({ mode: 'down' }).ai.start(WHO, { feature: 'visual' })).mode, 'saver');
  console.error = error;
  assert.equal((await world({ mode: 'missing' }).ai.start(WHO, { feature: 'visual' })).mode, 'full');
  const w = world();
  const spend = await w.ai.start(WHO, { feature: 'visual' });
  await assert.rejects(spend.run(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(w.budget.finished.length, 1);
});

test('an unlimited account is never capped, and its usage is still written down', async () => {
  const w = world({ mode: 'stop' });
  const spend = await w.ai.start({ ...WHO, unlimited: true }, { feature: 'visual' });
  assert.equal(spend.mode, 'full');
  await spend.run(() => ask(w.fetch));
  assert.equal(w.budget.started.length, 0);
  assert.equal(w.usage().length, 1);
});

test('a call stopped part way is still written down, by an estimate', async () => {
  assert.deepEqual(estimateTokens({ chars: 300, ms: 10_000, maxTokens: 5000 }), { prompt: 100, completion: 1200 });
  assert.equal(estimateTokens({ chars: 300, ms: 100_000, maxTokens: 5000 }).completion, 5000);
  const w = world();
  const hang = (url, init) => String(url).includes('anthropic') ? new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))) : w.fetch(url, init);
  const spend = await w.ai.start(WHO, { feature: 'visual' });
  const error = console.error; console.error = () => {};
  assert.equal(await spend.run(() => aiChat(PROVIDER, { system: 's'.repeat(300), user: 'u', maxTokens: 50, retries: 0, timeoutMs: 40, fetchImpl: hang })), null);
  console.error = error;
  assert.equal(w.usage()[0].prompt_tokens, 101);
});

test('a stream that drops part way is written down with what Claude said it read', async () => {
  const w = world();
  const events = [{ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: SONNET, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 900, cache_read_input_tokens: 100, output_tokens: 1 } } }];
  const drop = (url, init) => String(url).includes('anthropic') ? new Response(new ReadableStream({
    start(c) { for (const event of events) c.enqueue(new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)); setTimeout(() => c.error(new Error('socket hang up')), 20); },
  }), { headers: { 'content-type': 'text/event-stream' } }) : w.fetch(url, init);
  const spend = await w.ai.start(WHO, { feature: 'visual' });
  const error = console.error; console.error = () => {};
  assert.equal(await spend.run(() => aiChat(PROVIDER, { system: 's', user: 'u', maxTokens: 50, retries: 0, onText: () => {}, fetchImpl: drop })), null);
  console.error = error;
  assert.deepEqual(w.usage().map(row => [row.prompt_tokens, row.cached_tokens]), [[1000, 100]]);
});

test('a usage row is tried again only when it cannot have been written, so no call is counted twice', async () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const cases = [[() => { throw new DOMException('slow', 'TimeoutError'); }, 1], [() => new Response('', { status: 504 }), 1], [() => { throw refused; }, 2], [() => new Response('', { status: 429 }), 2]];
  for (const [fail, writes] of cases) {
    const w = world();
    let tries = 0;
    const ai = createAiBudget({ env: ENV, fetch: (url, init) => {
      if (!String(url).endsWith('/usage_events')) return w.fetch(url, init);
      tries += 1;
      return tries === 1 ? fail() : new Response('', { status: 201 });
    } });
    const spend = await ai.start(WHO, { feature: 'visual' });
    const error = console.error; console.error = () => {};
    await spend.run(() => ask(w.fetch));
    console.error = error;
    assert.equal(tries, writes);
  }
});

test('every web AI route runs on the light model past the cap', async () => {
  const jobs = {
    'cover icons': w => w.covers.pick(AUTH, { titles: ['Cells'] }),
    'guide notes': w => w.notes.make(AUTH, GUIDE),
    'lecture save': w => w.library.save(AUTH, { transcript: TRANSCRIPT, lecture_date: '2026-10-17' }),
    'note title': w => w.meta.meta(AUTH, { noteId: 'n1', cover: false }),
  };
  for (const [name, run] of Object.entries(jobs)) {
    const w = world({ mode: 'saver' });
    await run(w);
    assert.deepEqual(w.models(), [LIGHT_MODEL], name);
    assert.ok(w.usage().length >= 1, `${name} is written down`);
    assert.equal(w.budget.finished.length, w.budget.started.length, `${name} gives its hold back`);
  }
});

test('a paused month never loses a lecture, a note or an icon, and calls no model', async () => {
  const w = world({ mode: 'stop' });
  const saved = await w.library.save(AUTH, { transcript: TRANSCRIPT, lecture_date: '2026-10-17' });
  assert.equal(saved.status, 200);
  assert.ok(w.state.lecture.transcript.includes('supply and demand'), 'the transcript is kept');
  w.state.titles = [];
  await w.meta.meta(AUTH, { noteId: 'n1', cover: false });
  assert.deepEqual(w.state.titles, ['The earth is round and spins']);
  assert.equal(w.state.asked.length, 0);
  assert.equal(w.store.ledger.length, 0, 'nothing taken from the plan');
});

const chunk = w => w.lectures.chunk(AUTH, { audio: Buffer.alloc(40_000), contentType: 'audio/webm', recordingId: 'b0000000-0000-4000-8000-000000000001', seq: 0, startMs: 0, durationMs: 20_000 });
test('recorded audio is priced by its length; a paused month answers 402 so the recorder keeps the audio', async () => {
  const w = world();
  const heard = await chunk(w);
  assert.equal(heard.status, 200, JSON.stringify(heard.body));
  assert.equal(w.usage()[0].prompt_tokens, 19_600);
  const paused = world({ mode: 'stop' });
  assert.equal((await chunk(paused)).status, 402);
  assert.equal(paused.state.transcribed, 0);
});

test('spoken Tutor turns are written down as heard even in a paused month: the crisis screen needs the words', async () => {
  const w = world({ mode: 'stop' });
  const heard = await w.lectures.transcribe(AUTH, { audio: Buffer.alloc(40_000), contentType: 'audio/webm' });
  assert.equal(heard.status, 200, JSON.stringify(heard.body));
  assert.equal(w.state.transcribed, 1);
  assert.equal(w.budget.started.length, 0, 'the budget is never asked');
  assert.equal(w.usage()[0].prompt_tokens, 19_600);
});

const claudeOn = { VISUAL_ENGINE: 'claude' };
test('past the cap visuals are flat, on the light model, and cached apart from full ones', async () => {
  const w = world({ mode: 'saver', answer: DRAWING, env: claudeOn });
  const draw = () => w.visuals.generate({ authorization: AUTH, text: 'Nucleus', allow3d: true });
  assert.equal((await draw()).body.status, 'ok');
  assert.deepEqual(w.models(), [LIGHT_MODEL]);
  assert.ok(w.state.asked.every(call => !call.system.includes('"scene3d"')), '3D is not offered');
  const calls = w.state.asked.length;
  assert.equal((await draw()).body.cached, true, 'the basic drawing is reused');
  assert.equal(w.state.asked.length, calls);
  assert.equal(w.budget.finished.length, w.budget.started.length);
  w.budget.mode = 'full';
  await draw();
  assert.ok(w.state.asked.at(calls).system.includes('"scene3d"'), 'a full visual is drawn once the month resets');
});

// A detailed model as Claude writes it: the plan, the plan's check, then the build.
const PLAN = { kind: 'scene3d', title: 'Turbofan engine', parts: Array.from({ length: 12 }, (_, at) => ({ name: `Part ${at + 1}`, build: 'lathe', count: 1, moves: 'spins' })), facts: [] };
const MODEL = { kind: 'scene3d', title: 'Turbofan engine', alt: 'An engine.', scene: { objects: Array.from({ length: 4 }, (_, at) => ({ shape: 'sphere', position: [at * 2, 0, 0], radius: 0.6, color: 'c1', label: `Part ${at + 1}` })), links: [], camera: [6, 4, 8] } };
const detailedAnswer = system => (system.startsWith('You plan one visual') ? PLAN : system.startsWith('You check the plan') ? { ok: true } : MODEL);

test('a detailed model holds its own bigger estimate and every call it makes is written down', async () => {
  const w = world({ answer: detailedAnswer, env: claudeOn, status: { features: { visual: { limit: 30 }, light: { limit: 500 }, tutor: { limit: 10, remaining: 10 } } } });
  const { body } = await w.visuals.generate({ authorization: AUTH, text: 'Turbofan', allow3d: true, detail: 'detailed', budgetMs: 200000 });
  assert.deepEqual([body.status, body.detail, body.saver], ['ok', 'detailed', undefined]);
  assert.deepEqual(w.budget.started.map(row => [row.p_full, row.p_saver]), [ESTIMATES.visual_detailed]);
  assert.ok(ESTIMATES.visual_detailed[0] > ESTIMATES.visual_3d[0]);
  // 12 parts is too few for a detailed model, so it is planned again before the build; the build left 8 entries out, so
  // one more short call writes their parts.
  assert.deepEqual(w.state.asked.map(call => call.model), [SONNET, LIGHT_MODEL, SONNET, SONNET, SONNET], 'plan, check, plan again, build, add the left-out entries');
  assert.deepEqual(w.usage().filter(row => row.model.startsWith('claude')).map(row => row.model), [SONNET, LIGHT_MODEL, SONNET, SONNET, SONNET]);
  assert.equal(w.budget.finished.length, 1);
});

test('past the cap an ask for a detailed model gets one flat visual on the light model, counted once, and the page is told why', async () => {
  const w = world({ mode: 'saver', answer: DRAWING, env: claudeOn });
  const draw = () => w.visuals.generate({ authorization: AUTH, text: 'Turbofan', allow3d: true, detail: 'detailed', budgetMs: 200000 });
  for (const cached of [false, true]) {
    const { body } = await draw();
    assert.deepEqual([body.status, body.cached, body.detail, body.saver, body.downgraded], ['ok', cached, 'basic', true, undefined]);
  }
  assert.deepEqual(w.models(), [LIGHT_MODEL]);
  assert.ok(w.state.asked.every(call => !call.system.startsWith('You plan') && !call.system.includes('"scene3d"')), 'no plan and no 3D');
  assert.equal(w.store.ledger.length, 1);
});

test('with room for a basic 3D model but not a detailed one, the student gets the basic one, not a flat drawing', async () => {
  const w = world({ answer: detailedAnswer, env: claudeOn });
  w.budget.room = 250_000;
  const draw = detail => w.visuals.generate({ authorization: AUTH, text: 'Turbofan', allow3d: true, detail, budgetMs: 200000 });
  const { body } = await draw('detailed');
  assert.deepEqual([body.status, body.visuals[0].spec.kind, body.detail, body.saver], ['ok', 'scene3d', 'basic', true]);
  assert.deepEqual(w.state.asked.map(call => call.model), [SONNET], 'one build, no plan');
  assert.equal(w.store.ledger.length, 1);
  assert.deepEqual(w.budget.started.map(row => row.p_full), [ESTIMATES.visual_detailed[0], ESTIMATES.visual_3d[0]]);
  assert.equal(w.budget.finished.length, 2, 'both holds are given back');
  const again = (await draw('detailed')).body; // More detail on that model: the same one, free, with the reason
  assert.deepEqual([again.cached, again.downgraded, again.saver], [true, true, true]);
  assert.equal(w.store.ledger.length, 1);
  assert.equal(w.budget.finished.length, 3);
  assert.equal((await draw('basic')).body.saver, undefined);
});

test('a model part explanation is written down and held for, and a paused month makes no call and says so', async () => {
  const PART = { title: 'Jet engine', part: 'Combustor' };
  const w = world({ answer: { text: 'The combustor burns fuel mixed with compressed air, which heats it and makes it expand.' } });
  assert.equal((await w.parts.explain(AUTH, PART)).status, 200);
  assert.deepEqual(w.usage().map(row => [row.feature, row.model]), [['visual_part', LIGHT_MODEL]]);
  assert.deepEqual([w.budget.started.length, w.budget.finished.length], [1, 1]);
  const over = world({ mode: 'stop' });
  const { status, body } = await over.parts.explain(AUTH, PART);
  assert.deepEqual([status, body.detail.feature, over.state.asked.length], [402, 'ai_budget', 0]);
});

test('a paused month draws no visual and counts none; Napkin is priced per drawing and not used past the cap', async () => {
  for (const env of [claudeOn, {}]) {
    const w = world({ mode: 'stop', env });
    const { httpStatus, body } = await w.visuals.generate({ authorization: AUTH, text: 'Nucleus' });
    assert.deepEqual([httpStatus, body.status, body.reason], [200, 'fallback', 'ai_paused']);
    assert.equal(w.state.asked.length + w.state.napkin, 0);
    assert.equal(w.store.ledger.length, 0);
  }
  const saver = world({ mode: 'saver' });
  assert.equal((await saver.visuals.generate({ authorization: AUTH, text: 'Nucleus' })).body.reason, 'ai_paused');
  assert.equal(saver.state.napkin, 0);
  assert.equal(saver.budget.finished.length, 1);
  const full = world();
  assert.equal((await full.visuals.generate({ authorization: AUTH, text: 'Nucleus' })).body.status, 'ok');
  assert.deepEqual(full.usage().map(row => [row.model, row.prompt_tokens]), [['napkin', 1]]);
});
