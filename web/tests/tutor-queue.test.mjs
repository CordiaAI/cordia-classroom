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
const { BACKOFF_MS, MAX_ATTEMPTS, MAX_QUEUED, NOT_SENT, NOT_SENT_FULL, SCREEN_LIMIT_MS, STORE_PREFIX, applyResult, busyHint, createSendQueue,
  nextRefused, parseStored, placement, queuedItem, queueKey, screenWhileBusy, sendWhileBusy, showsStandingReply, withRestored, withoutSent } = queueModule;
const { CRISIS_TEXT } = await import('../lib/tutorCrisis.mjs');
const browserStore = await import('../lib/browserStore.mjs');

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const CRISIS_LINE = 'I want to end my life';
const tick = async () => { for (let n = 0; n < 6; n += 1) await new Promise(resolve => setImmediate(resolve)); };

// The crisis screen's server: POST /tutor/crisis-screen. `down` makes every call fail the way apiFetch does (null).
function server() {
  const state = { screens: [], down: false, gate: null, answer: null };
  const apiFetch = async (path, options) => {
    const { question } = JSON.parse(options.body);
    state.screens.push(question);
    if (state.gate) await state.gate; // a screen call that is still out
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
// `chat` is the REAL id of the open chat ('' on the Tutor page and the panel: they have none), `loaded` whether it has loaded.
function tab({ user = 'u1', chat = '', loaded = true, storage = new FakeStorage(), outcome = () => ({ ok: true }), chatFull = false, busy = false, fake = server() } = {}) {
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
  state.stop = state.queue.connect();
  state.queue.open({ chatId: chat, loaded });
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
// The page is left and another opened over the same sessionStorage (a reload, or a chat opened from the list).
const reopen = (before, options = {}) => { before.stop(); return tab({ storage: before.storage, user: before.user, ...options }); };
const questions = list => list.map(item => item.question);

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
  const one = tab({ chat: 'chatA' });
  one.busy = true;
  await one.send('for chat one');
  const two = reopen(one, { chat: 'chatB' }); // chat two opens (idle)
  await tick();
  assert.equal(two.queue.getSnapshot().queued.length, 0, "chat two does not show chat one's pending message");
  assert.equal(two.queue.getSnapshot().failed.length, 0, 'nor as "Didn\'t send": its chat is known and is not this one');
  assert.deepEqual(two.delivered, [], "chat one's message is not sent into chat two");
  const back = reopen(two, { chat: 'chatA' });
  await tick();
  assert.deepEqual(back.delivered, ['for chat one'], 'back in chat one it goes out');
});

test('H2b 3: a message screened while the student moved to another chat is not queued in the wrong one', async () => {
  const student = tab({ chat: 'chatA' });
  student.busy = true;
  const pending = student.send('typed in chat one');
  student.queue.switchConversation();
  assert.deepEqual(await pending, { switched: true });
  assert.equal(student.queue.getSnapshot().queued.length, 0);
  assert.equal(student.queue.getSnapshot().failed.length, 0, 'it was screened as fine: its text stays in the box');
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

test('H2b 4: a reload brings the waiting messages back; only the chat they were sent in sends them, once, in order', async () => {
  const kept = new FakeStorage();
  const writer = tab({ storage: kept, chat: 'chatA' });
  writer.busy = true;
  await writer.send('private to chat one');
  await writer.send('and a second');
  assert.deepEqual(kept.dump().map(([key]) => key), [queueKey('u1')]);
  assert.equal(queueKey('u1'), `${STORE_PREFIX}u1`);
  assert.deepEqual(JSON.parse(kept.getItem(queueKey('u1'))).queued.map(item => item.chatId), ['chatA', 'chatA'], 'each records the real chat id');
  // another chat or another account does not send it
  assert.equal(tab({ storage: kept, chat: 'chatB', busy: true }).queue.getSnapshot().queued.length, 0);
  assert.equal(tab({ storage: kept, user: 'u2', chat: 'chatA', busy: true }).queue.getSnapshot().queued.length, 0);
  // reload into the same chat, still loading: nothing is sent, nothing is shown (H2b M-4)
  const loading = tab({ storage: kept, chat: 'chatA', loaded: false });
  await tick();
  assert.deepEqual(loading.delivered, [], 'never sent while the chat is still loading');
  // it has loaded (the Tutor is idle again)
  loading.queue.open({ chatId: 'chatA', loaded: true });
  await tick();
  assert.deepEqual(loading.delivered, ['private to chat one', 'and a second'], 'the restored messages go out once the chat has loaded, in order');
  assert.equal(kept.dump().length, 0, 'and leave storage once sent');
});

test('H2b 4: a "Didn\'t send" message is kept across a reload too', async () => {
  const storage = new FakeStorage();
  const before = tab({ storage, chat: 'chatA', outcome: () => ({ ok: false, full: true }) });
  before.busy = true;
  await before.send('full chat message');
  await before.endTurn();
  const after = reopen(before, { chat: 'chatA' });
  assert.deepEqual(after.queue.getSnapshot().failed.map(item => [item.question, item.reason]), [['full chat message', 'full']]);
});

test('H2b 4: a damaged stored value is ignored, never breaks the chat', () => {
  const storage = new FakeStorage();
  storage.setItem(queueKey('u1'), '{not json');
  assert.deepEqual(tab({ storage }).queue.getSnapshot(), { queued: [], failed: [] });
});

test('H2b 4: sign-out clears the persisted queue (the key is a declared student key) and the one in memory', async () => {
  const entry = browserStore.declaration(queueKey('u1'));
  assert.equal(entry?.kind, 'student');
  assert.equal(entry?.area, 'session');
  sessionStorage.clear();
  // written the way the hook writes it: through the registry
  const student = tab({ chat: 'chatA', storage: {
    getItem: key => browserStore.storeGet('session', key),
    setItem: (key, value) => browserStore.studentSet('session', key, value),
    removeItem: key => browserStore.storeRemove('session', key),
  } });
  const stop = browserStore.onStudentReset(() => student.queue.reset()); // the hook wires the in-memory queue to sign-out
  student.busy = true;
  await student.send('waiting at sign-out');
  assert.deepEqual(sessionStorage.dump().map(([key]) => key), [queueKey('u1')]);
  assert.equal(student.queue.getSnapshot().queued.length, 1);
  browserStore.clearStudentData(); // lib/api.js clearAuth: every sign-out, expired token, other-tab sign-out and account switch
  stop();
  assert.equal(sessionStorage.dump().length, 0, 'nothing of the queue is left in sessionStorage');
  assert.deepEqual(student.queue.getSnapshot(), { queued: [], failed: [] }, 'and none is left on screen');
  assert.equal(tab({ storage: sessionStorage, user: 'u2', chat: 'chatA', busy: true }).queue.getSnapshot().queued.length, 0);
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
  assert.match(thread, /<CrisisText text=\{CRISIS_TEXT\} \/>/); // the same words (phone-layout.test.mjs), with the numbers as links
  // a reachable screen that says "not a crisis" does not flag it
  student.fake.state.down = false;
  assert.equal((await student.send('what is a fugue')).screenFailed, false);
  // and the flag survives a reload (it shows as "Didn't send" there: the Tutor page has no chat id to confirm it against)
  assert.equal(reopen(student, { busy: true }).queue.getSnapshot().failed[0].screenFailed, true);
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
  const flagged = { ...queuedItem('x', true) };
  const after = applyResult({ queued: [flagged], failed: [] }, flagged.id, { ok: false, full: true });
  assert.equal(showsStandingReply(after.queued, after.failed), true);
  assert.equal(showsStandingReply([], [], true), true);
  assert.equal(showsStandingReply([queuedItem('y')], []), false);
  assert.match(read('lib/useTutorChat.js'), /if \(outcome\.screenFailed && \(outcome\.full \|\| outcome\.limit\)\) turnedAway\(question\)/);
});

// ---- Items 7 and 8 ----

test('H2b 7: the line under the box does not promise a guide or sheet "goes out right after"', () => {
  assert.match(busyHint('ask'), /goes out right after/);
  assert.doesNotMatch(busyHint('new-sheet'), /goes out right after/);
  assert.doesNotMatch(busyHint('guide'), /goes out right after/);
  assert.match(read('components/Composer.js'), /busyHint\(composerAction\(input, attachments\.length\)\.kind\)/);
});

test('H2b 8: the thread shows what the queue hands over, with no key of its own to filter by', () => {
  const thread = read('components/TutorMessages.js');
  assert.match(thread, /const waiting = tutor\.queued \|\| \[\];/);
  assert.doesNotMatch(thread, /queueKey|sessionId/);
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

// ---- H2b third round (the review of c282f672): whose a waiting message is ----
// Rule A: in memory it belongs to the open conversation, which changes only on an explicit event. Rule B: after a reload only a
// message that recorded this chat's real id is sent by itself, and only once the chat has loaded. Rule C: anything whose chat
// cannot be confirmed is never sent by itself and never hidden: "Didn't send".

test('H-1: the first message fails with a second waiting: the second stays visible and goes out (Tutor page and panel)', async () => {
  const student = tab(); // no real chat id here
  student.busy = true;
  assert.equal((await student.send('second')).queued, true);
  // the first turn fails: the messages revert and the session refreshes. The glue tells the queue the same thing again.
  student.queue.open({ chatId: '', loaded: false });
  student.queue.open({ chatId: '', loaded: true });
  assert.deepEqual(questions(student.queue.getSnapshot().queued), ['second'], 'still visible');
  await student.endTurn();
  assert.deepEqual(student.delivered, ['second'], 'and it goes out');
  assert.equal(student.queue.getSnapshot().failed.length, 0);
});

test('H-1: on the chat page the first message makes a chat, fails and the page returns to the home: the second still goes out', async () => {
  const student = tab(); // the home: no chat yet
  student.busy = true;
  student.queue.open({ chatId: 'chatNew', loaded: true, started: true }); // the first message made a chat
  await student.send('second');
  assert.equal(JSON.parse(student.storage.getItem(queueKey('u1'))).queued[0].chatId, 'chatNew');
  student.queue.open({ chatId: '', loaded: true }); // it failed: setChat(null), the home again
  assert.deepEqual(questions(student.queue.getSnapshot().queued), ['second']);
  assert.equal(JSON.parse(student.storage.getItem(queueKey('u1'))).queued[0].chatId, 'chatNew', 'still recorded under the chat it was sent in: a reload sends it there');
  await student.endTurn();
  assert.deepEqual(student.delivered, ['second']);
});

test('H-2: an unsaved crisis reply for the first message with a second waiting: the second stays visible and goes out next', async () => {
  const student = tab();
  student.busy = true; // the first message (a crisis line) is running; the server will answer it with the 988 reply and not save it
  await student.send('second line');
  // the reply comes back, unsaved: the session refreshes without the first message
  student.queue.open({ chatId: '', loaded: true });
  assert.deepEqual(questions(student.queue.getSnapshot().queued), ['second line']);
  await student.endTurn();
  assert.deepEqual(student.delivered, ['second line']);
});

test('no identity is worked out from the words of a chat (the first message changes; a chat id does not)', () => {
  assert.equal(queueModule.anchorOf, undefined);
  assert.equal(queueModule.chatKeyFor, undefined);
  const hook = read('lib/useTutorChat.js');
  assert.doesNotMatch(hook, /anchorOf|chatKeyFor|queueAnchor/);
  assert.match(hook, /queue\.open\(\{ chatId: realId, loaded: realLoaded, from: realChat\?\.from \|\| '', started: Boolean\(realChat\?\.started\) \}\)/);
  assert.match(hook, /queue\.switchConversation\(\);/);
  assert.match(read('pages/home.js'), /realChat: \{ id: chat\?\.id \|\| '', loaded: phase === 'ready', from: chat\?\.from \|\| '', started: Boolean\(chat\?\.started\) \}/);
  assert.match(read('components/ClassProject.js'), /realChat: \{ id: chat\?\.id \|\| '', loaded: restore !== 'loading', from: chat\?\.from \|\| '', started: Boolean\(chat\?\.started\) \}/);
});

test('C: a student starting a new chat in the panel keeps the waiting message: "Didn\'t send" there, never sent, never hidden', async () => {
  const student = tab();
  student.busy = true;
  await student.send('asked in the old chat');
  student.queue.switchConversation(); // startChat: the explicit event
  await student.endTurn();
  assert.deepEqual(student.delivered, [], "not sent into a chat it was not meant for");
  const shown = student.queue.getSnapshot();
  assert.deepEqual(shown.queued, []);
  assert.deepEqual(shown.failed.map(item => [item.question, item.reason]), [['asked in the old chat', 'failed']]);
  assert.equal(student.queue.restore(shown.failed[0].id), 'asked in the old chat');
  assert.equal(student.storage.dump().length, 0);
});

test('C: with a real chat id a switch keeps the message for its chat, out of view, and it goes out when that chat is open again', async () => {
  const student = tab({ chat: 'chatA' });
  student.busy = true;
  await student.send('for chat A');
  student.queue.switchConversation();
  assert.deepEqual(student.queue.getSnapshot(), { queued: [], failed: [] });
  assert.equal(JSON.parse(student.storage.getItem(queueKey('u1'))).queued[0].chatId, 'chatA');
  const back = reopen(student, { chat: 'chatA' });
  await tick();
  assert.deepEqual(back.delivered, ['for chat A']);
});

test('C: after a reload on the Tutor page or the panel (no chat id) waiting messages are "Didn\'t send": not sent, not hidden', async () => {
  const kept = new FakeStorage();
  const chatPage = tab({ storage: kept, chat: 'chatA', busy: true });
  await chatPage.send('waiting in chat A');
  const panel = reopen(chatPage); // the Tutor page: a new chat, no id
  await tick();
  assert.deepEqual(panel.delivered, []);
  assert.deepEqual(panel.queue.getSnapshot().failed.map(item => [item.question, item.reason]), [['waiting in chat A', 'failed']]);
  assert.equal(panel.queue.getSnapshot().queued.length, 0);
  // and it is not sent later either, by any other tab with no id
  assert.deepEqual(reopen(panel).delivered, []);
});

test('invariant: every stored message is sent in its own chat, shown as "Didn\'t send", or kept for its own known chat', async () => {
  const recorded = ['', 'chatA', 'chatB'];
  const opens = [{ chat: '', loaded: true }, { chat: 'chatA', loaded: true }, { chat: 'chatB', loaded: true }, { chat: 'chatA', loaded: false }, { chat: '', loaded: false }];
  for (const kind of ['queued', 'failed']) {
    for (const chatId of recorded) {
      for (const open of opens) {
        const storage = new FakeStorage();
        const item = { id: 'q1', question: 'stored one', attempts: 0, notBefore: 0, screenFailed: false, chatId, reason: 'failed' };
        storage.setItem(queueKey('u1'), JSON.stringify({ v: 2, queued: kind === 'queued' ? [item] : [], failed: kind === 'failed' ? [item] : [] }));
        const student = tab({ storage, chat: open.chat, loaded: open.loaded });
        await tick();
        const label = `${kind} recorded=${chatId || '-'} open=${open.chat || '-'} loaded=${open.loaded}`;
        const shown = [...student.queue.getSnapshot().queued, ...student.queue.getSnapshot().failed].some(each => each.question === 'stored one');
        const sent = student.delivered.includes('stored one');
        const kept = JSON.parse(storage.getItem(queueKey('u1')) || '{"queued":[],"failed":[]}');
        const stillStored = [...kept.queued, ...kept.failed].some(each => each.id === 'q1');
        const ownChat = Boolean(chatId) && chatId === open.chat;
        assert.equal(sent, kind === 'queued' && ownChat && open.loaded, `${label}: sent by itself only in its own, loaded chat`);
        if (open.loaded) {
          const foreign = Boolean(open.chat) && Boolean(chatId) && chatId !== open.chat;
          assert.ok(sent || shown || (foreign && stillStored), `${label}: sent, visible, or kept for its own known chat`);
          assert.equal(shown && foreign, false, `${label}: a message of another known chat is not shown here`);
        } else {
          assert.ok(stillStored && !shown && !sent, `${label}: while the chat is loading nothing is decided`);
        }
        assert.equal(placement(item, kind, { chatId: open.chat, loaded: open.loaded }) === 'send', sent, `${label}: placement agrees`);
        if (!sent) assert.ok(stillStored, `${label}: never dropped from storage`);
      }
    }
  }
});

test('M-3: the cap counts per chat, and a stored message is never dropped', async () => {
  const a = tab({ chat: 'chatA', busy: true });
  for (const text of ['a1', 'a2', 'a3']) assert.equal((await a.send(text)).queued, true);
  assert.deepEqual(await a.send('a4'), { limit: true }, 'chat A is full');
  const b = reopen(a, { chat: 'chatB', busy: true });
  assert.equal(b.queue.getSnapshot().queued.length, 0, "chat B does not see chat A's three");
  assert.equal((await b.send('b1')).queued, true, "and chat B is not full because chat A is");
  assert.deepEqual(questions(b.queue.getSnapshot().queued), ['b1']);
  const stored = JSON.parse(b.storage.getItem(queueKey('u1')));
  assert.deepEqual(stored.queued.map(item => item.question).sort(), ['a1', 'a2', 'a3', 'b1'], 'all four are stored');
  const backA = reopen(b, { chat: 'chatA', busy: true });
  assert.deepEqual(questions(backA.queue.getSnapshot().queued), ['a1', 'a2', 'a3'], "back in chat A its three are there, chat B's is not");
  assert.deepEqual(JSON.parse(backA.storage.getItem(queueKey('u1'))).queued.map(item => item.question).sort(), ['a1', 'a2', 'a3', 'b1']);
  // reading never drops: five stored for one chat all come back
  const many = JSON.stringify({ v: 2, queued: Array.from({ length: 5 }, (_, n) => ({ id: `q${n}`, question: `m${n}`, chatId: 'chatA' })), failed: [] });
  assert.equal(parseStored(many).queued.length, 5);
  const five = tab({ storage: (() => { const storage = new FakeStorage(); storage.setItem(queueKey('u1'), many); return storage; })(), chat: 'chatA', busy: true });
  assert.equal(five.queue.getSnapshot().queued.length, 5);
});

test('two chats that open with the same words are two chats: the first message is not an identity', async () => {
  const one = tab({ chat: 'chatOne', busy: true });
  await one.send('for chat one');
  const two = reopen(one, { chat: 'chatTwo', busy: true }); // its first message is the same words
  assert.equal(two.queue.getSnapshot().queued.length, 0);
  assert.equal(two.queue.getSnapshot().failed.length, 0);
});

test('M-4: a queued message is never sent while its chat is still loading, and goes once, after it loaded', async () => {
  const kept = new FakeStorage();
  const before = tab({ storage: kept, chat: 'chatA', busy: true });
  await before.send('waiting');
  const reload = reopen(before, { chat: 'chatA', loaded: false });
  await tick();
  reload.queue.pump();
  await tick();
  assert.deepEqual(reload.delivered, []);
  assert.equal(reload.queue.getSnapshot().queued.length, 0, 'and not shown as a message that is being sent');
  reload.queue.open({ chatId: 'chatA', loaded: true });
  reload.queue.open({ chatId: 'chatA', loaded: true });
  await tick();
  assert.deepEqual(reload.delivered, ['waiting'], 'once');
  assert.match(read('lib/useTutorChat.js'), /const realLoaded = Boolean\(session\?\.id\) && \(realChat \? Boolean\(realChat\.loaded\) : true\);/);
});

test('M-1: only the words that were sent leave the box; whatever was typed while the screen was out stays', () => {
  assert.equal(withoutSent('hello there', 'hello there'), '');
  assert.equal(withoutSent('  hello there \n', 'hello there'), '');
  assert.equal(withoutSent('hello there and one more thought I am typing now', 'hello there'), 'and one more thought I am typing now');
  assert.equal(withoutSent('typed first hello there', 'hello there'), 'typed first');
  assert.equal(withoutSent('start hello there end', 'hello there'), 'start end');
  assert.equal(withoutSent('I edited those words', 'hello there'), 'I edited those words', 'edited words: the box is left alone');
  assert.equal(withoutSent('abc', ''), 'abc');
  const hook = read('lib/useTutorChat.js');
  const taken = hook.match(/setInput\(current => withoutSent\(current, question\)\)/g) || [];
  assert.ok(taken.length >= 4, 'the queued path, the crisis path, the held path and the full-chat crisis path each take only what was sent');
  assert.doesNotMatch(hook.slice(hook.indexOf('async function sendWhileTutorBusy'), hook.indexOf('async function deliverQueued')), /setInput\(''\)/);
});

test('M-2: the standing 988 line stays through edits of the text, and goes on a later successful screen, a send, an empty box or a new chat', () => {
  const kept = nextRefused('', { type: 'turned-away', question: 'i want to end my life' });
  assert.deepEqual(kept, { question: 'i want to end my life', crisis: false, seq: 0 });
  assert.equal(nextRefused(kept, { type: 'box', box: 'i want to end my life x' }), kept, 'edited: stays');
  assert.equal(nextRefused(kept, { type: 'box', box: 'something else entirely' }), kept, 'rewritten: stays');
  assert.equal(nextRefused(kept, { type: 'box', box: 'i want to end my life' }), kept, 'restored text: stays');
  assert.equal(nextRefused(kept, { type: 'box', box: '  ' }), '', 'box emptied: goes');
  assert.equal(nextRefused(kept, { type: 'screened' }), '', 'a later screen of a message succeeded: goes');
  assert.equal(nextRefused(kept, { type: 'sent' }), '', 'a message was sent: goes');
  assert.equal(nextRefused(kept, { type: 'switch' }), '', 'another chat was opened: goes');
  assert.equal(showsStandingReply([], [], kept), true);
  // A message that WAS screened and is a crisis: emptying the box never takes the number away.
  const crisis = nextRefused('', { type: 'turned-away', question: 'i want to end my life', crisis: true });
  assert.equal(nextRefused(crisis, { type: 'box', box: '' }), crisis, 'a crisis, box emptied: stays');
  assert.equal(nextRefused(nextRefused(crisis, { type: 'turned-away', question: 'later words' }), { type: 'box', box: '' }).crisis, true, 'a later message that could not be screened does not weaken it');
  for (const type of ['screened', 'sent']) assert.equal(nextRefused(crisis, { type }), crisis, `a crisis, ${type}: stays (the message may still fail)`);
  for (const type of ['answered', 'switch']) assert.equal(nextRefused(crisis, { type }), '', `a crisis, ${type}: goes`);
  const second = nextRefused('', { type: 'turned-away', question: 'i want to end my life', crisis: true, seq: 2 });
  assert.equal(nextRefused(second, { type: 'answered', asOf: 1 }), second, 'the answer to a message sent before the reply came up: stays');
  assert.equal(nextRefused(second, { type: 'answered', asOf: 2 }), '', 'the answer to a message sent after it: goes');
  assert.equal(showsStandingReply([], [], ''), false);
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /setRefused\(current => nextRefused\(current, \{ type: 'box', box: input \}\)\)/);
  assert.match(hook, /unscreened: \(Boolean\(refused\) && !inThread\) \|\| nextWaits/);
  // Every place that knows the words are a crisis says so; the ones that could not be screened do not.
  assert.equal((hook.match(/turnedAway\(question, true\)/g) || []).length, 4);
  assert.match(hook, /turnedAway\(question, Boolean\(reply\)\)/);
});

test('the crisis screen is given 20 s, answer body included: after that it counts as failed and the same text can be sent again', async () => {
  assert.equal(SCREEN_LIMIT_MS, 20_000);
  const student = tab();
  student.busy = true;
  student.fake.state.gate = new Promise(() => {}); // the screen never answers
  const first = student.send('hello there');
  await tick();
  assert.deepEqual(await student.send('hello there'), { duplicate: true }, 'while it is out the same text is the same message');
  await student.advance(SCREEN_LIMIT_MS - 100);
  assert.deepEqual(await Promise.race([first, tick().then(() => 'still out')]), 'still out');
  await student.advance(200);
  const result = await first;
  assert.deepEqual([result.queued, result.screenFailed], [true, true], 'it was queued, with the standing 988 reply (it was never screened)');
  assert.equal(showsStandingReply(student.queue.getSnapshot().queued, []), true);
  student.fake.state.gate = null;
  assert.equal((await student.send('hello there')).queued, true, 'the duplicate guard has let go');
  // a screen that throws is the same: failed, never an exception for the caller
  const throwing = tab({ fake: { state: { screens: [] }, apiFetch: async () => { throw new Error('offline'); } } });
  throwing.busy = true;
  const thrown = await throwing.send('hello');
  assert.deepEqual([thrown.queued, thrown.screenFailed], [true, true]);
});

test('a student who switches chats while the screen is out and it then fails sees the standing 988 line where they are now', async () => {
  const student = tab();
  student.busy = true;
  let release;
  student.fake.state.gate = new Promise(resolve => { release = resolve; });
  student.fake.state.down = true;
  const pending = student.send('i do not know what to do');
  await tick();
  student.queue.switchConversation(); // they opened another chat
  release();
  assert.deepEqual(await pending, { held: true, screenFailed: true });
  const shown = student.queue.getSnapshot();
  assert.deepEqual(shown.failed.map(item => [item.question, item.screenFailed]), [['i do not know what to do', true]]);
  assert.equal(showsStandingReply(shown.queued, shown.failed), true, 'with the 988 reply');
  assert.deepEqual(student.delivered, [], 'and it is not sent anywhere');
});

test('a crisis verdict that arrives after the student switched chats is shown where they are now', async () => {
  const student = tab();
  student.busy = true;
  let release;
  student.fake.state.gate = new Promise(resolve => { release = resolve; });
  const pending = student.send(CRISIS_LINE);
  await tick();
  student.queue.switchConversation();
  release();
  const outcome = await pending;
  assert.equal(outcome.crisis, CRISIS_TEXT);
  assert.equal(outcome.switched, true, 'the glue keeps it under the chat they are in now');
  assert.equal(student.queue.getSnapshot().queued.length, 0, 'and it is not queued');
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /keepCrisisTurn\(\[now\.turnsKey, now\.sessionId\]/);
  assert.match(hook, /if \(outcome\.gone\) keepForNextPage\(question, outcome\.crisis\);/);
  assert.match(hook, /window\.dispatchEvent\(new CustomEvent\(CRISIS_TURNS_EVENT\)\)/);
});

test('when the page the message was sent from is gone, the unscreened message shows as "Didn\'t send" on the page the student is on now', async () => {
  const kept = new FakeStorage();
  const fake = server();
  const old = tab({ storage: kept, busy: true, fake });
  const now = tab({ storage: kept, busy: true, fake });
  let release;
  fake.state.gate = new Promise(resolve => { release = resolve; });
  fake.state.down = true;
  const pending = old.send('i do not know what to do');
  await tick();
  old.stop(); // the student left that page
  release();
  assert.deepEqual(await pending, { held: true, screenFailed: true });
  assert.deepEqual(now.queue.getSnapshot().failed.map(item => [item.question, item.screenFailed]), [['i do not know what to do', true]]);
  assert.equal(showsStandingReply([], now.queue.getSnapshot().failed), true);
  assert.deepEqual(now.delivered, []);
});

test('re-review M-1: a verdict that arrives after another account signed in is neither shown nor kept, crisis or not', async () => {
  for (const [line, down] of [[CRISIS_LINE, false], ['i do not know what to do', true], ['what is a fugue', false]]) {
    for (const next of ['u2', '']) {
      const student = tab({ chat: 'chatA', busy: true });
      let release;
      student.fake.state.gate = new Promise(resolve => { release = resolve; });
      student.fake.state.down = down;
      const pending = student.send(line);
      student.user = next; // u1 signed out; u2 (or nobody) is here now
      release();
      assert.deepEqual(await pending, { accountChanged: true }, `${line} / ${next}`);
      assert.equal(student.storage.dump().length, 0);
      assert.deepEqual(student.queue.getSnapshot(), { queued: [], failed: [] });
    }
  }
  // the hook stops there, before it keeps a crisis turn, sets the standing line or touches the box
  const hook = read('lib/useTutorChat.js');
  const branch = hook.slice(hook.indexOf('async function sendWhileTutorBusy'));
  assert.ok(branch.indexOf('outcome.accountChanged') < branch.indexOf('setRefused('));
  assert.ok(branch.indexOf('outcome.accountChanged') < branch.indexOf('keepCrisisTurn('));
});

test('re-review M-2: another chat opened on the same page (no new-chat event) never takes or sends this chat\'s messages', async () => {
  const student = tab({ chat: 'chatA', busy: true });
  await student.send('for chat A');
  student.queue.open({ chatId: 'chatB', loaded: true });
  assert.deepEqual(student.queue.getSnapshot(), { queued: [], failed: [] }, 'not shown in B');
  await student.endTurn();
  assert.deepEqual(student.delivered, [], 'not sent in B');
  student.queue.open({ chatId: 'chatA', loaded: true });
  await tick();
  assert.deepEqual(student.delivered, ['for chat A'], 'it goes out in its own chat');
});

test('re-review M-2: a saved chat carried on under a new id keeps its messages, waiting or stored', async () => {
  const student = tab({ chat: 'old', busy: true });
  await student.send('second');
  student.queue.open({ chatId: 'new', loaded: true, from: 'old' });
  assert.deepEqual(questions(student.queue.getSnapshot().queued), ['second']);
  const reload = reopen(student, { chat: '', loaded: false });
  reload.queue.open({ chatId: 'newer', loaded: true, from: 'new' });
  await tick();
  assert.deepEqual(reload.delivered, ['second']);
});

test('re-review M-2: a class page\'s Back leaves what waits with its chat; the next new chat does not get it', async () => {
  const student = tab({ chat: 'chatA', busy: true });
  await student.send('for chat A');
  student.queue.switchConversation(); // cordia:tutor-new, sent by Back
  student.queue.open({ chatId: '', loaded: true });
  // the class view has no chat: C of the rules, visible as "Didn't send" and never sent by itself
  await student.endTurn();
  student.queue.open({ chatId: 'chatC', loaded: true, started: true });
  await tick();
  assert.deepEqual(student.delivered, []);
  const hook = read('lib/useTutorChat.js');
  assert.match(hook.slice(hook.indexOf('const onNew = () =>'), hook.indexOf("addEventListener('cordia:tutor-visibility'")), /queue\.switchConversation\(\)/);
});

test('re-review M-2: a message being sent when the student opens another chat, and then fails, is not tried again there', async () => {
  let fail;
  const student = tab({ chat: 'chatA', outcome: () => new Promise(resolve => { fail = () => resolve({ ok: false }); }) });
  student.busy = true;
  await student.send('for chat A');
  await student.endTurn(); // it is on its way
  student.queue.open({ chatId: 'chatB', loaded: true });
  fail();
  await tick();
  await student.advance(60_000);
  assert.deepEqual(student.delivered, ['for chat A'], 'tried once, in its own chat only');
  assert.deepEqual(student.queue.getSnapshot().failed.map(item => [item.question, item.chatId]), [['for chat A', 'chatA']], 'and shown as "Didn\'t send"');
});

test('re-review M-2: several waiting when a first message fails all follow the conversation into the chat the next one starts', async () => {
  const student = tab();
  student.busy = true;
  student.queue.open({ chatId: 'chat1', loaded: true, started: true });
  await student.send('second');
  await student.send('third');
  student.queue.open({ chatId: '', loaded: true });
  student.queue.open({ chatId: 'chat2', loaded: true, started: true });
  await student.endTurn();
  assert.deepEqual(student.delivered, ['second', 'third']);
});

test('an account change clears what is in memory and never shows one account\'s messages to another', async () => {
  const student = tab({ chat: 'chatA', busy: true });
  await student.send('mine');
  student.user = 'u2';
  student.queue.open({ chatId: 'chatA', loaded: true });
  assert.deepEqual(student.queue.getSnapshot(), { queued: [], failed: [] });
  student.busy = false;
  student.queue.pump();
  await tick();
  assert.deepEqual(student.delivered, []);
});

test('the "Didn\'t send" note is read at full strength (the review measured the faded one below 4.5:1)', () => {
  const css = read('styles/classroom.css');
  assert.match(css, /\.cordia-tutor-message\.user\.is-unsent \.cordia-tutor-queued \{ opacity: 1; color: inherit;/);
});

test('QA: the server has one Tutor session per account, so the queue is told the chat\'s real id and nothing else tells chats apart', () => {
  assert.match(read('lib/useTutorChat.js'), /const realId = realChat\?\.id \? String\(realChat\.id\) : '';/);
  assert.match(read('lib/browserStore.mjs'), /cordiaTutorQueue:<user> \(H2b\)/);
});

test('QA: the thread scrolls to a pending or unsent message and the 988 line under it (they showed below the fold on a phone)', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /\[messages\.length, loading, chatsOpen, waiting\.queued\.length, waiting\.failed\.length, standingShown, localError\]/);
});

test('QA: a crisis reply with messages waiting under it is scrolled to from its first line', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /const shownReply = \[\.\.\.container\.querySelectorAll\('\[data-crisis="true"\], \.is-crisis'\)\]\.at\(-1\);/);
  assert.match(hook, /const reply = readingCrisis\.current \|\| \(grew && isCrisisReply\(messages\.at\(-1\)\)\) \? shownReply : null;/);
  assert.match(read('components/TutorMessages.js'), /data-crisis=\{crisis \? 'true' : undefined\}/);
});
