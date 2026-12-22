// Profile photo: the student's own photo in the private "avatars" bucket (lib/server/photoStore.mjs), one per student.
// The bucket and its rules: supabase/migrations/20261218180000_avatars.sql.
import { createPhotoStore } from './photoStore.mjs';
import { AVATAR_STORED_MAX_BYTES, isAvatarPath } from '../avatar.mjs';

export const AVATARS = {
  bucket: 'avatars',
  isPath: isAvatarPath,
  maxBytes: AVATAR_STORED_MAX_BYTES,
  signIn: 'Sign in again to add your photo.',
  notSetUp: "Profile photos aren't set up yet. Try again later.",
};

export const createAvatars = deps => createPhotoStore(AVATARS, deps);
