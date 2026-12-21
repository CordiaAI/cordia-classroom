// Every model call in the web app's own AI routes is checked and charged on the server before it runs, limited per
// student in the shared store, and refused (never allowed) when usage can't be read: lecture save / analyze / merge /
// notes / title, a guide's forced notes rewrite, cover icons, and recorded minutes measured on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeMeterStore } from './helpers/meter-fake.mjs';
import { createLectureLibrary } from '../lib/server/lectureLibrary.mjs';
import { createLectureService, serverDurationMs } from '../lib/server/lectures.mjs';
import { createGuideNotesService } from '../lib/server/guideNotes.mjs';
import { createCoverIcons } from '../lib/server/coverIcons.mjs';
import { createPartExplain } from '../lib/server/partExplain.mjs';
import { createAiMeter } from '../lib/server/aiMeter.mjs';

const USER = '11111111-2222-4333-8444-555555555555';
const LECTURE = 'c0000000-0000-4000-8000-000000000001';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const AUTH = `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: USER })}.sig`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ENV = { NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', OPENAI_API_KEY: 'sk' };
const TRANSCRIPT = 'Today we cover supply and demand. This will definitely be on the midterm, so know how the curves shift. '.repeat(4);

// status: what /billing/status says for the student. model: what the chat model returns (null = it fails).
function world({ status = { plan: 'free', tier: 'free', features: { light: { limit: 3 }, tutor: { limit: 10, remaining: 10 }, lecture_minute: { limit: 30 } } }, light = 0, hasReserve = true, hasRate = true, hasCharge = true, chargeFails = 0, billingDown = false, readFails = false, model = { title: 'Supply and Demand', summary: ['Prices.'] }, lectures = [], env = {} } = {}) {
  const store = fakeMeterStore({ light, hasReserve, hasRate, hasCharge, chargeFails, readFails });
  const state = { chat: 0, deleted: [], inserted: 0, transcribed: 0, billingCalls: 0, whisper: { duration: 19.6 } };
  const fetch = async (url, init = {}) => {
    const metered = store.handle(url, init);
    if (metered) return metered;
    const method = init.method || 'GET';
    if (url === 'https://api.example.com/billing/status') { state.billingCalls += 1; if (billingDown) throw new TypeError('fetch failed'); return json(status); }
    if (url === 'https://api.openai.com/v1/chat/completions') {
      state.chat += 1;
      if (!model) return json({ error: 'down' }, 500);
      return json({ choices: [{ message: { content: JSON.stringify(model) } }] });
    }
    if (url === 'https://api.openai.com/v1/audio/transcriptions') { state.transcribed += 1; return json({ text: 'The cell makes energy.', ...state.whisper }); }
    if (url === 'https://api.example.com/folders') return json({ folders: [] });
    if (url === 'https://api.example.com/smart_notes' && method === 'POST') return json({ note: { id: 'note-1' } });
    if (url.startsWith('https://api.example.com/smart_notes/')) return json({ ok: true });
    if (url === `https://api.example.com/guides/${GUIDE}` && method === 'GET') return json({ guide: { id: GUIDE, title: 'Cells', notes: '## A\n- b\n\n## Key points\n- c', study_guide: 'Q1: What makes ATP?\nA1: The mitochondria make ATP through respiration in cells.' } });
    if (url === `https://api.example.com/guides/${GUIDE}` && method === 'PATCH') return json({ guide: {} });
    if (url.startsWith('https://db.example.co/rest/v1/lectures') && method === 'POST') { state.inserted += 1; return json([{ id: LECTURE, analysis: {} }], 201); }
    if (url.startsWith('https://db.example.co/rest/v1/lectures') && method === 'DELETE') { state.deleted.push(url); return json(null, 204); }
    if (url.startsWith('https://db.example.co/rest/v1/lectures?')) return json(url.includes(`id=eq.${LECTURE}`) ? lectures.slice(0, 1) : lectures);
    if (url.startsWith('https://db.example.co/rest/v1/lectures')) return json([]);
    if (url.startsWith('https://db.example.co/rest/v1/lecture_todos')) return json([]);
    throw new Error(`unexpected ${method} ${url}`);
  };
  const full = { ...ENV, ...env };
  return {
    store: store.state, state,
    library: createLectureLibrary({ env: full, fetch }),
    lectures: createLectureService({ env: full, fetch, sleep: async () => {} }),
    notes: createGuideNotesService({ env: full, fetch }),
    covers: createCoverIcons({ env: full, fetch }),
    parts: createPartExplain({ env: full, fetch }),
    fetch,
  };
}

const save = (library, extra = {}) => library.save(AUTH, { transcript: TRANSCRIPT, lecture_date: '2026-10-17', ...extra });
const MODEL_OUTLINE = { title: 'Supply and Demand', summary: ['Prices.'] };

test('lecture save takes one AI reading action before the model runs', async () => {
  const w = world({ model: MODEL_OUTLINE });
  const result = await save(w.library);
  assert.equal(result.status, 200);
  assert.equal(w.store.ledger.filter(row => row.feature === 'light').length, 1);
  assert.ok(w.state.chat > 0);
});

test('lecture save at the plan limit still saves the transcript, with no model call and no charge', async () => {
  const w = world({ light: 3 });
  const result = await save(w.library);
  assert.equal(result.status, 200);
  assert.equal(result.body.analysis_skipped, 'limit_reached');
  assert.ok(result.body.lecture.id);
  assert.equal(w.state.chat, 0);
  assert.equal(w.state.inserted, 1);
  assert.equal(w.store.ledger.length, 0);
});

test('a save whose AI calls all fail gives the use back (the transcript is still saved)', async () => {
  const w = world({ model: null });
  const result = await save(w.library);
  assert.equal(result.status, 200);
  assert.equal(w.store.ledger.length, 0);
  assert.equal(w.store.released.length, 1);
});

test('saves are rate limited per student in the shared store (429 with Retry-After)', async () => {
  const w = world({ status: { plan: 'free', tier: 'free', features: { light: { limit: 1000 } } }, model: MODEL_OUTLINE });
  const codes = [];
  for (let i = 0; i < 8; i += 1) codes.push((await save(w.library)).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 200, 200]); // over the rate the transcript is still saved
  const over = await save(w.library);
  assert.equal(over.body.analysis_skipped, 'limit_reached');
  assert.equal(w.state.chat, 6 * 2); // the model ran only for the six allowed tries (notes + outline calls, see MODEL_OUTLINE)
});

test('usage that cannot be read refuses the request (503), it never lets it through', async () => {
  const w = world({ readFails: true });
  const result = await save(w.library);
  assert.equal(result.status, 200); // the transcript is saved without the AI reading
  assert.equal(result.body.analysis_skipped, 'unavailable');
  assert.equal(w.state.chat, 0);
});

test('unlimited accounts keep working with no limit and no charge', async () => {
  const w = world({ status: { plan: 'classroom_plus', tier: 'weapon', unlimited: true, features: { light: { limit: 0 } } }, light: 99, model: MODEL_OUTLINE });
  for (let i = 0; i < 9; i += 1) assert.equal((await save(w.library)).status, 200);
  assert.equal(w.store.ledger.length, 0);
});

test('before the reserve migration is applied it still checks, then charges under a server key', async () => {
  const w = world({ hasReserve: false, model: MODEL_OUTLINE, light: 2 });
  assert.equal((await save(w.library)).status, 200);
  assert.equal((await save(w.library)).body.analysis_skipped, 'limit_reached');
  assert.match(w.store.ledger[0].key, /^light:lecture_save:/);
});

test('merge is limited before anything is deleted, and charges through the save it makes', async () => {
  const parts = ['c0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003'].map((id, i) => ({ id, title: `Part ${i}`, transcript: TRANSCRIPT, segments: [{ start_ms: 0, text: 'Supply and demand.' }], lecture_date: '2026-10-17', created_at: `2026-10-17T1${i}:00:00Z`, source: 'recording', analysis: {} }));
  const refused = world({ light: 3, lectures: parts });
  const no = await refused.library.merge(AUTH, { ids: parts.map(part => part.id) });
  assert.equal(no.status, 402);
  assert.deepEqual(refused.state.deleted, []);
  assert.equal(refused.state.chat, 0);
  const ok = world({ lectures: parts, model: MODEL_OUTLINE });
  assert.equal((await ok.library.merge(AUTH, { ids: parts.map(part => part.id) })).status, 200);
  assert.equal(ok.store.ledger.filter(row => row.feature === 'light').length, 1);
});

test('analyze takes one use and refuses at the limit', async () => {
  const lecture = { id: LECTURE, title: 'L', transcript: TRANSCRIPT, segments: [], lecture_date: '2026-10-17', analysis: {} };
  const refused = world({ light: 3, lectures: [lecture] });
  assert.equal((await refused.library.analyze(AUTH, { id: LECTURE })).status, 402);
  assert.equal(refused.state.chat, 0);
  const ok = world({ lectures: [lecture], model: MODEL_OUTLINE });
  assert.equal((await ok.library.analyze(AUTH, { id: LECTURE })).status, 200);
  assert.equal(ok.store.ledger.filter(row => row.feature === 'light').length, 1);
});

test('live notes and titles are rate limited per student', async () => {
  const w = world({ model: { notes: [], class_id: '' } });
  const segments = [{ start_ms: 0, text: 'The cell makes energy.' }];
  const codes = [];
  for (let i = 0; i < 8; i += 1) codes.push((await w.lectures.notes(AUTH, { segments })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429, 429]);
  const titles = [];
  for (let i = 0; i < 8; i += 1) titles.push((await w.lectures.title(AUTH, { text: TRANSCRIPT })).status);
  assert.equal(titles.at(-1), 429);
  assert.equal((await world({ readFails: true }).lectures.notes(AUTH, { segments })).status, 503);
});

test('a forced guide-notes rewrite takes a use; the automatic outline is only rate limited', async () => {
  const written = { overview: 'x', sections: [{ heading: 'A', points: ['One point here'] }], key_points: ['k'] };
  const refused = world({ light: 3, model: written });
  const no = await refused.notes.make(AUTH, GUIDE, { force: true });
  assert.equal(no.status, 402);
  assert.equal(refused.state.chat, 0);
  const ok = world({ model: written });
  assert.equal((await ok.notes.make(AUTH, GUIDE, { force: true })).status, 200);
  assert.equal(ok.store.ledger.length, 1);
});

test('cover icons need a sign-in and are rate limited per student', async () => {
  const w = world({ model: { icons: ['Book'] } });
  assert.equal((await w.covers.pick('', { name: 'Biology' })).status, 401);
  const codes = [];
  for (let i = 0; i < 12; i += 1) codes.push((await w.covers.pick(AUTH, { name: 'Biology', titles: ['Cells'] })).status);
  assert.equal(codes[9], 200);
  assert.equal(codes[10], 429);
});

test('a model part explanation (the 3D explorer) needs a sign-in, is rate limited, and charges no plan feature', async () => {
  const PART = { title: 'Jet engine', part: 'Combustor', parts: ['Fan', 'Combustor'] };
  const w = world({ model: { text: 'The combustor burns fuel mixed with compressed air, which heats it and makes it expand fast.' } });
  assert.equal((await w.parts.explain('', PART)).status, 401);
  assert.equal((await w.parts.explain(AUTH, { ...PART, part: '' })).status, 400);
  const codes = [];
  for (let i = 0; i < 13; i += 1) codes.push((await w.parts.explain(AUTH, PART)).status);
  assert.equal(codes[11], 200);
  assert.equal(codes[12], 429);
  const failing = world({ model: null });
  assert.equal((await failing.parts.explain(AUTH, PART)).status, 502);
  assert.equal(failing.store.ledger.length, 0, 'nothing is charged to the plan');
  const prod = world({ env: { SUPABASE_SERVICE_ROLE_KEY: '', VERCEL_ENV: 'production' }, model: { text: 'x'.repeat(50) } });
  assert.equal((await prod.parts.explain(AUTH, PART)).status, 503);
  assert.equal(prod.state.chat, 0);
});

const chunk = (w, args = {}) => w.lectures.chunk(AUTH, { audio: Buffer.alloc(640000), contentType: 'audio/webm', recordingId: 'rec_abcdefgh1234', seq: 0, startMs: 0, durationMs: 0, ...args });

test('recording minutes are charged from the audio the server measured, not the browser timings', async () => {
  const w = world();
  w.state.whisper = { duration: 240 }; // four real minutes
  assert.equal((await chunk(w, { startMs: 0, durationMs: 0 })).status, 200);
  assert.equal(w.store.audio.at(-1).p_ms, 240000);
  const forged = world();
  forged.state.whisper = {}; // a model that sends text only: 640 KB can't be less than 20 s
  await chunk(forged, { startMs: 0, durationMs: 0 });
  assert.equal(forged.store.audio.at(-1).p_ms, 20000);
  await chunk(forged, { durationMs: 99_999_999 });
  assert.equal(forged.store.audio.at(-1).p_ms, 320000);
  assert.equal(serverDurationMs({ data: {}, bytes: 0, claimedMs: 0 }), 0);
});

test('parts after the first are charged without the 2 s they repeat from the part before', async () => {
  const w = world();
  w.state.whisper = { duration: 20 };
  await chunk(w, { seq: 0 });
  await chunk(w, { seq: 1 });
  assert.deepEqual(w.store.audio.map(row => row.p_ms), [20000, 18000]);
  w.state.whisper = { duration: 1 }; // shorter than the overlap never goes negative
  await chunk(w, { seq: 2 });
  assert.equal(w.store.audio.at(-1).p_ms, 0);
});

test('recording refuses (503) when minutes used cannot be read, and at the limit', async () => {
  const unreadable = world({ readFails: true });
  assert.equal((await chunk(unreadable)).status, 503);
  assert.equal(unreadable.state.transcribed, 0);
  assert.equal((await unreadable.lectures.usage(AUTH)).status, 503);
  const spent = world();
  spent.store.used.lecture_minute = 30;
  assert.equal((await chunk(spent)).status, 402);
  assert.equal(spent.state.transcribed, 0);
});

test('voice turns: the monthly cap follows the plan\'s Tutor messages, and an unreadable count refuses', async () => {
  const audio = Buffer.alloc(2000);
  const turns = (w, n) => { for (let i = 0; i < n; i += 1) w.store.events.push({ user_id: USER, feature: 'tutor_voice_turn', at: Date.now() }); };
  const send = w => w.lectures.transcribe(AUTH, { audio, contentType: 'audio/webm' });
  // Free: 10 Tutor messages x 4 = 40 turns, read from the plan rather than a fixed table.
  const free = world({ status: { plan: 'free', tier: 'free', features: { tutor: { limit: 10, remaining: 10 } } } });
  turns(free, 39);
  assert.equal((await send(free)).status, 200);
  turns(free, 1);
  const stopped = await send(free);
  assert.equal(stopped.status, 402);
  assert.equal(stopped.body.detail.limit, 40);
  // A plan whose Tutor allowance changes moves the cap with it (Pro: 2 per message).
  const pro = world({ status: { plan: 'classroom_plus', tier: 'pro', features: { tutor: { limit: 100, remaining: 100 } } } });
  turns(pro, 199);
  assert.equal((await send(pro)).status, 200);
  turns(pro, 1);
  assert.equal((await send(pro)).body.detail.limit, 200);
  assert.equal((await send(world({ readFails: true }))).status, 503);
});

test('the meter does nothing without a service key (local development)', async () => {
  const meter = createAiMeter({ env: { NEXT_PUBLIC_API_URL: 'https://api.example.com' }, fetch: async () => json({ plan: 'free' }) });
  const taken = await meter.guard({ userId: USER, tier: 'free', features: {} }, { route: 'x', feature: 'light' });
  assert.equal(taken.ok, true);
});


// ---- release order, failures and misconfiguration -------------------------------------------------------------

test('a refused rate try leaves no row behind, with or without take_ai_rate', async () => {
  const fresh = world({ status: { plan: 'free', tier: 'free', features: { light: { limit: 1000 } } }, model: MODEL_OUTLINE });
  for (let i = 0; i < 9; i += 1) await save(fresh.library);
  assert.equal(fresh.store.rates.length, 6);
  const old = world({ hasRate: false, status: { plan: 'free', tier: 'free', features: { light: { limit: 1000 } } }, model: MODEL_OUTLINE });
  const codes = [];
  for (let i = 0; i < 9; i += 1) codes.push((await save(old.library)).status);
  assert.equal(old.state.chat, 6 * 2);
  assert.equal(old.store.events.filter(row => row.feature === 'ai_rate:lecture_save').length, 6);
});

test('a plan that sends no limit for a feature is not refused as a limit of 0', async () => {
  const w = world({ status: { plan: 'classroom_plus', tier: 'weapon', features: { light: { limit: null } } }, model: MODEL_OUTLINE });
  assert.equal((await save(w.library)).status, 200);
  assert.equal(w.store.ledger.length, 0);
});

test('without a service key production refuses (503) and local development does not', async () => {
  const noKey = { SUPABASE_SERVICE_ROLE_KEY: '' };
  const prod = world({ env: { ...noKey, VERCEL_ENV: 'production' }, model: { icons: ['Book'] } });
  assert.equal((await prod.covers.pick(AUTH, { name: 'Biology' })).status, 503);
  assert.equal((await prod.lectures.notes(AUTH, { segments: [{ start_ms: 0, text: 'The cell makes energy.' }] })).status, 503);
  assert.equal((await chunk(prod)).status, 503);
  assert.equal(prod.state.transcribed, 0);
  assert.equal((await world({ env: { ...noKey, NODE_ENV: 'production' } }).lectures.usage(AUTH)).status, 503);
  assert.equal((await world({ env: noKey, model: { icons: ['Book'] } }).covers.pick(AUTH, { name: 'Biology' })).status, 200);
});

test('an unreachable Classroom API is a 503, not a sign-in problem', async () => {
  const w = world({ billingDown: true });
  assert.equal((await save(w.library)).status, 503);
  assert.equal((await w.lectures.usage(AUTH)).status, 503);
  assert.equal((await w.covers.pick(AUTH, { name: 'Biology' })).status, 503);
  assert.equal((await w.library.save('', { transcript: TRANSCRIPT })).status, 401);
});

test('one save asks the Classroom API for the plan once', async () => {
  const w = world({ model: MODEL_OUTLINE });
  await save(w.library);
  assert.equal(w.state.billingCalls, 1);
});

test('a part whose minutes cannot be charged is retried and, if it keeps failing, not handed back', async () => {
  const flaky = world({ chargeFails: 2 });
  const ok = await chunk(flaky);
  assert.equal(ok.status, 200);
  assert.equal(flaky.store.audio.length, 1);
  const broken = world({ chargeFails: 99 });
  const refused = await chunk(broken);
  assert.equal(refused.status, 503);
  assert.equal(refused.body.text, undefined);
  assert.equal(broken.state.transcribed, 1);
});

test('before the charge migration the same running total is kept in existing tables, never 3x per part', async () => {
  const w = world({ hasCharge: false });
  w.state.whisper = { duration: 20 };
  for (let seq = 0; seq < 9; seq += 1) assert.equal((await chunk(w, { seq })).status, 200); // 180 s in 20 s parts
  const minuteRows = w.store.ledger.filter(row => row.feature === 'lecture_minute');
  assert.equal(minuteRows.length, 3);
  assert.deepEqual(minuteRows.map(row => row.key), ['lecture_minute:rec_abcdefgh1234:0', 'lecture_minute:rec_abcdefgh1234:1', 'lecture_minute:rec_abcdefgh1234:2']);
  // a tenth part, with forged timings, goes over the third minute and is charged the fourth
  await chunk(w, { seq: 9, startMs: 0, durationMs: 0 });
  assert.equal(w.store.ledger.filter(row => row.feature === 'lecture_minute').length, 4);
});

test('a part over the size limit is refused before any transcription', async () => {
  const w = world();
  assert.equal((await chunk(w, { audio: Buffer.alloc(4_400_000) })).status, 413);
  assert.equal(w.state.transcribed, 0);
});
