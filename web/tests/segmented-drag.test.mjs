// GL-TABS (Jude, 2026-12-17): the segmented thumb is tinted liquid glass that can be dragged, as in iOS 26.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../components/SegmentedControl.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles/glass-buttons.css', import.meta.url), 'utf8');

test('the thumb drags only from the chosen segment, and only for tabs and radios', () => {
  assert.match(js, /if \(kind === 'group' \|\| !pill/);
  assert.match(js, /target\.matches\(CHOSEN\)/);
});

test('a press that does not move stays a click; a drag chooses the nearest segment and swallows the stray click', () => {
  assert.match(js, /Math\.abs\(dx\) < DRAG_START/);
  assert.match(js, /if \(!moved\) return;/);
  assert.match(js, /nearest\.node\.click\(\);\n    swallowClick\.current = true;/);
});

test('stretch keeps volume, is capped, and rubber-bands past the ends; reduced motion never stretches', () => {
  assert.match(js, /Math\.min\(STRETCH_MAX/);
  assert.match(js, /1 \/ \(1 \+ drag\.stretch \* 0\.6\)/);
  assert.match(js, /x = min - rubberBand\(min - x, BAND\)/);
  assert.match(js, /x = max \+ rubberBand\(x - max, BAND\)/);
  assert.match(js, /reduced\(\) \? 0 :/);
});

test('the thumb is sea glass; follows the pointer with no easing; springs home; still under reduced motion', () => {
  assert.match(css, /:root:root:not\(\[data-look\]\):not\(\[data-glass='solid'\]\) \.c-seg\.c-seg \.c-seg-pill \{\n  background: var\(--glass-sheen\), linear-gradient\(180deg, var\(--sea-top\), var\(--sea-bottom\)\)/);
  assert.match(css, /\.c-seg\.is-ready\.is-dragging \.c-seg-pill \{ transition: none; \}/);
  assert.match(css, /is-settling \.c-seg-pill \{ transition: transform 380ms cubic-bezier\(0\.34, 1\.32, 0\.64, 1\)/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.c-seg\.is-ready:is\(\.is-pressed, \.is-settling\) \.c-seg-pill \{ transition: none; \}/);
});

test('a press released off the control never leaves the thumb stuck', () => {
  assert.match(js, /window\.addEventListener\('pointerup', onWindowUp\)/);
  assert.match(js, /if \(!\(event\.buttons & 1\)\) \{ dropGesture\(\); return; \}/);
  assert.match(js, /useEffect\(\(\) => \(\) => gesture\.current\?\.unlisten\?\.\(\), \[\]\)/);
});

test('release reads the live drag position, a cancelled touch chooses nothing, focus follows the choice', () => {
  assert.match(js, /const x = g\.x \?\? g\.pillX;/);
  assert.match(js, /if \(event\.type === 'pointercancel'\) return;/);
  assert.match(js, /nearest\.node\.focus\(\{ preventScroll: true \}\)/);
});

test('only tabs and radios get the grab cursor, and scrolling strips keep sideways scroll', () => {
  assert.match(css, /\.c-seg\.has-pill:not\(\.is-scroller\) > :is\(button, a\):is\(\[aria-selected='true'\], \[aria-checked='true'\]\) \{ touch-action: pan-y; cursor: grab; \}/);
  assert.doesNotMatch(css, /\.is-active\) \{ touch-action: pan-y/);
});
