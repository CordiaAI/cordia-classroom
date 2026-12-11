// The tool pane (docs/redesign/PLAN.md T6, DESIGN-SPEC 4.3 and 6.3): which reply opens which tool, the
// full-screen link with the same state, the split's sizes and its keyboard, the progress bar, and the wiring
// that keeps the old app (the switch off, phones, the Tutor drawer) as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PANE_MOTION, PANE_TOOLS, RAIL_PANE_TOOLS, SIDEBAR_FOLD_GAIN, SPLIT, cardTitle, foldsSidebar, minPane, paneFromLink, paneFromMessage, paneHref, paneKey, paneLine, paneWidth,
  paneWidthForDrag, paneWidthForKey, progressSegments, splitFits,
} from '../lib/toolPane.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const GUIDE = '11111111-1111-4111-8111-111111111111';
const CLASS = '77777777-7777-4777-8777-777777777777';

test('the pane holds Practice, Learn, Flashcards, Quiz, a guide’s Outline and Plan my week, and the rail opens the four study tools there', () => {
  assert.deepEqual(Object.keys(PANE_TOOLS), ['learn', 'flashcards', 'quiz', 'practice', 'outline', 'week']);
  assert.deepEqual(RAIL_PANE_TOOLS, ['learn', 'flashcards', 'quiz', 'practice']);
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

test('open full screen goes to the tool’s own page on the same guide, with the same state', () => {
  const pane = tool => ({ tool, guideId: GUIDE, query: {} });
  assert.equal(paneHref({ ...pane('learn'), query: { test: '2026-12-03' } }), `/learn/${GUIDE}?test=2026-12-03`);
  assert.equal(paneHref({ ...pane('quiz'), query: { types: 'mc,written', mode: '' } }), `/quiz/${GUIDE}?types=mc%2Cwritten`);
  assert.equal(paneHref(pane('flashcards')), `/flashcards/study?guideId=${GUIDE}`);
  assert.equal(paneHref(pane('practice')), `/practice/${GUIDE}`);
  // Practice opens the page on the problem showing in the pane, with its work (components/PracticeWorkspace.js).
  assert.equal(paneHref({ ...pane('practice'), query: { problem: '3' } }), `/practice/${GUIDE}?problem=3`);
  assert.equal(paneHref({ ...pane('outline'), query: { page: '3' } }), `/guide/${GUIDE}?page=3`);
  assert.equal(paneHref({ tool: 'week', guideId: '', query: {} }), '/week');
  assert.equal(paneHref({ tool: 'learn', guideId: '', query: {} }), '');
});

test('the header and the card name the tool, the set and the class', () => {
  const pane = { tool: 'practice', guideId: GUIDE, title: 'Exam 3 review' };
  assert.equal(cardTitle(pane), 'Practice · Exam 3 review');
  assert.equal(paneLine(pane, 'MA 125'), 'Exam 3 review · MA 125');
  assert.equal(paneLine(pane, ''), 'Exam 3 review');
  assert.equal(cardTitle({ tool: 'week' }), 'Plan my week');
  // A reply that names only its guide (an Outline the Tutor edited) takes the name from the guide list.
  assert.equal(cardTitle({ tool: 'outline', guideId: GUIDE, title: '' }, { id: GUIDE, title: 'Exam 3 review' }), 'Outline · Exam 3 review');
  assert.equal(cardTitle({ tool: 'outline', guideId: GUIDE, title: '' }, null), 'Outline');
  assert.equal(paneLine({ tool: 'week' }, 'MA 125'), '');
  assert.equal(paneKey(pane), `practice:${GUIDE}`);
  assert.notEqual(paneKey(pane), paneKey({ ...pane, tool: 'quiz' }));
});

test('the split: from 1100px, a 400px chat and a 520px pane with the 12px divider; narrower, the pane covers the chat', () => {
  assert.deepEqual([SPLIT.minChat, SPLIT.minPane, SPLIT.gap, SPLIT.minWindow], [400, 520, 12, 1100]);
  assert.equal(splitFits(1064, 1440), true);
  assert.equal(splitFits(932, 1100), true);
  assert.equal(splitFits(931, 1440), false);
  assert.equal(splitFits(1064, 1099), false);
  // At rest the two share the extra space evenly; a dragged width is kept while it fits.
  assert.equal(paneWidth(1064), 586);
  assert.equal(paneWidth(1064, 600), 600);
  assert.equal(paneWidth(1064, 900), 652);
  assert.equal(paneWidth(1064, 300), 520);
  assert.equal(paneWidth(0), 520);
});

test('beside a folded sidebar the pane may be 504px, so the split shows from exactly 1100px', () => {
  assert.deepEqual([SPLIT.minPaneFolded, minPane(), minPane(true)], [504, 520, 504]);
  // 1100px leaves 916px beside the folded sidebar and the rail: 400 + 12 + 504.
  assert.equal(splitFits(916, 1100), false, 'beside an open sidebar the pane keeps its 520px');
  assert.equal(splitFits(916, 1100, { folded: true }), true);
  assert.equal(splitFits(915, 1100, { folded: true }), false);
  assert.equal(splitFits(916, 1099, { folded: true }), false, 'under 1100px the pane covers the chat');
  assert.equal(paneWidth(916, null, { folded: true }), 504);
  assert.equal(paneWidth(916, 600, { folded: true }), 504, 'the chat keeps its 400px');
  assert.equal(paneWidth(932, null, { folded: true }), 512);
  assert.equal(paneWidthForDrag(300, { available: 916, folded: true }), 504);
  assert.equal(paneWidthForDrag(300, { available: 1064 }), 520);
  assert.equal(paneWidthForDrag(900, { available: 1064 }), 652);
  assert.equal(paneWidthForKey('End', { width: 520, available: 932, folded: true }), 504);
  assert.equal(paneWidthForKey('ArrowRight', { width: 520, available: 932, folded: true }), 504);
  assert.equal(paneWidthForKey('Home', { width: 504, available: 932, folded: true }), 520);
});

test('the divider’s keyboard: arrows move it 24px (Shift 96px), Home and End go to the ends', () => {
  const at = { width: 586, available: 1064 };
  assert.equal(paneWidthForKey('ArrowLeft', at), 610);
  assert.equal(paneWidthForKey('ArrowRight', at), 562);
  assert.equal(paneWidthForKey('ArrowLeft', { ...at, shift: true }), 652);
  assert.equal(paneWidthForKey('ArrowRight', { ...at, width: 530 }), 520);
  assert.equal(paneWidthForKey('Home', at), 652);
  assert.equal(paneWidthForKey('End', at), 520);
  assert.equal(paneWidthForKey('Enter', at), null);
});

test('the progress bar: done, current, then the rest, one segment each; a long set reads as no bar', () => {
  assert.deepEqual(progressSegments({ done: 1, total: 4 }), ['done', 'current', 'rest', 'rest']);
  assert.deepEqual(progressSegments({ segments: ['done', 'current', 'rest'] }), ['done', 'current', 'rest']);
  assert.deepEqual(progressSegments({ done: 4, total: 4 }), ['done', 'done', 'done', 'done']);
  assert.equal(progressSegments({ done: 0, total: 41 }), null);
  assert.equal(progressSegments(null), null);
});

test('motion follows DESIGN-SPEC 6.3, from tokens, and reduced motion has none', () => {
  assert.deepEqual(PANE_MOTION, { enterMs: 240, exitMs: 180, distancePx: 16, ease: 'cubic-bezier(.32, .72, 0, 1)' });
  const tokens = read('styles/tokens.css');
  assert.match(tokens, /--ease-pane: cubic-bezier\(0\.32, 0\.72, 0, 1\);/);
  assert.match(tokens, /--dur-pane-enter: 240ms;/);
  assert.match(tokens, /--dur-pane-exit: 180ms;/);
  assert.match(tokens, /--pane-shift: 16px;/);
  const css = read('styles/system.css');
  const pane = css.slice(css.indexOf('/* ---------- The tool pane'), css.indexOf('@media (max-width: 767px) {\n  .chat-home-stage'));
  assert.ok(pane.length > 1000);
  assert.doesNotMatch(pane, /transition:\s*all/);
  assert.doesNotMatch(pane, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.match(pane, /transform: translateX\(var\(--pane-shift\)\)/);
  assert.match(pane, /@media \(prefers-reduced-motion: reduce\) \{\n  \.tool-pane-slot, \.tool-pane, \.tool-pane-bar > span, \.chat-home\.is-covered \{ transition: none !important; \}/);
  // A key on the divider changes the width on the next frame, with no transition (DESIGN-SPEC 6.1).
  assert.match(pane, /\.tool-pane-slot:is\(\[data-dragging\], \[data-instant\]\) \{ transition: none; \}/);
  // Hover changes no colour or weight: only the lift, the inner pane and its shadow.
  for (const rule of pane.match(/:hover[^{]*\{[^}]*\}/g) || []) assert.doesNotMatch(rule, /\b(color|font-weight|font):/, rule);
  const component = read('components/ToolPane.js');
  assert.match(component, /if \(reducedMotion\(\)\) \{ setPhase\('open'\); return; \}/);
  assert.match(component, /if \(reducedMotion\(\)\) \{ done\(\); return; \}/);
});

test('the pane is only there in the new shell: phones, the switch off and the Tutor drawer open tools as before', () => {
  const home = read('pages/home.js');
  assert.match(home, /const paneOn = Boolean\(shell\) && chatting;/);
  assert.match(home, /openTool: shell \? openPane : null,/);
  const chat = read('lib/useTutorChat.js');
  assert.match(chat, /const pane = openTool && \(data\?\.action === 'navigate' \|\| data\?\.pane\) \? paneFromMessage\(data\) : null;/);
  // TU4a round 5 (Jude): a reply never opens the pane. Cordia's cursor walks to the tool's real page, and with the
  // cursor off or Instant the open goes to that same page (lib/agentPaths.mjs pageForPane). The pane is only the
  // student's own: a tool card they click.
  assert.match(chat, /if \(pane\) walkTo\(\{ reply: data, pane, open: \(\) => router\.push\(pageForPane\(pane\)\) \}\);/);
  assert.doesNotMatch(chat, /openTool\(pane\)/);
  assert.match(chat, /else if \(data\?\.action === 'navigate' && data\.link\?\.href\) walkTo\(\{ reply: data, open: \(\) => router\.push\(data\.link\.href\) \}\);/);
  const messages = read('components/TutorMessages.js');
  assert.match(messages, /const tool = tutor\.pane && message\.role !== 'user' \? paneFromMessage\(message\) : null;/);
  // Outside the pane every tool reads its guide from the address, as before.
  assert.match(read('pages/learn/[guideId].js'), /const guideId = pane \? pane\.guideId : router\.query\.guideId;/);
  assert.match(read('pages/quiz/[guideId].js'), /const guideId = pane \? pane\.guideId : router\.query\.guideId;/);
  assert.match(read('pages/flashcards/study.js'), /const guideId = pane \? pane\.guideId : router\.query\.guideId;/);
  assert.match(read('pages/guide/[id].js'), /const id = pane \? pane\.guideId : router\.query\.id;/);
  assert.match(read('components/PracticeWorkspace.js'), /const guideId = \(pane \? pane\.guideId : router\.query\.guideId\) \|\| null;/);
  // The split is a plain wrapper anywhere but the new shell from 768px.
  assert.match(read('styles/system.css'), /\.chat-split \{ display: contents; \}/);
});

test('keyboard and focus: Escape closes, focus goes to the heading and back to the card, closed means unmounted', () => {
  const component = read('components/ToolPane.js');
  assert.match(component, /role="separator" tabIndex=\{0\} aria-orientation="vertical"/);
  assert.match(component, /if \(event\.key !== 'Escape' \|\| event\.defaultPrevented\) return;/);
  assert.match(component, /headingRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(component, /if \(!shown\) return null;/);
  assert.match(component, /inert=\{phase === 'exit' \|\| undefined\}/);
  const home = read('pages/home.js');
  assert.match(home, /document\.querySelectorAll\(`\[data-pane-card="\$\{closingKey\.current\}"\]`\)/);
  assert.match(home, /inert=\{over \|\| undefined\}/);
});

test('from 1100px the split fits: the sidebar folds for an open pane when the space beside it is too small', () => {
  assert.equal(SIDEBAR_FOLD_GAIN, 192);
  // 1280px with the sidebar open leaves about 900px: folded, 1092px holds the 932px split.
  assert.equal(foldsSidebar({ open: true, available: 900, windowWidth: 1280 }), true);
  assert.equal(foldsSidebar({ open: false, available: 900, windowWidth: 1280 }), false, 'no pane, no fold');
  assert.equal(foldsSidebar({ open: true, available: 1064, windowWidth: 1440 }), false, 'it fits already');
  assert.equal(foldsSidebar({ open: true, available: 900, windowWidth: 1280, collapsed: true }), false, 'folded by the student already');
  assert.equal(foldsSidebar({ open: true, available: 740, windowWidth: 1099 }), false, 'under 1100px the pane covers the chat');
  assert.equal(foldsSidebar({ open: true, available: 700, windowWidth: 1100 }), false, 'folding would not make it fit');
  // 1100px: 724px beside the open sidebar, 916px folded, which holds 400 + 12 + 504. foldsSidebar and
  // splitFits agree: whenever it folds, the split fits beside the folded sidebar.
  assert.equal(foldsSidebar({ open: true, available: 724, windowWidth: 1100 }), true);
  assert.equal(foldsSidebar({ open: true, available: 723, windowWidth: 1100 }), false);
  for (let windowWidth = 1100; windowWidth <= 1300; windowWidth += 1) {
    const available = windowWidth - 376;
    if (foldsSidebar({ open: true, available, windowWidth })) assert.equal(splitFits(available + SIDEBAR_FOLD_GAIN, windowWidth, { folded: true }), true, `${windowWidth}px`);
    else assert.equal(splitFits(available, windowWidth), true, `${windowWidth}px fits without folding`);
  }
  const home = read('pages/home.js');
  assert.match(home, /foldsSidebar\(/);
  assert.match(home, /setPaneFold\(foldSide\)/);
  const css = read('styles/system.css');
  assert.match(css, /:root\[data-shell='new'\]\[data-pane-fold\] \{ --side-w: 72px; \}/);
  assert.match(read('components/Sidebar.js'), /usePaneFold\(\)/);
  // The sidebar folds in the same frame the slot comes in from the room it gave, so the chat narrows once.
  assert.match(home, /fromWidth=\{foldSide \? SIDEBAR_FOLD_GAIN : 0\}/);
  assert.match(css, /\.tool-pane-slot\.is-split:is\(\[data-phase='enter'\], \[data-phase='exit'\]\) \{ width: var\(--pane-from, 0px\); \}/);
  // Opened by the student while a pane is open, the sidebar stays open until the pane closes.
  assert.match(read('components/Sidebar.js'), /if \(!next && paneTool\) keepSideOpen\(true\);/);
  assert.match(home, /paneOn && !sideKept && foldsSidebar\(/);
  assert.match(home, /keepSideOpen\(false\);/);
});

test('the divider’s grip is a token with 3:1 or better, and its target is 24px wide', () => {
  const css = read('styles/system.css');
  // All of the extra target is on the pane's side, in its padding: none over the chat's scrollbar.
  assert.match(css, /\.tool-pane-divider::before \{ content: ''; position: absolute; inset: 0 -12px 0 0; \}/);
  assert.match(css, /background: var\(--pane-divider-grip\)/);
  assert.match(read('styles/tokens.css'), /--pane-divider-grip: var\(--muted\);/);
});

test('Practice hands its place to the full page only when "Open full screen" is clicked', () => {
  const pane = read('components/ToolPane.js');
  assert.match(pane, /onClick=\{\(\) => fullScreenRef\.current\?\.\(\)\}/);
  assert.match(pane, /onFullScreen: handler => \{ fullScreenRef\.current = handler \|\| null; \}/);
  const practice = read('components/PracticeWorkspace.js');
  assert.match(practice, /pane\.onFullScreen\(\(\) => \{ if \(leaving\.current\) giveHandoff\(leaving\.current\); \}\);/);
  // Closing the pane (an unmount) sends a waiting save and nothing else.
  assert.equal(practice.match(/giveHandoff\(/g).length, 1 + 1, 'defined once, called once (from the click)');
});
