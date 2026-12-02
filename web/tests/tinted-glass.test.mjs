// Filled buttons are tinted glass (V5 Part D): the label reads 4.5:1 on its own tinted fill over the worst backdrop
// that can sit behind it, in every accent (the eight, custom ones through lib/accentMath.mjs, Paper & Clay's clay),
// light and dark, at every glass level; destructive buttons too. Read from styles/tokens.css and styles/glass.css.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCENTS } from '../lib/themeSettings.mjs';
import { SURFACES, TINT_SHEEN, contrast, deriveAccent, over, tintAlpha } from '../lib/accentMath.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const css = readFileSync(join(web, 'styles', 'tokens.css'), 'utf8');
const glass = readFileSync(join(web, 'styles', 'glass.css'), 'utf8');
function block(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing ${selector}`);
  return css.slice(start, css.indexOf('\n}', start));
}
const token = (text, name) => { const m = text.match(new RegExp(`${name}:\\s*([^;]+);`)); assert.ok(m, name); return m[1].trim(); };
const triple = (text, name) => token(text, name).split(',').map(Number);
const WHITE = [255, 255, 255];
// The sheen left at the label's top edge is counted in (lib/accentMath.mjs TINT_SHEEN).
const lit = rgb => over(WHITE, TINT_SHEEN, rgb);
const BLACK = [0, 0, 0];
const LIGHT = block(':root');
const DARK = block("[data-theme='dark']");

// What sits under the middle of the button: the wash thinned at the edge plus the shade under the label. The shade is
// solved so the two compose to the full alpha; check that algebra for every thinning the slider gives.
const middle = (a, thin) => { const edge = a - thin; const shade = 1 - (1 - a) / (1 - edge); return 1 - (1 - edge) * (1 - shade); };
test('the shade under the label keeps the middle at the label\'s alpha, at every glass level and when pressed', () => {
  for (const a of [0.67, 0.74, 0.8, 0.86]) for (const thin of [0, 0.06, 0.12, 0.2, 0.28]) for (const deepen of [0, 0.08]) {
    assert.ok(Math.abs(middle(a + deepen, thin) - (a + deepen)) < 1e-9, `${a} ${thin} ${deepen}`);
  }
  assert.match(token(LIGHT, '--tint-glass-thin'), /calc\(0\.12 \* var\(--gl-a, 1\) \+ 0\.16 \* var\(--gl-c, 0\)\)/, 'thins 0.12 at Frosted, 0.28 at Clear, none at Solid');
  assert.match(glass, /--tg-shade: calc\(1 - \(1 - var\(--tg-a\)\) \/ \(1 - var\(--tg-edge\)\)\);/);
});

// Light: the deep accent at its tint alpha, white label, white behind the glass (the worst case) and the darkest
// backdrop (better). Dark: the accent's fill at 0.80 over the lightest dark backdrop, clear end included.
function lightSeeds(accent) {
  if (accent === 'olive') return { deep: [61, 73, 55], a: Number(token(LIGHT, '--tint-glass-a').match(/([\d.]+)\)$/)[1]) };
  if (accent === 'paperclay') { const b = block(":root[data-look='paper-clay']:not([data-accent])"); return { deep: triple(b, '--ca-l-press'), a: Number(token(b, '--ca-l-tint-a')) }; }
  const b = block(`:root[data-accent='${accent}']`);
  return { deep: triple(b, '--ca-l-press'), a: Number(token(b, '--ca-l-tint-a')), fill: triple(b, '--ca-l-fill') };
}
const report = {};
for (const accent of [...ACCENTS, 'paperclay']) {
  test(`${accent}: the white label reads 4.5:1 on its tinted glass over the lightest and darkest backdrop, light and dark`, () => {
    const { deep, a } = lightSeeds(accent);
    assert.equal(a, tintAlpha(deep), `${accent}: the tint alpha is what the maths gives`);
    for (const [name, under] of [['white', WHITE], ['clear-end darkest', SURFACES.clearLight], ['black', BLACK]]) {
      const ratio = contrast(WHITE, lit(over(deep, a, under)));
      report[`${accent} light over ${name}`] = ratio;
      assert.ok(ratio >= 4.5, `${accent} light over ${name}: ${ratio.toFixed(2)}`);
    }
    const fill = accent === 'olive' ? [83, 97, 73] : accent === 'paperclay' ? triple(block(":root[data-look='paper-clay']:not([data-accent])"), '--ca-l-fill') : lightSeeds(accent).fill;
    const darkA = Number(token(DARK, '--tint-glass-a'));
    for (const [name, under] of [['lightest dark pane at Clear', SURFACES.clearDark], ['lightest dark pane', SURFACES.dark], ['black', BLACK]]) {
      const ratio = contrast(WHITE, lit(over(fill, darkA, under)));
      report[`${accent} dark over ${name}`] = ratio;
      assert.ok(ratio >= 4.5, `${accent} dark over ${name}: ${ratio.toFixed(2)}`);
    }
  });
}

test('custom accents, hard colours included, get a tint alpha that holds 4.5:1 with white behind the glass', () => {
  for (const hex of ['#FFFFAA', '#39FF14', '#0A0A0A', '#FAFAFA', '#FFFF00', '#00FFFF', '#FF00FF', '#87CEEB', '#2F5F86']) {
    const d = deriveAccent(hex);
    const a = tintAlpha(d.light.press);
    assert.ok(a > 0 && a <= 1);
    assert.ok(contrast(WHITE, lit(over(d.light.press, a, WHITE))) >= 4.5, `${hex} light`);
    assert.ok(contrast(WHITE, over(d.light.fill, Number(token(DARK, '--tint-glass-a')), SURFACES.clearDark)) >= 4.5, `${hex} dark`);
  }
});

test('destructive buttons: the same glass in red holds 4.5:1, light and dark', () => {
  const lightRed = triple(LIGHT, '--tint-danger-rgb');
  const lightA = Number(token(LIGHT, '--tint-danger-a'));
  assert.ok(contrast(WHITE, lit(over(lightRed, lightA, WHITE))) >= 4.5, 'light over white');
  const darkRed = triple(DARK, '--tint-danger-rgb');
  const darkA = Number(token(DARK, '--tint-danger-a'));
  assert.ok(contrast(WHITE, over(darkRed, darkA, SURFACES.clearDark)) >= 4.5, 'dark over the lightest pane');
  assert.equal(token(LIGHT, '--tint-glass-on'), '#FFFFFF');
});

test('one recipe: every filled control is in it, the solid fills come back at Solid, with a look, without a frost and with reduced transparency', () => {
  for (const name of ['.c-btn--primary', '.composer-send.is-ready', '.cordia-tutor-send', '.guide-job-open', '.voice-retry', '.wk-exam', '.cal-chip.is-exam', '.bd-exam', '.confirm-danger', '.delete-confirm', '.asst-delete-confirm']) {
    assert.ok(glass.includes(name), name);
  }
  assert.match(glass, /:root:not\(\[data-glass='solid'\]\):not\(\[data-look\]\) :is\(\.c-btn--primary/);
  assert.match(glass, /@media \(prefers-reduced-transparency: reduce\) \{\n  :root:root:root:root:root :is\(\.c-btn--primary/);
  assert.match(glass, /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{\n  :root:root:root:root:root :is\(\.c-btn--primary/);
});

test('the lowest label contrast, for the report', t => {
  const low = Object.entries(report).sort((x, y) => x[1] - y[1]).slice(0, 6).map(([k, v]) => `${k} ${v.toFixed(2)}`);
  t.diagnostic(low.join(' | '));
  assert.ok(low.length);
});
