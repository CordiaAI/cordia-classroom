// "Make it yours" settings (DESIGN-SPEC 3.5): the lists, the defaults, validation, and applying a
// settings object to <html>. Plain JS, no React, no colour literals. Every look is a token variant in
// styles/tokens.css; this file only picks which attributes (and, for a custom accent, which runtime
// variables) are on <html>.
import { ACCENT_VARIABLES, BUTTON_VARIABLES, accentVariables, deriveAccent, parseHex, toHex } from './accentMath.mjs';
import { SKY_PERIODS, nightIsDark, skyAllowed } from './skyTime.mjs';
import { cleanGlassValue, glassAttribute, glassVariables } from './glassLevel.mjs';
import { OWN_BG, WALL_VARIABLES, cleanWallpaper, wallUrlValue, wallVariables } from './wallpaper.mjs';

export const ACCENTS = ['olive', 'ocean', 'indigo', 'clay', 'rose', 'plum', 'graphite', 'teal'];
export const BACKGROUNDS = ['clouds', 'dusk', 'paper', 'meadow'];
// "Your own" (W1, lib/wallpaper.mjs): a photo the student uploaded. A valid background only while a wallpaper is saved.
export { OWN_BG };
export const FONTS = ['cordia', 'clean', 'bookish', 'friendly', 'readable'];
// The Paper & Clay look's own pair (Source Serif 4, Instrument Sans, JetBrains Mono). It is not one of the
// sheet's five tiles: only that preset selects it by default, and it is a valid value wherever it is saved.
export const LOOK_FONT = 'paper';
// Looks switch more than one setting (DESIGN-SPEC 3.5): 'none' is Cordia; 'paper-clay' is Paper & Clay.
// <html data-look> carries it (styles/tokens.css) because no single accent, background, font or glass
// attribute can express a look that sets all of them and the surface system besides.
export const LOOKS = ['none', 'paper-clay'];
// Paper & Clay's own clay accent (its seeds are set with the look in styles/tokens.css, and it writes no
// data-accent). It is not one of the eight swatches and is a valid accent only while that look is on.
export const LOOK_ACCENT = 'paperclay';
// Text size follows Apple's Dynamic Type standard sizes: seven, body 14 to 23 pt, with Large (17 pt) as our Default.
// Each scale is the body size over 17. The ids saved before (small, default, large, larger) keep their place. Apple's
// five accessibility sizes (28 to 53 pt) wait for a layout that reflows at two to three times the text.
export const SIZES = ['xsmall', 'small', 'medium', 'default', 'large', 'larger', 'largest'];
const BODY_PT = { xsmall: 14, small: 15, medium: 16, default: 17, large: 19, larger: 21, largest: 23 };
export const SIZE_SCALE = Object.fromEntries(SIZES.map(size => [size, Math.round((BODY_PT[size] / 17) * 1000) / 1000]));
export const APPEARANCES = ['light', 'dark', 'system'];
// 'auto' follows the device: frosted, or solid when it asks for less transparency. The Glass slider (lib/glassLevel.mjs)
// saves one of these names when it lands on a named place, or a whole number 0..100 anywhere else.
export const GLASS_LEVELS = ['auto', 'frosted', 'clearer', 'solid', 'clear'];
// Runtime variables on <html> besides a custom accent's: the glass level between the named places.
export const LEVEL_VARIABLES = ['--glass-level', ...WALL_VARIABLES];

// Each preset is an accent plus a background (DESIGN-SPEC 3.5); the seventh, Paper & Clay, is a full look: it
// also sets the look, the font pair and Solid glass. Cordia is the default.
export const PRESETS = [
  { id: 'cordia', label: 'Cordia', accent: 'olive', bg: 'clouds' },
  { id: 'ocean', label: 'Ocean', accent: 'ocean', bg: 'clouds' },
  { id: 'clay', label: 'Clay', accent: 'clay', bg: 'paper' },
  { id: 'plum', label: 'Plum', accent: 'plum', bg: 'dusk' },
  { id: 'rose', label: 'Rose', accent: 'rose', bg: 'dusk' },
  { id: 'graphite', label: 'Graphite', accent: 'graphite', bg: 'paper' },
  { id: 'paper-clay', label: 'Paper & Clay', accent: LOOK_ACCENT, bg: 'paper', look: 'paper-clay', font: LOOK_FONT, glass: 'solid' },
];

// Which font files a pair needs (preloaded before first paint so a saved pair doesn't flash the
// fallback). Cordia's own pair is loaded for everyone already.
export const FONT_FILES = {
  clean: ['/fonts/inter-latin.woff2'],
  bookish: ['/fonts/fraunces-latin.woff2', '/fonts/source-sans-3-latin.woff2'],
  friendly: ['/fonts/nunito-latin.woff2'],
  readable: ['/fonts/atkinson-hyperlegible-latin-400.woff2', '/fonts/atkinson-hyperlegible-latin-700.woff2'],
  paper: ['/fonts/source-serif-4-latin.woff2', '/fonts/instrument-sans-latin.woff2'], // JetBrains Mono is only for code: fetched when a page shows some
};

// Appearance and the two kinds of account (the owner's decision for DESIGN-SPEC 3.5): an account that existed
// before T10 shipped and never saved an appearance stays on Light, exactly as it always was; only an account
// created after T10 ships defaults to Match device. The account's creation time (Supabase's own `created_at`)
// is compared with this one cut-off. Accounts created at or after it default to Match device; accounts created
// before it, or whose creation time is not known, stay Light.
// This is the moment T10 shipped (pull request 270 merged, 2026-11-18T18:55:05Z, UTC). It is the only place it is set.
export const NEW_ACCOUNT_CUTOFF = '2026-11-18T18:55:05Z';
export const NEW_ACCOUNT_APPEARANCE = 'system';
export const LEGACY_APPEARANCE = 'light';

export const DEFAULT_SETTINGS = Object.freeze({
  accent: 'olive',
  customAccent: null, // '#RRGGBB', only while accent is 'custom'
  bg: 'clouds',
  font: 'cordia',
  size: 'default',
  appearance: LEGACY_APPEARANCE, // what no saved choice means for an existing account; defaultAppearance() decides for a new one
  glass: 'auto',
  look: 'none',
  skyTime: true, // "Sky follows the time" (lib/skyTime.mjs): on by default, over every background
  wallpaper: null, // "Your own" (lib/wallpaper.mjs cleanWallpaper): kept when another background is picked, so it is one tap back
});

// The attribute each setting writes on <html>, and the value that means "default, no attribute".
const ATTRIBUTES = [
  ['accent', 'data-accent', 'olive'],
  ['bg', 'data-bg', 'clouds'],
  ['font', 'data-font', 'cordia'],
  ['size', 'data-size', 'default'],
  ['glass', 'data-glass', 'auto'],
  ['look', 'data-look', 'none'],
];
export const ATTRIBUTE_NAMES = ATTRIBUTES.map(([, attribute]) => attribute);

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

// A saved settings object of any shape (or none) to a complete, valid one. Unknown values fall back
// to the defaults; unknown keys are dropped; it never throws.
export function validateSettings(raw) {
  try {
    const source = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const input = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
    const settings = { ...DEFAULT_SETTINGS };
    settings.wallpaper = cleanWallpaper(input.wallpaper);
    settings.bg = input.bg === OWN_BG && settings.wallpaper ? OWN_BG : pick(input.bg, BACKGROUNDS, DEFAULT_SETTINGS.bg);
    settings.look = pick(input.look, LOOKS, DEFAULT_SETTINGS.look);
    settings.font = pick(input.font, [...FONTS, LOOK_FONT], DEFAULT_SETTINGS.font);
    settings.size = pick(input.size, SIZES, DEFAULT_SETTINGS.size);
    settings.appearance = pick(input.appearance, APPEARANCES, DEFAULT_SETTINGS.appearance);
    const glass = cleanGlassValue(input.glass);
    settings.glass = glass === null ? DEFAULT_SETTINGS.glass : glass;
    settings.skyTime = input.skyTime !== false; // only an explicit "off" turns it off: a look saved before it existed keeps the default
    if (input.accent === LOOK_ACCENT) {
      if (settings.look === 'paper-clay') settings.accent = LOOK_ACCENT; // anywhere else it would sit on glass it was not made for
    } else if (input.accent === 'custom') {
      const rgb = parseHex(input.customAccent);
      if (rgb && deriveAccent(toHex(rgb)).ok) {
        settings.accent = 'custom';
        settings.customAccent = toHex(rgb);
      }
    } else {
      settings.accent = pick(input.accent, ACCENTS, DEFAULT_SETTINGS.accent);
    }
    if (settings.look !== 'none') settings.glass = 'solid'; // a look is flat paper: Solid is not a choice while it is on
    return settings;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// True when `createdAt` (an ISO date-time or a time in ms) is on or after the cut-off. Anything that is not a
// readable time, a missing one included, is not new: when in doubt, Light.
export function isNewAccount(createdAt, cutoff = NEW_ACCOUNT_CUTOFF) {
  const at = typeof createdAt === 'string' ? Date.parse(createdAt) : typeof createdAt === 'number' ? createdAt : NaN;
  const from = Date.parse(cutoff);
  return Number.isFinite(at) && at > 0 && Number.isFinite(from) && at >= from;
}

// The appearance of an account that has never saved one: Match device for a new account, Light otherwise.
export function defaultAppearance(createdAt, cutoff = NEW_ACCOUNT_CUTOFF) {
  return isNewAccount(createdAt, cutoff) ? NEW_ACCOUNT_APPEARANCE : LEGACY_APPEARANCE;
}

// The default look for this account (what Reset to Cordia must save, rather than DEFAULT_SETTINGS, so it
// never moves an existing student to Match device).
export function defaultSettingsFor(createdAt, cutoff = NEW_ACCOUNT_CUTOFF) {
  return { ...DEFAULT_SETTINGS, appearance: defaultAppearance(createdAt, cutoff) };
}

// True when a saved settings value (object or JSON string) carries a valid appearance of its own.
export function hasSavedAppearance(raw) {
  try {
    const source = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Boolean(source && typeof source === 'object' && APPEARANCES.includes(source.appearance));
  } catch {
    return false;
  }
}

// validateSettings for a signed-in account: a saved appearance (Light, Dark or Match device) is kept as it is;
// with none saved, the account's own default applies (see NEW_ACCOUNT_CUTOFF).
export function accountSettings(raw, createdAt, cutoff = NEW_ACCOUNT_CUTOFF) {
  const settings = validateSettings(raw);
  if (!hasSavedAppearance(raw)) settings.appearance = defaultAppearance(createdAt, cutoff);
  return settings;
}

// True when every setting is the default (appearance included).
export function isDefaultSettings(settings) {
  const clean = validateSettings(settings);
  return Object.keys(DEFAULT_SETTINGS).every(key => JSON.stringify(clean[key]) === JSON.stringify(DEFAULT_SETTINGS[key]));
}

// "Cordia", "Ocean" ... "Paper & Clay", or 'custom' when the accent and background are no preset's (a preset
// that is a look also needs that look on). The font and glass never decide it: the student may change the
// font after picking Paper & Clay, and glass is not theirs to change while a look is on.
export function resolveTheme(settings) {
  const clean = validateSettings(settings);
  const match = PRESETS.find(preset => preset.accent === clean.accent && preset.bg === clean.bg && (preset.look || 'none') === clean.look);
  return match ? match.id : 'custom';
}

// Picking a preset sets its accent and background; the other settings stay as they are. A full look also
// sets the look, its font pair and Solid glass; leaving a look puts back the glass it forced and, if the
// student kept the look's own font pair, the default pair.
export function applyPreset(settings, presetId) {
  const clean = validateSettings(settings);
  const preset = PRESETS.find(item => item.id === presetId);
  if (!preset) return clean;
  const next = { ...clean, accent: preset.accent, customAccent: null, bg: preset.bg, look: preset.look || 'none' };
  if (preset.look) {
    next.font = preset.font;
    next.glass = preset.glass;
  } else if (clean.look !== 'none') {
    if (next.font === LOOK_FONT) next.font = DEFAULT_SETTINGS.font;
    next.glass = DEFAULT_SETTINGS.glass;
  }
  return validateSettings(next);
}

// Picking a custom colour: the settings with that accent, plus what the sheet needs to show:
// whether Cordia had to adjust it ("Adjusted so text stays readable") and the colour it used.
export function withCustomAccent(settings, hex) {
  const derived = deriveAccent(hex);
  if (!derived.ok) return { settings: validateSettings(settings), adjusted: false, derived };
  const next = validateSettings({ ...validateSettings(settings), accent: 'custom', customAccent: toHex(derived.pick) });
  return { settings: next, adjusted: derived.adjusted, derived };
}

// The attributes for a settings object: { 'data-accent': 'ocean' | null, ... }. null = remove.
export function attributesFor(settings) {
  const clean = validateSettings(settings);
  const out = {};
  for (const [key, attribute, fallback] of ATTRIBUTES) out[attribute] = clean[key] === fallback ? null : clean[key];
  out['data-glass'] = glassAttribute(clean.glass);
  // A look supplies its own accent, background and font pair when those attributes are absent, so while it
  // is on: its own values write nothing, and a student's pick of what would otherwise be the default
  // (Olive, Clouds, the Cordia pair) is written out so it shows over the look.
  if (clean.look === 'paper-clay') {
    if (clean.accent === LOOK_ACCENT) out['data-accent'] = null; else if (clean.accent === 'olive') out['data-accent'] = 'olive';
    if (clean.bg === 'paper') out['data-bg'] = null; else if (clean.bg === 'clouds') out['data-bg'] = 'clouds';
    if (clean.font === LOOK_FONT) out['data-font'] = null; else if (clean.font === 'cordia') out['data-font'] = 'cordia';
  }
  return out;
}

// 'light' or 'dark'. Only Match device follows the device; anything unrecognised is Light.
export function resolveAppearance(appearance, deviceIsDark = false) {
  if (appearance === 'dark') return 'dark';
  if (appearance === 'system') return deviceIsDark ? 'dark' : 'light';
  return 'light';
}

// The runtime variables a custom accent writes ({} for any other accent).
export function customAccentVariables(settings) {
  const clean = validateSettings(settings);
  return clean.accent === 'custom' ? accentVariables(deriveAccent(clean.customAccent)) : {};
}

// Every runtime variable a look writes on <html>: a custom accent's seeds, the glass level between named places, and
// for "Your own" where the photo sits, how dimmed it is and (when the device holds one) its signed link.
export function lookVariables(settings, wallUrl = null) {
  const clean = validateSettings(settings);
  const own = clean.bg === OWN_BG ? { ...wallVariables(clean.wallpaper) } : {};
  const url = clean.bg === OWN_BG ? wallUrlValue(wallUrl) : null;
  if (url) own['--wall-url'] = url;
  return { ...customAccentVariables(clean), ...glassVariables(clean.glass), ...own };
}

// What the first-paint script needs, so it can apply the saved look with no maths: the attributes
// that are set, the appearance, the custom accent's variables, the font files to preload, and whether the saved
// settings let the sky follow the time (`k`, 1 or 0; the script still asks the device and the clock).
export function bootCache(settings, wallUrl = null) {
  const clean = validateSettings(settings);
  const attributes = {};
  for (const [attribute, value] of Object.entries(attributesFor(clean))) if (value) attributes[attribute] = value;
  return { s: clean, a: attributes, ap: clean.appearance, v: lookVariables(clean, wallUrl), f: FONT_FILES[clean.font] || [], k: skyAllowed(clean) ? 1 : 0 };
}

// Puts a look on <html>: sets or removes the data attributes, writes (or clears) the custom accent's
// variables, and sets data-theme from the appearance. `publicPage` pages are always the Cordia
// default in light, whatever was saved. `sky` is the time-of-day period to draw (lib/skyTime.mjs skyFor, null when
// the sky does not follow the time): it becomes data-sky. `loadSky` is the period when the page loaded (the same as
// `sky` unless told otherwise): only a night at page load turns a Match device page dark, so the clock alone never
// flips light and dark while a page is open (lib/theme.js). Returns what it applied.
export function applySettings(settings, { root, deviceIsDark = false, publicPage = false, keepSize = false, sky = null, loadSky = sky, wallUrl = null } = {}) {
  const target = root || (typeof document !== 'undefined' ? document.documentElement : null);
  // A public page keeps the student's text size when it is asked to (`keepSize`): that is for reading, not looks.
  const clean = publicPage ? { ...DEFAULT_SETTINGS, appearance: 'light', ...(keepSize ? { size: validateSettings(settings).size } : {}) } : validateSettings(settings);
  const attributes = attributesFor(clean);
  const variables = lookVariables(clean, wallUrl);
  const period = !publicPage && skyAllowed(clean) && SKY_PERIODS.includes(sky) ? sky : null;
  const theme = resolveAppearance(clean.appearance, deviceIsDark || Boolean(period && nightIsDark(clean.appearance, loadSky)));
  if (target) {
    for (const [attribute, value] of Object.entries(attributes)) {
      if (value) { if (target.getAttribute(attribute) !== value) target.setAttribute(attribute, value); } else target.removeAttribute(attribute);
    }
    for (const name of [...ACCENT_VARIABLES, ...BUTTON_VARIABLES, ...LEVEL_VARIABLES]) {
      if (variables[name]) target.style.setProperty(name, variables[name]); else target.style.removeProperty(name);
    }
    if (period) { if (target.getAttribute('data-sky') !== period) target.setAttribute('data-sky', period); } else target.removeAttribute('data-sky');
    if (target.getAttribute('data-theme') !== theme) target.setAttribute('data-theme', theme);
  }
  return { settings: clean, attributes, variables, theme, sky: period };
}
