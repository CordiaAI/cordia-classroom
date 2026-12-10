// The app's one toast host (feedback F3, web/lib/toastHost.mjs): one toast at a time in one fixed slot, the current
// message and the "Undo <item>" chip side by side (Jude, 2026-12-02), and Jude's three Undo rules (2026-12-05).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MIN_LEFT_MS, REPLACE_GUARD_MS, UNDO_MS, chipLabel, createToastHost, withoutName } from '../lib/toastHost.mjs';
import { UNDO_MIN_MS, toastMs } from '../lib/guideActions.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// A host on a fake clock: advance(ms) runs every timer due by then, in order.
function rig() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  const setTimer = (fn, ms) => { const id = next++; timers.set(id, { fn, at: now + ms }); return id; };
  const clearTimer = id => timers.delete(id);
  const host = createToastHost({ setTimer, clearTimer, now: () => now });
  const advance = ms => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  // What the slot shows: [message kind, message text] and the chip's label.
  const slot = () => { const { message, undo } = host.snapshot(); return { message: message ? [message.kind, message.text] : null, chip: undo ? undo.label : null }; };
  const said = () => host.snapshot().said.map(entry => [entry.kind, entry.text]);
  return { host, advance, slot, said };
}

test('one message at a time: a newer message replaces the current one, and each leaves on its own time', () => {
  const { host, slot, advance } = rig();
  host.say('Cover saved');
  host.say('Moved to FILM 201');
  assert.deepEqual(slot(), { message: ['note', 'Moved to FILM 201'], chip: null });
  advance(toastMs('Moved to FILM 201'));
  assert.deepEqual(slot(), { message: null, chip: null });
});

test('an ordinary message never replaces a failure (it is still announced); a newer failure replaces it', () => {
  const { host, slot, said, advance } = rig();
  host.problem("That guide wasn't moved: Classroom couldn't be reached.");
  host.say('Moved to FILM 201');
  host.undo({ title: 'Related rates' });
  assert.deepEqual(slot().message, ['problem', "That guide wasn't moved: Classroom couldn't be reached."]);
  assert.equal(slot().chip, 'Undo Related rates', 'the chip shows beside the failure');
  assert.deepEqual(said(), [
    ['alert', "That guide wasn't moved: Classroom couldn't be reached."],
    ['polite', 'Moved to FILM 201'],
    ['polite', 'Related rates deleted'],
  ]);
  host.problem('That didn’t save. Try again.');
  assert.deepEqual(slot().message, ['problem', 'That didn’t save. Try again.']);
  // The failure stays until it times out or is dismissed.
  const { id } = host.snapshot().message;
  assert.equal(host.dismiss(id), true);
  assert.equal(slot().message, null);
  host.problem('It failed again.');
  advance(toastMs('It failed again.') - 1);
  assert.deepEqual(slot().message, ['problem', 'It failed again.']);
  advance(1);
  assert.equal(slot().message, null);
});

test('every message is announced when it appears, in order, even one replaced at once', () => {
  const { host, said } = rig();
  host.say('One');
  host.say('Two');
  host.problem('Three failed');
  host.undo({ title: 'Four', shortcut: true });
  assert.deepEqual(said(), [['polite', 'One'], ['polite', 'Two'], ['alert', 'Three failed'], ['polite', 'Four deleted']]);
  assert.equal(host.snapshot().said.at(-1).shortcut, true, 'the reader adds the Ctrl/Cmd+Z hint');
  const numbers = host.snapshot().said.map(entry => entry.n);
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
});

test('one live Undo: a newer one replaces the chip and the older becomes final silently (its request goes)', () => {
  const { host, slot, said } = rig();
  const sent = [];
  host.undo({ title: 'One', onFinal: why => sent.push(['One', why]) });
  assert.deepEqual(slot(), { message: ['note', 'One deleted'], chip: 'Undo One' });
  host.undo({ title: 'Lecture 10/19', verb: 'moved', text: 'Lecture 10/19 moved to FILM 201. Now private.' });
  assert.deepEqual(sent, [['One', 'replaced']]);
  assert.deepEqual(slot(), { message: ['note', 'Lecture 10/19 moved to FILM 201. Now private.'], chip: 'Undo Lecture 10/19' });
  // No "became final" line.
  assert.ok(!said().some(([, text]) => /One deleted\./.test(text) || /^One and/.test(text)));
  assert.equal(chipLabel('x'.repeat(60)), `Undo ${'x'.repeat(60)}`, 'the chip names its item in full (its accessible name; the screen cuts it in the middle)');
  assert.equal(chipLabel('  3.9 Related   rates '), 'Undo 3.9 Related rates');
});

test('the chip stays its whole window (never under 5s) whatever messages come and go, then still undoes', () => {
  const { host, advance, slot } = rig();
  const undone = [];
  const id = host.undo({ title: 'One', ms: 800, onUndo: () => undone.push('One') });
  for (let at = 0; at < UNDO_MIN_MS - 200; at += 200) {
    host.say(`message ${at}`);
    if (at % 1000 === 0) host.problem(`problem ${at}`);
    assert.equal(slot().chip, 'Undo One', `the chip shows at ${at}ms`);
    advance(200);
  }
  assert.equal(host.press(id), true);
  assert.deepEqual(undone, ['One']);
  assert.equal(slot().chip, null);
  assert.ok(UNDO_MS >= UNDO_MIN_MS);
});

test('its window ends it: final, and the chip goes', () => {
  const { host, advance, slot } = rig();
  const ended = [];
  host.undo({ title: 'One', ms: 800, onFinal: why => ended.push(why) });
  advance(UNDO_MIN_MS - 1);
  assert.equal(slot().chip, 'Undo One');
  advance(1);
  assert.equal(slot().chip, null);
  assert.deepEqual(ended, ['expired']);
});

test('a press within about 300ms after the chip changes to a newer item undoes nothing (Jude, 2026-12-05)', () => {
  const fresh = rig();
  const log = [];
  fresh.host.undo({ title: 'A', onUndo: () => log.push('A'), onFinal: () => log.push('A final') });
  fresh.advance(1000);
  const second = fresh.host.undo({ title: 'B', onUndo: () => log.push('B') });
  let clock = 0;
  for (const at of [1, 51, 122, 251]) {
    fresh.advance(at - clock);
    clock = at;
    assert.equal(fresh.host.press(second), false, `a press ${at}ms after the swap is ignored`);
  }
  assert.deepEqual(log, ['A final']);
  fresh.advance(402 - clock);
  assert.equal(fresh.host.press(second), true, 'a press 402ms after the swap undoes B');
  assert.deepEqual(log, ['A final', 'B']);
  assert.ok(REPLACE_GUARD_MS >= 250 && REPLACE_GUARD_MS <= 400);
});

test('a first chip (nothing replaced) has no guard in the host: the slot holds presses until it is fully shown', () => {
  const { host } = rig();
  const id = host.undo({ title: 'One', onUndo: () => {} });
  assert.equal(host.snapshot().undo.replaced, false);
  assert.equal(host.press(id), true);
});

test('a withdrawn Undo leaves without a word; only the live one answers', () => {
  const { host, slot } = rig();
  const undone = [];
  const id = host.undo({ title: 'One', onUndo: () => undone.push('One') });
  assert.equal(host.press(id), true);
  assert.equal(host.press(id), false);
  assert.deepEqual(undone, ['One']);
  const chat = host.undo({ title: 'Chat', text: 'Chat deleted' });
  host.withdraw(chat);
  assert.equal(slot().chip, null);
});

test('a held Undo waits while it is pointed at, then gets at least 2 seconds', () => {
  const { host, advance, slot } = rig();
  const id = host.undo({ title: 'Chat', text: 'Chat deleted', hold: true });
  advance(5000);
  host.hold(id);
  advance(20000);
  assert.equal(slot().chip, 'Undo Chat');
  host.release(id);
  advance(MIN_LEFT_MS - 1);
  assert.equal(slot().chip, 'Undo Chat');
  advance(1);
  assert.equal(slot().chip, null);
});

test('the host draws one fixed slot: no stack, no measuring, no became-final line', () => {
  const app = read('pages/_app.js');
  assert.equal((app.match(/<ToastHost \/>/g) || []).length, 2, 'the signed-in app and the public pages (one at a time)');
  const host = read('components/ToastHost.js');
  // Only the chip's label is measured (to cut it in the middle to its column's room); the slot's place never is.
  const label = host.slice(host.indexOf('let measuring = null;'), host.indexOf('// What was just there, kept a moment'));
  assert.match(label, /function ChipLabel/);
  // From 768px the slot goes below the page's own header (F3 review, finding 1): usePageTop reads the page's header
  // rows (data-toast-below, by layout offsets) and sets --toast-page-top. It never reads the slot or what it holds.
  const pageTop = host.slice(host.indexOf("const BELOW = '[data-toast-below]';"), host.indexOf('export default function ToastHost'));
  assert.match(pageTop, /function usePageTop/);
  assert.match(pageTop, /setProperty\('--toast-page-top', value\)/);
  assert.doesNotMatch(pageTop, /c-toast|getBoundingClientRect|toast-top'|toast-left|toast-w\b/);
  assert.doesNotMatch(host.replace(label, '').replace(pageTop, ''), /OBSTACLES|getBoundingClientRect|ResizeObserver|setInterval|placement\(|clipPath|toast-room/);
  // The label tells the slot only how wide the whole label is (--chip-need, the chip column's least width); it never
  // reads or sets where the slot is.
  const need = /el\.closest\('\.c-toast-host'\)\?\.style\.setProperty\('--chip-need', [^\n]*\n/;
  assert.match(label, need);
  assert.doesNotMatch(label.replace(need, ''), /\.c-toast-host|toast-top|toast-left|toast-w\b/);
  assert.match(host, /data-agent-target="toast\.undo"/);
  assert.doesNotMatch(host, /data-agent-wait/);
  // The chip takes no press until it is ready; focus goes to it only then.
  assert.match(host, /aria-disabled=\{!ready \|\| undefined\}/);
  assert.match(host, /const press = id => \{ if \(readyRef\.current\) toasts\.press\(id\); \};/);
  const lib = read('lib/toastHost.mjs');
  assert.doesNotMatch(lib, /settle|toastStack/);
  const actions = read('lib/guideActions.mjs');
  assert.doesNotMatch(actions, /SETTLED_MS|settledLine|toastStack/);
  // The slot's place is CSS from the layout alone.
  const css = read('styles/system.css');
  assert.match(css, /\.c-toast-host \{\n(  --toast-[wl][^\n]*\n){2}  position: fixed; top: var\(--toast-top\); left: var\(--toast-left\); width: var\(--toast-w\);/);
  // From 768px: below the page's header, except while a tool pane covers the page.
  assert.match(css, /--toast-top: max\(var\(--toast-base-top\), calc\(var\(--toast-page-top, 0px\) \+ 8px\)\);/);
  assert.match(css, /:root:has\(\.tool-pane-slot\.is-over\) \{ --toast-top: var\(--toast-base-top\); \}/);
  for (const page of ['pages/library.js', 'components/ClassProject.js', 'pages/guide/[id].js']) assert.match(read(page), /data-toast-below/, page);
  assert.match(css, /\.tool-pane-slot\.is-over \.tool-pane \{ top: var\(--toast-clear-top\); \}/);
  assert.match(css, /:root \.tutor-drawer-shell \{ top: var\(--toast-clear-top\); \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\n  \.c-toast-host \.c-toast, \.c-toast-host \.c-toast\[data-leaving\], \.c-toast-chip-label, \.c-toast-chip-label\[data-leaving\] \{ animation: none; \}/);
  // The delete queue is the app's, not a page's: leaving a page never sends or drops its Undo.
  const undo = read('lib/undoDelete.js');
  assert.doesNotMatch(undo, /return \(\) => \{[^}]*flush/);
});

// F3 review, finding 3: on phones the chip beside an Undo's message names the item, so the message shown there leaves
// the name out and the chip has room to show it whole. The whole message is what is announced.
test("an Undo's message has a short form without the item's name (shown on phones beside the chip); the whole one is announced", () => {
  assert.equal(withoutName('Supply chains deleted', 'Supply chains'), 'Deleted');
  assert.equal(withoutName('Supply chains moved to FILM 201 Cinema. Now private.', 'Supply chains'), 'Moved to FILM 201 Cinema. Now private.');
  assert.equal(withoutName('Midterm review marked done', 'Midterm review'), 'Marked done');
  // A message that does not start with the name has no short form (the whole message shows).
  assert.equal(withoutName('Moved to FILM 201', 'Supply chains'), '');
  assert.equal(withoutName('', 'Supply chains'), '');
  // A long name is cut at 40 characters in the message; the short form still drops it.
  const long = '3.9 Related rates and implicit derivatives, part A';
  const { host, said } = rig();
  host.undo({ title: long, onUndo: () => {} });
  const { message } = host.snapshot();
  assert.equal(message.short, 'Deleted');
  assert.match(message.text, /^3\.9 Related rates and implicit derivati… deleted$/);
  assert.deepEqual(said().at(-1), ['polite', message.text]);
  // A plain message has none.
  host.say('Cover saved');
  assert.equal(host.snapshot().message.short, undefined);
});
