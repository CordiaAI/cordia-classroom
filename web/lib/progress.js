import { useEffect, useState } from 'react';
import { getToken, getUserId } from './api';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabase';
import { onStudentReset, studentSet } from './browserStore.mjs';

// Walkthrough, feature-use and Grove progress, saved per student on the server in
// their Supabase account metadata (key "cordia"), with a local copy for speed and
// offline use. It rides in the access token, so it stays small (no logs here).
const EMPTY = { v: 1, at: 0, theme: null, look: null, wt: null, day1Status: null, done: [], used: [], tips: [], grove: {}, rings: {}, freeze: [], first: 0, review: null, storeLine: 0, prefs: {} };
const LOCAL = 'cordiaProgress';
// When this account was created: Supabase's own `created_at`, read with the account below and kept on this device,
// one value per account under its own key (named like the progress copy), so the look can tell an existing account
// from a new one before the network answers (lib/theme.js, lib/themeSettings.mjs NEW_ACCOUNT_CUTOFF). The value is
// the creation time alone: no user id is stored in it. Not part of `state`: it is not ours to write and it must not
// ride in the token. ACCOUNT_OLD held { id, created } in one shared slot; it is read once to carry the time over,
// then removed.
const ACCOUNT = 'cordiaAccount';
const ACCOUNT_OLD = 'cordiaAccount';
let state = { ...EMPTY };
let loadedFor = '';
// The account whose server copy has answered (or failed to) at least once on this page.
let readFor = '';
let saveTimer = null;
let saving = null; // the save on its way, for a sign-out to wait on
// The account whose server copy has been read and merged on this page (readFor is also set when the read failed).
let mergedFor = '';
const RETRY_MS = [5000, 20000, 60000]; // a save that couldn't reach the account
const listeners = new Set();
// The look as it was before the changes here that the account doesn't have yet; null when it has them all.
let lookBase = null;
// A look another tab of this browser picked. That tab has already written it to the cache both share (lib/theme.js), maybe
// a newer one since (a slider being dragged), so it is not written there again from here.
let tabLook = null;
export function lookFromTab() { return Boolean(tabLook) && state.look === tabLook; }

// Signed out, or another account: the copy in memory is nobody's (lib/browserStore.mjs). A save still waiting for
// the old account is dropped, and the next read loads the account signed in then.
onStudentReset(() => {
  clearTimeout(saveTimer);
  saveTimer = null;
  state = { ...EMPTY };
  loadedFor = '';
  readFor = '';
  mergedFor = '';
  lookBase = null;
  tabLook = null;
  publish();
});
// Another tab of this browser changed the sidebar, the profile photo or the look: this tab shows it, and won't write its old one back.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('storage', event => {
  if (!event.newValue || event.key !== localKey() || event.key !== loadedFor) return;
  try {
    const before = state.look;
    takeOwn(JSON.parse(event.newValue));
    if (state.look !== before) tabLook = state.look;
  } catch { /* not ours to read */ }
});
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('cordia:auth-changed', () => { if (getUserId() && localKey() !== loadedFor) loadProgress(); });

function localKey() {
  const id = getUserId();
  return id ? `${LOCAL}:${id}` : '';
}

function accountKey() {
  const id = getUserId();
  return id ? `${ACCOUNT}:${id}` : '';
}

function publish() {
  listeners.forEach(notify => notify(state));
}

// The profile photo ({ path } in the "avatars" bucket, lib/avatar.mjs), what the student keeps in the sidebar
// (lib/navItems.mjs) and the "Make it yours" look (lib/themeSettings.mjs, one small object) each carry the time they were last set (`set`), so another page's unrelated save can't bring an old
// one back: the copy set last wins, null included (a photo removed, a sidebar reset). Copies saved before `set` existed
// go by which changed last, and a copy that never held one has no say (nor one whose look is empty: a look is reset, never removed).
const OWN_TIME = ['avatar', 'nav', 'look'];
const holds = (copy, key) => Boolean(copy) && key in copy && (key !== 'look' || Boolean(copy.look));
function own(a, b) {
  const out = {};
  const set = {};
  for (const key of OWN_TIME) {
    const [first, second] = [a, b].map(copy => (holds(copy, key) ? { value: copy[key] ?? null, set: copy.set?.[key] || 0, at: copy.at || 0 } : null));
    if (!first && !second) continue;
    const last = !first || (second && (second.set - first.set || second.at - first.at) >= 0) ? second : first;
    out[key] = last.value;
    if (last.set) set[key] = last.set;
  }
  return Object.keys(set).length ? { ...out, set } : out;
}

// The look when it changed both here and on another device: each choice that only one side changed keeps that change,
// and one that both changed goes to the side that set its look last. Values that only make sense together move together.
// Compared by value with the keys in one order: the account hands an object back with its keys sorted.
const sorted = value => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value ?? null);
const sameValue = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const LOOK_PARTS = [['accent', 'customAccent'], ['bg', 'wallpaper'], ['font'], ['size'], ['appearance'], ['glass'], ['look']];
function joinLooks(base, mine, theirs, theirsLast) {
  const out = { ...mine };
  for (const part of LOOK_PARTS) {
    const same = (a, b) => part.every(key => sameValue(a[key], b[key]));
    if (same(mine, theirs) || same(theirs, base) || (!same(mine, base) && !theirsLast)) continue;
    for (const key of part) out[key] = theirs[key] ?? null;
  }
  return out;
}
// The account's copy with its look joined to the changes made here, so taking either side's look keeps both.
function withJoinedLook(server) {
  if (!lookBase || !state.look || !server?.look) return server;
  const theirs = server.set?.look || 0;
  const mine = state.set?.look || 0;
  const look = joinLooks(lookBase, state.look, server.look, theirs > mine);
  // Later than either side it differs from, so that side's own copy doesn't count as newer than the two together.
  const last = Math.max(theirs, mine) + (sameValue(look, server.look) && sameValue(look, state.look) ? 0 : 1);
  return { ...server, look, set: { ...server.set, look: last } };
}

function takeOwn(copy) {
  const next = own(state, copy);
  const same = OWN_TIME.every(key => JSON.stringify(next[key]) === JSON.stringify(state[key]));
  state = { ...state, ...next }; // the same choice set again later still brings its later time
  if (!same) publish();
}

function merge(a, b) {
  const union = (x = [], y = []) => [...new Set([...x, ...y])];
  const maxMap = (x = {}, y = {}) => {
    const out = { ...x };
    for (const [key, value] of Object.entries(y)) out[key] = Math.max(out[key] || 0, value || 0);
    return out;
  };
  // Scalar fields (the active walkthrough) come from whichever copy changed last.
  const newer = (b?.at || 0) >= (a?.at || 0) ? b : a;
  return {
    ...EMPTY,
    ...a,
    ...b,
    at: Math.max(a?.at || 0, b?.at || 0),
    wt: newer?.wt ?? null,
    theme: newer?.theme ?? a?.theme ?? b?.theme ?? null,
    ...own(a, b),
    day1Status: a?.day1Status || b?.day1Status || null,
    done: union(a?.done, b?.done),
    used: union(a?.used, b?.used),
    tips: union(a?.tips, b?.tips),
    grove: maxMap(a?.grove, b?.grove),
    rings: maxMap(a?.rings, b?.rings),
    freeze: union(a?.freeze, b?.freeze).slice(-12),
    first: Math.min(...[a?.first, b?.first].filter(Boolean), Date.now()),
    // Study settings ({ feedback: { quiz, timed }, print }): each one from whichever copy changed last.
    prefs: { ...(a?.prefs || {}), ...(b?.prefs || {}), ...(newer?.prefs || {}) },
    // The review prompt: { asked, next, rated }. Once rated on any device it never shows again.
    review: (a?.review?.rated && a.review) || (b?.review?.rated && b.review) || newer?.review || a?.review || b?.review || null,
    // When the Chrome Web Store review line was shown (components/StoreReviewLine.js). Once shown on
    // any device, never again.
    storeLine: Math.max(a?.storeLine || 0, b?.storeLine || 0),
  };
}

async function remote(method, body) {
  const token = getToken();
  if (!token) return null;
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method,
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export function getProgress() {
  return state;
}

// The signed-in account's creation time as an ISO string, or '' when it is not known yet (never loaded on this
// device, or another account's copy). Unknown is treated as an existing account.
export function accountCreatedAt() {
  const key = accountKey();
  if (!key) return '';
  try {
    const saved = localStorage.getItem(key);
    if (typeof saved === 'string' && saved) return saved;
    return carryOverOldCopy(key);
  } catch {
    return '';
  }
}

// A device that already holds the old shared copy ({ id, created }) keeps the creation time it knew for the
// signed-in account, so a new account is not shown Light until the network answers. The old key is removed.
function carryOverOldCopy(key) {
  let created = '';
  try {
    const old = JSON.parse(localStorage.getItem(ACCOUNT_OLD) || 'null');
    if (old && old.id === getUserId() && typeof old.created === 'string') created = old.created;
    localStorage.removeItem(ACCOUNT_OLD);
    if (created) studentSet('local', key, created);
  } catch { /* storage blocked */ }
  return created;
}

// True once the signed-in account's own copy on this device is read (a look saved here is known from then on).
export function progressLoaded() {
  const key = localKey();
  return Boolean(key) && loadedFor === key;
}

// True once the account's server copy has answered (or failed) on this page: only then can "no saved look" be
// believed. lib/theme.js waits for it before it gives an account the default look.
export function progressRead() {
  const key = localKey();
  return Boolean(key) && readFor === key;
}

export async function loadProgress() {
  const key = localKey();
  if (!key || loadedFor === key) return state;
  loadedFor = key;
  let local = null;
  try { local = JSON.parse(localStorage.getItem(key) || 'null'); } catch {}
  state = merge(EMPTY, local);
  publish();
  const user = await remote('GET');
  // Signed out or switched while the account answered: this answer is not the account signed in now.
  if (localKey() !== key || loadedFor !== key) return state;
  readFor = key;
  if (user) mergedFor = key;
  const server = user?.user_metadata?.cordia;
  const id = getUserId();
  const createdKey = accountKey();
  let created = false;
  if (id && createdKey && typeof user?.created_at === 'string' && user.created_at && (!user.id || user.id === id) && accountCreatedAt() !== user.created_at) {
    created = studentSet('local', createdKey, user.created_at);
  }
  if (server) {
    // A choice made here that never reached the account (no connection, the page closed) is sent now.
    const unsent = OWN_TIME.some(name => (state.set?.[name] || 0) > (server.set?.[name] || 0));
    state = merge(state, withJoinedLook(server));
    if (unsent && !saveTimer) saveSoon(key, 1500);
    studentSet('local', key, JSON.stringify(state));
  } else if (created || !state.look) {
    state = { ...state }; // a new object, so the look re-reads the account it now knows (or knows has no saved look)
  }
  if (server || created || !state.look) publish();
  if (!state.first) updateProgress(current => ({ ...current, first: Date.now() }));
  return state;
}

export function updateProgress(change) {
  const patch = change(state);
  const at = Date.now();
  if (patch.look && patch.look !== state.look && !lookBase) lookBase = state.look;
  const changed = OWN_TIME.filter(key => key in patch && patch[key] !== state[key]);
  state = { ...state, ...patch, at };
  // Always later than the choice it replaces, also when that one came from a device whose clock runs ahead.
  if (changed.length) state.set = { ...state.set, ...Object.fromEntries(changed.map(key => [key, Math.max(at, (state.set?.[key] || 0) + 1)])) };
  const key = localKey();
  if (key) studentSet('local', key, JSON.stringify(state));
  publish();
  saveSoon(key, 1500);
}

// Saved for the account it belongs to: a save still pending when the account changes is never sent with the next
// account's token.
function saveSoon(key, wait, tries = 0) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; startSave(key, tries); }, wait);
}

function startSave(key, tries) {
  const run = save(key, tries).finally(() => { if (saving === run) saving = null; });
  saving = run;
  return run;
}

// The account's copy is read first: until it has been, this page doesn't know what it would write over, and after that
// another device may have changed the photo, the sidebar or the look. If it can't be reached, the save waits and tries again.
async function save(key, tries = 0) {
  if (!key || localKey() !== key) return;
  const user = await remote('GET');
  if (localKey() !== key || loadedFor && loadedFor !== key) return;
  const server = user?.user_metadata?.cordia;
  if (user && server) {
    const joined = withJoinedLook(server);
    if (mergedFor === key) takeOwn(joined);
    else { state = merge(state, joined); publish(); }
    studentSet('local', key, JSON.stringify(state));
  }
  if (user) mergedFor = key;
  const sent = state.look;
  const saved = user && await remote('PUT', { data: { cordia: state } });
  if (saved && lookBase && localKey() === key) lookBase = sameValue(state.look, sent) ? null : sent;
  if (!saved && !saveTimer && localKey() === key && tries < RETRY_MS.length) saveSoon(key, RETRY_MS[tries], tries + 1);
}

// A sign-out the student clicked (lib/signOut.js): a change still waiting is sent now, and one on its way is waited for,
// for at most `ms`.
export async function flushProgress(ms) {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    startSave(localKey(), RETRY_MS.length);
  }
  if (saving) await Promise.race([saving, new Promise(resolve => setTimeout(resolve, ms))]);
}

export function useProgress() {
  const [current, setCurrent] = useState(state);
  useEffect(() => {
    listeners.add(setCurrent);
    setCurrent(state);
    loadProgress();
    return () => listeners.delete(setCurrent);
  }, []);
  return current;
}

// Clears a tick that was set without real use (older builds ticked Calendar on opening the page).
export function unmarkUsed(feature) {
  if (!feature || !state.used.includes(feature)) return;
  updateProgress(current => ({ used: current.used.filter(item => item !== feature) }));
}

export function markUsed(feature) {
  if (!feature || state.used.includes(feature)) return;
  updateProgress(current => ({ used: [...current.used, feature] }));
}

// A study setting saved on the account (and in this browser): the "Show if I'm right" choice per
// mode, the last printable-quiz format. Small values only: the whole state rides in the token.
export function getPref(key, fallback) {
  const value = state.prefs?.[key];
  return value === undefined ? fallback : value;
}

export function setPref(key, value) {
  updateProgress(current => ({ prefs: { ...(current.prefs || {}), [key]: value } }));
}

// Grove: minutes per guide (first 8 characters of the id keep the token small).
export function groveKey(guideId) {
  return String(guideId || '').slice(0, 8);
}

export function addGrowth(guideId, minutes) {
  if (!guideId || !(minutes > 0)) return;
  const key = groveKey(guideId);
  updateProgress(current => ({ grove: { ...current.grove, [key]: Math.round(((current.grove[key] || 0) + minutes) * 10) / 10 } }));
}

export function addRing(guideId) {
  if (!guideId) return 0;
  const key = groveKey(guideId);
  const next = (state.rings[key] || 0) + 1;
  updateProgress(current => ({ rings: { ...current.rings, [key]: next } }));
  return next;
}
