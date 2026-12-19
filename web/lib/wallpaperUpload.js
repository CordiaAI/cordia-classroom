// "Your own" background (W1): the browser side of the upload. The photo is checked, opened (HEIC too, in browsers
// that can't open it themselves), turned the right way up, shrunk to at most 2560 px, flattened onto white and saved
// as WebP in every browser (its camera data is not carried over). It then goes straight to the private "wallpapers"
// bucket through a one-time signed upload link from /api/wallpaper, so Vercel's 4.5 MB request limit never applies.
import { authHeaders } from './api';
import { SUPABASE_PUBLISHABLE_KEY } from './supabase';
import { HEIC_NAME, openPhoto, webp } from './photoPrep.js';
import { WALLPAPER_MAX_BYTES, WALLPAPER_MAX_WIDTH, WALLPAPER_STORED_MAX_BYTES, WALLPAPER_TYPES } from './wallpaper.mjs';

const isPhoto = file => WALLPAPER_TYPES.includes(file.type) || (!file.type && HEIC_NAME.test(file.name || ''));

// File -> { blob: the WebP to store, width, height }.
export async function prepareWallpaper(file) {
  if (!file || !isPhoto(file)) throw new Error('Choose a JPG, PNG, HEIC or WebP photo.');
  if (file.size > WALLPAPER_MAX_BYTES) throw new Error('That photo is over 10 MB. Try a smaller one.');
  const bitmap = await openPhoto(file);
  try {
    return await encodePhoto(bitmap);
  } finally {
    bitmap.close?.();
  }
}

async function encodePhoto(bitmap) {
  const canvas = document.createElement('canvas');
  const draw = side => {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = 'white'; // a see-through PNG sits on white, so nothing behind it shows through the gaps
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  };
  draw(WALLPAPER_MAX_WIDTH);

  // Full size first, stepping quality down until it fits what the bucket takes. A 2560 px WebP is almost always
  // well under it at the first step; only a photo that is still too big at the lowest quality is drawn smaller.
  let blob = null;
  for (const [side, quality] of [[WALLPAPER_MAX_WIDTH, 0.82], [WALLPAPER_MAX_WIDTH, 0.72], [WALLPAPER_MAX_WIDTH, 0.62], [WALLPAPER_MAX_WIDTH, 0.52], [2048, 0.6]]) {
    if (side !== canvas.width && side < WALLPAPER_MAX_WIDTH) draw(side);
    blob = await webp(canvas, quality).catch(() => null);
    if (blob && blob.size <= WALLPAPER_STORED_MAX_BYTES) break;
  }
  if (!blob) throw new Error("That photo couldn't be read. Try another one.");
  if (blob.size > WALLPAPER_STORED_MAX_BYTES) throw new Error("That photo couldn't be made small enough. Try another one.");
  return { blob, width: canvas.width, height: canvas.height };
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}
async function post(body) {
  const response = await fetch('/api/wallpaper', { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) }).catch(() => null);
  const data = response ? await readJson(response) : {};
  return { ok: Boolean(response?.ok), data };
}

// Stores a prepared photo: a signed upload link from the server, the photo straight to storage, then the server
// checks what arrived and removes the student's previous photo. Returns { path, url, expiresAt }.
// `keep` is the photo in use now, so clearing leftovers never takes it away before the new one is stored.
export async function uploadWallpaper(blob, keep = '') {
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

// A fresh signed link for the student's own photo, or null (not set up, signed out, gone).
export async function fetchWallpaperLink(path) {
  const response = await fetch(`/api/wallpaper?path=${encodeURIComponent(path)}`, { headers: authHeaders(), cache: 'no-store' }).catch(() => null);
  if (!response?.ok) return null;
  const data = await readJson(response);
  return data.url ? data : null;
}

// Deletes the student's photo from storage.
export async function removeWallpaper() {
  const response = await fetch('/api/wallpaper', { method: 'DELETE', headers: authHeaders() }).catch(() => null);
  if (!response?.ok) throw new Error("The photo couldn't be removed. Try again.");
}
