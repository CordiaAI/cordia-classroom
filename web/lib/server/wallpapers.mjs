// "Your own" background (W1): the student's photo in the private "wallpapers" bucket (lib/server/photoStore.mjs).
// The bucket and its owner-only rules: supabase/migrations/20261217120000_wallpapers.sql.
import { createPhotoStore } from './photoStore.mjs';
import { WALLPAPER_STORED_MAX_BYTES, isWallpaperPath } from '../wallpaper.mjs';

export const BUCKET = 'wallpapers';
export const WALLPAPERS = {
  bucket: BUCKET,
  isPath: isWallpaperPath,
  maxBytes: WALLPAPER_STORED_MAX_BYTES,
  signIn: 'Sign in again to add your own background.',
  notSetUp: "Your own background isn't set up yet. Pick one of the others for now.",
};

export const createWallpapers = deps => createPhotoStore(WALLPAPERS, deps);
