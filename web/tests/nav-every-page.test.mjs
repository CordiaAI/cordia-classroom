// Every sidebar place and guide tab, from every page, changes the view (feedback 12-18: on the Library, Learn,
// Flashcards, Quiz and Practice only reloaded the Library). Each link goes to a URL other than the
// page it is clicked on, and once there that item is lit, so the student sees it moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIBRARY_PICKS, SIDEBAR_PLACES, guideTabCurrent, guideTabHref, guideTabs, libraryPick, pageGuideId, sidebarCurrent } from '../lib/shellTools.mjs';

// Pages the sidebar shows on, as Next's pathname and query, and its URL.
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

// The pathname and query Next would route a link to.
function route(href) {
  const [path, search = ''] = href.split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  const dynamic = [
    [/^\/learn\/([^/]+)$/, '/learn/[guideId]', 'guideId'],
    [/^\/quiz\/([^/]+)$/, '/quiz/[guideId]', 'guideId'],
    [/^\/practice\/([^/]+)$/, '/practice/[guideId]', 'guideId'],
    [/^\/nclex\/([^/]+)$/, '/nclex/[guideId]', 'guideId'],
    [/^\/guide\/([^/]+)$/, '/guide/[id]', 'id'],
  ].find(([re]) => re.test(path));
  if (dynamic) return { pathname: dynamic[1], query: { ...query, [dynamic[2]]: path.match(dynamic[0])[1] } };
  return { pathname: path, query };
}

test('every sidebar place on every page goes somewhere else, and is lit there', () => {
  for (const page of PAGES) for (const place of SIDEBAR_PLACES) {
    if (place.href === page.url) continue; // Already on it.
    const next = route(place.href);
    assert.equal(sidebarCurrent(next.pathname, next.query), 'place:' + place.key, `${place.label} on ${page.url}`);
  }
});

test('every tab on every screen of a guide goes somewhere else on the same guide, and is lit there', () => {
  let checked = 0;
  for (const page of PAGES) {
    const guide = pageGuideId(page.pathname, page.query);
    if (!guide) { assert.equal(guideTabCurrent(page.pathname, page.query), ''); continue; }
    for (const tab of guideTabs({ nursing: true })) {
      if (guideTabCurrent(page.pathname, page.query) === tab.key) continue;
      const href = guideTabHref(tab.key, guide);
      assert.notEqual(href, page.url, `${tab.label} on ${page.url} would reload the same page`);
      const next = route(href);
      assert.equal(guideTabCurrent(next.pathname, next.query), tab.key, `${tab.label} on ${page.url}`);
      assert.equal(pageGuideId(next.pathname, next.query), guide);
      checked += 1;
    }
  }
  assert.ok(checked >= 25, `${checked} tabs checked`);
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

test('Learn turns a card over in 360ms and presses in; a flashcard turns on its spring', () => {
  const learn = readFileSync(new URL('../pages/learn/[guideId].js', import.meta.url), 'utf8');
  const viewer = readFileSync(new URL('../components/FlashcardViewer.js', import.meta.url), 'utf8');
  assert.match(learn, /\.learn-flip-inner \{[^}]*transition: transform 360ms/);
  assert.match(viewer, /front\.turn\(flipped\)/);
  assert.match(learn, /\.learn-flip:not\(:disabled\):active \{ transform: scale\(0\.99\); \}/);
  const glass = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8');
  assert.match(glass, /:is\(\.fc-face, \.learn-flip-face\) \{\n[^}]*background: var\(--glass-sheen\), linear-gradient\(var\(--glass-fill\) 0 0\), var\(--card-solid\) !important;/);
});
