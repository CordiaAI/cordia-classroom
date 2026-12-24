// Desktop, the student's own photo: words that sit straight on the background get a frosted pane in both themes, from
// the fill that never thins with the Glass slider, so they hold 4.5:1 over the darkest and the brightest photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const glass = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
const block = glass.slice(glass.indexOf("/* ---------- Desktop, the student's own photo"));

test('every bare text on the background is named, inside min-width 768px', () => {
  assert.match(block, /@media \(min-width: 768px\) \{/);
  for (const selector of ['.chat-home-top', '.chat-home-date', '.c-class-picker', '.chat-home-copy-stack', '.chat-home-pill', '.chat-home-note',
    '.guide-title-btn', '.guide-meta', '.c-section-title', '.c-btn--quiet', 'h1.c-title', '.cal-range', '.cal-tools-note', '.c-toggle',
    '.week-hint', '.week-actions > .c-meta', '.settings-links > a', '.c-empty', '.lib-empty-group', '.bd-summary', '.bd-col']) {
    assert.ok(block.includes(selector), `${selector} missing`);
  }
  assert.match(block, /background: var\(--glass-sheen\), var\(--overlay-fill\) !important;[^}]*text-shadow: none;/);
});

test('buttons and tab tracks on the background keep their tint and get the same fill under it', () => {
  assert.match(block, /\.main-content \.c-btn:not\([^{]*\{ --glass-control: var\(--overlay-fill\); \}/);
  assert.match(block, /\.main-content \.c-seg:not\([^{]*\{ --seg-track: var\(--overlay-fill\); \}/);
});

test('words inside a card, sheet or menu are left alone, and a light crisis reply keeps its denser pane', () => {
  assert.ok(block.includes(':not(.c-card *, .c-glass *, .c-sheet *, .c-menu *, .create-split-grid *, .card *, .c-empty *, .cls-pane, .cls-pane *)'));
  assert.match(block, /:not\(\[data-theme='dark'\]\) \.chat-home-thread [^\n]*:not\(\[data-crisis\], \.is-crisis\)/);
});

// The fill over a black photo (light, ink words) and a white one (dark, white words).
const lum = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const L = ([r, g, b]) => 0.2126 * lum(r) + 0.7152 * lum(g) + 0.0722 * lum(b);
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const mix = (fg, a, bg) => fg.map((c, i) => c * a + bg[i] * (1 - a));
const fills = [...tokens.matchAll(/--overlay-fill: color-mix\(in srgb, var\(--glass-solid\) var\(--gl-solid, 0%\), rgba\((\d+), (\d+), (\d+), ([\d.]+)\)\);/g)]
  .map((m) => ({ rgb: [+m[1], +m[2], +m[3]], a: +m[4] }));

test('the fill holds muted words at 4.5:1, light over black and dark over white', () => {
  assert.equal(fills.length, 2);
  const [light, dark] = fills;
  const lightPane = mix(light.rgb, light.a, [0, 0, 0]);
  const darkPane = mix(dark.rgb, dark.a, [255, 255, 255]);
  const lightMuted = mix([23, 27, 24], 0.74, lightPane); // --muted over the own photo, light
  const darkMuted = mix([255, 255, 255], 0.78, darkPane);
  assert.ok(ratio(L(lightMuted), L(lightPane)) >= 4.5, `light ${ratio(L(lightMuted), L(lightPane)).toFixed(2)}`);
  assert.ok(ratio(L(darkMuted), L(darkPane)) >= 4.5, `dark ${ratio(L(darkMuted), L(darkPane)).toFixed(2)}`);
});

// The block that holds these rules, by brace depth: every own-photo pane rule stays on desktop, so phones keep their own.
function desktopBlock() {
  const open = glass.indexOf('@media (min-width: 768px) {', glass.indexOf("/* ---------- Desktop, the student's own photo"));
  for (let i = glass.indexOf('{', open), depth = 0; i < glass.length; i += 1) {
    if (glass[i] === '{') depth += 1;
    else if (glass[i] === '}' && (depth -= 1) === 0) return [open, i];
  }
  return [-1, -1];
}

test('the pane rules live only inside the desktop block, and no pane sits inside another', () => {
  const [open, close] = desktopBlock();
  assert.ok(open > 0 && close > open);
  for (const name of ['.chat-home-copy-stack', '.chat-home-note', '.cal-range', '.week-hint', '.bd-summary', '.lib-empty-group']) {
    for (let at = glass.indexOf(name); at >= 0; at = glass.indexOf(name, at + 1)) {
      const line = glass.slice(glass.lastIndexOf('\n', at), glass.indexOf('\n', at));
      if (line.includes("data-bg='own'") && line.includes('--overlay-fill')) assert.ok(at > open && at < close, `${name} pane outside the desktop block`);
    }
  }
  const inner = glass.slice(open, close);
  for (const line of inner.split('\n').filter((l) => l.includes('.main-content') && l.includes('.c-empty') && l.includes('--overlay-fill'))) {
    assert.ok(line.includes('.c-empty *') && line.includes('.cls-pane *'), 'an empty state or the class pane would hold a second pane');
  }
});
