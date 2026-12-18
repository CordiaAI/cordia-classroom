import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHECK_FRAMES, MIN_PAINTED, drawVerdict, paintedShare, tooManyLosses } from '../lib/drawCheck.mjs';

const frame = (w, h, paint) => {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (paint(x, y)) px[(y * w + x) * 4 + 3] = 255;
  return px;
};

test('a blank (fully transparent) frame has no painted share', () => {
  assert.equal(paintedShare(frame(200, 150, () => false)), 0);
  assert.equal(drawVerdict({ share: 0, attempt: 0 }), 'wait');
  assert.equal(drawVerdict({ share: 0, attempt: CHECK_FRAMES.length - 1 }), 'blank');
});

test('a small framed model still counts as drawn', () => {
  // A 100x100 block in a 400x300 frame: a small model, still far above the blank line.
  const share = paintedShare(frame(400, 300, (x, y) => x > 150 && x < 250 && y > 100 && y < 200));
  assert.ok(share > MIN_PAINTED, `share ${share}`);
  assert.equal(drawVerdict({ share, attempt: 0 }), 'drawn');
});

test('faint stray pixels do not count', () => {
  const px = frame(100, 100, () => false);
  for (let i = 3; i < px.length; i += 4) px[i] = 6; // alpha noise
  assert.equal(paintedShare(px), 0);
});

test('a context lost again and again stops rebuilding', () => {
  let state = { losses: [] };
  state = tooManyLosses(state.losses, 1000); assert.equal(state.giveUp, false);
  state = tooManyLosses(state.losses, 2000); assert.equal(state.giveUp, false);
  state = tooManyLosses(state.losses, 3000); assert.equal(state.giveUp, true);
  // Losses far apart (scrolling a long chat) keep rebuilding.
  assert.equal(tooManyLosses([0, 30000], 60000).giveUp, false);
});

test('Scene3D hides labels until the pixel check passes and has a blank fallback', () => {
  const src = readFileSync(new URL('../components/visuals/Scene3D.js', import.meta.url), 'utf8');
  assert.match(src, /readPixels/);
  assert.match(src, /classList\.add\('is-drawn'\)/);
  assert.match(src, /couldn’t be drawn/);
  const css = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.cv-3d:not\(\.is-drawn\) \.cv-3d-labels \{ opacity: 0; \}/);
});
