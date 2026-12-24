import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Over the student's own photo the sidebar's glass keeps a floor of its own tint, or a dark or busy photo swallows its
// words. The numbers here are the arithmetic for the worst photo; tests/qa/sidebar-contrast-check.cjs measures the page.
const read = file => readFileSync(new URL(`../styles/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('glass-menus.css');
const channel = value => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
const light = rgb => rgb.reduce((sum, value, i) => sum + channel(value) * [0.2126, 0.7152, 0.0722][i], 0);
const over = (top, alpha, under) => top.map((value, i) => value * alpha + under[i] * (1 - alpha));
const ratio = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };

const rule = start => css.slice(css.indexOf(start), css.indexOf('}', css.indexOf(start)));
const lightRule = rule(":root[data-bg='own']:not([data-look], [data-glass='solid']) .c-side {");
const darkRule = rule("[data-theme='dark'][data-bg='own']:not([data-look], [data-glass='solid']) .c-side {");
const [lightQuiet, darkQuiet] = [...read('tokens.css').matchAll(/--photo-side-quiet: rgba\([^)]*, ([\d.]+)\)/g)].map(match => Number(match[1]));

test('quiet words hold 4.5:1 over a black photo in light and a white one in dark', () => {
  const lightPane = over([247, 249, 246], Number(lightRule.match(/--side-floor, (\d+)%/)[1]) / 100, [0, 0, 0]);
  const darkPane = over([35, 35, 37], Number(darkRule.match(/--side-floor: (\d+)%/)[1]) / 100, [255, 255, 255]);
  assert.ok(ratio(over([23, 27, 24], lightQuiet, lightPane), lightPane) >= 4.5);
  assert.ok(ratio(over([255, 255, 255], darkQuiet, darkPane), darkPane) >= 4.5);
});

test('the floor stays glass: the photo still comes through', () => {
  assert.ok(Number(lightRule.match(/--side-floor, (\d+)%/)[1]) <= 70);
  assert.ok(Number(darkRule.match(/--side-floor: (\d+)%/)[1]) <= 80);
});

// The thinned floor counts on a blur and on see-through being wanted: without either the sidebar is solid.
test('with less transparency asked for, or no blur, the sidebar is solid', () => {
  const solid = ":root[data-bg='own']:not([data-look], [data-glass='solid']) .c-side { background: var(--glass-solid) !important;";
  for (const query of ['@media (prefers-reduced-transparency: reduce) {', '@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {']) {
    assert.ok(css.replace(/\n\s*/g, ' ').includes(`${query} ${solid}`), query);
  }
});
