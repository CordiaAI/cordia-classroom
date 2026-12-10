import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CRISIS_TEXT, FULL_CHAT_MESSAGE, TURNS_PREFIX, addTurn, clearTurns, continuesInNewChat, crisisReply, isUnsavedCrisisReply, loadTurns, screenFullChat, screenTyped, turnsKeyFor, withTurns } from '../lib/tutorCrisis.mjs';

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

test('kept turns survive a reload for the same account and chat only, and stay bounded', () => {
  const storage = memory();
  let turns = loadTurns(storage, 'u1', 'chat-1');
  assert.deepEqual(turns, []);
  turns = addTurn(storage, 'u1', 'chat-1', turns, { at: 0, question: 'a', answer: CRISIS_TEXT });
  assert.deepEqual(loadTurns(storage, 'u1', 'chat-1'), turns, 'after a reload');
  assert.deepEqual(loadTurns(storage, 'u1', 'chat-2'), [], 'another chat does not show it');
  assert.deepEqual(loadTurns(storage, 'u2', 'chat-1'), [], 'another account never sees it');
  assert.deepEqual([...storage.map.keys()], ['cordiaCrisisTurns:u1:chat-1'], 'keyed to the account and the chat');
  for (let i = 0; i < 40; i += 1) turns = addTurn(storage, 'u1', 'chat-1', turns, { at: i, question: String(i), answer: CRISIS_TEXT });
  assert.equal(loadTurns(storage, 'u1', 'chat-1').length, 30);
});

test('with no signed-in account nothing is read or written', () => {
  const storage = memory();
  const turns = addTurn(storage, '', 'chat-1', [], { at: 0, question: 'a', answer: CRISIS_TEXT });
  assert.equal(turns.length, 1, 'it still shows in this page');
  assert.equal(storage.map.size, 0);
  storage.map.set('cordiaCrisisTurns::chat-1', JSON.stringify(turns));
  assert.deepEqual(loadTurns(storage, '', 'chat-1'), []);
});

test('sign-out clears every kept turn, any account, and nothing else', () => {
  const storage = memory();
  addTurn(storage, 'u1', 'chat-1', [], { at: 0, question: 'a', answer: CRISIS_TEXT });
  addTurn(storage, 'u2', 'chat-9', [], { at: 0, question: 'b', answer: CRISIS_TEXT });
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

test('fix round 1 wiring: full chat blocks non-questions, answer fields are capped, no AI line over a crisis card, one screen at a time', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  // A full chat takes only a typed question, except after a crisis reply there: the next message then starts a new chat.
  assert.match(read('../components/Composer.js'), /remaining <= 0 && !continuesInNewChat && action\.kind !== 'ask'\) return;/);
  const practice = read('../components/PracticeWorkspace.js');
  assert.match(practice, /id="practice-answer-input"\n\s+maxLength=\{4000\}/);
  assert.match(practice, /aria-label="Typed work"\n\s+maxLength=\{6000\}/);
  assert.match(read('../components/SubmitFlow.js'), /result\.unchecked\.length > 0 && !support/);
  assert.match(read('../components/TimedTest.js'), /score\.unchecked\.length > 0 && !support/);
  assert.match(read('../lib/useTutorChat.js'), /if \(sendingRef\.current\) return \{ ok: false, status: 0, message: '' \};\n\s+sendingRef\.current = true;\n\s+let reply = '';/);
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
  assert.match(hook, /const carryOn = continuesInNewChat\(remaining, crisisTurns, counted\.length\);/);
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
  assert.match(practice, /\{evaluations\[problemIndex\] && !support\[problemIndex\] && \(/);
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

// Gatekeeper round 3 on #312: kept turns belong to one chat, by its own id; the follow-up chat reloads cleanly; the
// typed cards' Check button never changes size.
test('a kept turn is filed under the chat’s own id, never under the session id every chat shares', () => {
  assert.equal(turnsKeyFor('chat-7', 'session-1'), 'chat-7');
  assert.equal(turnsKeyFor('session-1', 'session-1'), '', 'a chat listed under the session id (no row yet) keeps nothing');
  assert.equal(turnsKeyFor(null, 'session-1'), '');
  assert.equal(turnsKeyFor(undefined, 'session-1'), '');
  assert.equal(turnsKeyFor('', 'session-1'), '');
  assert.equal(turnsKeyFor('chat-7', undefined), 'chat-7');
  // Two chats of one student (one session): each reads only its own.
  const storage = memory();
  addTurn(storage, 'u1', turnsKeyFor('chat-a', 's1'), [], { at: 4, question: "i'm suicidal", answer: CRISIS_TEXT });
  assert.equal(loadTurns(storage, 'u1', turnsKeyFor('chat-a', 's1')).length, 1);
  assert.deepEqual(loadTurns(storage, 'u1', turnsKeyFor('chat-b', 's1')), [], 'a later chat shows none of it');
  assert.deepEqual(loadTurns(storage, 'u1', turnsKeyFor('s1', 's1')), []);
});

test('the hook reads and writes kept turns under one chat id only, and the follow-up files under the NEW chat (wiring)', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  const hook = read('../lib/useTutorChat.js');
  assert.match(hook, /const turnsKey = turnsKeyFor\(shownChatId !== undefined \? shownChatId : session\?\.live_chat_id, session\?\.id\);/);
  assert.match(hook, /setCrisisTurns\(loadTurns\(storage, turnsUser, turnsKey\)\);\n\s+\}, \[turnsUser, turnsKey\]\);/);
  assert.equal((hook.match(/loadTurns\(/g) || []).length, 2, 'one read for the chat shown, one inside the write');
  assert.doesNotMatch(hook, /loadTurns\(storage, turnsUser, session\?\.id\)|keepCrisisTurn\(current\.id|keepCrisisTurn\(\[/);
  assert.match(hook, /keyNow = turnsKeyFor\(started\.chatId \?\? current\.live_chat_id, current\.id\);/);
  assert.match(hook, /if \(lastCrisis\) \{\n\s+keepCrisisTurn\(keyNow, 0, lastCrisis\.question, lastCrisis\.answer, \{ show: false \}\);\n\s+setCrisisTurns\(\[lastCrisis\]\);/);
  assert.match(hook, /keepCrisisTurn\(keyNow, \(current\.messages \|\| \[\]\)\.length, question, data\.answer\)/);
  assert.match(hook, /return \{ session: next, chatId: next\.live_chat_id \};/);
  for (const file of ['../pages/home.js', '../components/ClassProject.js']) {
    const page = read(file);
    assert.match(page, /shownChatId: chat\?\.id \|\| '',/, `${file} names the chat it shows`);
    assert.equal((page.match(/return \{ session: result\.session, chatId: /g) || []).length, 2, `${file} says which chat each start went to`);
  }
});

test('the chat page checks it is the same conversation on the saved messages, not the kept turns (wiring)', () => {
  const home = readFileSync(new URL('../pages/home.js', import.meta.url), 'utf8');
  assert.match(home, /const savedNow = tutor\.session\?\.messages \|\| \[\];/);
  assert.match(home, /sameConversation\(seen\.current \|\| chat\.messages, savedNow\)/);
  assert.doesNotMatch(home, /sameConversation\([^)]*sessionMessages\)/);
});

test('the typed cards keep the Check label while the answer is screened (no layout shift)', () => {
  const retain = readFileSync(new URL('../components/RetainCards.js', import.meta.url), 'utf8');
  const typed = retain.slice(retain.indexOf('export function FillCard('), retain.indexOf('export function MatchingCard('));
  assert.doesNotMatch(typed, /Checking…/);
  assert.equal((typed.match(/aria-busy=\{typed\.screening \|\| undefined\}>Check<\/button>/g) || []).length, 2);
});
