import { authSet, storeGet, storeRemove } from './browserStore.mjs';
import { AGE_BLOCK_KEY } from './age.mjs';
// Sign-in round trips: Cordia Assistant, which Classroom serves at /assistant (a separate
// Next.js app behind a rewrite in next.config.js), and the consent page a connected app (Claude,
// say) opens. Both send signed-out students to /login?next=...; after sign-in they go back there
// with a full page load.
const KEY = 'cordiaReturnTo';

export function safeReturnTo(value) {
  if (typeof value !== 'string') return null;
  if (/^\/assistant(\/[\w\-/]*)?(\?[\w=&%-]*)?$/.test(value)) return value;
  if (/^\/oauth\/consent\?authorization_id=[\w-]{1,128}$/.test(value)) return value;
  return null;
}

// Kept in sessionStorage so it survives the Google OAuth redirect.
export function rememberReturnTo(value) {
  const path = safeReturnTo(value);
  if (path) authSet('session', KEY, path);
  return path;
}

export function takeReturnTo() {
  const path = safeReturnTo(storeGet('session', KEY));
  storeRemove('session', KEY);
  return path;
}

// ---- Shared guides and classroom invites ----
// A signed-out visitor who opens /sets/<guide id> or /join/<token> comes back to it after signing up or in. Kept apart
// from the list above on purpose: only Cordia's own pages save one. It is never read from ?next=, so a link can't
// choose it, and never put in an address, where request logs and analytics would see the id or the token. It is an
// address, not access: the page asks the server again as the new account, and nothing is joined or copied.
const SHARED = 'cordiaSharedReturn';
const TAB_MS = 24 * 60 * 60 * 1000;
const EMAIL_MS = 60 * 60 * 1000;
const GUIDE = /^\/sets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVITE = /^\/join\/[A-Za-z0-9_-]{8,64}$/;

export function safeSharedPath(value) {
  return typeof value === 'string' && (GUIDE.test(value) || INVITE.test(value)) ? value : null;
}

// The kept address if it is still good. Checked again on the way out: storage can be edited or out of date.
function readShared(area, longest, now) {
  try {
    const kept = JSON.parse(storeGet(area, SHARED));
    return kept.until > now && kept.until <= now + longest ? safeSharedPath(kept.path) : null;
  } catch { return null; }
}

// Kept in this tab, so it survives Google's redirect, a cancelled try and a retry. The latest page opened wins.
export function rememberShared(value, now = Date.now()) {
  const path = safeSharedPath(value);
  if (!path || storeGet('local', AGE_BLOCK_KEY) === '1') return null; // under 13: no account to come back with
  return authSet('session', SHARED, JSON.stringify({ path, until: now + TAB_MS })) ? path : null;
}

// A confirmation or reset email opens a new tab, which can't see this one's storage: an hour's copy for the browser.
export function keepSharedForEmail(now = Date.now()) {
  const path = readShared('session', TAB_MS, now);
  if (path) authSet('local', SHARED, JSON.stringify({ path, until: now + EMAIL_MS }));
}

export function forgetShared() {
  storeRemove('session', SHARED);
  storeRemove('local', SHARED);
}

// An email copy nobody came back for doesn't stay past its hour (components/PublicPage.js, on every signed-out page).
export function sweepShared(now = Date.now()) {
  if (!readShared('local', EMAIL_MS, now)) storeRemove('local', SHARED);
}

export function takeShared(now = Date.now()) {
  const path = readShared('session', TAB_MS, now) || readShared('local', EMAIL_MS, now);
  forgetShared();
  return path;
}

// After a sign-in: where to go, once, as the step that goes there, or null for the app's home. The Assistant or a
// connected app asked for this very sign-in, so its page comes before a guide opened earlier.
export function takeDestination() {
  const asked = takeReturnTo();
  const shared = takeShared();
  if (asked) return () => window.location.assign(asked);
  // replace: Back from the guide must not reopen the sign-in page.
  return shared ? () => window.location.replace(shared) : null;
}
