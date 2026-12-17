// "Your own" background (Roadmap W1): a photo the student uploads in Make it yours, drawn behind the glass.
// Plain JS, no DOM: what a saved wallpaper may look like, the variables it writes on <html>, and the legibility
// maths that picks how much the backdrop is dimmed so text straight on it keeps 4.5:1.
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
// The darkest the automatic dim goes: the photo always shows a little.
export const MAX_AUTO_DIM = 0.9;
// The Dim slider adds up to this much of what is left on top of the automatic dim.
export const MAX_EXTRA_DIM = 0.6;
// Text that sits straight on the backdrop (page footnotes, empty states): the muted ink of each theme
// (styles/tokens.css --muted), which must keep 4.5:1 over the dimmed photo. Over a photo, light's muted ink takes a
// little more ink (0.74, as Dusk does with 0.72), so a darker photo needs far less white over it to stay readable.
export const WASH = {
  light: { wash: [255, 255, 255], text: [23, 27, 24, 0.74] },
  dark: { wash: [20, 20, 21], text: [255, 255, 255, 0.75] },
};
export const TARGET_CONTRAST = 4.5;
// The share of the photo (after the blur) that must pass. A few stray pixels behind nothing don't decide it.
export const PASS_SHARE = 0.98;

const PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg)$/;
export const isWallpaperPath = path => typeof path === 'string' && PATH.test(path);

const clampNumber = (value, min, max, fallback) => {
  const number = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number * 100) / 100)) : fallback;
};

// A saved wallpaper of any shape to a clean one, or null. x and y are the point of the photo kept in view
// (background-position, 0..100); dim is the student's Dim slider (0..100); al and ad are the automatic dims for
// light and dark (0..MAX_AUTO_DIM), measured when it was uploaded.
export function cleanWallpaper(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !isWallpaperPath(raw.path)) return null;
  return {
    path: raw.path,
    x: clampNumber(raw.x, 0, 100, 50),
    y: clampNumber(raw.y, 0, 100, 50),
    dim: clampNumber(raw.dim, 0, 100, 0),
    al: clampNumber(raw.al, 0, MAX_AUTO_DIM, 0.5),
    ad: clampNumber(raw.ad, 0, MAX_AUTO_DIM, 0.5),
  };
}

// How much of the wash colour lies over the photo: the automatic dim, plus the slider's share of what is left.
export function washAlpha(auto, dim) {
  const base = Math.min(MAX_AUTO_DIM, Math.max(0, auto));
  return Math.round((base + (1 - base) * (Math.min(100, Math.max(0, dim)) / 100) * MAX_EXTRA_DIM) * 1000) / 1000;
}

// The runtime variables on <html> for a wallpaper: where it sits and how dimmed it is in each theme. The link
// itself (--wall-url) is added by lib/theme.js, which holds it.
export function wallVariables(wallpaper) {
  const clean = cleanWallpaper(wallpaper);
  if (!clean) return {};
  return {
    '--wall-pos': `${clean.x}% ${clean.y}%`,
    '--wall-dim-light': String(washAlpha(clean.al, clean.dim)),
    '--wall-dim-dark': String(washAlpha(clean.ad, clean.dim)),
  };
}
export const WALL_VARIABLES = ['--wall-url', '--wall-pos', '--wall-dim-light', '--wall-dim-dark'];

// A signed link as the CSS value the first-paint script accepts (and nothing else): url("https://...") with no
// quote, bracket, backslash or space inside.
export function wallUrlValue(url) {
  return typeof url === 'string' && /^https:\/\/[^\s"'()\\]+$/.test(url) ? `url("${url}")` : null;
}

// WCAG relative luminance of an sRGB colour (0..255 channels).
function channel(value) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
export function luminance([r, g, b]) {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const mix = (top, alpha, under) => under.map((value, i) => alpha * top[i] + (1 - alpha) * value);

// The smallest wash (in steps of 0.02) that gives the theme's muted text 4.5:1 over PASS_SHARE of the pixels.
// `pixels` is RGBA bytes of the photo drawn small (the browser draws it about 64 px wide, which blurs it as the
// backdrop does), already flattened onto white.
export function autoDim(pixels, theme = 'light') {
  const { wash, text } = WASH[theme] || WASH.light;
  const colours = [];
  for (let i = 0; i + 3 < pixels.length; i += 4) colours.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  if (!colours.length) return MAX_AUTO_DIM;
  const allowed = Math.floor(colours.length * (1 - PASS_SHARE));
  for (let alpha = 0; alpha <= MAX_AUTO_DIM + 1e-9; alpha += 0.02) {
    let failing = 0;
    for (const colour of colours) {
      const backdrop = mix(wash, alpha, colour);
      const ink = mix(text.slice(0, 3), text[3], backdrop);
      if (contrast(ink, backdrop) < TARGET_CONTRAST && (failing += 1) > allowed) break;
    }
    if (failing <= allowed) return Math.round(alpha * 100) / 100;
  }
  return MAX_AUTO_DIM;
}
