// "Where you are" on glass (V5 Part A): the current item's accent bar holds 3:1 against the lit fill it sits on, in
// every accent, light and dark, over the worst backdrop (the clear end included), and its label (accent ink) 4.5:1.
// The recipe draws no outline, ring or border for selection (glass.css), and keeps the swatch rings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCENTS } from '../lib/themeSettings.mjs';
import { SURFACES, contrast, over } from '../lib/accentMath.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const css = readFileSync(join(web, 'styles', 'tokens.css'), 'utf8');
const glass = readFileSync(join(web, 'styles', 'glass.css'), 'utf8');
const block = selector => { const s = css.indexOf(`${selector} {`); assert.ok(s >= 0, selector); return css.slice(s, css.indexOf('\n}', s)); };
const token = (text, name) => { const m = text.match(new RegExp(`${name}:\\s*([^;]+);`)); assert.ok(m, name); return m[1].trim(); };
const triple = (text, name) => token(text, name).split(',').map(Number);

// The lit fill: the accent (light) or its pale tint (dark) at a small alpha over a bright (light) or raised (dark) base.
function litFill(mode, accentRgb, tintRgb, under) {
  const text = token(mode === 'light' ? block(':root') : block("[data-theme='dark']"), '--current-fill');
  const m = text.match(/rgba\(var\(--accent(?:-tint)?-rgb\), ([\d.]+)\).*rgba\((\d+), (\d+), (\d+), ([\d.]+)\)\s*$/);
  assert.ok(m, text);
  const base = over([+m[2], +m[3], +m[4]], +m[5], under);
  return over(mode === 'light' ? accentRgb : tintRgb, +m[1], base);
}
function seeds(accent) {
  if (accent === 'olive') return { fill: [83, 97, 73], lInk: [83, 97, 73], dInk: [207, 218, 195], tint: [195, 207, 182], lClear: [75, 89, 65], dClear: [215, 226, 203] };
  const b = block(`:root[data-accent='${accent}']`);
  return { fill: triple(b, '--ca-l-fill'), lInk: triple(b, '--ca-l-ink'), dInk: triple(b, '--ca-d-ink'), tint: triple(b, '--ca-d-tint'), lClear: triple(b, '--ca-l-clear-ink'), dClear: triple(b, '--ca-d-clear-ink') };
}
const low = {};
for (const accent of ACCENTS) {
  test(`${accent}: the current item's bar reads 3:1 and its accent label 4.5:1 on the lit fill, light and dark, any glass level`, () => {
    const s = seeds(accent);
    for (const [mode, under, ink] of [['light', SURFACES.light, s.lInk], ['light', SURFACES.clearLight, s.lClear], ['dark', SURFACES.dark, s.dInk], ['dark', SURFACES.clearDark, s.dClear]]) {
      const fill = litFill(mode, s.fill, s.tint, under);
      const r = contrast(ink, fill);
      low[`${accent} ${mode} ${under.join(',')}`] = r;
      assert.ok(r >= 4.5, `${accent} ${mode} over ${under}: ${r.toFixed(2)}`);
    }
  });
}
test('selection draws no outline, ring or border change; swatches keep their ring; the change fades over --dur', () => {
  const start = glass.indexOf('/* ---------- Where you are, on glass (V5 Part A)');
  const recipe = glass.slice(start, glass.indexOf('/* ----------', start + 10));
  assert.doesNotMatch(recipe.replace(/\/\*[\s\S]*?\*\//g, ''), /outline|border-color|0 0 0 [1-9]px/);
  assert.match(recipe, /transition: opacity var\(--dur\) var\(--ease\)/);
  assert.match(recipe, /prefers-reduced-motion: reduce/);
  assert.match(token(block(':root'), '--dot-ring'), /0 0 0 4px var\(--olive\)/, 'the accent dots keep their gap ring');
  assert.equal(token(block(':root'), '--selected-glass-ring'), '0 0 0 0 rgba(0, 0, 0, 0)');
});
test('the lowest, for the report', t => { t.diagnostic(Object.entries(low).sort((a, b) => a[1] - b[1]).slice(0, 4).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(' | ')); });
