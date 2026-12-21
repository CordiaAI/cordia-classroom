import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, createSession, currentCard, placeOptions, progress, recordResults, seedFrom } from '../lib/retainEngine.mjs';
import { SAMPLE_GUIDE, SAMPLE_QUIZ } from '../lib/sampleGuide.js';
import { readFileSync } from 'node:fs';

test('placeOptions: the same seed gives the same order, and every position is equally likely', () => {
  const options = ['right', 'b', 'c', 'd'];
  assert.deepEqual(placeOptions(options, seedFrom('What is a tort?')), placeOptions(options, seedFrom('What is a tort?')));
  const counts = [0, 0, 0, 0];
  const runs = 8000;
  for (let n = 0; n < runs; n += 1) counts[placeOptions(options, seedFrom(`Question number ${n}?`)).indexOf('right')] += 1;
  const chi = counts.reduce((sum, count) => sum + (count - runs / 4) ** 2 / (runs / 4), 0);
  assert.ok(chi < 16.3, `positions ${counts} (chi-square ${chi.toFixed(1)})`);
  // The last place is no more likely than the first.
  assert.ok(Math.abs(counts[3] - counts[0]) < runs * 0.04, `last ${counts[3]} vs first ${counts[0]}`);
  assert.deepEqual([...placeOptions(options, 5)].sort(), [...options].sort());
});

test('placeOptions: two or three choices work and the input is untouched', () => {
  const two = ['x', 'y'];
  assert.equal(placeOptions(two, 1).length, 2);
  assert.deepEqual(two, ['x', 'y']);
  assert.deepEqual(placeOptions([], 3), []);
});

const mc = (question, answer) => ({ question, options: [answer, 'Other A', 'Other B', 'Other C'], correct_index: 0 });
const three = [mc('One?', 'First'), mc('Two?', 'Second'), mc('Three?', 'Third')];
const cards = three.map((_, i) => ({ type: 'mc', concepts: [i] }));
const answer = (session, credit) => {
  const card = currentCard(session);
  return advance(recordResults(session, card, card.concepts.map(concept => ({ concept, credit }))));
};

test('first quiz: a miss comes back once, after the other questions, never straight away', () => {
  let session = createSession(three, cards, ['mc'], { onboarding: true });
  session = answer(session, 0); // miss the first
  assert.deepEqual(session.queue.map(card => card.reask), [false, false, false, true], 'the repeat is last, after two other questions');
  assert.equal(session.concepts[0].needs, 1, 'right once to clear, not twice');
  session = answer(answer(session, 1), 1);
  assert.equal(currentCard(session).reask, true);
  session = answer(session, 1);
  assert.equal(progress(session).done, true);
  assert.equal(session.concepts[0].cleared, true);
});

test('first quiz: a miss on the last question is not repeated at once; a wrong repeat moves on', () => {
  let session = createSession(three, cards, ['mc'], { onboarding: true });
  session = answer(answer(session, 1), 1);
  session = answer(session, 0); // miss the last one
  assert.equal(session.queue.some(card => card.reask), false, 'nothing is left to come between, so no immediate repeat');
  assert.equal(progress(session).done, true);
  assert.equal(session.concepts[2].first.credit, 0, 'the miss is still on record for the first review');
  // A repeat answered wrong gives up instead of looping.
  let again = createSession(three, cards, ['mc'], { onboarding: true });
  again = answer(again, 0);
  again = answer(answer(again, 1), 1);
  again = answer(again, 0);
  assert.equal(progress(again).done, true);
  assert.equal(again.queue.filter(card => card.reask).length, 1);
});

test('longer sessions keep the full mastery queue', () => {
  let session = createSession(three, cards, ['mc']);
  session = answer(session, 0);
  assert.equal(session.concepts[0].needs, 2);
});

test('the sample ships its questions, matched to its guide, with the answer in varied places', () => {
  assert.equal(SAMPLE_GUIDE.quiz_questions, SAMPLE_QUIZ);
  assert.equal(SAMPLE_QUIZ.length, 6);
  for (const item of SAMPLE_QUIZ) {
    assert.equal(item.options.length, 4);
    assert.equal(new Set(item.options).size, 4);
    const right = item.options[item.correct_index];
    assert.ok(SAMPLE_GUIDE.study_guide.includes(`${item.question}\nA`), item.question);
    assert.ok(SAMPLE_GUIDE.study_guide.includes(right), 'the right choice is the guide answer');
    const longest = Math.max(...item.options.map(option => option.length));
    assert.ok(right.length < longest * 1.2, 'the right choice is not the long one');
  }
  assert.equal(new Set(SAMPLE_QUIZ.map(item => item.correct_index)).size, 4);
});

// walkthrough.js imports the browser store, so its source is read rather than loaded.
test('the first-run quiz step has no setup control to point at, and the page starts it by itself', () => {
  const walkthrough = readFileSync(new URL('../lib/walkthrough.js', import.meta.url), 'utf8');
  const line = walkthrough.split('\n').find(row => row.includes("id: 'quiz-start'"));
  assert.ok(line && !line.includes('target:'), 'no target: there is no Start button to spotlight');
  assert.ok(line.includes('passive: true') && line.includes("on: 'quiz-started'"));
  const page = readFileSync(new URL('../pages/quiz/[guideId].js', import.meta.url), 'utf8');
  assert.match(page, /inFirstQuiz\(\)/);
  assert.match(page, /onboarding=\{Boolean\(session\.short\)\}/);
});
