// The chats under a class in the sidebar (lib/classNest.mjs, components/SidebarClasses.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { NEST_MAX, nestFor, parseOpen, pruneOpen, serializeOpen, setOpen, toggleName } from '../lib/classNest.mjs';
import { recentChats } from '../lib/shellTools.mjs';
import { isStudentKey } from '../lib/browserStore.mjs';

const chat = (id, classId) => ({ id, title: 'Chat ' + id, class_id: classId });

test('a class shows its newest five chats, then See all; a class with none has nothing to open', () => {
  const chats = recentChats([...Array.from({ length: 8 }, (_, i) => chat('m' + i, 'f-9')), chat('a', 'f-1'), chat('x', null)]);
  const many = nestFor(chats, 'f-9');
  assert.equal(many.rows.length, NEST_MAX);
  assert.deepEqual(many.rows.map(row => row.id), ['m0', 'm1', 'm2', 'm3', 'm4']);
  assert.equal(many.more, true);
  assert.equal(nestFor(chats, 'f-1').more, false);
  assert.equal(nestFor(chats, 'f-1').rows[0].href, '/chat/a');
  assert.deepEqual(nestFor(chats, 'f-none'), { rows: [], total: 0, more: false });
  assert.equal(nestFor(null, 'f-1').total, 0);
});

test('the open classes are kept per account, and a deleted class is forgotten', () => {
  const open = setOpen(setOpen(parseOpen(''), 'f-1', true), 'f-2', true);
  assert.deepEqual([...parseOpen(serializeOpen(open))], ['f-1', 'f-2']);
  assert.deepEqual([...setOpen(open, 'f-1', false)], ['f-2']);
  assert.equal(pruneOpen(open, ['f-1', 'f-2', 'f-3']), open);
  assert.deepEqual([...pruneOpen(open, ['f-2'])], ['f-2']);
  for (const bad of ['{', '"x"', '{"a":1}', 'null', '[1,{},null,""]']) assert.equal(parseOpen(bad).size, 0, bad);
  assert.ok(isStudentKey('cordiaOpenClasses'), 'cleared on sign-out');
});

test('the arrow says what it does', () => {
  assert.equal(toggleName(false, 'MA 125'), 'Show chats in MA 125');
  assert.equal(toggleName(true, 'MA 125'), 'Hide chats in MA 125');
});
