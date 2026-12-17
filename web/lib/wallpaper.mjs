// "Your own" background (Roadmap W1): a photo the student uploads in Make it yours, drawn behind the glass.
// Plain JS, no DOM: what a saved wallpaper may look like and the variables it writes on <html>. The photo is drawn
// exactly as it is: Dim at 0 lays nothing over it (Jude 2026-12-17); the glass panes carry the text.
//
// The photo lives in the private "wallpapers" bucket at <user id>/<random>.webp (pages/api/wallpaper.js); the look
// keeps only its path, where it is centred and the dims. The browser reads it through a short-lived signed link
// that lib/theme.js keeps on the device, never in the account.

export const OWN_BG = 'own';
// What the student may pick (checked again in the browser before anything is read, and on the server).
export const WALLPAPER_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
export const WALLPAPER_MAX_BYTES = 10 * 1024 * 1024; // the file they pick
export const WALLPAPER_MAX_WIDTH = 2560; // stored at most this wide (and 2560 tall), as WebP
// What the server accepts after the browser shrank it: 3 MB is about 4 MB as base64, under Vercel's 4.5 MB request
// limit (a larger body is refused before the route runs). The browser steps quality and size down to fit.
export const WALLPAPER_STORED_MAX_BYTES = 3 * 1024 * 1024;
// Dim at 100: this much of the theme's wash over the photo (white in light, charcoal in dark). It always shows a little.
export const MAX_DIM = 0.85;

const PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg)$/;
export const isWallpaperPath = path => typeof path === 'string' && PATH.test(path);

const clampNumber = (value, min, max, fallback) => {
  const number = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number * 100) / 100)) : fallback;
};

// A saved wallpaper of any shape to a clean one, or null. x and y are the point of the photo kept in view
// (background-position, 0..100); dim is the student's Dim slider (0..100). A look saved with the automatic dims of
// the first version (al, ad) simply loses them.
export function cleanWallpaper(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !isWallpaperPath(raw.path)) return null;
  return {
    path: raw.path,
    x: clampNumber(raw.x, 0, 100, 50),
    y: clampNumber(raw.y, 0, 100, 50),
    dim: clampNumber(raw.dim, 0, 100, 0),
  };
}

// How much of the wash colour lies over the photo: none at 0, MAX_DIM at 100.
export function washAlpha(dim) {
  return Math.round((Math.min(100, Math.max(0, Number(dim) || 0)) / 100) * MAX_DIM * 1000) / 1000;
}

// The runtime variables on <html> for a wallpaper: where it sits and how dimmed it is in each theme. The link
// itself (--wall-url) is added by lib/theme.js, which holds it.
export function wallVariables(wallpaper) {
  const clean = cleanWallpaper(wallpaper);
  if (!clean) return {};
  return {
    '--wall-pos': `${clean.x}% ${clean.y}%`,
    '--wall-dim-light': String(washAlpha(clean.dim)),
    '--wall-dim-dark': String(washAlpha(clean.dim)),
  };
}
export const WALL_VARIABLES = ['--wall-url', '--wall-pos', '--wall-dim-light', '--wall-dim-dark'];

// A signed link as the CSS value the first-paint script accepts (and nothing else): url("https://...") with no
// quote, bracket, backslash or space inside.
export function wallUrlValue(url) {
  return typeof url === 'string' && /^https:\/\/[^\s"'()\\]+$/.test(url) ? `url("${url}")` : null;
}
