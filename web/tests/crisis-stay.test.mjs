// Once a 988 reply shows, nothing asked for before it opens a page (lib/crisisStay.mjs). The browser side, with the Tutor and the
// cursor, is tests/qa/crisis-stay-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { NEVER_LEAVE, crisisMark, crisisShown, mayLeave, carriesWords, onCrisisShown, sendWords, unscreenedShown, whileScreening } from '../lib/crisisStay.mjs';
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

test('the standing reply counts once for each unscreened message, not each time a page draws it', () => {
  const start = crisisMark();
  unscreenedShown(['a']);
  unscreenedShown(['a']);
  assert.equal(crisisMark(), start + 1);
  unscreenedShown(['a', 'b']);
  assert.equal(crisisMark(), start + 2);
  unscreenedShown(['b']);
  assert.equal(crisisMark(), start + 2);
});

test('a page waits for the call that carries the words, and its crisis reply counts before the page goes on', async () => {
  const start = crisisMark();
  let answer;
  sendWords(new Promise(resolve => { answer = resolve; }));
  let left = null;
  const leaving = mayLeave(start).then(may => { left = may; });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(left, null, 'it waits');
  answer({ ok: true, data: { crisis: true, reply: 'x' } });
  await leaving;
  assert.equal(left, false);
  await sendWords(Promise.resolve({ ok: true, data: { crisis: false } }));
  assert.equal(await mayLeave(crisisMark()), true);
  assert.equal(await sendWords(Promise.resolve(null)), null);
  sendWords(new Promise(() => {}), 30); // starts to answer and never finishes
  assert.equal(await mayLeave(crisisMark()), true, 'pages open again after the limit');
});

test('every server call that can answer with the crisis reply is one a page waits for', () => {
  const routers = new URL('../../backend/routers/', import.meta.url);
  const found = [];
  for (const file of readdirSync(routers).filter(name => name.endsWith('.py'))) {
    const code = readFileSync(new URL(file, routers), 'utf8');
    const prefix = code.match(/APIRouter\([^)]*prefix="([^"]*)"/)?.[1] || '';
    for (const block of code.split(/\n(?=@router\.)/)) {
      const route = block.match(/^@router\.post\("([^"]*)"/);
      if (route && /tutor_crisis\.crisis_response\(|_crisis_reply\(user_id|_crisis_turn\(/.test(block.split(/\n(?=def |async def )/).slice(0, 2).join('\n'))) found.push(prefix + route[1].replace(/\{[^}]+\}/g, 'x1'));
    }
  }
  assert.ok(found.length >= 8, found.join(' '));
  for (const path of found) assert.equal(carriesWords('POST', path), true, path);
  assert.equal(carriesWords('GET', '/chat'), false);
  assert.equal(carriesWords('POST', '/chat/start'), false);
});

test('the known places that show a crisis reply say so, and the known openers ask first', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /if \(result\.crisis \|\| result\.screenFailed\) crisisShown\(\);/);
  assert.match(hook, /if \(refused\) crisisShown\(\);/);
  assert.match(hook, /unscreenedShown\(unscreenedIds/);
  assert.match(hook, /if \(!anchor\) crisisShown\(\);/);
  assert.match(hook, /if \(isCrisisSpoken\(data\?\.answer, data\?\.crisis\) \|\| isCrisisReply\(data\?\.session\?\.messages\?\.at\(-1\)\)\) crisisShown\(\);/);
  assert.match(read('components/CrisisReply.js'), /if \(text\) crisisShown\(\);/);
  const walks = hook.match(/walkTo\(\{[^}]*/g);
  assert.ok(walks.length >= 2 && walks.every(call => /\bsince\b/.test(call)), 'each walk says when it was asked for');
  assert.match(read('lib/agentCursor.js'), /if \(!\(await mayLeave\(since\)\)\) return/);
  assert.match(read('lib/agentCursor.js'), /onCrisisShown\(\(\) => \{ stopCursor\('superseded'\)/);
  for (const file of ['components/StudyPlanActions.js', 'components/ClassExamCard.js', 'components/AssignmentSheet.js',  'pages/dashboard.js']) assert.match(read(file), /!\(await mayLeave\(since\)\)/, file);
  assert.equal((read('lib/useVoiceMode.js').match(/heardStudent\(\)|holdTurn\(\)/g) || []).length, 5, 'talking ends a walk as soon as it is heard, and so does End');
});

test('the chat home keeps its screen, and the words being typed, when its address becomes the chat', () => {
  const home = read('pages/home.js');
  const rendering = home.slice(home.indexOf('const handoff = useRef(null)'), home.indexOf('const goTo = useCallback'));
  assert.match(rendering, /const own = handoff\.current === routeId;\n\s+setScreen\(/, 'nothing is cleared while rendering');
  assert.match(rendering, /useEffect\(\(\) => \{ handoff\.current = null; \}, \[screen\.id\]\);/);
});

test('a sheet that opens by itself after a long read asks first', () => {
  for (const [file, opener] of [['CourseFiles.js', "openNewSheet('upload'"], ['ConnectorsSettings.js', "openNewSheet('paste'"]]) {
    const source = readFileSync(new URL(`../components/${file}`, import.meta.url), 'utf8');
    const before = source.slice(0, source.indexOf(opener));
    assert.ok(before.lastIndexOf('await mayLeave(since)') > before.lastIndexOf('const since = crisisMark()') && before.includes('const since = crisisMark()'), file);
  }
});
