// A quote's timestamp is the transcript segment it was said in, never the model's guess.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanAnalysis, locate } from '../lib/server/lectureLibrary.mjs';

const segments = [
  { start_ms: 0, text: 'Welcome back everyone, today we start with cell energy.' },
  { start_ms: 24000, text: 'The mitochondria makes most of the ATP in the cell.' },
  { start_ms: 95000, text: 'This will definitely be on the midterm exam, so' },
  { start_ms: 101000, text: 'memorise the steps of glycolysis in order.' },
];
const text = segments.map(item => `[${item.start_ms}] ${item.text}`).join('\n');
const starts = segments.map(item => item.start_ms);

test('each quote maps to the segment it comes from', () => {
  assert.equal(locate('The mitochondria makes most of the ATP', segments), 24000);
  assert.equal(locate('definitely be on the midterm', segments), 95000);
  assert.equal(locate('Memorise the steps of glycolysis in order', segments), 101000);
});

test('a quote that spans two segments takes the first one', () => {
  assert.equal(locate('on the midterm exam, so memorise the steps', segments), 95000);
});

test('no match means no timestamp, not a wrong one', () => {
  assert.equal(locate('something nobody said in this lecture', segments), null);
  assert.equal(locate('too short', segments), null);
});

test('cleanAnalysis ignores the model at_ms for watch_for and todos', () => {
  const raw = {
    watch_for: [
      { point: 'Energy', why: 'emphasis', quote: 'The mitochondria makes most of the ATP', at_ms: 24000 },
      { point: 'Exam', why: 'exam', quote: 'This will definitely be on the midterm exam', at_ms: 24000 },
    ],
    todos: [{ title: 'Memorise glycolysis', quote: 'memorise the steps of glycolysis in order', at_ms: 0 }],
  };
  const out = cleanAnalysis(raw, { text, starts, segments, classes: [] });
  assert.deepEqual(out.watch_for.map(item => item.at_ms), [24000, 95000]);
  assert.equal(out.todos[0].at_ms, 101000);
});

test('an untimed lecture keeps 0 and the page hides the button', () => {
  const out = cleanAnalysis({ watch_for: [{ point: 'x', quote: 'The mitochondria makes most of the ATP' }] }, { text: segments[1].text, starts: [], segments: [], classes: [] });
  assert.equal(out.watch_for[0].at_ms, 0);
});
