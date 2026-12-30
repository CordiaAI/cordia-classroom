// The 988 card that follows the student (lib/crisisCard.mjs, components/CrisisCard.js): when it waits, for whom and for how long.
// What it looks like on each page is checked in a browser: tests/qa/crisis-card-check.cjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const store = () => {
  const data = new Map();
  return { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k), key: i => [...data.keys()][i] ?? null, get length() { return data.size; }, data };
};
globalThis.window = globalThis;
globalThis.sessionStorage = store();
globalThis.localStorage = store();
localStorage.setItem('userId', 'u1');
const card = await import('../lib/crisisCard.mjs');
const { resetStudentMemory, isStudentKey } = await import('../lib/browserStore.mjs');
const { sendWords } = await import('../lib/crisisStay.mjs');
const { screenTyped, CRISIS_TEXT } = await import('../lib/tutorCrisis.mjs');
const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('a verdict waits for the page to show the reply first, then the card may', () => {
  card.crisisArrived(card.cardAccount(), 1000);
  assert.equal(card.cardWaiting().from, 1000 + card.SETTLE_MS);
  card.crisisArrived(card.cardAccount(), 9000);
  assert.equal(card.lookAgain('', 9000), 'card', 'one that is up does not blink for the next verdict');
  card.cardDone('u1');
  assert.equal(card.cardWaiting(), null);
});

test('a page that shows the reply keeps the card away, and only one shown long enough counts as seen', () => {
  card.crisisArrived(card.cardAccount(), 0);
  assert.equal(card.lookAgain('', 100), 'hide');
  assert.equal(card.lookAgain('seen', 200), 'hide');
  assert.equal(card.lookAgain('', 400), 'hide', 'the page is being redrawn, or left');
  assert.equal(card.lookAgain('', 200 + card.SETTLE_MS), 'card', 'a reply that flashed on a page being left follows them');
  assert.equal(card.lookAgain('behind', 1000), 'card', 'one that is up stays up when the reply comes behind an open window');
  card.cardDone('u1');
  card.crisisArrived(card.cardAccount(), 0);
  assert.equal(card.lookAgain('behind', 1000), 'hide', 'behind a window they opened: nothing comes over it');
  assert.equal(card.lookAgain('behind', 9000), 'hide', 'and it is not seen yet');
  assert.equal(card.lookAgain('seen', 10000), 'hide');
  assert.equal(card.lookAgain('seen', 10000 + card.SEEN_MS), 'done');
  card.cardDone('u1');
});

test('a reply the page takes away follows them although they have read it, until they close it', () => {
  const seen = () => { card.crisisArrived(card.cardAccount(), 0); card.lookAgain('seen', 100); assert.equal(card.lookAgain('seen', 100 + card.SEEN_MS), 'done'); card.cardDone('u1', { seen: true }); };
  seen();
  card.replyLeaving({ now: 9000, onPage: '' });
  assert.equal(card.cardWaiting(), null, 'it is not on the page any more: they moved on from it themselves');
  card.replyLeaving({ now: 9000, onPage: 'seen' });
  assert.equal(card.lookAgain('', 9000), 'hide', 'the next page gets a moment to show it');
  assert.equal(card.lookAgain('', 9000 + card.SETTLE_MS), 'card');
  assert.equal(card.cardWaiting().since, 0, 'the 10 minutes are not renewed');
  card.cardDone('u1');
  card.replyLeaving({ now: 20000, onPage: 'seen' });
  assert.equal(card.cardWaiting(), null, 'closed: it never comes back');
  seen();
  resetStudentMemory();
  card.replyLeaving({ now: 30000, onPage: 'seen' });
  assert.equal(card.cardWaiting(), null, 'nor after a sign-out');
  assert.match(read('components/TutorDrawer.js'), /function openFull\(event\) \{\n\s+replyLeaving\(\{ delay: LOAD_MS \}\);/, 'while the drawer still shows it');
  assert.match(read('components/ClassProject.js'), /if \(crisisMark\(\) !== asked\) replyLeaving\(\);[^\n]*\n\s+if \(!result\.ok\) \{/);
});

test('a card that is up stays up: a second verdict or a page that opens does not blink it away', () => {
  card.crisisArrived(card.cardAccount(), 0);
  assert.equal(card.lookAgain('', card.SETTLE_MS), 'card');
  card.crisisArrived(card.cardAccount(), 5000);
  assert.equal(card.lookAgain('behind', 5001), 'card', 'over a window, with the reply behind it');
  card.replyLeaving({ now: 6000, delay: card.LOAD_MS, onPage: '' });
  assert.equal(card.lookAgain('', 6001), 'card');
  card.cardDone('u1');
});

test('the card finds a place clear of the message box, and never cuts off the numbers', () => {
  const place = (taken, more = {}) => card.cardPlace({ top: 12, end: 888, need: 190, least: 150, taken, ...more });
  assert.deepEqual(place([]), { top: 12, room: 190 });
  assert.deepEqual(place([{ top: 700, bottom: 880 }]), { top: 12, room: 190 }, 'a box at the bottom');
  assert.deepEqual(place([{ top: 88, bottom: 208 }]), { top: 216, room: 190 }, 'a box near the top: below it');
  assert.deepEqual(place([{ top: -100, bottom: 20 }]), { top: 28, room: 190 }, 'one scrolled half away');
  assert.deepEqual(place([{ top: 190, bottom: 300 }], { end: 400 }), { top: 12, room: 170 }, 'no place for all of it: the largest, and its words scroll');
  assert.deepEqual(place([{ top: 88, bottom: 208 }], { end: 320 }), { top: 170, room: 150 }, 'no place that shows the numbers: it covers what it must');
  assert.deepEqual(place([{ top: 0, bottom: 400 }], { end: 400 }), { top: 12, room: 150 });
  assert.deepEqual(place([{ top: 88, bottom: 208 }], { end: 400, need: 900, least: 600 }), { top: 12, room: 388 }, 'very large text: never past the end of the window');
});

test('what a student types to draw on a flashcard is heard too', () => {
  const visual = read('lib/cardVisual.js');
  assert.match(visual, /if \(data\.status === 'crisis' && data\.reply\) \{\n\s+crisisShown\(\);\n\s+crisisArrived\(asked\);/);
  assert.ok(visual.indexOf('const asked = cardAccount()') < visual.indexOf("fetch('/api/visual', {\n    method"), 'for the account that asked');
  assert.match(read('components/CardPhoto.js'), /state\.status === 'crisis' && <CrisisReply text=\{state\.reply\} \/>/);
});

test('Tab goes from a window to the card over it and back, both ways', () => {
  const [stops, own] = [['x', 'make'], ['call', 'text', 'close']];
  const walk = (from, back) => card.cardTab(stops, own, from, back);
  assert.deepEqual(['make', 'call', 'text', 'close'].map(from => walk(from, false)), ['call', 'text', 'close', 'x']);
  assert.deepEqual(['x', 'close', 'call'].map(from => walk(from, true)), ['close', 'text', 'make']);
  assert.equal(walk('x', false), null, 'inside the window it is the window\'s own');
  assert.equal(walk('elsewhere', false), null);
});

test('the card follows a verdict, never the words of an answer', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /if \(data\?\.crisis === true \|\| isUnsavedCrisisReply\(data\) \|\| isCrisisReply\([^\n]*crisisArrived\(cardAt\);/);
  assert.equal((hook.match(/crisisArrived\(/g) || []).length, 1);
});

test('a verdict on words sent before a sign-out shows nothing', () => {
  const asked = card.cardAccount();
  resetStudentMemory();
  card.crisisArrived(asked);
  assert.equal(card.cardWaiting(), null);
  card.crisisArrived();
  assert.ok(card.cardWaiting());
  resetStudentMemory();
  assert.equal(card.cardWaiting(), null, 'and one that waits goes at sign-out');
});

test('a reload brings it back for 10 minutes, to the same account, unless it was closed', () => {
  const now = 5_000_000;
  card.crisisArrived(card.cardAccount(), now);
  card.keepCard('u1');
  assert.deepEqual([...sessionStorage.data], [['cordiaCrisisCard:u1', String(now)]], 'a time only, no words');
  assert.ok(isStudentKey('cordiaCrisisCard:u1'), 'cleared at sign-out');
  const reload = () => resetStudentMemory();
  reload();
  card.restoreCard('u2', now + 1000);
  assert.equal(card.cardWaiting(), null);
  card.restoreCard('u1', now + card.CARD_MS - 1);
  assert.ok(card.cardWaiting());
  card.keepCard('u1');
  assert.equal(sessionStorage.getItem('cordiaCrisisCard:u1'), String(now), 'a reload does not renew the 10 minutes');
  reload();
  card.restoreCard('u1', now + card.CARD_MS);
  assert.equal(card.cardWaiting(), null);
  assert.equal(sessionStorage.data.size, 0, 'an old one is cleared');
  card.crisisArrived(card.cardAccount(), now);
  card.keepCard('u1');
  card.cardDone('u1');
  card.restoreCard('u1', now + 1000);
  assert.equal(card.cardWaiting(), null);
});

test('every verdict is heard: one from the server on any words, and one from the word list on this device', async () => {
  await sendWords(Promise.resolve({ data: { crisis: false } }));
  assert.equal(card.cardWaiting(), null);
  await sendWords(Promise.resolve({ data: { crisis: true } }));
  assert.ok(card.cardWaiting());
  card.cardDone('u1');
  const down = async () => ({ ok: false });
  assert.equal(await screenTyped(down, 'What is a cell?'), '');
  assert.equal(card.cardWaiting(), null);
  assert.equal(await screenTyped(down, 'i want to kill myself'), CRISIS_TEXT);
  assert.ok(card.cardWaiting());
  card.cardDone('u1');
});

test('one card for the whole app, on every page, and closing it leaves nothing for Home or the next chat', () => {
  const app = read('pages/_app.js');
  assert.equal((app.match(/<CrisisCard /g) || []).length, 1);
  assert.equal((app.match(/\{crisisCard\}/g) || []).length, 2, 'public pages and the app');
  const close = read('components/CrisisCard.js');
  assert.match(close, /dropTurns\(window\.sessionStorage, getUserId\(\), NEXT_CHAT\)/);
  assert.match(close, /role="status"/);
});
