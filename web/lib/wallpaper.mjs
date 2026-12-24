// "Your own" background (Roadmap W1): a photo the student uploads in Make it yours, drawn behind the glass.
// Plain JS, no DOM: what a saved wallpaper may look like and the variables it writes on <html>. The photo is drawn
// exactly as it is: Dim at 0 lays nothing over it and doesn't blur it (Jude 2026-12-17); raising Dim adds the
// theme's wash and a little blur together (Jude 2026-12-18). Nothing dims or blurs it automatically.
//
// The photo lives in the private "wallpapers" bucket at <user id>/<random>.webp (pages/api/wallpaper.js); the look
// keeps only its path, where it is centred and the dims. The browser reads it through a short-lived signed link
// that lib/theme.js keeps on the device, never in the account.

import { PHOTO_VARIABLES, isPhotoStats, photoVariables } from './photoFrost.mjs';

export const OWN_BG = 'own';
// What the student may pick (checked again in the browser before anything is read, and on the server).
export const WALLPAPER_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
export const WALLPAPER_MAX_BYTES = 10 * 1024 * 1024; // the file they pick
export const WALLPAPER_MAX_WIDTH = 2560; // stored at most this wide (and 2560 tall), as WebP
// What storage accepts after the browser made it a WebP: the bucket's own limit (20261217120000_wallpapers.sql). The
// photo goes straight to storage, so Vercel's request limit doesn't apply. The browser steps quality down to fit,
// and only shrinks below 2560 px for a photo that still doesn't.
export const WALLPAPER_STORED_MAX_BYTES = 6 * 1024 * 1024;
// Dim at 100: this much of the theme's wash over the photo (white in light, charcoal in dark). It always shows a little.
export const MAX_DIM = 0.85;
// Dim also softens the photo a little, so text over a busy photo stays readable (Jude 2026-12-18): none at 0, this
// much blur at 100. Dim 0 is still the photo exactly as it is, with no wash and no blur.
export const MAX_BLUR_PX = 6;
// Zoom: 1 is "cover" (the whole screen filled, nothing cut that needn't be); at most 3x. Zooming in crops the photo
// around the point kept in view (x, y), which stays where it is on screen.
export const MAX_ZOOM = 3;

const PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg)$/;
export const isWallpaperPath = path => typeof path === 'string' && PATH.test(path);

const clampNumber = (value, min, max, fallback) => {
  const number = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number * 100) / 100)) : fallback;
};

// A saved wallpaper of any shape to a clean one, or null. x and y are the point of the photo kept in view
// (background-position, 0..100); dim is the student's Dim slider (0..100); z is the zoom (1..MAX_ZOOM). A look saved with the automatic dims of
// the first version (al, ad) simply loses them.
export function cleanWallpaper(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !isWallpaperPath(raw.path)) return null;
  const clean = {
    path: raw.path,
    x: clampNumber(raw.x, 0, 100, 50),
    y: clampNumber(raw.y, 0, 100, 50),
    dim: clampNumber(raw.dim, 0, 100, 0),
    z: clampNumber(raw.z, 1, MAX_ZOOM, 1),
  };
  // What the photo measured when it was added (lib/photoFrost.mjs): its darkest and brightest luminance.
  if (isPhotoStats(raw)) Object.assign(clean, { lo: raw.lo, hi: raw.hi });
  return clean;
}

// How much of the wash colour lies over the photo: none at 0, MAX_DIM at 100.
export function washAlpha(dim) {
  return Math.round((Math.min(100, Math.max(0, Number(dim) || 0)) / 100) * MAX_DIM * 1000) / 1000;
}

// How much blur goes with a Dim value, in px: none at 0, MAX_BLUR_PX at 100.
export function wallBlur(dim) {
  return Math.round((Math.min(100, Math.max(0, Number(dim) || 0)) / 100) * MAX_BLUR_PX * 10) / 10;
}

// The runtime variables on <html> for a wallpaper: where it sits, how far it is zoomed and how dimmed it is in each
// theme. The link
// itself (--wall-url) is added by lib/theme.js, which holds it.
export function wallVariables(wallpaper) {
  const clean = cleanWallpaper(wallpaper);
  if (!clean) return {};
  return {
    '--wall-pos': `${clean.x}% ${clean.y}%`,
    '--wall-zoom': String(clean.z),
    '--wall-dim-light': String(washAlpha(clean.dim)),
    '--wall-dim-dark': String(washAlpha(clean.dim)),
    '--wall-filter': wallBlur(clean.dim) ? `blur(${wallBlur(clean.dim)}px)` : 'none',
    ...photoVariables(clean),
  };
}
export const WALL_VARIABLES = ['--wall-url', '--wall-pos', '--wall-zoom', '--wall-dim-light', '--wall-dim-dark', '--wall-filter', ...PHOTO_VARIABLES];

// A signed link as the CSS value the first-paint script accepts (and nothing else): url("https://...") with no
// quote, bracket, backslash or space inside.
export function wallUrlValue(url) {
  return typeof url === 'string' && /^https:\/\/[^\s"'()\\]+$/.test(url) ? `url("${url}")` : null;
}
