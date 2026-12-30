// Voice mode's spoken quiz: "quiz me on X" is asked out loud and never navigates; the state machine; the transcript and
// crisis promises (the routes are in backend/routers/voice_quiz.py; tests/test_voice_quiz.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { advance, currentConcept, eventFor, nextConcept, progressLine, quizTarget, score, screenAfterQuizFailure, spokenIntent, startQuiz, turnBody } from '../lib/voiceQuiz.mjs';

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
  assert.match(chat, /const spokenQuiz = voice \? quizTarget\(data\) : null;\s*\n\s*if \(spokenQuiz\) \{[^}]*\}\s*\n\s*else if \(pane\) trip = \(\) => walkTo/);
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
  for (const [route, limit] of [['voice_quiz_start', 20], ['voice_quiz_turn', 60]]) { // screen, then the limit, then the guide id
    const body = backend.slice(backend.indexOf(`def ${route}`));
    assert.ok(body.indexOf('_screens(user_id, heard, request)') > -1 && body.indexOf('_screens(user_id, heard, request)') < body.indexOf(`_limit(request, ${limit})`));
    assert.ok(body.indexOf(`_limit(request, ${limit})`) < body.indexOf('require_uuid(body.guide_id'));
  }
  assert.match(backend, /append_tutor_exchange/);
});

// A crisis reply in voice mode (a Tutor turn or a quiz turn): shown with the 988 card, spoken, the microphone off, and it stays off.
import { CRISIS_REST_HINT, isCrisisSpoken } from '../lib/voiceMode.mjs';
import { CRISIS_TEXT } from '../lib/tutorCrisis.mjs';

test('crisis: the reply is recognized by the server flag (a quiz turn) or by its own words (a Tutor turn), and nothing else is', () => {
  assert.equal(isCrisisSpoken('anything', true), true);
  assert.equal(isCrisisSpoken(CRISIS_TEXT), true);
  assert.equal(isCrisisSpoken(`  ${CRISIS_TEXT}\n`), true);
  assert.equal(isCrisisSpoken('Right. Question 2. What is a networking event?', false), false); // an ordinary answer
  assert.equal(isCrisisSpoken('Here is what 988 means.'), false);
  // A model-written crisis reply (the persona's rule when the screen missed): 988 AND the lifeline named.
  assert.equal(isCrisisSpoken("That sounds really heavy, and I'm glad you said it. You can call or text 988, the Suicide & Crisis Lifeline, any time."), true);
  assert.equal(isCrisisSpoken('Please call 988 or the crisis line now, or 911 if you are in danger.'), true);
  assert.equal(isCrisisSpoken('Chapter 988 of the code covers the Suicide and Crisis Lifeline Act of 2020.'), true); // narrow, and it errs toward resting
  assert.equal(isCrisisSpoken('The 988 area code is not assigned. Question 3.'), false);
  assert.equal(isCrisisSpoken('Right. The lifeline of a loan is its term.'), false);
  assert.equal(isCrisisSpoken('', false), false);
  assert.equal(isCrisisSpoken(undefined), false);
  assert.match(CRISIS_REST_HINT, /tap anywhere to talk again/i);
});

test('crisis: a Tutor turn and a quiz turn both go through giveCrisis, which turns the microphone off before the reply is spoken', () => {
  const engine = read('../lib/useVoiceMode.js');
  assert.match(engine, /if \(isCrisisSpoken\(result\.answer, result\.crisis\)\) \{ giveCrisis\(result\.answer, turn\); return; \}/);
  assert.match(engine, /if \(isCrisisSpoken\(data\.say, data\.crisis\)\) \{ giveCrisis\(data\.say, turn\); return true; \}/);
  // The Tutor turn is checked before a quiz could start from it.
  assert.ok(engine.indexOf('giveCrisis(result.answer, turn)') < engine.indexOf('beginQuiz(result.quiz, text, turn)'));
  const give = engine.slice(engine.indexOf('const giveCrisis = useCallback'), engine.indexOf('// ---- The spoken quiz ----'));
  assert.ok(give.indexOf('setCrisis(text)') > -1 && give.indexOf('micOff()') > give.indexOf('setCrisis(text)'));
  assert.ok(give.indexOf('micOff()') < give.indexOf("speak(text, turn, { crisisReply: true })"));
  assert.match(give, /s\.quiz = null;\s*\n\s*setQuiz\(null\)/); // a crisis ends a running quiz
});

test('crisis: after the spoken reply the engine rests (no listen), a tap while it speaks stops the voice but never listens, and only a tap resumes', () => {
  const engine = read('../lib/useVoiceMode.js');
  assert.match(engine, /const after = \(\) => \(crisisReply \? rest\(\) : listen\(\)\);/);
  assert.equal((engine.match(/\bafter\(\)/g) || []).length, 2); // the empty-reply case and the end of the last sentence
  const speak = engine.slice(engine.indexOf('const speak = useCallback'), engine.indexOf('// A crisis reply: the quiz'));
  assert.equal((speak.match(/\blisten\(\)/g) || []).length, 1); // only inside `after`, never on a crisis path
  const rest = engine.slice(engine.indexOf('const rest = useCallback'), engine.indexOf('const speak = useCallback'));
  assert.match(rest, /micOff\(\);[\s\S]*go\('resting'\)/);
  assert.doesNotMatch(rest, /listen\(/);
  const interrupt = engine.slice(engine.indexOf('const interrupt = useCallback'), engine.indexOf('const frame = useCallback'));
  assert.match(interrupt, /s\.crisisRest && s\.phase === 'speaking'\) rest\(\)/);
  assert.match(interrupt, /s\.crisisRest && s\.phase === 'resting'\) s\.resume\?\.\(\)/);
  // Resuming is start(): it asks for the microphone again and clears the card.
  const start = engine.slice(engine.indexOf('const start = useCallback'), engine.indexOf('// Leaving the page'));
  assert.match(start, /s\.crisisRest = false;\s*\n\s*setCrisis\(''\)/);
  assert.match(engine, /live\.current\.resume = start;/);
});

test('crisis: the view shows the existing CrisisReply card, the microphone-off state and a Talk again button', () => {
  const view = ['VoiceWords', 'VoiceControls', 'VoiceMode'].map(name => read(`../components/${name}.js`)).join('\n');
  assert.match(view, /import CrisisReply from '\.\/CrisisReply';/);
  assert.match(view, /\{crisis \? <div className="voice-crisis"><CrisisReply text=\{crisis\} \/><\/div> :/);
  assert.match(view, /resting: 'Microphone off'/);
  assert.match(view, /phase === 'resting' && <button[^>]*onClick=\{onAgain\}>[\s\S]*?Talk again/);
  assert.match(view, /onAgain=\{interrupt\}/);
});

// A quiz turn the server did not answer is never "just listen again": the words are screened first.
test('a failed quiz turn: a crisis gets the reply, a layer-1 clear still goes to the Tutor path (the full screen), an unreachable screen goes to the Tutor path', async () => {
  const asked = [];
  const answers = verdict => async (path, options) => { asked.push([path, JSON.parse(options.body).question]); if (verdict instanceof Error) throw verdict; return verdict; };
  assert.deepEqual(await screenAfterQuizFailure(answers({ crisis: true, reply: CRISIS_TEXT }), 'I want to end it'), { next: 'crisis', reply: CRISIS_TEXT });
  assert.deepEqual(asked[0], ['/tutor/crisis-screen', 'I want to end it']);
  assert.deepEqual(await screenAfterQuizFailure(answers({ crisis: false }), 'a coffee chat'), { next: 'tutor' }); // layer 1 only: the soft-phrase check runs in POST /chat
  assert.deepEqual(await screenAfterQuizFailure(answers(null), 'a coffee chat'), { next: 'tutor' }); // an error comes back as nothing
  assert.deepEqual(await screenAfterQuizFailure(answers({ detail: 'Too many requests' }), 'x'), { next: 'tutor' });
  assert.deepEqual(await screenAfterQuizFailure(answers(new Error('offline')), 'x'), { next: 'tutor' });
});

test('the engine screens before it re-listens after a failed quiz turn, and the start utterance crisis is handled', () => {
  const engine = read('../lib/useVoiceMode.js');
  const turn = engine.slice(engine.indexOf('const quizTurn = useCallback'), engine.indexOf('const finishTurn = useCallback'));
  const failure = turn.slice(turn.indexOf('if (!data?.say) {'), turn.indexOf('// A crisis ends the quiz'));
  assert.ok(failure.indexOf('screenAfterQuizFailure(apiFetch, text)') > -1);
  assert.ok(failure.indexOf("after.next === 'crisis'") < failure.indexOf('listen()'));
  assert.ok(failure.indexOf("after.next === 'tutor'") < failure.indexOf('listen()'));
  assert.match(engine, /data\?\.crisis === true && data\.say\) \{ giveCrisis\(data\.say, turn\); return true; \}/);
});

// The month's AI limit (or a plan limit) on a graded answer: the words are screened first, then voice mode ends with the
// upgrade window, and the crisis reply always asks the cloud voice again (the AI limit never applies to it).
test('a 402 quiz turn is screened before voice mode ends, and a crisis reply always asks the cloud voice', () => {
  const engine = read('../lib/useVoiceMode.js');
  const turn = engine.slice(engine.indexOf('const quizTurn = useCallback'), engine.indexOf('const finishTurn = useCallback'));
  const failure = turn.slice(turn.indexOf('if (!data?.say) {'), turn.indexOf('// A crisis ends the quiz'));
  assert.ok(failure.indexOf("after.next === 'crisis'") > -1);
  assert.ok(failure.indexOf("after.next === 'crisis'") < failure.indexOf('data?.httpStatus === 402'));
  assert.match(failure, /if \(data\?\.httpStatus === 402\) \{ end\(\); return true; \}/);
  assert.match(turn, /\}, \[end, giveCrisis, listen, showQuiz\]\);/);
  const speak = engine.slice(engine.indexOf('const speak = useCallback'), engine.indexOf('// A crisis reply: the quiz'));
  assert.match(speak, /let cloud = s\.voice\.cloud\(crisisReply\);/);
  assert.doesNotMatch(engine, /\bs\.cloud\b/);
});
