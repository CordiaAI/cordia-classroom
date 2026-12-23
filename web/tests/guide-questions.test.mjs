// Got it and Explain for every question under the one outline: nothing is dropped, and progress never goes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gotCount, gotIndexes, progressAfter, questionKey, questionTopics } from '../lib/guideQuestions.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const pairs = [
  { question: 'What does a valid contract need?', answer: 'An offer, acceptance and consideration.' },
  { question: 'Who wrote Beloved?', answer: 'Toni Morrison' },
  { question: 'Why did Impressionist painters work outdoors?', answer: 'To capture changing light.' },
];
const notes = '> Overview\n## Contracts\n- A **contract** needs an offer, acceptance and consideration.\n## Painting\n- Impressionist painters worked outdoors to capture changing light.';

test('every question is in exactly one group, under its topic, with the unmatched ones last', () => {
  assert.deepEqual(questionTopics(notes, pairs), [{ topic: 'Contracts', indexes: [0] }, { topic: 'Painting', indexes: [2] }, { topic: '', indexes: [1] }]);
  for (const other of [null, '', 'plain notes', '## Only a heading']) assert.deepEqual(questionTopics(other, pairs).flatMap(group => group.indexes).sort(), [0, 1, 2]);
});

test('marks follow the question, not its place', () => {
  const keys = [questionKey(pairs[2].question)];
  assert.deepEqual([...gotIndexes(keys, pairs)], [2]);
  assert.deepEqual([...gotIndexes(keys, [pairs[2], pairs[0]])], [0]);
  assert.equal(questionKey(' WHO wrote Beloved? '), questionKey('Who wrote Beloved?'));
});

test('saved progress is shown and never lowered', () => {
  assert.equal(gotCount(1, 0.5, 24), 12);
  assert.equal(gotCount(13, 0.5, 24), 13);
  assert.equal(progressAfter(1, 0.5, 24), 0.5);
  assert.equal(progressAfter(13, 0.5, 24), 13 / 24);
});

test('each question has both Got it and Explain, on the guide page', () => {
  assert.match(read('components/GuideQuestion.js'), /Got it<\/button>/);
  assert.match(read('components/GuideQuestion.js'), /Explain<\/button>/);
  assert.match(read('pages/guide/[id].js'), /<GuideQuestions /);
});
