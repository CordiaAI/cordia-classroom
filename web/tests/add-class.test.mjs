import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { SCHOOL_HINT, SCHOOL_REQUIRED_FOR_CODE, addClassState, exactSchool, prefillSchool, SCHOOL_CACHE_KEY } from '../lib/addClass.mjs';

const source = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('Add stays off with nothing entered, and is on for a code with a school', () => {
  assert.equal(addClassState({}).canSubmit, false);
  assert.equal(addClassState({ code: '  ', hasSchool: true }).canSubmit, false);
  assert.deepEqual(addClassState({ code: 'MGT 300', hasSchool: true }), { canSubmit: true, hint: '' });
});

test('a code without a school says what is missing inline while the API needs a school', () => {
  assert.equal(SCHOOL_REQUIRED_FOR_CODE, true);
  const state = addClassState({ code: 'MGT 300', hasSchool: false });
  assert.equal(state.canSubmit, false);
  assert.equal(state.hint, SCHOOL_HINT);
  assert.equal(SCHOOL_HINT, 'Choose a school to add this class');
  assert.equal(addClassState({ code: '', hasSchool: false }).hint, '');
});

test('the Library form: a name alone is enough; a code still needs its school; busy blocks', () => {
  assert.equal(addClassState({ withName: true, name: 'Biology' }).canSubmit, true);
  assert.equal(addClassState({ name: 'Biology' }).canSubmit, false);
  assert.equal(addClassState({ withName: true, name: 'Biology', code: 'BIO 101' }).canSubmit, false);
  assert.equal(addClassState({ withName: true, code: 'BIO 101', hasSchool: true, busy: true }).canSubmit, false);
});

test('the form uses the standard field label and shows the hint', async () => {
  const js = await source('components/AddClass.js');
  assert.ok(!js.includes('cls-label') && !js.includes('c-section-title'), 'labels are plain c-field spans');
  assert.ok(!/School\{withName/.test(js), 'School is not labeled optional');
  assert.ok(js.includes('cls-hint') && js.includes('addClassState'));
  assert.match(js, /minmax\(0, 320px\) minmax\(0, 200px\) auto/);
});

// Jude: keep the school required; prefill it from the profile (users' university) so a typed code is enough.
test('profile school prefilled + a code -> Add on; no school on file -> Add off with the hint; editing is respected', () => {
  const profileSchool = 'State University';
  assert.deepEqual(addClassState({ code: 'MGT 300', hasSchool: Boolean(profileSchool) }), { canSubmit: true, hint: '' });
  const none = addClassState({ code: 'MGT 300', hasSchool: Boolean(''.trim()) });
  assert.deepEqual(none, { canSubmit: false, hint: 'Choose a school to add this class' });
  // the student clears the prefilled school: Add goes off again; types another: on again
  assert.equal(addClassState({ code: 'MGT 300', hasSchool: Boolean('  '.trim()) }).canSubmit, false);
  assert.equal(addClassState({ code: 'MGT 300', hasSchool: Boolean('Other College') }).canSubmit, true);
});

test('a profile school that names a known school exactly picks it; anything else stays free text', () => {
  const known = [{ id: 's1', name: 'State University' }, { id: 's2', name: 'State University Online' }];
  assert.equal(exactSchool(known, ' state  university ')?.id, 's1');
  assert.equal(exactSchool(known, 'State Univ'), null);
  assert.equal(exactSchool(known, ''), null);
});

test('AddClass prefills from the profile once, never over what the student typed, and uses the control edge', async () => {
  const js = await source('components/AddClass.js');
  assert.match(js, /loadMyProfile\(\)/);
  assert.match(js, /touched: schoolTouched\.current/);
  assert.match(js, /border-color: var\(--control-edge\)/);
});

// The school cache is per account; the profile is the source of truth (review M1).
const store = new Map();
globalThis.window = {};
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
let signedIn = 'user-a';
globalThis.__uid = () => signedIn;
const userStoreSource = readFileSync(new URL('../lib/userStore.js', import.meta.url), 'utf8')
  .replace("import { getUserId } from './api';", 'const getUserId = () => globalThis.__uid();')
  .replace("from './retainMisses.mjs'", `from '${new URL('../lib/retainMisses.mjs', import.meta.url).href}'`)
  .replace("import { saveRetainMissesToServer } from './serverCopies';", 'const saveRetainMissesToServer = () => {};');
const { readUserValue, writeUserValue } = await import('data:text/javascript,' + encodeURIComponent(userStoreSource).replace(/'/g, '%27'));

test('an account switch never prefills the other account\'s school', () => {
  signedIn = 'user-a';
  writeUserValue(SCHOOL_CACHE_KEY, 'School of A');
  signedIn = 'user-b';
  assert.equal(readUserValue(SCHOOL_CACHE_KEY, ''), '');
  assert.equal(prefillSchool({ cached: readUserValue(SCHOOL_CACHE_KEY, '') }), '');
  signedIn = 'user-a';
  assert.equal(readUserValue(SCHOOL_CACHE_KEY, ''), 'School of A');
});

test('the profile wins over a stale cache; typing wins over a late profile; the cache shows until the profile answers', () => {
  assert.equal(prefillSchool({ cached: 'Old School', profile: 'New School' }), 'New School');
  assert.equal(prefillSchool({ cached: 'Old School' }), 'Old School');
  assert.equal(prefillSchool({ current: 'My typing', touched: true, profile: 'New School', cached: 'Old' }), 'My typing');
  assert.equal(prefillSchool({ current: '', touched: true, profile: 'New School' }), '', 'a cleared field stays cleared');
});

test('AddClass reads only the per-account cache; sign-out drops the old shared key; the hint is a status', async () => {
  const js = await source('components/AddClass.js');
  assert.ok(!js.includes('localStorage'), 'no unkeyed localStorage in AddClass');
  assert.match(js, /readUserValue\(SCHOOL_CACHE_KEY/);
  assert.match(js, /role="status"/);
  assert.match(js, /aria-describedby=\{form\.hint && !error/);
  assert.match(await source('lib/api.js'), /export function clearAuth\(\) \{[\s\S]*localStorage\.removeItem\('cordiaSchool'\)[\s\S]*notifyAuthChanged/);
});
