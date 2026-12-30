import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EXPLAIN_FORMATS, explainFormat } from '../lib/explainFormats.mjs';

const source = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('every previously stored value keeps its meaning in the single setting', () => {
  const carried = { visual: 'Diagrams', aural: 'Listen and talk', read_write: 'Written steps', kinesthetic: 'Practice by doing', multimodal: 'A mix' };
  for (const [stored, label] of Object.entries(carried)) assert.equal(explainFormat(stored).label, label);
  assert.equal(EXPLAIN_FORMATS.length, Object.keys(carried).length + 1);
});

test('no value, or one no build knows, reads as No preference', () => {
  for (const stored of [null, undefined, '', 'standard', 'VISUAL', 7, {}]) assert.equal(explainFormat(stored).id, null);
});

test('the choices make no learning-styles claim, and the settings page has one setting', async () => {
  for (const format of EXPLAIN_FORMATS) assert.doesNotMatch(`${format.label} ${format.hint}`, /style|learner|you learn/i);
  const [settings, card] = await Promise.all([source('pages/settings.js'), source('components/ExplanationPreference.js')]);
  assert.doesNotMatch(settings, /Explain things to me|useLearningStyle/);
  assert.match(card, /EXPLAIN_FORMATS\.map/);
  assert.equal(card.match(/c-section-title/g).length, 1);
});
