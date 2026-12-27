// How much frost the panes over "Your own" photo need. The photo is measured once on the device (two numbers: how
// dark and how bright the places a word could sit on get, each as the relative luminance of a grey; `lf` and `hf`,
// from a fine, unblurred sample, because many panes over it have no blur of their own) and the frost follows from them, so a
// calm photo shows through and a busy one keeps the full frost. No numbers (not measured, or unmeasurable) means the
// stylesheet's own fallbacks, which are the busy strengths. Plain JS; only measurePhoto needs a browser.

// The strengths for a photo that runs from black to white: the ceiling here and the CSS fallbacks.
export const BUSY = { light: 0.70, dark: 0.84, cardLight: 0.68, cardDark: 0.78, titleLight: 0.70, sideLight: 0.62, sideDark: 0.77 };
const FLOOR = { light: 0.30, dark: 0.45, cardLight: 0.28, cardDark: 0.40, titleLight: 0.20, sideLight: 0.30, sideDark: 0.45 };
// The sidebar's frost at Clear, px: the sidebar's own 10 over a busy photo, down to this where the tint is thinnest.
const SIDE_BLUR = { least: 2, busy: 10 };
// The fills (styles/glass.css) and the words on them (styles/tokens.css): the muted ones, and on cards the coloured ones
// (accent ink and status, the darker --card-* mixes of styles/glass.css), in the default accent. The raw accent and
// status inks on a plain pane are left out: they would take a calm photo to (or past) the busy strength.
const INK = [23, 27, 24];
const PALE = [255, 255, 255];
const opaque = (...colours) => colours.map(colour => [colour, 1]);
const SURFACES = {
  light: { dark: false, fill: [248, 250, 247], words: [[INK, 0.74]] },
  dark: { dark: true, fill: [34, 34, 36], words: [[PALE, 0.78]] },
  cardLight: { dark: false, fill: [250, 251, 249], words: [[INK, 0.84], ...opaque([52, 61, 47], [109, 31, 24], [35, 67, 44], [70, 52, 10])] },
  cardDark: { dark: true, fill: [20, 20, 21], words: [[[240, 240, 238], 0.84], ...opaque([222, 228, 214], [248, 207, 201], [187, 223, 195], [241, 212, 142])] },
  titleLight: { dark: false, fill: [248, 250, 247], words: [[INK, 1]] },
  titleDark: { dark: true, fill: [26, 26, 28], words: [[[240, 240, 238], 1]] }, // no number of its own: the dark heading pane stays charcoal
  // The sidebar (styles/glass-menus.css): --glass-solid under its quiet words and icons, its weakest.
  sideLight: { dark: false, fill: [247, 249, 246], words: [[INK, 0.90]] },
  sideDark: { dark: true, fill: [35, 35, 37], words: [[PALE, 0.86]] },
};
const TARGET = 4.8; // 4.5 with room for the sheen and the blur's unevenness
const LARGE_TARGET = 3.2; // large headings need 3:1
const HALO_REACH = 0.12; // a heading this close to passing bare takes the soft halo, not a box
// A photo this close to black (light) or white (dark) gets today's strength.
const BUSY_REACH = 0.96;
// Dark takes a little more: a tinted button (Study now, + New) lightens the pane under its own word.
const MARGIN = { light: 0.02, dark: 0.05 };

const linear = v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const gray = l => 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const mix = (top, alpha, under) => top.map((c, i) => c * alpha + under[i] * (1 - alpha));

export function isPhotoStats(stats) {
  return Boolean(stats) && [stats.lf, stats.hf].every(v => typeof v === 'number' && v >= 0 && v <= 1) && stats.lf <= stats.hf;
}

// The least fill alpha (0..1) at which every word of the surface reaches `target` over a grey of value g.
function need(surface, g, target) {
  const passes = alpha => {
    const pane = mix(surface.fill, alpha, [g, g, g]);
    return surface.words.every(([color, a]) => contrast(luminance(...mix(color, a, pane)), luminance(...pane)) >= target);
  };
  // Light words need a dark enough pane and dark words a light enough one, so over the wrong side of the word's own
  // value contrast first falls: walk up and take the first alpha from which it passes.
  for (let step = 0; step <= 100; step += 1) if (passes(step / 100)) return step / 100;
  return 1;
}

const round = v => Math.round(v * 100) / 100;

function strength(name, g, target) {
  const surface = SURFACES[name];
  const needed = need(surface, g, target);
  if (needed >= need(surface, surface.dark ? 255 : 0, target) * BUSY_REACH) return BUSY[name];
  return round(Math.min(BUSY[name], Math.max(FLOOR[name], needed + MARGIN[surface.dark ? 'dark' : 'light'])));
}

// { lf, hf } -> the alphas, and for large headings 'bare', 'halo' or 'pane'. null when there are no numbers.
export function photoFrosts(stats) {
  if (!isPhotoStats(stats)) return null;
  const under = { light: gray(stats.lf), dark: gray(stats.hf) };
  const out = {};
  for (const name of ['light', 'dark', 'cardLight', 'cardDark', 'sideLight', 'sideDark']) out[name] = strength(name, under[SURFACES[name].dark ? 'dark' : 'light'], TARGET);
  for (const [name, side] of [['titleLight', 'light'], ['titleDark', 'dark']]) {
    const needed = need(SURFACES[name], under[side], LARGE_TARGET);
    out[`${name}Mode`] = needed === 0 ? 'bare' : needed <= HALO_REACH ? 'halo' : 'pane';
    if (name in BUSY) out[name] = strength(name, under[side], LARGE_TARGET);
  }
  for (const name of ['sideLight', 'sideDark']) {
    const thickness = Math.max(0, (out[name] - FLOOR[name]) / (BUSY[name] - FLOOR[name]));
    out[`${name}Blur`] = Math.round(SIDE_BLUR.least + (SIDE_BLUR.busy - SIDE_BLUR.least) * thickness);
  }
  return out;
}

const OUTPUTS = {
  '--photo-frost-light': 'light', '--photo-frost-dark': 'dark', '--photo-frost-card-light': 'cardLight', '--photo-frost-card-dark': 'cardDark',
  '--photo-frost-title-light': 'titleLight', '--photo-frost-side-light': 'sideLight', '--photo-frost-side-dark': 'sideDark',
  '--photo-blur-side-light': 'sideLightBlur', '--photo-blur-side-dark': 'sideDarkBlur',
};
export const PHOTO_VARIABLES = Object.keys(OUTPUTS);
export const PHOTO_ATTRIBUTES = ['data-titlelight', 'data-titledark'];

export function photoVariables(stats) {
  const f = photoFrosts(stats);
  if (!f) return {};
  return Object.fromEntries(Object.entries(OUTPUTS).map(([variable, name]) => [variable, String(f[name])]));
}

// The heading treatment on <html>: only 'bare' and 'halo' are written; a pane is the default.
export function photoAttributes(stats) {
  const f = photoFrosts(stats);
  const out = {};
  if (f && f.titleLightMode !== 'pane') out['data-titlelight'] = f.titleLightMode;
  if (f && f.titleDarkMode !== 'pane') out['data-titledark'] = f.titleDarkMode;
  return out;
}

// The long side the photo is read at: about one sample per screen pixel on a desktop. Many panes have no blur, so the
// strength has to hold over the photo's own fine detail, not over a blurred copy of it.
export const SAMPLE_SIDE = 1280;
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => linear(v));

// RGBA pixels of the photo -> { lf, hf }: the 1st percentile of the darkest, and the 99th of the brightest, a grey
// standing in for each pixel may be. The pane is blended over the photo in sRGB, where a saturated colour can end up
// darker than the grey of its luminance but never brighter. So `hf` is the luminance itself, and `lf` is that of the
// grey with the pixel's weighted sRGB value (red 255 counts as grey 54, not the 127 of its luminance).
export function statsFromPixels(data) {
  const count = Math.floor(data.length / 4);
  if (!count) return null;
  // A count per thousandth of luminance, not a sort of a million values.
  const low = new Uint32Array(1001);
  const high = new Uint32Array(1001);
  for (let p = 0; p < count; p += 1) {
    const r = data[p * 4];
    const g = data[p * 4 + 1];
    const b = data[p * 4 + 2];
    low[Math.round(LINEAR[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)] * 1000)] += 1;
    high[Math.min(1000, Math.round((0.2126 * LINEAR[r] + 0.7152 * LINEAR[g] + 0.0722 * LINEAR[b]) * 1000))] += 1;
  }
  const at = (bins, q) => {
    const rank = Math.round(q * (count - 1));
    let bin = 0;
    for (let seen = bins[0]; seen <= rank; seen += bins[bin]) bin += 1;
    return bin / 1000;
  };
  return { lf: at(low, 0.01), hf: at(high, 0.99) };
}

// Measures a photo (a Blob) in the browser, shrunk to SAMPLE_SIDE on its long side (never enlarged), halving so every
// pixel counts. The whole photo is read, whatever its crop: what is in view is part of it. null when it can't be read.
export async function measurePhoto(blob) {
  try {
    let source = await createImageBitmap(blob);
    const scale = Math.min(1, SAMPLE_SIDE / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    for (;;) {
      const w = Math.max(width, Math.ceil(source.width / 2));
      const h = Math.max(height, Math.ceil(source.height / 2));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d', { willReadFrequently: w === width });
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, w, h);
      source.close?.();
      source = canvas;
      if (w === width && h === height) return statsFromPixels(context.getImageData(0, 0, w, h).data);
    }
  } catch {
    return null;
  }
}
