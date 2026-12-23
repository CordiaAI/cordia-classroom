// A heading that takes programmatic focus (the Tutor cursor's arrival, a pane opening) never draws a box;
// controls keep the design system ring on :focus-visible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const css = readFileSync(join(root, 'styles/system.css'), 'utf8');

test('the keyboard ring rule skips tabindex=-1 headings and main', () => {
  const rule = css.match(/:focus-visible:not\(([^)]*)\) \{\s*outline: 2px solid var\(--focus-ring\) !important;/);
  assert.ok(rule, 'the ring rule exists');
  for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'main']) assert.ok(rule[1].includes(`${tag}[tabindex='-1']`), tag);
});

test('a programmatically focused heading has no outline on :focus either', () => {
  assert.match(css, /:is\(h1, h2, h3, h4, h5, h6, main\)\[tabindex='-1'\]:is\(:focus, :focus-visible\) \{ outline: none; \}/);
});

test('the cursor only ever tabindex=-1s the page heading', () => {
  const cursor = readFileSync(join(root, 'lib/agentCursor.js'), 'utf8');
  assert.match(cursor, /heading\.setAttribute\('tabindex', '-1'\)/);
});
