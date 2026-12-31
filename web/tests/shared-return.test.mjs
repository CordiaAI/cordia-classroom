// Back to the shared guide or classroom invite after signing in (lib/returnTo.mjs). Made-up ids and tokens only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { forgetShared, keepSharedForEmail, rememberReturnTo, rememberShared, safeReturnTo, safeSharedPath, sweepShared, takeDestination, takeShared } from '../lib/returnTo.mjs';
import { clearStudentData, declaration, ensureOwner } from '../lib/browserStore.mjs';

class FakeStorage {
  map = new Map();
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}
const KEY = 'cordiaSharedReturn';
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 30, 12);
const GUIDE = '/sets/0f0f0f0f-1111-4222-8333-444444444444';
const INVITE = '/join/made-up_token-for-tests-0123456';
const fresh = () => { globalThis.sessionStorage = new FakeStorage(); globalThis.localStorage = new FakeStorage(); };
const newTab = () => { globalThis.sessionStorage = new FakeStorage(); };
const EMAIL = 'test.student@example.com';
const USER = '11111111-2222-4333-8444-555555555555';
// What setToken writes before the return is read.
const signIn = (id = USER, email = EMAIL) => { localStorage.setItem('userId', id); localStorage.setItem('userEmail', email); };
const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const HOSTILE = [
  'https://evil.example/sets/x', `https://evil.example${GUIDE}`, `//evil.example${GUIDE}`, '//evil.example', '/\\evil.example', '\\\\evil.example', 'javascript:alert(1)', 'data:text/html,x',
  `${GUIDE}?next=//evil.example`, `${GUIDE}#x`, `${GUIDE}/`, `${GUIDE}/..`, `${GUIDE}\n`, `${GUIDE}@evil.example`, ` ${GUIDE}`, '/sets/../settings', '/sets/%2e%2e/settings', '/sets/123', '/sets/', '/join/',
  '/join/..%2fsettings', '/join//evil.example', '/join/short', `/join/${'a'.repeat(65)}`, `${INVITE}?x=1`, '/settings', '/billing', `/login?next=${GUIDE}`, '/oauth/consent?authorization_id=a', '', null, undefined, 42, {}, [GUIDE],
];

test('only a shared guide or an invite on this site can be kept', () => {
  assert.equal(safeSharedPath(GUIDE), GUIDE);
  assert.equal(safeSharedPath(INVITE), INVITE);
  assert.equal(safeSharedPath('/join/ABCD2345'), '/join/ABCD2345');
  for (const bad of HOSTILE) {
    fresh();
    assert.equal(rememberShared(bad, NOW), null, String(bad));
    assert.equal(sessionStorage.length, 0, String(bad));
  }
});

test('an address edited in storage is refused on the way out, in either place', () => {
  for (const area of ['sessionStorage', 'localStorage']) {
    for (const bad of HOSTILE) {
      fresh();
      globalThis[area].setItem(KEY, JSON.stringify({ path: bad, until: NOW + 1000 }));
      assert.equal(takeShared(NOW), null, `${area} ${bad}`);
      assert.equal(globalThis[area].length, 0, 'and removed');
    }
    for (const junk of ['nonsense', 'null', '7', '[]', `"${GUIDE}"`, JSON.stringify({ path: GUIDE }), JSON.stringify({ path: GUIDE, until: 'x' }), JSON.stringify({ path: GUIDE, until: NOW + 999 * HOUR })]) {
      fresh();
      globalThis[area].setItem(KEY, junk);
      assert.equal(takeShared(NOW), null, junk);
    }
  }
});

test('a link can never choose the guide or invite: ?next= still refuses both', () => {
  fresh();
  for (const path of [GUIDE, INVITE]) {
    assert.equal(safeReturnTo(path), null);
    assert.equal(rememberReturnTo(path), null);
  }
  assert.equal(takeDestination(), null);
});

test('used once; the latest page wins; a cancelled try keeps it', () => {
  fresh();
  rememberShared(GUIDE, NOW);
  rememberShared(INVITE, NOW);
  // Cancelling or failing at Google takes nothing, so it is still there for the retry.
  assert.equal(takeShared(NOW + HOUR), INVITE);
  assert.equal(takeShared(NOW + HOUR), null);
});

test('24 hours in the tab', () => {
  fresh();
  rememberShared(GUIDE, NOW);
  assert.equal(takeShared(NOW + 24 * HOUR), null);
});

test('an email that opens a new tab: one hour, once, and only when an email was sent', () => {
  fresh();
  rememberShared(GUIDE, NOW);
  assert.equal(localStorage.length, 0, 'the browser-wide copy waits for an email');
  newTab();
  assert.equal(takeShared(NOW), null);

  signIn();
  rememberShared(GUIDE, NOW);
  keepSharedForEmail(EMAIL, NOW);
  newTab();
  sweepShared(NOW + HOUR - 1);
  assert.equal(takeShared(NOW + HOUR - 1), GUIDE);
  assert.equal(localStorage.getItem(KEY), null);

  rememberShared(GUIDE, NOW);
  keepSharedForEmail(EMAIL, NOW);
  newTab();
  sweepShared(NOW + HOUR);
  assert.equal(localStorage.getItem(KEY), null, 'nobody came back: gone after its hour');
  keepSharedForEmail(EMAIL, NOW);
  assert.equal(localStorage.getItem(KEY), null, 'nothing opened, nothing kept');
});

test('it survives the new account claiming the browser, and never a sign-out', () => {
  fresh();
  assert.equal(declaration(KEY).kind, 'auth');
  rememberShared(GUIDE);
  ensureOwner('11111111-1111-4111-8111-111111111111');
  assert.equal(takeShared(), GUIDE);
  rememberShared(GUIDE); keepSharedForEmail(EMAIL);
  clearStudentData(); forgetShared();
  assert.equal(takeShared(), null);
  const api = source('lib/api.js');
  const clearAuth = api.slice(api.indexOf('export function clearAuth'), api.indexOf('\n}\n', api.indexOf('export function clearAuth')));
  assert.match(clearAuth, /forgetShared\(\)/);
  assert.match(api, /if \(signedOut\) \{ dropOwner\(\); forgetShared\(\); \}/, 'a sign-out in another tab too');
  assert.match(api, /if \(asker\.length\) endedAccount = asker;.*\n\s*clearAuth\(\);\n\s*rememberShared\(window\.location\.pathname, Date\.now\(\), endedAccount\)/, 'an expired sign-in keeps the page it was on, for that account');
});

test('a different student signing in next is not sent to the page of the one before', () => {
  const OTHER = ['99999999-2222-4333-8444-555555555555', 'other.student@example.com'];
  const expired = () => { rememberShared(GUIDE, NOW, [USER, EMAIL]); };
  const emailed = () => { rememberShared(INVITE, NOW); keepSharedForEmail(' Test.Student@Example.com ', NOW); };
  for (const [keep, path] of [[expired, GUIDE], [emailed, INVITE]]) {
    fresh(); keep(); signIn();
    assert.equal(takeShared(NOW), path, 'the same student comes back');
    fresh(); keep(); signIn(...OTHER);
    assert.equal(takeShared(NOW), null, 'another student does not');
    assert.equal(sessionStorage.length, 0); assert.equal(localStorage.getItem(KEY), null, 'and it is gone');
  }
  fresh(); emailed(); newTab(); signIn(...OTHER);
  assert.equal(takeShared(NOW), null, 'nor in a new tab');
  fresh(); expired(); emailed();
  for (const area of [sessionStorage, localStorage]) assert.doesNotMatch(area.getItem(KEY), /@|student|1111/i, 'no email or id is kept with it');
});

test('a page that is one student\'s never becomes another\'s', () => {
  const OTHER = ['99999999-2222-4333-8444-555555555555', 'other.student@example.com'];
  const expired = () => rememberShared(GUIDE, NOW, [USER, EMAIL]);
  const emailed = () => { rememberShared(GUIDE, NOW); keepSharedForEmail(EMAIL, NOW); };
  for (const keep of [expired, emailed]) {
    // The next student asks for an email of their own in the same tab.
    fresh(); keep(); keepSharedForEmail(OTHER[1], NOW); signIn(...OTHER);
    assert.equal(takeShared(NOW), null);
    fresh(); keep(); keepSharedForEmail(OTHER[1], NOW); newTab(); signIn(...OTHER);
    assert.equal(takeShared(NOW), null);
    // Back opens the page again, signed out.
    fresh(); keep(); rememberShared(GUIDE, NOW); signIn(...OTHER);
    assert.equal(takeShared(NOW), null);
    // The same student can do all of it and still come back.
    fresh(); keep(); rememberShared(GUIDE, NOW); keepSharedForEmail(EMAIL, NOW); newTab(); signIn();
    assert.equal(takeShared(NOW), GUIDE);
  }
  // Another page opened signed out is a new visit, anyone's.
  fresh(); expired(); rememberShared(INVITE, NOW); signIn(...OTHER);
  assert.equal(takeShared(NOW), INVITE);
  assert.match(source('lib/api.js'), /const asker = getUserId\(\) \?[^\n]*\n  try \{/, 'whose request it is, read before it is sent');
});

test('a page still open when the sign-in ends does not throw away the address just kept', () => {
  for (const file of ['pages/sets/[id].js', 'pages/join/[token].js']) assert.match(source(file), /if \(signedIn\) \{ if \(getToken\(\)\) forgetShared\(\); \}/, file);
});

test('a browser that gave an under-13 answer keeps nothing', () => {
  fresh();
  localStorage.setItem('cordiaAgeBlock', '1');
  assert.equal(rememberShared(GUIDE, NOW), null);
  assert.equal(sessionStorage.length, 0);
  const card = source('components/AuthCard.js');
  assert.equal(card.match(/blockAge\(\);/g).length, card.match(/blockAge\(\); forgetShared\(\);/g).length, 'both age checks drop it');
});

test('the Assistant and a connected app still come first', () => {
  fresh();
  const went = [];
  globalThis.window = { location: { assign: to => went.push(['assign', to]), replace: to => went.push(['replace', to]) } };
  rememberShared(GUIDE);
  rememberReturnTo('/assistant/app');
  takeDestination()();
  assert.equal(takeDestination(), null, 'the guide opened earlier is dropped with it');
  rememberShared(INVITE);
  takeDestination()();
  assert.deepEqual(went, [['assign', '/assistant/app'], ['replace', INVITE]]);
  delete globalThis.window;
});

test('blocked storage: nothing kept, nothing thrown', () => {
  const blocked = { get length() { throw new Error('blocked'); }, getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  globalThis.sessionStorage = blocked; globalThis.localStorage = blocked;
  assert.equal(rememberShared(GUIDE), null);
  keepSharedForEmail(EMAIL); sweepShared(); forgetShared();
  assert.equal(takeDestination(), null);
  fresh();
});

test('the address stays out of attribution, analytics and every link', () => {
  for (const file of ['lib/attribution.mjs', 'lib/analyticsPrivacy.mjs', 'lib/errorReport.js', 'lib/ageCheck.js', 'components/SiteAnalytics.js', 'pages/_app.js']) {
    assert.doesNotMatch(source(file), /cordiaSharedReturn|rememberShared|takeShared|returnTo\.mjs/, file);
  }
  for (const file of ['pages/sets/[id].js', 'pages/join/[token].js', 'components/JoinCard.js']) assert.doesNotMatch(source(file), /[?&]next=/, file);
});

test('the username question waits for the page after a shared guide or invite, and is still asked', () => {
  const claim = source('components/UsernameClaim.js');
  const quiet = claim.slice(claim.indexOf('const QUIET'), claim.indexOf('];', claim.indexOf('const QUIET')));
  for (const page of ['/sets/[id]', '/join/[token]']) assert.ok(quiet.includes(`'${page}'`), page);
  for (const page of ['/home', '/dashboard', '/library', '/classrooms']) assert.ok(!quiet.includes(`'${page}`), page);
  assert.match(claim, /\}, \[router\.pathname\]\);/, 'looked at again on every page');
});
