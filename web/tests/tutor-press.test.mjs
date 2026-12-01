import test from 'node:test';
import assert from 'node:assert/strict';
import { pressKey, sameMaterial, stillOffered } from '../lib/tutorPress.mjs';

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
