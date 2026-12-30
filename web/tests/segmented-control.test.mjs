// Feedback 14: every tab bar and segmented switch is the shared SegmentedControl with a sliding pill.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';

const web = new URL('..', import.meta.url).pathname;

test('no hand-built c-seg containers are left', () => {
  const hits = execSync(`grep -rlnE 'className=("|\\{.)c-seg[ "]' components pages --include=*.js || true`, { cwd: web }).toString().trim();
  assert.equal(hits, '');
});

test('the control has one pill of glass, moved by its springs, and handles keys', async () => {
  const source = await readFile(new URL('../components/SegmentedControl.js', import.meta.url), 'utf8');
  const tokens = await readFile(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  assert.match(source, /new TabsMotion\(ref\.current, pill\.current\)/);
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) assert.match(source, new RegExp(key));
  assert.match(source, /tabs: 'tablist', radio: 'radiogroup'/);
  // DESIGN-SPEC 6.1: a change made from the keyboard has no travel.
  assert.match(source, /keyed\.current\) moving\.place\(at\);/);
  assert.match(tokens, /--lg-inner-stroke:/);
});
