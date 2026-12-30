// "Match my photo" (lib/photoColors.mjs): which accents a photo gives, on made-up photos, and that every one of them
// reads. The browser half (reading the photo, applying, Undo, tabs) is tests/qa/match-photo-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PHOTO_COLORS, colorName, photoColors, shownPart, wallpaperColors } from '../lib/photoColors.mjs';
import { resetStudentMemory } from '../lib/browserStore.mjs';
import { SURFACES, contrast, deriveAccent, parseHex, toOklch } from '../lib/accentMath.mjs';
import { validateSettings } from '../lib/themeSettings.mjs';

// [[r, g, b], share] parts -> RGBA pixels, each a little uneven like a real photo.
function photo(...parts) {
  const out = [];
  for (const [[r, g, b], share] of parts) {
    for (let i = 0; i < Math.round(share * 4000); i += 1) {
      const n = ((i * 7919) % 13) - 6;
      out.push(...[r, g, b].map(v => Math.min(255, Math.max(0, v + n))), 255);
    }
  }
  return Uint8ClampedArray.from(out);
}
const hue = hex => { const { h } = toOklch(parseHex(hex)); return (h * 180 / Math.PI + 360) % 360; };
const chroma = hex => toOklch(parseHex(hex)).C;
const between = (value, from, to, message) => assert.ok(value > from && value < to, `${message}: ${value}`);

const PHOTOS = {
  sea: photo([[30, 110, 200], 0.5], [[235, 240, 245], 0.3], [[120, 110, 100], 0.2]),
  sunset: photo([[250, 160, 60], 0.35], [[40, 25, 30], 0.5], [[200, 80, 90], 0.15]),
  forest: photo([[40, 100, 45], 0.6], [[15, 20, 15], 0.4]),
  snow: photo([[245, 247, 250], 0.8], [[90, 92, 95], 0.2]),
  night: photo([[6, 6, 8], 0.97], [[60, 60, 62], 0.03]),
  mono: photo([[128, 128, 128], 1]),
  yellow: photo([[250, 205, 5], 1]),
  portrait: photo([[205, 160, 135], 0.55], [[60, 45, 40], 0.25], [[35, 90, 160], 0.2]),
  poppy: photo([[120, 120, 120], 0.996], [[215, 30, 35], 0.004]),
  jelly: photo([[10, 70, 190], 0.75], [[235, 120, 20], 0.25]),
};

test('every photo gives distinct colours that are saved as they are and pass contrast in light and dark', () => {
  for (const [name, data] of Object.entries(PHOTOS)) {
    const colors = photoColors(data);
    assert.equal(colors.length, PHOTO_COLORS, name);
    assert.equal(new Set(colors).size, colors.length, name);
    for (const hex of colors) {
      assert.equal(validateSettings({ accent: 'custom', customAccent: hex }).customAccent, hex, `${name} ${hex} is saved as picked`);
      const { light, dark } = deriveAccent(hex);
      assert.ok(contrast(light.on, light.fill) >= 4.5 && contrast(light.ink, SURFACES.light) >= 4.5, `${name} ${hex} light`);
      assert.ok(contrast(dark.on, dark.fill) >= 4.5 && contrast(dark.ink, SURFACES.dark) >= 4.5, `${name} ${hex} dark`);
    }
  }
});

test('the first colour is the one people would name', () => {
  between(hue(photoColors(PHOTOS.sea)[0]), 235, 275, 'the sea is blue');
  between(hue(photoColors(PHOTOS.sunset)[0]), 40, 85, 'a sunset is orange');
  between(hue(photoColors(PHOTOS.forest)[0]), 130, 160, 'a forest is green');
  between(hue(photoColors(PHOTOS.portrait)[0]), 235, 275, 'the shirt, not the skin');
});

test('the second colour is another colour of the photo when there is one', () => {
  const [first, second] = photoColors(PHOTOS.jelly);
  between(hue(first), 240, 280, 'blue water');
  between(hue(second), 35, 75, 'orange jellyfish');
});

test('a yellow stays yellow: lifted, not darkened to mud', () => {
  const [first] = photoColors(PHOTOS.yellow);
  assert.ok(toOklch(parseHex(first)).L > 0.8 && chroma(first) > 0.12, first);
});

test('near-white, near-black and grey photos give greys, and a small bright thing in one is offered second', () => {
  for (const name of ['snow', 'night', 'mono']) for (const hex of photoColors(PHOTOS[name])) assert.ok(chroma(hex) < 0.03, `${name} ${hex}`);
  const [first, second] = photoColors(PHOTOS.poppy);
  assert.ok(chroma(first) < 0.03, first);
  assert.ok(chroma(second) > 0.1 && (hue(second) < 45 || hue(second) > 345), second);
});

test('nothing to read gives nothing', () => {
  assert.deepEqual(photoColors(new Uint8ClampedArray(0)), []);
  assert.deepEqual(photoColors(Uint8ClampedArray.from([255, 0, 0, 0])), []);
});

test('only what is in view counts: Zoom keeps its share of the photo around the point in view', () => {
  assert.deepEqual(shownPart({ x: 50, y: 50, z: 1 }, 600, 400), { left: 0, top: 0, width: 600, height: 400 });
  assert.deepEqual(shownPart({ x: 100, y: 0, z: 2 }, 600, 400), { left: 300, top: 0, width: 300, height: 200 });
});

test('choices have names', () => {
  assert.equal(colorName('#1E6EC8'), 'Blue');
  assert.equal(colorName('#555555'), 'Grey');
  assert.equal(colorName('#8A5A2B'), 'Brown');
  assert.equal(colorName('#1A6C27'), 'Green');
});

test('the photo is only downloaded: nothing in the module sends one', async () => {
  const source = await readFile(new URL('../lib/photoColors.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /method:|toBlob|toDataURL|body:/);
  assert.equal([...source.matchAll(/fetch\(/g)].length, 1);
});

test('a photo still downloading at sign-out is not kept', async () => {
  const before = { fetch: globalThis.fetch, createImageBitmap: globalThis.createImageBitmap, document: globalThis.document };
  let answer;
  globalThis.fetch = () => new Promise(resolve => { answer = () => resolve({ ok: true, blob: async () => ({}) }); });
  globalThis.createImageBitmap = async () => ({ width: 2, height: 2 });
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => ({ data: [30, 100, 200, 255] }) }) }) };
  try {
    const reading = wallpaperColors({ path: 'u/a.webp' }, 'https://photo.test');
    resetStudentMemory();
    answer();
    await assert.rejects(reading, /signed out/);
    await assert.rejects(wallpaperColors({ path: 'u/a.webp' }, null), /no link/);
  } finally {
    Object.assign(globalThis, before);
  }
});
