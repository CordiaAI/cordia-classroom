// The app's own Back buttons. Each history entry Next.js makes carries a key in history.state: pushState
// makes a new one, replaceState and Back/Forward keep it. Remembering, per key, which entry came before it
// tells a Back button where the student actually came from, so it can step back through history instead of
// pushing a new page. Pushing is what made the loop: Practice's Back pushed the guide, and the guide's Back
// (history back) landed on Practice again, forever.

import { onStudentReset, storeGet, studentSet } from './browserStore.mjs';

const STORE = 'cordiaNavTrail';
const LIMIT = 60;

// Pure trail: entries[key] = { path, prev } where prev is the key of the entry before it (null on a fresh tab).
export function createTrail(saved) {
  const trail = { entries: {}, order: [], current: null, ...(saved && typeof saved === 'object' ? saved : {}) };
  return {
    // Called once per completed route change (and on first load) with the entry's key and address.
    record(key, path) {
      if (!key) return;
      const known = trail.entries[key];
      if (known) known.path = path;
      else {
        trail.entries[key] = { path, prev: trail.current && trail.entries[trail.current] ? trail.current : null };
        trail.order.push(key);
        while (trail.order.length > LIMIT) delete trail.entries[trail.order.shift()];
      }
      trail.current = key;
    },
    // The address of the page before this one in this tab's history, or null when there is none in the app.
    previous() {
      const entry = trail.entries[trail.current];
      const prev = entry && entry.prev ? trail.entries[entry.prev] : null;
      return prev ? prev.path : null;
    },
    snapshot() { return trail; },
  };
}

// A guide's own study tools: stepping back from the guide into one of these is the loop, so the guide goes up
// to its class instead.
const TOOL_PATHS = [/^\/practice\/([^/?#]+)/, /^\/quiz\/([^/?#]+)/, /^\/nclex\/([^/?#]+)/, /^\/play\/([^/?#]+)/, /^\/learn\/([^/?#]+)/, /^\/flashcards\/study\?(?:.*&)?guideId=([^&#]+)/];
export function isToolOf(path, guideId) {
  if (!path || !guideId) return false;
  return TOOL_PATHS.some(pattern => {
    const match = pattern.exec(path);
    return Boolean(match) && decodeURIComponent(match[1]) === String(guideId);
  });
}

// Back: one step back in history when the page before is one of ours (and not one to skip), otherwise the
// fallback page in place of this one, so Back never adds an entry that a later Back returns to.
export function decideBack(previous, fallback, skip) {
  if (previous && !(skip && skip(previous))) return { kind: 'back' };
  return { kind: 'replace', href: fallback };
}

let trail = null;

function read() {
  try { return JSON.parse(storeGet('session', STORE) || 'null'); } catch { return null; }
}

function save() {
  try { studentSet('session', STORE, JSON.stringify(trail.snapshot())); } catch { /* storage full or blocked: Back falls back to the fallback page */ }
}

function note() {
  trail.record(window.history.state && window.history.state.key, window.location.pathname + window.location.search);
  save();
}

// Once, from _app: follow every route change in this tab.
export function installNavTrail(router) {
  if (typeof window === 'undefined' || trail) return;
  trail = createTrail(read());
  // Signing out (or another account) forgets the pages: Back then goes to each page's fallback.
  onStudentReset(() => { trail = createTrail(); });
  note();
  router.events.on('routeChangeComplete', note);
}

export function goBack(router, fallback, skip) {
  const choice = decideBack(trail ? trail.previous() : null, fallback, skip);
  if (choice.kind === 'back') router.back();
  else router.replace(choice.href);
}

// Go to a page the student may have just come from (a tool's "Done" or "Skip to reading" going to its guide):
// step back when it is the page before, otherwise open it in place of this one.
export function goTo(router, href) {
  const previous = trail ? trail.previous() : null;
  goBack(router, href, () => !previous || previous.split('#')[0] !== href);
}
