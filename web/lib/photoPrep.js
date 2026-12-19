// Opening and saving photos in the browser, shared by "Your own" background (lib/wallpaperUpload.js) and photos on
// flashcards (lib/cardImages.js): HEIC opened where the browser can't (libheif, loaded only then), turned the right way
// up, and saved as WebP in every browser (Safari through the libwebp encoder).
export const HEIC_NAME = /\.(heic|heif)$/i;
const isHeic = file => /heic|heif/i.test(file.type) || HEIC_NAME.test(file.name || '');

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

