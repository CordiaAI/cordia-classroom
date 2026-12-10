// The one-time upload of browser-only Retain misses and study log (lib/serverUpload.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ownedIdsFrom, uploadBrowserCopies } from '../lib/serverUpload.mjs';

const ME = 'me-0000';
const MINE = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHERS = 'bbbbbbbb-0000-4000-8000-000000000002';
const miss = question => ({ question, answer: 'a' });

function setup(overrides = {}) {
  const calls = [];
  const rest = async (path, init) => { calls.push({ path, ...init }); return { ok: true, status: 200, data: null }; };
  const args = {
    rest, userId: ME, ownedIds: [MINE], serverMisses: {}, serverDays: {},
    localMisses: { [MINE]: [miss('Q1')], [OTHERS]: [miss('Q2')] },
    localActivity: { '2026-12-01': { m: 5, c: 2, r: 1, t: 2, g: {} } },
    cutoffDay: '2025-01-01', upsertHeaders: { Prefer: 'x' }, now: () => 'T', ...overrides,
  };
  return { calls, args };
}

test('uploads misses only for guides the API says are the student\'s, all under their own user id', async () => {
  const { calls, args } = setup();
  assert.equal(await uploadBrowserCopies(args), true);
  const misses = calls.find(c => c.path === '/rest/v1/retain_misses');
  assert.deepEqual(misses.body.map(r => [r.user_id, r.guide_id]), [[ME, MINE]]);
  assert.ok(!JSON.stringify(calls).includes(OTHERS), 'another guide id never goes out');
  const days = calls.find(c => c.path === '/rest/v1/study_days');
  assert.deepEqual(days.body.map(r => [r.user_id, r.day]), [[ME, '2026-12-01']]);
  assert.ok(calls.every(c => c.method === 'POST' && c.headers.Prefer === 'x'), 'upserts, so a repeat lands on the same rows');
});

test('never reads study_guides from the browser', async () => {
  const { calls, args } = setup();
  await uploadBrowserCopies(args);
  assert.ok(calls.every(c => !c.path.includes('study_guides')));
  const sync = readFileSync(new URL('../lib/serverSync.js', import.meta.url), 'utf8');
  const upload = readFileSync(new URL('../lib/serverUpload.mjs', import.meta.url), 'utf8');
  assert.ok(!/rest\([^)]*study_guides/.test(sync + upload));
  assert.match(sync, /apiFetch\('\/guides\/ids'/);
});

test('when the API could not say which guides are owned, nothing is written and it reports failure (retries next load)', async () => {
  for (const ownedIds of [null, undefined, 'x']) {
    const { calls, args } = setup({ ownedIds });
    assert.equal(await uploadBrowserCopies(args), false);
    assert.equal(calls.length, 0);
  }
  assert.equal(ownedIdsFrom(null), null);
  assert.equal(ownedIdsFrom({ detail: 'x' }), null);
  assert.deepEqual(ownedIdsFrom({ ids: [MINE, 5, null] }), [MINE]);
});

test('a failed write reports failure so the marker is not set', async () => {
  const { args } = setup({ rest: async () => ({ ok: false, status: 403, data: null }) });
  assert.equal(await uploadBrowserCopies(args), false);
});

test('misses merge with the server copy and old or malformed days are skipped', async () => {
  const { calls, args } = setup({
    serverMisses: { [MINE]: [miss('Server Q')] },
    localActivity: { '2020-01-01': { m: 1 }, 'not-a-day': { m: 1 }, '2026-12-02': { m: 3 } },
  });
  await uploadBrowserCopies(args);
  const row = calls.find(c => c.path === '/rest/v1/retain_misses').body[0];
  assert.equal(row.items.length, 2);
  assert.deepEqual(calls.find(c => c.path === '/rest/v1/study_days').body.map(r => r.day), ['2026-12-02']);
});

test('serverSync sets the once-only marker only after the upload succeeded, under one lock', () => {
  const sync = readFileSync(new URL('../lib/serverSync.js', import.meta.url), 'utf8');
  assert.match(sync, /if \(!\(await uploadOnce\(rest, userId, serverMisses, serverDays\)\)\) return false;\n\s+writeUserValue\(UPLOADED, 1\);/);
  assert.match(sync, /navigator\.locks/);
});

test('serverSync does nothing, and sets no marker, if the signed-in user changed while it waited for the lock', () => {
  const sync = readFileSync(new URL('../lib/serverSync.js', import.meta.url), 'utf8');
  const body = sync.slice(sync.indexOf('withUploadLock(async () => {'));
  assert.match(body, /async \(\) => \{\n[^\n]*\n\s+if \(getUserId\(\) !== userId\) return false;/, 'checked as soon as the lock is held');
  const check = body.indexOf('getUserId() !== userId', body.indexOf('Promise.all'));
  assert.ok(check > 0 && check < body.indexOf('uploadOnce(rest'), 'checked again after the reads, before any write');
  assert.ok(body.indexOf('getUserId() !== userId') < body.indexOf('writeUserValue(UPLOADED'), 'before the marker');
});
