// One dropdown: the class picker (ClassPicker.js) and the Tutor's picker (TutorSelect.js) take their look from the
// same classes: .c-picker (trigger), .c-picker-list (menu), .c-picker-check (the chosen row's mark).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('both pickers use the shared trigger, list and check classes', () => {
  const guide = read('components/TutorSelect.js');
  assert.match(guide, /className="tutor-select-trigger c-picker"/);
  assert.match(guide, /className="tutor-select-options c-picker-list is-floating"/);
  assert.match(guide, /<Check className="c-picker-check" size=\{16\}/);
  const cls = read('components/ClassPicker.js');
  assert.match(cls, /triggerClassName=\{`c-class-picker c-picker is-\$\{size\}`\}/);
  assert.match(cls, /menuClassName="c-picker-list"/);
  assert.match(cls, /currentMark=\{<Check className="c-picker-check"/);
});

test('the look is written once, on the shared classes', () => {
  const menus = read('styles/glass-menus.css');
  assert.match(menus, /\.c-picker-list\.c-picker-list \{ gap: 6px; padding: 8px; border-radius: var\(--r-row\) !important; \}/);
  assert.match(menus, /\.c-picker-list > :is\(\[role='option'\], \[role='menuitem'\]\)/);
  // No sheet styles one picker's trigger alone: only its layout (width) is its own.
  for (const sheet of ['system.css', 'glass.css', 'glass-buttons.css']) assert.doesNotMatch(read(`styles/${sheet}`), /\.tutor-select-trigger/, sheet);
  assert.doesNotMatch(read('styles/system.css'), /\.c-class-picker(:hover|\[aria-expanded)/);
});
