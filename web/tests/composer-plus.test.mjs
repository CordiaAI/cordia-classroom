import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const composer = read('components/Composer.js');
const css = read('styles/system.css');

test('the docked bar folds attach, mic, voice and the class into one + menu; Send stays; the home bar keeps its row', () => {
  const row = composer.slice(composer.indexOf('<div className="composer-row">'), composer.indexOf('<span className="composer-spacer" />'));
  const [dockedPart, homePart] = row.split(') : (');
  assert.match(dockedPart, /\{docked \? \(/);
  assert.match(dockedPart, /<Menu [^>]*items=\{toolItems\}[^>]*triggerRef=\{plusRef\}/, 'one + button, its menu holds the tools');
  assert.match(dockedPart, /\{listening && micButton\}/, 'a live mic stays one tap away');
  assert.doesNotMatch(dockedPart, /<ClassPicker|Paperclip size|openVoice/, 'nothing else sits in the docked row');
  for (const piece of ['Paperclip', 'micButton', 'openVoice', '<ClassPicker']) assert.ok(homePart.includes(piece), `the home row keeps ${piece}`);
  assert.match(composer, /variant = 'home', docked = false,/, 'folding is opt-in');
  assert.match(read('pages/home.js'), /variant=\{chatting \? 'chat' : 'home'\} docked=\{chatting\}/, 'the home folds once its chat has started');
  assert.match(read('components/ClassProject.js'), /lockClass variant="chat" docked autoFocus/, "a class chat's bottom bar folds");
  assert.match(read('components/ClassProject.js'), /lockClass variant="chat" showError/, "the class page's own bar (no chat yet) keeps its row");
  for (const key of ["key: 'attach'", "key: 'mic'", "key: 'voice'", "key: 'class'"]) assert.ok(composer.includes(key), `the + menu offers ${key}`);
  assert.match(composer, /<button type="submit" className=\{'composer-send'/, 'Send is outside the fold');
});

test('the + menu is the shared frosted menu with keyboard and Escape, and its motion respects reduced motion', () => {
  const menu = read('components/Menu.js');
  assert.match(menu, /event\.key === 'Escape'/);
  assert.match(menu, /if \(focus\) buttonRef\.current\?\.focus\(\)/, 'closing returns focus to +');
  assert.match(menu, /inert=\{leaving \|\| undefined\}/, 'a leaving menu takes no clicks or focus');
  assert.match(css, /\.c-menu\.composer-tools \{[^}]*animation: composer-tools-in 170ms/);
  assert.match(css, /\.c-menu\.composer-tools\[data-leaving\] \{[^}]*animation: composer-tools-out 120ms/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.composer-plus \.lucide \{ transition: none; \}\s*\.c-menu\.composer-tools, \.c-menu\.composer-tools\[data-leaving\] \{ animation: none; \}/);
  assert.match(composer, /const TOOLS_LEAVE_MS = 120;/);
});

test('no empty band under the button row: the dictation slot folds while idle and opens with the mic', () => {
  assert.match(read('components/DictationLine.js'), /'dictation-slot' \+ \(listening \|\| error \? ' is-open' : ''\)/);
  assert.match(css, /\.composer > \.dictation-slot \{[^}]*grid-template-rows: 0fr; min-height: 0; margin-top: -6px;/);
  assert.match(css, /\.composer > \.dictation-slot\.is-open \{ grid-template-rows: 1fr; margin-top: 0; \}/);
  assert.match(css, /\.composer:has\(> \.dictation-slot\.is-open\) \{ padding-bottom: 11px; \}/);
});

test('the + menu is glass like the composer and the Practice tray, never the solid white menu fill', () => {
  const glass = read('styles/glass.css');
  const rule = glass.match(/\.c-menu\.composer-tools \{[^}]*\}/)?.[0] || '';
  assert.match(rule, /background: var\(--glass-sheen\), var\(--lg-grain\), var\(--glass-fill-strong\) !important/, 'the glass fill, not --lg-menu');
  assert.match(rule, /backdrop-filter: var\(--glass-blur\) !important/, 'frosted');
  assert.doesNotMatch(rule, /--lg-menu|--lg-fill-menu|#fff|white/i, 'no solid white fill');
  // It must win over the shared menu rule, which sets the solid fill with !important.
  assert.ok(glass.indexOf('.c-menu.composer-tools {') > glass.indexOf(':is(.c-menu, .c-search-results'), 'comes after the shared menu fill');
});

test('opened by a click, no row looks picked; the menu opens above the whole bar', () => {
  const menu = read('components/Menu.js');
  const composer = read('components/Composer.js');
  assert.match(composer, /anchorRef=\{formRef\} pointerFocus="menu"/);
  assert.match(menu, /if \(pointerFocus === 'menu' && byPointer\.current && !sub && !back\) menu\?\.focus\(/);
  assert.match(menu, /byPointer\.current = event\.detail > 0;/, 'a key press (detail 0) still focuses the first row');
  assert.match(menu, /const anchor = \(anchorRef\?\.current \|\| button\)\.getBoundingClientRect\(\);/);
});
