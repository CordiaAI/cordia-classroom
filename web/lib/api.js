import { formatPhone } from './phone.mjs';
import { LOOK_KEY } from './themeBoot.mjs';
import { forgetShared, rememberShared } from './returnTo.mjs';
import { authSet, clearStudentData, dropOwner, ensureOwner, resetStudentMemory } from './browserStore.mjs';
import { clearTurns } from './tutorCrisis.mjs';
import { carriesWords, sendWords } from './crisisStay.mjs';
import { signInEnded, signedInAgain, wordsIn, wordsOnTheirWay } from './crisisSignOut.mjs';
import { cutOff, isEventStream, readTutorStream, STREAM_ACCEPT } from './tutorStream.mjs';
import { cachedRead, clearApiCache, clearsCache, isCacheable } from './apiCache.mjs';
const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
export const REQUEST_TIMEOUT_MS = 15000;
// AI generation routinely takes 20-60s. Aborting early charged students for guides they
// never received, so these routes wait up to two minutes.
export const AI_TIMEOUT_MS = 120000;
const AI_ROUTES = /^\/(generate|practice|chat|extract-file-text|render-pptx|ingest|quiz\/|nclex\/|study-aids)/;

export const LIMIT_EVENT = 'cordia:limit';
export const UPGRADE_EVENT = 'cordia:upgrade';

// Opens the global upgrade window from anywhere (buttons, locked features, banners).
export function openUpgrade(detail = {}) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(UPGRADE_EVENT, { detail }));
}

function announceLimit(resp, data) {
  if (resp.status !== 402 || typeof window === 'undefined') return;
  // apiFetch's data has already turned `detail` into its message: the plan limit's own details (feature, resets_at,
  // upgrade_tier) are in `limit`, so the upgrade window gets them too.
  const detail = data?.limit || (data?.detail && typeof data.detail === 'object' ? data.detail : { message: data?.detail });
  window.dispatchEvent(new CustomEvent(LIMIT_EVENT, { detail }));
}

const defaultTimeoutFor = path => (AI_ROUTES.test(path) ? AI_TIMEOUT_MS : REQUEST_TIMEOUT_MS);

async function fetchWithTimeout(url, options = {}) {
  const defaultTimeout = defaultTimeoutFor(String(url).replace(API, ''));
  const { timeoutMs = defaultTimeout, ...fetchOptions } = options;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  if (options.signal) options.signal.addEventListener('abort', () => controller.abort(), { once: true });
  try {
    return await fetch(url, { ...fetchOptions, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

export function getToken() {
  return typeof window !== 'undefined' ? localStorage.getItem('authToken') : null;
}

function tokenPayload(token = getToken()) {
  if (!token) return {};
  try {
    const encoded = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
  } catch {
    return {};
  }
}

function notifyAuthChanged() {
  window.postMessage({ type: 'CORDIA_AUTH_UPDATED' }, window.location.origin);
  if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('cordia:auth-changed'));
}

function tokenIdentity(token = getToken()) {
  const payload = tokenPayload(token);
  const metadata = payload.user_metadata || {};
  const combinedName = [metadata.given_name, metadata.family_name].filter(Boolean).join(' ').trim();
  return {
    userId: payload.sub || '',
    // Accounts made with SMS sign-in have a phone and no email; the phone stands in for display.
    email: payload.email || (payload.phone ? formatPhone(payload.phone) : ''),
    name: metadata.full_name || metadata.name || combinedName || '',
  };
}

export function setToken(token, email, refreshToken, name = '') {
  clearApiCache();
  const identity = tokenIdentity(token);
  const before = getToken() ? getUserId() : ''; // who was signed in until now, if anyone
  authSet('local', 'authToken', token);
  authSet('local', 'userEmail', email || identity.email || '');
  if (identity.userId) authSet('local', 'userId', identity.userId);
  const resolvedName = name || identity.name;
  if (resolvedName) authSet('local', 'userName', resolvedName);
  else localStorage.removeItem('userName');
  if (refreshToken) authSet('local', 'refreshToken', refreshToken);
  // The same student getting a new token (a phone code in settings) keeps the words still on their way; another account does not.
  signedInAgain({ sameStudent: Boolean(identity.userId) && identity.userId === before });
  // Another account's student data in this browser goes before anything of this one is read (lib/browserStore.mjs).
  ensureOwner(identity.userId || getUserId());
  notifyAuthChanged();
}

function clearLook() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && (key === LOOK_KEY || key.startsWith(`${LOOK_KEY}:`))) localStorage.removeItem(key);
    }
    localStorage.removeItem('theme');
  } catch { /* storage blocked */ }
}

export function clearAuth() {
  clearApiCache();
  localStorage.removeItem('authToken');
  localStorage.removeItem('userEmail');
  localStorage.removeItem('userId');
  localStorage.removeItem('userName');
  localStorage.removeItem('refreshToken');
  // The new shell's answer for this account (lib/newShell.mjs SHELL_CACHE).
  localStorage.removeItem('cordiaShell');
  // The school the old code kept for every account on this device (AboutYou still writes it for the other readers).
  localStorage.removeItem('cordiaSchool');
  // The look kept on this device for the account (lib/theme.js, one key per account) and the old light/dark key
  // that goes with it: the next account to sign in starts from the Cordia default, never this one's look.
  clearLook();
  // Everything of the student's kept in this browser (lib/browserStore.mjs STORE_KEYS, kind student: chats, drafts,
  // scope, Tutor and cursor state, caches), in both storage areas, and every in-memory store. This is every sign-out:
  // the menus, Settings, an expired token (apiFetch below), and another tab's (watchOtherTabs).
  clearStudentData();
  dropOwner();
  forgetShared(); // the next student here is never sent to this one's guide or invite
  // Crisis replies kept in a chat hold the student's own words: gone with the sign-in (lib/tutorCrisis.mjs).
  try { clearTurns(sessionStorage); } catch { /* storage blocked */ }
  notifyAuthChanged();
}

export function getUserEmail() {
  return typeof window !== 'undefined'
    ? localStorage.getItem('userEmail') || tokenIdentity().email
    : '';
}

// The account's verified phone (E.164 digits, no +), if it has one; from the access token.
export function getUserPhone() {
  return typeof window !== 'undefined' ? String(tokenPayload().phone || '') : '';
}

export function getRefreshToken() {
  return typeof window !== 'undefined' ? localStorage.getItem('refreshToken') || '' : '';
}

export function getUserId() {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('userId') || tokenPayload().sub || '';
}

// The signed-in account's Supabase user metadata as the token carries it (Google's name and photo address, for one).
export function getUserMetadata() {
  if (typeof window === 'undefined') return {};
  const metadata = tokenPayload().user_metadata;
  return metadata && typeof metadata === 'object' ? metadata : {};
}

export function getUserName() {
  return typeof window !== 'undefined'
    ? localStorage.getItem('userName') || tokenIdentity().name
    : '';
}

export function cacheUserIdentity(identity = {}) {
  if (typeof window === 'undefined') return;
  if (identity.user_id) { authSet('local', 'userId', identity.user_id); ensureOwner(identity.user_id); }
  if (identity.email) authSet('local', 'userEmail', identity.email);
  if (identity.name) authSet('local', 'userName', identity.name);
}

export function authHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ' + getToken()
  };
}

export function authOnlyHeaders() {
  return {
    'Authorization': 'Bearer ' + getToken()
  };
}

export function apiErrorMessage(detail, fallback = 'Something went wrong. Please try again.') {
  const message = typeof detail === 'string' ? detail.trim() : String(detail?.message || '').trim();
  if (!message) return fallback;
  if (/invalid or expired token|invalid refresh token|failed to refresh token/i.test(message)) {
    return 'Your session expired. Sign in again.';
  }
  if (/failed to fetch|networkerror|load failed|service unavailable/i.test(message)) {
    return 'Classroom could not reach the service. Check your connection and try again.';
  }
  if (/internal server error|unexpected server error/i.test(message)) {
    return 'Classroom hit a temporary problem. Please try again.';
  }
  if (/too many (requests|attempts)/i.test(message)) {
    return 'Too many requests were sent at once. Wait a moment and try again.';
  }
  return message;
}

// The request id stays on the data for support tools; students never see it in a message.
function addRequestReference(data, response) {
  if (response.ok || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  const requestId = response.headers.get('X-Request-ID');
  if (!requestId) return data;
  return { ...data, request_id: requestId };
}

export async function responseJson(response) {
  let data;
  try {
    data = await response.json();
  } catch {
    data = { detail: response.ok ? '' : 'Classroom received an unreadable response. Please try again.' };
  }
  // A plan limit's details (resets_at, upgrade_tier...) stay readable as `limit`; `detail` becomes its message.
  if (data?.detail?.code === 'limit_reached') data = { ...data, limit: data.detail };
  // A 422's list of field errors (FastAPI) stays readable as `validation`; `detail` becomes its message.
  if (Array.isArray(data?.detail)) data = { ...data, validation: data.detail };
  if (data?.detail) data = { ...data, detail: apiErrorMessage(data.detail) };
  return addRequestReference(data, response);
}

// Proactive token refresh — silently renews the token 2 min before expiry.
let _proactiveTimer = null;

function getTokenExpiry() {
  const payload = tokenPayload();
  return payload.exp ? payload.exp * 1000 : null;
}

export function scheduleProactiveRefresh() {
  if (typeof window === 'undefined') return;
  if (_proactiveTimer) clearTimeout(_proactiveTimer);
  const expiry = getTokenExpiry();
  if (!expiry) return;
  const msUntilRefresh = expiry - Date.now() - 2 * 60 * 1000; // 2 min before expiry
  const delay = Math.max(msUntilRefresh, 10000); // at least 10s from now
  _proactiveTimer = setTimeout(async () => {
    const refreshed = await tryRefreshToken();
    if (refreshed) scheduleProactiveRefresh();
    // if refresh fails, the next API call will handle it via the 401 path
  }, delay);
}

// Singleton: only one refresh request in-flight at a time so parallel
// API calls on the same page don't each fire their own refresh.
let _refreshPromise = null;

// true: renewed. false: the sign-in is over. null: the server could not be asked (no connection, an error), so nothing is known.
export async function tryRefreshToken() {
  if (_refreshPromise) return _refreshPromise;
  _refreshPromise = _doRefresh().finally(() => { _refreshPromise = null; });
  return _refreshPromise;
}

async function _doRefresh() {
  const refreshToken = localStorage.getItem('refreshToken');
  if (!refreshToken) return false;
  try {
    const resp = await fetchWithTimeout(API + '/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken })
    });
    const data = await resp.json();
    if (resp.ok && data.access_token) {
      authSet('local', 'authToken', data.access_token);
      if (data.refresh_token) authSet('local', 'refreshToken', data.refresh_token);
      notifyAuthChanged();
      return true;
    }
    return resp.status === 400 || resp.status === 401 || resp.status === 403 || resp.status === 422 ? false : null;
  } catch (e) { return null; }
}

// For binary responses (e.g. rendered PDFs) and uploads: same 401 refresh as apiFetch,
// returns the raw Response, and applies no short timeout. quietLimit: a 402 goes back to the caller
// without opening the upgrade dialog (voice mode falls back to the browser's voice instead).
export async function authorizedFetch(path, { quietLimit = false, ...options } = {}) {
  const request = () => fetch(API + path, { ...options, headers: { ...authOnlyHeaders(), ...options.headers } });
  let response = await request();
  if (response.status === 401 && await tryRefreshToken()) response = await request();
  if (response.status === 402 && !quietLimit) {
    response.clone().json().then(data => announceLimit(response, data)).catch(() => { /* no readable limit details: the caller still gets the 402 */ });
  }
  return response;
}

// Returns the response JSON, or null when the request failed. With `reportFailure`, a failed
// request returns { detail, failed: 'timeout' | 'network' } instead, so the caller can say which.
// quietLimit: a plan limit (402) returns its error to the caller without opening the upgrade dialog
// (Learn's format ladder falls back quietly instead of interrupting a round).
// withStatus: the answer also carries its HTTP status (saved chats tell 404 from 409, lib/chats.js).
// quiet: a failure is not logged to the console (background polls that simply try again, lib/tutorStatus.mjs).
// Reads of read-mostly screens are served from a one-minute memory cache (lib/apiCache.mjs); pass
// cache: 'no-store' to always ask the server. A successful write clears that cache.
export async function apiFetch(path, options = {}) {
  if (typeof window === 'undefined') return null;
  const method = options.method || 'GET';
  const words = carriesWords(method, path) ? wordsIn(path, options.body) : null;
  if (!getToken()) {
    if (words) wordsOnTheirWay(words, null); // sent as the page leaves for the sign-in page: read there and then
    return null;
  }
  if (options.cache !== 'no-store' && isCacheable(method, path)) {
    // Shared by every screen that asks, so no one caller's abort signal may cancel it.
    return cachedRead(`${getUserId() || ''} ${path}`, () => request(path, { ...options, signal: undefined }));
  }
  // `screened`: these words had their crisis screen already, so no page waits for this call.
  const { screened, ...sent } = options;
  if (method === 'DELETE') sent.keepalive = true; // it is still sent when the page is closed or reloaded right after
  const call = request(path, sent);
  // The request's own timeout ends with the headers. Twice that, for a retry after a 401, is the longest pages wait for it.
  const longest = 2 * (sent.timeoutMs || defaultTimeoutFor(path)) + 2000;
  // Words the full screen has read already get only the word screen again: the soft list alone never overrules it.
  if (words) wordsOnTheirWay(screened ? { ...words, light: false } : words, call);
  const { data, ok } = await (carriesWords(method, path) && !screened ? sendWords(call, longest) : call);
  if (ok && clearsCache(method, path)) clearApiCache();
  return data;
}

let endedAccount = []; // the id and email whose sign-in ended on this page; gone with the page load that follows

// One request with the 401 refresh; resolves to { data, ok } (ok: the server answered 2xx).
// live: the Tutor's answer may come as it is written (lib/tutorStream.mjs); the resolved data is the same as without it.
async function request(path, { reportFailure = false, quietLimit = false, withStatus = false, quiet = false, live = null, ...options } = {}) {
  const asker = getUserId() ? [getUserId(), getUserEmail()] : []; // read now: another tab may sign out before the answer
  try {
    if (live) options.headers = { Accept: STREAM_ACCEPT, ...options.headers };
    let resp = await fetchWithTimeout(API + path, {
      ...options,
      headers: { ...authHeaders(), ...options.headers }
    });

    // Auto-refresh on 401
    if (resp.status === 401) {
      const refreshed = await tryRefreshToken();
      if (refreshed) {
        resp = await fetchWithTimeout(API + path, {
          ...options,
          headers: { ...authHeaders(), ...options.headers }
        });
      } else if (refreshed === null) {
        throw new Error('the sign-in could not be renewed'); // no connection, not a sign-out: said as such below
      } else {
        signInEnded(); // a crisis nobody has read yet: the sign-in page shows the reply
        if (asker.length) endedAccount = asker; // a request sent after the first one ended here has none
        clearAuth();
        rememberShared(window.location.pathname, Date.now(), endedAccount); // on a shared guide or invite: back to it after signing in again
        window.location.href = '/';
        return { data: null, ok: false };
      }
    }

    if (live && isEventStream(resp)) {
      resp = await readTutorStream(resp, live);
      if (!resp) return { ok: false, data: cutOff() };
    }
    const data = await responseJson(resp);
    if (!quietLimit) announceLimit(resp, data);
    else if (resp.status === 402 && data && typeof data === 'object') data.limit_reached = true;
    if (withStatus && data && typeof data === 'object' && !Array.isArray(data)) data.httpStatus = resp.status;
    return { data, ok: resp.ok };
  } catch (e) {
    if (!quiet) console.error('API fetch error:', path, e);
    if (!reportFailure) return { data: null, ok: false };
    return {
      ok: false,
      data: e?.name === 'AbortError'
        ? { failed: 'timeout', detail: 'Classroom took too long to answer.' }
        : { failed: 'network', detail: "Couldn't reach Classroom. Check your connection and try again." },
    };
  }
}

// Another tab signed out, or signed in as someone else: this tab's own session storage and memory go too, and it
// leaves for the sign-in page (signed out) or reloads as the new account (pages/_app.js installs it once).
export function watchOtherTabs() {
  if (typeof window === 'undefined') return () => {};
  const onStorage = event => {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
    const cleared = event.key === null;
    const signedOut = cleared || (event.key === 'authToken' && !event.newValue);
    const switched = event.key === 'userId' && Boolean(event.newValue) && event.newValue !== event.oldValue;
    if (!signedOut && !switched) return;
    if (signedOut) signInEnded();
    else signedInAgain();
    clearStudentData({ areas: ['session'] });
    if (signedOut) { dropOwner(); forgetShared(); }
    resetStudentMemory();
    if (signedOut || !getToken()) window.location.assign('/');
    else window.location.reload();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

// At load: the student data in this browser belongs to whoever is signed in, or it goes (lib/browserStore.mjs).
if (typeof window !== 'undefined') { try { if (getToken()) { signedInAgain(); ensureOwner(getUserId()); } } catch { /* storage blocked */ } }
