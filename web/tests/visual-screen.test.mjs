import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { screenRequest, clearScreenCache } from '../lib/server/visualScreen.mjs';

const answer = (body, ok = true) => async () => ({ ok, json: async () => body });
const env = { CLASSROOM_API_URL: 'https://api.example.test/' };

test('a crisis answer comes back with the supportive reply', async () => {
  const out = await screenRequest('Bearer t', 'draw how I would end it', { fetchImpl: answer({ crisis: true, reply: 'Call 988' }), env });
  assert.deepEqual(out, { crisis: true, reply: 'Call 988' });
});

test('the server asks for the layered screen with the caller\'s own token', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ crisis: false }) }; };
  const out = await screenRequest('Bearer t', 'draw the Krebs cycle', { fetchImpl, env });
  assert.deepEqual(out, { crisis: false });
  assert.equal(seen.url, 'https://api.example.test/tutor/crisis-screen');
  assert.equal(seen.init.headers.Authorization, 'Bearer t');
  assert.deepEqual(JSON.parse(seen.init.body), { question: 'draw the Krebs cycle', light: true });
});

test('an unreachable, failing or odd answer refuses the request (fails closed)', async () => {
  const down = async () => { throw new Error('network'); };
  for (const fetchImpl of [down, answer({}, false), answer({ crisis: 'maybe' }), answer(null), answer({ crisis: true })]) {
    assert.deepEqual(await screenRequest('Bearer t', 'anything', { fetchImpl, env }), { unavailable: true });
  }
});

test('the route screens a non-empty request before generating, and refuses with 503 when it cannot', () => {
  const route = readFileSync(new URL('../pages/api/visual.js', import.meta.url), 'utf8');
  const screen = route.indexOf('screenRequest(authorization');
  assert.ok(screen > 0);
  assert.ok(screen < route.indexOf('streamed(req, res, service, ask)'));
  assert.ok(screen < route.indexOf('service.generate(ask)'));
  assert.match(route, /status\(503\)/);
  assert.match(route, /status: 'crisis'/);
});

test('a request that passed is not screened again for the same caller and text (pending/resume rounds)', async () => {
  clearScreenCache();
  let calls = 0;
  let clock = 1000;
  const fetchImpl = async () => { calls += 1; return { ok: true, json: async () => ({ crisis: false }) }; };
  const opts = { fetchImpl, env, now: () => clock };
  assert.deepEqual(await screenRequest('Bearer a', 'draw the Krebs cycle', opts), { crisis: false });
  assert.deepEqual(await screenRequest('Bearer a', 'draw the Krebs cycle', opts), { crisis: false });
  assert.equal(calls, 1);
  await screenRequest('Bearer a', 'draw something else', opts);
  await screenRequest('Bearer b', 'draw the Krebs cycle', opts);
  assert.equal(calls, 3);
  clock += 6 * 60 * 1000;
  await screenRequest('Bearer a', 'draw the Krebs cycle', opts);
  assert.equal(calls, 4);
});

test('a crisis answer is never remembered', async () => {
  clearScreenCache();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, json: async () => ({ crisis: true, reply: 'Call 988' }) }; };
  await screenRequest('Bearer a', 'x', { fetchImpl, env });
  await screenRequest('Bearer a', 'x', { fetchImpl, env });
  assert.equal(calls, 2);
});
