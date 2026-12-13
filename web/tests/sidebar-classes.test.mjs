// SB1: every class is in the sidebar (no cut-off, no "See all"), each is a reachable agent target, and a class's
// chats nest under it (up to five, the open state kept per account).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sidebarClasses } from '../lib/sidebarClasses.mjs';
import { isAgentTarget, allTargetIds, AGENT_TARGET_PATTERNS } from '../lib/agentTargets.mjs';
import { NEST_MAX, nestFor, parseOpen, pruneOpen, serializeOpen, setOpen, toggleName } from '../lib/classNest.mjs';
import { recentChats } from '../lib/shellTools.mjs';
import { isStudentKey } from '../lib/browserStore.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFileSync(join(WEB, file), 'utf8');

const SUBJECTS = ['ACCT 201: Accounting', 'BUS 150: Business', 'CHEM 1A: Chemistry', 'CIS 110: Computers', 'ENGL 101: Composition', 'HIST 201: History', 'MA 125: Calculus I', 'MUS 101: Music', 'NURS 310: Adult Health', 'PHIL 110: Ethics', 'PSY 200: Psychology', 'SPAN 102: Spanish'];
const folders = count => Array.from({ length: count }, (_, i) => ({ id: `f-${String(i).padStart(2, '0')}`, name: i < SUBJECTS.length ? SUBJECTS[i] : `ZZ ${100 + i}: Elective ${i}` }));

test('A: every class is listed, with 1, 3, 12 and 30 classes (the old cut-off was five)', () => {
  for (const count of [1, 3, 12, 30]) assert.equal(sidebarClasses(folders(count)).length, count);
});

test('A: the sidebar no longer cuts the list or links to "See all" under it', () => {
  const side = read('components/Sidebar.js');
  assert.ok(!/MAX_CLASSES/.test(side));
  assert.ok(!/slice\(0,\s*MAX/.test(side));
  assert.ok(!/c-side-all"[^>]*href="\/library"/.test(side), 'the See all link to the Library is back');
  assert.ok(!side.includes('>See all<'));
  assert.ok(side.includes('<SidebarClasses classes={shownClasses}'));
});

test('C: a class beyond the old cut-off is a reachable target: the row is rendered for every class and its id is registered', () => {
  const rows = sidebarClasses(folders(30));
  const beyond = rows.slice(5);
  assert.equal(beyond.length, 25);
  const component = read('components/SidebarClasses.js');
  // The list maps every class it is given, and each row's link carries the id.
  assert.ok(component.includes('classes.map(item => ('));
  assert.ok(component.includes("data-agent-target={'sidebar.class:' + item.id}"));
  for (const row of beyond) assert.ok(isAgentTarget('sidebar.class:' + row.id), row.id);
  assert.ok(isAgentTarget('sidebar.class:' + rows[29].id));
  // The arrow and each nested chat are targets too (their patterns are registered, and written in the component).
  for (const pattern of ['sidebar.class.toggle:<id>', 'sidebar.class.chat:<id>']) assert.ok(AGENT_TARGET_PATTERNS.some(item => item.pattern === pattern), pattern);
  assert.ok(isAgentTarget('sidebar.class.toggle:f-12') && isAgentTarget('sidebar.class.chat:c-9'));
  assert.ok(!allTargetIds().includes('sidebar.class:'));
});

test('B: the folded sidebar keeps every class (the rules hide the arrow and the nest, never a class)', () => {
  const css = read('styles/system.css');
  assert.equal((css.match(/\.c-side-empty, \.c-side-nest-btn, \.c-side-nest\) \{ display: none; \}/g) || []).length, 2, 'folded hides arrow and nest in both folded blocks');
  assert.ok(!/\.c-side-class(-row)?\b[^{]*\{\s*display:\s*none/.test(css));
});

test('the sidebar classes carry their icon (or null) and the letters', () => {
  const rows = sidebarClasses(folders(12));
  const byCode = Object.fromEntries(rows.map(row => [row.code, row]));
  assert.equal(byCode['BUS 150'].icon, 'Briefcase');
  assert.equal(byCode['ACCT 201'].icon, 'Calculator');
  assert.equal(byCode['NURS 310'].icon, 'Stethoscope');
  assert.equal(byCode['MA 125'].initials, 'MA');
  assert.equal(sidebarClasses([{ id: 'x', name: 'ZZ 100: Seminar' }])[0].icon, null);
  // A saved choice wins; "letters" means no icon.
  assert.equal(sidebarClasses([{ id: 'x', name: 'BUS 150: Business', cover: { kind: 'design', color: 1, icons: ['Briefcase'], icon: 'Dna' } }])[0].icon, 'Dna');
  assert.equal(sidebarClasses([{ id: 'x', name: 'BUS 150: Business', cover: { kind: 'design', color: 1, icons: ['Briefcase'], icon: 'letters' } }])[0].icon, null);
});

const stored = (id, classId, n) => ({ id, title: 'Chat ' + id, class_id: classId, live: false, created_at: n });

test('V7: a class nests its newest five chats, then See all; a class with none has no nest', () => {
  const chats = recentChats(Array.from({ length: 9 }, (_, i) => stored('c' + i, i % 3 === 0 ? 'f-1' : 'f-2', i)).concat([stored('x', null, 0)]));
  const one = nestFor(chats, 'f-1');
  assert.equal(one.total, 3);
  assert.deepEqual(one.rows.map(row => row.id), ['c0', 'c3', 'c6']);
  assert.equal(one.more, false);
  const many = nestFor(recentChats(Array.from({ length: 8 }, (_, i) => stored('m' + i, 'f-9', i))), 'f-9');
  assert.equal(many.rows.length, NEST_MAX);
  assert.deepEqual(many.rows.map(row => row.id), ['m0', 'm1', 'm2', 'm3', 'm4']);
  assert.equal(many.total, 8);
  assert.equal(many.more, true);
  assert.deepEqual(nestFor(chats, 'f-none'), { rows: [], total: 0, more: false });
  assert.deepEqual(nestFor(null, 'f-1'), { rows: [], total: 0, more: false });
  assert.equal(nestFor(chats, 'f-1').rows[0].href, '/chat/c0');
});

test('V7: the open state is a list of class ids, per account, and a deleted class is forgotten', () => {
  let open = parseOpen('');
  assert.equal(open.size, 0);
  open = setOpen(open, 'f-1', true);
  open = setOpen(open, 'f-2', true);
  assert.deepEqual([...parseOpen(serializeOpen(open))], ['f-1', 'f-2']);
  assert.deepEqual([...setOpen(open, 'f-1', false)], ['f-2']);
  assert.equal(pruneOpen(open, ['f-1', 'f-2', 'f-3']), open, 'nothing deleted: the same set');
  assert.deepEqual([...pruneOpen(open, ['f-2'])], ['f-2']);
  assert.equal(pruneOpen(open, null), open, 'classes not known yet: nothing forgotten');
  for (const bad of ['{', '"x"', '{"a":1}', 'null', '[1,{},null,""]']) assert.equal(parseOpen(bad).size, 0, bad);
  assert.ok(isStudentKey('cordiaOpenClasses'), 'kept per account: cleared on sign-out');
});

test('V7: the arrow says what it does', () => {
  assert.equal(toggleName(false, 'MA 125'), 'Show chats in MA 125');
  assert.equal(toggleName(true, 'MA 125'), 'Hide chats in MA 125');
});

test('V7: the arrow is its own button with aria-expanded, aria-controls and a 40px target; Left and Right are handled', () => {
  const component = read('components/SidebarClasses.js');
  assert.ok(/<button type="button" className="c-side-nest-btn" aria-expanded=\{open\} aria-controls=\{nestId\}/.test(component));
  assert.ok(component.includes("event.key === 'ArrowRight'") && component.includes("event.key === 'ArrowLeft'"));
  const css = read('styles/system.css');
  assert.ok(/\.c-side-nest-btn::after \{ content: ''; position: absolute; inset: -4px; \}/.test(css), '32px button + 4px each side = 40px');
  assert.ok(/prefers-reduced-motion: reduce\) \{\s*\.c-side-nest, \.c-side-nest-list/.test(css));
});
