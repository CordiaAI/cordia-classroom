// "Your own" background (W1): the browser side of the upload. The photo is checked, opened (HEIC too, in browsers
// that can't open it themselves), turned the right way up, shrunk to at most 2560 px, flattened onto white and saved
// as WebP in every browser (its camera data is not carried over). It then goes straight to the private "wallpapers"
// bucket through a one-time signed upload link from /api/wallpaper, so Vercel's 4.5 MB request limit never applies.
import { authHeaders } from './api';
import { SUPABASE_PUBLISHABLE_KEY } from './supabase';
import { WALLPAPER_MAX_BYTES, WALLPAPER_MAX_WIDTH, WALLPAPER_STORED_MAX_BYTES, WALLPAPER_TYPES } from './wallpaper.mjs';

const HEIC_NAME = /\.(heic|heif)$/i;
const isHeic = file => /heic|heif/i.test(file.type) || HEIC_NAME.test(file.name || '');

export function isPhoto(file) {
  if (WALLPAPER_TYPES.includes(file.type)) return true;
  // Some browsers give a HEIC photo no type at all: go by its name.
  return !file.type && HEIC_NAME.test(file.name || '');
}

// HEIC where the browser can't open it (Chrome, Edge, Firefox): libheif, loaded only for such a photo (about 2 MB,
// once). Safari opens HEIC itself and never loads it.
async function decodeHeic(file) {
  const { default: libheif } = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
  const decoder = new (libheif()).HeifDecoder();
  const [image] = decoder.decode(new Uint8Array(await file.arrayBuffer()));
  if (!image) throw new Error('empty');
  const width = image.get_width();
  const height = image.get_height();
  const pixels = new ImageData(width, height);
  await new Promise((resolve, reject) => image.display(pixels, out => (out ? resolve() : reject(new Error('decode')))));
  image.free?.();
  return createImageBitmap(pixels);
}

export async function openPhoto(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (bitmap) return bitmap;
  if (isHeic(file)) {
    const decoded = await decodeHeic(file).catch(() => null);
    if (decoded) return decoded;
  }
  throw new Error("That photo couldn't be read. Try another one.");
}

function canvasBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

// WebP from the canvas. Safari can't write WebP from a canvas (it hands back PNG), so there the libwebp encoder
// (a small WebAssembly file, loaded only then) writes it.
export async function webp(canvas, quality) {
  const native = await canvasBlob(canvas, 'image/webp', quality);
  if (native && native.type === 'image/webp') return native;
  const { default: encode } = await import('@jsquash/webp/encode');
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return new Blob([await encode(pixels, { quality: Math.round(quality * 100) })], { type: 'image/webp' });
}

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
