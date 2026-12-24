import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// At Glass = Clear a sheet's own fill is nearly gone, so words on it were unreadable over a busy photo
// (1.0:1 to 1.6:1 in light). Sheets and dialogs keep a dense fill and frost there.
const css = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const floor = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({ selector, body }))
  .find(rule => rule.selector.includes("[data-glass='clear']") && rule.selector.includes('.c-sheet'));

test('sheets and dialogs keep a dense fill and frost on the see-through side of the Glass slider', () => {
  assert.ok(floor, 'the floor rule is gone');
  for (const glass of ['clear', 'level', 'clearer']) assert.ok(floor.selector.includes(`[data-glass='${glass}']`), glass);
  for (const target of ['.c-sheet', '.c-search-palette', '.mx', '.mx-panel', '.spot-label', '.spot-skip']) assert.ok(floor.selector.includes(target), target);
  const share = Number(floor.body.match(/var\(--lg-fill-menu\) (\d+)%/)?.[1]);
  assert.ok(share >= 92, `fill is ${share}%`);
  assert.ok(Number(floor.body.match(/[^-]backdrop-filter: blur\((\d+)px\)/)?.[1]) >= 28, 'frost is under 28px');
});

test('the floor is for sheets and dialogs only: panes, cards, menus and the sidebar stay Clear', () => {
  for (const pane of ['.c-card', '.c-menu', '.c-side', '.c-glass', '.tutor-drawer']) assert.ok(!floor.selector.includes(pane), pane);
});
