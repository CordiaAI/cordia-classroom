import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { againStep, deckPrint, gotItStep, roundResults, roundToSave, savedRound } from '../lib/flashcardRound.mjs';
import { INTERVALS, addDays, applyResults, scheduleChanges } from '../lib/spacedReview.mjs';

const day = key => new Date(`${key}T10:00:00`);

test('a card missed once in a round goes back to the first box, even after a later Got it', () => {
  // Card 0 was in box 2, card 1 in box 1, from earlier rounds.
  const before = { known: [0, 1], unknown: [], schedule: { 0: { box: 2, due: '2026-10-22' }, 1: { box: 1, due: '2026-10-22' } } };

  let round = { queue: [0, 1], known: [], missed: new Set() };
  round = againStep(round); // card 0: Again, to the back
  assert.deepEqual(round.queue, [1, 0]);
  round = gotItStep(round); // card 1: Got it
  round = gotItStep(round); // card 0: Got it
  assert.deepEqual(round.queue, []);

  const results = roundResults(round);
  assert.deepEqual(results, { known: [1, 0], missed: [0] });

  const after = applyResults(before, results, day('2026-10-22'));
  assert.equal(after.schedule[0].box, 0);
  assert.equal(after.schedule[0].due, addDays('2026-10-22', INTERVALS[0]));
  assert.deepEqual(after.schedule[1], { box: 2, due: addDays('2026-10-22', INTERVALS[2]) });
  assert.deepEqual(after.known, [1]);
  assert.deepEqual(after.unknown, [0]);

  // What gets saved (lib/progressSave.js): card 0 as not known, back tomorrow.
  const saved = scheduleChanges(after, [...results.known, ...results.missed]);
  assert.deepEqual(saved[0], { box: 0, due: '2026-10-23', known: false });
  assert.deepEqual(saved[1], { box: 2, due: addDays('2026-10-22', INTERVALS[2]), known: true });
});

test('a round with no misses moves every card up a box (a new card starts in the first)', () => {
  let round = { queue: [0, 1], known: [], missed: new Set() };
  round = gotItStep(gotItStep(round));
  const results = roundResults(round);
  assert.deepEqual(results, { known: [0, 1], missed: [] });
  const after = applyResults({}, results, day('2026-10-22'));
  assert.equal(after.schedule[0].box, 0);
  assert.equal(after.schedule[1].box, 0);
  const next = applyResults(after, results, day('2026-10-23'));
  assert.equal(next.schedule[0].box, 1);
});

test('a round part-way through is saved and picked up at the same card, only for the same cards', () => {
  const cards = [{ front: 'a', back: '1' }, { front: 'b', back: '2' }, { front: 'c', back: '3' }];
  let round = { queue: [0, 1, 2], known: [], missed: new Set() };
  round = againStep(round); // a: Again
  round = gotItStep(round); // b: Got it
  const saved = JSON.parse(JSON.stringify(roundToSave(round, cards)));
  const back = savedRound(saved, cards);
  assert.deepEqual(back.queue, [2, 0]);
  assert.deepEqual(back.known, [1]);
  assert.deepEqual([...back.missed], [0]);
  // Edited or reordered cards, nothing saved, or a round that doesn't add up: start fresh.
  assert.equal(savedRound(saved, [...cards, { front: 'd', back: '4' }]), null);
  assert.equal(savedRound(saved, [cards[1], cards[0], cards[2]]), null);
  assert.equal(savedRound(null, cards), null);
  assert.equal(savedRound({ ...saved, queue: [2, 2] }, cards), null);
  assert.equal(savedRound({ ...saved, queue: [], known: [0, 1, 2] }, cards), null);
  assert.notEqual(deckPrint(cards), deckPrint([{ front: 'a', back: '9' }, cards[1], cards[2]]));
});

test('the Flashcards page keeps its round with lib/resume.js, as Quiz and Learn do', () => {
  const viewer = readFileSync(new URL('../components/FlashcardViewer.js', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../pages/flashcards/study.js', import.meta.url), 'utf8');
  assert.match(viewer, /readResume\('cards', resumeId\)/);
  assert.match(viewer, /writeResume\('cards', resumeId/);
  assert.match(page, /resumeId=\{guideId\}/);
});
