// S1: a chat's scope follows the composer's picker. The pure rules (lib/chatScope.mjs) and the wiring in the Tutor
// hook, the chat page, the class page and the picker. The browser run is tests/qa/chat-scope-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chatSummary } from '../lib/chatStore.mjs';
import { effectiveClassId, requestClass, scopeFromChat, scopeLabel, scopedKey } from '../lib/chatScope.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the material is worked out from the picker every time: attached files, a button\'s note, the picker\'s guide, else none', () => {
  assert.equal(scopedKey({}), 'none');
  assert.equal(scopedKey({ guideId: 'g1' }), 'guide:g1');
  assert.equal(scopedKey({ guideId: 'g1', picked: 'note:n1' }), 'note:n1');
  assert.equal(scopedKey({ guideId: 'g1', picked: 'note:n1', attached: true }), 'attachment');
  // Started from a guide, then switched to All classes: no guide is left behind.
  assert.equal(scopedKey({ guideId: '' }), 'none');
});

test('a message is sent with the picker\'s scope: a guide alone, a class, or neither', () => {
  const guide = { kind: 'guide', id: 'g1', folder_id: 'c1' };
  assert.equal(requestClass({ scoped: true, guideId: 'g1', scopeClassId: 'c2', material: guide }), undefined, 'a guide goes alone');
  assert.equal(requestClass({ scoped: true, scopeClassId: 'c2' }), 'c2');
  assert.equal(requestClass({ scoped: true, scopeClassId: '', material: guide }), undefined, 'All classes sends no class, whatever guide was open');
  assert.equal(requestClass({ scoped: true, needsTarget: true, targetClassId: 'c3', scopeClassId: 'c2' }), 'c3');
  // The panel and the Tutor page keep their own rule (the picked guide's class goes with it).
  assert.equal(requestClass({ scoped: false, scopeClassId: '', material: guide }), 'c1');
});

test('a reopened chat starts the picker on the scope it was left on, and that is not the class it is filed in', () => {
  // The server sends the scope (a guide, a class, or neither = All classes) apart from the filing (class_id).
  assert.deepEqual(scopeFromChat({ class_id: 'c1', scope: { guide_id: 'g1', class_id: null } }), { guideId: 'g1', classId: '' });
  assert.deepEqual(scopeFromChat({ class_id: 'c1', scope: { guide_id: null, class_id: 'c2' } }), { guideId: '', classId: 'c2' });
  assert.deepEqual(scopeFromChat({ class_id: 'c1', scope: { guide_id: null, class_id: null } }), { guideId: '', classId: '' }, 'All classes in a chat filed in c1');
  // Nothing sent for the scope: the guide, else the class the chat is filed in.
  assert.deepEqual(scopeFromChat({ guide_id: 'g1', class_id: 'c1' }), { guideId: 'g1', classId: '' });
  assert.deepEqual(scopeFromChat({ guide_id: null, class_id: 'c1' }), { guideId: '', classId: 'c1' });
  assert.deepEqual(scopeFromChat({ guide_id: null, class_id: null }), { guideId: '', classId: '' });
  assert.deepEqual(scopeFromChat(null), { guideId: '', classId: '' });
});

test('the chat store keeps the scope the server sent apart from the filing', () => {
  const chat = chatSummary({ id: 'x', class_id: 'c1', scope: { guide_id: null, class_id: 'c2' } });
  assert.equal(chat.class_id, 'c1');
  assert.deepEqual(chat.scope, { guide_id: null, class_id: 'c2' });
  assert.equal('scope' in chatSummary({ id: 'y', class_id: 'c1' }), false, 'a list row carries none');
});

test('the header says the scope: the guide, the class code, or All classes', () => {
  assert.deepEqual(scopeLabel({ guideId: 'g1', guide: { title: 'Music Appreciation Final' }, classRow: { code: 'MUS 101', tone: 2 } }), { kind: 'guide', text: 'Music Appreciation Final' });
  assert.deepEqual(scopeLabel({ guideId: 'g1' }), { kind: 'guide', text: 'This guide' });
  assert.deepEqual(scopeLabel({ classRow: { code: 'MUS 101', tone: 2 } }), { kind: 'class', text: 'MUS 101', tone: 2 });
  assert.deepEqual(scopeLabel({}), { kind: 'all', text: 'All classes' });
});

test('the page works in the guide\'s own class while the picker shows a guide', () => {
  assert.equal(effectiveClassId({ guideId: 'g1', guide: { folder_id: 'c1' }, classId: 'c2' }), 'c1');
  assert.equal(effectiveClassId({ guideId: 'g1', guide: { id: 'g1' }, classId: 'c2' }), '');
  assert.equal(effectiveClassId({ classId: 'c2' }), 'c2');
});

test('the Tutor hook has no guide pinned in the chat page or a class composer', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /const scoped = freshOnSend;/);
  assert.match(hook, /const contextKey = scoped \? scopedKey\(\{ guideId: scopeGuideId, attached: attachments\.length > 0, picked: namedKey \}\) : pickedKey;/);
  // The last-guide fallback and the preferred guide are the panel's only.
  assert.match(hook, /useEffect\(\(\) => \{\n    if \(scoped\) return;\n    const preferred = /);
  // The opened chat's scope is applied once per chat; a guide that is gone can't stay picked.
  assert.match(hook, /if \(!scoped \|\| !chatKey \|\| appliedChat\.current === chatKey\) return;/);
  assert.match(hook, /if \(scoped && scopeGuideId && guidesLoaded && !guides\.some\(/);
  // The guide is sent with its own picker value, not a class the guide happens to be in.
  assert.match(hook, /\.\.\.\(material\?\.kind === 'guide' \? \{ guide_id: material\.id \} : \{\}\)/);
});

test('the picker shows the guide when it is the scope, and picking a class or All classes drops it', () => {
  const picker = read('components/ClassPicker.js');
  assert.match(picker, /guide = null/);
  assert.match(picker, /current: !picked && !guide/);
  const composer = read('components/Composer.js');
  assert.match(composer, /const pickClass = next => \{ tutor\.setScopeGuide\?\.\(''\); onClassChange\(next\); \};/);
  assert.match(composer, /onChange=\{pickClass\} size="sm" guide=\{scopeGuide\}/);
});

test('the chat page: the header chip is the picker\'s scope; a reopened chat restores it; a move clears the guide', () => {
  const page = read('pages/home.js');
  assert.match(page, /const scopeChip = scopeLabel\(\{/);
  assert.match(page, /<span className="chat-home-chip" data-scope=\{scopeChip\.kind\}>/);
  assert.match(page, /setChatContext\(\{ key: opened\.chat\.id, guideId: scopeFromChat\(opened\.chat\)\.guideId \}\);/);
  assert.match(page, /setClassId\(scopeFromChat\(opened\.chat\)\.classId\);/);
  assert.match(page, /classId: tutor\.scopeGuideId \? null : classId \|\| null/);
  // Filing and scope are separate: the new chat is filed as the server filed it, and only a Move of THIS chat moves the picker.
  assert.match(page, /const next = \{ \.\.\.result\.chat, class_id: result\.chat\.class_id \|\| null, started: true \};/);
  assert.match(page, /if \(before\.id !== chat\?\.id \|\| before\.cls === undefined/);
  assert.match(page, /if \(rowClass === scopeClassRef\.current\) return;/);
  assert.match(page, /tutor\.setScopeGuide\(''\);\n    setClassId\(target \|\| ''\);/);
  // The old header chip was the class the chat started in.
  assert.doesNotMatch(page, /const chip = classes\.find/);
});

test('a class\'s composer follows the same rules', () => {
  const project = read('components/ClassProject.js');
  assert.match(project, /setChatContext\(\{ key: result\.chat\.id, guideId: scopeFromChat\(result\.chat\)\.guideId \}\);/);
  assert.match(project, /tutor\.setScopeGuide\(''\);\n    setClassId\(id\);/);
  assert.match(project, /const next = \{ \.\.\.result\.chat, class_id: result\.chat\.class_id \|\| null, here: true, started: true \};/);
});

test('CLASS-SCOPE: on a class page the Tutor stays in that class (no other class, no All classes)', () => {
  const project = read('components/ClassProject.js');
  // Both of the class page's composers (the class view and an open chat) lock the picker.
  assert.equal((project.match(/<Composer [^>]*onClassChange=\{setClassId\} lockClass /g) || []).length, 2);
  const composer = read('components/Composer.js');
  assert.match(composer, /guide=\{scopeGuide\} locked=\{lockClass\}/);
  const picker = read('components/ClassPicker.js');
  assert.match(picker, /const own = locked \? classes\.filter\(item => String\(item\.id\) === String\(value\)\) : classes;/);
  assert.match(picker, /\.\.\.\(locked \? \[\] : \[\{ key: 'all', label: 'All classes'/);
  assert.match(picker, /if \(locked && !guide\) \{/);
  // A reopened chat or a Move files the chat, but on this page the Tutor stays in this class.
  assert.match(project, /setChatContext\(\{ key: result\.chat\.id, guideId: scopeFromChat\(result\.chat\)\.guideId \}\);\n      \/\/ The class page keeps the Tutor in its class \(CLASS-SCOPE\), whatever class the chat was filed in\.\n      setClassId\(id\);/);
  assert.doesNotMatch(project, /setClassId\(target/);
  // Home and the chat page keep the full picker.
  assert.doesNotMatch(read('pages/home.js'), /lockClass|locked=/);
});
