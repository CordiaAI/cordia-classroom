// The student's look in the side panel (Roadmap EXT-LOOK). The rules are the website's own (look/*.mjs, copied from
// web/lib by scripts/sync-extension-look.mjs): applySettings writes the same attributes and variables on <html> that
// the website writes, and look/tokens.css draws them. look-boot.js paints the copy kept here before first paint; this
// keeps that copy and follows the device while Match device is on.
import { DEFAULT_SETTINGS, applySettings, bootCache, validateSettings } from './look/themeSettings.mjs';

export const PANEL_LOOK_KEY = 'cordiaPanelLook';
const DEVICE_DARK = '(prefers-color-scheme: dark)';
// With no look known the panel is Cordia's default and follows the device, as it always has.
const PANEL_DEFAULT = Object.freeze({ ...DEFAULT_SETTINGS, appearance: 'system' });

const deviceIsDark = () => Boolean(window.matchMedia && window.matchMedia(DEVICE_DARK).matches);

function readCopy() {
  try {
    const raw = JSON.parse(localStorage.getItem(PANEL_LOOK_KEY) || 'null');
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

// The look drawn now: the copy kept here, or the default.
export function panelSettings() {
  const copy = readCopy();
  return copy?.s ? validateSettings(copy.s) : { ...PANEL_DEFAULT };
}

// The photo's signed link this panel holds, while it is still good.
function heldWallUrl(settings) {
  const held = readCopy()?.w;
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

// Keeps a look (and, for "Your own", its signed link { p: path, u: url, e: expiry ms }) and draws it.
export function keepLook(settings, wall = null) {
  const clean = validateSettings(settings);
  const held = wall && wall.p === clean.wallpaper?.path ? wall : null;
  const url = held && clean.bg === 'own' ? held.u : null;
  try { localStorage.setItem(PANEL_LOOK_KEY, JSON.stringify({ ...bootCache(clean, url), ...(held ? { w: held } : {}) })); } catch { /* storage blocked */ }
  return paint(clean);
}

// Forgets the kept look: the panel goes back to the default.
export function forgetLook() {
  try { localStorage.removeItem(PANEL_LOOK_KEY); } catch { /* storage blocked */ }
  return paint({ ...PANEL_DEFAULT });
}

paint();
try { window.matchMedia(DEVICE_DARK).addEventListener('change', () => paint()); } catch { /* no change events */ }
