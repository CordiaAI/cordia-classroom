import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageTitle, routeTitle } from '../lib/pageTitle.js';
import { scrollToTop } from '../lib/scrollTop.mjs';
import { clearApiCache, cachedRead } from '../lib/apiCache.mjs';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFileSync(join(web, file), 'utf8');

test('Learn and Discover have their own tab titles from the first paint', () => {
  assert.equal(routeTitle('/learn/[guideId]'), pageTitle('Learn'));
  assert.equal(routeTitle('/explore'), pageTitle('Discover'));
  assert.match(read('pages/learn/[guideId].js'), /pageTitle\(title \? `Learn: \$\{title\}` : 'Learn'\)/);
});

test('Learn scrolls back to its top on opening and on every new question', () => {
  const source = read('pages/learn/[guideId].js');
  assert.match(source, /round:\$\{round\.position\}/);
  assert.match(source, /scrollToTop\(pageRef\.current, prefersReducedMotion\(\)\)/);
  assert.match(source, /className="c-page learn-page" ref=\{pageRef\}/);
  const calls = [];
  const node = { scrollIntoView: options => calls.push(options) };
  assert.equal(scrollToTop(node, false), true);
  assert.equal(scrollToTop(node, true), true);
  assert.deepEqual(calls, [{ block: 'start', behavior: 'smooth' }, { block: 'start', behavior: 'auto' }]);
  assert.equal(scrollToTop(null), false);
});

test('Ask why is one control: the card button, with no floating hint repeating it', () => {
  const cards = read('components/RetainCards.js');
  assert.doesNotMatch(cards, /requestTip\('ask'\)/);
  assert.doesNotMatch(cards, /data-tip="ask"/);
  assert.equal((cards.match(/>\s*<MessageCircle[^>]*\/>Ask why/g) || []).length, 1);
  assert.doesNotMatch(read('lib/tips.js'), /^\s*ask:/m);
});

test('selected chips and Learn way tiles draw no side bar against their label', () => {
  const css = read('styles/glass.css');
  assert.match(css, /\.c-chip \{[^}]*--current-mark-size: 0 0;/);
  assert.match(css, /\.learn-way \{ --current-mark-size: 0 0; \}/);
  assert.doesNotMatch(css, /\.c-chip \{[^}]*--current-mark-at: left 7px/);
});

test('Learn saves go straight to the database, so they clear the cached guide list', async () => {
  assert.match(read('lib/progressSave.js'), /if \(result\.ok\) clearApiCache\(\);/);
  let loads = 0;
  const load = async () => { loads += 1; return { ok: true, data: { n: loads } }; };
  await cachedRead('k', load);
  clearApiCache();
  assert.equal((await cachedRead('k', load)).n, 2);
});

test('chips a finger taps on Learn and Print quiz are 44px tall on touch screens', async () => {
  const { readFileSync } = await import('node:fs');
  const learn = readFileSync(new URL('../pages/learn/[guideId].js', import.meta.url), 'utf8');
  const print = readFileSync(new URL('../components/PrintQuizSheet.js', import.meta.url), 'utf8');
  assert.match(learn, /@media \(pointer: coarse\) \{ \.learn-shell-ways \.c-chip \{ height: 44px !important; \} \}/);
  assert.match(print, /@media \(pointer: coarse\) \{ \.pqs-chip \{ height: 44px !important; \} \}/);
});
