import { getUserId } from './api';
import { accountCreatedAt, getProgress, lookFromTab, progressLoaded, progressRead, updateProgress } from './progress';
import { DEFAULT_SETTINGS, accountSettings, applySettings, bootCache, defaultAppearance, defaultSettingsFor, resolveAppearance } from './themeSettings.mjs';
import { KEEPS_SIZE, LOOK_KEY, isLightPath, lookKeyFor } from './themeBoot.mjs';
import { deviceSet } from './browserStore.mjs';
import { OWN_BG } from './wallpaper.mjs';
import { isPhotoStats, measurePhoto } from './photoFrost.mjs';
import { fetchWallpaperLink } from './wallpaperUpload.js';

// The look: light/dark and every "Make it yours" setting (lib/themeSettings.mjs). The account is the
// one source of truth (progress.look, saved in Supabase user metadata next to the old progress.theme,
// so it follows the student to every device and needs no new table); localStorage is only a cache
// read before first paint (pages/_document.js runs lib/themeBoot.mjs). Nothing else may change it.
// Public pages stay the Cordia default in light whatever is saved (the student's text size stays on /pricing).
const KEY = 'theme'; // the old light/dark choice, still written so older tabs and devices agree
const DEVICE_DARK = '(prefers-color-scheme: dark)';

function deviceMatches(query) {
  try { return typeof window !== 'undefined' && Boolean(window.matchMedia) && window.matchMedia(query).matches; } catch { return false; }
}
function deviceIsDark() {
  return deviceMatches(DEVICE_DARK);
}
function signedIn() {
  try { return Boolean(localStorage.getItem('authToken')); } catch { return false; }
}
// The device cache is one small value per account, under "cordiaLook:<user id>" (lib/themeBoot.mjs): the id is
// in the key and never in the value, so a shared browser holds each account's look apart and another account's
// is simply not there to read. Sign-out removes every one of them (lib/api.js clearAuth). A cache written before
// that (one shared "cordiaLook", stamped `u` once the account was known) is carried over once for the account
// that has none yet, unless it names another account, then removed.
function carryOverOldLook(key) {
  try {
    const old = localStorage.getItem(LOOK_KEY);
    if (old === null) return null;
    localStorage.removeItem(LOOK_KEY);
    const raw = JSON.parse(old);
    if (!raw || typeof raw !== 'object' || (typeof raw.u === 'string' && raw.u && raw.u !== getUserId()) || !raw.s || typeof raw.s !== 'object') return null;
    const carried = bootCache(raw.s); // rebuilt from the settings alone: nothing else of the old value is kept
    deviceSet('local', key, JSON.stringify(carried));
    return carried;
  } catch {
    return null;
  }
}
function rawCache() {
  const key = lookKeyFor(getUserId());
  if (!key) return null;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null) return JSON.parse(saved);
  } catch {
    return null;
  }
  return carryOverOldLook(key);
}
function readCache() {
  return rawCache();
}

// True when this browser holds another account's look. The old light/dark key is shared by every account, so
// while another account's look is here it is that account's, not this one's.
function otherLooksHere() {
  const mine = lookKeyFor(getUserId());
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(`${LOOK_KEY}:`) && key !== mine) return true;
    }
  } catch { /* storage blocked */ }
  return false;
}

function legacyTheme() {
  if (otherLooksHere()) return null;
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}

// The saved look as a complete, valid settings object. Before the first look is saved, the old
// light/dark choice carries over; with neither, appearance is the account's default: Match device for an
// account created after T10 shipped, Light for every other one, and for one not yet known
// (NEW_ACCOUNT_CUTOFF in themeSettings.mjs).
export function lookSettings() {
  const cached = readCache()?.s;
  const base = cached && typeof cached === 'object' ? cached : {};
  return accountSettings(base.appearance ? base : { ...base, appearance: legacyTheme() || undefined }, accountCreatedAt());
}

// The default look for this account, for Reset to Cordia: saving DEFAULT_SETTINGS instead would move an
// existing student to Match device.
export function defaultLook() {
  return defaultSettingsFor(accountCreatedAt());
}

// 'light' or 'dark', as drawn right now (Match device resolved).
export function themePreference() {
  if (typeof window === 'undefined') return 'light';
  return resolveAppearance(lookSettings().appearance, deviceIsDark());
}

// Public pages stay light; the policy pages follow the account's theme when signed in. Every path and prefix
// that is light (pricing, the guides, printed pages, the unknown-address page) is in lib/themeBoot.mjs, which the
// first-paint script reads too, so the two agree on every page.
export function isLightOnly(pathname) {
  return isLightPath(pathname, signedIn());
}

let lastPath = '/';
let watching = false;
// The look changed somewhere else than in the open sheet (Undo, another tab, another device): the sheet shows it.
export const LOOK_CHANGED_EVENT = 'cordia:make-it-yours-restored';
const sayChanged = () => { if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent(LOOK_CHANGED_EVENT)); };
// Match device follows the device while the app is open, and a look picked in another tab shows here too, so a change
// made here starts from it.
function watchDevice() {
  if (watching || typeof window === 'undefined' || !window.matchMedia) return;
  watching = true;
  if (typeof window.addEventListener === 'function') window.addEventListener('storage', event => {
    if (!event.newValue || event.key !== lookKeyFor(getUserId())) return;
    holdTransitions();
    applyTheme(lastPath);
    sayChanged();
  });
  try { window.matchMedia(DEVICE_DARK).addEventListener('change', () => applyTheme(lastPath)); } catch { /* no change events */ }
}

export function applyTheme(pathname = typeof window !== 'undefined' ? window.location.pathname : '/') {
  if (typeof document === 'undefined') return;
  lastPath = pathname;
  const settings = lookSettings();
  applySettings(settings, { deviceIsDark: deviceIsDark(), publicPage: isLightOnly(pathname), keepSize: KEEPS_SIZE.includes(pathname), wallUrl: wallLink(settings), photo: deviceStats(settings) });
  if (!isLightOnly(pathname)) { refreshWallLink(settings); measureWall(settings); }
  watchDevice();
}

// A look change swaps every colour at once: for two frames nothing on the page transitions, so parts with
// their own colour transition don't fade in one by one behind the rest (styles/system.css, .is-restyling).
function holdTransitions() {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
  const root = document.documentElement;
  root.classList.add('is-restyling');
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('is-restyling')));
}

// The Chrome extension's side panel shows the same look (EXT-LOOK): its bridge on this page (extension/asai-bridge.js)
// copies this device's look into the extension whenever it changes here. Nothing is sent anywhere else.
// `at` is when the look itself changed (ms; the account's progress `at` for a look read from the account), so the panel
// can tell this copy from an older or newer account copy; none for a new photo link (the look is the same).
function announceLook(at) {
  try {
    if (typeof window !== 'undefined') window.postMessage({ type: 'CORDIA_LOOK_UPDATED', ...(Number.isFinite(at) ? { at } : {}) }, window.location.origin);
  } catch { /* no window */ }
}

function cache(settings, changedAt) {
  const key = lookKeyFor(getUserId());
  if (!key) return;
  // The photo's link is kept while the photo is saved, whatever the background, so switching back to it (or the
  // tile showing it) needs no new link; first paint only draws it while it is the background (lookVariables).
  const held = storedLink(settings);
  const stats = deviceStats(settings);
  const measured = stats || failedMeasure(settings);
  try { deviceSet('local', key, JSON.stringify({ ...bootCache(settings, held?.u || null, stats), ...(held ? { w: held } : {}), ...(measured ? { m: measured } : {}) })); } catch { /* storage blocked */ }
  announceLook(changedAt);
}

// "Your own" background (lib/wallpaper.mjs): the photo is private, so the browser reads it through a signed link
// (pages/api/wallpaper.js, a week long) kept with the look on this device as `w` { p: path, u: link, e: expiry ms },
// so first paint draws it with no request. The account keeps only the path. A link for another path, one that
// expires within a day, or one the browser could not load is replaced, once per page load at most.
const LINK_MARGIN_MS = 24 * 60 * 60 * 1000;
let wallFetching = '';
let wallTried = '';
let wallChecked = '';
function storedLink(settings) {
  const path = settings?.wallpaper?.path;
  const held = path ? rawCache()?.w : null;
  return held && held.p === path && typeof held.u === 'string' && Number(held.e) > Date.now() ? held : null;
}
// A photo saved without its numbers (lib/photoFrost.mjs; older, blurred `lo`/`hi` ones don't count) is measured once on each device that shows it, and the
// numbers kept with the look as `m` { p: path, lf, hf }. A new upload carries its own (WallpaperControls.js). One that
// can't be read is noted as `m` { p: path, fail: ms } and tried again after a day, not downloaded on every page load.
function deviceStats(settings) {
  const path = settings?.wallpaper?.path;
  const held = path ? rawCache()?.m : null;
  return held && held.p === path && isPhotoStats(held) ? held : null;
}
const MEASURE_RETRY_MS = 24 * 60 * 60 * 1000;
function failedMeasure(settings) {
  const path = settings?.wallpaper?.path;
  const held = path ? rawCache()?.m : null;
  return held && held.p === path && Date.now() - held.fail < MEASURE_RETRY_MS ? held : null;
}
let wallMeasured = '';
function measureWall(settings) {
  const url = settings.bg === OWN_BG ? wallLink(settings) : null;
  const path = settings.wallpaper?.path;
  if (!url || wallMeasured === path || isPhotoStats(settings.wallpaper) || deviceStats(settings) || failedMeasure(settings) || typeof createImageBitmap !== 'function') return;
  wallMeasured = path;
  // no-store: the copy the page drew as a background was fetched without CORS and can't be read back.
  fetch(url, { mode: 'cors', credentials: 'omit', cache: 'no-store' })
    .then(response => (response.ok ? response.blob() : null))
    .then(blob => (blob ? measurePhoto(blob) : null))
    .catch(() => null)
    .then(stats => {
      const key = lookKeyFor(getUserId());
      const now = lookSettings();
      if (!key || now.wallpaper?.path !== path) return;
      deviceSet('local', key, JSON.stringify({ ...(rawCache() || {}), m: stats ? { p: path, ...stats } : { p: path, fail: Date.now() } }));
      if (!stats) return; // unmeasurable: the panes keep the busy strength
      holdTransitions(); // every pane changes strength together, none fading behind the rest
      cache(now);
      applyTheme(lastPath);
    })
    .catch(() => { /* storage blocked: the panes keep the busy strength */ });
}
function heldLink(settings) {
  return settings?.bg === OWN_BG ? storedLink(settings) : null;
}
function wallLink(settings) {
  const held = heldLink(settings);
  return held && Number(held.e) - Date.now() > 60 * 1000 ? held.u : null;
}
// The link this device holds for a photo (the sheet's "Your own" tile shows it even while another background is on).
export function heldWallLink(path) {
  const held = path ? rawCache()?.w : null;
  return held && held.p === path && Number(held.e) > Date.now() ? held.u : null;
}
// The upload flow hands over the new photo's link straight away.
export function holdWallLink(path, url, expiresAt) {
  const key = lookKeyFor(getUserId());
  if (!key || !path || !url) return;
  try {
    const current = rawCache() || {};
    deviceSet('local', key, JSON.stringify({ ...current, w: { p: path, u: url, e: Number(expiresAt) || Date.now() + 60 * 60 * 1000 } }));
  } catch { /* storage blocked */ }
  announceLook();
  wallTried = '';
  wallChecked = url;
  // The sheet's tile and preview show the new link at once (components/WallpaperControls.js).
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent(WALL_LINK_EVENT));
}
export const WALL_LINK_EVENT = 'cordia:wallpaper-link';
function refreshWallLink(settings) {
  const path = settings.bg === OWN_BG ? settings.wallpaper?.path : null;
  if (!path || typeof window === 'undefined') return;
  const held = heldLink(settings);
  const fresh = held && Number(held.e) - Date.now() > LINK_MARGIN_MS;
  if (fresh && wallChecked !== held.u && typeof Image !== 'undefined') {
    // A link held from an earlier visit may have been revoked (the photo replaced on another device): check it once.
    wallChecked = held.u;
    const probe = new Image();
    probe.onerror = () => { wallTried = ''; fetchLink(path, true); };
    probe.src = held.u;
    return;
  }
  if (!fresh) fetchLink(path, false);
}
function fetchLink(path, force) {
  if (wallFetching === path || (!force && wallTried === path)) return;
  wallFetching = path;
  wallTried = path;
  fetchWallpaperLink(path).then(link => {
    if (!link) return;
    holdWallLink(path, link.url, link.expiresAt);
    const settings = lookSettings();
    if (settings.wallpaper?.path === path) { cache(settings); applyTheme(lastPath); }
  }).catch(() => { /* the clouds under it stay: tokens.css draws them when there is no link */ }).finally(() => { wallFetching = ''; });
}

// Saves a look (any shape; it is validated) on this device and on the account, and applies it.
// The account save is the same quiet, delayed one progress uses; if it fails the device copy stays.
export function saveLook(next) {
  const settings = accountSettings(next, accountCreatedAt());
  holdTransitions();
  cache(settings, Date.now());
  const explicit = settings.appearance === 'system' ? null : settings.appearance;
  if (explicit) { try { deviceSet('local', KEY, explicit); } catch { /* storage blocked */ } }
  updateProgress(() => (explicit ? { look: settings, theme: explicit } : { look: settings }));
  applyTheme(lastPath);
  return settings;
}

// The old light/dark control: just the appearance of the look.
export function setThemePreference(preference) {
  saveLook({ ...lookSettings(), appearance: preference === 'dark' ? 'dark' : 'light' });
}

// After the account loads, its saved look replaces the cache (an account with only the old
// light/dark choice carries that over). An account with no saved look gets its own default look, cached on this
// device so first paint has it from then on: Light for an existing account, Match device for a new one, and every
// other setting at its default, so the previous account's theme, accent, font, text size and glass never carry
// over on a shared browser. Until the account's own copy on this device is read nothing changes (the progress in
// memory may still be the previous account's). A look found there is applied at once; "no saved look" is only
// believed once the server has answered, since the saved copy may be on the way, and until the account's creation
// time is known the appearance stays as it is (Light when there is no cache), so a student is never moved on a guess.
// A device cache that would paint something other than these settings: none yet, or one written by an older version
// (the time-of-day sky's `k`, or the first wallpaper's automatic dim in `v`), so the first frame after the next load
// matches what applyTheme draws.
function staleCache(settings) {
  const raw = rawCache();
  if (!raw) return true;
  return 'k' in raw || JSON.stringify(raw.v || {}) !== JSON.stringify(bootCache(settings, raw.w?.u || null, deviceStats(settings)).v);
}
export function syncThemeFromAccount() {
  if (!progressLoaded() || lookFromTab()) return;
  const progress = getProgress();
  const created = accountCreatedAt();
  if (progress.look) {
    const saved = accountSettings(progress.look, created);
    if (JSON.stringify(saved) !== JSON.stringify(lookSettings()) || staleCache(saved)) { cache(saved, Number(progress.at) || 0); applyTheme(lastPath); sayChanged(); }
    return;
  }
  if (!progressRead()) return;
  const explicit = progress.theme === 'light' || progress.theme === 'dark' ? progress.theme : null;
  const appearance = explicit || (created ? defaultAppearance(created) : lookSettings().appearance);
  const next = bootCache({ ...DEFAULT_SETTINGS, appearance });
  if (JSON.stringify(readCache()?.s) === JSON.stringify(next.s)) return;
  cache(next.s, Number(progress.at) || 0);
  applyTheme(lastPath);
}
