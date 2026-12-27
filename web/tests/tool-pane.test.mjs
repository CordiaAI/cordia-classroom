// Tool cards and the full-page rule: a reply that starts a study tool points at the tool's own page, and
// nothing opens beside or over the chat (no split pane, no pane context, no click interception).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PANE_TOOLS, cardTitle, paneFromLink, paneFromMessage, paneHref, paneKey } from '../lib/toolPane.mjs';
import { GUIDE_TABS, LIBRARY_PICKS, SIDEBAR_PLACES, classToolHref, guideTabHref } from '../lib/shellTools.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const GUIDE = '11111111-1111-4111-8111-111111111111';
const CLASS = '77777777-7777-4777-8777-777777777777';

test('a reply can point at Practice, Learn, Flashcards, Quiz, a guide’s Outline and Plan my week', () => {
  assert.deepEqual(Object.keys(PANE_TOOLS), ['learn', 'flashcards', 'quiz', 'practice', 'outline', 'week']);
  assert.equal(PANE_TOOLS.week.guide, false);
});

test('a reply’s pane comes from the backend’s `pane`, with the link’s query riding along', () => {
  const message = {
    action: 'navigate', link: { href: `/learn/${GUIDE}?checkin=1&test=2026-12-03`, label: 'Learn for Pharmacology Unit 2' },
    pane: { tool: 'learn', guide_id: GUIDE, title: 'Pharmacology Unit 2', class_id: CLASS },
  };
  assert.deepEqual(paneFromMessage(message), { tool: 'learn', guideId: GUIDE, title: 'Pharmacology Unit 2', classId: CLASS, query: { test: '2026-12-03', checkin: '1' } });
  assert.deepEqual(paneFromMessage({ pane: { tool: 'week' }, link: { href: '/week', label: 'Plan my week' } }), { tool: 'week', guideId: '', title: '', classId: '', query: {} });
  // A guide tool without its guide, or a tool the pane doesn't hold, opens nothing.
  assert.equal(paneFromMessage({ pane: { tool: 'quiz' } }), null);
  assert.equal(paneFromMessage({ pane: { tool: 'nclex', guide_id: GUIDE } }), null);
});

test('against the backend that is live now (a link and no pane) the link still names its tool', () => {
  assert.deepEqual(paneFromMessage({ action: 'navigate', link: { href: `/quiz/${GUIDE}?mode=match`, label: 'Pharmacology Unit 2' } }),
    { tool: 'quiz', guideId: GUIDE, query: { mode: 'match' }, title: 'Pharmacology Unit 2', classId: '' });
  assert.equal(paneFromMessage({ action: 'navigate', link: { href: `/flashcards/study?guideId=${GUIDE}`, label: 'X' } }).tool, 'flashcards');
  assert.equal(paneFromMessage({ action: 'navigate', link: { href: `/practice/${GUIDE}`, label: 'X' } }).tool, 'practice');
  assert.equal(paneFromMessage({ action: 'navigate', link: { href: `/guide/${GUIDE}`, label: 'X' } }).tool, 'outline');
  assert.equal(paneFromMessage({ action: 'navigate', link: { href: `/learn/${GUIDE}`, label: 'Learn for Unit 2' } }).title, 'Unit 2');
  // Places that aren't tools stay links; a reply with no action is plain text.
  for (const href of ['/folder/abc', '/calendar', '/progress', '/nclex/abc', '//evil.example/learn/x', 'https://evil.example/quiz/x', '/learn/a/b']) {
    assert.equal(paneFromLink(href), null, href);
  }
  assert.equal(paneFromMessage({ answer: 'The chain rule multiplies the rates.' }), null);
  assert.equal(paneFromMessage({ link: { href: '/folder/abc', label: 'BUS 101' }, guide: { id: GUIDE, title: 'X' } }), null);
  // A guide the Tutor made: its Outline, as a card.
  assert.deepEqual(paneFromMessage({ action: 'created_guide', guide: { id: GUIDE, title: 'Unit 2 practice', folder_id: CLASS } }),
    { tool: 'outline', guideId: GUIDE, title: 'Unit 2 practice', classId: CLASS, query: {} });
});

test('a tool card goes to the tool’s own page on the same guide, with the same state', () => {
  const pane = tool => ({ tool, guideId: GUIDE, query: {} });
  assert.equal(paneHref({ ...pane('learn'), query: { test: '2026-12-03' } }), `/learn/${GUIDE}?test=2026-12-03`);
  assert.equal(paneHref({ ...pane('quiz'), query: { types: 'mc,written', mode: '' } }), `/quiz/${GUIDE}?types=mc%2Cwritten`);
  assert.equal(paneHref(pane('flashcards')), `/flashcards/study?guideId=${GUIDE}`);
  assert.equal(paneHref(pane('practice')), `/practice/${GUIDE}`);
  assert.equal(paneHref({ ...pane('outline'), query: { page: '3' } }), `/guide/${GUIDE}?page=3`);
  assert.equal(paneHref({ tool: 'week', guideId: '', query: {} }), '/dashboard?plan=week');
  assert.equal(paneHref({ tool: 'learn', guideId: '', query: {} }), '');
});

test('the card names the tool, the set and the class', () => {
  const pane = { tool: 'practice', guideId: GUIDE, title: 'Exam 3 review' };
  assert.equal(cardTitle(pane), 'Practice · Exam 3 review');
  assert.equal(cardTitle({ tool: 'week' }), 'Plan my week');
  // A reply that names only its guide (an Outline the Tutor edited) takes the name from the guide list.
  assert.equal(cardTitle({ tool: 'outline', guideId: GUIDE, title: '' }, { id: GUIDE, title: 'Exam 3 review' }), 'Outline · Exam 3 review');
  assert.equal(cardTitle({ tool: 'outline', guideId: GUIDE, title: '' }, null), 'Outline');
  assert.equal(paneKey(pane), `practice:${GUIDE}`);
  assert.notEqual(paneKey(pane), paneKey({ ...pane, tool: 'quiz' }));
});

test('sidebar and guide tab clicks are plain links to full pages: no pane host, no click interception', () => {
  for (const file of ['components/Sidebar.js', 'components/GuideTabs.js']) assert.doesNotMatch(read(file), /usePaneHost|useOpenPaneTool|toolPaneContext|paneHost/, file);
  assert.doesNotMatch(read('components/GuideTabs.js'), /preventDefault/);
  for (const place of SIDEBAR_PLACES) assert.match(place.href, /^\/[a-z]+$/, place.key);
  for (const tab of GUIDE_TABS) assert.ok(guideTabHref(tab.key, GUIDE).startsWith('/'), tab.key);
  // From a class (no guide on the page) each study tool is the Library picker for it: its own full page.
  for (const key of ['learn', 'flashcards', 'quiz', 'practice']) {
    assert.ok(LIBRARY_PICKS[key]);
    assert.ok(classToolHref(key, CLASS).startsWith(`/library?for=${key}&`));
  }
});

test('no split pane exists: the files, the mount, the context and the CSS are gone', () => {
  for (const gone of ['components/ToolPane.js', 'components/PaneLink.js', 'lib/toolPaneContext.js']) assert.ok(!existsSync(new URL(`../${gone}`, import.meta.url)), gone);
  const home = read('pages/home.js');
  assert.doesNotMatch(home, /ToolPane|toolPaneContext|paneWidth|splitFits|chat-split|setPaneHost/);
  const css = read('styles/system.css');
  assert.doesNotMatch(css, /tool-pane|chat-split|data-pane-fold|is-covered/);
  const chat = read('lib/useTutorChat.js');
  assert.doesNotMatch(chat, /openTool/);
  assert.match(chat, /const pane = data\?\.action === 'navigate' \|\| data\?\.pane \? paneFromMessage\(data\) : null;/);
  assert.match(chat, /open: \(\) => router\.push\(pageForPane\(pane\)\)/);
  // Every study page reads its own address, never a pane's.
  for (const page of ['pages/learn/[guideId].js', 'pages/quiz/[guideId].js', 'pages/flashcards/study.js', 'pages/guide/[id].js', 'pages/dashboard.js', 'components/PracticeWorkspace.js', 'components/FlashcardViewer.js', 'components/QuizMode.js']) {
    assert.doesNotMatch(read(page), /useToolPane|usePaneProgress|PaneLink|keyOutsidePane/, page);
  }
});

test('a Tutor tool card is a link to the tool’s page, never a button that opens a pane', () => {
  const card = read('components/ToolCard.js');
  assert.match(card, /<Link href=\{paneHref\(pane\)\} className="tool-card"/);
  assert.doesNotMatch(card, /onClick|onOpen|aria-expanded|aria-controls/);
  assert.doesNotMatch(card, /data-agent-target=/);
  const messages = read('components/TutorMessages.js');
  assert.match(messages, /import ToolCard from '\.\/ToolCard';/);
  assert.doesNotMatch(messages, /tutor\.pane\b/);
});

test('flashcard and Learn flips show one side: visibility switches at the midpoint on top of backface-visibility, and reduced motion is instant', () => {
  const fc = read('components/FlashcardViewer.js');
  assert.match(fc, /\.fc-back \{ transform: rotateY\(180deg\); visibility: hidden; \}/);
  assert.match(fc, /\.is-flipped \.fc-front \{ transform: rotateY\(-180deg\); visibility: hidden; \}/);
  assert.match(fc, /\.is-flipped \.fc-back \{ transform: rotateY\(0\); visibility: visible; \}/);
  const deck = read('lib/physics/deck.mjs'); // the turn: only the facing side shows, and the engine lands at once with reduced motion
  assert.match(deck, /const over = Math\.abs\(turn\) > 90;/);
  assert.match(deck, /this\.front\.style\.visibility = over \? 'hidden' : 'visible';/);
  const learn = read('pages/learn/[guideId].js');
  assert.match(learn, /\.learn-flip-back \{ transform: rotateY\(180deg\); visibility: hidden;/);
  assert.match(learn, /\.learn-flip\.is-flipped \.learn-flip-front \{ visibility: hidden; \}/);
  assert.match(learn, /transition: visibility 0s linear 180ms/);
  // The old unused flashcard classes are gone.
  assert.doesNotMatch(read('styles/globals.css'), /\.flashcard-inner/);
});
