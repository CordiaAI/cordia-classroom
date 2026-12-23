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
const { STORE_KEYS, RAW_WRITERS, studentSet, deviceSet, authSet, accountSet, userSet, storeGet, clearStudentData, ensureOwner, dropOwner, onStudentReset, declaration } = store;
const kept = await import('../lib/tutorKept.mjs');
const { firstRunDue, idHash } = await import('../lib/firstRun.mjs');

const web = join(fileURLToPath(import.meta.url), '..', '..');
const files = dir => readdirSync(dir).flatMap(name => {
  const full = join(dir, name);
  return statSync(full).isDirectory() ? files(full) : /\.(m?js|jsx)$/.test(name) ? [full] : [];
});
// Every source directory of the web app, its root config files, and the Chrome extension (re-review 5, L-1).
const SOURCE_DIRS = ['lib', 'components', 'pages', 'scripts', 'public', 'styles', 'content', '../extension'];
const SOURCE_FILES = ['proxy.js', 'next.config.js'];
const SOURCES = [...SOURCE_DIRS.flatMap(dir => files(join(web, dir))), ...SOURCE_FILES.map(file => join(web, file))]
  .map(file => ({ file: relative(web, file), text: readFileSync(file, 'utf8') }));

// What counts as a raw write to the browser: any setItem (an alias, optional chaining, brackets, a line break before
// it), any indexedDB (window.indexedDB, an alias, .open), a property or bracket write on a storage object or on an
// alias of one, Object.assign / Reflect.set on storage, document.cookie (dot or bracket), cookieStore, caches.
const STORAGE = String.raw`(?:(?:window|globalThis|self)\s*(?:\?\.|\.)\s*)?(?:localStorage|sessionStorage)`;
function rawWrites(text) {
  const found = [];
  const at = index => text.slice(0, index).split('\n').length;
  const add = (regex, why) => { for (const match of text.matchAll(regex)) found.push({ line: at(match.index), why, text: match[0].trim().slice(0, 80) }); };
  add(/\bsetItem\b/g, 'setItem');
  add(/\bindexedDB\b/g, 'indexedDB');
  add(new RegExp(`${STORAGE}\\s*(?:\\?\\.)?\\s*(?:\\[[^\\]]*\\]|\\.\\s*(?!getItem\\b|removeItem\\b|key\\b|length\\b|clear\\b)\\w+)\\s*=(?!=)`, 'g'), 'storage property write');
  add(new RegExp(`(?:Object\\.assign|Reflect\\.set|Object\\.defineProperty)\\s*\\(\\s*${STORAGE}`, 'g'), 'storage assign');
  add(/document\s*(?:\?\.|\.)\s*cookie\s*=(?!=)|document\s*\[\s*['"`]cookie['"`]\s*\]\s*=(?!=)|\bcookieStore\b/g, 'cookie');
  add(/\bcaches\s*(?:\?\.|\.|\[)/g, 'caches');
  // An alias of a storage object (const s = localStorage; var ls=window.localStorage): any property or bracket write on it.
  for (const alias of text.matchAll(new RegExp(`(?:\\b(?:const|let|var)\\s+|,\\s*)(\\w+)\\s*=\\s*${STORAGE}\\b(?!\\s*(?:\\.|\\?\\.|\\[))`, 'g'))) {
    add(new RegExp(`\\b${alias[1]}\\s*(?:\\?\\.)?\\s*(?:\\[[^\\]]*\\]|\\.\\s*(?!getItem\\b|removeItem\\b|key\\b|length\\b|clear\\b)\\w+)\\s*=(?!=)`, 'g'), `write through alias ${alias[1]}`);
  }
  return found;
}

// ---- The guard (required, Jude: "Keep the guard test that fails when new code saves to the browser without declaring
// the key as student data or device look.") ----
test('guard: nothing in web/ writes to the browser except through lib/browserStore.mjs (or a declared raw writer)', () => {
  const offenders = [];
  assert.ok(SOURCES.some(({ file }) => file === '../extension/asai-bridge.js'), 'the extension is scanned');
  assert.ok(SOURCES.length > 300, `every web source file is scanned (${SOURCES.length})`);
  for (const { file, text } of SOURCES) {
    if (file === 'lib/browserStore.mjs' || RAW_WRITERS[file]) continue;
    for (const hit of rawWrites(text)) offenders.push(`${file}:${hit.line}: ${hit.why}: ${hit.text}`);
  }
  assert.deepEqual(offenders, [], 'Save through studentSet / deviceSet / authSet and declare the key in STORE_KEYS');
  for (const [file, keys] of Object.entries(RAW_WRITERS)) {
    for (const key of keys) assert.ok(declaration(key), `${file} writes ${key}: declared`);
  }
});

test('guard (L-1): the scan catches every way round it the review found, and still passes plain reads', () => {
  const caught = [
    'const ls = window.localStorage;\nls.setItem("x", 1);',
    'storage?.setItem("x", 1);',
    "localStorage['x'] = 1;",
    "localStorage['setItem']('x', 1);",
    'localStorage\n  .setItem("x", 1);',
    'const db = window.indexedDB; db.open("x");',
    'window.indexedDB.open("x");',
    "document['cookie'] = 'a=1';",
    'document.cookie = "a=1";',
    'localStorage.cordiaThing = "1";',
    'const s = sessionStorage; s["k"] = 1;',
    'var d=document.documentElement,ls=localStorage;ls.x="1";',
    'Object.assign(localStorage, { k: 1 });',
    'caches.open("v1");',
    'cookieStore.set("a", "1");',
  ];
  for (const sample of caught) assert.ok(rawWrites(sample).length > 0, `caught: ${sample}`);
  const fine = [
    'const raw = localStorage.getItem("x");',
    'localStorage.removeItem("x");',
    'if (event.storageArea !== window.localStorage) return;',
    "var d=document.documentElement,ls=localStorage,p=location.pathname; ls.getItem('theme');",
    'const n = localStorage.length;',
    'if (localStorage.getItem("a") === "1") {}',
  ];
  for (const sample of fine) assert.deepEqual(rawWrites(sample), [], `a read is fine: ${sample}`);
});

test('guard: every key a file saves under is declared, with the kind it is saved as', () => {
  const CALL = /\b(studentSet|deviceSet|authSet|accountSet|userSet|storeSet)\(\s*'(local|session)'\s*,\s*([^,]+),/g;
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
      const kind = { studentSet: 'student', deviceSet: 'device', authSet: 'auth', accountSet: 'account' }[fn];
      if (fn === 'userSet' && !['student', 'account'].includes(entry.kind)) problems.push(`${file}: '${key}' is declared ${entry.kind} but saved with userSet`);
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
      if (!['student', 'account'].includes(declaration(key)?.kind)) problems.push(`${file}: writeUserValue '${key}' is not declared as student data or kept per account`);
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
  test(`${entry.name} (${entry.kind}, ${entry.area}): ${entry.kind === 'student' ? 'cleared on sign-out and on another account' : entry.kind === 'account' ? 'kept on sign-out, tied to its account' : 'kept on sign-out'}`, () => {
    fresh();
    const areas = entry.area === 'both' ? ['local', 'session'] : [entry.area];
    const error = console.error; console.error = () => {};
    try {
      for (const area of areas) {
        const plain = entry.name;
        const keyed = sample(entry, A);
        const set = { student: studentSet, device: deviceSet, auth: authSet, account: accountSet }[entry.kind];
        // An account key must name its account: the bare name is refused.
        assert.equal(set(area, plain, 'value of A'), entry.kind !== 'account');
        assert.equal(set(area, keyed, 'value of A'), true);
      }
    } finally { console.error = error; }
    if (entry.kind === 'account') {
      clearStudentData(); dropOwner(); ensureOwner(B);
      const left = localStorage.dump().map(([key]) => key).filter(key => key.startsWith(entry.name));
      assert.deepEqual(left, [sample(entry, A)], `${entry.name}: A's stays, under A's id only, after sign-out and B's sign-in`);
      return;
    }
    clearStudentData();
    for (const area of areas) {
      const left = (area === 'local' ? localStorage : sessionStorage).dump().map(([key]) => key);
      if (entry.kind === 'student') assert.deepEqual(left, [], `${entry.name} is gone after sign-out`);
      else assert.equal(left.length, 2, `${entry.name} stays (${entry.kind})`);
    }
  });
}

test('the IndexedDB lecture store is declared kept per account (Jude round 6: unsent recordings are never deleted)', () => {
  const entry = declaration('cordia-lectures');
  assert.equal(entry.area, 'idb');
  assert.equal(entry.kind, 'account');
  const uploads = readFileSync(join(web, 'lib/lectureUploads.js'), 'utf8');
  assert.match(uploads, /owner: this\.owner/, 'every chunk is saved with its owner');
  assert.match(uploads, /getUserId\(\) !== this\.owner/, 'a chunk is never sent while another account (or nobody) is signed in');
  assert.match(uploads, /item\.owner !== owner/, 'only the owner is shown its recordings');
  assert.doesNotMatch(uploads, /deleteDatabase/, 'never deleted');
});

// ---- Round 6: game bests (Jude: excluded from the one-time clear, tagged to the first account after the deploy) ----
test('game bests: kept through the first sign-in after the deploy and every sign-out; an untagged one goes to the first account', () => {
  fresh();
  // Before round 6: A's bests (tagged by userStore), and one from a much older build with no account in its key.
  localStorage.setItem(`cordiaMatchBest:${A}`, '{"g1":7}');
  localStorage.setItem('blocksBest', '420');
  localStorage.setItem(`cordiaSchool:${A}`, 'A school'); // ordinary student data, for contrast
  ensureOwner(B); // the first sign-in after the deploy, no owner recorded: the one-time clear
  assert.equal(storeGet('local', `cordiaMatchBest:${A}`), '{"g1":7}', 'A\'s best stays, still A\'s only');
  assert.equal(storeGet('local', `blocksBest:${B}`), '420', 'the untagged best is tagged to the first account');
  assert.equal(storeGet('local', 'blocksBest'), null);
  assert.equal(storeGet('local', `cordiaSchool:${A}`), null, 'the one-time clear still clears student data');
  clearStudentData(); dropOwner(); // B signs out
  assert.equal(storeGet('local', `blocksBest:${B}`), '420', 'kept across sign-out');
  localStorage.setItem('blocksBest', '999'); // a stray untagged write after the sort: not given to the next account
  ensureOwner(A);
  assert.equal(storeGet('local', `blocksBest:${A}`), null, 'sorted once only');
  assert.equal(storeGet('local', 'cordiaStoreVersion'), '6');
});

// ---- M-3: keys removed by collecting first ----
class ReorderingStorage extends FakeStorage {
  // A storage that reorders its keys when one is removed (Chromium's sessionStorage does; re-review 5 M-3): here the
  // last key moves to the front. Removing by index while walking then skips a key.
  removeItem(k) {
    if (!this.map.has(k)) return;
    this.map.delete(k);
    const entries = [...this.map.entries()];
    if (entries.length > 1) this.map = new Map([entries[entries.length - 1], ...entries.slice(0, -1)]);
  }
}
test('M-3: clearStudentData removes every student key even when the storage reorders keys on each removal', () => {
  const realLocal = globalThis.localStorage; const realSession = globalThis.sessionStorage;
  globalThis.localStorage = new ReorderingStorage(); globalThis.sessionStorage = new ReorderingStorage();
  try {
    // The review's case (probe-pb4.cjs): A's cached page survived.
    for (const [key, value] of [[`cordiaPage:${A}:home`, 'A page'], ['cordiaTutorKept', '{}'], ['__seeded', '1'], ['cordiaUsernameAsked', '1']]) sessionStorage.setItem(key, value);
    sessionStorage.setItem('cordiaCursorTest', '1'); // a device key last: the walk by index would skip a student key
    for (let i = 0; i < 12; i += 1) localStorage.setItem(`cordiaLastGuide:user${i}`, String(i));
    localStorage.setItem('cordiaSide', 'collapsed');
    clearStudentData();
    assert.deepEqual(sessionStorage.dump().map(([key]) => key).sort(), ['__seeded', 'cordiaCursorTest']);
    assert.deepEqual(localStorage.dump().map(([key]) => key), ['cordiaSide']);
    // And through ensureOwner with no owner (the review's exact setup: no owner marker, B signs in).
    sessionStorage.setItem(`cordiaPage:${A}:home`, 'A page'); sessionStorage.setItem('cordiaTutorKept', '{}'); sessionStorage.setItem('cordiaUsernameAsked', '1');
    ensureOwner(B);
    assert.equal(sessionStorage.getItem(`cordiaPage:${A}:home`), null);
  } finally { globalThis.localStorage = realLocal; globalThis.sessionStorage = realSession; }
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
  for (const file of ['lib/progress.js', 'lib/pageCache.js', 'lib/tutorChats.js', 'lib/guideJobs.js', 'lib/social.js', 'lib/folders.js', 'lib/canvas.js', 'lib/classReadiness.js', 'lib/practiceUpload.js', 'lib/agentCursor.js',
    // Round 6: M-2 and L-4.
    'components/SearchModal.js', 'lib/whatsNew.js', 'components/NapkinVisual.js', 'components/RetainCards.js', 'lib/guideActions.js', 'lib/learningEvents.js']) {
    assert.match(readFileSync(join(web, file), 'utf8'), /onStudentReset\(/, `${file} resets`);
  }
});

// ---- The kept chat ----
test('kept chat: this account\'s, within the hour, read once; another account\'s or an old one is dropped unread', () => {
  fresh();
  const now = 1_000_000;
  kept.keepTutorChat(A, 'half a question', now);
  assert.deepEqual(kept.peekKeptTutorChat(A, now + 1000), { draft: 'half a question' }, 'a look leaves it in place');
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
  assert.match(cursor, /first = await firstRunDue\(\(\) => Boolean\(before\.reason\)\)/);
  assert.doesNotMatch(cursor, /const first = !\(getProgress\(\)\.used/);
});

// ---- L-1 ----
test('L-1: a phone soft keyboard\'s Return is not the keyboard (the last pointer was a touch)', async () => {
  const source = readFileSync(join(web, 'lib/agentCursor.js'), 'utf8');
  const fn = source.match(/export const keyMeansKeyboard = (\(pointerType, event = \{\}, finePointer = false\) => [^;]+);/);
  assert.ok(fn);
  const keyMeansKeyboard = eval(fn[1]);
  assert.equal(keyMeansKeyboard('touch', { key: 'Enter', keyCode: 13 }, false), false, 'a phone (no fine pointer): Return is the soft keyboard');
  assert.equal(keyMeansKeyboard('mouse'), true);
  assert.equal(keyMeansKeyboard(''), true);
  // L-3 (round 6): a touch laptop, tapped then typed on: a real key counts, and resets the touch.
  assert.equal(keyMeansKeyboard('touch', { key: 'Enter', keyCode: 13 }, true), true, 'a touch laptop: a real key is the keyboard');
  assert.equal(keyMeansKeyboard('touch', { key: 'Unidentified', keyCode: 229 }, true), false, 'a soft keyboard composing on a touch laptop is not');
  assert.equal(keyMeansKeyboard('touch', { key: 'a', isComposing: true }, true), false);
  assert.match(source, /lastInputKey = keyMeansKeyboard\(lastPointerType, event, hasFinePointer\(\)\);\n\s*if \(lastInputKey\) lastPointerType = '';/);
});
