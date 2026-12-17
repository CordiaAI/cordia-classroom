// "Your own" background (W1): the browser side of the upload. The photo is checked, turned the right way up,
// shrunk to at most 2560 px, flattened onto white and saved as WebP (its camera data is not carried over), then
// sent to /api/wallpaper, which keeps it in the private "wallpapers" bucket. A small copy of it decides the
// automatic dim for light and dark (lib/wallpaper.mjs autoDim).
import { authHeaders } from './api';
import { WALLPAPER_MAX_BYTES, WALLPAPER_MAX_WIDTH, WALLPAPER_STORED_MAX_BYTES, WALLPAPER_TYPES, autoDim } from './wallpaper.mjs';

const SAMPLE_WIDTH = 64;

function isPhoto(file) {
  if (WALLPAPER_TYPES.includes(file.type)) return true;
  // Some browsers give a HEIC photo no type at all: go by its name.
  return !file.type && /\.(heic|heif)$/i.test(file.name || '');
}

function encode(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}
function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("That photo couldn't be read. Try another one."));
    reader.readAsDataURL(blob);
  });
}

// File -> { image: data URL (WebP, or JPEG where the browser can't write WebP), al, ad }.
export async function prepareWallpaper(file) {
  if (!file || !isPhoto(file)) throw new Error('Choose a JPG, PNG, HEIC or WebP photo.');
  if (file.size > WALLPAPER_MAX_BYTES) throw new Error('That photo is over 10 MB. Try a smaller one.');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bitmap) {
    const heic = /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name || '');
    throw new Error(heic ? "This browser can't open HEIC photos. Try a JPG or PNG of it." : "That photo couldn't be read. Try another one.");
  }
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

  const sample = document.createElement('canvas');
  sample.width = SAMPLE_WIDTH;
  sample.height = Math.max(1, Math.round((SAMPLE_WIDTH * canvas.height) / canvas.width));
  const small = sample.getContext('2d', { willReadFrequently: true });
  small.imageSmoothingQuality = 'high';
  small.drawImage(canvas, 0, 0, sample.width, sample.height);
  const pixels = small.getImageData(0, 0, sample.width, sample.height).data;

  // WebP where the browser can write it (Safari can't, and gets JPEG), stepping quality and then size down until it
  // fits what the server accepts. A detailed 2560 px JPEG can be 4 MB.
  let blob = null;
  for (const [side, quality] of [[WALLPAPER_MAX_WIDTH, 0.82], [WALLPAPER_MAX_WIDTH, 0.7], [1920, 0.72], [1600, 0.68]]) {
    if (side < WALLPAPER_MAX_WIDTH) draw(side);
    blob = await encode(canvas, 'image/webp', quality);
    if (!blob || blob.type !== 'image/webp') blob = await encode(canvas, 'image/jpeg', quality + 0.03);
    if (blob && blob.size <= WALLPAPER_STORED_MAX_BYTES) break;
  }
  bitmap.close?.();
  if (!blob || blob.size > WALLPAPER_STORED_MAX_BYTES) throw new Error("That photo couldn't be made small enough. Try another one.");
  return { image: await readAsDataUrl(blob), al: autoDim(pixels, 'light'), ad: autoDim(pixels, 'dark') };
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}

// Uploads a prepared photo. Returns { path, url, expiresAt }; the server removes the student's previous one.
export async function uploadWallpaper(image) {
  const response = await fetch('/api/wallpaper', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ image }) });
  const data = await readJson(response);
  if (!response.ok || !data.path || !data.url) throw new Error(data.detail || "The photo didn't upload. Try again.");
  return data;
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
