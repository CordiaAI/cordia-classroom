// Guide page fixes from beta feedback (Nov 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const guide = () => readFile(new URL('../pages/guide/[id].js', import.meta.url), 'utf8');

test('15: no "turn your notes into an outline" section; notes-only and lecture notes outline on open', async () => {
  const page = await guide();
  assert.doesNotMatch(page, /Turn them into a tidy outline/);
  assert.doesNotMatch(page, /className="guide-make"/);
  assert.match(page, /function outlineDue\(guide\)/);
  assert.match(page, /if \(!guide\?\.id \|\| notesAsked\.current === guide\.id \|\| !outlineDue\(guide\)\) return;/);
  assert.match(page, /const outlinePending = outlineDue\(guide\) && notesTriedFor !== guide\.id;/);
  // Its own words come back with the host's named Undo (lib/toasts.js).
  assert.match(page, /if \(ownNotes && data\.notes !== before\) offerOutlineUndo\(guideId, guide\.title, before, 'written from your notes'\);/);
  // The study tabs come before the outline.
  assert.ok(page.indexOf('aria-label="Study this guide"') < page.indexOf('className="c-card guide-notes"'));
});

test('16: the outline highlight menu offers Ask, not Explain and Ask; a question over the outline keeps Explain (Learn it your way)', async () => {
  const outline = await readFile(new URL('../components/OutlineVisuals.js', import.meta.url), 'utf8');
  const question = await readFile(new URL('../components/GuideQuestion.js', import.meta.url), 'utf8');
  const page = await guide();
  assert.doesNotMatch(outline, /kind: 'explain'/);
  assert.match(outline, /\{ kind: 'ask', label: 'Ask'/);
  assert.match(outline, /<HighlightMenu /);
  assert.match(question, /<StudyAidPanel /);
  assert.doesNotMatch(page, /kind === 'explain'/);
  assert.match(page, /ask\(id, `Explain "\$\{text\}" `\);/);
});
