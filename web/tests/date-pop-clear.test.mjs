import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles/glass-menus.css', import.meta.url), 'utf8');

test('the date picker keeps a fill and frost at clear glass, so the page never reads through its days', () => {
  const clear = css.match(/\[data-glass='clear'\][^{]*\{[^}]*\}/g) || [];
  assert.ok(clear.some((rule) => rule.includes('.date-pop') && /backdrop-filter: blur\(/.test(rule)));
  assert.match(css, /\[data-theme='dark'\] :is\([^)]*\.date-pop[^)]*\) \{ --menu-clear-fill/);
  assert.match(css, /prefers-reduced-transparency: reduce\)[\s\S]*?\.date-pop\)[^{]*\{\s*background: var\(--lg-menu\)/);
});
