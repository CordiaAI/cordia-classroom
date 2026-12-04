import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SHOWN_CLAIMS, inlineParts, parseTutorAnswer, readableMath, sourceChip, uncheckedLine } from '../lib/tutorFormat.mjs';

test('LaTeX math becomes symbols a student can read', () => {
  assert.equal(readableMath('\\(x^2 \\times 3 \\leq \\frac{a}{b}\\)'), 'x² × 3 ≤ (a)/(b)');
  assert.equal(readableMath('7 \\equiv 1 \\pmod{3}'), '7 ≡ 1 (mod 3)');
});

test('bold is split into parts and never parsed as HTML', () => {
  assert.deepEqual(inlineParts('**Key term** and <b>x</b>'), [
    { text: 'Key term', bold: true, italic: false },
    { text: ' and <b>x</b>', bold: false, italic: false },
  ]);
});

test('answers become paragraphs, bullets, numbered steps with work, and notes', () => {
  const blocks = parseTutorAnswer([
    'The inverse of 5 mod 26 is **21**.',
    '',
    '1. **Use the extended Euclidean algorithm**',
    '26 = 5 × 5 + 1',
    '> Divide and keep the remainder.',
    '2. **Check the answer**',
    '- 5 × 21 = 105',
    '',
    'Want to try 7 mod 26?',
  ].join('\n'));
  assert.deepEqual(blocks.map(block => block.type), ['paragraph', 'step', 'step', 'paragraph']);
  assert.deepEqual(blocks[1].children, [{ type: 'work', text: '26 = 5 × 5 + 1' }, { type: 'note', text: 'Divide and keep the remainder.' }]);
  assert.deepEqual(blocks[2].children, [{ type: 'bullet', text: '5 × 21 = 105' }]);
});

test('the unchecked line shows only when the check found claims, and names them', () => {
  assert.equal(uncheckedLine([]), null);
  assert.equal(uncheckedLine(undefined), null);
  assert.equal(uncheckedLine(['', '  ', 7, null]), null);
  const one = uncheckedLine(['Ra']);
  assert.deepEqual(one.claims, ['Ra']);
  assert.match(one.offer, /check it\.$/);
  const many = uncheckedLine(['Rembrandt', '1642', '“The Night Watch”']);
  assert.deepEqual(many.claims, ['Rembrandt', '1642', '“The Night Watch”']);
  assert.match(many.offer, /check them\.$/);
  assert.equal(uncheckedLine(Array.from({ length: 20 }, (_, n) => `claim ${n}`)).claims.length, MAX_SHOWN_CLAIMS);
});

test('italics (TU2 final round): *x* and _x_ render as emphasis, and bold, lists, a lone asterisk, multiplication, snake_case and math stay as they were', () => {
  const parts = text => inlineParts(text).map(part => [part.text, part.bold, part.italic]);
  assert.deepEqual(parts('*Pierrot lunaire* by Schoenberg'), [['Pierrot lunaire', false, true], [' by Schoenberg', false, false]]);
  assert.deepEqual(parts('_Psalm 24_ is a setting'), [['Psalm 24', false, true], [' is a setting', false, false]]);
  assert.deepEqual(parts('**Step 1** then *why*'), [['Step 1', true, false], [' then ', false, false], ['why', false, true]]);
  assert.deepEqual(parts('***both***'), [['both', true, true]]);
  for (const kept of ['2 * 3 * 4', 'a*b*c', 'x = a * b', '* a lone asterisk', 'snake_case_word', 'my_var_name = 3', '5 * x^2 * y', 'n_items']) {
    assert.deepEqual(parts(kept), [[kept, false, false]], kept);
  }
  // A list item keeps its marker for the block parser; its italic word is emphasis.
  assert.deepEqual(parseTutorAnswer('- the *allegro* movement').map(block => block.type), ['bullet']);
  assert.deepEqual(parts('the *allegro* movement').map(([text, , italic]) => [text, italic]), [['the ', false], ['allegro', true], [' movement', false]]);
});

test('the general-knowledge chip shows only once the claims check found something (TU2 final round)', () => {
  const general = { type: 'general', title: 'General knowledge, not your study material' };
  assert.equal(sourceChip({ source: general }), null, 'before the check answers');
  assert.equal(sourceChip({ source: general, unchecked: [] }), null, 'the check found nothing');
  assert.equal(sourceChip({ source: general, unchecked: ['', ' '] }), null);
  assert.equal(sourceChip({ source: general, unchecked: ['1642'] }), 'general');
  assert.equal(sourceChip({ source: { type: 'guide', title: 'Cardiac Pharmacology' } }), 'material');
  assert.equal(sourceChip({ text: 'Hey!' }), null, 'small talk carries no source');
  assert.equal(sourceChip({ source: null }), null);
});
