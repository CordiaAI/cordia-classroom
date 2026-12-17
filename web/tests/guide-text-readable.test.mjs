// readableText (lib/guideText.mjs): guide or uploaded HTML as plain text for Practice, with
// paragraph breaks kept, every tag removed and entities decoded once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readableText } from '../lib/guideText.mjs';

test('block tags become line breaks and the paragraphs stay apart', () => {
  assert.equal(readableText('<h2>Cells</h2><p>Mitochondria make ATP.</p><p>Ribosomes make <b>proteins</b>.</p>'),
    'Cells\n\nMitochondria make ATP.\n\nRibosomes make proteins.');
  assert.equal(readableText('Line one<br>Line two'), 'Line one\nLine two');
  assert.equal(readableText(null), '');
});

test('entities are decoded once, with &amp; last', () => {
  assert.equal(readableText('<p>A &amp; B &lt; C&nbsp;D</p>'), 'A & B < C D');
  assert.equal(readableText('<p>Write &amp;lt;b&amp;gt; for bold</p>'), 'Write &lt;b&gt; for bold');
});

test('tags are removed until none are left', () => {
  assert.equal(readableText('a<<b>i>b'), 'ab');
  assert.doesNotMatch(readableText('<<b>em>x</em>'), /<em>/);
});

test('Practice uses the shared helper', async () => {
  const practice = await readFile(new URL('../components/PracticeWorkspace.js', import.meta.url), 'utf8');
  assert.match(practice, /import \{ readableText(?:, sourceItems)? \} from '\.\.\/lib\/guideText\.mjs'/);
  assert.doesNotMatch(practice, /function readableText/);
});

test('PRACTICE-REVEAL: the Source panel keeps questions and hides each answer on its own', async () => {
  const { sourceItems } = await import('../lib/guideText.mjs');
  assert.deepEqual(sourceItems('Q1: What is a cadence?\nA1: A closing progression.\n\nQ2: What is a triad?\nA2: Three notes stacked in thirds.'), [
    { question: 'What is a cadence?', answer: 'A closing progression.' },
    { question: 'What is a triad?', answer: 'Three notes stacked in thirds.' },
  ]);
  // Notes or an uploaded file (no Q/A): each paragraph is hidden on its own.
  assert.deepEqual(sourceItems('First part.\n\nSecond part.'), [{ question: '', answer: 'First part.' }, { question: '', answer: 'Second part.' }]);
  assert.deepEqual(sourceItems(''), []);
  // Nothing is lost: lines under an answer stay with it, and text before the first question is its own part.
  assert.deepEqual(sourceItems('Read chapter 4 first.\n\nQ1: Name the parts.\nA1: Three parts:\n- exposition\n- development'), [
    { question: '', answer: 'Read chapter 4 first.' },
    { question: 'Name the parts.', answer: 'Three parts:\n- exposition\n- development' },
  ]);
  const practice = await readFile(new URL('../components/PracticeWorkspace.js', import.meta.url), 'utf8');
  // One click on an answer toggles that answer only; nothing reveals the whole panel.
  assert.match(practice, /onClick=\{\(\) => setShownBlocks\(all => \(\{ \.\.\.all, \[index\]: !all\[index\] \}\)\)\}/);
  assert.doesNotMatch(practice, /Object\.fromEntries\(sourceBlocks/);
});
