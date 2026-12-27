// The student's own photo, desktop and phones: words that sit straight on the background get a frosted pane in both themes, from
// the fill that never thins with the Glass slider, so they hold 4.5:1 over the darkest and the brightest photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const glass = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
const block = glass.slice(glass.indexOf("/* ---------- The student's own photo, desktop and phones"));

test('every bare text on the background is named', () => {
  for (const selector of ['.chat-home-top', '.chat-home-date', '.c-class-picker', '.chat-home-copy-stack', '.chat-home-pill', '.chat-home-note',
    '.guide-title-btn', '.guide-meta', '.c-section-title', '.c-btn--quiet', 'h1.c-title', '.cal-range', '.cal-tools-note', '.c-toggle',
    '.week-hint', '.week-actions > .c-meta', '.settings-links > a', '.c-empty', '.lib-empty-group', '.bd-summary', '.bd-col']) {
    assert.ok(block.includes(selector), `${selector} missing`);
  }
  assert.match(block, /background: var\(--glass-sheen\), var\(--photo-fill\) !important;[^}]*text-shadow: none;/);
});

test('buttons and tab tracks on the background keep their tint and get the same fill under it', () => {
  assert.match(block, /\.main-content \.c-btn:not\([^{]*\{ --glass-control: var\(--photo-fill\); \}/);
  assert.match(block, /\.main-content \.c-seg:not\([^{]*\{ --seg-track: var\(--photo-fill\); \}/);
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

// Every rule in glass.css as selector, body and the @media blocks around it (comments taken out first).
function rules(css) {
  const out = []; const stack = []; let start = 0;
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => ' '.repeat(c.length));
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') { stack.push(text.slice(start, i).trim()); start = i + 1; }
    else if (text[i] === '}') {
      const prelude = stack.pop();
      if (prelude !== undefined && !prelude.startsWith('@')) out.push({ selector: prelude, body: text.slice(start, i), media: [...stack] });
      start = i + 1;
    } else if (text[i] === ';' && !stack.length) start = i + 1;
  }
  return out;
}

// A selector list split at its top-level commas (not those inside :is() or :not()).
function topLevel(list) {
  const parts = []; let depth = 0; let from = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '(') depth += 1;
    else if (list[i] === ')') depth -= 1;
    else if (list[i] === ',' && depth === 0) { parts.push(list.slice(from, i)); from = i + 1; }
  }
  return [...parts, list.slice(from)];
}

test('the own-photo pane rules cover phones too, and none puts a pane inside a card, an empty state or the class pane', () => {
  const panes = rules(glass).filter((r) => r.selector.includes("data-bg='own'") && /--photo-fill/.test(r.body) && /\.main-content|\.chat-home/.test(r.selector));
  assert.ok(panes.length >= 5, `found ${panes.length} pane rules`);
  for (const r of panes) {
    // only the chat's padding and avatar place stay wide-only; no fill, frost or shadow does
    if (r.media.some((m) => m.startsWith('@media (min-width: 768px)'))) assert.fail(`wide screens only: ${r.selector.slice(0, 80)}`);
    for (const part of topLevel(r.selector).filter((p) => p.includes('.main-content') && p.includes(':not('))) {
      for (const skip of ['.c-card *', '.c-glass *', '.card *', '.c-empty *', '.cls-pane *']) assert.ok(part.includes(skip), `${skip} not excluded in ${part.slice(0, 90)}`);
    }
  }
});

// The Clear-and-Clearer controls (the icon buttons, the search field, the Tutor button) and the flashcard's faces.
const clearOnly = ":is([data-glass='clear'], [data-glass='level'], [data-glass='clearer'])";

test('the controls on the photo frost only from Clearer to Clear: Frosted is as it was', () => {
  const all = rules(glass).flatMap((r) => topLevel(r.selector).map((part) => ({ part: part.trim(), body: r.body })));
  const controls = all.filter((r) => /\.c-tutor-bubble|\.c-icon-btn|\.c-search > \.c-input|\.quiz-count|\.fb-label|\.learn-how/.test(r.part) && r.part.includes("data-bg='own'"));
  assert.ok(controls.length >= 6, `found ${controls.length}`);
  for (const r of controls) assert.ok(r.part.includes(clearOnly), `not scoped to the see-through levels: ${r.part.slice(0, 90)}`);
});

test('an icon button takes the photo fill as its control glass, never over the selected one, and not twice', () => {
  const [icon] = rules(glass).filter((r) => r.selector.includes("data-bg='own'") && r.selector.includes('.main-content .c-icon-btn'));
  assert.match(icon.body, /--glass-control: var\(--photo-fill\);/);
  assert.doesNotMatch(icon.body, /!important/);
  for (const pane of ['.practice-toolbar', '.practice-main', '.quiz-card', '.composer']) assert.ok(icon.selector.includes(pane), pane);
});

test('a flashcard face takes the card frost, never white and never a blur (it would break the flip)', () => {
  const faces = rules(glass).filter((r) => r.selector.includes("data-bg='own'") && r.selector.includes('.fc-face'));
  assert.equal(faces.length, 1);
  assert.match(faces[0].body, /^\s*background: var\(--glass-sheen\), linear-gradient\(var\(--card-fill\) 0 0\), var\(--card-solid\) !important;\s*$/);
});
