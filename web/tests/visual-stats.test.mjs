import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSpec, KINDS_2D, KINDS_ALL } from '../lib/visualSpec.mjs';
import { describeVisual } from '../lib/server/visualCheck.mjs';

const card = stats => cleanSpec({ kind: 'stats', title: 'My month', alt: 'My study month in numbers', stats }, KINDS_2D);

test('a share card keeps real figures, each with what it counts', () => {
  const spec = card({ headline: 'My December on Cordia', items: [
    { value: '12', unit: 'days', label: 'Study streak' },
    { value: '86%', label: 'Average quiz score', detail: '9 quizzes' },
    { value: '10.7', unit: 'hours', label: 'Studied' },
  ], note: 'Last 30 days' });
  assert.equal(spec.kind, 'stats');
  assert.equal(spec.stats.items.length, 3);
  assert.deepEqual(spec.stats.items[1], { value: '86%', unit: '', label: 'Average quiz score', detail: '9 quizzes' });
  assert.equal(spec.stats.note, 'Last 30 days');
});

test('filler without a number, or without a label, is dropped; fewer than two figures is no card', () => {
  const spec = card({ items: [{ value: 'Great!', label: 'Motivation' }, { value: '12', label: '' }, { value: '5', label: 'Guides made' }, { value: '3', label: 'Classes' }] });
  assert.deepEqual(spec.stats.items.map(item => item.label), ['Guides made', 'Classes']);
  assert.equal(card({ items: [{ value: 'Lots', label: 'Effort' }, { value: '4', label: 'Quizzes' }] }), null);
  assert.equal(card({ items: 'nope' }), null);
});

test('at most six figures, and stats is a 2D kind', () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ value: String(i + 1), label: `Figure ${i + 1}` }));
  assert.equal(card({ items }).stats.items.length, 6);
  assert.ok(KINDS_2D.includes('stats') && KINDS_ALL.includes('stats'));
});

test('the fact check reads every figure on the card', () => {
  const spec = card({ headline: 'Brag sheet', items: [{ value: '12', unit: 'days', label: 'Study streak' }, { value: '86%', label: 'Average quiz score' }] });
  const described = describeVisual(spec);
  assert.match(described, /12 days/);
  assert.match(described, /86%/);
  assert.match(described, /Average quiz score/);
});

test('a server-built card is shown as sent: no drawing, no Regenerate, a paper background in the download', async () => {
  const { readFileSync } = await import('node:fs');
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const napkin = read('components/NapkinVisual.js');
  assert.match(napkin, /spec: given = null/);
  assert.match(napkin, /if \(!auto \|\| !text \|\| state\.fixed\) return;/);
  assert.match(napkin, /!used && !state\.fixed && \(state\.redraws/);
  assert.match(read('components/TutorMessages.js'), /<NapkinVisual key=\{message\.visual\.spec \? JSON\.stringify\(message\.visual\.spec\) : message\.visual\.text\} spec=\{message\.visual\.spec \|\| null\}/);
  assert.match(read('components/visuals/StatsVisual.js'), /<rect width="100%" height="100%" rx="16" fill="\$\{paper\}"\/>/);
});
