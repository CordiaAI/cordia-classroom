// The Glass slider (V5 Parts B and C): how a slider position maps to what is saved and back, that the saved shape
// keeps every old choice exactly, that the boot script paints a level before first paint, that tokens.css's one
// --glass-level formula lands on each named place's own values, and that every text colour still reads 4.5:1 on a
// pane at the clear end of the slider over every built-in background, light and dark.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GLASS_PAGE, GLASS_STEP, GLASS_STOPS, cleanGlassValue, glassAttribute, glassKeyStep, glassPosition, glassValueAt, glassValueText,
  glassVariables, segments,
} from '../lib/glassLevel.mjs';
import { DEFAULT_SETTINGS, applySettings, attributesFor, bootCache, validateSettings } from '../lib/themeSettings.mjs';
import { pickGlassLevel, shownGlass, shownGlassLevel } from '../lib/makeItYours.mjs';
import { LOOK_KEY, bootScript } from '../lib/themeBoot.mjs';
import { SURFACES, contrast, over, parseHex } from '../lib/accentMath.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const css = readFileSync(join(web, 'styles', 'tokens.css'), 'utf8');

// ---------- The slider's mapping ----------

test('the named places sit at 0, 50, 75 and 100, and the old saved values land on them exactly', () => {
  assert.deepEqual(GLASS_STOPS, { solid: 0, frosted: 50, clearer: 75, clear: 100 });
  for (const [name, level] of Object.entries(GLASS_STOPS)) assert.equal(glassPosition(name), level, name);
  assert.equal(glassPosition('auto'), 50, "'auto' is Frosted");
  assert.equal(glassPosition('auto', true), 0, "'auto' is Solid when the device asks for less transparency");
  assert.equal(glassPosition(undefined), 50);
  assert.equal(glassPosition(62), 62);
  for (const old of ['auto', 'frosted', 'clearer', 'solid']) assert.equal(validateSettings({ glass: old }).glass, old, `${old} is kept as saved`);
});

test('a slider position saves a name on a named place, the number anywhere else, and auto for the device default', () => {
  assert.equal(glassValueAt(50), 'auto');
  assert.equal(glassValueAt(0), 'solid');
  assert.equal(glassValueAt(0, true), 'auto');
  assert.equal(glassValueAt(50, true), 'frosted');
  assert.equal(glassValueAt(75), 'clearer');
  assert.equal(glassValueAt(100), 'clear');
  assert.equal(glassValueAt(62), 62);
  assert.equal(glassValueAt(61.6), 62, 'whole numbers');
  assert.equal(glassValueAt(140), 'clear', 'clamped');
  assert.equal(glassValueAt('x'), 'auto');
  assert.equal(cleanGlassValue(75), 'clearer', 'a number on a named place is saved by its name');
  assert.equal(cleanGlassValue('liquid'), null);
  assert.equal(cleanGlassValue(NaN), null);
  assert.equal(validateSettings({ glass: 33 }).glass, 33);
  assert.equal(validateSettings({ glass: -4 }).glass, 'solid');
  assert.equal(validateSettings({ glass: 'liquid' }).glass, 'auto');
  assert.equal(validateSettings({ glass: 33, look: 'paper-clay' }).glass, 'solid', 'a look is always Solid');
});

test('what a screen reader hears is the nearest named place', () => {
  assert.deepEqual([0, 10, 30, 50, 62, 63, 75, 87, 88, 100].map(glassValueText),
    ['Solid', 'Solid', 'Frosted', 'Frosted', 'Frosted', 'Clearer', 'Clearer', 'Clearer', 'Clear', 'Clear']);
});

test('the keyboard: arrows step 5, Page Up and Page Down 25, Home and End the ends, never past them', () => {
  assert.equal(GLASS_STEP, 5); assert.equal(GLASS_PAGE, 25);
  assert.equal(glassKeyStep('ArrowRight', 50), 55);
  assert.equal(glassKeyStep('ArrowUp', 50), 55);
  assert.equal(glassKeyStep('ArrowLeft', 50), 45);
  assert.equal(glassKeyStep('PageUp', 50), 75);
  assert.equal(glassKeyStep('PageDown', 10), 0);
  assert.equal(glassKeyStep('End', 3), 100);
  assert.equal(glassKeyStep('Home', 97), 0);
  assert.equal(glassKeyStep('ArrowRight', 100), 100);
  assert.equal(glassKeyStep('Enter', 50), null);
});

test('the sheet shows where the saved glass sits, and moving the slider saves through the same rules', () => {
  assert.equal(shownGlassLevel(DEFAULT_SETTINGS), 50);
  assert.equal(shownGlassLevel(DEFAULT_SETTINGS, true), 0);
  assert.equal(shownGlassLevel({ glass: 62 }), 62);
  assert.equal(shownGlass({ glass: 62 }), null, 'between named places');
  assert.equal(shownGlass({ glass: 'clear' }), 'clear');
  assert.equal(shownGlassLevel({ look: 'paper-clay', accent: 'paperclay', glass: 'clear' }), 0);
  assert.equal(pickGlassLevel(DEFAULT_SETTINGS, 88).glass, 88);
  assert.equal(pickGlassLevel(DEFAULT_SETTINGS, 50).glass, 'auto');
  assert.equal(pickGlassLevel({ look: 'paper-clay', accent: 'paperclay' }, 100).glass, 'solid', 'a look keeps Solid');
  // Saved on the account as part of the look, and read back the same.
  const saved = JSON.parse(JSON.stringify(pickGlassLevel(DEFAULT_SETTINGS, 88)));
  assert.equal(validateSettings(saved).glass, 88);
});

test('<html>: a named place keeps its own attribute; a level writes data-glass="level" and --glass-level', () => {
  assert.equal(glassAttribute('auto'), null);
  assert.equal(glassAttribute('clearer'), 'clearer');
  assert.equal(glassAttribute('clear'), 'clear');
  assert.equal(glassAttribute(62), 'level');
  assert.deepEqual(glassVariables(62), { '--glass-level': '0.62' });
  assert.deepEqual(glassVariables('clear'), {});
  assert.equal(attributesFor({ glass: 62 })['data-glass'], 'level');
  assert.deepEqual(bootCache({ glass: 62 }).v, { '--glass-level': '0.62' });
  const style = new Map(); const attributes = new Map();
  const root = { getAttribute: n => (attributes.has(n) ? attributes.get(n) : null), setAttribute: (n, v) => attributes.set(n, String(v)), removeAttribute: n => attributes.delete(n), style: { setProperty: (n, v) => style.set(n, v), removeProperty: n => style.delete(n) } };
  applySettings({ glass: 62 }, { root });
  assert.equal(attributes.get('data-glass'), 'level');
  assert.equal(style.get('--glass-level'), '0.62');
  applySettings({ glass: 'clearer' }, { root });
  assert.equal(attributes.get('data-glass'), 'clearer');
  assert.equal(style.has('--glass-level'), false, 'moving onto a named place clears the variable');
});

test('the boot script paints a saved level before first paint, and only the glass variable besides the accent seeds', () => {
  const attributes = new Map(); const style = new Map();
  const root = { setAttribute: (n, v) => attributes.set(n, String(v)), getAttribute: n => attributes.get(n) ?? null, style: { setProperty: (n, v) => style.set(n, v) } };
  const cache = { ...bootCache({ glass: 88, appearance: 'light' }), v: { '--glass-level': '0.88', '--evil': 'x' } };
  const store = { userId: 'me', authToken: 't', [`${LOOK_KEY}:me`]: JSON.stringify(cache) };
  const sandbox = {
    document: { documentElement: root, head: { appendChild() {} }, createElement: () => ({}) },
    location: { pathname: '/library' },
    localStorage: { getItem: k => (k in store ? store[k] : null), get length() { return Object.keys(store).length; }, key: i => Object.keys(store)[i] ?? null },
    window: {}, matchMedia: () => ({ matches: false }),
  };
  vm.runInNewContext(bootScript([]), sandbox);
  assert.equal(attributes.get('data-glass'), 'level');
  assert.equal(style.get('--glass-level'), '0.88');
  assert.equal(style.has('--evil'), false);
});

// ---------- The formula in tokens.css lands on each named place ----------

function block(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing ${selector}`);
  return css.slice(start, css.indexOf('\n}', start));
}
function token(text, name) {
  const match = text.match(new RegExp(`${name}:\\s*([^;]+);`));
  assert.ok(match, `missing ${name}`);
  return match[1].trim();
}
const LEVEL = { light: block(":root:is([data-glass='level'], [data-glass='clear'])"), dark: block("[data-theme='dark']:is([data-glass='level'], [data-glass='clear'])") };
const PRESET = {
  light: { frosted: block(':root'), clearer: block(":root[data-glass='clearer']") },
  dark: { frosted: block("[data-theme='dark']"), clearer: block("[data-theme='dark'][data-glass='clearer']") },
};
// "rgba(r, g, b, calc(base - x * var(--gl-b) - y * var(--gl-c)))" inside a token: the alpha at a level.
function formulaAlpha(text, level) {
  const m = text.match(/rgba\((\d+), (\d+), (\d+), calc\(([\d.]+) - ([\d.]+) \* var\(--gl-b\) - ([\d.]+) \* var\(--gl-c\)\)\)/);
  assert.ok(m, text);
  const { b, c } = segments(level);
  return { rgb: [m[1], m[2], m[3]].map(Number), alpha: Number(m[4]) - Number(m[5]) * b - Number(m[6]) * c };
}
const presetAlpha = text => { const m = text.match(/rgba\((\d+), (\d+), (\d+), ([\d.]+)\)\s*$/); assert.ok(m, text); return { rgb: [m[1], m[2], m[3]].map(Number), alpha: Number(m[4]) }; };

for (const mode of ['light', 'dark']) {
  test(`${mode}: the --glass-level formula gives Frosted's and Clearer's own fills at 0.5 and 0.75`, () => {
    for (const name of ['--glass-fill', '--glass-fill-strong', '--surface-card', '--lg-fill-field', '--glass-control']) {
      for (const [place, level] of [['frosted', 0.5], ['clearer', 0.75]]) {
        const want = presetAlpha(token(PRESET[mode][place], name));
        const got = formulaAlpha(token(LEVEL[mode], name), level);
        assert.deepEqual(got.rgb, want.rgb, `${mode} ${name} ${place} colour`);
        assert.ok(Math.abs(got.alpha - want.alpha) < 1e-9, `${mode} ${name} at ${place}: ${got.alpha} not ${want.alpha}`);
      }
    }
    // The frost: 36px at Frosted, 28px at Clearer, 2px at Clear.
    const blur = level => { const { a, b, c } = { ...segments(level), a: Math.min(1, level * 2) }; return 36 * a - 8 * b - 26 * c; };
    assert.match(token(LEVEL[mode], '--glass-blur'), /blur\(calc\(36px \* var\(--gl-a\) - 8px \* var\(--gl-b\) - 26px \* var\(--gl-c\)\)\)/);
    assert.deepEqual([blur(0), blur(0.5), blur(0.75), blur(1)], [0, 36, 28, 2]);
  });
}

// ---------- Legibility at the clear end ----------

// The backdrops, as tests/accent-contrast.test.mjs reads them (darkest per background in light, lightest in dark).
const over3 = (top, alpha, under) => over(top, alpha, under);
const BACKDROPS = {
  light: { clouds: over3([181, 201, 224], 0.92, parseHex('#EDF2F4')), dusk: parseHex('#C9C3DA'), meadow: parseHex('#D6E3DA'), paper: parseHex('#F3F1EA') },
  dark: { clouds: over3([255, 254, 246], 0.18, parseHex('#2B3327')), dusk: over3(parseHex('#F1E3D3'), 0.22, parseHex('#33293A')), meadow: over3(parseHex('#EDF1EA'), 0.20, parseHex('#2A3A2B')), paper: parseHex('#1E1D1A') },
};
const mix = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t); // color-mix in srgb: t of the second colour
const hexIn = (text, i) => parseHex(text.match(/#[0-9A-F]{6}/gi)[i]);
function textColours(mode, c) {
  const L = LEVEL[mode];
  const ink = mode === 'light' ? [23, 27, 24] : [236, 236, 234];
  const mutedM = token(L, '--muted').match(/rgba\((\d+), (\d+), (\d+), calc\(([\d.]+) \+ ([\d.]+) \* var\(--gl-t\)\)\)/);
  const muted = { rgb: mutedM.slice(1, 4).map(Number), alpha: Number(mutedM[4]) + Number(mutedM[5]) * c };
  const olive = token(L, '--olive-ink').match(/(\d+), (\d+), (\d+)\)\)/g).map(s => s.match(/\d+/g).map(Number));
  const out = { ink, muted, accent: mix(olive[0], olive[1], c) };
  for (const name of ['--error', '--success', '--warning']) {
    if (!new RegExp(`${name}:`).test(L)) continue;
    const t = token(L, name);
    out[name.slice(2)] = mix(hexIn(t, 0), hexIn(t, 1), c);
  }
  return out;
}
const results = {};
// What Clearer already falls short on (before V5, unchanged by it): written down, not hidden.
const clearerShort = {};
const KNOWN_CLEARER = { 'light success dusk': 4.45, 'dark success clouds': 4.36, 'dark success dusk': 4.37, 'dark error meadow': 4.36, 'dark success meadow': 4.15, 'dark warning meadow': 4.41 };
for (const mode of ['light', 'dark']) {
  test(`${mode}: every text colour reads 4.5:1 on a pane from Clearer to Clear, over every background`, () => {
    for (let level = 0.75; level <= 1.0001; level += 0.05) {
      const { c } = segments(level);
      const t = Math.min(1, c * 3); // the text colours move over the first third of the last segment (--gl-t)
      const fill = formulaAlpha(token(LEVEL[mode], '--glass-fill'), level);
      const colours = textColours(mode, t);
      for (const [bg, under] of Object.entries(BACKDROPS[mode])) {
        let surface = over(fill.rgb, fill.alpha, under);
        if (mode === 'dark') surface = over([255, 255, 255], 0.07, surface); // the top sheen
        for (const [name, colour] of Object.entries(colours)) {
          const rgb = colour.rgb ? over(colour.rgb, colour.alpha, surface) : colour;
          const ratio = contrast(rgb, surface);
          const key = `${mode} ${name} ${bg}`;
          results[key] = Math.min(results[key] ?? 99, ratio);
          // Clearer itself (0.75) is a named place kept exactly as it was; past it, everything holds 4.5:1.
          if (level > 0.7501) assert.ok(ratio >= 4.5, `${mode} ${name} on ${bg} at level ${level.toFixed(2)}: ${ratio.toFixed(2)}`);
          else if (ratio < 4.5) clearerShort[key] = Number(ratio.toFixed(2));
        }
      }
    }
  });
}
test('the clear-end surfaces in lib/accentMath.mjs are the worst pane the formula gives', () => {
  const light = Object.values(BACKDROPS.light).map(under => { const f = formulaAlpha(token(LEVEL.light, '--glass-fill'), 1); return over(f.rgb, f.alpha, under); });
  const dark = Object.values(BACKDROPS.dark).map(under => { const f = formulaAlpha(token(LEVEL.dark, '--glass-fill'), 1); return over([255, 255, 255], 0.07, over(f.rgb, f.alpha, under)); });
  for (const s of light) assert.ok(contrast([0, 0, 0], s) >= contrast([0, 0, 0], SURFACES.clearLight) - 0.01, 'light');
  for (const s of dark) assert.ok(contrast([255, 255, 255], s) >= contrast([255, 255, 255], SURFACES.clearDark) - 0.01, 'dark');
});
test('Clearer (a named place, unchanged) falls short only where it did before V5', () => {
  assert.deepEqual(Object.keys(clearerShort).sort(), Object.keys(KNOWN_CLEARER).sort());
  for (const [key, ratio] of Object.entries(clearerShort)) assert.ok(key in KNOWN_CLEARER && Math.abs(KNOWN_CLEARER[key] - ratio) <= 0.011, `${key} ${ratio}`);
});
test('the lowest ratios at the clear end, for the report', t => {
  const low = Object.entries(results).sort((a, b) => a[1] - b[1]).slice(0, 8).map(([k, v]) => `${k} ${v.toFixed(2)}`);
  t.diagnostic(low.join(' | '));
  assert.ok(low.length > 0);
});
