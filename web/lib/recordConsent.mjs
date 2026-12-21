// "I have permission to record this lecture": kept per ACCOUNT. With no signed-in account id there is nothing to keep it
// under, so nothing is read or written (it used to share one 'anon' key, which a later account then inherited): the box
// is ticked for that recording only. Pure functions with the storage and the id passed in, so node tests can run them.
export const CONSENT_PREFIX = 'cordiaRecordConsent:';

export const consentKey = userId => (userId ? `${CONSENT_PREFIX}${userId}` : '');

export function hasConsent(storage, userId) {
  const key = consentKey(userId);
  if (!key) return false;
  try { return storage.getItem(key) === '1'; } catch { return false; }
}

// `write` is the declared store writer (studentSet('local', key, '1')). Returns whether it was kept.
export function saveConsent(write, userId) {
  const key = consentKey(userId);
  if (!key) return false;
  try { write(key, '1'); return true; } catch { return false; }
}

// An earlier version kept one shared 'anon' answer; it never counts for anyone, so it is removed.
export function dropSharedConsent(storage) {
  try { storage.removeItem(`${CONSENT_PREFIX}anon`); } catch { /* storage blocked */ }
}
