// A crisis in words that were on their way when the sign-in ended. The server read nothing, and the page they were typed on goes
// with the sign-in, so the words are read here (lib/crisisWords.mjs) before that, and the sign-in page shows the 988 reply
// (pages/index.js). Only when it happened is written down, never the words. Pure JS (node tests), storage as declared.
import { screenOnDevice } from './crisisWords.mjs';
import { deviceSet, storeGet, storeRemove } from './browserStore.mjs';

const KEY = 'cordiaCrisisSignedOut';
export const SHOW_MS = 10 * 60 * 1000;

const out = new Set(); // words with no verdict yet: { text, pasted, light }
let ended = false; // the sign-in is over and the page is still on its way out

// Holds `words` until `promise` settles; resolves to what it does. Words sent while the page is still leaving are read at once.
export function wordsOnTheirWay(words, promise) {
  out.add(words);
  if (ended) signInEnded();
  const done = () => { out.delete(words); };
  Promise.resolve(promise).then(done, done);
  return promise;
}

// The student's own words in each call that carries some (crisisStay.mjs carriesWords): the fields the server's screen reads, never
// the question they were asked or its right answer. `light`: the server gives them its full screen; a press's words are the
// button's, so they get the word screen only.
const FIELDS = [
  [/^\/chat$/, ['question'], sent => !(sent.tool || sent.confirm)],
  [/^\/tutor\/crisis-screen$/, ['question'], sent => Boolean(sent.light)],
  [/^\/guides\/[^/]+\/ask$/, ['question'], () => true],
  [/^\/tutor\/voice-quiz\/(start|turn)$/, ['heard'], () => true],
  [/^\/practice\/grade$/, ['student_answer', 'work'], () => false],
  [/^\/study-aids\/check$/, ['attempt'], () => false],
  [/^\/quiz\/[^/]+\/grade$/, ['answer'], () => false],
  [/^\/quiz\/[^/]+\/why$/, ['chosen'], () => false],
];
export function wordsIn(path, body) {
  let sent = null;
  try { sent = JSON.parse(body); } catch { /* not JSON: no words of theirs */ }
  const [, names, light] = FIELDS.find(([route]) => route.test(path)) || [];
  if (!names || !sent || typeof sent !== 'object') return null;
  const text = names.map(name => sent[name]).filter(value => typeof value === 'string');
  return { text, pasted: Array.isArray(sent.pasted_text) ? sent.pasted_text : [], light: light(sent) };
}

// The sign-in is over: call before the page is left.
export function signInEnded(now = Date.now()) {
  ended = true;
  const crisis = [...out].some(({ text, pasted, light }) => text.some(each => screenOnDevice(each, [], { light })) || screenOnDevice('', pasted));
  if (crisis) deviceSet('session', KEY, String(now));
}

// Whether the sign-in page shows the reply: for ten minutes in this tab, a reload included, until it is closed or
// someone signs in.
export function crisisAtSignIn(now = Date.now()) {
  const at = Number(storeGet('session', KEY));
  if (at && now - at >= 0 && now - at < SHOW_MS) return true;
  storeRemove('session', KEY);
  return false;
}
// Closed on the sign-in page: it stays closed.
export const closeCrisisAtSignIn = () => storeRemove('session', KEY);
// Someone is signed in, maybe another student: nothing of the last sign-in is shown to them or read again. `sameStudent`: a new
// token for whoever is signed in already, so their words still on their way stay (each leaves when its call settles).
export function signedInAgain({ sameStudent = false } = {}) {
  ended = false;
  if (!sameStudent) out.clear();
  storeRemove('session', KEY);
}
