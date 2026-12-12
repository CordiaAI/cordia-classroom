import assert from 'node:assert/strict';
import test from 'node:test';

import { FRESH_MS, cachedRead, clearApiCache, clearsCache, isCacheable } from '../lib/apiCache.mjs';

test('only GETs to read-mostly screens are cached', () => {
  assert.ok(isCacheable('GET', '/guides?fields=summary'));
  assert.ok(isCacheable(undefined, '/folders'));
  assert.ok(isCacheable('GET', '/auth/me'));
  assert.ok(!isCacheable('POST', '/guides'));
  for (const live of ['/study-set-jobs/1', '/tutor/session', '/billing/status', '/canvas/courses/1', '/notifications']) {
    assert.ok(!isCacheable('GET', live), live);
  }
});

test('writes clear the cache, telemetry does not', () => {
  assert.ok(clearsCache('POST', '/guides/abc/move'));
  assert.ok(clearsCache('DELETE', '/folders/1'));
  assert.ok(!clearsCache('POST', '/stats/log-session'));
  assert.ok(!clearsCache('GET', '/guides'));
});

test('a fresh answer is reused, then refetched once stale', async () => {
  clearApiCache();
  let now = 1_000, calls = 0;
  const load = async () => ({ data: { n: ++calls }, ok: true });
  assert.deepEqual(await cachedRead('u /guides', load, () => now), { n: 1 });
  now += FRESH_MS - 1;
  assert.deepEqual(await cachedRead('u /guides', load, () => now), { n: 1 });
  now += 2;
  assert.deepEqual(await cachedRead('u /guides', load, () => now), { n: 2 });
});

test('callers get copies, so one screen editing its data cannot change another\'s', async () => {
  clearApiCache();
  const load = async () => ({ data: { list: [1] }, ok: true });
  const first = await cachedRead('u /folders', load);
  first.list.push(2);
  assert.deepEqual(await cachedRead('u /folders', load), { list: [1] });
});

test('simultaneous reads share one request; failures are not kept', async () => {
  clearApiCache();
  let calls = 0;
  const load = async () => { calls += 1; return { data: null, ok: false }; };
  await Promise.all([cachedRead('u /classes', load), cachedRead('u /classes', load)]);
  assert.equal(calls, 1);
  await cachedRead('u /classes', load);
  assert.equal(calls, 2);
});

test('a read that started before a clear does not refill the cache with old data', async () => {
  clearApiCache();
  let release;
  const slow = () => new Promise(resolve => { release = () => resolve({ data: 'old', ok: true }); });
  const pending = cachedRead('u /guides', slow);
  clearApiCache();
  release();
  assert.equal(await pending, 'old');
  assert.equal(await cachedRead('u /guides', async () => ({ data: 'new', ok: true })), 'new');
});
