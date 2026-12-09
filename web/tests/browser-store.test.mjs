// TU4a round 5 (Jude's privacy fix): everything of a student's kept in the browser is keyed to the signed-in account,
// cleared on sign-out and ignored when the account changes (lib/browserStore.mjs); theme and look stay per device.
// Also: the kept chat (lib/tutorKept.mjs), the cursor's once-per-account first-run line (lib/firstRun.mjs) and L-1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

class FakeStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
  dump() { return [...this.map.entries()]; }
}
globalThis.localStorage = new FakeStorage();
globalThis.sessionStorage = new FakeStorage();
const fresh = () => { localStorage.clear(); sessionStorage.clear(); };

const store = await import('../lib/browserStore.mjs');
const { STORE_KEYS, RAW_WRITERS, studentSet, deviceSet, authSet, storeGet, clearStudentData, ensureOwner, dropOwner, onStudentReset, declaration } = store;
const kept = await import('../lib/tutorKept.mjs');
const { firstRunDue, idHash } = await import('../lib/firstRun.mjs');

const web = join(fileURLToPath(import.meta.url), '..', '..');
const files = dir => readdirSync(dir).flatMap(name => {
  const full = join(dir, name);
  return statSync(full).isDirectory() ? files(full) : /\.(m?js|jsx)$/.test(name) ? [full] : [];
});
const SOURCES = ['lib', 'components', 'pages'].flatMap(dir => files(join(web, dir))).map(file => ({ file: relative(web, file), text: readFileSync(file, 'utf8') }));

// ---- The guard (required, Jude: "Keep the guard test that fails when new code saves to the browser without declaring
// the key as student data or device look.") ----
test('guard: nothing in web/ writes to the browser except through lib/browserStore.mjs (or a declared raw writer)', () => {
  const RAW = /\b(?:localStorage|sessionStorage|storage|window\.localStorage|window\.sessionStorage)\.setItem\s*\(|\bindexedDB\.open\s*\(|\bcaches\.open\s*\(|document\.cookie\s*=/;
  const offenders = [];
  for (const { file, text } of SOURCES) {
    if (file === 'lib/browserStore.mjs' || RAW_WRITERS[file]) continue;
    text.split('\n').forEach((line, index) => { if (RAW.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim()}`); });
  }
  assert.deepEqual(offenders, [], 'Save through studentSet / deviceSet / authSet and declare the key in STORE_KEYS');
  for (const [file, keys] of Object.entries(RAW_WRITERS)) {
    for (const key of keys) assert.ok(declaration(key), `${file} writes ${key}: declared`);
  }
});

test('guard: every key a file saves under is declared, with the kind it is saved as', () => {
  const CALL = /\b(studentSet|deviceSet|authSet|storeSet)\(\s*'(local|session)'\s*,\s*([^,]+),/g;
  const constants = text => Object.fromEntries([...text.matchAll(/const (\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
  const problems = [];
  let calls = 0;
  for (const { file, text } of SOURCES) {
    const named = constants(text);
    for (const [, fn, area, arg] of text.matchAll(CALL)) {
      calls += 1;
      const raw = arg.trim();
      let key = null;
      if (/^'[^']*'$/.test(raw)) key = raw.slice(1, -1);
      else if (/^`[^`$]*\$\{/.test(raw)) key = raw.slice(1).split('${')[0];
      else if (named[raw]) key = named[raw];
      if (key === null) continue; // a computed key (a helper's result): its helper's prefix is checked where it is built
      const entry = declaration(key);
      if (!entry) { problems.push(`${file}: ${fn} '${key}' is not declared`); continue; }
      const kind = { studentSet: 'student', deviceSet: 'device', authSet: 'auth' }[fn];
      if (kind && entry.kind !== kind) problems.push(`${file}: '${key}' is declared ${entry.kind} but saved with ${fn}`);
      if (entry.area !== 'both' && entry.area !== area) problems.push(`${file}: '${key}' is declared ${entry.area} but saved in ${area}`);
    }
  }
  // lib/userStore.js saves `${name}:${userId}` through studentSet: every name handed to it is declared too.
  for (const { file, text } of SOURCES) {
    if (file === 'lib/userStore.js') continue; // the helper itself: writeUserValue(name, value) is its definition
    const named = constants(text);
    for (const [, arg] of text.matchAll(/writeUserValue\(\s*([^,]+),/g)) {
      const raw = arg.trim();
      const key = /^'[^']*'$/.test(raw) ? raw.slice(1, -1) : named[raw] || (/^\w+\(/.test(raw) ? named[`${raw.split('(')[0]}`] : null);
      calls += 1;
      if (key === null || key === undefined) {
        // A helper such as localKey(guideId): read its template's prefix.
        const helper = text.match(new RegExp(`const ${raw.split('(')[0]} = \\w+ => \`([\\w]+):`));
        if (!helper) { problems.push(`${file}: writeUserValue(${raw}) could not be resolved`); continue; }
        if (!declaration(helper[1])) problems.push(`${file}: writeUserValue '${helper[1]}' is not declared`);
        continue;
      }
      if (declaration(key)?.kind !== 'student') problems.push(`${file}: writeUserValue '${key}' is not declared as student data`);
    }
  }
  assert.ok(calls > 40, `the scan found the store's calls (${calls})`);
  assert.deepEqual(problems, []);
});

test('an undeclared key, or a student key saved as device look, is refused', () => {
  fresh();
  const error = console.error; console.error = () => {};
  try {
    assert.equal(studentSet('local', 'somethingNew', 'x'), false);
    assert.equal(deviceSet('local', 'cordiaTutorKept', 'x'), false);
    assert.equal(localStorage.length, 0);
  } finally { console.error = error; }
});

// ---- Unit tests per key ----
const A = '11111111-aaaa-4aaa-8aaa-111111111111';
const B = '22222222-bbbb-4bbb-8bbb-222222222222';
const sample = (entry, user) => (entry.name === 'cordiaPage' ? `cordiaPage:${user}:home` : entry.name.includes('cordiaCalendarNotified') ? `${entry.name}:${user}:x:day` : `${entry.name}:${user}`);

for (const entry of STORE_KEYS.filter(item => item.area !== 'idb')) {
  test(`${entry.name} (${entry.kind}, ${entry.area}): ${entry.kind === 'student' ? 'cleared on sign-out and on another account' : 'kept on sign-out'}`, () => {
    fresh();
    const areas = entry.area === 'both' ? ['local', 'session'] : [entry.area];
    for (const area of areas) {
      const plain = entry.name;
      const keyed = sample(entry, A);
      const set = { student: studentSet, device: deviceSet, auth: authSet }[entry.kind];
      assert.equal(set(area, plain, 'value of A'), true);
      assert.equal(set(area, keyed, 'value of A'), true);
    }
    clearStudentData();
    for (const area of areas) {
      const left = (area === 'local' ? localStorage : sessionStorage).dump().map(([key]) => key);
      if (entry.kind === 'student') assert.deepEqual(left, [], `${entry.name} is gone after sign-out`);
      else assert.equal(left.length, 2, `${entry.name} stays (${entry.kind})`);
    }
  });
}

test('the IndexedDB lecture store is declared, and left alone on purpose (an unsent recording)', () => {
  const entry = declaration('cordia-lectures');
  assert.equal(entry.area, 'idb');
  assert.match(entry.what, /NOT cleared on sign-out/);
});

// ---- Accounts ----
test('another account signing in on the same tab: everything of the first account is removed before anything reads', () => {
  fresh();
  let resets = 0;
  const off = onStudentReset(() => { resets += 1; });
  ensureOwner(A);
  studentSet('session', 'cordiaTutorKept', JSON.stringify({ user: A, at: Date.now(), draft: 'my essay on Hamlet' }));
  studentSet('session', `cordiaPage:${A}:chats`, JSON.stringify([{ title: 'Hamlet notes' }]));
  studentSet('local', `cordiaLastGuide:${A}`, JSON.stringify({ id: 'g-A', title: 'Biology 101' }));
  studentSet('local', `cordiaProgress:${A}`, JSON.stringify({ used: ['agent-cursor'] }));
  studentSet('local', 'cordiaTutorMode', 'practice');
  deviceSet('local', 'cordiaSide', 'collapsed');
  // No sign-out: B's sign-in alone (a crash, a cleared token) must still drop A's.
  ensureOwner(B);
  const dump = JSON.stringify([...localStorage.dump(), ...sessionStorage.dump()]);
  for (const trace of [A, 'Hamlet', 'Biology', 'g-A', 'practice']) assert.equal(dump.includes(trace), false, `${trace} is gone`);
  assert.equal(storeGet('local', 'cordiaSide'), 'collapsed', 'device look stays');
  assert.ok(resets >= 1, 'in-memory stores were reset');
  off();
});

test('sign-out (clearAuth) clears both areas and the owner; A signing in again finds nothing of before', () => {
  fresh();
  ensureOwner(A);
  studentSet('local', `cordiaLastGuide:${A}`, '{"id":"g-A"}');
  studentSet('session', 'cordiaTutorKept', JSON.stringify({ user: A, at: Date.now(), draft: 'x' }));
  clearStudentData(); dropOwner();
  ensureOwner(A);
  assert.equal(storeGet('local', `cordiaLastGuide:${A}`), null);
  assert.equal(storeGet('session', 'cordiaTutorKept'), null);
});

test('a browser with data from before round 5 (no owner): only keys naming the account signed in are kept', () => {
  fresh();
  studentSet('local', `cordiaLastGuide:${A}`, '{"id":"g-A"}');
  studentSet('local', `cordiaLastGuide:${B}`, '{"id":"g-B"}');
  studentSet('local', 'cordiaSchool', 'Someone else\'s school');
  studentSet('session', 'cordiaTutorKeep', '1');
  ensureOwner(B);
  assert.equal(storeGet('local', `cordiaLastGuide:${B}`), '{"id":"g-B"}');
  assert.equal(storeGet('local', `cordiaLastGuide:${A}`), null);
  assert.equal(storeGet('local', 'cordiaSchool'), null);
  assert.equal(storeGet('session', 'cordiaTutorKeep'), null);
});

test('lib/api.js: clearAuth clears student data, sign-in claims the browser, another tab\'s sign-out is heard', () => {
  const api = readFileSync(join(web, 'lib/api.js'), 'utf8');
  const clearAuth = api.slice(api.indexOf('export function clearAuth'), api.indexOf('\n}\n', api.indexOf('export function clearAuth')));
  assert.match(clearAuth, /clearStudentData\(\);\n\s*dropOwner\(\);/);
  assert.match(api, /ensureOwner\(identity\.userId \|\| getUserId\(\)\);/);
  // An expired token signs out through clearAuth.
  assert.match(api, /clearAuth\(\);[\s\S]{0,200}location/);
  assert.match(api, /export function watchOtherTabs\(\)/);
  assert.match(api, /event\.key === 'authToken' && !event\.newValue/);
  assert.match(readFileSync(join(web, 'pages/_app.js'), 'utf8'), /useEffect\(\(\) => watchOtherTabs\(\), \[\]\);/);
});

test('every in-memory store that holds a student\'s data resets with sign-out', () => {
  for (const file of ['lib/progress.js', 'lib/pageCache.js', 'lib/tutorChats.js', 'lib/guideJobs.js', 'lib/social.js', 'lib/folders.js', 'lib/canvas.js', 'lib/classReadiness.js', 'lib/practiceUpload.js', 'lib/agentCursor.js']) {
    assert.match(readFileSync(join(web, file), 'utf8'), /onStudentReset\(/, `${file} resets`);
  }
});

// ---- The kept chat ----
test('kept chat: this account\'s, within the hour, read once; another account\'s or an old one is dropped unread', () => {
  fresh();
  const now = 1_000_000;
  kept.keepTutorChat(A, 'half a question', now);
  assert.deepEqual(kept.takeKeptTutorChat(A, now + 1000), { draft: 'half a question' });
  assert.equal(kept.takeKeptTutorChat(A, now + 2000), null, 'read once');
  kept.keepTutorChat(A, 'A only', now);
  assert.equal(kept.takeKeptTutorChat(B, now + 1000), null);
  assert.equal(sessionStorage.length, 0, 'and removed');
  kept.keepTutorChat(A, 'stale', now);
  assert.equal(kept.takeKeptTutorChat(A, now + kept.KEPT_MAX_AGE_MS + 1), null);
  assert.equal(kept.KEPT_MAX_AGE_MS, 60 * 60 * 1000);
});

// ---- The first-run line: once per account, ever ----
function account({ used = [], answers = true } = {}) {
  const server = { used: [...used] };
  return {
    server,
    session({ device, user = A, writeFails = false } = {}) {
      let read = false;
      let local = null;
      const deps = {
        userId: () => user,
        seenOnDevice: id => device.has(idHash(id)),
        markSeenOnDevice: id => device.add(idHash(id)),
        load: () => { if (answers) { read = true; local = { used: [...server.used] }; } },
        read: () => read,
        used: () => local.used,
        markUsed: () => { local.used.push('agent-cursor'); if (!writeFails) server.used.push('agent-cursor'); },
        sleep: async () => { clock += 50; },
        now: () => clock,
      };
      let clock = 0;
      return () => firstRunDue(deps, { wait: 1500 });
    },
  };
}

test('first-run line: the first walk shows it; a second reply in the same session does not', async () => {
  const acct = account();
  const walk = acct.session({ device: new Set() });
  assert.equal(await walk(), true);
  assert.equal(await walk(), false);
  assert.deepEqual(acct.server.used, ['agent-cursor'], 'written to the account the first time it shows');
});

test('first-run line: a second session, and a second device with the account flag set, do not show it', async () => {
  const acct = account();
  const laptop = new Set();
  assert.equal(await acct.session({ device: laptop })(), true);
  assert.equal(await acct.session({ device: laptop })(), false, 'second session');
  const phone = new Set();
  assert.equal(await acct.session({ device: phone })(), false, 'second device');
  assert.equal(phone.has(idHash(A)), true, 'and the device remembers it without asking again');
});

test('first-run line: a failed account write still shows it at most once on this device', async () => {
  const acct = account();
  const device = new Set();
  assert.equal(await acct.session({ device, writeFails: true })(), true);
  assert.deepEqual(acct.server.used, [], 'the account write failed');
  assert.equal(await acct.session({ device, writeFails: true })(), false, 'the device flag holds');
  assert.equal([...device].some(value => value.includes(A)), false, 'no account id is kept on the device');
});

test('first-run line: an account that has not answered yet does not get it (no risk of a repeat)', async () => {
  const acct = account({ answers: false });
  assert.equal(await acct.session({ device: new Set() })(), false);
});

test('first-run line: the line belongs to its own reply (the cause of "under every reply")', () => {
  const messages = readFileSync(join(web, 'components/TutorMessages.js'), 'utf8');
  assert.match(messages, /noteBelongsHere\(cursor\.note, messages\)/);
  assert.doesNotMatch(messages, /\{cursor\.note && messages\.at\(-1\)\?\.role !== 'user' &&/);
  const cursor = readFileSync(join(web, 'lib/agentCursor.js'), 'utf8');
  assert.match(cursor, /first = await firstRunDue\(\)/);
  assert.doesNotMatch(cursor, /const first = !\(getProgress\(\)\.used/);
});

// ---- L-1 ----
test('L-1: a phone soft keyboard\'s Return is not the keyboard (the last pointer was a touch)', async () => {
  const source = readFileSync(join(web, 'lib/agentCursor.js'), 'utf8');
  const fn = source.match(/export const keyMeansKeyboard = (pointerType => [^;]+);/);
  assert.ok(fn);
  const keyMeansKeyboard = eval(fn[1]);
  assert.equal(keyMeansKeyboard('touch'), false);
  assert.equal(keyMeansKeyboard('mouse'), true);
  assert.equal(keyMeansKeyboard(''), true);
  assert.match(source, /lastInputKey = keyMeansKeyboard\(lastPointerType\)/);
});
