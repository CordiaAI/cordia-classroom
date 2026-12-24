// The app shell (docs/redesign/PLAN.md T2): the sidebar's places, a guide's tabs, where each one goes,
// the one current item in the sidebar, Recent chats, and the sidebar's readiness rings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { GUIDE_TABS, MORE_TOOLS, chatTitle, classToolHref, guideTabCurrent, guideTabHref, guideTabs, moreHref, moreTools, pageGuideId, placeCurrent, recentChats, sidebarCurrent, sidebarPlaces } from '../lib/shellTools.mjs';
import { classExams } from '../lib/examCountdown.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the sidebar lists the places in order, and More holds every other tool; Discover and NCLEX only where they apply', () => {
  assert.deepEqual(sidebarPlaces().map(place => place.label), ['Dashboard', 'Library', 'Calendar', 'Plan my week', 'Progress']);
  assert.equal(sidebarPlaces({ discover: true }).at(-1).href, '/explore');
  assert.deepEqual(MORE_TOOLS.map(item => item.label), ['Write cards', 'Record lecture', 'NCLEX', 'Study now', 'Assistant']);
  assert.ok(!moreTools().some(item => item.key === 'nclex'));
  assert.ok(moreTools({ nursing: true }).some(item => item.key === 'nclex'));
  assert.equal(moreHref('write'), '/create');
  assert.equal(moreHref('study'), '/session');
  assert.equal(moreHref('assistant'), '/assistant');
  assert.equal(moreHref('record'), null, 'Record lecture opens the New sheet');
  assert.equal(moreHref('nclex', '/guide/[id]', { id: 'g1' }), '/nclex/g1');
  assert.equal(moreHref('nclex', '/dashboard'), '/library?filter=guides');
});

test('a guide has one strip of tabs: the outline and every way to study it, each on that guide', () => {
  assert.deepEqual(guideTabs().map(tab => tab.label), ['Guide', 'Learn', 'Flashcards', 'Quiz', 'Practice']);
  assert.deepEqual(guideTabs({ nursing: true }).at(-1).label, 'NCLEX');
  const guide = 'g-cell-biology';
  assert.deepEqual(GUIDE_TABS.map(tab => guideTabHref(tab.key, guide)), [`/guide/${guide}`, `/learn/${guide}`, `/flashcards/study?guideId=${guide}`, `/quiz/${guide}`, `/practice/${guide}`, `/nclex/${guide}`]);
  assert.equal(pageGuideId('/guide/[id]', { id: guide }), guide);
  assert.equal(pageGuideId('/flashcards/study', { guideId: 'g-ethics' }), 'g-ethics');
  assert.equal(guideTabCurrent('/guide/[id]', { id: guide }), 'outline');
  assert.equal(guideTabCurrent('/flashcards/study', { guideId: guide }), 'flashcards');
  assert.equal(guideTabCurrent('/flashcards/study', {}), '', 'cards with no guide have no strip');
  assert.equal(guideTabCurrent('/library'), '');
});

test('a class opens each tool on its own sets', () => {
  assert.equal(classToolHref('learn', 'c-1'), '/library?for=learn&class=c-1');
  assert.equal(classToolHref('quiz', 'a/b'), '/library?for=quiz&class=a%2Fb');
});

test('the lit place: a guide and its study screens are in the Library, and More lights for its own pages', () => {
  for (const path of ['/library', '/guide/[id]', '/learn/[guideId]', '/quiz/[guideId]', '/nclex/[guideId]', '/flashcards/study']) assert.equal(placeCurrent(path), 'library', path);
  for (const place of sidebarPlaces({ discover: true })) assert.equal(placeCurrent(place.href), place.key);
  for (const item of MORE_TOOLS.filter(tool => tool.href)) {
    assert.equal(placeCurrent(item.href), item.key);
    assert.equal(sidebarCurrent(item.href), 'place:more', item.key);
    assert.equal(sidebarCurrent(item.href, {}, { shown: [item.key] }), 'place:' + item.key, 'in the sidebar, it lights itself');
  }
  assert.equal(sidebarCurrent('/guide/[id]', { id: 'g' }, { shown: ['calendar'] }), 'place:more', 'the Library is in More');
  assert.equal(placeCurrent('/settings'), '');
  assert.equal(placeCurrent('/folder/[id]'), '');
});

test('one sidebar item is current: the class, the open chat or New chat, or the account', () => {
  const classIds = ['c-ma125', 'c-bus101'];
  assert.equal(sidebarCurrent('/folder/[id]', { id: 'c-bus101' }, { classIds }), 'class:c-bus101');
  assert.equal(sidebarCurrent('/folder/[id]', { id: 'c-eh101' }, { classIds }), '');
  assert.equal(sidebarCurrent('/tutor', {}, { liveChatId: '' }), 'new');
  assert.equal(sidebarCurrent('/tutor', {}, { liveChatId: 'c-live' }), 'chat:c-live');
  assert.equal(sidebarCurrent('/chat/[id]', { id: 'c-2' }), 'chat:c-2');
  assert.equal(sidebarCurrent('/home'), 'new');
  assert.equal(sidebarCurrent('/settings'), 'account');
  assert.equal(sidebarCurrent('/library'), 'place:library');
  assert.equal(sidebarCurrent('/session'), 'place:more');
});

test('Recent chats: the rows the saved-chats store gives, newest first, each opening at its own address', () => {
  const stored = [
    { id: 'c-live', title: 'Why does the chain rule work?', live: true, class_id: 'c-ma125' },
    { id: 'chat-2', title: 'Career portfolio outline', class_id: null },
    { id: 'chat-1', title: '' },
  ];
  const chats = recentChats(stored);
  assert.deepEqual(chats.map(chat => chat.title), ['Why does the chain rule work?', 'Career portfolio outline', 'Tutor chat']);
  assert.deepEqual(chats.map(chat => chat.href), ['/chat/c-live', '/chat/chat-2', '/chat/chat-1']);
  assert.deepEqual(chats.map(chat => chat.key), ['chat:c-live', 'chat:chat-2', 'chat:chat-1']);
  assert.equal(chats[0].classId, 'c-ma125');
  assert.deepEqual(recentChats(null), []);
  assert.equal(recentChats(stored, 2).length, 2);
  assert.equal(chatTitle([{ role: 'user', text: 'whars the weather today' }]), 'New chat', 'never the raw first message: the server names it');
});

test('a class shows readiness only for an exam in the next 14 days that has a review set', () => {
  const today = '2026-11-16';
  const guides = [
    { id: 'g-review', title: 'Exam 3: review', folder_id: 'c-ma125' },
    { id: 'g-notes', title: 'Related rates', folder_id: 'c-ma125' },
    { id: 'g-paced', title: 'Career portfolio', folder_id: 'c-bus101', flashcard_progress: { learn: { test_date: '2026-11-20' } } },
    { id: 'g-late', title: 'Final: review', folder_id: 'c-eh101' },
  ];
  const exams = [
    { title: 'Exam 3', type: 'exam', due_at: '2026-11-19T15:00:00Z' },
    { title: 'Final', type: 'exam', due_at: '2026-12-15T15:00:00Z' },
  ];
  const found = classExams(['c-ma125', 'c-bus101', 'c-eh101', 'c-cis115'], guides, exams, today);
  assert.deepEqual(Object.keys(found).sort(), ['c-bus101', 'c-ma125']);
  assert.equal(found['c-ma125'].guideId, 'g-review');
  assert.equal(found['c-bus101'].guideId, 'g-paced');
});

test('the shell wiring: one sidebar with every class, tabs on study screens, folded names are tooltips', () => {
  const sidebar = read('components/Sidebar.js');
  const tips = read('components/ShellTips.js');
  const layout = read('components/Layout.js');
  assert.ok(!existsSync(new URL('../components/ToolRail.js', import.meta.url)), 'no second column of tools');
  assert.match(layout, /\{shell && focus && <StudyTabs \/>\}/);
  assert.match(sidebar, /navLayout\(progress\.nav,/, "the student's own choice of items");
  assert.match(layout, /<EditSidebarHost \/>/);
  assert.doesNotMatch(sidebar, /MAX_CLASSES/, 'every class is listed');
  assert.match(sidebar, /aria-label="New chat"/);
  assert.match(sidebar, /<SidebarClasses classes=\{shownClasses\}/);
  assert.match(read('components/SidebarClasses.js'), /ready for the next exam/);
  assert.match(sidebar, /aria-haspopup="menu"/);
  assert.match(tips, /aria-hidden=\"true\"/, 'a tip only repeats the accessible name');
  assert.match(tips, /HOVER_DELAY = 300/);
  // The readiness % is Learn's own: one copy of the question list, shared with the Dashboard.
  assert.match(read('pages/dashboard.js'), /learnQuestions, nearestExam \} from '\.\.\/lib\/examCountdown\.mjs'/);
  assert.doesNotMatch(read('pages/dashboard.js'), /function learnQuestions/);
});
