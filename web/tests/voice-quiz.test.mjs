// Voice mode's spoken quiz: "quiz me on X" is asked out loud and never navigates; the state machine; the transcript and
// crisis promises (the routes are in backend/routers/voice_quiz.py; tests/test_voice_quiz.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { advance, currentConcept, eventFor, nextConcept, progressLine, quizTarget, score, spokenIntent, startQuiz, turnBody } from '../lib/voiceQuiz.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const NAVIGATE_QUIZ = { action: 'navigate', answer: 'Opening Quiz for Informational interviews.', link: { href: '/quiz/g1' }, pane: { tool: 'quiz', guide_id: 'g1', title: 'Informational interviews' } };

test('routing: a quiz reply starts the spoken quiz; every other reply is left alone', () => {
  assert.deepEqual(quizTarget(NAVIGATE_QUIZ), { guideId: 'g1', title: 'Informational interviews' });
  assert.equal(quizTarget({ ...NAVIGATE_QUIZ, pane: { tool: 'learn', guide_id: 'g1' } }), null);
  assert.equal(quizTarget({ ...NAVIGATE_QUIZ, pane: { tool: 'flashcards', guide_id: 'g1' } }), null);
  assert.equal(quizTarget({ ...NAVIGATE_QUIZ, action: 'offer_tool' }), null);
  assert.equal(quizTarget({ ...NAVIGATE_QUIZ, pane: { tool: 'quiz' } }), null);
  assert.equal(quizTarget(null), null);
});

test('routing: the Tutor client never walks the cursor to a page for a quiz in voice mode, and hands the quiz back', () => {
  const chat = read('../lib/useTutorChat.js');
  assert.match(chat, /const spokenQuiz = voice \? quizTarget\(data\) : null;\s*\n\s*if \(spokenQuiz\) \{[^}]*\}\s*\n\s*else if \(pane\) walkTo/);
  assert.match(chat, /\.\.\.\(spokenQuiz \? \{ quiz: spokenQuiz \} : \{\}\)/);
});

test('spoken commands are whole short phrases; an answer containing a command word is still an answer', () => {
  for (const said of ['stop', 'Stop.', 'okay stop', 'stop the quiz', "that's enough", "I'm done"]) assert.equal(spokenIntent(said), 'stop', said);
  for (const said of ['skip', 'skip this one', 'next question', 'pass']) assert.equal(spokenIntent(said), 'skip', said);
  for (const said of ['repeat that', 'say that again', 'can you repeat the question']) assert.equal(spokenIntent(said), 'repeat', said);
  for (const said of ['a stop codon ends translation', 'the stop-loss order limits losses', 'skip tracing finds people', 'the end of the interview is the thank you', '']) assert.equal(spokenIntent(said), 'answer', said);
  assert.equal(spokenIntent('yes'), 'answer'); // yes and no only mean something after a summary is offered
  assert.equal(spokenIntent('yes please', 'offer'), 'yes');
  assert.equal(spokenIntent('no thanks', 'offer'), 'no');
  assert.equal(spokenIntent('stop', 'offer'), 'stop');
  assert.equal(spokenIntent('what is a networking event', 'offer'), 'other');
});

test('state machine: ask, answer, next, last question offers the summary, then done', () => {
  let state = startQuiz({ guideId: 'g1', title: 'Informational interviews', order: [4, 1, 7] });
  assert.equal(state.phase, 'awaiting');
  assert.equal(currentConcept(state), 4);
  assert.equal(nextConcept(state), 1);
  assert.equal(progressLine(state), 'Question 1 of 3');
  state = advance(state, eventFor('answer', 1));
  assert.equal(state.verdict, 'right');
  assert.equal(currentConcept(state), 1);
  assert.equal(progressLine(state), 'Question 2 of 3');
  state = advance(state, eventFor('skip'));
  assert.equal(state.verdict, 'wrong');
  state = advance(state, eventFor('answer', 0.5));
  assert.equal(state.verdict, 'partial');
  assert.equal(state.phase, 'offer');
  assert.equal(currentConcept(state), null);
  assert.deepEqual(score(state), { right: 1, partial: 1, answered: 3, total: 3 });
  assert.equal(advance(state, eventFor('answer', 1)).results.length, 3); // no answers once it is over
  assert.equal(advance(state, { type: 'summary' }).phase, 'done');
  assert.equal(advance(state, { type: 'decline' }).phase, 'done');
});

test('state machine: stop ends at any time, and offers the summary once something was answered', () => {
  let state = startQuiz({ guideId: 'g1', order: [4, 1, 7] });
  assert.equal(advance(state, { type: 'stop' }).phase, 'done'); // nothing answered: nothing to summarise
  state = advance(state, eventFor('answer', 1));
  const stopped = advance(state, { type: 'stop' });
  assert.equal(stopped.phase, 'offer');
  assert.equal(advance(stopped, { type: 'stop' }).phase, 'done');
  assert.equal(advance(state, { type: 'repeat' }), state);
  assert.equal(startQuiz({ guideId: 'g1', order: [] }).phase, 'done');
});

test('a turn body carries the question, what is next and the results so far (the server saves and screens it)', () => {
  let state = startQuiz({ guideId: 'g1', order: [4, 1] });
  state = advance(state, eventFor('answer', 1));
  assert.deepEqual(turnBody(state, 'answer', 'a coffee chat'), { guide_id: 'g1', kind: 'answer', heard: 'a coffee chat', concept: 1, next_concept: null, number: 2, total: 2, results: [{ concept: 4, credit: 1 }] });
});

test('every spoken quiz turn goes to the server screen, never around it; the quiz never navigates; transcript comes from it', () => {
  const hook = read('../lib/useVoiceMode.js');
  assert.match(hook, /\/tutor\/voice-quiz\/turn/);
  assert.match(hook, /\/tutor\/voice-quiz\/start/);
  assert.doesNotMatch(hook, /router|walkTo|window\.location/);
  // The spoken text still goes to the Tutor's own crisis-screened route when the quiz does not take it.
  assert.match(hook, /if \(await quizTurn\(text, turn\)\) return;[\s\S]*sendVoice\(text\)/);
  const backend = read('../../backend/routers/voice_quiz.py');
  assert.ok(backend.indexOf('tutor_crisis.screens(heard)') < backend.indexOf('_questions(user_id, body.guide_id)\n    results'));
  assert.match(backend, /append_tutor_exchange/);
});
