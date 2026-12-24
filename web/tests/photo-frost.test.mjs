// The frost over "Your own" photo follows what the photo measured (lib/photoFrost.mjs): a busy one keeps the full
// strength, a calm one takes less, and with no numbers the stylesheet's busy fallbacks stand.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { BUSY, PHOTO_VARIABLES, photoAttributes, photoFrosts, photoVariables, statsFromPixels } from '../lib/photoFrost.mjs';
import { cleanWallpaper } from '../lib/wallpaper.mjs';
import { applySettings, bootCache, DEFAULT_SETTINGS } from '../lib/themeSettings.mjs';
import { bootScript, lookKeyFor } from '../lib/themeBoot.mjs';

const path = '11111111-2222-4333-8444-555555555555/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
const settings = extra => ({ ...DEFAULT_SETTINGS, bg: 'own', wallpaper: { path, x: 50, y: 50, dim: 0, z: 1, ...extra } });
const busy = { lo: 0, hi: 1 };
const calm = { lo: 0.208, hi: 0.826 }; // the pale sign-in artwork
const grey = { lo: 0.21, hi: 0.23 };

test('a black-and-white busy photo keeps the full strength', () => {
  const f = photoFrosts(busy);
  for (const [name, value] of Object.entries(BUSY)) assert.equal(f[name], value, name);
  assert.equal(f.titleLightMode, 'pane');
  assert.equal(f.titleDarkMode, 'pane');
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

test('no numbers, no variables', () => {
  for (const bad of [null, {}, { lo: 0.5 }, { lo: 0.9, hi: 0.1 }, { lo: -1, hi: 2 }, { lo: '0', hi: 1 }]) {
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
  assert.ok(s.lo > 0.2 && s.hi < 0.23, JSON.stringify(s));
});

test('the numbers are kept with the wallpaper, and this device\'s own stand in for a photo without them', () => {
  assert.deepEqual([cleanWallpaper({ path, ...calm }).lo, cleanWallpaper({ path }).lo], [calm.lo, undefined]);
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
  const bad = boot({ ...cache, v: { '--photo-frost-light': '0.5); x', '--photo-frost-dark': '7', '--photo-frost-other': '0.5' } });
  assert.deepEqual(bad.style, {});
});

test('the stylesheet reads each number with the busy strength behind it', () => {
  const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  for (const [name, fallback] of [['light', BUSY.light], ['dark', BUSY.dark], ['title-light', BUSY.titleLight], ['title-dark', BUSY.titleDark]]) {
    assert.ok(css.includes(`var(--photo-frost-${name}, ${fallback.toFixed(2)})`), name);
  }
});
