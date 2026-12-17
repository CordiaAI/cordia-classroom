// GL-BTN (docs/GLASS.md 6a): one glass for every button, loaded last; the main action is sea glass with the ink
// label, readable for any accent in light and dark; fields never lose their focus indicator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrast, deriveAccent, accentVariables } from '../lib/accentMath.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const css = readFileSync(join(web, 'styles', 'glass-buttons.css'), 'utf8');
const tokens = readFileSync(join(web, 'styles', 'tokens.css'), 'utf8');
const app = readFileSync(join(web, 'pages', '_app.js'), 'utf8');
const over = (top, a, under) => top.map((v, i) => v * a + under[i] * (1 - a));
const alpha = name => [...tokens.matchAll(new RegExp(`--${name}: rgba\\(var\\(--sea-rgb\\), ([0-9.]+)\\)`, 'g'))].map(m => Number(m[1]));

test('glass-buttons.css loads right after glass.css', () => {
  assert.match(app, /import '\.\.\/styles\/glass\.css';\nimport '\.\.\/styles\/glass-buttons\.css';/);
});

test('sea glass keeps the ink label 4.5:1 for black, white and olive, light and dark, at rest and pressed', () => {
  const [lightBottom, darkBottom] = alpha('sea-bottom');
  const [lightPress, darkPress] = alpha('sea-bottom-press');
  assert.ok(lightBottom && darkBottom && lightPress && darkPress, 'sea tokens in light and dark');
  const lightGlass = over([250, 251, 249], 0.56, [200, 210, 225]); // control glass over the light sky's darkest blue
  const darkGlass = over([52, 56, 62], 0.62, [40, 44, 48]);
  const LIGHT_INK = [23, 27, 24];
  const DARK_INK = [236, 236, 234];
  for (const hex of ['#000000', '#FFFFFF', '#536149', '#F5C518', '#2F5F86']) {
    const v = accentVariables(deriveAccent(hex));
    const light = (v['--ca-btn-rgb'] || v['--ca-l-fill']).split(', ').map(Number);
    const dark = (v['--ca-btn-rgb'] || v['--ca-d-tint']).split(', ').map(Number);
    for (const a of [lightBottom, lightPress]) assert.ok(contrast(LIGHT_INK, over(light, a, lightGlass)) >= 4.5, `${hex} light ${a}`);
    for (const a of [darkBottom, darkPress]) assert.ok(contrast(DARK_INK, over(dark, a, darkGlass)) >= 4.5, `${hex} dark ${a}`);
  }
});

test('red stays red at Solid and under a look; the main action never takes it', () => {
  // At rest, hovered and pressed, above the solid primary's own hover and press (glass.css).
  assert.match(css, /:root:root:root:root:root:is\(\[data-glass='solid'\], \[data-look\]\) :is\(\.confirm-danger, \.delete-confirm, \.asst-delete-confirm\):not\(:disabled\):is\(:hover, :active\) \{\n  background: var\(--olive-glass-sheen\), var\(--error-solid\) !important;/);
  assert.match(css, /:not\(\.confirm-danger, \.delete-confirm, \.asst-delete-confirm\):not\(:disabled\) \{\n  background: var\(--glass-sheen\), var\(--gl-btn-edge\), linear-gradient\(180deg, var\(--sea-top\), var\(--sea-bottom\)\)/);
});

test('no field loses its focus indicator: .c-input and the select swap the ring for a soft glow, with no outline (GL-BORDER)', () => {
  assert.doesNotMatch(css, /outline:\s*none/);
  assert.match(css, /:root :is\(\.c-input, select\.c-select, textarea\.c-input\):focus-visible \{\n  outline: 2px solid transparent !important;\n  border-color: transparent !important;\n  box-shadow: 0 0 16px 1px color-mix\(in srgb, var\(--focus-glow\) 60%, transparent\)/);
});

test('a pressed star and an open menu keep their selected glass', () => {
  assert.match(css, /\.c-icon-btn:not\(\[aria-expanded='true'\], \[aria-pressed='true'\], \.is-on\)/);
});
