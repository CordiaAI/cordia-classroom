// "Match my photo" in Make it yours: the accent colours a person would name when they look at their own background
// photo. Everything happens on this device: the photo is read from the link the page already draws it with (or from
// the file as it is added) and only the picked accent is saved, like any custom colour. Plain JS on RGBA pixels;
// only photoKeeper and wallpaperColors need a browser.
import { PALE_LUMINANCE, deriveAccent, fromOklch, luminance, toHex, toOklch } from './accentMath.mjs';
import { onStudentReset } from './browserStore.mjs';

export const PHOTO_COLORS = 3;

const DEG = Math.PI / 180;
// Near-black, near-white and muddy pixels don't count as a colour of the photo (OKLCH lightness and chroma).
const LIGHTNESS = [0.24, 0.96];
const COLORFUL = 0.045;
const VIVID = 0.16; // chroma past this counts no more: a neon sign is not worth ten times a blue sky
// Less colour than this (area, dull colours counting for less), and it reads as a grey photo.
const GREY_SHARE = 0.0055;
// In a grey photo, a small bright thing (red lips, a street sign) this big is still worth offering.
const SPOT = { chroma: 0.11, share: 0.0015 };
// Two picks are different colours when their hues are this far apart; a second colour also has to matter this much
// next to the first.
const HUE_GAP = 32;
const RUNNER_UP = 0.035;
const BIN = 5; // degrees of hue per histogram bin
const BINS = 360 / BIN;
const SMOOTH = [0.06, 0.12, 0.20, 0.24, 0.20, 0.12, 0.06];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

const SKIN = 0.25;
// Skin, sand and bare wood share a dull orange. In most photos it is not the colour people name, so it counts for
// less than its area; a photo that is only that still gets it, since nothing else competes.
const isSkin = (L, C, hue) => hue > 25 && hue < 80 && C < 0.125 && L > 0.35;
// Shaded grass and earth: the dark yellows nobody would call yellow.
const isMud = (L, C, hue) => hue >= 80 && hue < 118 && L < 0.62;

// How much one pixel counts: clear colours more than dull ones, tinted whites and tinted blacks hardly at all.
function weigh({ L, C, hue }) {
  const vivid = (Math.min(C, VIVID) / VIVID) ** 1.5;
  const lit = clamp((L - 0.2) / 0.15, 0, 1) * clamp((0.98 - L) / 0.12, 0, 1);
  return vivid * lit * (isSkin(L, C, hue) ? SKIN : isMud(L, C, hue) ? 0.5 : 1);
}

// A light photo colour stays itself (Cordia's light accents keep the picked colour, with a dark label). A bright
// yellow, light orange or coral is lifted to that, because darkened it turns brown. Anything else is taken to where Cordia
// would draw it, so the choice shown is the colour the student gets. (A red orange is left out: lifted, it turns pink.)
const LIFTS = hue => (hue > 15 && hue < 36) || (hue > 54 && hue < 118);
function readable({ L, C, hue }) {
  const h = hue * DEG;
  let color = { L, C, h };
  if (LIFTS(hue) && C > 0.1 && L > 0.66) {
    while (color.L < 0.95 && luminance(fromOklch(color)) < PALE_LUMINANCE + 0.02) color = { ...color, L: color.L + 0.01 };
  }
  const rgb = fromOklch(color);
  if (luminance(rgb) >= PALE_LUMINANCE) return toHex(rgb);
  return toHex(deriveAccent(toHex(rgb)).light.fill);
}

// The middle value (or any share `q` of the way) of [value, weight] pairs, by weight.
function weightedAt(pairs, q) {
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((sum, [, w]) => sum + w, 0);
  let seen = 0;
  for (const [value, w] of sorted) { seen += w; if (seen >= total * q) return value; }
  return sorted.length ? sorted[sorted.length - 1][0] : 0;
}

// One colour for a group of pixels that share a hue: its clearer half, so shade and haze don't dull it.
function speakFor(pixels) {
  const clear = weightedAt(pixels.map(p => [p.C, p.w]), 0.45);
  const half = pixels.filter(p => p.C >= clear);
  let x = 0;
  let y = 0;
  for (const p of half) { x += p.w * Math.cos(p.hue * DEG); y += p.w * Math.sin(p.hue * DEG); }
  return {
    L: weightedAt(half.map(p => [p.L, p.w]), 0.5),
    C: clamp(weightedAt(half.map(p => [p.C, p.w]), 0.5), 0.06, 0.2),
    hue: (Math.atan2(y, x) / DEG + 360) % 360,
  };
}

// A photo with no colour to speak of: a graphite, a deeper and a lighter grey, with the faint cast the photo has.
function greys(all) {
  let a = 0;
  let b = 0;
  for (const p of all) { a += p.C * Math.cos(p.hue * DEG); b += p.C * Math.sin(p.hue * DEG); }
  const C = clamp(Math.hypot(a, b) / Math.max(1, all.length), 0, 0.025);
  const hue = (Math.atan2(b, a) / DEG + 360) % 360;
  return [0.45, 0.3, 0.87].map(L => readable({ L, C, hue }));
}

// A deeper or lighter shade of a colour. A deep yellow is mud, so its deep shade is nearly a charcoal.
function shade({ C, hue }, L) {
  const keep = L > 0.8 ? 0.6 : L < 0.4 && hue > 75 && hue < 118 ? 0.25 : 0.9;
  return { L, C: C * keep, hue };
}

// RGBA pixels -> up to PHOTO_COLORS '#RRGGBB' accents, the best one first; [] when there is nothing to read.
export function photoColors(data) {
  const all = [];
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const { L, C, h } = toOklch([data[i], data[i + 1], data[i + 2]]);
    all.push({ L, C, hue: (h / DEG + 360) % 360 });
  }
  if (!all.length) return [];
  const colorful = all.filter(p => p.C >= COLORFUL && p.L > LIGHTNESS[0] && p.L < LIGHTNESS[1]);
  for (const p of colorful) p.w = weigh(p);
  // Skin counts double here (still for less than a clear colour): a brown photo is not a grey one.
  if (colorful.reduce((sum, p) => sum + p.w * (isSkin(p.L, p.C, p.hue) ? 2 : 1), 0) / all.length < GREY_SHARE) {
    const [grey, deep, light] = greys(all);
    const spot = colorful.filter(p => p.C >= SPOT.chroma && p.w > 0);
    return [grey, spot.length / all.length >= SPOT.share ? readable(speakFor(spot)) : deep, light];
  }

  // How much each hue stands out.
  const bins = new Array(BINS).fill(0);
  for (const p of colorful) bins[Math.floor(p.hue / BIN) % BINS] += p.w;
  const smooth = bins.map((_, i) => SMOOTH.reduce((sum, share, k) => sum + share * bins[(i + k - 3 + BINS) % BINS], 0));

  // Take the strongest hue, set aside everything near it, and look again.
  const found = [];
  let left = colorful;
  const taken = [];
  for (let round = 0; round < 8 && found.length < PHOTO_COLORS; round += 1) {
    let top = -1;
    for (let i = 0; i < BINS; i += 1) {
      const hue = (i + 0.5) * BIN;
      if (taken.every(t => hueGap(t, hue) > HUE_GAP) && (top < 0 || smooth[i] > smooth[top])) top = i;
    }
    if (top < 0 || !smooth[top]) break;
    const center = (top + 0.5) * BIN;
    taken.push(center);
    const near = left.filter(p => hueGap(p.hue, center) <= HUE_GAP / 2);
    if (!near.length) continue;
    const score = near.reduce((sum, p) => sum + p.w, 0);
    if (found.length && score < found[0].score * RUNNER_UP) break;
    left = left.filter(p => hueGap(p.hue, center) > HUE_GAP / 2);
    found.push({ ...speakFor(near), score });
  }

  const out = [];
  const add = color => { const hex = readable(color); if (!out.some(other => tooClose(other, hex))) out.push(hex); };
  found.forEach(add);
  // One-colour photos: its own deeper and lighter shades fill the row.
  const best = found[0];
  for (const L of [0.34, 0.86, 0.6]) if (out.length < PHOTO_COLORS) add(shade(best, L));
  return out.slice(0, PHOTO_COLORS);
}

// Would two choices look like the same dot?
function tooClose(a, b) {
  const [x, y] = [a, b].map(hex => toOklch([1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))));
  return Math.hypot(x.L - y.L, x.C * Math.cos(x.h) - y.C * Math.cos(y.h), x.C * Math.sin(x.h) - y.C * Math.sin(y.h)) < 0.07;
}

// What a screen reader calls a choice.
const HUES = [[18, 'pink'], [40, 'red'], [78, 'orange'], [112, 'yellow'], [165, 'green'], [215, 'teal'], [285, 'blue'], [325, 'purple'], [361, 'pink']];
export function colorName(hex) {
  const { L, C, h } = toOklch([1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
  const hue = (h / DEG + 360) % 360;
  const tone = L < 0.42 ? 'Dark ' : L > 0.78 ? 'Light ' : '';
  let name = 'grey';
  if (C >= 0.03) {
    name = HUES.find(([to]) => hue < to)[1];
    if (hue >= 28 && hue < 112 && L < 0.6 && (C < 0.13 || hue > 55)) name = 'brown';
  }
  return tone ? tone + name : name[0].toUpperCase() + name.slice(1);
}

// The part of the photo that is on screen however it is cropped: Zoom keeps 1/z of it around the point in view.
export function shownPart({ x = 50, y = 50, z = 1 } = {}, width, height) {
  const w = width / z;
  const h = height / z;
  return { left: (width - w) * (x / 100), top: (height - h) * (y / 100), width: w, height: h };
}

const KEEP_SIDE = 640; // the copy kept in memory
const READ_TIMEOUT_MS = 20000;
const READ_SIDE = 220; // what the colours are read from

function draw(source, part, side) {
  const scale = Math.min(1, side / Math.max(part.width, part.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(part.width * scale));
  canvas.height = Math.max(1, Math.round(part.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, part.left, part.top, part.width, part.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// The last photo read, small, in memory only: asking again, or after a new crop, downloads nothing.
let held = null; // { path, canvas }
let resets = 0;
onStudentReset(() => { held = null; resets += 1; });

// Asked for before the photo is sent or downloaded: what it returns keeps the photo, unless the student has signed out since.
export function photoKeeper() {
  const from = resets;
  return async (path, blob) => {
    const bitmap = await createImageBitmap(blob);
    try {
      if (from !== resets) throw new Error('signed out');
      held = { path, canvas: draw(bitmap, { left: 0, top: 0, width: bitmap.width, height: bitmap.height }, KEEP_SIDE) };
    } finally {
      bitmap.close?.();
    }
  };
}

// The accents for a saved wallpaper, from what is in view. `url` is the signed link the page draws it with; the photo
// is only ever downloaded, never sent. Throws when it can't be read.
export async function wallpaperColors(wallpaper, url) {
  if (held?.path !== wallpaper.path) {
    if (!url) throw new Error('no link');
    const keepPhoto = photoKeeper();
    // no-store: the copy the page drew as a background was fetched without CORS and can't be read back.
    const response = await fetch(url, { mode: 'cors', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout?.(READ_TIMEOUT_MS) });
    if (!response.ok) throw new Error('not found');
    await keepPhoto(wallpaper.path, await response.blob());
  }
  const { canvas } = held;
  const small = draw(canvas, shownPart(wallpaper, canvas.width, canvas.height), READ_SIDE);
  const colors = photoColors(small.getContext('2d').getImageData(0, 0, small.width, small.height).data);
  if (!colors.length) throw new Error('empty');
  return colors;
}
