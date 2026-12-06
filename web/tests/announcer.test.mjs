import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAY_GAP_MS, SAY_HOLD_MS, createAnnouncer } from '../lib/announcer.mjs';
import { middleCut } from '../lib/middleCut.mjs';

// A clock the test moves by hand.
function clock() {
  let now = 0;
  let timers = [];
  let seq = 0;
  return {
    now: () => now,
    setTimer: (fn, ms) => { const id = ++seq; timers.push({ id, at: now + ms, fn }); return id; },
    clearTimer: id => { timers = timers.filter(t => t.id !== id); },
    run(ms) {
      const end = now + ms;
      for (;;) {
        const due = timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        timers = timers.filter(t => t !== due);
        now = due.at;
        due.fn();
      }
      now = end;
    },
  };
}
function harness() {
  const c = clock();
  const said = [];
  const a = createAnnouncer({ show: (kind, text) => said.push([c.now(), kind, text]), setTimer: c.setTimer, clearTimer: c.clearTimer });
  return { c, a, said, lines: () => said.filter(([, , text]) => text) };
}

test('announcer: a failure is said at once, never behind messages', () => {
  const { c, a, lines } = harness();
  a.add('polite', 'Moved to FILM 201 Cinema');
  a.add('polite', 'Spare guide 0 deleted');
  a.add('polite', 'Spare guide 1 deleted');
  a.add('alert', "That guide wasn't moved");
  c.run(5000);
  const alert = lines().find(([, kind]) => kind === 'alert');
  assert.equal(alert[0], 0, 'the alert is in its region at once');
});

test('announcer: every line, in order, each held SAY_HOLD_MS with an empty gap, the same words twice said twice', () => {
  const { c, a, said, lines } = harness();
  for (const text of ['Cover saved', 'Cover saved', 'Card saved']) a.add('polite', text);
  c.run(5000);
  assert.deepEqual(lines().map(([, , text]) => text), ['Cover saved', 'Cover saved', 'Card saved']);
  assert.deepEqual(lines().map(([at]) => at), [0, SAY_HOLD_MS + SAY_GAP_MS, 2 * (SAY_HOLD_MS + SAY_GAP_MS)]);
  // Between the two "Cover saved" the region was empty, so the second is a change a screen reader hears.
  const empties = said.filter(([at, , text]) => !text && at > 0 && at < SAY_HOLD_MS + SAY_GAP_MS);
  assert.equal(empties.length, 1);
});

test('announcer: the review\'s burst (a move, a delete, a delete) has every line in its region within 1s', () => {
  const { c, a, lines } = harness();
  a.add('polite', 'Moved to FILM 201 Cinema');
  c.run(300);
  a.add('polite', 'Spare guide 0 deleted');
  c.run(300);
  a.add('polite', 'Spare guide 1 deleted');
  c.run(5000);
  const at = Object.fromEntries(lines().map(([time, , text]) => [text, time]));
  assert.ok(at['Spare guide 0 deleted'] - 300 <= 1000, `the delete was said ${at['Spare guide 0 deleted'] - 300}ms after it`);
  assert.ok(at['Spare guide 1 deleted'] - 600 <= 1000, `the second delete was said ${at['Spare guide 1 deleted'] - 600}ms after it`);
});

test('announcer: pausing (an unmount) keeps the line being said, and resuming says it again', () => {
  const { c, a, lines } = harness();
  a.add('polite', 'Cover saved');
  a.add('polite', 'Card saved');
  c.run(100);
  a.pause();
  c.run(2000);
  assert.deepEqual(lines().map(([, , text]) => text), ['Cover saved']);
  a.resume();
  c.run(2000);
  assert.deepEqual(lines().map(([, , text]) => text), ['Cover saved', 'Cover saved', 'Card saved']);
});

test('middleCut: the start and the end of the name both show, cut by what fits', () => {
  const fitsIn = width => text => [...text].length <= width; // one unit a character
  assert.equal(middleCut('Undo Spare guide 0', fitsIn(40), 'Undo '), 'Undo Spare guide 0', 'it fits: whole');
  const a = middleCut('Undo Spare guide 0', fitsIn(14), 'Undo ');
  const b = middleCut('Undo Spare guide 1', fitsIn(14), 'Undo ');
  assert.ok(a.startsWith('Undo Spare') && a.endsWith('0') && a.includes('…') && [...a].length <= 14, a);
  assert.notEqual(a, b, 'two names that differ at the end look different');
  const long = middleCut('Undo 3.9 Related rates and implicit derivatives', fitsIn(24), 'Undo ');
  assert.ok(long.startsWith('Undo 3.9') && long.endsWith('derivatives'.slice(-4)) && [...long].length <= 24, long);
  // Too narrow for anything but the last character: still says which one.
  assert.equal(middleCut('Undo Spare guide 7', fitsIn(3), 'Undo ').slice(-1), '7');
});
