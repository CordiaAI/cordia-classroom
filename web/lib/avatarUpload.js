// Profile photo: the browser side of the upload. The photo is opened (HEIC too, in browsers that can't open it
// themselves; lib/photoPrep.js), turned the right way up, cropped to a centred square, drawn at 512 px and saved
// as WebP (its camera data is not carried over). It then goes straight to the private "avatars" bucket through a
// one-time signed upload link from /api/avatar.
import { authHeaders } from './api';
import { SUPABASE_PUBLISHABLE_KEY } from './supabase';
import { AVATAR_MAX_BYTES, AVATAR_SIDE, AVATAR_STORED_MAX_BYTES, AVATAR_TYPES } from './avatar.mjs';
import { HEIC_NAME, openPhoto, webp } from './photoPrep.js';

// Some browsers give a HEIC photo no type at all: go by its name.
const isPhoto = file => AVATAR_TYPES.includes(file.type) || (!file.type && HEIC_NAME.test(file.name || ''));

// File -> the square WebP to store.
export async function prepareAvatar(file) {
  if (!file || !isPhoto(file)) throw new Error('Choose a JPG, PNG, HEIC or WebP photo.');
  if (file.size > AVATAR_MAX_BYTES) throw new Error('That photo is over 10 MB. Try a smaller one.');
  const bitmap = await openPhoto(file);
  try {
    const crop = Math.min(bitmap.width, bitmap.height);
    const side = Math.max(1, Math.min(AVATAR_SIDE, crop));
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white'; // a see-through PNG sits on white
    context.fillRect(0, 0, side, side);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, (bitmap.width - crop) / 2, (bitmap.height - crop) / 2, crop, crop, 0, 0, side, side);
    const blob = await webp(canvas, 0.86).catch(() => null);
    if (!blob) throw new Error("That photo couldn't be read. Try another one.");
    if (blob.size > AVATAR_STORED_MAX_BYTES) throw new Error("That photo couldn't be made small enough. Try another one.");
    return blob;
  } finally {
    bitmap.close?.();
  }
}

async function post(body) {
  const response = await fetch('/api/avatar', { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) }).catch(() => null);
  const data = response ? await response.json().catch(() => ({})) : {};
  return { ok: Boolean(response?.ok), data };
}

// Stores a prepared photo: a signed upload link, the photo straight to storage, then the server checks what arrived
// and removes the student's previous photo. Returns { path, url, expiresAt }. `keep` is the photo in use now.
export async function uploadAvatar(blob, keep = '') {
  const failed = "The photo didn't upload. Try again.";
  const started = await post({ step: 'start', ...(keep ? { keep } : {}) });
  if (!started.ok || !started.data.path || !started.data.uploadUrl) throw new Error(started.data.detail || failed);
  const put = await fetch(started.data.uploadUrl, {
    method: 'PUT',
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'content-type': 'image/webp', 'x-upsert': 'false', 'cache-control': 'max-age=31536000' },
    body: blob,
  }).catch(() => null);
  if (!put?.ok) throw new Error(failed);
  const finished = await post({ step: 'finish', path: started.data.path });
  if (!finished.ok || !finished.data.path || !finished.data.url) throw new Error(finished.data.detail || failed);
  return finished.data;
}

// A fresh signed link for the student's own photo: { url, expiresAt }, { gone: true } when the photo isn't there (or
// photos aren't set up), or null when it couldn't be asked just now (offline, signed out a moment, a server error).
export async function fetchAvatarLink(path) {
  const response = await fetch(`/api/avatar?path=${encodeURIComponent(path)}`, { headers: authHeaders(), cache: 'no-store' }).catch(() => null);
  if (response && (response.status === 404 || response.status === 503)) return { gone: true };
  if (!response?.ok) return null;
  const data = await response.json().catch(() => ({}));
  return data.url ? data : null;
}

// Deletes the student's photo from storage.
export async function removeAvatar() {
  const response = await fetch('/api/avatar', { method: 'DELETE', headers: authHeaders(), keepalive: true }).catch(() => null);
  if (!response?.ok) throw new Error("The photo couldn't be removed. Try again.");
}
