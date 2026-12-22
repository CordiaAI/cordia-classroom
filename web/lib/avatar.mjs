// Profile photo: what the account avatar shows, in this order: the student's own photo (uploaded in Settings ›
// Account), the photo from their Google account, then their initials. Plain JS, no DOM.
//
// The own photo lives in the private "avatars" bucket at <user id>/<random>.webp (pages/api/avatar.js); the account
// keeps only its path (progress `avatar`). The browser reads it through a signed link it keeps on this device per
// account (lib/useAvatar.js). The Google photo is the address Google gave at sign-in (user_metadata avatar_url or
// picture), loaded straight from Google's image host with no referrer.

export const AVATAR_SIDE = 512; // stored square, this many pixels a side, as WebP
export const AVATAR_STORED_MAX_BYTES = 2 * 1024 * 1024; // the bucket's own limit (20261218180000_avatars.sql)
export const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
// HEIC by name too: some browsers give it no type.
export const AVATAR_ACCEPT = [...AVATAR_TYPES, '.heic', '.heif'].join(',');
export const AVATAR_MAX_BYTES = 10 * 1024 * 1024; // the file they pick

const PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg)$/;
export const isAvatarPath = path => typeof path === 'string' && PATH.test(path);

// The only host a Google account photo may come from (it is also the only one the CSP lets images load from).
export const GOOGLE_PHOTO_HOST = 'lh3.googleusercontent.com';

// The Google account photo from Supabase user metadata, sized for a sharp 56 px circle on a 2x screen, or ''.
// Google photo addresses end in a size option ("=s96-c"); it is replaced with 192, square-cropped.
export function googlePhoto(metadata) {
  const raw = metadata && typeof metadata === 'object' ? (metadata.avatar_url || metadata.picture) : '';
  if (typeof raw !== 'string' || raw.length > 2048) return '';
  let url;
  try { url = new URL(raw); } catch { return ''; }
  if (url.protocol !== 'https:' || url.hostname !== GOOGLE_PHOTO_HOST || url.username || url.password || url.port) return '';
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/=[a-z0-9-]*$/i, '') + '=s192-c';
  return url.toString();
}

// Initials from the real name, or from the email's local part ("jane.doe" -> JD).
export function initialsFor(name, email) {
  const emailName = email ? String(email).split('@')[0] : '';
  return (name ? String(name).split(/\s+/) : emailName.split(/[._-]+/))
    .filter(part => /^[a-z]/i.test(part))
    .slice(0, 2)
    .map(part => part[0])
    .join('')
    .toUpperCase();
}
