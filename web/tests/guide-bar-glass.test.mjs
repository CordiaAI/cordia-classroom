// GUIDE-BAR (Jude, 2026-12-17): the guide's highlight bar and its items are liquid-glass pills; the lead is sea glass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const js = readFileSync(new URL('../components/HighlightMenu.js', import.meta.url), 'utf8');

test('the bar and its items are pills', () => {
  assert.match(js, /border-color: var\(--glass-rim-border\); border-radius: var\(--r-pill\);/);
  assert.match(js, /\.hl-item \{[^}]*border-radius: var\(--r-pill\);/);
});

test('hover is clear glass, never the grey lift box', () => {
  assert.match(js, /\.hl-item:hover \{ background: var\(--glass-sheen\), var\(--glass-control\); box-shadow: var\(--glass-control-shadow\); \}/);
  assert.doesNotMatch(js, /lift-pane/);
});

test('the lead action is sea glass with the ink label, not olive', () => {
  assert.match(js, /\.hl-item\.is-lead \{ background: var\(--glass-sheen\), var\(--gl-btn-edge\), linear-gradient\(180deg, var\(--sea-top\), var\(--sea-bottom\)\)[^}]*color: var\(--ink\);/);
  assert.doesNotMatch(js, /is-lead[^\n]*var\(--olive\)/);
});
