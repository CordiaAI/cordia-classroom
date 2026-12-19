// The student's look in the side panel (Roadmap EXT-LOOK). The rules are the website's own (look/*.mjs, copied from
// web/lib by scripts/sync-extension-look.mjs): applySettings writes the same attributes and variables on <html> that
// the website writes, and look/tokens.css draws them. look-boot.js paints the copy kept here before first paint; this
// keeps that copy current and follows the device while Match device is on.
//
// Where the look comes from (read-only: the student changes it in Make it yours on the website):
//  1. The website's copy, mirrored by the bridge on an open Classroom tab (asai-bridge.js, chrome.storage "look"):
//     it arrives the moment the student changes something there, with the photo's signed link.
//  2. The account itself, read when the panel opens (Supabase user metadata cordia.look, where the website saves it),
//     so the panel is right with no Classroom tab open. The account wins unless the website's copy changed after the
//     account's last save (the website saves a moment after each change).
// Offline, or with an expired sign-in, the copy kept here stays. Signing out forgets it.
import { DEFAULT_SETTINGS, accountSettings, applySettings, bootCache, validateSettings } from './look/themeSettings.mjs';
import { DEFAULT_SUPABASE_PUBLISHABLE_KEY, DEFAULT_SUPABASE_URL } from './look/supabaseUrl.mjs';

// The panel's copy lives in the extension's storage (chrome.storage.local "panelLook"), where every sign-out removes
// it, and look-boot.js draws it before first paint only for the account signed in now. `copy` mirrors it here.
export const PANEL_LOOK_KEY = 'panelLook';
const DEVICE_DARK = '(prefers-color-scheme: dark)';
// With no look known the panel is Cordia's default and follows the device, as it always has.
const PANEL_DEFAULT = Object.freeze({ ...DEFAULT_SETTINGS, appearance: 'system' });

const deviceIsDark = () => Boolean(window.matchMedia && window.matchMedia(DEVICE_DARK).matches);

let copy = null;
const readCopy = () => copy;
async function loadCopy() {
  const { [PANEL_LOOK_KEY]: stored } = await chrome.storage.local.get(PANEL_LOOK_KEY);
  copy = stored && typeof stored === 'object' ? stored : null;
  return copy;
}

// The look drawn now: the copy kept here, or the default.
export function panelSettings() {
  return copy?.s ? validateSettings(copy.s) : { ...PANEL_DEFAULT };
}

// The photo's signed link this panel holds, while it is still good.
function heldWallUrl(settings) {
  const held = copy?.w;
  return held && held.p === settings.wallpaper?.path && typeof held.u === 'string' && Number(held.e) > Date.now() ? held.u : null;
}

// A look change swaps every colour at once: for two frames nothing transitions, so parts with their own colour
// transition don't fade one by one behind the rest (styles.css .is-restyling, as on the website).
function holdTransitions() {
  const root = document.documentElement;
  root.classList.add('is-restyling');
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('is-restyling')));
}

export function paint(settings = panelSettings()) {
  holdTransitions();
  return applySettings(settings, { deviceIsDark: deviceIsDark(), wallUrl: heldWallUrl(settings) });
}

// Keeps a look (and, for "Your own", its signed link { p: path, u: url, e: expiry ms }) for `user`, the account it
// belongs to, and draws it.
export async function keepLook(settings, wall, user) {
  if (!user) return null;
  const clean = validateSettings(settings);
  const held = validLink(wall) && wall.p === clean.wallpaper?.path ? wall : null;
  const url = held && clean.bg === 'own' ? held.u : null;
  const next = { ...bootCache(clean, url), ...(held ? { w: held } : {}), u: user };
  if (JSON.stringify(next) === JSON.stringify(copy)) return null; // nothing changed: nothing repaints
  copy = next;
  await chrome.storage.local.set({ [PANEL_LOOK_KEY]: next });
  return paint(clean);
}

// Forgets the kept look: the panel goes back to the default.
export async function forgetLook() {
  const had = copy !== null;
  copy = null;
  await chrome.storage.local.remove(PANEL_LOOK_KEY);
  return had ? paint({ ...PANEL_DEFAULT }) : null;
}

// ---------- Reading the look ----------
const CLASSROOM = 'https://classroom.cordiaai.io';
const LINK_MARGIN_MS = 24 * 60 * 60 * 1000; // a link with less than a day left is renewed, as on the website
const validLink = link => Boolean(link && typeof link === 'object' && typeof link.p === 'string' && typeof link.u === 'string'
  && /^https:\/\//.test(link.u) && Number(link.e) > Date.now());

// The account as Supabase answers for this sign-in: { id, settings, at } or null (offline, signed out, expired).
async function readAccount(token) {
  try {
    const response = await fetch(`${DEFAULT_SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: DEFAULT_SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const user = await response.json();
    if (!user?.id) return null;
    const progress = user.user_metadata?.cordia || {};
    // An account that never saved a look keeps its old light/dark choice, else its own default (web/lib/theme.js).
    const theme = progress.theme === 'light' || progress.theme === 'dark' ? progress.theme : undefined;
    const saved = progress.look && typeof progress.look === 'object' ? progress.look : { appearance: theme };
    return { id: user.id, settings: accountSettings(saved, user.created_at), at: Number(progress.at) || 0 };
  } catch {
    return null;
  }
}

// A fresh signed link to the student's own photo (web/pages/api/wallpaper.js, a week long).
async function readWallLink(token, path) {
  try {
    const response = await fetch(`${CLASSROOM}/api/wallpaper?path=${encodeURIComponent(path)}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (!response.ok) return null;
    const data = await response.json();
    const link = { p: path, u: String(data.url || ''), e: Number(data.expiresAt) || 0 };
    return validLink(link) ? link : null;
  } catch {
    return null;
  }
}

// True when the photo behind this link loads (a link can be revoked when the photo is replaced on another device).
const loads = url => new Promise(resolve => {
  const probe = new Image();
  probe.onload = () => resolve(true);
  probe.onerror = () => resolve(false);
  probe.src = url;
});

let syncing = null;
let again = false;
export function syncLook() {
  if (syncing) { again = true; return syncing; }
  syncing = (async () => {
    do {
      again = false;
      await syncOnce();
    } while (again);
  })().finally(() => { syncing = null; });
  return syncing;
}

// The account a sign-in token belongs to (its `sub`; look-boot.js defines the reading): it only decides whose look
// may be shown, and the account read below checks the token itself.
const tokenUser = token => (typeof window.cordiaTokenUser === 'function' ? window.cordiaTokenUser(token) : '');

const checkedLinks = new Set();
async function syncOnce() {
  const { authToken, look } = await chrome.storage.local.get(['authToken', 'look']);
  await loadCopy();
  const user = authToken ? tokenUser(authToken) : '';
  if (!user) { await forgetLook(); return; }
  // A copy kept for another account is never shown to this one.
  if (copy && copy.u !== user) await forgetLook();
  const mirrored = look && typeof look === 'object' && look.user === user && look.s && typeof look.s === 'object' ? look : null;
  // 1. The website's copy, drawn at once.
  if (mirrored) await keepLook(mirrored.s, mirrored.w, user);
  // 2. The account.
  const account = await readAccount(authToken);
  if (!account || account.id !== user) return; // offline or an expired sign-in: what is kept stays
  const mirrorIsNewer = mirrored && Number(mirrored.t) > account.at;
  const settings = mirrorIsNewer ? validateSettings(mirrored.s) : account.settings;
  // 3. "Your own": a link that loads, renewed when it has less than a day left.
  const path = settings.wallpaper?.path || null;
  let wall = [mirrored?.w, readCopy()?.w].find(link => validLink(link) && link.p === path) || null;
  if (path && settings.bg === 'own') {
    let fresh = wall && Number(wall.e) - Date.now() > LINK_MARGIN_MS;
    if (fresh && !checkedLinks.has(wall.u)) {
      checkedLinks.add(wall.u);
      fresh = await loads(wall.u);
    }
    if (!fresh) wall = (await readWallLink(authToken, path)) || wall;
  }
  // Signed out or switched while this ran: nothing is written back for the old account.
  const { authToken: now } = await chrome.storage.local.get('authToken');
  if (!now || tokenUser(now) !== user) return;
  await keepLook(settings, wall, user);
}

// look-boot.js has drawn the checked copy; from here this keeps it current.
try { window.matchMedia(DEVICE_DARK).addEventListener('change', () => paint()); } catch { /* no change events */ }
if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  loadCopy().catch(() => {}); // a device light/dark change repaints the kept look, not the default
  syncLook();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.authToken || changes.look)) syncLook();
  });
}
