import { getUserId } from './api';
import { accountCreatedAt, getProgress, progressLoaded, progressRead, updateProgress } from './progress';
import { DEFAULT_SETTINGS, accountSettings, applySettings, bootCache, defaultAppearance, defaultSettingsFor, resolveAppearance } from './themeSettings.mjs';
import { KEEPS_SIZE, LOOK_KEY, isLightPath, lookKeyFor } from './themeBoot.mjs';
import { SKY_FADE_MS, SKY_PERIODS, msUntilNextPeriod, skyAllowed, skyFor, skyPeriod } from './skyTime.mjs';
import { deviceSet } from './browserStore.mjs';
import { OWN_BG } from './wallpaper.mjs';
import { fetchWallpaperLink } from './wallpaperUpload.js';

// The look: light/dark and every "Make it yours" setting (lib/themeSettings.mjs). The account is the
// one source of truth (progress.look, saved in Supabase user metadata next to the old progress.theme,
// so it follows the student to every device and needs no new table); localStorage is only a cache
// read before first paint (pages/_document.js runs lib/themeBoot.mjs). Nothing else may change it.
// Public pages stay the Cordia default in light whatever is saved (the student's text size stays on /pricing).
const KEY = 'theme'; // the old light/dark choice, still written so older tabs and devices agree
const DEVICE_DARK = '(prefers-color-scheme: dark)';
const LESS_TRANSPARENCY = '(prefers-reduced-transparency: reduce)';
const LESS_MOTION = '(prefers-reduced-motion: reduce)';

function deviceMatches(query) {
  try { return typeof window !== 'undefined' && Boolean(window.matchMedia) && window.matchMedia(query).matches; } catch { return false; }
}
function deviceIsDark() {
  return deviceMatches(DEVICE_DARK);
}
// Glass is solid on a browser that can't frost, so the sky stays put there too (lib/skyTime.mjs skyActive).
function deviceCanFrost() {
  try { return typeof CSS === 'undefined' || !CSS.supports || CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'); } catch { return true; }
}
function signedIn() {
  try { return Boolean(localStorage.getItem('authToken')); } catch { return false; }
}
// The time-of-day sky to draw for these settings now (null when it does not follow the time).
function skyNow(settings) {
  if (!signedIn()) return null; // no account, no sky: the first-paint script draws none either
  return skyFor(settings, { period: skyPeriod(new Date()), reducedTransparency: deviceMatches(LESS_TRANSPARENCY), canFrost: deviceCanFrost() });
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
// Match device follows the device while the app is open, and the sky stops following the time as soon as the
// device asks for less transparency.
function watchDevice() {
  if (watching || typeof window === 'undefined' || !window.matchMedia) return;
  watching = true;
  for (const query of [DEVICE_DARK, LESS_TRANSPARENCY]) {
    try { window.matchMedia(query).addEventListener('change', () => applyTheme(lastPath)); } catch { /* no change events */ }
  }
}

// What the first-paint script drew when this page loaded (lib/themeBoot.mjs), read once at the first applyTheme,
// before anything here changes <html>. Nothing but a period it actually drew counts: when it drew no sky (a public
// page such as /login or /auth/callback, no token, a look that has no sky) the clock is never asked afterwards, so
// the night cannot turn the theme dark later in the session, and the sky itself waits for the next full page load
// instead of snapping in (a sign-in is the case: /login drew none, and /home must not change a moment after it
// shows). The night turns a page dark only when the script also read a Match device look from this device's cache,
// as its own dark rule does: a look that arrives later (a new account's default, a pick in Make it yours) never
// does. A later period only changes the sky; the theme catches up on the next page load (themeSettings.mjs
// applySettings `loadSky`).
let bootSky;
let nightDarkAtLoad = false;
function pageLoad() {
  if (bootSky === undefined) {
    const drawn = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-sky') : null;
    bootSky = SKY_PERIODS.includes(drawn) ? drawn : null;
    nightDarkAtLoad = bootSky !== null && rawCache()?.ap === 'system';
  }
  return bootSky;
}
// A pick that makes the sky available (Make it yours: Sky on, Frosted...) shows it at once: the student asked.
let skyPicked = false;

export function applyTheme(pathname = typeof window !== 'undefined' ? window.location.pathname : '/') {
  if (typeof document === 'undefined') return;
  lastPath = pathname;
  const settings = lookSettings();
  const drawnAtLoad = pageLoad();
  const sky = drawnAtLoad || skyPicked ? skyNow(settings) : null;
  applySettings(settings, { deviceIsDark: deviceIsDark(), publicPage: isLightOnly(pathname), keepSize: KEEPS_SIZE.includes(pathname), sky, loadSky: nightDarkAtLoad ? drawnAtLoad : null, wallUrl: wallLink(settings) });
  if (!isLightOnly(pathname)) refreshWallLink(settings);
  watchDevice();
  watchSky(Boolean(sky) && !isLightOnly(pathname));
}

// The sky follows the device's clock while the page is open: one timer to the next period's start (none while the
// sky is off, on a public page or in a hidden tab), re-armed on every applyTheme (a pick in Make it yours, a new
// page) and whenever the page comes back into view. When the period has moved on, the new sky crossfades in over
// SKY_FADE_MS (styles/tokens.css, <html data-sky-fade>), at most once per period, and at once under reduced motion.
// While it fades, data-sky-from keeps the period it left, so the glass it needed stays until the old sky has gone
// (tokens.css, the night glass). Every other change (a pick, first paint, a new page) is instant.
let skyListening = false;
let skyTimer = 0;
let skyFollows = false;
let fadeTimer = 0;
let lastFade = null;
function checkSky() {
  if (typeof document === 'undefined' || document.hidden) return;
  const root = document.documentElement;
  const shown = root.getAttribute('data-sky');
  const next = isLightOnly(lastPath) ? null : skyNow(lookSettings());
  if (shown && next && shown !== next) {
    if (lastFade !== next && !deviceMatches(LESS_MOTION)) {
      lastFade = next;
      clearTimeout(fadeTimer);
      root.setAttribute('data-sky-from', shown);
      root.setAttribute('data-sky-fade', '');
      fadeTimer = setTimeout(() => { root.removeAttribute('data-sky-fade'); root.removeAttribute('data-sky-from'); }, SKY_FADE_MS + 100);
    }
    holdTransitions(); // the light night glass comes or goes on this frame: every pane changes at once
    applyTheme(lastPath); // re-arms the timer
    return;
  }
  armSky();
}
function armSky() {
  clearTimeout(skyTimer);
  skyTimer = 0;
  if (!skyFollows || document.hidden) return;
  skyTimer = setTimeout(checkSky, msUntilNextPeriod(new Date()) + 500); // just past the hour, so the period has turned
}
function watchSky(follows) {
  if (typeof window === 'undefined' || typeof document.addEventListener !== 'function') return;
  skyFollows = follows;
  if (!skyListening) {
    skyListening = true;
    document.addEventListener('visibilitychange', () => (document.hidden ? armSky() : checkSky()));
    // A tab that was asleep (a laptop lid, a page restored from the back-forward cache) may have missed its timer.
    window.addEventListener?.('focus', checkSky);
    window.addEventListener?.('pageshow', checkSky);
  }
  armSky();
}

// A look change swaps every colour at once: for two frames nothing on the page transitions, so parts with
// their own colour transition don't fade in one by one behind the rest (styles/system.css, .is-restyling).
function holdTransitions() {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
  const root = document.documentElement;
  root.classList.add('is-restyling');
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('is-restyling')));
}

function cache(settings) {
  const key = lookKeyFor(getUserId());
  if (!key) return;
  // The photo's link is kept while the photo is saved, whatever the background, so switching back to it (or the
  // tile showing it) needs no new link; first paint only draws it while it is the background (lookVariables).
  const held = storedLink(settings);
  try { deviceSet('local', key, JSON.stringify({ ...bootCache(settings, held?.u || null), ...(held ? { w: held } : {}) })); } catch { /* storage blocked */ }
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
  if (!skyAllowed(lookSettings()) && skyAllowed(settings)) skyPicked = true;
  holdTransitions();
  cache(settings);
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
export function syncThemeFromAccount() {
  if (!progressLoaded()) return;
  const progress = getProgress();
  const created = accountCreatedAt();
  if (progress.look) {
    const saved = accountSettings(progress.look, created);
    if (JSON.stringify(saved) !== JSON.stringify(lookSettings()) || !rawCache()) { cache(saved); applyTheme(lastPath); }
    return;
  }
  if (!progressRead()) return;
  const explicit = progress.theme === 'light' || progress.theme === 'dark' ? progress.theme : null;
  const appearance = explicit || (created ? defaultAppearance(created) : lookSettings().appearance);
  const next = bootCache({ ...DEFAULT_SETTINGS, appearance });
  if (JSON.stringify(readCache()?.s) === JSON.stringify(next.s)) return;
  cache(next.s);
  applyTheme(lastPath);
}
