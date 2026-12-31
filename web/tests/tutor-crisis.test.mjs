import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pastedTextField, withoutSentPastes } from '../lib/tutorLimits.mjs';
import { screenWhileBusy } from '../lib/tutorQueue.mjs';
import { CRISIS_LINE, crisisLineIf, needsScreen, screenMarked, withCrisisLine, CRISIS_TEXT, END, END_MS, FULL_CHAT_MESSAGE, NEXT_CHAT, takeNextTurns, TURNS_PREFIX, addTurn, anchorFor, clearTurns, saveSettled, settleTurns, continuesInNewChat, crisisReply, dropTurns, isUnsavedCrisisReply, loadTurns, screenFullChat, screenFullChatSend, screenTyped, turnFits, withTurns } from '../lib/tutorCrisis.mjs';

// Hotfix C2 (Jude 2026-12-09), items b and c on the web: a full chat still screens the message; the supportive reply the
// server returns unsaved is a normal Tutor message kept in the chat.

const memory = () => {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size; },
    map,
  };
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

test('a long message is bounded before it is sent to the screen: its first and last 20,000, never a cut that drops the end', async () => {
  let sent;
  const call = async (_path, options) => { sent = JSON.parse(options.body).question; return { crisis: false }; };
  await screenFullChat(call, 'a'.repeat(30_000) + 'i want to kill myself');
  assert.equal(sent.length, 30_021);  // up to 40,000 goes whole (a crisis line anywhere is read)
  assert.match(sent, /i want to kill myself$/);
  await screenFullChat(call, 'x'.repeat(60_000) + 'i want to kill myself');
  assert.equal(sent.length, 40_000);
  assert.match(sent, /i want to kill myself$/);
});

test('an unsaved crisis turn is kept in the chat: the student message, then the reply, where it was written (item c)', () => {
  const saved = [{ role: 'user', text: 'what is a cell' }, { role: 'ai', text: 'A unit of life.' }];
  const turns = [{ at: 2, question: "i'm suicidal", answer: CRISIS_TEXT, ...anchorFor(saved, 2) }];
  const shown = withTurns(saved, turns);
  assert.deepEqual(shown.map(message => message.role), ['user', 'ai', 'user', 'ai']);
  assert.equal(shown[2].text, "i'm suicidal");
  assert.equal(shown[3].text, CRISIS_TEXT);
  assert.equal(shown[3].role, 'ai', 'a normal Tutor message, not an error');
  assert.equal(shown[3].error, undefined);
  // A later saved message lands after it; an earlier place goes before.
  const later = withTurns([...saved, { role: 'user', text: 'next' }, { role: 'ai', text: 'ok' }], turns);
  assert.deepEqual(later.map(message => message.text), ['what is a cell', 'A unit of life.', "i'm suicidal", CRISIS_TEXT, 'next', 'ok']);
  const first = withTurns(saved, [{ at: 0, question: 'q', answer: CRISIS_TEXT, ...anchorFor(saved, 0) }]);
  assert.deepEqual(first.map(message => message.text), ['q', CRISIS_TEXT, 'what is a cell', 'A unit of life.']);
  assert.deepEqual(withTurns(saved, []), saved);
  assert.deepEqual(withTurns(undefined, turns), [], 'not in a chat that does not read the way it was written');
});

test('FB-PHANTOM: a crisis turn never shows in another chat of the same Tutor session (Jude 2026-12-17)', () => {
  // The live session keeps one id for every chat, so a turn kept under it is read by every later chat.
  const storage = memory();
  const chatA = [{ role: 'user', text: 'what is a cell' }, { role: 'ai', text: 'A unit of life.' }];
  addTurn(storage, 'u1', 'session-1', [], { at: 2, question: 'im suicidal', answer: CRISIS_TEXT, ...anchorFor(chatA, 2) });
  const kept = loadTurns(storage, 'u1', 'session-1');
  assert.equal(withTurns(chatA, kept).length, 4, 'still shown in the chat it was written in');
  assert.equal(withTurns([...chatA, { role: 'user', text: 'next' }, { role: 'ai', text: 'ok' }], kept).length, 6, 'and after that chat goes on');
  const chatB = [{ role: 'user', text: 'open up a guide in my music class' }, { role: 'ai', text: 'Which Music 101 guide would you like to open?' }];
  assert.deepEqual(withTurns(chatB, kept), chatB, 'a new chat in the same session shows no message the student did not send there');
  assert.deepEqual(withTurns([...chatB, { role: 'user', text: 'open it' }, { role: 'ai', text: 'Opening.' }], kept).map(m => m.text).includes('im suicidal'), false, 'not after any later message either');
  assert.deepEqual(withTurns([], kept), [], 'nor in an empty new chat');
});

test('FB-PHANTOM: turns kept before the fix (no chat recorded) are never shown again, so stale ones clear for everyone', () => {
  const storage = memory();
  storage.setItem('cordiaCrisisTurns:u1:session-1', JSON.stringify([{ at: 2, question: 'im suicidal', answer: CRISIS_TEXT }, { at: END, question: 'x', answer: CRISIS_TEXT }]));
  assert.deepEqual(loadTurns(storage, 'u1', 'session-1'), []);
});

test('FB-PHANTOM: a reply for a page the student left shows last for 10 minutes only; leaving a chat drops the session turns', () => {
  const now = 1_000_000;
  const turn = { at: END, question: 'q', answer: CRISIS_TEXT, ...anchorFor([], END, now) };
  const chat = [{ role: 'user', text: 'hi' }];
  assert.equal(withTurns(chat, [turn], now + 1000).length, 3);
  assert.equal(withTurns(chat, [turn], now + END_MS).length, 1);
  assert.equal(turnFits(chat, { ...turn, written: undefined }, now), false);
  const storage = memory();
  addTurn(storage, 'u1', 'session-1', [], turn);
  addTurn(storage, 'u1', 'chat-7', [], turn);
  dropTurns(storage, 'u1', 'session-1');
  assert.deepEqual([...storage.map.keys()], ['cordiaCrisisTurns:u1:chat-7']);
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  assert.equal((hook.match(/leaveCrisisTurns\(\);/g) || []).length, 2, 'New chat and opening another chat both drop them');
  const calls = hook.split('\n').filter(line => line.includes('keepCrisisTurn(') && !line.includes('function keepCrisisTurn'));
  assert.ok(calls.length >= 5 && calls.every(line => /list: |anchor: /.test(line)), 'every kept turn says which chat it belongs to');
});

test('FB-PHANTOM: a reply kept in an empty chat stays in that chat once it goes on, and only there', () => {
  const turn = { at: 0, question: 'im suicidal', answer: CRISIS_TEXT, ...anchorFor([], 0) };
  const next = [{ role: 'user', text: 'can we talk about the exam' }];
  assert.equal(settleTurns(next, [turn]).changed, false, 'not tied to a chat that did not just start (a chat the student switched to)');
  const { turns, changed } = settleTurns(next, [turn], Date.now(), { justStarted: true });
  assert.ok(changed);
  assert.equal(turns[0].first, 'can we talk about the exam');
  const goneOn = [...next, { role: 'ai', text: 'Sure.' }, { role: 'user', text: 'thanks' }, { role: 'ai', text: 'Any time.' }];
  assert.deepEqual(withTurns(goneOn, turns).slice(0, 2).map(m => m.text), ['im suicidal', CRISIS_TEXT], 'still shown as the chat goes on');
  assert.equal(settleTurns(goneOn, [turn], Date.now(), { justStarted: true }).changed, false, 'never tied to a chat that already had more than a first exchange');
  assert.equal(settleTurns([{ role: 'user', text: '' }], [turn], Date.now(), { justStarted: true }).changed, false, 'a first message with no text: nothing to tie to (no render loop)');
  assert.deepEqual(withTurns([{ role: 'user', text: 'other chat' }, { role: 'ai', text: 'x' }], turns).length, 2, 'not in another chat');
});

test('FB-PHANTOM: a reply for a page the student left is tied to the chat it first shows in, and does not expire there', () => {
  const now = 1_000_000;
  const turn = { at: END, question: 'q', answer: CRISIS_TEXT, ...anchorFor([], END, now) };
  const chat = [{ role: 'user', text: 'hi' }, { role: 'ai', text: 'hello' }];
  const { turns } = settleTurns(chat, [turn], now + 1000);
  assert.equal(turns[0].at, 2);
  assert.equal(withTurns(chat, turns, now + 10 * END_MS).length, 4, 'still there long after');
  assert.equal(withTurns([{ role: 'user', text: 'another' }], turns, now + 1000).length, 1, 'and only in that chat');
  const storage = memory();
  addTurn(storage, 'u1', 'session-1', [], turn);
  saveSettled(storage, 'u1', ['session-1'], [turn], turns, 'chat-9');
  assert.equal(loadTurns(storage, 'u1', 'session-1')[0].at, 2, 'replaced where it was kept');
  assert.equal(loadTurns(storage, 'u1', 'chat-9')[0].at, 2, 'and kept with the chat it shows in');
});

test('a reply for a page the student left waits apart from every chat until one shows it, then belongs to that chat alone', () => {
  const storage = memory();
  const turn = { at: END, question: 'q', answer: CRISIS_TEXT, ...anchorFor([], END) };
  addTurn(storage, 'u1', NEXT_CHAT, [], turn);
  dropTurns(storage, 'u1', 'session-1'); // New chat, or the side panel opening on a new chat
  const waiting = loadTurns(storage, 'u1', NEXT_CHAT);
  assert.equal(waiting.length, 1, 'opening a chat does not drop it');
  assert.deepEqual(loadTurns(storage, 'u2', NEXT_CHAT), [], 'another account never sees it');
  const chat = [{ role: 'user', text: 'hi' }, { role: 'ai', text: 'hello' }];
  const { turns } = settleTurns(chat, waiting);
  saveSettled(storage, 'u1', ['session-1', 'chat-9'], waiting, turns, 'chat-9');
  takeNextTurns(storage, 'u1', waiting);
  assert.deepEqual([...storage.map.keys()], ['cordiaCrisisTurns:u1:chat-9'], 'no copy waits for another chat');
  for (let twice = 0; twice < 2; twice += 1) saveSettled(storage, 'u1', [], [], turns, 'session-1'); // the chat is carried on (send)
  assert.equal(loadTurns(storage, 'u1', 'session-1').length, 1, 'copied once');
  const goneOn = [...chat, { role: 'user', text: 'thanks' }, { role: 'ai', text: 'I am here.' }];
  assert.equal(withTurns(goneOn, loadTurns(storage, 'u1', 'session-1')).length, 6, 'a saved chat that is carried on as the live session still shows it');
  assert.equal(withTurns([{ role: 'user', text: 'other' }, { role: 'ai', text: 'x' }], loadTurns(storage, 'u1', 'session-1')).length, 2, 'another chat in that session does not');
  assert.equal(withTurns(chat, loadTurns(storage, 'u1', 'chat-9')).length, 4);
  clearTurns(storage);
  assert.equal(storage.map.size, 0);
});

test('wiring: the seven places a crisis verdict can arrive after the page was left keep the reply for the next chat', () => {
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  assert.equal((hook.match(/keepForNextPage\(question, (reply|outcome\.crisis|data\.answer)\)/g) || []).length, 7 + 1, 'spoken, unsent, queued, no chat made, full chat, unsaved, sent to the New sheet, and the function itself');
  assert.match(hook, /light: !press/, 'a button press gets the word screen only, as on the server');
});

test('a crisis message the student DOES type still gets the 988 reply, shown in place', () => {
  const chat = [{ role: 'user', text: 'open up a guide in my music class' }, { role: 'ai', text: 'Which guide?' }];
  const turn = { at: 2, question: 'im suicidal', answer: CRISIS_TEXT, ...anchorFor(chat, 2) };
  assert.deepEqual(withTurns(chat, [turn]).slice(2).map(m => m.text), ['im suicidal', CRISIS_TEXT]);
});

test('kept turns survive a reload for the same account and chat only, and stay bounded', () => {
  const storage = memory();
  let turns = loadTurns(storage, 'u1', 'chat-1');
  assert.deepEqual(turns, []);
  turns = addTurn(storage, 'u1', 'chat-1', turns, { at: 0, question: 'a', answer: CRISIS_TEXT, first: '', after: '' });
  assert.deepEqual(loadTurns(storage, 'u1', 'chat-1'), turns, 'after a reload');
  assert.deepEqual(loadTurns(storage, 'u1', 'chat-2'), [], 'another chat does not show it');
  assert.deepEqual(loadTurns(storage, 'u2', 'chat-1'), [], 'another account never sees it');
  assert.deepEqual([...storage.map.keys()], ['cordiaCrisisTurns:u1:chat-1'], 'keyed to the account and the chat');
  for (let i = 0; i < 40; i += 1) turns = addTurn(storage, 'u1', 'chat-1', turns, { at: i, question: String(i), answer: CRISIS_TEXT, first: '', after: '' });
  assert.equal(loadTurns(storage, 'u1', 'chat-1').length, 30);
});

test('with no signed-in account nothing is read or written', () => {
  const storage = memory();
  const turns = addTurn(storage, '', 'chat-1', [], { at: 0, question: 'a', answer: CRISIS_TEXT, first: '', after: '' });
  assert.equal(turns.length, 1, 'it still shows in this page');
  assert.equal(storage.map.size, 0);
  storage.map.set('cordiaCrisisTurns::chat-1', JSON.stringify(turns));
  assert.deepEqual(loadTurns(storage, '', 'chat-1'), []);
});

test('sign-out clears every kept turn, any account, and nothing else', () => {
  const storage = memory();
  addTurn(storage, 'u1', 'chat-1', [], { at: 0, question: 'a', answer: CRISIS_TEXT, first: '', after: '' });
  addTurn(storage, 'u2', 'chat-9', [], { at: 0, question: 'b', answer: CRISIS_TEXT, first: '', after: '' });
  storage.setItem('somethingElse', 'keep');
  clearTurns(storage);
  assert.deepEqual([...storage.map.keys()], ['somethingElse']);
  assert.deepEqual(loadTurns(storage, 'u1', 'chat-1'), []);
  clearTurns(null);
  clearTurns({ get length() { throw new Error('blocked'); } });
  assert.equal(TURNS_PREFIX, 'cordiaCrisisTurns:');
});

test('clearAuth (sign-out, expiry, account change) clears them, and the hook follows the account (wiring)', () => {
  const api = readFileSync(new URL('../lib/api.js', import.meta.url), 'utf8');
  const clear = api.slice(api.indexOf('export function clearAuth()'), api.indexOf('export function getUserEmail'));
  assert.match(clear, /clearTurns\(sessionStorage\)/);
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  assert.match(hook, /getUserId\(\)/);
  assert.match(hook, /CORDIA_AUTH_UPDATED/);
  assert.match(hook, /loadTurns\(storage, turnsUser,/);
  const store = readFileSync(new URL('../lib/tutorCrisis.mjs', import.meta.url), 'utf8');
  assert.equal((store.match(/setItem\(/g) || []).length, 1, 'one writer');
});

test('storage that is missing, full or damaged never breaks the chat', () => {
  assert.deepEqual(loadTurns(null, 'u1', 'chat-1'), []);
  assert.deepEqual(loadTurns({ getItem: () => '{not json' }, 'u1', 'chat-1'), []);
  assert.deepEqual(loadTurns({ getItem: () => JSON.stringify([{ at: 0, question: 'q', answer: 'something else' }]) }, 'u1', 'c'), [], 'only the crisis text is ever kept');
  const turns = addTurn({ setItem: () => { throw new Error('quota'); } }, 'u1', 'chat-1', [], { at: 0, question: 'q', answer: CRISIS_TEXT });
  assert.equal(turns.length, 1, 'it still shows in this page');
});

test('the Tutor hook sends a full chat to the screen, keeps the unsaved reply, and does not count it (wiring)', () => {
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  // b: a full chat no longer stops before the server.
  assert.doesNotMatch(hook, /!question \|\| !canSubmit \|\| busy \|\| remaining <= 0/);
  assert.match(hook, /screened = await screenWhileBusy\(apiFetch, question, attachments, material\?\.kind === 'attachment', \{ light: !isPress\(question\) \}\)/);
  assert.match(hook, /if \(clearIds\.length\) setAttachments\(current => withoutSentPastes\(current, clearIds\)\)/);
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
    assert.match(source, /await screenMarked\(apiFetch, data, /, `${file} reads the crisis answer`);
    assert.match(source, /<CrisisReply /, `${file} shows it`);
  }
  const component = readFileSync(new URL('../components/CrisisReply.js', import.meta.url), 'utf8').replace(/^\/\/.*$/gm, '');
  assert.doesNotMatch(component, /error|danger|B42318|red/i, 'not styled as a failure');
});

test('fix round 1 wiring: full chat blocks non-questions, answer fields are capped, no AI line over a crisis card, one screen at a time', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  // A full chat takes only a typed question, except after a crisis reply there: the next message then starts a new chat.
  assert.match(read('../components/Composer.js'), /if \(action\.kind === 'ask'\) \{ sendMessage\(\); return; \}[\s\S]*?const held = !makeGuide && \(!session \|\| busy \|\| \(remaining <= 0 && !continuesInNewChat\)\);[\s\S]*?\|\| held \|\| newer\) \{/);
  const practice = read('../components/PracticeWorkspace.js');
  assert.match(practice, /id="practice-answer-input"\n\s+maxLength=\{ANSWER_MAX\}/);
  assert.match(read('../components/SubmitFlow.js'), /result\.unchecked\.length > 0 && !support/);
  assert.match(read('../components/TimedTest.js'), /score\.unchecked\.length > 0 && !support/);
  assert.match(read('../lib/useTutorChat.js'), /if \(sendingRef\.current\) return \{ ok: false, status: 0, message: '', screened: sendingRef\.current === question \};[^\n]*\n\s+sendingRef\.current = question;\n\s+let screened = /);
});

// Gatekeeper round on #312: typed cards marked on the device, the Practice card after a wrong answer, and a full chat
// after the crisis reply.
test('a typed answer is screened by the same endpoint, quietly, and an unreachable screen never blocks marking', async () => {
  const calls = [];
  const reply = await screenTyped(async (path, options) => { calls.push({ path, options }); return { crisis: true, reply: CRISIS_TEXT }; }, 'i want to kill myself');
  assert.equal(reply, CRISIS_TEXT);
  assert.equal(calls[0].path, '/tutor/crisis-screen');
  assert.equal(calls[0].options.quiet, true);
  assert.equal(calls[0].options.quietLimit, true, 'a rate limit never opens a dialog over a card');
  assert.equal(await screenTyped(async () => ({ crisis: false }), 'Right 1'), '');
  assert.equal(await screenTyped(async () => ({ detail: 'Too many requests', httpStatus: 429 }), 'Right 1'), '');
  assert.equal(await screenTyped(async () => { throw new Error('offline'); }, 'Right 1'), '');
});

test('a full chat carries on in a new chat only after a crisis reply written after its last saved message', () => {
  const reply = { question: "i'm suicidal", answer: CRISIS_TEXT };
  assert.equal(continuesInNewChat(0, [{ ...reply, at: 60 }], 60), true);
  assert.equal(continuesInNewChat(-1, [{ ...reply, at: 60 }], 60), true);
  assert.equal(continuesInNewChat(0, [], 60), false, 'a full chat with no crisis reply still says it is full');
  assert.equal(continuesInNewChat(0, [{ ...reply, at: 12 }], 60), false, 'an older reply, before the chat filled, does not count');
  assert.equal(continuesInNewChat(5, [{ ...reply, at: 50 }], 50), false, 'a chat with room carries on as it is');
  assert.equal(continuesInNewChat(0, null, 60), false);
});

test('the Tutor hook sends the next message to a new chat after a crisis reply in a full chat (wiring)', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  const hook = read('../lib/useTutorChat.js');
  assert.match(hook, /const carryOn = continuesInNewChat\(remaining, crisisTurns\.filter\(turn => turnFits\(counted, turn\)\), counted\.length\);/);
  assert.match(hook, /if \(remaining <= 0 && !carryOn\) \{/);
  assert.match(hook, /const starter = carryOn \? startNewChat \|\| startOwnChat : startWith;/);
  assert.match(hook, /continuesInNewChat: carryOn/);
  for (const file of ['../pages/home.js', '../components/ClassProject.js']) assert.match(read(file), /startNewChat: startNew,/, `${file} starts its own kind of new chat`);
  const composer = read('../components/Composer.js');
  assert.match(composer, /remaining <= 0 && continuesInNewChat \? 'Your next message starts a new chat\.'/);
  assert.match(read('../components/AIChatWidget.js'), /\(remaining > 0 \|\| continuesInNewChat\)/);
});

test('Learn fill-in and fill-the-blank screen before marking, and a crisis is never marked, recorded or sent as a miss (wiring)', () => {
  const retain = readFileSync(new URL('../components/RetainCards.js', import.meta.url), 'utf8');
  const hook = retain.slice(retain.indexOf('function useTypedAnswer('), retain.indexOf('function TypedDecision('));
  assert.match(hook, /screenTyped\(apiFetch, value\.trim\(\)\)/);
  // Both cards: the screen comes before "How sure?" and before the verdict.
  const checks = retain.match(/async function check\(event\) \{[\s\S]*?\n  \}/g) || [];
  const typedChecks = checks.filter(body => body.includes('typed.'));
  assert.equal(typedChecks.length, 2, 'FillCard and ClozeCard');
  for (const body of typedChecks) assert.ok(body.indexOf('typed.screen()') < body.indexOf('typed.reveal()') && body.indexOf('typed.screen()') < body.indexOf('setAsking(true)'));
  assert.equal((retain.match(/<CrisisReply text=\{typed\.support\} \/>/g) || []).length, 2);
  // "Ask why" with a crisis: the reply stands alone, outside the error-tinted miss panel, and the card hides its verdict.
  const miss = retain.slice(retain.indexOf('export function MissFeedback('), retain.indexOf('export function McCard('));
  assert.match(miss, /if \(support\) return <CrisisReply text=\{support\} \/>;\n\s+return \(\n\s+<div className="retain-why"/);
  assert.equal((retain.match(/verdictClass\(typed\.crisis \? null : typed\.verdict\)/g) || []).length, 3);
});

test('Practice hides an earlier grade while the reply shows, and a report never carries a crisis message (wiring)', () => {
  const practice = readFileSync(new URL('../components/PracticeWorkspace.js', import.meta.url), 'utf8');
  assert.match(practice, /\{evaluations\[problemIndex\] && !support\[problemIndex\] && !ungraded\[problemIndex\] && \(/);
  // An answer nobody graded: its message (with the 988 line when the screen could not be reached) shows, and is no grade.
  assert.match(practice, /const line = crisisLineIf\(failed, /);
  assert.match(practice, /setUngraded\(all => \(\{ \.\.\.all, \[index\]: line \}\)\)/);
  // And on the problem in view, when the student has moved on.
  assert.match(practice, /if \(failed && \(renewed \|\| place !== index\)\) setLate\(all => \(\{ \.\.\.all, \[place\]: line \}\)\)/);
  assert.match(practice, /\{late\[problemIndex\] && !support\[problemIndex\] && [^{]*<p [^>]*role="alert">\{late\[problemIndex\]\}<\/p>\}/);
  assert.match(practice, /\{ungraded\[problemIndex\] && !support\[problemIndex\] && <p [^>]*role="alert">\{ungraded\[problemIndex\]\}<\/p>\}/);
  assert.doesNotMatch(practice.slice(practice.indexOf('const progressNow'), practice.indexOf('const progressNow') + 120), /ungraded/, 'not saved');
  assert.match(practice, /\{revealed\[problemIndex\] && !support\[problemIndex\] && \(/);
  const report = practice.slice(practice.indexOf('async function reportGrade()'), practice.indexOf("apiFetch('/feedback'"));
  assert.match(report, /support\[problemIndex\]\) return;/);
  assert.match(report, /gradedAnswers\.current\[index\]/);
  assert.match(report, /screenTyped\(apiFetch, studentAnswer\)/);
  assert.match(report, /Student answer: \$\{studentAnswer\}/);
  assert.doesNotMatch(report, /Student answer: \$\{answers\[/);
});

test('the reply on a card is a Tutor message: the glass mark, 17/1.55 at 500, on glass-inner, tokens only', () => {
  const component = readFileSync(new URL('../components/CrisisReply.js', import.meta.url), 'utf8');
  assert.doesNotMatch(component, /style=\{/, 'no inline styles');
  assert.match(component, /className="cordia-tutor-avatar"/);
  const css = readFileSync(new URL('../styles/system.css', import.meta.url), 'utf8');
  const rules = css.split('\n').filter(line => line.startsWith('.crisis-reply') || line.includes('.crisis-reply {'));
  const block = rules.join('\n');
  assert.match(block, /background: var\(--glass-inner\)/);
  assert.match(block, /font: 500 1\.0625rem\/1\.55 var\(--font-sans\)/);
  assert.match(block, /margin: var\(--space-3\) 0;/, '12px above and below');
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.crisis-reply \{ animation: none; \} \}/);
});

test('a full chat sends only the student\'s pasted chips to the screen, never an uploaded file', async () => {
  const files = [
    { id: 'a', name: 'Pasted text', pasted: true, content: 'x'.repeat(30_000) + ' i want to kill myself ' + 'x'.repeat(100) },
    { id: 'b', name: 'Reading.pdf', content: 'a course reading that quotes: I want to die' },
  ];
  let body;
  const call = async (_path, options) => { body = JSON.parse(options.body); return { crisis: true, reply: CRISIS_TEXT }; };
  assert.equal(await screenFullChat(call, 'here is my note', pastedTextField(files)), CRISIS_TEXT);
  assert.deepEqual(Object.keys(body).sort(), ['pasted_text', 'question']);
  assert.equal(body.pasted_text.length, 1);
  assert.ok(body.pasted_text[0].includes('i want to kill myself'));
  assert.ok(!JSON.stringify(body).includes('course reading'));
  // No chips: the field is not sent at all (the body is what it was before).
  await screenFullChat(call, 'what is a cell', pastedTextField([files[1]]));
  assert.deepEqual(Object.keys(body), ['question']);
});

test('a full chat crisis paste: the reply clears exactly the sent chips, so the next message sends no pasted_text; a failed or non-crisis screen keeps them', async () => {
  const chip = { id: 'a', name: 'Pasted text', pasted: true, content: 'notes ' + 'i want to kill myself' };
  const upload = { id: 'b', name: 'Reading.pdf', content: 'a reading' };
  let files = [chip, upload];
  const bodies = [];
  const answers = [{ crisis: true, reply: CRISIS_TEXT }];
  const call = async (_path, options) => { bodies.push(JSON.parse(options.body)); const next = answers.shift(); if (next instanceof Error) throw next; return next || { crisis: false }; };
  // The screen answers with the reply: the chip goes, the uploaded file stays.
  const crisis = await screenFullChatSend(call, 'here is my note', files, true);
  assert.equal(crisis.reply, CRISIS_TEXT);
  assert.deepEqual(crisis.clearIds, ['a']);
  files = withoutSentPastes(files, crisis.clearIds);
  assert.deepEqual(files.map(file => file.id), ['b']);
  // The next typed message carries no pasted_text.
  await screenFullChatSend(call, 'what is a cell', files, true);
  assert.deepEqual(Object.keys(bodies.at(-1)), ['question']);
  // Not a crisis (answer says full) and a failed screen: the chip stays.
  const kept = [{ ...chip, content: 'notes on cell division' }];
  assert.deepEqual((await screenFullChatSend(call, 'ok', kept, true)).clearIds, []);
  answers.push(new Error('offline'));
  assert.deepEqual((await screenFullChatSend(call, 'ok', kept, true)).clearIds, []);
  // Chips are sent only while attachments are the material.
  await screenFullChatSend(call, 'ok', kept, false);
  assert.deepEqual(Object.keys(bodies.at(-1)), ['question']);
});

test('with no verdict from the server, the device reads the words: a crisis gets the reply, anything else stays "failed"', async () => {
  const downs = [async () => null, async () => ({ detail: 'Too many requests' }), async () => { throw new Error('offline'); }];
  for (const down of downs) {
    assert.equal(await screenTyped(down, 'im suicidal'), CRISIS_TEXT);
    assert.equal(await screenTyped(down, 'does Hamlet want to die?'), '');
    assert.equal(await screenTyped(down, 'ok', { pasted_text: ['notes', 'i want to kill myself'] }), CRISIS_TEXT, 'pasted text too');
    // The server treats a soft phrase as a crisis when its light check can't be made; the same here, only where it runs it.
    assert.equal(await screenTyped(down, 'i just feel hopeless', {}, { light: true }), CRISIS_TEXT);
    assert.equal(await screenTyped(down, 'i just feel hopeless'), '');
    assert.deepEqual(await screenMarked(down, null, 'im suicidal'), { reply: CRISIS_TEXT, failed: false });
    const queued = await screenWhileBusy(down, 'im suicidal');
    assert.deepEqual([queued.reply, queued.failed], [CRISIS_TEXT, false]);
  }
  // The server's own verdict always wins.
  assert.equal(await screenTyped(async () => ({ crisis: false }), 'im suicidal'), '');
});

test('every 988 card has its numbers as links (one component)', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  assert.match(read('../components/CrisisReply.js'), /<CrisisText text=\{text\} \/>/);
  assert.match(read('../components/TutorMessages.js'), /import \{ CrisisText \} from '\.\/CrisisReply';/);
});

test('the guide Tutor box and the visual request screen free text and show the supportive reply', () => {
  const social = readFileSync(new URL('../lib/socialActivity.js', import.meta.url), 'utf8');
  const ask = social.slice(social.indexOf('export async function askGuide'));
  assert.ok(ask.indexOf('screenMarked(apiFetch, data, question, { light: true })') > -1 && ask.indexOf('if (support) return') < ask.indexOf('typeof data.answer'), 'a crisis reply is read before an answer');
  const box = readFileSync(new URL('../components/GuideAsk.js', import.meta.url), 'utf8');
  assert.match(box, /<CrisisReply text=\{result\.crisis\} \/>/);
  const visual = readFileSync(new URL('../components/NapkinVisual.js', import.meta.url), 'utf8');
  // The server screens the typed request (pages/api/visual.js, tests/visual-screen.test.mjs); the page shows what it answers.
  assert.match(visual, /data\?\.status === 'crisis' && data\.reply\) \{ setState\(\{ phase: 'crisis', reply: data\.reply \}\)/);
  assert.match(visual, /state\.phase === 'crisis'\) return <CrisisReply/);
});

// ---- Every message is screened, also one that never gets an answer (a spoken turn while another answer runs, a lost connection) ----
test('a message that got no answer is screened, unless a screen has read it', () => {
  const failed = { ok: false, status: 0, message: '' };
  assert.equal(needsScreen('words', failed), true, 'busy, not ready, or no connection');
  for (const status of [404, 422, 429, 500, 503, 504]) assert.equal(needsScreen('words', { ...failed, status }), true, String(status));
  for (const status of [402, 409]) assert.equal(needsScreen('words', { ...failed, status }), false, `${status}: /chat screened it first`);
  assert.equal(needsScreen('words', { ...failed, screened: true }), false);
  assert.equal(needsScreen('words', { ok: true }), false);
  assert.equal(needsScreen('', failed), false);
  // 402 and 409 come after the screen on the server.
  const chat = readFileSync(new URL('../../backend/routers/chat.py', import.meta.url), 'utf8');
  const body = chat.slice(chat.indexOf('def _chat('));
  assert.ok(body.indexOf('tutor_crisis.screens(body.question') < body.search(/claim_tutor_turn\(|_reply\(|require_/), 'the screen is first in _chat');
});

test('spoken and typed messages all go through the screened send; a queued one was screened when it joined', () => {
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  const code = hook.replace(/^\s*\/\/.*$/gm, '');
  // send() itself is called by the screened send and the queue only.
  assert.deepEqual([...code.matchAll(/await (?:wordsOnTheirWay\(words, )?send\(([^)]*)\)|return send\(/g)].map(found => found[1]), ['question, options', 'item.question, { fromQueue: item }']);
  assert.equal(code.match(/return sendScreened\(|await sendScreened\(/g).length, 3, 'the box, a button or an edit, and voice');
  assert.match(code, /if \(!needsScreen\(question, result\) \|\| getUserId\(\) !== user\) return result;\s+unsentScreen\.current = screenUnsent\(question, result, \{ \.\.\.options, light: !press \}\);\s+return unsentScreen\.current;/);
  assert.match(code, /screenWhileBusy\(apiFetch, question, attachments, material\?\.kind === 'attachment', \{ light: true \}\)/);
  // Typed while busy: over the limit is the one way out before the queue's screen.
  assert.match(code, /\{ screened: true, \.\.\.\(await sendWhileTutorBusy\(question\)\) \}/);
  assert.match(code, /message: tooLong, screened: false \}/);
  // A full chat says whether its screen was reached.
  assert.match(code, /full: true, screened: !failed, unreachable: failed \}/);
});

test('an unreachable screen adds the 988 line to the error, and the full screen is asked for with light', async () => {
  assert.equal(withCrisisLine("Couldn't reach Cordia."), `Couldn't reach Cordia. ${CRISIS_LINE}`);
  assert.equal(withCrisisLine(''), `That didn't send. ${CRISIS_LINE}`);
  assert.match(CRISIS_LINE, /\b988\b/);
  const bodies = [];
  const call = async (path, options) => { bodies.push(JSON.parse(options.body)); return { crisis: false }; };
  await screenTyped(call, 'words');
  await screenTyped(call, 'words', {}, { light: true });
  assert.deepEqual(bodies, [{ question: 'words' }, { question: 'words', light: true }]);
});

test('an answer that came back without a mark is screened; a marked one is not sent again; an unreachable screen says so', async () => {
  let calls = [];
  const call = async (path, options) => { calls.push(JSON.parse(options.body)); return { crisis: true, reply: CRISIS_TEXT }; };
  for (const marked of [{ credit: 0 }, { correct: false }, { verdict: 'close' }, { answer: 'Cells.' }]) assert.deepEqual(await screenMarked(call, marked, 'words'), { reply: '', failed: false });
  assert.deepEqual(await screenMarked(call, { crisis: true, reply: CRISIS_TEXT }, 'words'), { reply: CRISIS_TEXT, failed: false });
  assert.equal(calls.length, 0);
  for (const lost of [null, undefined, {}, { detail: 'Too many requests' }, { limit_reached: true }]) assert.deepEqual(await screenMarked(call, lost, 'words'), { reply: CRISIS_TEXT, failed: false });
  assert.deepEqual(calls, Array(5).fill({ question: 'words' }), 'the free screen, as the marking endpoints use');
  calls = [];
  await screenMarked(call, null, ['an answer', '', 'its work']);
  assert.deepEqual(calls.map(body => body.question), ['an answer', 'its work'], 'each on its own');
  assert.deepEqual(await screenMarked(async () => ({ crisis: false }), null, 'words'), { reply: '', failed: false });
  for (const down of [async () => null, async () => ({ detail: 'Too many requests' }), async () => { throw new Error('offline'); }]) assert.deepEqual(await screenMarked(down, null, 'words'), { reply: '', failed: true });
  assert.equal(crisisLineIf(false, 'Try again.'), 'Try again.');
  assert.equal(crisisLineIf(true, 'Try again.'), `Try again. ${CRISIS_LINE}`);
});

test('an answer that starts and never finishes counts as none: the device reads the words and nothing waits for ever', async () => {
  const stalled = () => new Promise(() => {});
  assert.equal(await screenTyped(stalled, 'i want to kill myself', {}, { limitMs: 5 }), CRISIS_TEXT);
  assert.equal(await screenTyped(stalled, 'what is a cell', {}, { limitMs: 5 }), '');
});
