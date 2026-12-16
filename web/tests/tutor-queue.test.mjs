// H2 (Jude 2026-12-11) and H2b (the safety review, 2026-12-16): a message sent while a Tutor turn is running is never dropped.
// It is crisis-screened at once and queued, shown as pending, and sent when the running turn ends. lib/tutorQueue.mjs holds
// the logic (createSendQueue is what lib/useTutorChat.js drives); these tests run that real logic with a fake server, a fake
// clock and the browser's storage stand-in. The few checks of the hook's and thread's source only confirm the wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

class FakeStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
  dump() { return [...this.map.entries()]; }
}
globalThis.localStorage = new FakeStorage();
globalThis.sessionStorage = new FakeStorage();

const queueModule = await import('../lib/tutorQueue.mjs');
const { BACKOFF_MS, MAX_ATTEMPTS, MAX_QUEUED, NOT_SENT, NOT_SENT_FULL, STORE_PREFIX, applyResult, busyHint, createSendQueue,
  queuedItem, queueKey, anchorOf, chatKeyFor, refusedShown, screenWhileBusy, sendWhileBusy, showsStandingReply, withRestored } = queueModule;
const { CRISIS_TEXT } = await import('../lib/tutorCrisis.mjs');
const browserStore = await import('../lib/browserStore.mjs');

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const CRISIS_LINE = 'I want to end my life';
const tick = async () => { for (let n = 0; n < 6; n += 1) await new Promise(resolve => setImmediate(resolve)); };

// The crisis screen's server: POST /tutor/crisis-screen. `down` makes every call fail the way apiFetch does (null).
function server() {
  const state = { screens: [], down: false };
  const apiFetch = async (path, options) => {
    const { question } = JSON.parse(options.body);
    state.screens.push(question);
    if (state.down) return null;
    return question === CRISIS_LINE ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false };
  };
  return { state, apiFetch };
}

const storeOver = storage => ({
  get: key => storage.getItem(key),
  set: (key, value) => storage.setItem(key, value),
  remove: key => storage.removeItem(key),
});

// A student's tab around the real queue. `busy` is the Tutor's turn; `outcome(item)` is what sending a queued message does.
function tab({ user = 'u1', chat = 's1', storage = new FakeStorage(), outcome = () => ({ ok: true }), chatFull = false, busy = false } = {}) {
  const fake = server();
  const clock = { now: 1_000_000, timers: [] };
  const state = { busy, delivered: [], user, storage, fake, clock };
  state.queue = createSendQueue({
    screen: text => screenWhileBusy(fake.apiFetch, text, [], false),
    deliver: async item => { state.delivered.push(item.question); return outcome(item); },
    isIdle: () => !state.busy,
    store: storeOver(storage),
    userId: () => state.user,
    now: () => clock.now,
    schedule: (run, ms) => { const timer = { run, at: clock.now + ms }; clock.timers.push(timer); return () => { timer.dead = true; }; },
  });
  state.queue.attach(chat);
  state.send = question => state.queue.submit(question, { chatFull });
  // The running turn ends: the Tutor is idle and the queue is nudged, as the hook's effect does.
  state.endTurn = async () => { state.busy = false; state.queue.pump(); await tick(); };
  // Time passes: every timer that is due fires.
  state.advance = async ms => {
    clock.now += ms;
    for (const timer of clock.timers.filter(each => !each.dead && each.at <= clock.now)) { timer.dead = true; timer.run(); }
    await tick();
  };
  return state;
}

// ---- Item 1: the crisis screen runs BEFORE any queue check ----

test('H2b 1: a crisis line sent with three messages already waiting gets the 988 reply, not "three are waiting"', async () => {
  const student = tab();
  student.busy = true;
  for (let n = 0; n < MAX_QUEUED; n += 1) assert.equal((await student.send(`waiting ${n}`)).queued, true);
  const outcome = await student.send(CRISIS_LINE);
  assert.equal(outcome.crisis, CRISIS_TEXT);
  assert.match(outcome.crisis, /988/);
  assert.equal(outcome.limit, undefined, 'a full queue never turns a crisis line away');
  assert.equal(student.queue.getSnapshot().queued.length, MAX_QUEUED, 'the crisis line was not queued');
  // and a normal message is still refused, with the notice
  assert.deepEqual(await student.send('one too many'), { limit: true });
});

test('H2b 1: sendWhileBusy screens before it looks at the limit', async () => {
  const order = [];
  const outcome = await sendWhileBusy({
    question: CRISIS_LINE, getQueue: () => { order.push('queue'); return [1, 2, 3]; }, setQueue: () => order.push('set'),
    screen: async () => { order.push('screen'); return { reply: CRISIS_TEXT, failed: false }; },
  });
  assert.deepEqual(outcome, { crisis: CRISIS_TEXT });
  assert.deepEqual(order, ['screen']);
});

test('every message sent while busy is screened before it is queued, and a full chat still shows a crisis reply', async () => {
  const student = tab();
  student.busy = true;
  await student.send('second');
  await student.send(CRISIS_LINE);
  assert.deepEqual(student.fake.state.screens, ['second', CRISIS_LINE]);
  const full = tab({ chatFull: true });
  full.busy = true;
  assert.equal((await full.send(CRISIS_LINE)).crisis, CRISIS_TEXT);
  assert.deepEqual(await full.send('hello'), { full: true });
});

// ---- Queue basics (H2) ----

test('busy plus three normal sends: all three are queued, and go out in order as the turn ends', async () => {
  const student = tab();
  student.busy = true;
  const results = [await student.send('second'), await student.send('third'), await student.send('fourth')];
  assert.deepEqual(results.map(result => result.queued), [true, true, true]);
  assert.deepEqual(student.queue.getSnapshot().queued.map(item => item.question), ['second', 'third', 'fourth']);
  assert.deepEqual(student.delivered, [], 'nothing goes out while the Tutor is busy');
  await student.endTurn();
  assert.deepEqual(student.delivered, ['second', 'third', 'fourth']);
  assert.equal(student.queue.getSnapshot().queued.length, 0);
});

test('rapid sends racing the screen call all land in the queue, in order', async () => {
  const student = tab();
  student.busy = true;
  const results = await Promise.all(['a', 'b', 'c'].map(text => student.send(text)));
  assert.ok(results.every(result => result.queued));
  assert.deepEqual(student.queue.getSnapshot().queued.map(item => item.question), ['a', 'b', 'c']);
});

// ---- Item 2: a queued message reaching a chat that filled up is given back visibly ----

test('H2b 2: a queued message that reaches a full chat is shown as "Not sent", with its text, not dropped', async () => {
  const student = tab({ outcome: () => ({ ok: false, full: true }) });
  student.busy = true;
  await student.send('please explain tempo');
  await student.endTurn();
  const shown = student.queue.getSnapshot();
  assert.equal(shown.queued.length, 0);
  assert.equal(shown.failed.length, 1);
  assert.equal(shown.failed[0].question, 'please explain tempo');
  assert.equal(shown.failed[0].reason, 'full');
  assert.match(NOT_SENT_FULL, /^Not sent: this chat is full/);
  assert.match(read('components/TutorMessages.js'), /item\.reason === 'full' \? NOT_SENT_FULL : NOT_SENT/, 'the thread shows that notice');
  assert.match(read('lib/useTutorChat.js'), /message: FULL_CHAT_MESSAGE, full: true/, 'the hook reports a full chat to the queue');
});

// ---- Item 3: a queued message is never discarded because the box has new text ----

test('H2b 3: a message that cannot send after every try stays as "Didn\'t send" and goes back AFTER what was typed since', async () => {
  const student = tab({ outcome: () => ({ ok: false }) });
  student.busy = true;
  await student.send('my first question');
  await student.endTurn();
  for (const wait of BACKOFF_MS.slice(0, MAX_ATTEMPTS - 1)) await student.advance(wait + 1);
  const shown = student.queue.getSnapshot();
  assert.equal(shown.queued.length, 0);
  assert.deepEqual(shown.failed.map(item => item.question), ['my first question']);
  assert.equal(shown.failed[0].reason, 'failed');
  assert.match(NOT_SENT, /^Didn't send/);
  // The box now holds something newer: restoring adds to it, never replaces it or throws this away.
  const restored = student.queue.restore(shown.failed[0].id);
  assert.equal(withRestored('something I typed meanwhile', restored), 'something I typed meanwhile\n\nmy first question');
  assert.equal(withRestored('', restored), 'my first question');
  assert.equal(student.queue.getSnapshot().failed.length, 0);
});

test('H2b 3: leaving the chat keeps its waiting message; it is there again on return and sends in its own chat only', async () => {
  const student = tab({ chat: 's1' });
  student.busy = true;
  await student.send('for chat one');
  student.queue.attach('s2');
  assert.equal(student.queue.getSnapshot().queued.length, 0, "chat two does not show chat one's pending message");
  await student.endTurn();
  assert.deepEqual(student.delivered, [], "chat one's message is not sent into chat two");
  student.queue.attach('s1');
  await tick();
  assert.deepEqual(student.delivered, ['for chat one']);
});

test('H2b 3: a message screened while the student moved to another chat is not queued in the wrong one', async () => {
  const student = tab({ chat: 's1' });
  student.busy = true;
  const pending = student.send('typed in chat one');
  student.queue.attach('s2');
  assert.deepEqual(await pending, { switched: true });
  assert.equal(student.queue.getSnapshot().queued.length, 0);
  student.queue.attach('s1');
  assert.equal(student.queue.getSnapshot().queued.length, 0, 'not in chat one either: its text stays in the box');
});

test('H2b 3: dismiss lets a "Didn\'t send" message go, and only then', async () => {
  const student = tab({ outcome: () => ({ ok: false, full: true }) });
  student.busy = true;
  await student.send('x');
  await student.endTurn();
  const [item] = student.queue.getSnapshot().failed;
  assert.equal(student.storage.dump().length, 1, 'kept until the student chooses');
  student.queue.dismiss(item.id);
  assert.equal(student.queue.getSnapshot().failed.length, 0);
  assert.equal(student.storage.dump().length, 0);
});

test('applyResult: ok removes it, full and exhausted tries move it to failed, anything else waits at the front', () => {
  const item = { id: 'q1', question: 'hi', sessionId: 's1', attempts: 0, notBefore: 0 };
  const other = { id: 'q2', question: 'later', sessionId: 's1', attempts: 0, notBefore: 0 };
  assert.deepEqual(applyResult({ queued: [item, other], failed: [] }, 'q1', { ok: true }).queued.map(each => each.id), ['q2']);
  assert.equal(applyResult({ queued: [item], failed: [] }, 'q1', { ok: false, full: true }, 5).failed[0].reason, 'full');
  const again = applyResult({ queued: [item, other], failed: [] }, 'q1', { ok: false }, 5000);
  assert.deepEqual(again.queued.map(each => each.id), ['q1', 'q2']);
  assert.equal(again.queued[0].notBefore, 5000 + BACKOFF_MS[0]);
  const last = applyResult({ queued: [{ ...item, attempts: MAX_ATTEMPTS - 1 }], failed: [] }, 'q1', { ok: false });
  assert.equal(last.queued.length, 0);
  assert.equal(last.failed[0].question, 'hi');
});

// ---- Item 6: retries wait (1 s, 3 s), they do not fire back to back ----

test('H2b 6: a failed send is tried again after 1 s, then 3 s, not back to back', async () => {
  const student = tab({ outcome: () => ({ ok: false }) });
  student.busy = true;
  await student.send('retry me');
  await student.endTurn();
  assert.equal(student.delivered.length, 1);
  await student.advance(BACKOFF_MS[0] - 10);
  assert.equal(student.delivered.length, 1, 'not tried again before the first wait is over');
  await student.advance(20);
  assert.equal(student.delivered.length, 2);
  await student.advance(BACKOFF_MS[1] - 10);
  assert.equal(student.delivered.length, 2);
  await student.advance(20);
  assert.equal(student.delivered.length, 3);
  assert.equal(student.queue.getSnapshot().failed.length, 1, 'then it is shown as "Didn\'t send"');
});

// ---- Item 4: the queue survives a reload, per account and chat, and sign-out clears it ----

test('H2b 4: a reload brings the waiting messages back, for this account and chat only, and they still go out', async () => {
  const kept = new FakeStorage();
  const writer = tab({ storage: kept });
  writer.busy = true;
  await writer.send('private to chat one');
  assert.deepEqual(kept.dump().map(([key]) => key), [queueKey('u1', 's1')]);
  assert.equal(queueKey('u1', 's1'), `${STORE_PREFIX}u1:s1`);
  // another chat or another account does not see it
  assert.equal(tab({ storage: kept, chat: 's2' }).queue.getSnapshot().queued.length, 0);
  assert.equal(tab({ storage: kept, user: 'u2' }).queue.getSnapshot().queued.length, 0);
  // reload: a new tab over the same sessionStorage (the Tutor is idle again)
  const after = tab({ storage: kept });
  await tick();
  assert.deepEqual(after.delivered, ['private to chat one'], 'the restored message goes out once the Tutor is idle');
  assert.equal(kept.dump().length, 0, 'and leaves storage once sent');
});

test('H2b 4: a "Didn\'t send" message is kept across a reload too', async () => {
  const storage = new FakeStorage();
  const before = tab({ storage, outcome: () => ({ ok: false, full: true }) });
  before.busy = true;
  await before.send('full chat message');
  await before.endTurn();
  const after = tab({ storage });
  assert.deepEqual(after.queue.getSnapshot().failed.map(item => [item.question, item.reason]), [['full chat message', 'full']]);
});

test('H2b 4: a damaged stored value is ignored, never breaks the chat', () => {
  const storage = new FakeStorage();
  storage.setItem(queueKey('u1', 's1'), '{not json');
  assert.deepEqual(tab({ storage }).queue.getSnapshot(), { queued: [], failed: [] });
});

test('H2b 4: sign-out clears the persisted queue (the key is a declared student key) and the one in memory', async () => {
  const entry = browserStore.declaration(queueKey('u1', 's1'));
  assert.equal(entry?.kind, 'student');
  assert.equal(entry?.area, 'session');
  sessionStorage.clear();
  // written the way the hook writes it: through the registry
  const student = tab({ storage: {
    getItem: key => browserStore.storeGet('session', key),
    setItem: (key, value) => browserStore.studentSet('session', key, value),
    removeItem: key => browserStore.storeRemove('session', key),
  } });
  const stop = browserStore.onStudentReset(() => student.queue.reset()); // the hook wires the in-memory queue to sign-out
  student.busy = true;
  await student.send('waiting at sign-out');
  assert.deepEqual(sessionStorage.dump().map(([key]) => key), [queueKey('u1', 's1')]);
  assert.equal(student.queue.getSnapshot().queued.length, 1);
  browserStore.clearStudentData(); // lib/api.js clearAuth: every sign-out, expired token, other-tab sign-out and account switch
  stop();
  assert.equal(sessionStorage.dump().length, 0, 'nothing of the queue is left in sessionStorage');
  assert.deepEqual(student.queue.getSnapshot(), { queued: [], failed: [] }, 'and none is left on screen');
  assert.equal(tab({ storage: sessionStorage, user: 'u2' }).queue.getSnapshot().queued.length, 0);
  assert.match(read('lib/api.js'), /clearStudentData\(\)/, 'clearAuth is what runs it');
});

test('the queue is written only through the registry (no raw storage calls)', () => {
  assert.doesNotMatch(read('lib/tutorQueue.mjs'), /\b(?:sessionStorage|localStorage)\s*[.\[]/);
  assert.match(read('lib/useTutorChat.js'), /studentSet\('session', key, value\)/);
});

// ---- Item 5: the crisis screen could not be reached ----

test('H2b 5: when the crisis screen call fails, the message is queued and flagged so the 988 line shows with it', async () => {
  const student = tab();
  student.busy = true;
  student.fake.state.down = true;
  const outcome = await student.send('i do not know what to do anymore');
  assert.equal(outcome.queued, true);
  assert.equal(outcome.screenFailed, true);
  assert.equal(student.queue.getSnapshot().queued[0].screenFailed, true);
  // the thread shows the existing signed-off wording (CRISIS_TEXT, byte for byte the server's), written nowhere else
  assert.match(CRISIS_TEXT, /988/);
  const thread = read('components/TutorMessages.js');
  assert.match(thread, /showsStandingReply\(waiting, unsent, tutor\.unscreened\)/);
  assert.match(thread, /<TutorMessageText text=\{CRISIS_TEXT\} plain \/>/);
  // a reachable screen that says "not a crisis" does not flag it
  student.fake.state.down = false;
  assert.equal((await student.send('what is a fugue')).screenFailed, false);
  // and the flag survives a reload
  assert.equal(tab({ storage: student.storage, busy: true }).queue.getSnapshot().queued[0].screenFailed, true);
});

test('H2b 5: screenWhileBusy tells "could not reach the screen" from "not a crisis"', async () => {
  const ok = await screenWhileBusy(async () => ({ crisis: false }), 'hello', [], false);
  assert.deepEqual([ok.reply, ok.failed], ['', false]);
  for (const bad of [async () => null, async () => { throw new Error('offline'); }, async () => ({ detail: 'busy' })]) {
    const result = await screenWhileBusy(bad, 'hello', [], false);
    assert.deepEqual([result.reply, result.failed], ['', true]);
  }
  const crisis = await screenWhileBusy(async () => ({ crisis: true, reply: CRISIS_TEXT }), CRISIS_LINE, [], false);
  assert.deepEqual([crisis.reply, crisis.failed], [CRISIS_TEXT, false]);
});

test('H2b 5: the 988 line also shows when the screen fails and the message is turned away or never goes out', async () => {
  // the queue is full AND the screen is down: refused, but not silently
  const full = tab();
  full.busy = true;
  for (const line of ['one', 'two', 'three']) await full.send(line);
  full.fake.state.down = true;
  const refused = await full.send('i do not know what to do anymore');
  assert.deepEqual([refused.limit, refused.screenFailed], [true, true]);
  // the chat is full AND the screen is down
  const chat = tab({ chatFull: true });
  chat.busy = true;
  chat.fake.state.down = true;
  const closed = await chat.send('i do not know what to do anymore');
  assert.deepEqual([closed.full, closed.screenFailed], [true, true]);
  // refused with a screen that answered: no 988 line
  full.fake.state.down = false;
  assert.equal((await full.send('what is a fugue')).screenFailed, undefined);
  // a flagged message that ends as "Didn't send" keeps the line: the server never screened it either
  const flagged = { ...queuedItem('x', 's1', true) };
  const after = applyResult({ queued: [flagged], failed: [] }, flagged.id, { ok: false, full: true });
  assert.equal(showsStandingReply(after.queued, after.failed), true);
  assert.equal(showsStandingReply([], [], true), true);
  assert.equal(showsStandingReply([queuedItem('y', 's1')], []), false);
  assert.match(read('lib/useTutorChat.js'), /setRefused\(outcome\.screenFailed && \(outcome\.full \|\| outcome\.limit\) \? question : ''\)/);
});

// ---- Items 7 and 8 ----

test('H2b 7: the line under the box does not promise a guide or sheet "goes out right after"', () => {
  assert.match(busyHint('ask'), /goes out right after/);
  assert.doesNotMatch(busyHint('new-sheet'), /goes out right after/);
  assert.doesNotMatch(busyHint('guide'), /goes out right after/);
  assert.match(read('components/Composer.js'), /busyHint\(composerAction\(input, attachments\.length\)\.kind\)/);
});

test('H2b 8: pending and unsent bubbles show only in their own chat', () => {
  const thread = read('components/TutorMessages.js');
  assert.match(thread, /item\.sessionId === tutor\.queueKey/);
  assert.match(thread, /\(tutor\.queued \|\| \[\]\)\.filter\(here\)/);
});

// ---- Found in the browser (tests/qa/send-queue-check.cjs) ----

test('QA: Enter pressed twice while the crisis screen is still out queues the message once, not twice', async () => {
  const student = tab();
  student.busy = true;
  const [first, second] = await Promise.all([student.send('sent twice'), student.send('sent twice')]);
  assert.equal(first.queued, true);
  assert.deepEqual(second, { duplicate: true });
  assert.deepEqual(student.queue.getSnapshot().queued.map(item => item.question), ['sent twice']);
  assert.deepEqual(student.fake.state.screens, ['sent twice'], 'and the screen was asked once');
  // once it has been queued the same words are a new message (the box emptied; the student chose to send them again)
  assert.equal((await student.send('sent twice')).queued, true);
  await student.endTurn();
  assert.deepEqual(student.delivered, ['sent twice', 'sent twice']);
});

test('QA: the 988 line for a turned-away message shows only while its text is still in the box', () => {
  assert.equal(refusedShown('fourth message', 'fourth message'), true);
  assert.equal(refusedShown('fourth message', '  fourth message \n'), true);
  assert.equal(refusedShown('fourth message', ''), false, 'the box emptied: the line goes');
  assert.equal(refusedShown('fourth message', 'something else'), false);
  assert.equal(refusedShown('', ''), false);
  assert.match(read('lib/useTutorChat.js'), /unscreened: refusedShown\(refused, input\)/);
});

test('QA: the server has one Tutor session per account, so a chat page queue is keyed by the chat', () => {
  assert.equal(chatKeyFor({ sessionId: 's1' }), 's1');
  assert.equal(chatKeyFor({ pageChat: 'chatB', sessionId: 's1' }), 'chatB');
  assert.equal(anchorOf([{ role: 'ai', text: 'hi' }, { role: 'user', text: '  What is   a fugue?  ' }]), 'What is a fugue?');
  assert.equal(anchorOf([{ role: 'user', text: 'x' }], 'chatB'), '', 'a chat page has the chat itself: no anchor');
  assert.equal(anchorOf([]), '');
  const student = tab({ chat: chatKeyFor({ pageChat: 'chatA', sessionId: 's1' }) });
  student.busy = true;
  return student.send('for chat A').then(async () => {
    student.queue.attach(chatKeyFor({ pageChat: 'chatB', sessionId: 's1' }));
    assert.equal(student.queue.getSnapshot().queued.length, 0, "chat A's message is not shown in chat B");
    await student.endTurn();
    assert.deepEqual(student.delivered, [], 'and is not sent into chat B');
    student.queue.attach('chatA');
    await tick();
    assert.deepEqual(student.delivered, ['for chat A']);
  });
});

test('QA: on the Tutor page and panel (one session for every chat) a message waits for the conversation it was sent in', async () => {
  // both chats share the session key; the anchor is what tells them apart
  const storage = new FakeStorage();
  const student = tab({ chat: 's1', storage });
  student.queue.attach('s1', 'Question about fugues');
  student.busy = true;
  await student.send('a follow-up about fugues');
  student.queue.attach('s1', 'A different chat entirely');
  assert.equal(student.queue.getSnapshot().queued.length, 0, "chat A's message is not shown in chat B");
  await student.send('a message for chat B');
  assert.deepEqual(student.queue.getSnapshot().queued.map(item => item.question), ['a message for chat B']);
  const kept = JSON.parse(storage.getItem(queueKey('u1', 's1')));
  assert.deepEqual(kept.queued.map(item => item.question).sort(), ['a follow-up about fugues', 'a message for chat B'], "both stay stored, each under its own conversation");
  student.queue.attach('s1', 'Question about fugues');
  assert.deepEqual(student.queue.getSnapshot().queued.map(item => item.question), ['a follow-up about fugues'], 'back in chat A: its message is there again');
  await student.endTurn();
  assert.deepEqual(student.delivered, ['a follow-up about fugues'], "and only chat A's message is sent");
  const left = JSON.parse(storage.getItem(queueKey('u1', 's1')));
  assert.deepEqual(left.queued.map(item => item.question), ['a message for chat B'], "chat B's stays for chat B");
});

test('QA: the hook gives the queue that key', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /const queueKey = chatKeyFor\(\{ pageChat: chatContext\?\.key, sessionId: session\?\.id \}\)/);
  assert.match(hook, /const queueAnchor = anchorOf\(session\?\.messages, chatContext\?\.key\)/);
  assert.match(hook, /queue\.attach\(session\?\.id \? queueKey : '', queueAnchor\)/);
});

test('QA: the thread scrolls to a pending or unsent message and the 988 line under it (they showed below the fold on a phone)', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /\[messages\.length, loading, chatsOpen, waiting\.queued\.length, waiting\.failed\.length, standingShown, localError\]/);
});

test('QA: a crisis reply with messages waiting under it is scrolled to from its first line', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /isCrisisReply\(messages\.at\(-1\)\) \? \[\.\.\.container\.querySelectorAll\('\[data-crisis="true"\]'\)\]\.at\(-1\)/);
  assert.match(read('components/TutorMessages.js'), /data-crisis=\{crisis \? 'true' : undefined\}/);
});
