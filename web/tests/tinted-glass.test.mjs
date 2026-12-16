// Filled buttons are tinted glass (V5 Part D): the label reads 4.5:1 on its own tinted fill over the worst backdrop
// that can sit behind it, in every accent (the eight, custom ones through lib/accentMath.mjs, Paper & Clay's clay),
// light and dark, at every glass level; destructive buttons too. Read from styles/tokens.css and styles/glass.css.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCENTS } from '../lib/themeSettings.mjs';
import { SURFACES, TINT_SHEEN, accentVariables, contrast, deriveAccent, isDeep, isPale, over, tintAlpha } from '../lib/accentMath.mjs';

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
  assert.match(token(LIGHT, '--tint-glass-thin'), /calc\(\(0\.12 \* var\(--gl-a, 1\) \+ 0\.16 \* var\(--gl-c, 0\)\) \* var\(--ca-btn-thin, 1\)\)/, 'thins 0.12 at Frosted, 0.28 at Clear, none at Solid');
  assert.match(glass, /--tg-shade: calc\(1 - \(1 - var\(--tg-a\)\) \/ \(1 - var\(--tg-edge\)\)\);/);
});

// Light: the deep accent at its tint alpha, white label, white behind the glass (the worst case) and the darkest
// backdrop (better). Dark: the accent's fill at 0.80 over the lightest dark backdrop, clear end included.
function lightSeeds(accent) {
  if (accent === 'olive') return { deep: [61, 73, 55], a: Number(token(LIGHT, '--tint-glass-a').match(/([\d.]+)\)+$/)[1]) };
  if (accent === 'paperclay') { const b = block(":root[data-look='paper-clay']:not([data-accent])"); return { deep: triple(b, '--ca-l-press'), a: Number(token(b, '--ca-l-tint-a')) }; }
  const b = block(`:root[data-accent='${accent}']`);
  return { deep: triple(b, '--ca-l-press'), a: Number(token(b, '--ca-l-tint-a')), fill: triple(b, '--ca-l-fill') };
}
// The dark tint alpha is the fallback in var(--ca-d-btn-a, 0.80) (the light-accent alpha replaces it only for such an accent).
const darkTintA = () => Number(token(DARK, '--tint-glass-a').match(/([\d.]+)\)+$/)[1]);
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
    const darkA = darkTintA();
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
    assert.ok(contrast(WHITE, over(d.light.fill, darkTintA(), SURFACES.clearDark)) >= 4.5, `${hex} dark`);
  }
});

test('destructive buttons: the same glass in red holds 4.5:1, light and dark', () => {
  const lightRed = triple(LIGHT, '--tint-danger-rgb');
  const lightA = Number(token(LIGHT, '--tint-danger-a'));
  assert.ok(contrast(WHITE, lit(over(lightRed, lightA, WHITE))) >= 4.5, 'light over white');
  const darkRed = triple(DARK, '--tint-danger-rgb');
  const darkA = Number(token(DARK, '--tint-danger-a'));
  assert.ok(contrast(WHITE, over(darkRed, darkA, SURFACES.clearDark)) >= 4.5, 'dark over the lightest pane');
  assert.equal(token(LIGHT, '--tint-glass-on'), 'rgb(var(--ca-btn-on, 255, 255, 255))');
  assert.equal(token(LIGHT, '--tint-danger-on'), '#FFFFFF');
  assert.match(glass, /--tint-glass-rgb: var\(--tint-danger-rgb\);[^}]*--tint-glass-on: var\(--tint-danger-on\);/, 'destructive keeps its white label under a light accent');
});

// A light custom accent (white, cream, pastel, bright yellow) is glass of the colour picked with the dark label, not a
// darkened grey with a white one. The label reads 4.5:1 with black behind the glass, the worst case in either theme,
// and with white behind it; pressed too.
test('light custom accents: filled buttons are glass of the pick with the dark label, 4.5:1 over black and white', () => {
  const DARK_LABEL = [18, 22, 15];
  assert.match(token(LIGHT, '--tint-glass-rgb'), /^var\(--ca-btn-rgb, var\(--accent-deep-rgb\)\)$/);
  assert.match(token(DARK, '--tint-glass-rgb'), /^var\(--ca-btn-rgb, var\(--accent-rgb\)\)$/);
  for (const hex of ['#FFFFFF', '#FAFAFA', '#FFFFAA', '#FFFF00', '#00FFFF', '#39FF14', '#F5C518', '#FFC0CB', '#C8E6C9', '#87CEEB']) {
    const d = deriveAccent(hex);
    assert.ok(isPale(d.pick), `${hex} counts as light`);
    const v = accentVariables(d);
    assert.equal(v['--ca-btn-rgb'], d.pick.join(', '), `${hex} keeps the colour picked`);
    assert.equal(v['--ca-btn-on'], DARK_LABEL.join(', '));
    assert.equal(v['--ca-btn-thin'], '0', `${hex} glass stays even`);
    const press = v['--ca-btn-press'].split(', ').map(Number);
    for (const key of ['--ca-l-btn-a', '--ca-d-btn-a']) {
      const a = Number(v[key]);
      for (const rgb of [d.pick, press]) for (const under of [BLACK, WHITE]) {
        const ratio = contrast(DARK_LABEL, lit(over(rgb, a, under)));
        assert.ok(ratio >= 4.5, `${hex} ${key} over ${under}: ${ratio.toFixed(2)}`);
      }
    }
  }
  for (const hex of ['#2F5F86', '#FF00FF', '#E07A1F', '#865122', '#3A3A3A']) {
    const v = accentVariables(deriveAccent(hex));
    assert.equal(v['--ca-btn-rgb'], undefined, `${hex} keeps the usual tint with the white label`);
  }
});

// A very dark custom accent (black, charcoal, near-black navy) would come out mid grey as the usual tint, which only
// has to be dense enough for the white label. Its filled buttons are a dense, even glass of the pick instead, with the
// white label, reading 4.5:1 whatever is behind the glass; pressed too (lighter, since nothing is darker than black).
test('very dark custom accents: filled buttons are dense glass of the pick with the white label, 4.5:1 over black and white', () => {
  for (const hex of ['#000000', '#0A0A0A', '#111111', '#222222', '#2F2F2F', '#1A1F3A', '#0B1D12']) {
    const d = deriveAccent(hex);
    assert.ok(isDeep(d.pick), `${hex} counts as very dark`);
    const v = accentVariables(d);
    assert.equal(v['--ca-btn-rgb'], d.pick.join(', '), `${hex} keeps the colour picked`);
    assert.equal(v['--ca-btn-on'], WHITE.join(', '));
    assert.equal(v['--ca-btn-thin'], '0', `${hex} glass stays even`);
    const press = v['--ca-btn-press'].split(', ').map(Number);
    for (const key of ['--ca-l-btn-a', '--ca-d-btn-a']) {
      const a = Number(v[key]);
      assert.ok(a >= 0.85, `${hex} ${key} is dense enough to read as the pick: ${a}`);
      for (const rgb of [d.pick, press]) for (const under of [BLACK, WHITE]) {
        const ratio = contrast(WHITE, lit(over(rgb, a, under)));
        assert.ok(ratio >= 4.5, `${hex} ${key} over ${under}: ${ratio.toFixed(2)}`);
      }
    }
  }
  // Black over the light sky is near-black, not the old mid grey.
  const v = accentVariables(deriveAccent('#000000'));
  const shown = over([0, 0, 0], Number(v['--ca-l-btn-a']), WHITE);
  assert.ok(shown[0] <= 40, `black reads black: ${shown}`);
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
