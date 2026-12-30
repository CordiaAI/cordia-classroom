import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  classExam, classTabs, dueSoon, dueWhen, examWhen, gradeEstimate, guideMeta, isReviewSet, loadFailure, masteredLine, masteryParts,
  orderGuides, pickTab, sourceLabel, syncAgo, syncLine, visibleChats,
} from '../lib/classPage.mjs';
import { examPlan, guideTally, reviewSetFor } from '../lib/examCountdown.mjs';
import { readiness } from '../lib/learnEngine.mjs';

const source = relativePath => readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
const TODAY = '2026-11-16';
const at = (day, time = '17:00:00') => new Date(`${day}T${time}`).toISOString();

// The class page in the new shell (docs/redesign/PLAN.md T7, DESIGN-SPEC 4.4).

test('tabs: Chats, Guides, Files, Deadlines, Grades; Files and Grades only for a Canvas class; Chats by default', () => {
  assert.deepEqual(classTabs(true).map(tab => tab.label), ['Chats', 'Guides', 'Files', 'Deadlines', 'Grades']);
  assert.deepEqual(classTabs(false).map(tab => tab.label), ['Chats', 'Guides', 'Deadlines']);
  assert.equal(pickTab('grades', true), 'grades');
  assert.equal(pickTab('grades', false), 'chats');
  assert.equal(pickTab('sets', true), 'guides', 'class sets are under Guides');
  assert.equal(pickTab(undefined, true), 'chats');
});

test('a guide row says where it came from and how many ideas; the bar is Learn\'s own tally', () => {
  assert.equal(sourceLabel({ source_type: 'file', source_title: 'Week 4 - Related rates.pdf' }), 'PDF');
  assert.equal(sourceLabel({ source_type: 'file', source_title: 'Unit 3 Market Structures.pptx' }), 'Lecture slides');
  assert.equal(sourceLabel({ source_type: 'lecture' }), 'Lecture recording');
  assert.equal(sourceLabel({ source_type: 'canvas_module' }), 'Canvas module');
  assert.equal(guideMeta({ source_type: 'file', source_title: 'Baroque painting.pdf' }, { total: 18 }), 'PDF · 18 ideas');
  assert.equal(guideMeta({ title: 'Midterm: review' }, { total: 1 }), 'Review set · 1 idea');
  assert.equal(guideMeta({ source_type: 'webpage' }, null), 'Web page');
  const tally = { total: 24, new: 0, learning: 8, familiar: 7, mastered: 9, fading: 1 };
  assert.deepEqual(masteryParts(tally), [{ key: 'mastered', count: 9 }, { key: 'familiar', count: 7 }, { key: 'learning', count: 8 }]);
  assert.equal(masteredLine(tally), '9 of 24 mastered');
  assert.equal(masteredLine({ total: 0 }), '');
});

test('the review set for the exam leads the list; the rest stay newest first', () => {
  const guides = [
    { id: 'a', title: '4.1 Maximum and minimum values', created_at: '2026-11-10T10:00:00Z' },
    { id: 'b', title: 'Exam 3: review', created_at: '2026-11-01T10:00:00Z' },
    { id: 'c', title: '4.3 How derivatives affect a graph', created_at: '2026-11-12T10:00:00Z' },
  ];
  assert.deepEqual(orderGuides(guides, 'b').map(guide => guide.id), ['b', 'c', 'a']);
  assert.deepEqual(orderGuides(guides).map(guide => guide.id), ['c', 'a', 'b']);
  assert.equal(isReviewSet(guides[1]), true);
  assert.equal(isReviewSet(guides[0]), false);
  assert.equal(reviewSetFor('Exam 3', guides)?.id, 'b');
});

test('the exam card shows the class\'s next exam: its review set when it has one, its own Canvas exam otherwise', () => {
  const guides = [{ id: 'set', title: 'Exam 3: review' }, { id: 'g1', title: '3.9 Related rates' }];
  const exam3 = { id: 'canvas-9', title: 'Exam 3', type: 'exam', due_at: at('2026-11-19') };
  const found = classExam(guides, [exam3], ['canvas-9'], TODAY);
  assert.equal(found.title, 'Exam 3');
  assert.equal(found.date, '2026-11-19');
  assert.equal(found.daysLeft, 3);
  assert.equal(found.guideId, 'set');
  assert.equal(found.itemId, 'canvas-9');
  assert.equal(found.dueAt, exam3.due_at);

  // A Canvas exam of this class with no review set yet: the card offers to build one.
  const midterm = { id: 'canvas-7', title: 'Midterm', type: 'exam', due_at: at('2026-11-25') };
  const bare = classExam([{ id: 'g1', title: 'Supply and demand' }], [midterm], ['canvas-7'], TODAY);
  assert.equal(bare.guideId, '');
  assert.equal(bare.daysLeft, 9);

  // Another class's exam, a finished exam and a past one are not this class's next exam.
  assert.equal(classExam(guides, [{ ...midterm, id: 'canvas-other' }], ['canvas-9'], TODAY), null);
  assert.equal(classExam(guides, [{ ...exam3, done: true }], ['canvas-9'], TODAY), null);
  assert.equal(classExam(guides, [{ ...exam3, due_at: at('2026-11-10') }], ['canvas-9'], TODAY), null);
  assert.equal(classExam(guides, [], [], TODAY), null);
});

test('readiness, ideas left and today\'s pace come from Learn\'s own functions', async () => {
  const questions = Array.from({ length: 4 }, (_, index) => ({ question: `Which force keeps orbit ${index + 1} stable?`, options: ['Gravity', 'Friction', 'Magnetism', 'Tension'], correct_index: 0 }));
  const guide = { quiz_questions: questions, flashcard_progress: { learn: { levels: {} } } };
  const tally = guideTally(guide, TODAY);
  assert.equal(tally.total, 4);
  assert.equal(readiness(tally), 0);
  assert.deepEqual(examPlan(guide, '2026-11-19', TODAY), { daysLeft: 3, remaining: 4, perDay: 2, past: false });
  // The class page doesn't work any of it out a second way.
  const page = [await source('components/ClassProject.js'), await source('components/ClassExamCard.js'), await source('lib/classPage.mjs'), await source('lib/classPageData.js')].join('\n');
  assert.doesNotMatch(page, /mastered \+ |\* 0\.5|Math\.ceil\(remaining/);
  assert.match(page, /percent: readiness\(tally\), plan: testPlan\(tally, exam\.date, today\)/);
});

test('dates, times and the sync line read one way on the page', () => {
  assert.equal(examWhen({ date: '2026-11-19', dueAt: '2026-11-19T15:30:00.000Z', daysLeft: 3 }, 'en-US').split(' · ')[0], 'Thu, Nov 19');
  assert.match(examWhen({ date: '2026-11-19', dueAt: '2026-11-19T15:30:00.000Z', daysLeft: 3 }, 'en-US'), /^Thu, Nov 19 · \d{1,2}:30 (AM|PM) · in 3 days$/);
  assert.equal(examWhen({ date: '2026-11-17', daysLeft: 1 }, 'en-US'), 'Tue, Nov 17 · tomorrow');
  assert.match(dueWhen(at('2026-11-20', '23:59:00'), 'en-US'), /^Fri, Nov 20 · 11:59 PM$/);
  const now = new Date('2026-11-16T15:00:00Z').getTime();
  assert.equal(syncAgo('2026-11-16T14:48:00Z', now), '12 minutes ago');
  assert.equal(syncAgo('2026-11-16T14:59:00Z', now), '1 minute ago');
  assert.equal(syncAgo('2026-11-16T12:00:00Z', now), '3 hours ago');
  assert.equal(syncAgo('2026-11-16T14:59:50Z', now), 'just now');
  assert.equal(syncAgo('', now), '');
  assert.equal(syncLine('MA 125', '12 minutes ago'), 'MA 125 · synced from Canvas 12 minutes ago');
  assert.equal(syncLine('MA 125', ''), 'MA 125');
});

test('Due soon: the next three deadlines not done yet; the grade is an estimate from Canvas', () => {
  const now = new Date('2026-11-16T12:00:00Z').getTime();
  const deadlines = [
    { id: 1, title: 'Homework 10', due_at: '2026-11-20T23:59:00Z' },
    { id: 2, title: 'Quiz 8', due_at: '2026-11-18T14:00:00Z' },
    { id: 3, title: 'Lab report', due_at: '2026-11-17T14:00:00Z', done: true },
    { id: 4, title: 'Reading response', due_at: '2026-11-10T14:00:00Z' },
    { id: 5, title: 'Project draft', due_at: '2026-11-24T14:00:00Z' },
    { id: 6, title: 'Final paper', due_at: '2026-12-04T14:00:00Z' },
  ];
  assert.deepEqual(dueSoon(deadlines, now).map(item => item.id), [2, 1, 5]);
  assert.deepEqual(gradeEstimate({ canvas_score: 88, canvas_letter: 'B' }), { percent: '88.0%', letter: 'B' });
  assert.deepEqual(gradeEstimate({ score: 87.46, letter: '' }), { percent: '87.5%', letter: '' });
  assert.equal(gradeEstimate({ score: null }), null);
  assert.equal(gradeEstimate(null), null);
});

test('the page: one switch picks today\'s page or the project page at every width, with no flash of either', async () => {
  const page = await source('pages/folder/[id].js');
  assert.match(page, /const shell = useShellSwitch\(\);/);
  assert.match(page, /if \(shell === null\) return <LoadingArea/);
  assert.match(page, /shell \? <ClassProject \/> : <ClassPageLegacy \/>/);
  const layout = await source('components/Layout.js');
  assert.match(layout, /Boolean\(\(shell \|\| phone\) && router\.pathname === '\/folder\/\[id\]'\)/);
  const bubble = await source('components/TutorBubble.js');
  assert.match(bubble, /const shell = useShellSwitch\(\);/);
  assert.match(bubble, /shell && router\.pathname === '\/folder\/\[id\]'/);
});

test('the class composer starts a saved chat in this class; the Chats tab reads the same saved chats', async () => {
  const project = await source('components/ClassProject.js');
  assert.match(project, /startChat\(\{ session, guideId: material\?\.kind === 'guide' \? material\.id : null, classId: tutor\.scopeGuideId \? null : classId \|\| null \}\)/);
  // A new chat for the first message; a saved chat opened here (?chat=<id>) carries on through openChat.
  assert.match(project, /const starting = !chat \? startNew : !chat\.live && !chat\.here \? openSaved : null;/);
  assert.match(project, /useTutorChat\(\{\s*freshOnSend: true, scopeClassId: classId, chatContext, startWith: starting,/);
  // The picker defaults to this class (T4 criterion 3).
  assert.match(project, /const \[classId, setClassId\] = useState\(id\);/);
  assert.match(project, /onChatsChanged\(refresh\)/);
  assert.match(project, /href=\{chatHref\(row\.id\)\}/);
  assert.match(project, /Ask about this class above to start a chat\./);
  const data = await source('lib/classPageData.js');
  assert.match(data, /safe\(classChats\(folderId\)\)/);
  // Nothing reads the Tutor's chats a second way.
  assert.doesNotMatch(project + data, /tutor\/chats|loadSavedChats|classChatsFrom/);
});

test('every row and card on the class page has its ⋯ (F3): at the end, on hover and focus, always on touch', async () => {
  const project = await source('components/ClassProject.js');
  const sets = await source('components/ClassSets.js');
  const exam = await source('components/ClassExamCard.js');
  // Every regex special in the label is escaped, not only the parentheses.
  const escape = label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const label of ['guideMenu(guide)', 'otherMenu(item)', 'chatMenu(row)']) assert.match(project, new RegExp(`items=\\{${escape(label)}\\} triggerClassName=\\{MORE\\}`));
  assert.match(project, /const MORE = 'c-icon-btn cls-more';/);
  assert.match(project, /label=\{`More for \$\{deadlineTitle\(item\)\}`\} triggerClassName=\{MORE\}/);
  assert.match(sets, /triggerClassName="c-icon-btn cls-more"[\s\S]*Report/);
  assert.match(sets, /\{ key: 'done', label: done \? 'Mark not done' : 'Mark done'/);
  assert.match(exam, /triggerClassName="c-icon-btn cls-more"/);
  assert.match(exam, /\.cls-exam-head > \.c-menu-wrap \{ position: absolute; top: -8px; right: -8px; \}/);
  assert.match(project, /\.cls-v2 \.cls-more \{ flex: none; opacity: 0;/);
  assert.match(project, /:focus-within \.cls-more, \.cls-v2 \.cls-more\[aria-expanded='true'\] \{ opacity: 1; \}/);
  assert.match(project, /@media \(hover: hover\) \{ \.cls-v2 :is\(\.cls-row, \.cp-row, \.cls-due-item, \.cls-exam\):hover \.cls-more \{ opacity: 1; \} \}/);
  assert.match(project, /@media \(hover: none\) \{\s+\.cls-v2 \.cls-more \{ position: relative; opacity: 1; \}\s+\.cls-v2 \.cls-more::after \{ content: ''; position: absolute; inset: -3px; \}/);
  // Mark done from Due soon can be undone (its Undo is the host's one Undo slot, see the toast host test).
  assert.match(project, /toasts\.undo\(\{\s*title, verb: 'marked done', text: undoLine\(title, 'marked done'\), focus: true,\s*onUndo: \(\) => markDone\(item, false\),/);
  // The no-exam card has its ⋯ too: Build review set and Open Learn.
  assert.match(exam, /<Menu label="More for No exam coming up" triggerClassName="c-icon-btn cls-more" items=\{\[\s*\{ key: 'build', label: 'Build review set'[\s\S]*?\{ key: 'learn', label: 'Open Learn'/);
});

test('moving and deleting on the class page go through lib/guideActions.js (#295), and a deleted row stays gone', async () => {
  const project = await source('components/ClassProject.js');
  // No local moveGuide shadows the import (that crashed every move from #295's class page).
  assert.doesNotMatch(project, /function moveGuide\b/);
  assert.match(project, /import \{ GUIDES_ORGANIZED, NO_CLASS, carryNotice, createLocalChanges, moveAndReport, moveGuide, offerMoveUndo, removeClass, undoLine \} from '\.\.\/lib\/guideActions';/);
  assert.match(project, /moveAndReport\(\(guideId, folderId\) => moveGuide\(guideId, folderId, \{ source: 'class' \}\)/);
  assert.doesNotMatch(project, /\/move', \{ method: 'PATCH'/);
  assert.doesNotMatch(project, /apiFetch\('\/folders\/' \+ folder\.id, \{ method: 'DELETE' \}\)/);
  assert.match(project, /const result = await removeClass\(\{ \.\.\.folder, name \}, \{ source: 'class' \}\);[\s\S]*?if \(result\.partial\) \{ carryNotice\(result\.message\); router\.push\('\/library'\); return; \}\s*if \(!result\.ok\) \{ toasts\.problem\(result\.message\); return; \}/);
  // Hidden while it waits and while the server answers, then out of the page's data for good.
  assert.match(project, /const \{ hidden, remove \} = useUndoDelete\(\{\s*source: 'class',\s*onDeleted: item => \{/);
  assert.match(project, /update\(current => \(\{ guides: current\.guides\.filter\(guide => !ids\.includes\(guide\.id\)\), notes: current\.notes\.filter\(note => !ids\.includes\(note\.id\)\) \}\)\)/);
  // The host says why; the page reads the class again.
  assert.match(project, /onFailed: \(\) => \{ if \(alive\.current\) load\(\); \}/);
  assert.match(project, /data\.guides\.filter\(guide => !hidden\.has\(guide\.id\)\)/);
  assert.match(project, /data\.notes\.filter\(note => !hidden\.has\(note\.id\)\)/);
  // Another page's change reads the class again; this page's own does not.
  assert.match(project, /if \(event\.detail\?\.source !== 'class'\) load\(\);/);
  // Move to class keeps its key, so Escape from the list of classes lands back on it.
  assert.match(project, /key: 'move', label: 'Move to class', icon: FolderInput, items: \[/);
  for (const menu of ['guideMenu', 'otherMenu', 'chatMenu']) {
    const body = project.slice(project.indexOf(`function ${menu}(`), project.indexOf('\n  }\n', project.indexOf(`function ${menu}(`)));
    assert.doesNotMatch(body, /\{ label: /, `${menu}: every item has a key`);
  }
});

test('the chat opened on the class page has its ⋯ and its own address (?chat=<id>)', async () => {
  const project = await source('components/ClassProject.js');
  assert.match(project, /<Menu label="Chat options" triggerRef=\{chatMenuButton\} items=\{\[/);
  assert.match(project, /\{chat && chatsEditable && \(/);
  assert.match(project, /pushedChat\.current = true; router\.push\(\{ pathname: router\.pathname, query \}, undefined, \{ shallow: true, scroll: false \}\)/);
  assert.match(project, /if \(pushedChat\.current\) \{ pushedChat\.current = false; router\.back\(\); return; \}/);
  assert.match(project, /let result = await getChat\(routeChat\);\s*if \(!current\(\)\) return;\s*if \(result\.ok && result\.mustOpen\) result = await openChat\(routeChat, \{\}\);/);
});

test('a chat that loads late never takes the place of a conversation the student has started', async () => {
  // In a browser: tests/qa/crisis-stay-check.cjs, "a chat that loads late".
  const page = await source('components/ClassProject.js');
  for (const send of ['sendMessage', 'sendVoice', 'ask']) assert.ok(page.includes(`${send}: sends(conversation.${send})`), `${send} gives up a chat still loading`);
  assert.match(page, /const current = \(\) => alive\.current && restoring\.current === routeChat;/);
  assert.match(page, /if \(result\?\.crisis \|\| result\?\.message\) forget\(stayHere\(\)\);/, 'a 988 reply to words voice mode closed on stays');
  assert.equal((page.match(/if \(!current\(\)\) return;/g) || []).length, 2, 'checked after each answer');
});

test('a class that did not load says why in plain words, never the server\'s text', () => {
  assert.equal(loadFailure(null), "This class didn't load. Classroom couldn't be reached. Try again.");
  assert.equal(loadFailure({ failed: 'network', detail: 'x' }), "This class didn't load. Classroom couldn't be reached. Try again.");
  assert.equal(loadFailure({ failed: 'timeout' }), "This class didn't load. Classroom took too long to answer. Try again.");
  assert.equal(loadFailure({ httpStatus: 500, detail: 'Server error' }), "This class didn't load. Classroom ran into a problem. Try again.");
  assert.equal(loadFailure({ httpStatus: 404, detail: 'Not Found' }), 'This class no longer exists or you do not have access to it.');
  for (const data of [null, { httpStatus: 500, detail: 'Server error' }, { httpStatus: 502, detail: 'upstream connect error' }]) assert.doesNotMatch(loadFailure(data), /Server error|upstream/);
});

test('"Yours" is a padded, centred chip; an unread guide shows its page icon, not an empty ring (F3)', async () => {
  const sets = await source('components/ClassSets.js');
  assert.match(sets, /<span className="cp-chip">Yours<\/span>/);
  assert.match(sets, /\.cp-chip \{ flex: none; display: inline-flex; align-items: center; align-self: center; height: 28px; padding: 0 12px;/);
  const legacy = await source('components/ClassPageLegacy.js');
  assert.match(legacy, /item\.progress > 0 \? <ProgressRing value=\{item\.progress\} size=\{36\} label=\{false\} \/> : <FileText \{\.\.\.ICON\} \/>/);
});

test('the mastery bar follows the accent, in light and dark', async () => {
  const tokens = await source('styles/tokens.css');
  assert.match(tokens, /--mastery-mastered: rgb\(var\(--accent-rgb\)\); --mastery-familiar: rgba\(var\(--accent-rgb\), 0\.45\); --mastery-learning: rgba\(var\(--accent-rgb\), 0\.16\);/);
  assert.match(tokens, /--mastery-mastered: rgb\(var\(--accent-tint-rgb\)\);/);
});

test('the class page follows the one Undo rule through the app\'s toast host: no toast of its own, a second Undo never drops the first unsaid', async () => {
  const project = await source('components/ClassProject.js');
  // Every toast goes through the host (lib/toasts.js): the page keeps no toast state and draws none.
  assert.doesNotMatch(project, /className="c-toast"|ToastStack|toastStack|useState\(''\);\s*\/\/.*toast|setToast\(|setProblem\(/);
  assert.match(project, /import \{ (?:fromKeyboard, )?toasts \} from '\.\.\/lib\/toasts';/);
  // A delete takes the host's one Undo slot; the host makes Mark done or an earlier delete final and names it.
  assert.match(project, /remove\(\{ \.\.\.item, next \}, \{ focusAfter: why => \(why === 'undone' \? rowTarget\(rowEl\(item\.row\)\) : rowTarget\(rowEl\(next\)\)\) \|\| document\.querySelector\('#cls-panel'\) \}\);/);
  // When Mark done's Undo window ends with focus on it, focus goes to the next row; Undo goes back to its own row.
  assert.match(project, /focusAfter: why => \(why === 'undone' \? rowTarget\(rowEl\(key\)\) : rowTarget\(rowEl\(next\)\)\) \|\| document\.querySelector\('\.cls-due'\),/);
  // A shared guide moved out of this class: the host's named Undo restores the class and the share.
  assert.match(project, /if \(result\.unsharedFrom\) \{\s*offerMoveUndo\(\{ id: guide\.id, title: guide\.title \|\| 'Untitled guide', from: folder\.id,/);
  const undo = await source('lib/undoDelete.js');
  assert.match(undo, /toasts\.undo\(\{\s*title: mine\.title, verb: 'deleted', text: undoLine\(mine\.title\), ms: UNDO_MS, focus: true, focusAfter,\s*onFinal: \(\) => q\.flush\(\),/);
  const host = await source('lib/toastHost.mjs');
  assert.match(host, /export const UNDO_MS = 6000;/);
});

test('the exam card keeps a number with the word after it', async () => {
  const exam = await source('components/ClassExamCard.js');
  assert.match(exam, /\{pace && <p className="cls-exam-line">\{pace\.replace\(\/\(\\d\+\) \/g, '\$1\\u00a0'\)\}<\/p>\}/);
  assert.equal('6 ideas left to master. 2 today keeps you on pace.'.replace(/(\d+) /g, '$1 '), '6 ideas left to master. 2 today keeps you on pace.');
});

test('the chat list under the composer shows eight, then See all', () => {
  const chats = Array.from({ length: 11 }, (_, i) => ({ id: 'c' + i }));
  assert.deepEqual(visibleChats(chats), { rows: chats.slice(0, 8), total: 11, more: true });
  assert.equal(visibleChats(chats, true).rows.length, 11);
  assert.equal(visibleChats(chats.slice(0, 8)).more, false);
  assert.deepEqual(visibleChats(null), { rows: [], total: 0, more: false });
});
