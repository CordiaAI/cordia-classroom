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

test('a visual stopped because the student left is still written down and its hold given back', { timeout: 10000 }, async t => {
  const store = fakeMeterStore({});
  const kept = [];
  const before = { env: { ...process.env }, fetch: globalThis.fetch, context: globalThis[CONTEXT] };
  t.after(() => { process.env = before.env; globalThis.fetch = before.fetch; globalThis[CONTEXT] = before.context; });
  Object.assign(process.env, ENV);
  globalThis[CONTEXT] = { get: () => ({ waitUntil: work => kept.push(work) }) };
  let asked;
  const thinking = new Promise(resolve => { asked = resolve; });
  globalThis.fetch = async (address, init = {}) => {
    const url = String(address);
    const metered = store.handle(url, init);
    if (metered) return metered;
    if (url === 'https://api.example.com/billing/status') return json({ plan: 'classroom_plus', tier: 'pro', features: { visual: { limit: 30 } } });
    if (url.startsWith('https://api.anthropic.com/')) {
      asked();
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
    return json([]);
  };

  const req = Object.assign(new EventEmitter(), { method: 'POST', headers: { authorization: `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: USER })}.sig` }, body: { text: 'Parts of a cell', allow3d: true, stream: true } });
  const res = response();
  handler(req, res);
  await thinking;
  assert.equal(kept.length, 1, 'handed over before the student leaves');
  assert.equal(store.state.budget.finished.length, 0);
  res.emit('close');
  await kept[0];
  assert.equal(store.state.events.filter(row => row.feature === 'visual' && row.model.startsWith('claude')).length, 1);
  assert.deepEqual(store.state.budget.finished, store.state.budget.started.map(row => row.p_key));
});
