// TB1 auto-scope: under All classes a reply that drew on one class's guides says "Using Music 101 · change". The chip only
// says which class the answer used. It never re-scopes or refiles on its own: the picker's own change happens only when the
// student chooses "Switch this chat to ..." in the chip's menu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCOPE_EVENT, pickScopeClass, scopeNoteItems, scopeNoteText } from '../lib/scopeNote.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NOTE = { class_id: 'c-music', class_name: 'Music 101', guide_id: 'g-music', guide_title: 'Music Appreciation Final Review Quiz' };

test('the chip says which class the reply used, and nothing for a reply without a usable note', () => {
  assert.equal(scopeNoteText(NOTE), 'Using Music 101');
  for (const note of [undefined, null, {}, { class_id: 'c1' }, { class_name: 'Music 101' }, { class_id: '', class_name: 'x' }]) assert.equal(scopeNoteText(note), '');
});

test('choosing a row is the only thing that changes the picker; the default row keeps All classes', () => {
  const picked = [];
  const [switchTo, keep] = scopeNoteItems(NOTE, id => picked.push(id));
  assert.match(switchTo.label, /Music 101/);
  assert.equal(keep.current, true);
  assert.deepEqual(picked, []);  // building the menu changes nothing
  keep.onSelect();
  switchTo.onSelect();
  assert.deepEqual(picked, ['', 'c-music']);
});

test('the pick reaches the chat page as the picker\'s own change', () => {
  const seen = [];
  globalThis.window = { dispatchEvent: event => seen.push(event), addEventListener() {} };
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  pickScopeClass('c-music');
  pickScopeClass('');
  assert.deepEqual(seen.map(event => [event.type, event.detail.classId]), [[SCOPE_EVENT, 'c-music'], [SCOPE_EVENT, '']]);
  delete globalThis.window;
  delete globalThis.CustomEvent;
});

test('the chat shows the chip for a Tutor reply only, and the chat page listens for the pick', () => {
  const messages = read('components/TutorMessages.js');
  assert.match(messages, /message\.role !== 'user' && <ScopeNote note=\{message\.scope_note\}/);
  assert.match(messages, /!crisis && message\.role !== 'user' && <ScopeNote/);  // a crisis reply is only its words
  const home = read('pages/home.js');
  assert.match(home, /addEventListener\(SCOPE_EVENT/);
  assert.match(home, /const pickClass = next => \{ tutor\.setScopeGuide\(''\); setClassId\(next\); \}/);
});
