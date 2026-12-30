import { LIMIT_EVENT, authOnlyHeaders, getUserId } from './api';
import { CLAIM_BEAT_MS, claimFree, claimKey, heldElsewhere, isClaimRecord, takeWebLock, touchOwnClaimIn } from './recordingLock.mjs';

const DB = 'cordia-lectures';
const STORE = 'chunks';
export const CONCURRENCY = 3;

// IndexedDB holds every chunk until the server has it, so a dropped connection (or a
// closed laptop lid) loses nothing; uploads resume when the network is back.
function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = run(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(result?.result ?? result); };
    tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); }; // a full disk only aborts
  });
}

// Left behind when an account is deleted (deleteRecordingsOf): a recorder still closing, here or in another tab, can no
// longer save anything of that account's. Only the id of an account that no longer exists, and when.
const goneKey = owner => `gone:${owner}`;
function unlessGone(store, owner, write) {
  const read = store.get(goneKey(owner));
  read.onsuccess = () => { if (!read.result) write(); };
}

const save = item => withStore('readwrite', store => { unlessGone(store, item.owner, () => store.put(item)); }).catch(() => {});
const remove = key => withStore('readwrite', store => store.delete(key)).catch(() => {});
const readAll = () => withStore('readonly', store => store.getAll()).catch(() => []);

// The words so far, the typed notes and the class of a recording, kept beside its chunks (one record, rewritten as the words
// arrive), so a crash, a reload or an expired sign-in loses none of it. Same rules as the chunks: it carries its owner
// account, only that account is offered it, and it goes once the lecture is saved or the recording is deleted.
const textKey = recordingId => `text:${recordingId}`;
const isTextRecord = item => item?.kind === 'text';
const done = new Set(); // recordings saved or deleted: a late write must not bring their words back
let textWrites = Promise.resolve(); // one at a time, in order
function writeText(run) {
  const result = textWrites.then(run).then(() => true, () => false);
  textWrites = result;
  return result;
}

// Resolves whether the words are on this device now. Words already kept are added to, never dropped: a sign-out's upload
// and the recorder can each have parts the other doesn't.
//   more: a lecture was already made from the parts that were ready; this one has the rest too (lib/lectureResume.js).
export function keepText({ recordingId, owner, segments = [], notes = '', folderId = '', source = 'recording', durationMs = 0, startedAt = 0, more = false }) {
  if (!recordingId || !owner) return Promise.resolve(false);
  const item = { key: textKey(recordingId), kind: 'text', recordingId, owner, savedAt: Date.now(), segments, notes, folderId, source, durationMs, startedAt };
  return writeText(async () => {
    if (done.has(recordingId)) throw new Error('finished');
    let allowed = false;
    await withStore('readwrite', store => { unlessGone(store, owner, () => { allowed = true; merge(store); }); });
    if (!allowed) throw new Error('account deleted');
  });
  function merge(store) {
    const read = store.get(item.key);
    read.onsuccess = () => {
      const before = read.result?.owner === owner ? read.result : null;
      const heard = new Set(segments.map(segment => segment.seq));
      const all = [...(before?.segments || []).filter(segment => !heard.has(segment.seq)), ...segments];
      if (!all.length && !notes.trim()) { store.delete(item.key); return; } // nothing said, and the notes erased
      store.put({
        ...item,
        segments: all,
        durationMs: Math.max(durationMs, before?.durationMs || 0),
        more: more || Boolean(before?.more),
      });
    };
  }
}

// What is kept of a recording now, only if it is `owner`'s.
export async function keptText(recordingId, owner) {
  await textWrites;
  const item = ((await readAll()) || []).find(found => found?.key === textKey(recordingId));
  return owner && item?.owner === owner ? item : null;
}

// Said when a recording is saved or deleted here, so the list under Record keeps up (components/SavedRecordings.js).
export const RECORDINGS_EVENT = 'cordia:recordings-changed';
const announce = () => window.dispatchEvent(new CustomEvent(RECORDINGS_EVENT));

// Saved with all of its words: they go, and any audio still here (it stays when its words could not be kept).
export function forgetRecording(recordingId) {
  if (!recordingId) return Promise.resolve(false);
  done.add(recordingId);
  return writeText(async () => {
    const keys = ((await readAll()) || []).filter(item => item && !isClaimRecord(item) && item.recordingId === recordingId).map(item => item.key);
    await withStore('readwrite', store => { keys.forEach(key => store.delete(key)); });
  }).then(gone => { announce(); return gone; });
}

// The student deleted this recording: its words and every chunk still here, only if it is `owner`'s.
export async function deleteRecording(recordingId, owner) {
  if (!recordingId || !owner) return false;
  const release = await claimRecording(recordingId);
  if (!release) return false; // another tab is uploading it
  try {
    done.add(recordingId);
    await textWrites;
    const all = await withStore('readonly', store => store.getAll()); // not readAll: a failed read is not an empty one
    const mine = (all || []).filter(item => item && !isClaimRecord(item) && item.owner === owner && item.recordingId === recordingId);
    await withStore('readwrite', store => { mine.forEach(item => store.delete(item.key)); });
  } catch { done.delete(recordingId); return false; } finally { release(); } // still here: its words are kept again
  announce();
  return true;
}

// A recording with no uploader (the browser's own speech recognition): held like one, so no tab offers it meanwhile.
// saving: held while it is being made into a lecture, so nothing else on this page (a sign-out's upload) saves it too.
export function holdRecording(recordingId, { saving = false } = {}) {
  if (!recordingId) return () => {};
  addLive(recordingId);
  if (saving) countUp(savingNow, recordingId);
  const claim = claimRecording(recordingId);
  return once(() => { dropLive(recordingId); if (saving) countDown(savingNow, recordingId); claim.then(release => release?.()); });
}
export const isSaving = recordingId => savingNow.has(recordingId);

// Unsent recordings (TU4a round 6, Jude): never deleted by a sign-out; each chunk carries its owner account, and only
// that account is shown them or uploads them (lib/lectureResume.js). Chunks saved before round 6 have no owner: they
// are never shown or uploaded, and never deleted.
const live = new Map(); // recordings this page is working on now -> how many hold each (its uploader, holdRecording)
const savingNow = new Map(); // of those, the ones being saved as a lecture
const countUp = (map, id) => map.set(id, (map.get(id) || 0) + 1);
const countDown = (map, id) => { if (map.get(id) > 1) map.set(id, map.get(id) - 1); else map.delete(id); };
const addLive = id => countUp(live, id);
const dropLive = id => countDown(live, id);

// Round 7 (Jude: "one recording uploads and transcribes exactly once ... even with two tabs open"): a recording is
// claimed by the one tab working on it (lib/recordingLock.mjs). The tab recording it holds the claim for as long as the
// recorder lives, paused included; the tab uploading it holds it for the upload. Other tabs neither offer nor send it.
const TAB = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const heldHere = new Map(); // recordingId -> { count, ready: Promise<boolean>, release }
const webLocks = () => (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function' ? navigator.locks : null);

async function claimInStore(recordingId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    let granted = false;
    const read = store.get(claimKey(recordingId));
    read.onsuccess = () => {
      const now = Date.now();
      if (claimFree(read.result, { tab: TAB, now })) { granted = true; store.put({ key: claimKey(recordingId), tab: TAB, at: now }); }
    };
    tx.oncomplete = () => { db.close(); resolve(granted); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

async function touchOwnClaim(recordingId, drop) {
  try {
    const db = await openDb();
    await new Promise(resolve => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      touchOwnClaimIn(store, { recordingId, tab: TAB, drop, now: Date.now() });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = tx.onabort = () => { db.close(); resolve(); };
    });
  } catch { /* the marker goes stale by itself */ }
}

async function takeClaim(recordingId) {
  const locks = webLocks();
  if (locks) return takeWebLock(locks, recordingId);
  let granted = false;
  try { granted = await claimInStore(recordingId); } catch { granted = false; }
  if (!granted) return null;
  // The heartbeat and the release act on the marker only while it is still this tab's own (one transaction: read, then
  // write or delete). A marker another tab took over (this one was asleep past the TTL) is left alone.
  const beat = setInterval(() => touchOwnClaim(recordingId, false), CLAIM_BEAT_MS);
  return () => { clearInterval(beat); touchOwnClaim(recordingId, true); };
}

// Claims a recording for this tab. Resolves a release function (call it once), or null when another tab holds it.
// Claiming one this tab already holds (a live recording being uploaded at a click sign-out) shares it.
export async function claimRecording(recordingId) {
  if (!recordingId) return null;
  const mine = heldHere.get(recordingId);
  if (mine) {
    mine.count += 1;
    if (!(await mine.ready)) { mine.count -= 1; return null; }
    return once(() => dropClaim(recordingId));
  }
  const entry = { count: 1, release: null, ready: null };
  heldHere.set(recordingId, entry);
  entry.ready = takeClaim(recordingId).then(release => {
    if (!release) { heldHere.delete(recordingId); return false; }
    entry.release = release;
    if (entry.count <= 0) { heldHere.delete(recordingId); release(); }
    return true;
  }, () => { heldHere.delete(recordingId); return false; });
  if (!(await entry.ready)) return null;
  return once(() => dropClaim(recordingId));
}

function dropClaim(recordingId) {
  const entry = heldHere.get(recordingId);
  if (!entry) return;
  entry.count -= 1;
  if (entry.count <= 0) { heldHere.delete(recordingId); entry.release?.(); }
}

function once(fn) {
  let called = false;
  return () => { if (!called) { called = true; fn(); } };
}

async function lockNamesHeld() {
  const locks = webLocks();
  if (!locks || typeof locks.query !== 'function') return locks ? [] : null;
  try { return ((await locks.query())?.held || []).map(lock => lock.name); } catch { return []; }
}

export async function unsentRecordings(owner, { now = Date.now(), quietMs = 30000, includeLive = false } = {}) {
  if (!owner) return [];
  await textWrites;
  const items = (await readAll()) || [];
  // A recording another tab is recording or uploading is never offered here, live or not.
  const elsewhere = heldElsewhere({ lockNames: await lockNamesHeld(), items, tab: TAB, now, heldHere: new Set(heldHere.keys()) });
  const byRecording = new Map();
  for (const item of items) {
    if (!item || isClaimRecord(item) || item.owner !== owner || !item.recordingId || savingNow.has(item.recordingId) || elsewhere.has(item.recordingId)) continue;
    if (!byRecording.has(item.recordingId)) byRecording.set(item.recordingId, []);
    byRecording.get(item.recordingId).push(item);
  }
  return [...byRecording.entries()]
    // Not one being recorded right now (here, or in another tab: a chunk saved in the last 30 s; chunks come every ~18 s).
    .filter(([id, chunks]) => includeLive || (!live.has(id) && chunks.every(chunk => now - (chunk.savedAt || 0) >= quietMs)))
    .map(([recordingId, items]) => ({ recordingId, text: items.find(isTextRecord) || null, chunks: items.filter(item => !isTextRecord(item)).sort((a, b) => a.seq - b.seq) }));
}

// Everything of one account's still saved here, whichever tab holds it (Delete account, TU4a round 7: Jude: "if unsent
// recordings exist, the delete confirm says ... and deleting the account deletes them"). Ids, so they can be counted.
export async function recordingsOf(owner) {
  if (!owner) return [];
  const items = (await readAll()) || [];
  return [...new Set(items.filter(item => item && !isClaimRecord(item) && item.owner === owner && item.recordingId).map(item => item.recordingId))];
}

// Deletes every chunk of `owner`'s (and nobody else's). Resolves how many recordings went.
export async function deleteRecordingsOf(owner) {
  if (!owner) return 0;
  const theirs = new Set();
  // One transaction, so a write from any tab lands either before it (and is deleted) or after it (and is refused).
  const mark = store => store.put({ key: goneKey(owner), at: Date.now() });
  const clear = marked => withStore('readwrite', store => {
    if (marked) mark(store);
    const read = store.getAll();
    read.onsuccess = () => read.result.forEach(item => {
      if (!item || isClaimRecord(item) || item.owner !== owner || !item.recordingId) return;
      theirs.add(item.recordingId);
      done.add(item.recordingId); // here even if the mark could not be written
      store.delete(item.key);
    });
  });
  try { await clear(true); } catch {
    // A full disk refuses the mark, not a delete; the delete makes room for it.
    try { await clear(false); await withStore('readwrite', mark).catch(() => {}); } catch { return 0; }
  }
  return theirs.size;
}

function base64(text) {
  const bytes = new TextEncoder().encode(text || '');
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

// Uploads chunks as they are recorded, up to CONCURRENCY at a time, so a backlog after an
// offline stretch catches up fast. Each chunk is transcribed on its own; the browser removes
// the overlap between neighbouring chunks (lib/lectureText.mjs).
//   onText({ seq, startMs, text })   a chunk's words
//   onState({ waiting, uploading, offline, error })   for the status line
//   onLimit()   out of recording minutes: uploads hold (every chunk stays saved here) and the
//               recording carries on; drained() tries them again, e.g. after an upgrade.
export class ChunkUploader {
  constructor({ recordingId, owner, getPrompt, keepAudio = false, claim = true, onText, onState, onLimit }) {
    this.recordingId = recordingId;
    // The account this recording belongs to: its chunks are sent only while that account is signed in.
    this.owner = owner || getUserId() || '';
    addLive(recordingId);
    // The tab recording holds the recording's claim for as long as this uploader lives (a resume upload claims it itself).
    this.releaseClaim = null;
    this.disposed = false;
    if (claim) claimRecording(recordingId).then(release => { if (!release) return; if (this.disposed) release(); else this.releaseClaim = release; });
    this.getPrompt = getPrompt;
    this.keepAudio = keepAudio;
    this.onText = onText;
    this.onState = onState;
    this.onLimit = onLimit;
    this.queue = [];          // waiting chunks, oldest first
    this.inFlight = new Set();
    this.retryAt = 0;
    this.failures = 0;
    this.error = null;        // a problem the student should see ('unavailable', 'auth', 'retrying')
    this.stopped = false;
    this.held = false;        // out of minutes: keep chunks, stop sending them
    this.offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    this.onOnline = () => { this.offline = false; this.retryAt = 0; this.report(); this.pump(); };
    this.onOffline = () => { this.offline = true; this.report(); };
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    this.timer = setInterval(() => this.pump(), 1000);
  }

  report() {
    this.onState?.({ waiting: this.queue.length, uploading: this.inFlight.size, offline: this.offline, error: this.error });
  }

  async add({ seq, startMs, durationMs, blob }) {
    const item = { key: `${this.recordingId}:${seq}`, recordingId: this.recordingId, owner: this.owner, savedAt: Date.now(), seq, startMs, durationMs, blob, type: blob.type || 'audio/webm' };
    this.queue.push(item);
    this.queue.sort((a, b) => a.seq - b.seq);
    this.report();
    this.saved = save(item); // in IndexedDB until uploaded
    this.pump();
  }

  // A chunk already saved here (an unsent recording, lib/lectureResume.js): queued without saving it again.
  enqueue(item) {
    this.queue.push(item);
    this.queue.sort((a, b) => a.seq - b.seq);
    this.report();
    this.pump();
  }

  pump() {
    if (this.stopped || this.held || this.offline || Date.now() < this.retryAt) return;
    while (this.inFlight.size < CONCURRENCY && this.queue.length) {
      const item = this.queue.shift();
      this.inFlight.add(item);
      this.upload(item).finally(() => { this.inFlight.delete(item); this.report(); this.pump(); });
    }
    this.report();
  }

  async upload(item) {
    // Never with another account's token (re-review 5's open question): signed out, or someone else signed in, the
    // chunk waits, saved here, until its owner is back.
    if (!this.owner || getUserId() !== this.owner || (item.owner && item.owner !== this.owner)) {
      this.queue.unshift(item);
      this.queue.sort((a, b) => a.seq - b.seq);
      this.error = 'auth';
      this.retryAt = Date.now() + 15000;
      return;
    }
    const params = new URLSearchParams({
      recording_id: this.recordingId, seq: String(item.seq), start_ms: String(Math.round(item.startMs)),
      duration_ms: String(Math.round(item.durationMs)), keep: this.keepAudio ? '1' : '0',
    });
    let response;
    let data = null;
    try {
      response = await fetch(`/api/lectures/chunk?${params}`, {
        method: 'POST',
        headers: { ...authOnlyHeaders(), 'Content-Type': item.type, 'X-Prompt': base64(this.getPrompt?.(item.seq) || '') },
        body: item.blob,
      });
      data = await response.json().catch(() => null);
    } catch {
      response = null;
    }
    if (this.disposed) return; // nobody is left to take its words: the audio stays saved here
    if (response?.ok) {
      this.failures = 0;
      if (this.error === 'retrying' || this.error === 'auth') this.error = null;
      // Its words are kept on this device (onText) before its audio goes.
      let kept;
      try { kept = await this.onText?.({ seq: item.seq, startMs: item.startMs, text: data?.text || '' }); } catch { /* the page has them */ }
      if (kept !== false || done.has(this.recordingId)) remove(item.key);
      return;
    }
    const status = response?.status || 0;
    if (status === 402) {
      // Out of minutes: never drop the audio and never end the recording. The chunk goes back in
      // the queue (and stays in IndexedDB); uploads wait until drained() tries again.
      this.queue.unshift(item);
      this.queue.sort((a, b) => a.seq - b.seq);
      if (!this.held) {
        this.held = true;
        this.error = data?.detail?.feature === 'ai_budget' ? 'paused' : 'limit';
        window.dispatchEvent(new CustomEvent(LIMIT_EVENT, { detail: data?.detail || { feature: 'lecture_minute' } }));
        this.onLimit?.();
      }
      return;
    }
    if (status === 401 || status === 503) {
      // Not signed in, or transcription isn't set up: retrying won't help. Keep the audio saved.
      this.queue.unshift(item);
      this.error = status === 401 ? 'auth' : 'unavailable';
      this.retryAt = Date.now() + 15000;
      return;
    }
    if (status === 400 || status === 413 || status === 415) {
      remove(item.key); // this piece can never be transcribed; skip it, keep going
      return;
    }
    // Network trouble or a server hiccup: try again soon, backing off up to 15 s.
    this.failures += 1;
    this.queue.unshift(item);
    this.queue.sort((a, b) => a.seq - b.seq);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) this.offline = true;
    if (this.failures >= 2) this.error = 'retrying';
    this.retryAt = Date.now() + Math.min(15000, 1000 * 2 ** Math.min(this.failures, 4));
  }

  // Waits until every chunk is uploaded or `timeoutMs` passes; never hangs.
  drained({ timeoutMs = 45000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    this.retryAt = 0;
    // One more try for chunks held at the minutes limit (the plan may have been upgraded).
    if (this.held) { this.held = false; this.error = null; }
    return new Promise(resolve => {
      const check = () => {
        if (this.stopped || (!this.queue.length && !this.inFlight.size)) { clearInterval(timer); resolve({ ok: true, missing: 0 }); return; }
        // Retrying can't fix these; say so now instead of waiting out the timer.
        if ((this.error === 'unavailable' || this.error === 'auth' || this.error === 'limit' || this.error === 'paused') && !this.inFlight.size) { clearInterval(timer); resolve({ ok: false, missing: this.queue.length }); return; }
        if (Date.now() >= deadline) { clearInterval(timer); resolve({ ok: false, missing: this.queue.length + this.inFlight.size }); return; }
        this.pump();
      };
      const timer = setInterval(check, 250);
      check();
    });
  }

  // The chunks not transcribed yet (their seq).
  pending() { return [...this.queue, ...this.inFlight].map(item => item.seq); }

  dispose() {
    if (this.disposed) return;
    this.stopped = true;
    this.disposed = true;
    this.releaseClaim?.();
    this.releaseClaim = null;
    dropLive(this.recordingId);
    clearInterval(this.timer);
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
  }
}
