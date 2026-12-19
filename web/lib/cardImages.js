// Photos on flashcards: opened in the browser (HEIC too), shrunk and saved as WebP, stored by /api/card-image in the
// public "card-images" bucket, kept on the card as `image` (back) or `front_image` (front). A visual Cordia made
// for a card (lib/cardVisual.js) is two drawings, light and dark: the dark one is kept as `image_dark` /
// `front_image_dark` and shown in dark mode (components/CardPicture.js).
import { authHeaders } from './api';
import { HEIC_NAME, openPhoto, webp } from './photoPrep.js';

const MAX_SIDE = 1600;
const SCREENSHOT_SIDE = 2000;

// The file types the photo picker offers: any image, plus HEIC by name (some browsers give iPhone photos no type).
export const CARD_PHOTO_ACCEPT = 'image/*,.heic,.heif';

export { isCardImage } from './cardImageUrl.mjs';

// A card photo: GIFs stay as they are (they keep moving); anything else is opened (HEIC included), drawn at most
// 1600 px on a side with its see-through parts kept, and saved as WebP.
async function prepareCardPhoto(file) {
  if (file.type === 'image/gif') return readAsDataUrl(file);
  const bitmap = await openPhoto(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.82, 0.7, 0.58]) {
      const blob = await webp(canvas, quality).catch(() => null);
      if (blob && blob.size <= 2.5 * 1024 * 1024) return readAsDataUrl(blob);
    }
  } finally {
    bitmap.close?.();
  }
  throw new Error("That photo couldn't be made small enough. Try another one.");
}

function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("That photo couldn't be read."));
    reader.readAsDataURL(blob);
  });
}

// Feedback screenshots: at most 2000px on a side as JPEG (PNGs with see-through parts stay PNG).
// GIFs stay as they are.
async function shrink(file, maxSide = MAX_SIDE) {
  if (file.type === 'image/gif') return readAsDataUrl(file);
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("That photo couldn't be read. Try a JPEG or PNG.");
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 900 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type)) {
    bitmap.close?.();
    return readAsDataUrl(file);
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  const keepAlpha = file.type === 'image/png';
  if (!keepAlpha) {
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  if (keepAlpha) {
    const png = canvas.toDataURL('image/png');
    // About 2 MB as base64: a photo saved as PNG is better as JPEG (on white).
    if (png.length < 2.8e6) return png;
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvas.toDataURL('image/jpeg', 0.85);
}

export async function uploadCardImage(file) {
  if (!file?.type?.startsWith('image/') && !HEIC_NAME.test(file?.name || '')) throw new Error('Choose a photo.');
  if (file.type === 'image/svg+xml') throw new Error('Choose a JPG, PNG, HEIC, WebP or GIF photo.');
  const image = await prepareCardPhoto(file);
  const response = await fetch('/api/card-image', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ image }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.url) throw new Error(data.detail || "The photo didn't upload. Try again.");
  return data.url;
}

// A screenshot or photo for feedback: a little larger (text stays readable), stored privately.
// Returns its storage path.
export async function uploadFeedbackImage(file) {
  if (!file?.type?.startsWith('image/')) throw new Error('Choose a screenshot or photo.');
  const image = await shrink(file, SCREENSHOT_SIDE);
  const response = await fetch('/api/feedback-attachment', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ image }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.path) throw new Error(data.detail || "The screenshot didn't upload. Try again.");
  return data.path;
}

// Deletes an uploaded feedback screenshot the student removed or never sent. Best effort: keepalive
// lets it finish while the dialog closes.
export function discardFeedbackImage(path) {
  if (!path) return;
  fetch('/api/feedback-attachment', { method: 'DELETE', headers: authHeaders(), body: JSON.stringify({ path }), keepalive: true }).catch(() => {});
}
