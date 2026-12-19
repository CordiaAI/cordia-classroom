import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the Tutor widget and its tool pane never tell the student to pick a guide', () => {
  for (const file of ['components/AIChatWidget.js', 'components/ToolPane.js', 'lib/tutorFormat.mjs']) {
    assert.doesNotMatch(read(file), /pick (?:a|the) guide|pick material/i, file);
  }
});

test('the general-chat hint and the blocked-send hint point to the Library, which the Tutor searches itself', () => {
  const widget = read('components/AIChatWidget.js');
  assert.match(widget, /Ask about anything in your Library and I’ll find it\./);
  assert.match(widget, /Attach a file or ask about your Library\./);
});
