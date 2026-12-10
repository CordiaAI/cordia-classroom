// One recording is sent and transcribed once, whichever tabs are open (TU4a round 7, Jude: "one recording uploads and
// transcribes exactly once, keyed by its id, even with two tabs open").
//
// A recording id is "claimed" by the one tab that is working on it: the tab that is recording it (for as long as the
// recorder lives, paused included) or the tab that is uploading it ("Upload now"). Other tabs neither offer it nor send
// its chunks. The claim is a Web Lock named after the id (released by the browser if the tab dies). Where Web Locks do
// not exist, the claim is an owner-tagged marker in the same IndexedDB store, refreshed while held and ignored once
// it is older than CLAIM_TTL_MS (a tab that died without releasing it).
export const CLAIM_PREFIX = 'claim:';
export const LOCK_PREFIX = 'cordia-recording:';
export const CLAIM_TTL_MS = 45000;
export const CLAIM_BEAT_MS = 15000;

export const lockName = recordingId => `${LOCK_PREFIX}${recordingId}`;
export const claimKey = recordingId => `${CLAIM_PREFIX}${recordingId}`;
export const isClaimRecord = item => typeof item?.key === 'string' && item.key.startsWith(CLAIM_PREFIX);

// May `tab` take the marker `claim` (a stored marker or null)? Its own, an absent one and a stale one: yes.
export function claimFree(claim, { tab, now, ttl = CLAIM_TTL_MS }) {
  return !claim || claim.tab === tab || now - (Number(claim.at) || 0) > ttl;
}

// Is the stored marker this tab's own? (A release or a heartbeat must not touch a marker another tab has taken over.)
export const ownsClaim = (claim, tab) => Boolean(claim) && claim.tab === tab;

// The heartbeat (drop false) and the release (drop true) of a marker, inside one IndexedDB transaction: read it, and
// only when it is still this tab's own refresh or delete it. A marker another tab took over is left alone.
export function touchOwnClaimIn(store, { recordingId, tab, drop, now }) {
  const key = claimKey(recordingId);
  const read = store.get(key);
  read.onsuccess = () => {
    if (!ownsClaim(read.result, tab)) return;
    if (drop) store.delete(key); else store.put({ key, tab, at: now });
  };
}

// Recording ids another tab is working on right now. `lockNames`: the names Web Locks reports held (null when Web
// Locks are not available); `items`: everything in the chunk store (markers included). Ids this tab holds itself
// (`heldHere`) are never "elsewhere".
export function heldElsewhere({ lockNames = null, items = [], tab, now, ttl = CLAIM_TTL_MS, heldHere = new Set() }) {
  const ids = new Set();
  if (lockNames) {
    for (const name of lockNames) if (String(name).startsWith(LOCK_PREFIX)) ids.add(String(name).slice(LOCK_PREFIX.length));
  } else {
    for (const item of items) {
      if (!isClaimRecord(item) || item.tab === tab || now - (Number(item.at) || 0) > ttl) continue;
      ids.add(item.key.slice(CLAIM_PREFIX.length));
    }
  }
  for (const id of heldHere) ids.delete(id);
  return ids;
}

// Takes the Web Lock for `recordingId` without waiting. Resolves a release function, or null when another tab holds
// it. `locks` is navigator.locks (a fake in tests).
export function takeWebLock(locks, recordingId) {
  return new Promise(resolve => {
    let done;
    const held = new Promise(release => { done = release; });
    Promise.resolve(locks.request(lockName(recordingId), { ifAvailable: true }, lock => {
      if (!lock) { resolve(null); return undefined; }
      resolve(() => done());
      return held;
    })).catch(() => resolve(null));
  });
}
