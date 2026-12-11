import { storeGet, storeRemove, studentSet } from './browserStore.mjs';

// The Tutor's current chat carried to the full Tutor page (/tutor), which would otherwise open on a new chat: after
// Cordia's cursor closed the phone Tutor to walk a page (with the unsent draft), after the drawer's Maximize, from a
// chat page or Learn's "Back to Tutor". One session key, student data (lib/browserStore.mjs): it names the account it
// belongs to and its age, so another account (a sign-out, a switch on the same tab) or a tab left for over an hour
// never resumes it, and sign-out clears it with everything else of the student's.
const KEY = 'cordiaTutorKept';
const OLD_KEYS = ['cordiaTutorKeep', 'cordiaTutorDraft'];
export const KEPT_MAX_AGE_MS = 60 * 60 * 1000;

export function keepTutorChat(userId, draft = '', now = Date.now()) {
  if (!userId) return false;
  OLD_KEYS.forEach(key => storeRemove('session', key));
  return studentSet('session', KEY, JSON.stringify({ user: String(userId), at: now, draft: String(draft || '') }));
}

export function dropKeptTutorChat() {
  storeRemove('session', KEY);
  OLD_KEYS.forEach(key => storeRemove('session', key));
}

// Read once and removed: { draft } when it is this account's and fresh, else null (and gone either way).
export function takeKeptTutorChat(userId, now = Date.now()) {
  let kept = null;
  try { kept = JSON.parse(storeGet('session', KEY) || 'null'); } catch { kept = null; }
  dropKeptTutorChat();
  if (!kept || !userId || kept.user !== String(userId)) return null;
  if (!(now - Number(kept.at) >= 0 && now - Number(kept.at) <= KEPT_MAX_AGE_MS)) return null;
  return { draft: typeof kept.draft === 'string' ? kept.draft : '' };
}
