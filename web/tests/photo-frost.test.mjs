// The frost over "Your own" photo follows what the photo measured (lib/photoFrost.mjs): a busy one keeps the full
// strength, a calm one takes less, and with no numbers the stylesheet's busy fallbacks stand.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { BUSY, PHOTO_VARIABLES, SAMPLE_SIDE, measurePhoto, photoAttributes, photoFrosts, photoVariables, statsFromPixels } from '../lib/photoFrost.mjs';
import { cleanWallpaper } from '../lib/wallpaper.mjs';
import { applySettings, bootCache, DEFAULT_SETTINGS } from '../lib/themeSettings.mjs';
import { bootScript, lookKeyFor } from '../lib/themeBoot.mjs';

const path = '11111111-2222-4333-8444-555555555555/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
const settings = extra => ({ ...DEFAULT_SETTINGS, bg: 'own', wallpaper: { path, x: 50, y: 50, dim: 0, z: 1, ...extra } });
const busy = { lf: 0, hf: 1 };
const calm = { lf: 0.208, hf: 0.826 }; // the pale sign-in artwork
const grey = { lf: 0.21, hf: 0.23 };

test('a black-and-white busy photo keeps the full strength', () => {
  const f = photoFrosts(busy);
  for (const [name, value] of Object.entries(BUSY)) assert.equal(f[name], value, name);
  assert.equal(f.titleLightMode, 'pane');
  assert.equal(f.titleDarkMode, 'pane');
  assert.deepEqual([f.sideLightBlur, f.sideDarkBlur], [10, 10]);
  assert.deepEqual(photoAttributes(busy), {});
});

test('a calm photo takes clearly less, and a plain mid grey one very little', () => {
  const f = photoFrosts(calm);
  assert.ok(f.light <= 0.45 && f.cardLight <= 0.40, `${f.light} ${f.cardLight}`);
  assert.ok(f.dark < BUSY.dark && f.cardDark < BUSY.cardDark);
  assert.equal(f.titleLightMode, 'bare');
  const g = photoFrosts(grey);
  assert.ok(g.light <= 0.45 && g.dark <= 0.6 && g.cardLight <= 0.40 && g.cardDark <= 0.55, JSON.stringify(g));
});

// What a student would see: the fill at the returned alpha over the photo's own colour, blended in sRGB, with each
// text colour (styles/tokens.css) on it.
const luminance = c => c.map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const over = (top, alpha, under) => top.map((v, i) => v * alpha + under[i] * (1 - alpha));
const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
const INK = [23, 27, 24];
const PALE = [240, 240, 238];
const WORDS = {
  light: [[248, 250, 247], [[INK, 1], [INK, 0.74], [INK, 0.82]]], // ink, muted, muted strong
  cardLight: [[250, 251, 249], [[INK, 1], [INK, 0.84], [[52, 61, 47], 1], [[109, 31, 24], 1], [[35, 67, 44], 1], [[70, 52, 10], 1]]], // ink, card muted, accent and status words
  dark: [[34, 34, 36], [[PALE, 1], [[255, 255, 255], 0.78]]], // ink, muted
  cardDark: [[20, 20, 21], [[PALE, 1], [PALE, 0.84], [[222, 228, 214], 1], [[248, 207, 201], 1], [[187, 223, 195], 1], [[241, 212, 142], 1]]],
  titleLight: [[248, 250, 247], [[INK, 1]]],
  sideLight: [[247, 249, 246], [[INK, 1], [INK, 0.90]]], // ink, quiet words and icons
  sideDark: [[35, 35, 37], [[PALE, 1], [PALE, 0.86]]],
};

const SAMPLES = {
  'black and white': [[0, 0, 0], [255, 255, 255]],
  calm: [[125, 125, 125], [234, 234, 234]],
  'mid grey': [[128, 128, 128]],
  red: [[255, 0, 0]], 'rose red': [[255, 0, 30]], blue: [[0, 0, 255]], yellow: [[255, 255, 0]], green: [[0, 255, 0]],
  magenta: [[255, 0, 255]], cyan: [[0, 255, 255]], 'red and blue': [[255, 0, 0], [0, 0, 255]],
};

test('every word reaches its contrast over calm, grey and saturated photos', () => {
  for (const [sample, colours] of Object.entries(SAMPLES)) {
    const f = photoFrosts(statsFromPixels(Uint8ClampedArray.from(colours.flatMap(c => [...c, 255]))));
    for (const [surface, [fill, words]] of Object.entries(WORDS)) {
      const least = surface.startsWith('title') ? 3 : 4.5;
      for (const colour of colours) {
        const pane = over(fill, f[surface], colour);
        for (const [text, alpha] of words) {
          const got = ratio(over(text, alpha, pane), pane);
          assert.ok(got >= least, `${sample} ${surface} ${text}@${alpha} on ${colour}: ${got.toFixed(2)} at ${f[surface]}`);
        }
      }
    }
  }
});

test('the sidebar thins its tint and frost over a calm photo', () => {
  const f = photoFrosts(calm);
  assert.ok(f.sideLight <= 0.35 && f.sideLightBlur <= 4, `${f.sideLight} ${f.sideLightBlur}`);
  assert.ok(f.sideDark < BUSY.sideDark && f.sideDarkBlur < 10, `${f.sideDark} ${f.sideDarkBlur}`);
});

test('no numbers, no variables', () => {
  for (const bad of [null, {}, { lf: 0.5 }, { lf: 0.9, hf: 0.1 }, { lf: -1, hf: 2 }, { lf: '0', hf: 1 }, { lo: 0.2, hi: 0.8 }]) {
    assert.equal(photoFrosts(bad), null);
    assert.deepEqual(photoVariables(bad), {});
    assert.deepEqual(photoAttributes(bad), {});
  }
});

test('the percentiles ignore a stray pixel', () => {
  const data = new Uint8ClampedArray(4 * 1000).fill(128);
  data.set([0, 0, 0, 255], 0);
  data.set([255, 255, 255, 255], 4);
  const s = statsFromPixels(data);
  assert.ok(s.lf > 0.2 && s.hf < 0.23, JSON.stringify(s));
});

test('the numbers are kept with the wallpaper, and this device\'s own stand in for a photo without them', () => {
  assert.deepEqual([cleanWallpaper({ path, ...calm }).lf, cleanWallpaper({ path }).lf], [calm.lf, undefined]);
  for (const cache of [bootCache(settings(calm)), bootCache(settings(), null, calm)]) {
    assert.equal(cache.v['--photo-frost-light'], String(photoFrosts(calm).light));
    assert.equal(cache.a['data-titlelight'], 'bare');
  }
  assert.equal(bootCache(settings()).v['--photo-frost-light'], undefined);
  assert.equal(bootCache({ ...settings(calm), bg: 'clouds' }).v['--photo-frost-light'], undefined);
});

function element() {
  const attributes = {}; const style = {};
  return { attributes, style, root: { setAttribute: (k, v) => { attributes[k] = v; }, getAttribute: k => attributes[k], removeAttribute: k => { delete attributes[k]; },
    style: { setProperty: (k, v) => { style[k] = v; }, removeProperty: k => { delete style[k]; } } } };
}

test('switching away from the photo takes the numbers and the heading mark off', () => {
  const el = element();
  applySettings(settings(calm), { root: el.root });
  assert.equal(el.attributes['data-titlelight'], 'bare');
  applySettings({ ...settings(calm), bg: 'clouds' }, { root: el.root });
  assert.equal(el.attributes['data-titlelight'], undefined);
  for (const name of PHOTO_VARIABLES) assert.equal(el.style[name], undefined);
});

function boot(cache) {
  const el = element();
  const store = { userId: 'u', authToken: 't', [lookKeyFor('u')]: JSON.stringify(cache) };
  const keys = Object.keys(store);
  vm.runInNewContext(bootScript(), {
    document: { documentElement: el.root, head: { appendChild() {} }, createElement: () => ({}) },
    location: { pathname: '/home' }, window: {},
    localStorage: { getItem: k => store[k] ?? null, key: i => keys[i] ?? null, length: keys.length },
  });
  return el;
}

test('first paint applies the saved numbers, and only plain numbers', () => {
  const cache = bootCache(settings(calm));
  const el = boot(cache);
  for (const name of PHOTO_VARIABLES) assert.equal(el.style[name], cache.v[name], name);
  assert.equal(el.attributes['data-titlelight'], 'bare');
  const bad = boot({ ...cache, v: { '--photo-frost-light': '0.5); x', '--photo-frost-dark': '7', '--photo-frost-other': '0.5', '--photo-blur-side-light': '11', '--photo-blur-side-dark': '3px' } });
  assert.deepEqual(bad.style, {});
});

test('the stylesheet reads each number with the busy strength behind it', () => {
  const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  for (const [name, fallback] of [['light', BUSY.light], ['dark', BUSY.dark], ['title-light', BUSY.titleLight]]) {
    assert.ok(css.includes(`var(--photo-frost-${name}, ${fallback.toFixed(2)})`), name);
  }
});

test('the sidebar falls back to its own strengths, and a dark heading pane is the live charcoal', () => {
  const read = file => readFileSync(new URL(`../styles/${file}`, import.meta.url), 'utf8');
  const menus = read('glass-menus.css');
  for (const [name, fallback] of [['light', BUSY.sideLight], ['dark', BUSY.sideDark]]) {
    assert.ok(menus.includes(`--side-floor: calc(var(--photo-frost-side-${name}, ${fallback}) * 100%)`), name);
    assert.ok(menus.includes(`var(--photo-blur-side-${name}, 10) * 1px`), name);
  }
  assert.ok(read('tokens.css').includes('--photo-title-fill: var(--glass-fill-strong);'));
  assert.match(read('glass.css'), /\[data-theme='dark'\] \.chat-home \.chat-home-copy-stack \{ --photo-fill: var\(--glass-fill-strong\); \}/);
});

// Many panes have no blur, so the photo is read finely and unblurred: a fine pattern must not average away to grey.
test('the photo is read at about a screen pixel per sample, with no blur', async t => {
  const sizes = [];
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.document; });
  globalThis.createImageBitmap = async () => ({ width: 2560, height: 1600, close() {} });
  globalThis.document = { createElement: () => {
    const canvas = { getContext: () => ({
      set filter(value) { assert.fail(`no filter: ${value}`); },
      drawImage: () => sizes.push([canvas.width, canvas.height]),
      getImageData: (x, y, w, h) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 8 < 4 ? 0 : 255)) }),
    }) };
    return canvas;
  } };
  assert.deepEqual(await measurePhoto({}), { lf: 0, hf: 1 });
  assert.ok(SAMPLE_SIDE >= 1280);
  assert.deepEqual(sizes.at(-1), [SAMPLE_SIDE, SAMPLE_SIDE * 1600 / 2560]);
});

test('with no blur or with less transparency asked for, every photo pane is solid and no heading goes bare', () => {
  const tokens = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  const glass = readFileSync(new URL('../styles/glass.css', import.meta.url), 'utf8');
  const defined = tokens.indexOf('--photo-title-fill: color-mix');
  for (const query of ['@media (prefers-reduced-transparency: reduce) {', '@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {']) {
    const block = `${query}\n  :root:root[data-bg='own'] { --photo-fill: var(--glass-solid); --photo-title-fill: var(--glass-solid); --photo-bare: var(--glass-sheen), var(--glass-solid);`;
    const at = tokens.indexOf(block);
    assert.ok(at > defined, `${query} after the thinned values`);
    assert.ok(tokens.slice(at, at + 400).includes('--photo-halo: none; }'), query);
  }
  assert.ok(glass.includes('background: var(--photo-bare, none) !important'));
  assert.equal(glass.split('text-shadow: var(--photo-halo, ').length - 1, 2);
});
