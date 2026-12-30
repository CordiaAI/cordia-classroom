import { authSet, storeGet, storeRemove } from './browserStore.mjs';
import { AGE_BLOCK_KEY } from './age.mjs';
import { idHash } from './firstRun.mjs';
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

// Whose it is, once that is known (an expired sign-in, an address an email went to): a short hash, never the id or email.
const whose = value => idHash(String(value).trim().toLowerCase());
// The account now signed in is that one (setToken in lib/api.js has just written both). Not known yet: anyone's.
const theirs = who => !who || ['userId', 'userEmail'].some(key => { const value = storeGet('local', key); return value && who.includes(whose(value)); });

// What is kept, if it is still good. Checked again on the way out: storage can be edited or out of date.
function readShared(area, longest, now) {
  try {
    const kept = JSON.parse(storeGet(area, SHARED));
    const known = kept.who === undefined || Array.isArray(kept.who);
    return known && kept.until > now && kept.until <= now + longest && safeSharedPath(kept.path) ? kept : null;
  } catch { return null; }
}

// Kept in this tab, so it survives Google's redirect, a cancelled try and a retry. The latest page opened wins.
// account: the id and email whose sign-in ended here, so a different student signing in next goes to the app's home
// instead. Once a page is someone's it stays theirs, also when Back opens it again signed out.
export function rememberShared(value, now = Date.now(), account = []) {
  const path = safeSharedPath(value);
  if (!path || storeGet('local', AGE_BLOCK_KEY) === '1') return null; // under 13: no account to come back with
  const before = readShared('session', TAB_MS, now);
  const known = account.filter(Boolean).map(whose);
  const who = known.length ? known : before?.path === path ? before.who : undefined;
  return authSet('session', SHARED, JSON.stringify({ path, until: now + TAB_MS, who })) ? path : null;
}

// A confirmation or reset email opens a new tab, which can't see this one's storage: an hour's copy for the browser.
// From here on both are for the account with that email only. A page that is already someone else's is left as theirs.
export function keepSharedForEmail(address, now = Date.now()) {
  const kept = readShared('session', TAB_MS, now);
  if (!kept || !address || (kept.who && !kept.who.includes(whose(address)))) return;
  const who = kept.who || [whose(address)];
  authSet('session', SHARED, JSON.stringify({ ...kept, who }));
  authSet('local', SHARED, JSON.stringify({ path: kept.path, until: now + EMAIL_MS, who }));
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
  const kept = [readShared('session', TAB_MS, now), readShared('local', EMAIL_MS, now)].find(one => one && theirs(one.who));
  forgetShared();
  return kept ? kept.path : null;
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
