import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SCHOOL_HINT, SCHOOL_REQUIRED_FOR_CODE, addClassState, exactSchool, schoolOptions } from '../lib/addClass.mjs';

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

test('AddClass uses the control edge', async () => {
  const js = await source('components/AddClass.js');
  assert.match(js, /border-color: var\(--control-edge\)/);
});


// R1e: the prefill resolves on the server to an EXISTING school and never creates one.
test('the pick list: existing matches, then an explicit "Add new school: <name>" only for a name that is not one of them', () => {
  const found = [{ id: 's1', name: 'University of South Alabama' }];
  assert.deepEqual(schoolOptions(found, 'south'), { existing: found, addNew: { label: 'Add new school: south', name: 'south' } });
  assert.equal(schoolOptions(found, 'University of South Alabama').addNew, null, 'an existing name is picked, not re-added');
  assert.equal(schoolOptions([], 'x').addNew, null, 'one letter is not a school');
  assert.deepEqual(schoolOptions([], '  Hogwarts   Online ').addNew, { label: 'Add new school: Hogwarts Online', name: 'Hogwarts Online' });
  assert.equal(schoolOptions([], '').addNew, null);
});

test('a hand-typed school needs the explicit choice; a resolved or picked school sends its id and never a name', async () => {
  // typed text alone is not a school
  assert.equal(addClassState({ code: 'MGT 300', hasSchool: false }).canSubmit, false);
  assert.equal(addClassState({ code: 'MGT 300', hasSchool: true }).canSubmit, true);
  const js = await source('components/AddClass.js');
  assert.match(js, /apiFetch\('\/schools\/resolve-mine'\)/);
  assert.match(js, /setSchool\(\{ id: data\.school\.school_id, name: data\.school\.name \}\)/);
  assert.match(js, /school\?\.id \? \{ school_id: school\.id \} : \{ school_name: newSchool \}/);
  assert.ok(!/school_name: schoolText/.test(js), 'typed text alone is never sent as a school name');
  assert.match(js, /hasSchool: Boolean\(school \|\| newSchool\)/);
  assert.match(js, /chooseNew\(options\.addNew\.name\)/);
  assert.match(js, /!alive \|\| schoolTouched\.current/, 'a late answer never overrides what the student did');
  assert.ok(!js.includes('localStorage') && !js.includes('loadMyProfile'), 'no cached or profile-text prefill');
});

test('sign-out still drops the old shared school key; the hint is a status', async () => {
  const js = await source('components/AddClass.js');
  assert.match(js, /role="status"/);
  assert.match(js, /aria-describedby=\{form\.hint && !error/);
  assert.match(await source('lib/api.js'), /export function clearAuth\(\) \{[\s\S]*localStorage\.removeItem\('cordiaSchool'\)[\s\S]*notifyAuthChanged/);
});
