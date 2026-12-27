import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { classDisplay, classNameDisplay } from '../lib/classLabel.js';

// One name per thing (owner-approved glossary). Only whole labels are matched: a quoted string, JSX text or a
// "Make study guide" button name. Plain prose ("make a study guide from your notes") is fine.
const OLD_LABELS = ['Choose', 'Choice', 'Type it', 'Fill the blank', 'Fill in', 'Pairs', 'Written answer', 'Short answers?', 'All short answer',
  'Daily review', 'Make a guide', 'New study guide', 'Create study guide', 'Plan (?:&|&amp;|and) [Bb]illing', 'Get Pro to make more guides'];
// TEST_FORMAT_LABELS describes the professor's test ("Short answer", "Essay"), not an answer format in Cordia.
const ALLOWED = ["short: 'Short answer', essay: 'Essay'"];
const OLD = OLD_LABELS.join('|');
// A whole quoted string, or a whole element's text (`>Pairs</`).
const LABEL = new RegExp(`(['"\`])(?:${OLD})\\1|>\\s*(?:${OLD})\\s*</|Make study guide|Review flashcards \\(|Settings: Plan &`);

const root = new URL('../../', import.meta.url);
const files = [
  ...['web/pages', 'web/components', 'web/lib'].flatMap(dir => readdirSync(new URL(dir, root), { recursive: true }).map(name => `${dir}/${name}`)),
  'extension/popup.html', 'extension/popup.js', 'extension/background.js',
].filter(path => /\.(js|mjs|jsx|html)$/.test(path));

test('glossary: the old names are not used as labels', () => {
  const found = [];
  for (const path of files) {
    readFileSync(new URL(path, root), 'utf8').split('\n').forEach((line, index) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      if (LABEL.test(ALLOWED.reduce((text, ok) => text.replace(ok, ''), line))) found.push(`${path}:${index + 1} ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(found, []);
});

test('glossary: a class reads "code · name" when both exist', () => {
  assert.equal(classNameDisplay('BUS 101 BUS-101-01: Prof Experience I'), 'BUS 101 · Prof Experience I');
  assert.equal(classNameDisplay('Biology 101'), 'Biology 101');
  assert.equal(classNameDisplay('Unit 2: Cells'), 'Unit 2: Cells');
  assert.equal(classDisplay('BUS 101', ''), 'BUS 101');
  assert.equal(classDisplay('BUS 101', 'BUS 101'), 'BUS 101');
});
