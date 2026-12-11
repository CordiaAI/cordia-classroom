import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SHOWN_CLAIMS, inlineParts, isCrisisReply, parseTutorAnswer, readableMath, scopeLabel, uncheckedLine } from '../lib/tutorFormat.mjs';

test('LaTeX math becomes symbols a student can read', () => {
  assert.equal(readableMath('\\(x^2 \\times 3 \\leq \\frac{a}{b}\\)'), 'x² × 3 ≤ (a)/(b)');
  assert.equal(readableMath('7 \\equiv 1 \\pmod{3}'), '7 ≡ 1 (mod 3)');
});

test('bold is split into parts and never parsed as HTML', () => {
  assert.deepEqual(inlineParts('**Key term** and <b>x</b>'), [
    { text: 'Key term', bold: true },
    { text: ' and <b>x</b>', bold: false },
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

test('a crisis reply shows no "Based on" label, saved or reloaded, and any other reply keeps its label', () => {
  const source = { type: 'study_guide', id: 'g1', title: 'Music Appreciation Final \u2014 120 Key Flashcards' };
  // As saved in the chat (backend complete_tutor_turn marks it) and read again when the chat is reopened.
  assert.equal(isCrisisReply({ role: 'ai', text: 'I\u2019m really glad you told me.', crisis: true }), true);
  assert.equal(scopeLabel({ role: 'ai', text: 'x', crisis: true }), null);
  // Even if a source were stored with it, the label is not shown.
  assert.equal(scopeLabel({ role: 'ai', text: 'x', crisis: true, source }), null);
  assert.equal(scopeLabel({ role: 'ai', text: 'x', crisis: true, source: { type: 'general', title: 'General' } }), null);
  // Other replies are as before.
  assert.deepEqual(scopeLabel({ role: 'ai', text: 'x', source }), source);
  assert.equal(scopeLabel({ role: 'ai', text: 'x' }), null);
  assert.equal(isCrisisReply({ role: 'ai', text: 'x', source }), false);
  for (const nothing of [null, undefined, {}, { crisis: 'yes' }, { crisis: 1 }]) assert.equal(isCrisisReply(nothing), false);
  assert.equal(scopeLabel(null), null);
});

test('a quote inside a list item shows as a note without the ">"; a ">" in the content stays', () => {
  const text = (blocks) => blocks.map(b => `${b.type}:${b.text ?? b.title}`);
  assert.deepEqual(text(parseTutorAnswer('- > RuBisCO attaches CO₂\n* > star\n  - > nested\n• > dot')),
    ['note:RuBisCO attaches CO₂', 'note:star', 'note:nested', 'note:dot']);
  assert.deepEqual(parseTutorAnswer('1. > Quoted title\n- > under a step'),
    [{ type: 'step', number: '1', title: 'Quoted title', children: [{ type: 'note', text: 'under a step' }] }]);
  assert.deepEqual(text(parseTutorAnswer('- x > 5\n- a -> b\n- -> start\n- >5\n- a > b > c')),
    ['bullet:x > 5', 'bullet:a -> b', 'bullet:-> start', 'bullet:>5', 'bullet:a > b > c']);
  assert.deepEqual(text(parseTutorAnswer('> top quote\nplain')), ['note:top quote', 'paragraph:plain']);
  assert.deepEqual(text(parseTutorAnswer('- > <img src=x onerror=alert(1)>')), ['note:<img src=x onerror=alert(1)>']);
});
