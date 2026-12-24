// ⌘K finds the app's own places and features, and only the ones that are switched on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { featureRows } from '../lib/appFeatures.mjs';

const titles = (query, flags) => featureRows(query, flags).map(row => row.title);

test('timer and focus lead to Progress, which charts the focus minutes', () => {
  assert.ok(titles('timer').includes('Progress'));
  assert.ok(titles('focus').includes('Progress'));
});

test('pages and settings tabs are found by name and by synonym', () => {
  assert.deepEqual(titles('calendar'), ['Calendar']);
  assert.ok(titles('deadlines').includes('Calendar'));
  assert.ok(titles('rec').includes('Record lecture'));
  assert.ok(titles('microphone').includes('Record lecture'));
  assert.ok(titles('privacy').includes('Settings: Profile and privacy'));
  assert.ok(titles('first name').includes('Settings: Profile and privacy'));
  assert.ok(titles('billing').includes('Settings: Plan & billing'));
  assert.ok(titles('canvas').includes('Settings: Connectors'));
  assert.equal(featureRows('progress')[0].href, '/progress');
});

test('Record lecture opens the recorder instead of a page', () => {
  const row = featureRows('record lecture')[0];
  assert.equal(row.record, true);
  assert.equal(row.href, undefined);
});

test('a feature that is switched off is not listed', () => {
  assert.deepEqual(titles('classrooms'), []);
  assert.deepEqual(titles('classrooms', { classrooms: true }), ['Classrooms']);
});

test('one letter, or words that match nothing, list nothing', () => {
  assert.deepEqual(featureRows('c'), []);
  assert.deepEqual(featureRows('dark matter'), []);
  assert.deepEqual(featureRows('   '), []);
});

test('the palette adds them to its answered rows and opens Record lecture through the New sheet', async () => {
  const source = await readFile(new URL('../components/SearchModal.js', import.meta.url), 'utf8');
  assert.match(source, /featureRows\(q, \{ classrooms: CLASSROOMS_ON, sidebar: shell \}\)/);
  assert.match(source, /if \(result\.sidebar\) \{ openEditSidebar\(\); return; \}/);
  assert.equal(featureRows('edit sidebar', { sidebar: true })[0]?.title, 'Edit sidebar');
  assert.deepEqual(featureRows('edit sidebar'), [], 'only where there is that sidebar');
  assert.match(source, /if \(result\.record\) \{ openNewSheet\('record'\); return; \}/);
});
