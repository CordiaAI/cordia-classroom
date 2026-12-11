// Honest logging (adaptive engine phase 1): what a student answered, how, and how long it took.
// Pure parts: the names the server stores, the per-answer timer and the send queue. The browser
// side (lib/learningEvents.js) wires them to fetch, storage and the page.
//
// Events and decisions go to POST /learning-events in batches. Studying never waits on it: sends
// happen in the background, a failed send is retried a few times from a small saved queue, and a
// refused or switched-off batch is dropped.

import { fingerprint } from './learnEngine.mjs';

export const MAX_BATCH = 50;
export const MAX_QUEUED = 200;
export const MAX_TRIES = 5;

// Card types in the app -> learning_events.format.
const FORMATS = { mc: 'choice', fill: 'typed', written: 'written', cloze: 'fill_free', self: 'flashcard', flashcard: 'flashcard', matching: 'pairs', pairs: 'pairs', practice: 'practice' };

export function formatFor(type) {
  return FORMATS[type] || null;
}

// credit 1 right, 0.5 partly right, else wrong; a flashcard is Got it or Again.
export function outcomeFor(credit, format) {
  if (format === 'flashcard') return credit === 1 ? 'got_it' : 'again';
  if (credit === 1) return 'right';
  if (credit === 0.5) return 'partly';
  return 'wrong';
}

// The number of choices shown, kept only for formats that have choices (2 to 50).
export function optionCount(format, count) {
  if (format !== 'choice' && format !== 'pairs') return null;
  return Number.isInteger(count) && count >= 2 && count <= 50 ? count : null;
}

const CONFIDENCE = { sure: 'sure', think: 'think_so', think_so: 'think_so', guess: 'guess' };

export function confidenceFor(level) {
  return CONFIDENCE[level] || null;
}

export function itemFingerprint(text) {
  return fingerprint({ question: text });
}

// One answer's timing: from when the question showed to the first keypress and to the answer,
// plus how long the tab was hidden meanwhile. now() is a millisecond clock.
export function answerTimer(now, hiddenAtStart = false) {
  const shown = now();
  let firstKey = null;
  let hiddenSince = hiddenAtStart ? shown : null;
  let hidden = 0;
  let result = null;
  return {
    key() { if (firstKey === null && result === null) firstKey = now() - shown; },
    visibility(isHidden) {
      if (result) return;
      const at = now();
      if (isHidden && hiddenSince === null) hiddenSince = at;
      if (!isHidden && hiddenSince !== null) { hidden += at - hiddenSince; hiddenSince = null; }
    },
    // Freezes on the first call: the answer is the first commitment, not a later re-check.
    done() {
      if (!result) {
        const at = now();
        const stillHidden = hiddenSince !== null ? at - hiddenSince : 0;
        result = { first_key_ms: firstKey, submit_ms: Math.max(0, Math.round(at - shown)), hidden_ms: Math.round(hidden + stillHidden) };
      }
      return result;
    },
  };
}

// The send queue. send(body) resolves to { status, data } (status 0 when the network failed).
// load/save keep pending items across a reload; both may be no-ops.
export function createQueue({ send, load = () => [], save = () => {}, tzOffset = () => 0 }) {
  let items = [];
  try { items = (load() || []).filter(item => item && (item.kind === 'event' || item.kind === 'decision')).slice(-MAX_QUEUED); } catch { items = []; }
  let sending = false;
  let off = false;

  function persist() {
    try { save(items); } catch { /* the in-memory queue is enough */ }
  }

  function add(kind, data) {
    if (off) return;
    items.push({ kind, data, tries: 0 });
    if (items.length > MAX_QUEUED) items = items.slice(-MAX_QUEUED);
    persist();
  }

  // Decisions go before the answers that point at them; the server saves them first too.
  function nextBatch() {
    const decisions = items.filter(item => item.kind === 'decision').slice(0, MAX_BATCH);
    const events = items.filter(item => item.kind === 'event').slice(0, MAX_BATCH);
    return { decisions, events };
  }

  async function flush() {
    if (sending || off || !items.length) return;
    sending = true;
    const batch = nextBatch();
    const taken = new Set([...batch.decisions, ...batch.events]);
    let response;
    try {
      response = await send({ tz_offset: tzOffset(), decisions: batch.decisions.map(item => item.data), events: batch.events.map(item => item.data) });
    } catch {
      response = { status: 0 };
    }
    const status = response?.status || 0;
    if (status >= 200 && status < 300) {
      items = items.filter(item => !taken.has(item));
      // Logging is switched off or not set up on the server: stop collecting for this page.
      if (response.data && response.data.logged === false) { off = true; items = []; }
    } else if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
      items = items.filter(item => !taken.has(item)); // refused: retrying won't help
    } else {
      taken.forEach(item => { item.tries += 1; });
      items = items.filter(item => item.tries < MAX_TRIES);
    }
    persist();
    sending = false;
  }

  return {
    decision(data) { add('decision', data); },
    event(data) { add('event', data); },
    flush,
    pending: () => items.length,
    isOff: () => off,
  };
}

// One account's queue (TU4a round 6, re-review 5 M-1): it only sends, and only saves, while that account is the one
// signed in. A queue made for A never sends A's events with B's token, and never writes them where B's are kept.
//   owner         the account id the queue belongs to
//   currentUser() the account signed in now
//   send / load / save as for createQueue; save(items) writes under the owner's key.
export function createOwnedQueue({ owner, currentUser, send, load = () => [], save = () => {}, tzOffset }) {
  let dropped = false;
  const mine = () => !dropped && Boolean(owner) && currentUser() === owner;
  const queue = createQueue({
    send: body => (mine() ? send(body) : Promise.resolve({ status: 0 })),
    load: () => (owner ? load() : []),
    save: items => { if (mine()) save(items); },
    tzOffset,
  });
  return {
    ...queue,
    owner,
    // Sign-out, an expired token, another tab: nothing of this queue is sent or saved again.
    drop() { dropped = true; },
    isDropped: () => dropped,
  };
}

// Sends what is queued, batch after batch, for at most `ms` (a click sign-out: Jude, "try to send them first
// (2-second timeout), then clear"). Resolves { sent, left } and never waits longer than `ms`.
export async function flushWithin(queue, ms = 2000, { wait = delay => new Promise(resolve => setTimeout(resolve, delay)) } = {}) {
  if (!queue) return { sent: 0, left: 0 };
  const before = queue.pending();
  let timedOut = false;
  const timer = wait(ms).then(() => { timedOut = true; });
  const drain = (async () => {
    let last = -1;
    while (!timedOut && queue.pending() && !queue.isOff() && queue.pending() !== last) {
      last = queue.pending();
      await queue.flush();
    }
  })();
  await Promise.race([drain, timer]);
  const left = queue.pending();
  return { sent: Math.max(0, before - left), left };
}
