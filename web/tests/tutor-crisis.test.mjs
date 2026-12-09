import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CRISIS_TEXT, FULL_CHAT_MESSAGE, addTurn, crisisReply, isUnsavedCrisisReply, loadTurns, screenFullChat, withTurns } from '../lib/tutorCrisis.mjs';

// Hotfix C2 (Jude 2026-12-09), items b and c on the web: a full chat still screens the message; the supportive reply the
// server returns unsaved is a normal Tutor message kept in the chat.

const memory = () => {
  const map = new Map();
  return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), map };
};

test('the reply text is the server one, byte for byte', () => {
  const python = readFileSync(new URL('../../backend/services/tutor_crisis.py', import.meta.url), 'utf8');
  const block = python.match(/CRISIS_TEXT = \(([\s\S]*?)\)\nCRISIS_LINE/)[1];
  const server = [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(match => match[1]).join('');
  assert.equal(CRISIS_TEXT, server);
  assert.match(CRISIS_TEXT, /988/);
});

test('only the crisis text with no saved session is the unsaved crisis reply', () => {
  assert.equal(isUnsavedCrisisReply({ answer: CRISIS_TEXT }), true);
  assert.equal(isUnsavedCrisisReply({ answer: CRISIS_TEXT, httpStatus: 200 }), true);
  assert.equal(isUnsavedCrisisReply({ answer: CRISIS_TEXT, session: { id: 's1', messages: [] } }), false, 'a saved reply is shown from the session');
  assert.equal(isUnsavedCrisisReply({ answer: 'Another reply' }), false);
  assert.equal(isUnsavedCrisisReply({ detail: 'Busy', httpStatus: 409 }), false, 'a real failure is still a failure');
  assert.equal(isUnsavedCrisisReply(null), false);
});

test('a grading or check page reads { crisis, reply } and nothing else', () => {
  assert.equal(crisisReply({ crisis: true, reply: CRISIS_TEXT, explanation: CRISIS_TEXT }), CRISIS_TEXT);
  assert.equal(crisisReply({ credit: 1, explanation: 'Yes.' }), '');
  assert.equal(crisisReply({ crisis: false, reply: 'x' }), '');
  assert.equal(crisisReply(null), '');
});

test('a full chat asks the server and gets the reply for a crisis (item b)', async () => {
  const calls = [];
  const call = async (path, options) => { calls.push({ path, options, body: JSON.parse(options.body) }); return { crisis: true, reply: CRISIS_TEXT }; };
  assert.equal(await screenFullChat(call, "i'm suicidal"), CRISIS_TEXT);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/tutor/crisis-screen');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(calls[0].body, { question: "i'm suicidal" });
});

test('a full chat says it is full for anything else, and when the screen cannot be reached', async () => {
  assert.equal(await screenFullChat(async () => ({ crisis: false }), 'what is a cell'), '');
  assert.equal(await screenFullChat(async () => ({ detail: 'Not found', httpStatus: 404 }), 'what is a cell'), '');
  assert.equal(await screenFullChat(async () => { throw new Error('offline'); }, 'what is a cell'), '');
  assert.equal(FULL_CHAT_MESSAGE, 'This chat is full. Start a new chat from the sidebar.');
});

test('a long message is bounded before it is sent to the screen', async () => {
  let sent;
  await screenFullChat(async (_path, options) => { sent = JSON.parse(options.body).question; return { crisis: false }; }, 'x'.repeat(60_000));
  assert.equal(sent.length, 50_000);
});

test('an unsaved crisis turn is kept in the chat: the student message, then the reply, where it was written (item c)', () => {
  const saved = [{ role: 'user', text: 'what is a cell' }, { role: 'ai', text: 'A unit of life.' }];
  const turns = [{ at: 2, question: "i'm suicidal", answer: CRISIS_TEXT }];
  const shown = withTurns(saved, turns);
  assert.deepEqual(shown.map(message => message.role), ['user', 'ai', 'user', 'ai']);
  assert.equal(shown[2].text, "i'm suicidal");
  assert.equal(shown[3].text, CRISIS_TEXT);
  assert.equal(shown[3].role, 'ai', 'a normal Tutor message, not an error');
  assert.equal(shown[3].error, undefined);
  // A later saved message lands after it; an earlier place goes before.
  const later = withTurns([...saved, { role: 'user', text: 'next' }, { role: 'ai', text: 'ok' }], turns);
  assert.deepEqual(later.map(message => message.text), ['what is a cell', 'A unit of life.', "i'm suicidal", CRISIS_TEXT, 'next', 'ok']);
  const first = withTurns(saved, [{ at: 0, question: 'q', answer: CRISIS_TEXT }]);
  assert.deepEqual(first.map(message => message.text), ['q', CRISIS_TEXT, 'what is a cell', 'A unit of life.']);
  assert.deepEqual(withTurns(saved, []), saved);
  assert.deepEqual(withTurns(undefined, turns).map(message => message.role), ['user', 'ai']);
});

test('kept turns survive a reload for the same chat only, and stay bounded', () => {
  const storage = memory();
  let turns = loadTurns(storage, 'chat-1');
  assert.deepEqual(turns, []);
  turns = addTurn(storage, 'chat-1', turns, { at: 0, question: 'a', answer: CRISIS_TEXT });
  assert.deepEqual(loadTurns(storage, 'chat-1'), turns, 'after a reload');
  assert.deepEqual(loadTurns(storage, 'chat-2'), [], 'another chat does not show it');
  for (let i = 0; i < 40; i += 1) turns = addTurn(storage, 'chat-1', turns, { at: i, question: String(i), answer: CRISIS_TEXT });
  assert.equal(loadTurns(storage, 'chat-1').length, 30);
});

test('storage that is missing, full or damaged never breaks the chat', () => {
  assert.deepEqual(loadTurns(null, 'chat-1'), []);
  assert.deepEqual(loadTurns({ getItem: () => '{not json' }, 'chat-1'), []);
  assert.deepEqual(loadTurns({ getItem: () => JSON.stringify([{ at: 0, question: 'q', answer: 'something else' }]) }, 'c'), [], 'only the crisis text is ever kept');
  const turns = addTurn({ setItem: () => { throw new Error('quota'); } }, 'chat-1', [], { at: 0, question: 'q', answer: CRISIS_TEXT });
  assert.equal(turns.length, 1, 'it still shows in this page');
});

test('the Tutor hook sends a full chat to the screen, keeps the unsaved reply, and does not count it (wiring)', () => {
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  // b: a full chat no longer stops before the server.
  assert.doesNotMatch(hook, /!question \|\| !canSubmit \|\| busy \|\| remaining <= 0/);
  assert.match(hook, /screenFullChat\(apiFetch, question\)/);
  // c: the unsaved reply is not an error: no localError with the reply, no question put back in the box.
  const branch = hook.slice(hook.indexOf('if (isUnsavedCrisisReply(data))'), hook.indexOf("if (data?.action === 'created_guide'"));
  assert.match(branch, /keepCrisisTurn\(/);
  assert.match(branch, /ok: true, answer: data\.answer/);
  assert.doesNotMatch(branch, /setInput\(|onSendFailed|setLocalError\(data/);
  // The 30-question count is the saved messages only.
  assert.match(hook, /counted = typeof startWith === 'function' \? startMessages \|\| \[\] : savedMessages/);
  for (const file of ['../components/Composer.js', '../components/AIChatWidget.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(busy|extracting) \|\| (!session \|\| )?remaining <= 0|busy \|\| remaining <= 0/, `${file} lets a full chat send`);
  }
});

test('each grading page shows the reply as a message through the shared component (item d)', () => {
  for (const file of ['PracticeWorkspace', 'RetainCards', 'TimedTest', 'SubmitFlow', 'StudyAidPanel']) {
    const source = readFileSync(new URL(`../components/${file}.js`, import.meta.url), 'utf8');
    assert.match(source, /crisisReply\(/, `${file} reads the crisis answer`);
    assert.match(source, /<CrisisReply /, `${file} shows it`);
  }
  const component = readFileSync(new URL('../components/CrisisReply.js', import.meta.url), 'utf8').replace(/^\/\/.*$/gm, '');
  assert.doesNotMatch(component, /error|danger|B42318|red/i, 'not styled as a failure');
});
