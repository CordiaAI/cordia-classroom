import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visualLine } from '../lib/visualLine.mjs';
import { cleanMermaid } from '../lib/visualSpec.mjs';

const made = { role: 'ai', text: "Here's a visual: Earth's Layers.", visual: { text: 'Crust: ...', title: "Earth's Layers" } };

test("the Tutor's \"Here's a visual\" line shows only once the visual is drawn", () => {
  assert.equal(visualLine(made, undefined), '');
  assert.equal(visualLine(made, 'idle'), '');
  assert.equal(visualLine(made, 'loading'), '');
  assert.equal(visualLine(made, 'ready'), made.text);
  assert.equal(visualLine(made, 'fallback'), "I couldn't make that visual.");
  assert.equal(visualLine(made, 'limit'), "I couldn't make that visual.");
  // Any other answer is as written, with or without a visual.
  assert.equal(visualLine({ role: 'ai', text: 'Plain answer.' }, undefined), 'Plain answer.');
  assert.equal(visualLine({ ...made, text: 'Here is how it works.' }, 'loading'), 'Here is how it works.');
  const page = readFileSync(new URL('../components/TutorMessages.js', import.meta.url), 'utf8');
  assert.match(page, /visualLine\(message, visualPhase\[message\.visual\?\.text\]\)/);
  assert.match(page, /onPhase=\{phase =>/);
});

test('a mind map shows its labels without quote marks, each in a rounded box, the root keeping its shape', () => {
  const code = cleanMermaid('mindmap\n  root(("Job shadow questions"))\n    "Job and daily work"\n      "Typical day (in) position"\n    Plain words\n      ::icon(fa fa-book)\n    id1["Boxed, with `tick`"]');
  const lines = code.split('\n');
  assert.equal(lines[1], '  root(("`Job shadow questions`"))');
  assert.equal(lines[2], '    n1("`Job and daily work`")');
  assert.equal(lines[3], '      n2("`Typical day (in) position`")');
  assert.equal(lines[4], '    n3("`Plain words`")');
  assert.equal(lines[5], '      ::icon(fa fa-book)');
  assert.equal(lines[6], '    id1("`Boxed, with \'tick\'`")');
  assert.ok(!/"[^`]/.test(code.replace(/"`|`"/g, ''))); // no bare quote left to show
  // Other kinds are untouched.
  assert.equal(cleanMermaid('flowchart TD\n  A["One"] --> B["Two"]'), 'flowchart TD\n  A["One"] --> B["Two"]');
});

test('words on the visuals\' colors use the paper color, so they read in both themes', () => {
  const source = readFileSync(new URL('../components/MermaidDiagram.js', import.meta.url), 'utf8');
  assert.match(source, /`cScaleLabel\$\{at\}`, cssVar\('--draw-paper'\)/);
});
