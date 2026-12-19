import test from 'node:test';
import assert from 'node:assert/strict';
import { cardsDueTotal, cardsReviewed } from '../lib/cardCounts.mjs';
import { dueCount } from '../lib/studyQueue.mjs';

// Guide a: 3 cards, one reviewed (not due), one reviewed and due, one new. Guide b: 2 new cards.
const A = { id: 'a', flashcard_count: 3, flashcard_progress: { schedule: { 0: { box: 2, due: '2999-01-01' }, 1: { box: 0, due: '2000-01-01' } } } };
const B = { id: 'b', flashcard_count: 2 };
const EMPTY = { id: 'c', flashcard_count: 0 };

test('cards due is one number: reviewed cards whose day has come plus cards never reviewed', () => {
  assert.equal(dueCount(A), 2);
  assert.equal(cardsDueTotal([A, B, EMPTY]), 4);
  assert.equal(cardsDueTotal([]), 0);
  assert.equal(cardsDueTotal(null), 0);
});

test('a full guide and its list summary count the same cards due', () => {
  const full = { id: 'a', flashcards: [{ front: 'x' }, { front: 'y' }, { front: 'z' }], flashcard_progress: A.flashcard_progress };
  assert.equal(cardsDueTotal([full]), cardsDueTotal([A]));
});

test('a list summary with card_ids counts like the full guide when cards were reordered', () => {
  // alpha (not due) and bravo (missed, due) stamped; the cards now read charlie, alpha, bravo.
  const progress = { known: [0], unknown: [1], schedule: { 0: { box: 2, due: '2999-01-01', id: 'alpha1' }, 1: { box: 0, due: '2000-01-01', id: 'bravo2' } } };
  const ids = ['charlie3', 'alpha1', 'bravo2'];
  const full = { id: 'r', flashcards: ids.map(idea_id => ({ front: idea_id, idea_id })), flashcard_progress: progress };
  const summary = { id: 'r', flashcard_count: 3, card_ids: ids, flashcard_progress: progress };
  assert.equal(dueCount(full), 2); // charlie (new) and bravo; by position it would be 1 (alpha shows at 0)
  assert.equal(dueCount(summary), dueCount(full));
  assert.equal(cardsDueTotal([summary]), cardsDueTotal([full]));
});

test('cards reviewed adds the same study-log days wherever it is shown', () => {
  const days = [{ date: '2026-09-02', cards: 3 }, { date: '2026-12-01', cards: 0 }, { date: '2026-12-10', cards: 4 }, { date: '2026-12-11' }];
  assert.equal(cardsReviewed(days), 7);
  assert.equal(cardsReviewed(days, '2026-11-01'), 4);
  assert.equal(cardsReviewed(undefined), 0);
});
