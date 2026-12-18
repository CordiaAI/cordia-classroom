// DRAW-GLASS (Jude, 2026-12-17): the practice drawing toolbar and its palette are liquid glass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../styles/system.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../components/PracticeWorkspace.js', import.meta.url), 'utf8');

test('the bar, Tidy and every tool and symbol key are round glass', () => {
  assert.match(css, /\.practice-stage\.is-floating \.practice-tools, \.practice-stage\.is-floating \.practice-tidy \{ border-radius: var\(--r-pill\); \}/);
  assert.match(css, /\.practice-symbols, \.practice-drawbar, \.practice-toolbar\) \.c-icon-btn \{ border-radius: var\(--r-pill\) !important; \}/);
});

test('swatches are glass beads with a glass ring when chosen, not a heavy outline', () => {
  assert.match(css, /\.practice-page \.practice-swatch \{\n  border: 0; background: var\(--glass-sheen\), var\(--swatch\);/);
  assert.match(css, /\.practice-swatch\.is-active \{ box-shadow: 0 0 0 3px var\(--glass-control-raised\)/);
  assert.doesNotMatch(js, /practice-swatch\.is-active\) \{ border-color/);
});

test('the size slider is a glass groove and bead; the popover is frosted glass, never solid white', () => {
  assert.match(css, /input\[type='range'\]::-webkit-slider-thumb \{[^}]*background: var\(--glass-sheen\), var\(--glass-control-raised\)/);
  assert.match(css, /\.practice-stage\.is-floating \.practice-more-pop \{\n  left: 0; bottom: calc\(100% \+ 26px\);[^}]*background: var\(--glass-sheen\), var\(--lg-grain\), var\(--glass-fill-strong\);[^}]*backdrop-filter: var\(--glass-blur\);/);
  assert.doesNotMatch(css, /\.practice-more-pop \{[^}]*lg-fill-menu/);
});

test('the tray frosts the board, not just the bar: the bar is not a backdrop root', () => {
  const sys = readFileSync(new URL('../styles/system.css', import.meta.url), 'utf8');
  assert.match(sys, /\.practice-stage\.is-floating \.practice-tools \{\n  position: relative; z-index: 0;\n  background: none; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none;\n\}/);
  assert.match(sys, /\.practice-stage\.is-floating \.practice-tools::before \{[^}]*backdrop-filter: var\(--glass-blur\)/);
  assert.match(sys, /\.practice-page \.practice-swatch:not\(:disabled\):active \{ transform: none; \} \}/);
});
