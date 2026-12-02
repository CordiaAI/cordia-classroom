// "Make it yours" (DESIGN-SPEC 3.5, 4.6): how the sheet opens from anywhere, what Search matches it on,
// and the small pieces of sheet logic that are worth testing on their own. No React, no DOM unless asked.
import { ACCENTS, BACKGROUNDS, FONTS, PRESETS, SIZES, resolveTheme, validateSettings } from './themeSettings.mjs';
import { deriveAccent } from './accentMath.mjs';
import { GLASS_STOPS, glassPosition, glassValueAt } from './glassLevel.mjs';

export const MAKE_IT_YOURS_EVENT = 'cordia:make-it-yours';
export const UNDO_MS = 6000;

// Opens the sheet from anywhere (the account menus, Settings, Search). `returnTo` is the element focus goes
// back to when it closes; without one, whatever has focus when it opens.
export function openMakeItYours(returnTo = null) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(MAKE_IT_YOURS_EVENT, { detail: { returnTo } }));
}

// Closes the sheet when something else takes the top (Search, Send feedback): two dialogs never stand over each other,
// so Escape and Tab only ever have one to act on. Focus is left to whatever opens next.
// Returns { wasOpen, returnTo }: whether the sheet was open, and the element that opened it (where focus belongs when
// the dialog that took its place closes). Its choices were saved as they were picked, so nothing is lost by closing it.
export const CLOSE_MAKE_IT_YOURS_EVENT = 'cordia:make-it-yours-close';
export function closeMakeItYours() {
  const detail = { wasOpen: false, returnTo: null };
  if (typeof window === 'undefined') return detail;
  window.dispatchEvent(new CustomEvent(CLOSE_MAKE_IT_YOURS_EVENT, { detail }));
  return detail;
}

// Search finds the sheet by what a student would type to change how Cordia looks. Two ways in, compared without
// case, punctuation or extra spaces:
//  - the query is the start of one of SEARCH_WORDS (three letters or more, so "the" or "dar" already shows it);
//  - every word of the query is a settings word and at least one names the subject ("dark theme", "font size",
//    "fonts", "colors", "turn on dark mode", "change the accent colour"; the last word may still be mid-typing).
// A query with any other word in it ("dark matter", "theme park design", "colour theory", "glass transition") is
// class work, not the sheet. Search lists it after the student's own matches (components/SearchModal.js).
export const SEARCH_WORDS = ['make it yours', 'theme', 'themes', 'dark mode', 'light mode', 'dark', 'appearance', 'accent', 'colour', 'color', 'background', 'font', 'text size', 'glass'];
const SUBJECT_WORDS = ['yours', 'theme', 'themes', 'dark', 'light', 'night', 'appearance', 'accent', 'colour', 'colours', 'color', 'colors', 'background', 'font', 'fonts', 'text', 'glass'];
const FILLER_WORDS = ['make', 'it', 'my', 'the', 'to', 'a', 'mode', 'size', 'bigger', 'larger', 'smaller', 'change', 'turn', 'switch', 'set', 'use', 'on', 'off'];
export function matchesMakeItYours(query) {
  const q = String(query || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (q.length < 3) return false;
  if (SEARCH_WORDS.some(word => word.startsWith(q))) return true;
  const words = q.split(/[^a-z]+/).filter(Boolean);
  if (!words.length) return false;
  let subject = false;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (SUBJECT_WORDS.includes(word)) { subject = true; continue; }
    if (FILLER_WORDS.includes(word)) continue;
    // The word being typed: three letters or more of a settings word.
    if (i === words.length - 1 && word.length >= 3 && SUBJECT_WORDS.some(known => known.startsWith(word))) { subject = true; continue; }
    if (i === words.length - 1 && word.length >= 3 && FILLER_WORDS.some(known => known.startsWith(word))) continue;
    return false;
  }
  return subject;
}

// Names the sheet shows (sentence case). Presets carry their own label.
export const ACCENT_NAMES = { olive: 'Olive', ocean: 'Ocean', indigo: 'Indigo', clay: 'Clay', rose: 'Rose', plum: 'Plum', graphite: 'Graphite', teal: 'Teal' };
export const BACKGROUND_NAMES = { clouds: 'Clouds', dusk: 'Dusk', paper: 'Paper', meadow: 'Meadow' };
export const FONT_NAMES = { cordia: 'Cordia', clean: 'Clean', bookish: 'Bookish', friendly: 'Friendly', readable: 'Readable' };
export const SIZE_NAMES = { small: 'Small', default: 'Default', large: 'Large', larger: 'Larger' };
export const APPEARANCE_NAMES = { light: 'Light', dark: 'Dark', system: 'Match device' };
export const GLASS_CHOICES = ['solid', 'frosted', 'clearer', 'clear'];
export const GLASS_NAMES = { frosted: 'Frosted', clearer: 'Clearer', solid: 'Solid', clear: 'Clear' };

// Where the Glass slider sits (0 Solid .. 50 Frosted .. 75 Clearer .. 100 Clear, lib/glassLevel.mjs): 'auto' is
// Frosted, or Solid when the device asks for less transparency; a look is always Solid.
export function shownGlassLevel(settings, deviceReducesTransparency = false) {
  const clean = validateSettings(settings);
  if (clean.look !== 'none') return GLASS_STOPS.solid;
  return glassPosition(clean.glass, deviceReducesTransparency);
}
// The named place the slider is on, or null between them.
export function shownGlass(settings, deviceReducesTransparency = false) {
  const level = shownGlassLevel(settings, deviceReducesTransparency);
  return Object.keys(GLASS_STOPS).find(name => GLASS_STOPS[name] === level) || null;
}

// Moving the slider: the place the device would get anyway is saved as 'auto' (no attribute, so it keeps following
// the device and Reset has nothing to undo); a named place by its name; anywhere else the number.
export function pickGlassLevel(settings, position, deviceReducesTransparency = false) {
  const clean = validateSettings(settings);
  if (clean.look !== 'none') return clean;
  return validateSettings({ ...clean, glass: glassValueAt(position, deviceReducesTransparency) });
}
// A named place (kept for callers that pick by name).
export function pickGlass(settings, choice, deviceReducesTransparency = false) {
  if (!GLASS_CHOICES.includes(choice)) return validateSettings(settings);
  return pickGlassLevel(settings, GLASS_STOPS[choice], deviceReducesTransparency);
}

// The Theme row: the preset tiles, plus "Custom" while the accent or background matches none.
export function themeTiles(settings) {
  const current = resolveTheme(settings);
  const tiles = PRESETS.map(preset => ({ id: preset.id, label: preset.label, accent: preset.accent, bg: preset.bg, look: preset.look || 'none', chosen: current === preset.id }));
  if (current === 'custom') tiles.push({ id: 'custom', label: 'Custom', chosen: true });
  return tiles;
}

// "Adjusted so text stays readable": true when the saved custom accent had to move to stay readable.
export function customAccentAdjusted(settings) {
  const clean = validateSettings(settings);
  if (clean.accent !== 'custom') return false;
  const derived = deriveAccent(clean.customAccent);
  return Boolean(derived && derived.ok && derived.adjusted);
}

// True when two settings objects are the same look (Reset has nothing to do; Undo restores exactly).
export function sameSettings(a, b) {
  const x = validateSettings(a);
  const y = validateSettings(b);
  return Object.keys(x).every(key => x[key] === y[key]);
}

export { ACCENTS, BACKGROUNDS, FONTS, SIZES };
