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
  // Only the tool's line changes: the Tutor's words before it and a note after it stay.
  const around = { ...made, text: "The crust is thin.\n\nHere's a visual: Earth's Layers.\n\nNote: from your notes." };
  assert.equal(visualLine(around, 'loading'), 'The crust is thin.\n\nNote: from your notes.');
  assert.equal(visualLine(around, 'fallback'), "The crust is thin.\n\nI couldn't make that visual.\n\nNote: from your notes.");
  assert.equal(visualLine(around, 'ready'), around.text);
  // The Tutor's own sentence that starts the same way stays; the tool's line ending a sentence is still found.
  const own = { ...made, text: "Here's a visual of how they stack.\n\nHere's a visual: Earth's Layers." };
  assert.equal(visualLine(own, 'loading'), "Here's a visual of how they stack.");
  assert.equal(visualLine({ ...made, text: "The crust is thin. Here's a visual: Earth's Layers." }, 'loading'), 'The crust is thin.');
  assert.equal(visualLine({ ...made, text: "Here's a visual." }, 'loading'), '');
  const page = readFileSync(new URL('../components/TutorMessages.js', import.meta.url), 'utf8');
  assert.match(page, /visualLine\(message, visualPhase\[`\$\{chatKey\}:\$\{index\}:\$\{message\.visual\?\.text\}`\]\)/); // keyed by place, so two alike never mix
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
  // A quote inside a label, and comments (even before the root), never break it.
  const tricky = cleanMermaid('mindmap\n  %% a note\n  root((Traits))\n    "The "Big Five""\n    %% branch');
  assert.deepEqual(tricky.split('\n'), ['mindmap', '  %% a note', '  root(("`Traits`"))', '    n1("`The \'Big Five\'`")', '    %% branch']);
  assert.equal(cleanMermaid('mindmap\n\n  root((A))\n\n    B'), 'mindmap\n  root(("`A`"))\n    n1("`B`")');
  // Other kinds are untouched.
  assert.equal(cleanMermaid('flowchart TD\n  A["One"] --> B["Two"]'), 'flowchart TD\n  A["One"] --> B["Two"]');
});

test('words on the visuals\' colors use the paper color, so they read in both themes', () => {
  const source = readFileSync(new URL('../components/MermaidDiagram.js', import.meta.url), 'utf8');
  assert.match(source, /if \(drawn && opensOnCentre\(drawnCode\)\)/); // a mind map or top-down flowchart opens on its middle (diagram-recheck.test.mjs)
  assert.match(source, /git0: ink, gitBranchLabel0: cssVar\('--draw-paper'\)/); // the centre idea reads in both themes
  assert.match(source, /`cScaleLabel\$\{at\}`, cssVar\('--draw-paper'\)/);
});

test("a drawing's words never take the dark photo halo (it only smudges them on the drawing's own paper)", () => {
  const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-theme='dark'\]\[data-bg='own'\] :is\(\.nv-frame, \.study-aid-diagram, \.cv-mermaid, svg\) \{ text-shadow: none; \}/);
});
