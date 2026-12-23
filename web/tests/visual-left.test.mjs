// The student leaves while a visual is being made (pages/api/visual.js): Vercel can stop the route then, so the rest of the
// work is handed to its waitUntil, and the stopped call is still written down and its held budget given back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fakeMeterStore } from './helpers/meter-fake.mjs';
import handler from '../pages/api/visual.js';

const USER = '11111111-2222-4333-8444-555555555555';
const CONTEXT = Symbol.for('@vercel/request-context');
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ENV = { NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', ANTHROPIC_API_KEY: 'ak', VISUAL_ENGINE: 'claude' };

function response() {
  const res = new EventEmitter();
  return Object.assign(res, {
    writableEnded: false, setHeader() {}, writeHead() {}, write() {}, end() { res.writableEnded = true; },
    status(code) { res.code = code; return res; }, json(body) { res.body = body; res.writableEnded = true; return res; },
  });
}

// Sends one request; resolves `asked` when Claude is called and `screening` when the student's words are being checked.
function send(t, body) {
  const store = fakeMeterStore({});
  const kept = [];
  const before = { env: { ...process.env }, fetch: globalThis.fetch, context: globalThis[CONTEXT] };
  t.after(() => { process.env = before.env; globalThis.fetch = before.fetch; globalThis[CONTEXT] = before.context; });
  Object.assign(process.env, ENV);
  globalThis[CONTEXT] = { get: () => ({ waitUntil: work => kept.push(work) }) };
  const asked = Promise.withResolvers();
  const screening = Promise.withResolvers();
  const screened = Promise.withResolvers();
  const calls = { claude: 0 };
  globalThis.fetch = async (address, init = {}) => {
    const url = String(address);
    const metered = store.handle(url, init);
    if (metered) return metered;
    if (url === 'https://api.example.com/billing/status') return json({ plan: 'classroom_plus', tier: 'pro', features: { visual: { limit: 30 } } });
    if (url.startsWith('https://api.anthropic.com/')) {
      calls.claude += 1;
      asked.resolve();
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
    if (url.includes('screen')) { screening.resolve(); await screened.promise; return json({ crisis: false }); }
    return json([]);
  };
  const req = Object.assign(new EventEmitter(), { method: 'POST', headers: { authorization: `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: USER })}.sig` }, body: { text: 'Parts of a cell', allow3d: true, ...body } });
  const res = response();
  return { done: handler(req, res), req, res, kept, calls, asked: asked.promise, screening: screening.promise, passScreen: screened.resolve, store: store.state };
}

for (const stream of [true, false]) {
  test(`a visual stopped because the student left is still written down and its hold given back (stream: ${stream})`, { timeout: 10000 }, async t => {
    const { res, kept, asked, store } = send(t, { stream });
    await asked;
    assert.equal(kept.length, 1, 'handed over before the student leaves');
    assert.equal(store.budget.finished.length, 0);
    res.emit('close');
    await kept[0];
    assert.equal(store.events.filter(row => row.feature === 'visual' && row.model.startsWith('claude')).length, 1);
    assert.equal(store.budget.started.length, 1);
    assert.deepEqual(store.budget.finished, store.budget.started.map(row => row.p_key));
  });
}

test('a student who leaves while their request is checked gets no visual made or counted', { timeout: 10000 }, async t => {
  const { done, req, screening, passScreen, calls, store } = send(t, { stream: true, request: 'show the nucleus' });
  await screening;
  req.emit('error', new Error('aborted')); // how Vercel says a request was cancelled
  passScreen();
  await done;
  assert.equal(calls.claude, 0);
  assert.equal(store.budget.started.length, 0);
});
