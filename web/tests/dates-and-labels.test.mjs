// Dashboard Upcoming vs no due date, the Calendar's "Show done", recording time words, Discover
// previews without Markdown marks, and one word pair on the flashcard counters and buttons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { splitUpcoming } from '../lib/courseWork.mjs';
import { visibleEntries } from '../lib/calendarViews.mjs';
import { minutesLeftLabel } from '../lib/minutesLeft.mjs';
import { previewLine } from '../lib/discover.mjs';
import { outlineLine } from '../lib/guideVisibility.mjs';

const NOW = new Date(2026, 11, 19, 10).getTime();
const day = n => new Date(NOW + n * 86400000).toISOString();

test('Upcoming is future-dated work, soonest first; undated work is listed apart', () => {
  const data = { upcoming: [{ id: 'c', due_at: day(9) }, { id: 'u1', due_at: null }, { id: 'a', due_at: day(1) }], undated: [{ id: 'u2' }] };
  const { upcoming, undated } = splitUpcoming(data, [{ id: 'b', due_at: day(3) }], NOW);
  assert.deepEqual(upcoming.map(item => item.id), ['a', 'b', 'c']);
  assert.deepEqual(undated.map(item => item.id), ['u1', 'u2']);
});

test('nothing dated means Upcoming is empty, however much has no date', () => {
  const { upcoming, undated } = splitUpcoming({ upcoming: [{ id: 'x' }, { id: 'y', due_at: 'soon' }] }, [], NOW);
  assert.equal(upcoming.length, 0);
  assert.equal(undated.length, 2);
});

test('finished deadlines and study time show only with Show done', () => {
  const deadlines = [{ id: 1, done: true }, { id: 2, done: false }];
  const blocks = [{ id: 'b1', done: true }, { id: 'b2' }];
  assert.deepEqual(visibleEntries(deadlines, blocks, false), { deadlines: [deadlines[1]], blocks: [blocks[1]] });
  assert.deepEqual(visibleEntries(deadlines, blocks, true), { deadlines, blocks });
  assert.deepEqual(visibleEntries(null, undefined, false), { deadlines: [], blocks: [] });
});

test('Show done is on unless a student turned it off', () => {
  const src = readFileSync(new URL('../components/calendar/CalendarViews.js', import.meta.url), 'utf8');
  assert.match(src, /getItem\(DONE_KEY\) !== '0'/);
  assert.match(src, /useState\(true\)/);
});

test('recording time left reads as hours and minutes', () => {
  assert.equal(minutesLeftLabel(45), '45 min left');
  assert.equal(minutesLeftLabel(60), '1 hour left');
  assert.equal(minutesLeftLabel(1200), '20 hours left');
  assert.equal(minutesLeftLabel(90), '1 hr 30 min left');
  assert.equal(minutesLeftLabel(0), '0 min left');
});

test('a Discover preview has no quote mark, bullet, heading mark or bold', () => {
  assert.equal(previewLine(['> Overview of **cell** respiration', '## Heading']), 'Overview of cell respiration');
  assert.equal(previewLine(['', '  - **Glycolysis** splits glucose']), 'Glycolysis splits glucose');
  assert.equal(previewLine([]), '');
  assert.equal(outlineLine('## Light reactions').heading, true);
});

test('the Record window is titled Record lecture; flashcard counters and buttons share one word pair', () => {
  const sheet = readFileSync(new URL('../components/NewSheet.js', import.meta.url), 'utf8');
  assert.match(sheet, /mode === 'record' \? 'Record lecture'/);
  const cards = readFileSync(new URL('../components/FlashcardViewer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(cards, />Know</);
  assert.doesNotMatch(cards, />Again </);
  assert.match(cards, /fc-count-label">Got it</);
  assert.match(cards, /fc-count-label">Still learning</);
  assert.match(cards, /answer\(false\)\}>Still learning <kbd>/);
  assert.match(cards, /answer\(true\)\}>Got it <kbd>/);
});

test('the flashcard keyboard tip uses the same word pair', () => {
  const tips = readFileSync(new URL('../lib/tips.js', import.meta.url), 'utf8');
  assert.match(tips, /1 Still learning · 2 Got it/);
});
