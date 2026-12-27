import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Over the student's own photo at the clear end of the Glass slider a card's fill is nearly gone, so its words, buttons
// and the message box read at about 1:1 over a busy photo. Cards, the composer and chat bubbles keep a frosted floor,
// thin enough that the photo's colour still comes through.
const css = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
const floor = rules.find(rule => rule.body.includes('var(--card-fill)') && rule.selector.includes('.c-card'));
const vars = selector => rules.find(rule => rule.selector === selector && rule.body.includes('--card-frost:'))?.body ?? '';
// A selector list split at its top-level commas only.
const parts = selector => { let depth = 0; return [...selector].reduce((out, char) => { depth += char === '(' ? 1 : char === ')' ? -1 : 0; if (char === ',' && !depth) out.push(''); else out[out.length - 1] += char; return out; }, ['']).map(part => part.trim()); };
const SCOPE = ":root[data-bg='own']:not([data-look]):is([data-glass='clear'], [data-glass='level'], [data-glass='clearer'])";

test('cards, the composer and the student\'s bubble keep a frosted floor over their own photo, and only there', () => {
  assert.ok(floor, 'the floor rule is gone');
  for (const target of ['.c-card', '.c-glass', '.card', '.learn-way', '.quiz-mode', '.composer', '.cordia-tutor-message.user']) assert.ok(floor.selector.includes(target), target);
  // Every part of the selector list is scoped: no plain `.c-card` rule that would change the default look.
  assert.equal(parts(floor.selector).length, 2);
  for (const part of parts(floor.selector)) assert.ok(part.startsWith(SCOPE), part.slice(0, 80));
  assert.match(floor.body, /[^-]backdrop-filter: var\(--card-frost-blur\)/);
});

test('one frost per spot: a card in a sheet, the sidebar or another card is left alone', () => {
  assert.ok(floor.selector.includes(':not(.c-side, .c-sheet, .tutor-drawer, .cc-card, :is(.c-card, .c-glass, .card, .c-side, .c-sheet, .tutor-drawer, .c-menu) *)'));
  assert.ok(floor.selector.includes(':not(.c-sheet *)'));
});

test('the card frost: 68% in light, 78% charcoal in dark, solid below Frosted and with less transparency', () => {
  const light = vars(':root');
  assert.match(light, /--card-frost: calc\(var\(--photo-frost-card-light, 0\.68\) \* 100%\);/);
  assert.match(light, /--card-frost-blur: blur\(44px\) saturate\(180%\);/);
  assert.match(light, /--card-fill: color-mix\(in srgb, var\(--glass-solid\) var\(--gl-solid, 0%\), color-mix\(in srgb, var\(--lg-fill-menu\) var\(--card-frost\), transparent\)\);/);
  const dark = vars(":root[data-theme='dark']");
  assert.match(dark, /--card-frost: calc\(var\(--photo-frost-card-dark, 0\.78\) \* 100%\);/);
  assert.match(dark, /var\(--canvas\) var\(--card-frost\)/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\) \{ :root, :root\[data-theme='dark'\] \{ --card-frost: 100%; --card-frost-blur: none; \} \}/);
});

test('with no backdrop blur the cards, composer and flashcard faces are solid at Clearer too', () => {
  assert.match(css, /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{ :root, :root\[data-theme='dark'\] \{ --card-frost: 100%; --card-frost-blur: none; \} \}/);
  // The fill at 100% is the menu's opaque one, and every one of those surfaces is drawn from it.
  const tokens = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  for (const [, value] of tokens.matchAll(/--lg-fill-menu: ([^;]+);/g)) assert.match(value, /^(rgb\([\d, ]+\)|#[0-9A-Fa-f]{6})$/, value);
  assert.ok(floor.selector.includes('.composer'));
  assert.match(css, /\.fc-face \{ background: var\(--glass-sheen\), linear-gradient\(var\(--card-fill\) 0 0\), var\(--card-solid\) !important; \}/);
});

test('quieter words on those surfaces step towards ink', () => {
  const ink = rules.find(rule => rule.body.includes('--olive-ink: var(--card-olive-ink)') && rule.selector.includes('.c-card'));
  assert.ok(ink.selector.startsWith(SCOPE));
  for (const name of ['muted', 'muted-strong', 'text-muted', 'muted-ink', 'text-secondary']) assert.match(ink.body, new RegExp(`--${name}: var\\(--card-muted\\);`), name);
});

test('the phone\'s answer bubble has the same floor, and a crisis reply keeps its own pane', () => {
  const phone = rules.find(rule => rule.selector.endsWith('.cordia-tutor-message.ai:not([data-crisis], .is-crisis)') && rule.body.includes('var(--card-fill)'));
  assert.ok(phone?.selector.includes(SCOPE));
});

test('a class card keeps its colour over the frost, and its drop state', () => {
  assert.ok(floor.selector.includes('.cc-card, :is('), 'the plain floor must not paint over the tint');
  const tinted = rules.find(rule => rule.selector === `${SCOPE} .c-card.cc-card:not(.is-drop)`);
  assert.match(tinted?.body ?? '', /var\(--cc-tint\) var\(--cc-top\).*var\(--card-fill\) !important/);
});
