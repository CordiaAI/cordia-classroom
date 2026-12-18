// The account avatar's photo, for every place it shows (the top bar, the sidebar's account row, Settings › Account):
// the student's own photo, else their Google photo, else none (the caller shows initials). lib/avatar.mjs.
//
// The own photo is private: the browser reads it through a signed link (pages/api/avatar.js, a week long) kept on
// this device per account under cordiaAvatar:<user> { p: path, u: link, e: expiry ms }, a student key cleared at
// sign-out. A link with less than a day left is asked for again. A photo that fails to load is skipped for the rest
// of the page's life, so a dead link or a Google refusal falls back without a broken image.
import { useEffect, useState } from 'react';
import { getUserId, getUserMetadata } from './api';
import { googlePhoto, isAvatarPath } from './avatar.mjs';
import { onStudentReset, storeGet, storeRemove, studentSet } from './browserStore.mjs';
import { getProgress, updateProgress, useProgress } from './progress';
import { fetchAvatarLink } from './avatarUpload.js';

const DAY = 24 * 60 * 60 * 1000;
const EVENT = 'cordia:avatar-link';
const failed = new Set();
const missing = new Set(); // saved photos the server had no link for (removed elsewhere, not set up)
const asking = new Map(); // path -> the link request in flight
const links = new Map(); // path -> { u, e }: the links this page knows, also where the browser's storage is blocked
const RETRY_MS = 5000; // a link that couldn't be asked for (offline, a server error) is asked for again after this,
const RETRIES = 3; // at most this many times on one page
const tries = new Map(); // path -> links asked for that failed
onStudentReset(() => { failed.clear(); missing.clear(); asking.clear(); links.clear(); tries.clear(); });

const cacheKey = () => (getUserId() ? `cordiaAvatar:${getUserId()}` : '');

function cachedLink(path) {
  const key = cacheKey();
  if (!key || !path) return '';
  const fresh = saved => saved && typeof saved.u === 'string' && saved.e - Date.now() > DAY;
  const known = links.get(path);
  if (fresh(known)) return known.u;
  try {
    const saved = JSON.parse(storeGet('local', key) || 'null');
    return saved && saved.p === path && fresh(saved) ? saved.u : '';
  } catch {
    return '';
  }
}

// Forgets a link that didn't load, so the next look asks for a fresh one.
function forgetLink(path) {
  links.delete(path);
  const key = cacheKey();
  if (!key) return;
  try { if (JSON.parse(storeGet('local', key) || 'null')?.p === path) storeRemove('local', key); } catch { /* storage blocked */ }
}

function announce() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

// Keeps a link the upload just returned, so the new photo shows at once everywhere.
export function keepAvatarLink({ path, url, expiresAt }) {
  const key = cacheKey();
  if (isAvatarPath(path) && url) links.set(path, { u: url, e: expiresAt });
  if (key && isAvatarPath(path) && url) studentSet('local', key, JSON.stringify({ p: path, u: url, e: expiresAt }));
  failed.delete(url);
  missing.delete(path);
  announce();
}

// Saves the photo on the account ({ path } or null for none). Removing also forgets the link on this device.
export function setAvatarPath(path) {
  if (!path) {
    const key = cacheKey();
    if (key) storeRemove('local', key);
  }
  updateProgress(() => ({ avatar: path ? { path } : null }));
  announce();
}

export const avatarPath = (progress = getProgress()) => {
  const path = progress?.avatar?.path;
  const id = getUserId();
  return isAvatarPath(path) && id && path.startsWith(`${id.toLowerCase()}/`) ? path : '';
};

function askForLink(path) {
  if (asking.has(path)) return asking.get(path);
  const request = fetchAvatarLink(path).then(link => {
    if (link?.url && avatarPath() === path) { asking.delete(path); keepAvatarLink({ path, ...link }); }
    else if (link?.gone) { asking.delete(path); missing.add(path); announce(); }
    // Couldn't ask just now: stay on initials (never a wrong photo) and try once more a little later.
    else {
      tries.set(path, (tries.get(path) || 0) + 1);
      if (tries.get(path) < RETRIES) setTimeout(() => { asking.delete(path); announce(); }, RETRY_MS);
    }
    return link;
  });
  asking.set(path, request);
  return request;
}

// { src, own, google, onError }: src is '' when the caller should show initials.
export function useAvatar() {
  const progress = useProgress();
  const [tick, setTick] = useState(0);
  const [google, setGoogle] = useState('');
  useEffect(() => {
    const refresh = () => { setGoogle(googlePhoto(getUserMetadata())); setTick(tick => tick + 1); };
    refresh();
    window.addEventListener(EVENT, refresh);
    window.addEventListener('cordia:auth-changed', refresh);
    return () => { window.removeEventListener(EVENT, refresh); window.removeEventListener('cordia:auth-changed', refresh); };
  }, []);
  const path = avatarPath(progress);
  const own = path ? cachedLink(path) : '';
  useEffect(() => { if (path && !own && !missing.has(path)) askForLink(path); }, [path, own, tick]);
  const usable = url => Boolean(url) && !failed.has(url);
  // A saved photo whose link isn't here yet shows initials for that moment, never the Google photo first; one that
  // can't be read falls back to the Google photo.
  const ownGone = path && (missing.has(path) || (own && failed.has(own)));
  const src = path && !ownGone ? own : (usable(google) ? google : '');
  const onError = () => {
    if (!src) return;
    failed.add(src);
    if (src === own) forgetLink(path);
    setTick(tick => tick + 1);
  };
  return { src, own: Boolean(path), google: usable(google), onError };
}
