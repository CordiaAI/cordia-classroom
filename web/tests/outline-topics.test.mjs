// The guide is one continuous outline (G1): no paged questions view, a full-length topic list beside it, reading
// progress kept from the topics, and a missed question's link landing on the line that covers it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { lineForQuestion, outlineTopics, readTopics } from '../lib/outlineTopics.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the guide page has no second view of the outline, for any guide', () => {
  const page = read('pages/guide/[id].js');
  assert.doesNotMatch(page, /SegmentedControl|StudyDocument|setView|By page|>Questions</);
  assert.equal(existsSync(new URL('../components/StudyDocument.js', import.meta.url)), false);
  assert.doesNotMatch(read('lib/agentTargets.mjs'), /guide\.view\./, 'the cursor is never sent to a removed control');
});

test('topics are listed in full, never clipped to a line count', () => {
  assert.deepEqual(outlineTopics('> Overview\n## **Supply** and demand\n- a point\n  - ## not a topic\n## Elasticity\n##  '), ['Supply and demand', 'Elasticity']);
  assert.deepEqual(outlineTopics(null), []);
  assert.doesNotMatch(read('components/OutlineTopics.js'), /line-clamp|text-overflow|nowrap/);
});

test('reading progress grows one topic at a time and never goes back', () => {
  assert.equal(readTopics(0, 5, 5), 1);
  assert.equal(readTopics(3, 1, 5), 3);
  assert.equal(readTopics(5, 5, 5), 5);
  assert.equal(readTopics(4, 9, 5), 5);
});

test('a question finds its line in any subject, and nothing when the outline does not cover it', () => {
  const lines = [
    'Contracts need an offer, acceptance and consideration.',
    'A breach happens when one party fails to perform a duty.',
    'Impressionist painters worked outdoors to capture changing light.',
    'Glycolysis splits glucose into two pyruvate molecules.',
  ];
  assert.equal(lineForQuestion(lines, { question: 'What three things does a contract need?', answer: 'An offer, acceptance and consideration.' }), 0);
  assert.equal(lineForQuestion(lines, { question: 'Why did Impressionist painters work outdoors?', answer: 'To capture changing light.' }), 2);
  assert.equal(lineForQuestion(lines, { question: 'What does glycolysis produce from glucose?', answer: 'Two pyruvate molecules' }), 3);
  assert.equal(lineForQuestion(lines, { question: 'Who wrote Beloved?', answer: 'Toni Morrison' }), -1);
  assert.equal(lineForQuestion([], { question: 'x' }), -1);
});
