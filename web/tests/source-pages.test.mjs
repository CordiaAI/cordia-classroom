// The Source view's text (lib/sourcePages.mjs): page marks follow their file into the combined source, and the saved
// pages are shown by file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { combinedPages, combinedSource, reflow, sourceFiles } from '../lib/sourcePages.mjs';

const pdf = { name: 'week 1.pdf', text: 'One 🧫\n\nTwo', pages: { kind: 'page', marks: [[1, 0, 6], [3, 8, 11]] } };
const doc = { name: 'notes.docx', text: 'My notes' };
const deck = { name: 'deck.v2.pptx', text: '--- Slide 1 ---\nIntro', pages: { kind: 'slide', marks: [[1, 16, 21]] } };
const cut = items => combinedPages(items).flatMap(file => file.marks.map(([n, from, to]) => [file.name, n, combinedSource(items).slice(from, to)]));

test('marks still point at their page once the files are joined', () => {
  assert.deepEqual(cut([pdf]), [['week 1.pdf', 1, 'One 🧫'], ['week 1.pdf', 3, 'Two']]);
  assert.deepEqual(cut([doc, pdf, deck]), [['week 1.pdf', 1, 'One 🧫'], ['week 1.pdf', 3, 'Two'], ['deck.v2.pptx', 1, 'Intro']]);
  assert.deepEqual(combinedPages([doc]), []);
});

test('pages are grouped by file', () => {
  const one = sourceFiles({ kind: 'page', file_name: 'a.pdf', pages: [{ n: 1, text: 'x' }, { n: 2, text: 'y' }] });
  assert.deepEqual(one.map(file => [file.file, file.kind, file.pages.length]), [['a.pdf', 'page', 2]]);
  const two = sourceFiles({ kind: 'page', file_name: 'a.pdf', pages: [{ n: 1, text: 'x', file: 'a.pdf', kind: 'page' }, { n: 1, text: 'y', file: 'b.pptx', kind: 'slide' }, { n: 1, text: 'z', file: 'b.pptx', kind: 'slide' }] });
  assert.deepEqual(two.map(file => [file.file, file.kind]), [['a.pdf', 'page'], ['b.pptx', 'slide'], ['b.pptx', 'slide']]);
  assert.deepEqual(sourceFiles(null), []);
});

test('a line that carries on is joined to the next; headings, lists and sentences keep their lines', () => {
  assert.equal(reflow('Cells take in\nglucose and\nwater.\nMembranes\n• lipids\n1. first'), 'Cells take in glucose and water.\nMembranes\n• lipids\n1. first');
});
