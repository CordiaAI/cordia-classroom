// Once a 988 reply shows, nothing asked for before it opens a page (lib/crisisStay.mjs). The browser side, with the Tutor and the
// cursor, is tests/qa/crisis-stay-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NEVER_LEAVE, crisisMark, crisisShown, mayLeave, onCrisisShown, whileScreening } from '../lib/crisisStay.mjs';
import { createSendQueue, parseStored } from '../lib/tutorQueue.mjs';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('what was asked before a crisis reply may not leave; what is asked after may', async () => {
  const before = crisisMark();
  assert.equal(await mayLeave(before), true);
  crisisShown();
  assert.equal(await mayLeave(before), false);
  assert.equal(await mayLeave(crisisMark()), true);
  assert.equal(await mayLeave(NEVER_LEAVE), false);
});

test('leaving waits for a crisis screen that is still out, whatever its verdict', async () => {
  for (const [crisis, leaves] of [[false, true], [true, false]]) {
    let answer;
    whileScreening(new Promise(resolve => { answer = resolve; }).then(() => { if (crisis) crisisShown(); }));
    let verdict = null;
    mayLeave(crisisMark()).then(value => { verdict = value; });
    await tick();
    assert.equal(verdict, null, 'nothing is decided while the screen is out');
    answer();
    await tick();
    assert.equal(verdict, leaves);
  }
  whileScreening(Promise.reject(new Error('down'))).catch(() => {});
  assert.equal(await mayLeave(crisisMark()), true, 'a screen that throws never holds a page for good');
});

test('a message already waiting when the reply shows still goes out, marked to open nothing; the next one is not', async () => {
  const sent = [];
  const stored = new Map();
  let idle = false;
  const store = { get: key => stored.get(key) || null, set: (key, value) => stored.set(key, value), remove: key => stored.delete(key) };
  const queue = createSendQueue({ screen: async () => ({ reply: '', failed: false }), deliver: async item => { sent.push(item); return { ok: true }; }, isIdle: () => idle, userId: () => 'u1', store });
  queue.connect();
  queue.open({ chatId: 'c1', loaded: true });
  const stop = onCrisisShown(() => queue.stayHere());
  await queue.submit('open my class');
  crisisShown();
  assert.equal(parseStored([...stored.values()][0]).queued[0].stay, true, 'kept through a reload');
  await queue.submit('open my calendar');
  idle = true;
  queue.pump();
  await tick(); await tick();
  assert.deepEqual(sent.map(item => [item.question, item.stay === true]), [['open my class', true], ['open my calendar', false]]);
  stop();
});

test('a message whose own screen was out when the reply showed is marked too', async () => {
  let answer;
  const queue = createSendQueue({ screen: () => new Promise(resolve => { answer = resolve; }), deliver: async () => ({ ok: true }), isIdle: () => false, userId: () => 'u1' });
  queue.open({ chatId: 'c1', loaded: true });
  const joining = queue.submit('open my class');
  await tick();
  crisisShown();
  answer({ reply: '', failed: false });
  await joining;
  assert.equal(queue.getSnapshot().queued[0].stay, true);
});

test('every place a crisis reply shows says so, and every page an answer opens asks first', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /if \(result\.crisis \|\| result\.screenFailed\) crisisShown\(\);/);
  assert.match(hook, /if \(standingShown\) crisisShown\(\);/);
  assert.match(hook, /if \(!anchor\) crisisShown\(\);/);
  assert.match(hook, /data\?\.crisis === true \|\| isCrisisReply\(data\?\.session\?\.messages\?\.at\(-1\)\)\) crisisShown\(\);/);
  assert.match(read('components/CrisisReply.js'), /if \(text\) crisisShown\(\);/);
  const walks = hook.match(/walkTo\(\{[^}]*/g);
  assert.ok(walks.length >= 2 && walks.every(call => /\bsince\b/.test(call)), 'each walk says when it was asked for');
  assert.match(read('lib/agentCursor.js'), /if \(!\(await mayLeave\(since\)\)\) return/);
  assert.match(read('lib/agentCursor.js'), /onCrisisShown\(\(\) => \{ stopCursor\('superseded'\)/);
  assert.match(read('components/StudyPlanActions.js'), /!\(await mayLeave\(since\)\)/);
});
