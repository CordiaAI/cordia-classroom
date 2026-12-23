// Every rail button, from every page, changes the view (feedback 12-18: on the Library, Learn,
// Flashcards, Quiz and Practice only reloaded the Library). Each link goes to a URL other than the
// page it is clicked on, and once there the rail lights that button, so the student sees it moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIBRARY_PICKS, RAIL_TOOLS, libraryPick, railCurrent, toolHref } from '../lib/shellTools.mjs';

// Each page the rail shows on, as Next's pathname and query, and its URL.
const PAGES = [
  { pathname: '/home', query: {}, url: '/home' },
  { pathname: '/library', query: {}, url: '/library' },
  { pathname: '/library', query: { filter: 'learn' }, url: '/library?filter=learn' },
  { pathname: '/library', query: { tab: 'practice' }, url: '/library?tab=practice' },
  ...Object.keys(LIBRARY_PICKS).map(key => ({ pathname: '/library', query: { for: key }, url: '/library?for=' + key })),
  { pathname: '/guide/[id]', query: { id: 'g1' }, url: '/guide/g1' },
  { pathname: '/learn/[guideId]', query: { guideId: 'g1' }, url: '/learn/g1' },
  { pathname: '/quiz/[guideId]', query: { guideId: 'g1' }, url: '/quiz/g1' },
  { pathname: '/flashcards/study', query: { guideId: 'g1' }, url: '/flashcards/study?guideId=g1' },
  { pathname: '/practice/[guideId]', query: { guideId: 'g1' }, url: '/practice/g1' },
  { pathname: '/calendar', query: {}, url: '/calendar' },
  { pathname: '/week', query: {}, url: '/week' },
  { pathname: '/progress', query: {}, url: '/progress' },
  { pathname: '/dashboard', query: {}, url: '/dashboard' },
  { pathname: '/settings', query: {}, url: '/settings' },
  { pathname: '/folder/[id]', query: { id: 'f1' }, url: '/folder/f1' },
];

// The pathname and query Next would route a rail link to.
function route(href) {
  const [path, search = ''] = href.split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  const dynamic = [
    [/^\/learn\/([^/]+)$/, '/learn/[guideId]', 'guideId'],
    [/^\/quiz\/([^/]+)$/, '/quiz/[guideId]', 'guideId'],
    [/^\/practice\/([^/]+)$/, '/practice/[guideId]', 'guideId'],
    [/^\/guide\/([^/]+)$/, '/guide/[id]', 'id'],
  ].find(([re]) => re.test(path));
  if (dynamic) return { pathname: dynamic[1], query: { ...query, [dynamic[2]]: path.match(dynamic[0])[1] } };
  return { pathname: path, query };
}

test('every rail button on every page goes somewhere else, and lights itself there', () => {
  for (const page of PAGES) {
    for (const tool of RAIL_TOOLS) {
      const href = toolHref(tool.key, page.pathname, page.query);
      if (tool.key === 'make') { assert.equal(href, null, 'Make guide opens the New sheet'); continue; }
      const here = railCurrent(page.pathname, page.query) === tool.key;
      if (here) continue; // Already this tool's page: its button is lit, nothing to move to.
      assert.notEqual(href, page.url, `${tool.label} on ${page.url} would reload the same page`);
      const next = route(href);
      assert.equal(railCurrent(next.pathname, next.query), tool.key, `${tool.label} on ${page.url} -> ${href} lights ${railCurrent(next.pathname, next.query) || 'nothing'}`);
    }
  }
});

test('the Library picker for a tool has its own heading and no filter tabs', () => {
  assert.equal(libraryPick({ for: 'learn' }), 'learn');
  assert.equal(libraryPick({ for: ['quiz'] }), 'quiz');
  assert.equal(libraryPick({ for: 'toString' }), '');
  assert.equal(libraryPick({}), '');
  for (const pick of Object.values(LIBRARY_PICKS)) assert.match(pick.title, /^Choose a (set|guide) to [a-z]+$/);
  const page = readFileSync(new URL('../pages/library.js', import.meta.url), 'utf8');
  assert.match(page, /LIBRARY_PICKS\[pick\]\.title/);
  assert.match(page, /\{!pick && <SectionTabs/);
  assert.match(page, /\{!pick && <div className="c-row lib-filter-row">/);
  assert.match(page, /pick \? \(\s*<div[^>]*>\s*<ToolPicker tool=\{pick\}/);
  const rail = readFileSync(new URL('../components/ToolRail.js', import.meta.url), 'utf8');
  assert.match(rail, /railCurrent\(router\.pathname, query\)/);
});

test('the picker is one flat list: whole rows link to the tool, no repeated buttons, a useful line per set', async () => {
  const src = readFileSync(new URL('../components/ToolPicker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /c-btn/, 'no per-row buttons');
  assert.match(src, /<Link href=\{item\.href\} className="tp-row"/);
  assert.equal((src.match(/c-card/g) || []).length, 1, 'one glass level');
  const { pickStatus } = await import('../lib/pickStatus.mjs');
  assert.equal(pickStatus('learn', { flashcard_count: 10, flashcard_progress: { learn: { levels: { a: { l: 3 }, b: { l: 1 } } } } }).line, '1 of 10 mastered');
  assert.equal(pickStatus('learn', { flashcard_count: 12 }).line, '12 ideas · Not started');
  assert.match(pickStatus('quiz', { read_progress: 0.35, created_at: '2026-12-10T10:00:00Z' }).line, /^Read 35% · Added /);
});

test('the tool picker has no per-class count repeating the rows under it', () => {
  const picker = readFileSync(new URL('../components/ToolPicker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(picker, /tp-count/);
});

test('Learn and Flashcards turn a card over in the same 360ms, and Learn presses in', () => {
  const learn = readFileSync(new URL('../pages/learn/[guideId].js', import.meta.url), 'utf8');
  const viewer = readFileSync(new URL('../components/FlashcardViewer.js', import.meta.url), 'utf8');
  assert.match(learn, /\.learn-flip-inner \{[^}]*transition: transform 360ms/);
  assert.match(viewer, /\.fc-card \{ --flip-ms: 360ms; \}/);
  assert.match(learn, /\.learn-flip:not\(:disabled\):active \{ transform: scale\(0\.99\); \}/);
  const glass = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8');
  assert.match(glass, /:is\(\.fc-face, \.learn-flip-face\) \{\n  background: var\(--glass-sheen\), var\(--glass-fill\) !important;/);
});
