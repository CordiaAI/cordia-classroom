// Dark glass over the student's own photo keeps a charcoal floor, so white text on a pane holds 4.5:1
// even when the photo behind it is white (Dim 0, Clear glass).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
const start = css.indexOf("[data-theme='dark'][data-bg='own']:where(:not([data-glass='solid'])) {");
const block = start < 0 ? '' : css.slice(start, css.indexOf('}', start));

const lum = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const over = (rgb, a, bg = 255) => rgb.map((c) => c * a + bg * (1 - a));
const L = ([r, g, b]) => 0.2126 * lum(r) + 0.7152 * lum(g) + 0.0722 * lum(b);
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

test('the dark-over-photo block exists and leaves Solid alone', () => {
  assert.ok(block, 'block missing');
  assert.match(block, /:where\(:not\(\[data-glass='solid'\]\)\)/);
});

for (const token of ['--glass-fill', '--glass-fill-strong', '--surface-card', '--lg-fill-field', '--seg-track']) {
  test(`${token} over a white photo keeps white and muted text at 4.5:1 or more`, () => {
    const m = block.match(new RegExp(`${token}:[^;]*rgba\\((\\d+), (\\d+), (\\d+), ([\\d.]+)\\)\\);`));
    assert.ok(m, `${token} not set in the block`);
    const pane = over([+m[1], +m[2], +m[3]], +m[4]);
    assert.ok(ratio(1, L(pane)) >= 4.5, `${token}: ${ratio(1, L(pane)).toFixed(2)}:1`);
    const muted = pane.map((c) => 255 * 0.78 + c * 0.22);   // --muted at the clear end of dark: white 78%
    assert.ok(ratio(L(muted), L(pane)) >= 4.5, `${token} muted: ${ratio(L(muted), L(pane)).toFixed(2)}:1`);
  });
}

test('the panes mix in --glass-solid so a level near Solid stays solid', () => {
  for (const token of ['--glass-fill', '--glass-fill-strong', '--surface-card', '--lg-fill-field']) {
    assert.match(block, new RegExp(`${token}: color-mix\\(in srgb, var\\(--glass-solid\\) var\\(--gl-solid, 0%\\)`));
  }
});

test('text straight on the photo gets a dark halo in dark theme only', () => {
  assert.match(css, /\[data-theme='dark'\]\[data-bg='own'\] body \{ text-shadow:/);
});

// Desktop: words that sit straight on the photo get the dense dark pane, and phones are left to their own rules.
const glass = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8');

// The body of the @media block that holds the desktop own-photo rules, by brace depth.
function desktopBlock() {
  const rule = glass.indexOf(":root[data-theme='dark'][data-bg='own'] .chat-home.is-chat .chat-home-top");
  const open = glass.lastIndexOf('@media (min-width: 768px) {', rule);
  if (rule < 0 || open < 0) return '';
  for (let i = glass.indexOf('{', open), depth = 0; i < glass.length; i += 1) {
    if (glass[i] === '{') depth += 1;
    else if (glass[i] === '}' && (depth -= 1) === 0) return glass.slice(open, i);
  }
  return '';
}

test('desktop dark over the own photo: every bare text sits on the strong pane, inside min-width 768px', () => {
  const desktop = desktopBlock();
  for (const selector of ['.chat-home-top', '.chat-home-date', '.c-class-picker', '.cordia-tutor-message:is(.ai, .tutor-thinking)', '.chat-home-copy-stack',
    '.chat-home-missing', '.chat-home-pill', '.chat-home-assignment', '.chat-notice', '.chat-home-note', '.library .c-page-head h1.c-title', '.lib-add-class', '.guide-title-btn', '.guide-meta']) {
    assert.ok(desktop.includes(selector), `${selector} missing from the desktop block`);
  }
  assert.match(desktop, /background: var\(--glass-sheen\), var\(--glass-fill-strong\) !important;[^}]*text-shadow: none;/);
});

test('the desktop pane rules are all scoped to dark and the own photo, and nowhere outside the block', () => {
  const desktop = desktopBlock();
  const selectors = desktop.split('\n').filter((line) => line.trim().startsWith(':root'));
  assert.ok(selectors.length > 5);
  for (const line of selectors) assert.match(line.trim(), /^:root\[data-theme='dark'\]\[data-bg='own'\] /);
  assert.doesNotMatch(glass.replace(desktop, ''), /data-bg='own'/);
});
