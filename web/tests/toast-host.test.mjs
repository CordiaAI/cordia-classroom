// The app's one toast host (feedback F3, web/lib/toastHost.mjs): T7's Undo rules, app-wide.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MIN_LEFT_MS, UNDO_MS, createToastHost } from '../lib/toastHost.mjs';
import { SETTLED_MS, UNDO_MIN_MS, toastMs } from '../lib/guideActions.mjs';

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
  const lines = () => host.snapshot().items.map(item => [item.kind, item.text]);
  return { host, advance, lines };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('one live Undo: a newer one makes the older final (its request goes) and the became-final line names it', async () => {
  const { host, lines } = rig();
  const sent = [];
  host.undo({ title: 'One', onFinal: () => { sent.push('One'); return Promise.resolve({ ok: true }); } });
  assert.deepEqual(lines(), [['undo', 'One deleted']]);
  host.undo({ title: 'Lecture 10/19', verb: 'moved', text: 'Lecture 10/19 moved to FILM 201. Now private.' });
  assert.deepEqual(sent, ['One']);
  await flush();
  // Never silently replaced: the line says what became final, above the new Undo.
  assert.deepEqual(lines(), [['note', 'One deleted'], ['undo', 'Lecture 10/19 moved to FILM 201. Now private.']]);
  // A move made final by a newer Undo is named too (it has no request to wait for).
  host.undo({ title: 'Homework 10', verb: 'marked done' });
  assert.deepEqual(lines(), [['note', 'One deleted. Lecture 10/19 moved'], ['undo', 'Homework 10 marked done']]);
});

test('a delete the server refused is not called final: the failure says why instead', async () => {
  const { host, lines } = rig();
  host.undo({ title: 'One', onFinal: () => Promise.resolve({ ok: false }) });
  host.undo({ title: 'Two' });
  await flush();
  host.problem("That guide wasn't deleted: Classroom couldn't be reached. Try again.");
  assert.deepEqual(lines(), [['problem', "That guide wasn't deleted: Classroom couldn't be reached. Try again."], ['undo', 'Two deleted']]);
});

test('a failure, the became-final line, a message and the Undo show together, the Undo last; nothing hides anything', async () => {
  const { host, lines, advance } = rig();
  host.undo({ title: 'One', onFinal: () => Promise.resolve({ ok: true }) });
  host.undo({ title: 'Two' });
  await flush();
  host.problem('It failed.');
  host.say('Cover saved');
  assert.deepEqual(lines(), [['problem', 'It failed.'], ['note', 'One deleted'], ['note', 'Cover saved'], ['undo', 'Two deleted']]);
  advance(SETTLED_MS);
  // Each line goes on its own time; the Undo stays last.
  assert.equal(lines().at(-1)[0], 'undo');
});

// The reviewer's sequence (F3 r4, host-probe.mjs): two moves that made guides private, Undo pressed 0.8s after
// the second. The line names the first; "Moved back…" shows beside it for its own full time.
test('"Moved back" shows for its full time beside the became-final line, and a failure 0.5s into the line appears', async () => {
  const { host, lines, advance } = rig();
  host.undo({ title: 'A', verb: 'moved', text: 'A moved to FILM 201 Cinema. Now private.' });
  advance(300);
  const second = host.undo({ title: 'B', verb: 'moved', text: 'B moved to FILM 201 Cinema. Now private.' });
  await flush();
  assert.ok(lines().some(([kind, text]) => kind === 'note' && text === 'A moved'), 'the line names the first move');
  advance(500);
  host.problem("The outline wasn't written. Try again.");
  assert.ok(lines().some(([kind, text]) => kind === 'problem' && /outline/.test(text)), 'the failure shows beside the line');
  advance(300);
  host.press(second);
  const back = 'Moved back. Shared with MGT 300 again.';
  host.say(back);
  const shownFor = [];
  for (let at = 0; at <= toastMs(back) - 100; at += 100) { if (lines().some(([, text]) => text === back)) shownFor.push(at); advance(100); }
  assert.equal(shownFor.length, Math.floor((toastMs(back) - 100) / 100) + 1, '"Moved back" was hidden at some point: ' + JSON.stringify(shownFor));
});

test('an Undo stays its whole window (never under 5s), and only its window, its button or its owner remove it', () => {
  const { host, advance, lines } = rig();
  const ended = [];
  host.undo({ title: 'One', ms: 800, onFinal: why => ended.push(why) });
  for (let at = 0; at < UNDO_MIN_MS; at += 200) {
    host.say(`message ${at}`);
    host.problem(`problem ${at}`);
    assert.equal(lines().at(-1)[1], 'One deleted', `Undo shows at ${at}ms`);
    advance(200);
  }
  assert.deepEqual(lines().filter(([kind]) => kind === 'undo'), []);
  assert.deepEqual(ended, ['expired']);
  assert.ok(UNDO_MS >= UNDO_MIN_MS);
});

test('its button undoes once; a withdrawn Undo leaves without a word', () => {
  const { host, lines } = rig();
  const undone = [];
  const id = host.undo({ title: 'One', onUndo: () => undone.push('One'), onFinal: () => undone.push('final') });
  assert.equal(host.press(id), true);
  assert.equal(host.press(id), false);
  assert.deepEqual(undone, ['One']);
  const chat = host.undo({ title: 'Chat', text: 'Chat deleted' });
  host.withdraw(chat);
  assert.deepEqual(lines(), []);
});

test('a held Undo waits while it is pointed at, then gets at least 2 seconds', () => {
  const { host, advance, lines } = rig();
  const id = host.undo({ title: 'Chat', text: 'Chat deleted', hold: true });
  advance(5000);
  host.hold(id);
  advance(20000);
  assert.deepEqual(lines(), [['undo', 'Chat deleted']]);
  host.release(id);
  advance(MIN_LEFT_MS - 1);
  assert.deepEqual(lines(), [['undo', 'Chat deleted']]);
  advance(1);
  assert.deepEqual(lines(), []);
});

test('the host is the only thing that draws a toast, mounted once in the app root, outliving every page', () => {
  const app = read('pages/_app.js');
  assert.equal((app.match(/<ToastHost \/>/g) || []).length, 2, 'the signed-in app and the public pages (one at a time)');
  const host = read('components/ToastHost.js');
  // One layer: nothing sits on top of it; placement is measured clear of the tab bar, a composer, the Tutor bubble.
  assert.match(host, /export const OBSTACLES = '\.c-tabbar, form\.composer, \.c-tutor-bubble, \.miy-foot, \.chat-home-note, \[data-toast-clear\]';/);
  assert.match(host, /data-agent-target="toast\.undo"/);
  assert.doesNotMatch(host, /data-agent-wait/);
  // Motion: a 260ms rise in, a shorter fade out, inert while leaving, none with reduced motion.
  const css = read('styles/system.css');
  assert.match(css, /animation: c-toast-rise 260ms var\(--ease-out-toast\) both;/);
  assert.match(css, /\.c-toast-host > \.c-toast\[data-leaving\] \{ pointer-events: none; animation: c-toast-leave var\(--dur-exit\) var\(--ease-exit\) both; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.c-toast-host > \.c-toast, \.c-toast-host > \.c-toast\[data-leaving\] \{ animation: none; \} \}/);
  assert.match(host, /inert=\{item\.leaving \|\| undefined\}/);
  // The delete queue is the app's, not a page's: leaving a page never sends or drops its Undo.
  const undo = read('lib/undoDelete.js');
  assert.doesNotMatch(undo, /return \(\) => \{[^}]*flush/);
});
