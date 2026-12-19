import test from 'node:test';
import assert from 'node:assert/strict';
import { alignProgress, applyResults, dueIndices, scheduleChanges, stampChanges } from '../lib/spacedReview.mjs';
import { dueCards } from '../lib/studyQueue.mjs';
import { saveableLevels } from '../lib/learnEngine.mjs';

const cards = ['alpha1', 'bravo2', 'charlie3'].map((id, index) => ({ front: `Q${index}`, back: `A${index}`, idea_id: id }));
const day = key => new Date(`${key}T10:00:00`);
// alpha known (box 2, due far out), bravo missed (due long ago), charlie never reviewed.
const stored = {
  known: [0], unknown: [1],
  schedule: { 0: { box: 2, due: '2999-01-01', id: 'alpha1' }, 1: { box: 0, due: '2000-01-01', id: 'bravo2' } },
};

test('reordering the cards keeps each card its own schedule', () => {
  const reordered = [cards[2], cards[0], cards[1]]; // charlie, alpha, bravo
  const aligned = alignProgress(stored, reordered);
  assert.deepEqual(aligned.schedule, { 1: stored.schedule[0], 2: stored.schedule[1] });
  assert.deepEqual(aligned.known, [1]);
  assert.deepEqual(aligned.unknown, [2]);
  // alpha is not due; bravo (missed) and charlie (new) are.
  assert.deepEqual(dueIndices(stored, 3, '2026-12-19', reordered), [0, 2]);
  assert.deepEqual(dueCards({ flashcards: reordered, flashcard_progress: stored }, '2026-12-19').map(card => card.idea_id), ['charlie3', 'bravo2']);
});

test('inserting a card at the front does not hand its position to another card', () => {
  const inserted = [{ front: 'New', back: 'N', idea_id: 'delta4' }, ...cards];
  assert.deepEqual(dueIndices(stored, 4, '2026-12-19', inserted), [0, 2, 3]);
  assert.equal(alignProgress(stored, inserted).schedule[1].id, 'alpha1');
});

test('a removed card leaves no entry behind for the card that took its place', () => {
  const aligned = alignProgress(stored, [cards[1], cards[2]]);
  assert.deepEqual(aligned.schedule, { 0: stored.schedule[1] });
  assert.deepEqual(aligned.known, []);
});

test('a stamped entry moving onto an unstamped entry\'s position does not overwrite it', () => {
  // alpha (stamped, was 0) now sits at 1; an unstamped entry at 1 would collide, one at 2 is free.
  const mixed = { known: [0, 1, 2], unknown: [], schedule: { 0: { box: 3, due: '2999-01-01', id: 'alpha1' }, 1: { box: 0, due: '2000-01-01' }, 2: { box: 1, due: '2999-02-02' } } };
  const aligned = alignProgress(mixed, [cards[2], cards[0], cards[1]]);
  assert.deepEqual(aligned.schedule, { 1: mixed.schedule[0], 2: mixed.schedule[2] });
  assert.deepEqual(aligned.known.sort(), [1, 2]);
  assert.deepEqual(aligned.unknown, []);
});

test('cards sharing an id pair off with that id\'s entries in order, none lost', () => {
  const twins = [{ front: 'a', idea_id: 'twin001' }, { front: 'b', idea_id: 'twin001' }, cards[1]];
  const dup = { known: [0, 1], unknown: [], schedule: { 0: { box: 1, due: '2999-01-01', id: 'twin001' }, 1: { box: 2, due: '2999-02-02', id: 'twin001' } } };
  const aligned = alignProgress(dup, [cards[1], twins[0], twins[1]]);
  assert.deepEqual(aligned.schedule, { 1: dup.schedule[0], 2: dup.schedule[1] });
  assert.deepEqual(aligned.known, [1, 2]);
});

test('progress saved before ids existed is read by position, as before', () => {
  const legacy = { known: [0], unknown: [], schedule: { 0: { box: 2, due: '2999-01-01' } } };
  assert.equal(alignProgress(legacy, [cards[1], cards[0]]), legacy);
  assert.deepEqual(dueIndices(legacy, 2, '2026-12-19', cards), [1]);
});

test('an answer is saved with the card id, at the card\'s current position', () => {
  const reordered = [cards[2], cards[0], cards[1]];
  const next = applyResults(stored, { known: [2] }, day('2026-12-19'), reordered); // bravo answered right
  assert.equal(next.schedule[2].box, 1);
  assert.equal(next.schedule[2].id, 'bravo2');
  assert.equal(next.schedule[1].id, 'alpha1');
  const changes = scheduleChanges(next, [2], reordered);
  assert.deepEqual(changes, { 2: { box: 1, due: '2026-12-21', known: true, id: 'bravo2' } });
});

test('cards saved without an id get one on the next save', () => {
  const legacy = { known: [0], unknown: [1], schedule: { 0: { box: 2, due: '2999-01-01' }, 1: { box: 0, due: '2000-01-01' }, 5: { box: 1, due: '2999-01-01' } } };
  assert.deepEqual(stampChanges(legacy, cards), {
    0: { box: 2, due: '2999-01-01', known: true, id: 'alpha1' },
    1: { box: 0, due: '2000-01-01', known: false, id: 'bravo2' },
  });
  assert.deepEqual(stampChanges(legacy, cards, 1), { 0: stampChanges(legacy, cards)[0] });
  assert.deepEqual(stampChanges(legacy, null), {});
});

test('Learn saves the question idea id beside its fingerprint', () => {
  const questions = [{ question: 'What makes ATP?', idea_id: 'alpha1' }, { question: 'No id here' }];
  const saved = saveableLevels(questions, { 0: { l: 2, at: '2026-12-19' }, 1: { l: 1, at: '2026-12-19' } });
  assert.equal(saved[0].id, 'alpha1');
  assert.equal('id' in saved[1], false);
});

test('read tools and the knowledge map align progress before reading positions', async () => {
  const { readFileSync } = await import('node:fs');
  const read = readFileSync(new URL('../lib/mcp/readTools.mjs', import.meta.url), 'utf8');
  const map = readFileSync(new URL('../components/KnowledgeMap.js', import.meta.url), 'utf8');
  const block = readFileSync(new URL('../components/BlockGame.js', import.meta.url), 'utf8');
  assert.doesNotMatch(read, /cardDue\(guide\??\.flashcard_progress/);
  assert.match(map, /alignProgress\(guide\.flashcard_progress, ids\.map/);
  assert.doesNotMatch(map, /cardLevel\((cluster\.)?guide\.flashcard_progress/);
  assert.match(block, /dueIndices\(guide\.flashcard_progress, cards\.length, undefined, guide\.flashcards\)/);
});

test('stampChanges re-sends at most 50 entries by default', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ idea_id: `idea${String(i).padStart(4, '0')}` }));
  const schedule = Object.fromEntries(many.map((_, i) => [i, { box: 1, due: '2026-01-01' }]));
  const progress = { schedule, known: many.map((_, i) => i), unknown: [] };
  assert.equal(Object.keys(stampChanges(progress, many)).length, 50);
});
