// The home's Canvas status (Jude's option 1, H1 #288): the home reads the status the app holds, and makes
// one read only when none is held, through the same shared entry the Canvas reminder uses, so the home and
// the reminder together make at most one /canvas/status request per tab session, whichever asks first.
// The real lib/canvas.js runs here with a fake fetch and a fake clock; a fresh copy of the module is a
// fresh tab (a full reload).
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classFacts, homeHeadlineFor } from '../lib/homeHeadline.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const SOURCE = read('lib/canvas.js')
  .replace("import { apiFetch, getToken, getUserId } from './api';", 'const { apiFetch, getToken, getUserId } = globalThis.__canvasTest;')
  .replace("import { invalidateFolders } from './folders';", 'const { invalidateFolders } = globalThis.__canvasTest;')
  .replace("from './browserStore.mjs'", `from '${new URL('../lib/browserStore.mjs', import.meta.url).href}'`);
assert.ok(SOURCE.includes('globalThis.__canvasTest.') === false && SOURCE.split('globalThis.__canvasTest').length === 3, 'both imports replaced');

const STATUS = { connected: true, status: 'connected', domain: 'school.instructure.com', courses: [{ id: 4, code: 'ENG-220-001', class_id: 'cls-eng' }] };
let tab = 0;
// A new tab: a fresh module, a fresh server, an empty or given sessionStorage.
async function openTab({ fail = false, session = {} } = {}) {
  // fail: true (every read fails), or a number (that many reads fail first). who: the signed-in account and its token.
  const server = { requests: 0, fail };
  const who = { user: 'user-a', token: 'token-1' };
  globalThis.__canvasTest = {
    getToken: () => who.token,
    getUserId: () => who.user,
    invalidateFolders: () => {},
    apiFetch: path => {
      assert.equal(path, '/canvas/status');
      server.requests += 1;
      const failing = server.fail === true || (typeof server.fail === 'number' && server.requests <= server.fail);
      return failing ? Promise.reject(new Error('503')) : Promise.resolve(STATUS);
    },
  };
  const canvas = await import(`data:text/javascript,${encodeURIComponent(SOURCE)}%0A// tab ${(tab += 1)}`);
  // What lib/homeData.js does with it.
  const home = () => Promise.resolve(canvas.heldCanvasStatus()).catch(() => null);
  // components/CanvasReminder.js's effect, as written there (once per session, by sessionStorage).
  const reminder = () => {
    if (session.cordiaCanvasReminder) return Promise.resolve('skipped');
    return canvas.canvasStatus().then(status => { if (status) session.cordiaCanvasReminder = '1'; return status; }).catch(() => 'failed');
  };
  return { canvas, server, home, reminder, session, who };
}

test.beforeEach(() => mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 2, 15) }));
test.afterEach(() => mock.timers.reset());

test('home first, then the reminder: one request, and the reminder still marks its session', async () => {
  const t = await openTab();
  assert.deepEqual(await t.home(), STATUS);
  assert.deepEqual(await t.reminder(), STATUS);
  assert.equal(t.server.requests, 1);
  assert.equal(t.session.cordiaCanvasReminder, '1', 'the reminder\'s once-per-session rule is its own');
});

test('the reminder first, then the home: one request', async () => {
  const t = await openTab();
  await t.reminder();
  assert.deepEqual(await t.home(), STATUS);
  assert.equal(t.server.requests, 1);
});

test('both at the same moment: one request, shared while it is on its way', async () => {
  const t = await openTab();
  const [home, reminder] = await Promise.all([t.home(), t.reminder()]);
  assert.deepEqual([home, reminder], [STATUS, STATUS]);
  assert.equal(t.server.requests, 1);
  const u = await openTab();
  const [first, second] = await Promise.all([u.reminder(), u.home()]);
  assert.deepEqual([first, second], [STATUS, STATUS]);
  assert.equal(u.server.requests, 1);
});

test('leaving the home and coming back, past the 60s cache and much later: no more requests from the home', async () => {
  const t = await openTab();
  await t.home();
  for (const wait of [65_000, 10 * 60_000, 3 * 3600_000]) {
    mock.timers.tick(wait);
    assert.deepEqual(await t.home(), STATUS);
  }
  assert.equal(t.server.requests, 1);
  // Other screens keep main's minute: past it they ask again, and the home then reads that fresher one.
  await t.canvas.canvasStatus();
  assert.equal(t.server.requests, 2, 'canvasStatus() itself is unchanged');
  await t.home();
  assert.equal(t.server.requests, 2);
});

test('after a full reload with nothing held: one request, and the class\'s deadline headline shows again', async () => {
  // The reminder already ran in this tab session (sessionStorage survives the reload), so it asks for nothing.
  const t = await openTab({ session: { cordiaCanvasReminder: '1' } });
  assert.equal(await t.reminder(), 'skipped');
  const status = await t.home();
  assert.equal(t.server.requests, 1);
  const now = new Date(2026, 11, 2, 9, 0);
  const due = new Date(2026, 11, 3, 23, 59).toISOString();
  const folders = [{ id: 'f-eng', name: 'ENG 220: American Literature', class_id: 'cls-eng' }];
  const items = [{ id: 'canvas-5', title: 'Essay 2', type: 'assignment', url: 'https://school.instructure.com/courses/4/assignments/5', due_at: due }];
  const byClass = classFacts({ folders, items, canvas: status, today: '2026-12-02', now });
  const head = homeHeadlineFor({ pick: { id: 'f-eng', name: 'American Literature', code: 'ENG 220' }, info: byClass['f-eng'], now });
  assert.equal(head.kind, 'deadline');
  assert.equal(head.title, 'Essay 2 for ENG 220 is due tomorrow.');
  // With the status unknown (no read held, nothing returned), the plain class line.
  const unknown = homeHeadlineFor({ pick: { id: 'f-eng', name: 'American Literature', code: 'ENG 220' }, info: classFacts({ folders, items, canvas: null, today: '2026-12-02', now })['f-eng'], now });
  assert.equal(unknown.kind, 'class');
});

test('a failed read is not retried by the home in that tab session, and does not break the reminder', async () => {
  const t = await openTab({ fail: true });
  assert.equal(await t.home(), null, 'unknown: the plain class line');
  assert.equal(await t.home(), null);
  mock.timers.tick(65_000);
  assert.equal(await t.home(), null);
  assert.equal(t.server.requests, 1, 'the home asked once');
  // The reminder does as on main: nothing held, so it asks for itself, and marks its session when it gets one.
  t.server.fail = false;
  assert.deepEqual(await t.reminder(), STATUS);
  assert.equal(t.session.cordiaCanvasReminder, '1');
  assert.equal(t.server.requests, 2);
  // Now one is held: the home reads it, with no request.
  assert.deepEqual(await t.home(), STATUS);
  assert.equal(t.server.requests, 2);
});

test('a status cleared on purpose (connect, sync, disconnect) lets the home read once more', async () => {
  const t = await openTab();
  await t.home();
  t.canvas.invalidateCanvasStatus();
  assert.deepEqual(await t.home(), STATUS);
  assert.deepEqual(await t.home(), STATUS);
  assert.equal(t.server.requests, 2);
});

test('the home reads through heldCanvasStatus; canvasStatus() and the reminder are as on main', () => {
  assert.match(read('lib/homeData.js'), /safe\(Promise\.resolve\(heldCanvasStatus\(\)\)\)/);
  assert.doesNotMatch(read('lib/homeData.js'), /canvasStatus\(\)|\/canvas\/status/);
  const canvas = read('lib/canvas.js');
  const own = canvas.slice(canvas.indexOf('export function canvasStatus('), canvas.indexOf('\n}\n', canvas.indexOf('export function canvasStatus(')));
  assert.match(own, /Date\.now\(\) - statusCache\.at < STATUS_TTL_MS\) return statusCache\.promise/);
  assert.match(read('components/CanvasReminder.js'), /if \(seen\) return;\n    canvasStatus\(\)\.then\(status => \{\n      if \(!status\) return;\n      try \{ studentSet\('session', SEEN, '1'\)/);
});

// The short check's two Lows (cards/rook-h1r6): a failed read retried once; a refreshed token read again.
test('the first read fails (503), whoever made it: 1 request in all from the home and the reminder\'s shared read', async () => {
  // The reminder's request is the one in the cache when the home loads; it fails.
  const t = await openTab({ fail: 1 });
  const [home, reminder] = await Promise.all([t.home(), t.reminder()]);
  assert.deepEqual([home, reminder], [null, 'failed']);
  for (const wait of [0, 65_000, 3600_000]) {
    mock.timers.tick(wait);
    assert.equal(await t.home(), null, 'unknown: the plain class line');
  }
  assert.equal(t.server.requests, 1);
  // The home's own first read failing: the same.
  const u = await openTab({ fail: 1 });
  assert.equal(await u.home(), null);
  mock.timers.tick(65_000);
  assert.equal(await u.home(), null);
  assert.equal(u.server.requests, 1);
});

test('every read fails: 1 request from the home in all', async () => {
  const t = await openTab({ fail: true });
  for (let n = 0; n < 4; n += 1) { assert.equal(await t.home(), null); mock.timers.tick(65_000); }
  assert.equal(t.server.requests, 1);
});

test('the same account with a refreshed token: no more reads (1 in all)', async () => {
  const t = await openTab();
  await t.home();
  t.who.token = 'token-2';
  mock.timers.tick(65_000);
  assert.deepEqual(await t.home(), STATUS);
  t.who.token = 'token-3';
  assert.deepEqual(await t.home(), STATUS);
  assert.equal(t.server.requests, 1);
});

test('another account signs in: its own read (+1), and not the first account\'s status', async () => {
  const t = await openTab();
  await t.home();
  t.who.user = 'user-b';
  t.who.token = 'token-b';
  assert.deepEqual(await t.home(), STATUS);
  assert.equal(t.server.requests, 2);
  assert.deepEqual(await t.home(), STATUS);
  assert.equal(t.server.requests, 2);
  // An account whose read failed gets no retry; another account still gets its own read.
  const u = await openTab({ fail: 1 });
  assert.equal(await u.home(), null);
  u.who.user = 'user-b';
  u.who.token = 'token-b';
  assert.deepEqual(await u.home(), STATUS);
  assert.equal(u.server.requests, 2);
});
