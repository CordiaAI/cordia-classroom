import test from 'node:test';
import assert from 'node:assert/strict';
import { pressFields, pressKey, sameMaterial, stillOffered } from '../lib/tutorPress.mjs';

// Review F6b round 4, H1: a Tutor button builds only from exactly the material it names.
const A = { key: 'attachment', id: null, title: 'chapter-A.txt', hash: 'aaaa' };
const GUIDE = { key: 'guide', id: 'g1', title: 'Pharm notes', hash: 'gggg' };

test('the press picks a guide or note again by its id; an attachment or page as it is', () => {
  assert.equal(pressKey(GUIDE), 'guide:g1');
  assert.equal(pressKey({ key: 'note', id: 'n1' }), 'note:n1');
  assert.equal(pressKey(A), 'attachment');
  assert.equal(pressKey(null), '');
});

test('an attachment removed and another attached is not the material the button names (the reviewer swap)', () => {
  assert.equal(sameMaterial(A, { kind: 'attachment', title: 'chapter-A.txt' }), true);
  assert.equal(sameMaterial(A, { kind: 'attachment', title: 'chapter-B.txt' }), false);
  assert.equal(sameMaterial(A, null), false);
  assert.equal(stillOffered(A, { material: { kind: 'attachment', title: 'chapter-B.txt' } }), false);
  assert.equal(stillOffered(A, { material: { kind: 'attachment', title: 'chapter-A.txt' } }), true);
});

test('another side-panel page, or another guide selected, is not it either', () => {
  const page = { key: 'browser', id: null, title: 'Chem 101 Week 3', hash: 'pppp' };
  assert.equal(sameMaterial(page, { kind: 'browser', title: 'Law 200 Week 1' }), false);
  assert.equal(sameMaterial(GUIDE, { kind: 'guide', id: 'g2', title: 'Cardiac' }), false);
  assert.equal(sameMaterial(GUIDE, { kind: 'guide', id: 'g1', title: 'Pharm notes' }), true);
});

test('a guide the button names can still be pressed while it is in the picker under that name', () => {
  const materials = [{ key: 'guide:g1', kind: 'guide', id: 'g1', title: 'Pharm notes' }];
  assert.equal(stillOffered(GUIDE, { materials, material: { kind: 'guide', id: 'g2', title: 'Cardiac' } }), true);
  assert.equal(stillOffered(GUIDE, { materials: [] }), false);
  assert.equal(stillOffered(GUIDE, { materials: [{ ...materials[0], title: 'Renamed' }] }), false);
});

test('a press sends its tool always, and the hash only while its exact material is selected', () => {
  const pressed = { prompt: 'Make a Learn set from chapter-A.txt', tool: 'build_guide', material: A };
  assert.deepEqual(pressFields(pressed, { kind: 'attachment', title: 'chapter-A.txt' }), { tool: 'build_guide', material_hash: 'aaaa' });
  assert.deepEqual(pressFields(pressed, { kind: 'attachment', title: 'chapter-B.txt' }), { tool: 'build_guide' });
  assert.deepEqual(pressFields({ tool: 'build_guide', open: 'flashcards', material: GUIDE }, { kind: 'guide', id: 'g1', title: 'Pharm notes' }),
    { tool: 'build_guide', material_hash: 'gggg', open_tool: 'flashcards' });
  assert.deepEqual(pressFields(null, null), {});
});

test('a build button saved before round 4 (no material) is sent as a press without a hash, never as a typed message', () => {
  const saved = { kind: 'build', label: 'Build the Learn set', prompt: 'Build the Learn set', tool: 'build_guide' };
  // What StudyPlanActions hands lib/useTutorChat.js for it: its prompt, its tool, no material.
  const pressed = { prompt: saved.prompt, tool: saved.tool, open: '', material: saved.material || null };
  assert.deepEqual(pressFields(pressed, { kind: 'note', id: 'n1', title: 'Lecture notes' }), { tool: 'build_guide' });
  assert.deepEqual(pressFields(pressed, null), { tool: 'build_guide' });
  assert.equal(stillOffered(saved.material, { materials: [], material: null }), true, 'it can be pressed while it is the latest reply');
});
