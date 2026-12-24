import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Small shared controls keep their drawn size and get a 44px (--hit) touch area (styles/refine.css).
const css = readFileSync(new URL('../styles/refine.css', import.meta.url), 'utf8');
const touch = css.match(/@media \(pointer: coarse\) \{\n[\s\S]*?\n\}/)?.[0] || '';

test('.c-btn--sm gets an invisible 44px touch area and keeps its 36px size', () => {
  assert.match(css, /\.c-btn--sm \{ height: 36px !important; min-height: 36px !important; \}/);
  assert.match(touch, /:where\(\.c-btn--sm,[^{]*\{ position: relative; \}/);
  assert.match(touch, /:where\(\.c-btn--sm,[\s\S]*?::after,[\s\S]*?\{ content: ''; position: absolute; inset: min\(0px, calc\(\(100% - var\(--hit\)\) \/ 2\)\); \}/);
});

test('icon buttons, pills, chips and segments get the same area; segments never reach sideways', () => {
  for (const control of ['.c-pill', '.c-icon-btn', '.c-chip', '.composer-file-remove', '.c-class-picker.is-sm']) assert.ok(touch.includes(control), control);
  assert.match(touch, /:where\(\.c-seg > button, \.c-seg > a\)::after \{[^}]*calc\(\(100% - var\(--hit\)\) \/ 2\)\) 0; \}/);
});
