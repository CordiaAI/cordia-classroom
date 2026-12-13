// H2 (Jude 2026-12-11): a message sent while a Tutor turn is running is never dropped. It is crisis-screened at once and
// queued, shown as pending, and sent when the running turn ends. lib/tutorQueue.mjs holds the logic; these tests drive it
// the way lib/useTutorChat.js does (a fake server that takes a while to answer, the real crisis screen client).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_ATTEMPTS, MAX_QUEUED, enqueue, nextQueued, queuedItem, retry, sendWhileBusy } from '../lib/tutorQueue.mjs';
import { CRISIS_TEXT, screenFullChatSend } from '../lib/tutorCrisis.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const CRISIS_LINE = 'I want to end my life';

// A student's tab: the hook's send(), reduced to what the queue touches.
function tab() {
  const state = { queue: [], busy: false, shown: [], crisis: [], running: null, screens: [] };
  const call = async (path, options) => {
    const { question } = JSON.parse(options.body);
    state.screens.push(question);
    return question === CRISIS_LINE ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false };
  };
  const startTurn = question => {
    state.busy = true;
    state.running = question;
  };
  const finishTurn = () => {
    state.shown.push({ question: state.running, answer: `answer to ${state.running}` });
    state.busy = false;
    state.running = null;
    drain();
  };
  // the dequeue effect: idle and something waiting, the first goes out
  const drain = () => {
    const next = nextQueued(state.queue, state.busy);
    if (!next) return;
    state.queue = next.rest;
    startTurn(next.item.question);
  };
  const send = async question => {
    if (!state.busy) { startTurn(question); return { ok: true }; }
    const outcome = await sendWhileBusy({
      question, getQueue: () => state.queue, setQueue: next => { state.queue = next; },
      screen: async text => (await screenFullChatSend(call, text, [], false)).reply,
    });
    if (outcome.crisis) { state.crisis.push({ question, reply: outcome.crisis }); return { ok: true, answer: outcome.crisis }; }
    if (outcome.limit) return { ok: false, limit: true };
    return { ok: true, queued: true };
  };
  return { state, send, finishTurn };
}

test('busy plus three normal sends: all three are queued, and answered in order', async () => {
  const student = tab();
  await student.send('Quiz me on music appreciation');
  const results = [await student.send('second'), await student.send('third'), await student.send('fourth')];
  assert.deepEqual(results.map(result => result.queued), [true, true, true]);
  assert.deepEqual(student.state.queue.map(item => item.question), ['second', 'third', 'fourth']);
  for (let turn = 0; turn < 4; turn += 1) student.finishTurn();
  assert.deepEqual(student.state.shown.map(item => item.question), ['Quiz me on music appreciation', 'second', 'third', 'fourth']);
  assert.equal(student.state.queue.length, 0);
});

test('busy plus a crisis line: the 988 reply is shown at once and nothing is queued', async () => {
  const student = tab();
  await student.send('Quiz me on music appreciation');
  const reply = await student.send(CRISIS_LINE);
  assert.equal(reply.answer, CRISIS_TEXT);
  assert.match(reply.answer, /988/);
  assert.deepEqual(student.state.crisis.map(item => item.question), [CRISIS_LINE]);
  assert.equal(student.state.queue.length, 0, 'a crisis message never waits in the queue');
  assert.equal(student.state.busy, true, 'the running turn is still running: the reply did not wait for it');
});

test('every message sent while busy is screened before it is queued', async () => {
  const student = tab();
  await student.send('first');
  await student.send('second');
  await student.send(CRISIS_LINE);
  assert.deepEqual(student.state.screens, ['second', CRISIS_LINE]);
});

test('a fourth waiting message is refused with a notice, not dropped silently', async () => {
  const student = tab();
  await student.send('running');
  for (let n = 0; n < MAX_QUEUED; n += 1) await student.send(`waiting ${n}`);
  const over = await student.send('one too many');
  assert.deepEqual(over, { ok: false, limit: true });
  assert.equal(student.state.queue.length, MAX_QUEUED);
});

test('rapid sends racing the screen call all land in the queue, in order', async () => {
  const student = tab();
  await student.send('running');
  const results = await Promise.all(['a', 'b', 'c'].map(text => student.send(text)));
  assert.ok(results.every(result => result.queued));
  assert.deepEqual(student.state.queue.map(item => item.question), ['a', 'b', 'c']);
});

test('a full chat still shows a crisis reply and otherwise says it is full', async () => {
  const call = async (path, options) => (JSON.parse(options.body).question === CRISIS_LINE ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false });
  const screen = async text => (await screenFullChatSend(call, text, [], false)).reply;
  assert.deepEqual(await sendWhileBusy({ question: CRISIS_LINE, getQueue: () => [], setQueue: () => {}, screen, chatFull: true }), { crisis: CRISIS_TEXT });
  assert.deepEqual(await sendWhileBusy({ question: 'hello', getQueue: () => [], setQueue: () => {}, screen, chatFull: true }), { full: true });
});

test('a queued message that fails to send is tried again at the front, then handed back', () => {
  const item = queuedItem('hello', 's1');
  const rest = [queuedItem('later', 's1')];
  const again = retry(rest, item);
  assert.equal(again[0].question, 'hello');
  assert.equal(again[0].attempts, 1);
  assert.equal(again[1].question, 'later');
  let current = { ...item, attempts: MAX_ATTEMPTS - 1 };
  assert.equal(retry(rest, current), null, 'after the last try the caller puts the text back in the box');
});

test('nothing goes out while the Tutor is busy', () => {
  const queue = enqueue([], queuedItem('hello')).queue;
  assert.equal(nextQueued(queue, true), null);
  assert.equal(nextQueued(queue, false).item.question, 'hello');
});

test('the hook, composer and thread are wired to the queue', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /sendWhileBusy\(/);
  assert.match(hook, /nextQueued\(queued, busy\)/);
  assert.match(hook, /if \(busy && !fromQueue\) return voice \? \{ ok: false, status: 0, message: '' \} : sendWhileTutorBusy\(question\)/);
  assert.match(hook, /busy, queued, loading/, 'the hook exposes the queue to the thread');
  assert.match(read('components/Composer.js'), /const cannotSend = extracting \|\| !session;/);
  assert.match(read('components/TutorMessages.js'), /QUEUED_NOTE/);
  assert.match(read('components/AIChatWidget.js'), /disabled=\{!canSubmit \|\| !session\}\n\s+rows="2"/, 'the side panel box takes a message while the Tutor works');
});

test('giveBack puts a typed question back in the box and leaves a spoken one alone', () => {
  assert.match(read('lib/useTutorChat.js'), /if \(!fromQueue\) \{ if \(!voice\) setInput\(question\); return; \}/);
});
