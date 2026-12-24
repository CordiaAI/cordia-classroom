// Phones, the student's own photo: words on the photo take the measured frost the wider screens do (styles/glass.css),
// plus what only a phone puts there (styles/phone.css). The photo itself is never washed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { photoFrosts, BUSY } from '../lib/photoFrost.mjs';

const read = (name) => readFileSync(new URL(`../styles/${name}`, import.meta.url), 'utf8');
const [glass, phone, tokens] = ['glass.css', 'phone.css', 'tokens.css'].map(read);
const part = phone.slice(phone.indexOf("/* ---------- The student's own photo: what only a phone"), phone.indexOf('/* ---------- Learn ----------'));
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('the shared pane rules are not behind a minimum width', () => {
  const block = code(glass.slice(glass.indexOf("/* ---------- The student's own photo, desktop and phones"), glass.indexOf('/* ---------- Light, the student')));
  const wide = block.match(/@media \(min-width: 768px\) \{[\s\S]*?\n\}/g) || [];
  assert.equal(wide.length, 1);
  assert.doesNotMatch(wide[0], /background|backdrop-filter|--photo-/);
});

test('phone panes use the measured fill, never a fixed or white one, and nothing washes the photo', () => {
  assert.ok(part.length > 0);
  for (const [, body] of code(part).matchAll(/\{([^{}]*)\}/g)) {
    const background = body.match(/(?:^|;)\s*background: ([^;]*)/)?.[1];
    if (background) assert.match(background, /var\(--photo-fill\)/);
    assert.doesNotMatch(body, /#fff|\bwhite\b|--backdrop-|--wall-/i);
  }
  assert.doesNotMatch(part, /text-decoration/);
  assert.doesNotMatch(code(phone), /data-bg='own'\][^{]*\{[^}]*var\(--glass-fill-strong\)[^}]*\}[\s\S]*chat-home-copy-stack/);
});

test('unmeasured is the busy strength, and without see-through the fills are solid', () => {
  assert.match(tokens, new RegExp(`--photo-frost-light, ${BUSY.light.toFixed(2)}`));
  assert.match(tokens, new RegExp(`--photo-frost-dark, ${BUSY.dark}`));
  assert.match(part, new RegExp(`--photo-frost-card-light, ${BUSY.cardLight}`));
  assert.match(part, new RegExp(`--photo-frost-card-dark, ${BUSY.cardDark}`));
  assert.match(tokens, /prefers-reduced-transparency: reduce\) \{\s*:root:root\[data-bg='own'\] \{ --photo-fill: var\(--glass-solid\)/);
});

// The measured fill over the darkest (light theme) and brightest (dark theme) patch the photo measured.
const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const L = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
const srgb = (l) => 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
const mix = (top, a, under) => top.map((c, i) => c * a + under[i] * (1 - a));
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

test('quiet words on a phone pane hold 4.5:1 for a calm, a middling and a black-to-white photo', () => {
  for (const stats of [{ lf: 0.45, hf: 0.7 }, { lf: 0.1, hf: 0.4 }, { lf: 0, hf: 1 }]) {
    const f = photoFrosts(stats);
    const light = mix([248, 250, 247], f.light, Array(3).fill(srgb(stats.lf)));
    const dark = mix([34, 34, 36], f.dark, Array(3).fill(srgb(stats.hf)));
    assert.ok(ratio(L(mix([23, 27, 24], 0.74, light)), L(light)) >= 4.5, `light ${JSON.stringify(stats)}`);
    assert.ok(ratio(L(mix([255, 255, 255], 0.78, dark)), L(dark)) >= 4.5, `dark ${JSON.stringify(stats)}`);
  }
});

test('the assignment strip and the user message row keep their own-photo pane on phones', () => {
  const glass = code(readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8'));
  assert.match(glass, /\.chat-home :is\([^)]*\.chat-home-assignment[^)]*\)[^{]*\{[^}]*var\(--photo-fill\)/);
  assert.match(code(phone), /data-bg='own'\] \.chat-home-thread \.msg-actions\.is-user \{[^}]*var\(--photo-fill\)/);
  assert.doesNotMatch(code(phone), /(^|\}\s*)\.pc-axis-x/);
});
