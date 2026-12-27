import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// At Glass = Clear a sheet's own fill is nearly gone, so words on it were unreadable over a busy photo
// (1.0:1 to 1.6:1 in light). Sheets and dialogs keep a frosted floor there, thin enough that the photo's colour
// still comes through: 92% read as a plain white panel.
const css = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
const floor = rules.find(rule => rule.selector.includes("[data-glass='clear']") && rule.selector.includes('.c-sheet'));
const values = selector => rules.find(rule => rule.selector === selector && rule.body.includes('--sheet-frost'))?.body ?? '';

test('sheets and dialogs keep a frosted floor on the see-through side of the Glass slider', () => {
  assert.ok(floor, 'the floor rule is gone');
  for (const glass of ['clear', 'level', 'clearer']) assert.ok(floor.selector.includes(`[data-glass='${glass}']`), glass);
  for (const target of ['.c-sheet', '.c-search-palette', '.mx', '.mx-panel', '.spot-label', '.spot-skip']) assert.ok(floor.selector.includes(target), target);
  assert.match(floor.body, /var\(--sheet-fill\)/);
  assert.match(floor.body, /[^-]backdrop-filter: var\(--sheet-frost-blur\)/);
});

test('the sheet frost: 68% in light and 72% in dark under a 44px blur, mixing to solid below Frosted', () => {
  const light = values(':root');
  assert.match(light, /--sheet-frost: 68%;/);
  assert.match(light, /--sheet-frost-blur: blur\(44px\) saturate\(180%\);/);
  assert.match(light, /--sheet-fill: color-mix\(in srgb, var\(--glass-solid\) var\(--gl-solid, 0%\), color-mix\(in srgb, var\(--lg-fill-menu\) var\(--sheet-frost\), transparent\)\);/);
  const dark = values(":root[data-theme='dark']");
  assert.match(dark, /--sheet-frost: 72%;/);
  assert.match(dark, /--sheet-frost-blur: blur\(44px\) saturate\(130%\);/);
});

test('Feedback, Upgrade and Make it yours use the same frost, and light sheets darken their quieter words', () => {
  const dialogs = rules.find(rule => rule.selector.endsWith(':is(.upgrade-dialog, .feedback-modal)') && rule.selector.includes(":not([data-glass='solid'])"));
  assert.match(dialogs.body, /var\(--sheet-fill\)/);
  const miy = rules.find(rule => rule.selector.endsWith('.miy-sheet') && rule.body.includes('backdrop-filter'));
  assert.match(miy.body, /var\(--sheet-fill\)/);
  const ink = rules.find(rule => rule.body.includes('--olive-ink: var(--sheet-olive-ink)'));
  assert.ok(ink.selector.includes(":not([data-theme='dark'])"));
  for (const name of ['muted', 'muted-strong', 'text-muted', 'muted-ink', 'text-secondary']) assert.match(ink.body, new RegExp(`--${name}: var\\(--sheet-muted\\);`), name);
});

test('the floor is for sheets and dialogs only: panes, cards, menus, the sidebar and the phone menu stay as they are', () => {
  for (const pane of ['.c-card', '.c-menu', '.c-side', '.c-glass']) assert.ok(!floor.selector.includes(pane), pane);
  assert.ok(floor.selector.includes('.c-sheet:not(.phone-menu)'));
  assert.ok(floor.selector.includes('.cordia-prompt'), 'the Cordia prompt is read and typed in too');
});
