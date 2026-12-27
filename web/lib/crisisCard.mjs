// The 988 reply that follows the student (components/CrisisCard.js). A message, spoken words or an answer can turn out to be a
// crisis after the student has left the page that would have shown the reply. Every such verdict is heard here, in one place, and
// the card shows the reply at the top of whatever page they are on, unless a 988 reply is already in front of them.
// It holds no words of the student's: only that a reply is waiting, and since when. Pure JS (node tests), storage as declared.
import { onStudentReset, storeGet, storeRemove, studentSet } from './browserStore.mjs';

export const CARD_MS = 10 * 60 * 1000; // after a reload the card comes back for this long
export const SETTLE_MS = 400; // the page gets this long to show the reply itself
export const SEEN_MS = 3000; // a reply the page has shown this long has been seen
export const LOAD_MS = 1500; // and this long after a reload

let account = 0; // changes with every sign-out or change of account: a verdict on the last account's words shows nothing here
let waiting = null; // { from, user, since, seen, up }: when the card may show, to whom, when the verdict came, since when the page shows it, and whether the card is up
let read = null; // { since }: the last reply the page showed for SEEN_MS, unless the student closed it on a card (replyLeaving)
const listeners = new Set();
const changed = () => [...listeners].forEach(listener => listener());
onStudentReset(() => { account += 1; waiting = null; read = null; changed(); });

export const cardAccount = () => account;
export const cardWaiting = () => waiting;
export function onCard(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// A crisis verdict is in. `asked`: cardAccount() when the words were sent.
export function crisisArrived(asked = account, now = Date.now()) {
  if (asked !== account) return;
  // A card that is up already stays up for the next verdict.
  waiting = { from: waiting && !waiting.seen && waiting.from <= now ? waiting.from : now + SETTLE_MS, since: now, up: Boolean(waiting?.up) };
  changed();
}

// The page has shown the reply (`seen`), or the student closed the card: then it is over, and nothing brings it back but a new verdict.
export function cardDone(user, { seen = false } = {}) {
  read = seen && waiting ? { since: waiting.since } : null;
  waiting = null;
  storeRemove('session', `cordiaCrisisCard:${user}`);
  changed();
}

// The page is about to take away a reply that is in front of the student, and not because they moved on from it: "Open full page"
// asks for the same chat, and a page or chat they had asked for before the reply came opens only now. It follows them, also when they
// have read it, until they close it. `delay`: how long the next page gets to show the reply itself.
export function replyLeaving({ delay = SETTLE_MS, now = Date.now(), onPage = replyOnPage() } = {}) {
  if (waiting?.up || (!waiting && !(read && onPage))) return; // a card that is up just stays
  waiting = { from: now + delay, since: (waiting || read).since };
  read = null;
  changed();
}

// The wait is written down for a reload of this tab, under the account: when the verdict came, which a reload does not renew.
export function keepCard(user) {
  if (user && waiting) studentSet('session', `cordiaCrisisCard:${user}`, waiting.since);
}
export function restoreCard(user, now = Date.now()) {
  if (!user || waiting) return;
  const since = Number(storeGet('session', `cordiaCrisisCard:${user}`));
  if (!since) return;
  if (now - since < 0 || now - since >= CARD_MS) { storeRemove('session', `cordiaCrisisCard:${user}`); return; }
  waiting = { from: now + LOAD_MS, since };
  changed();
}

// Whether the page shows a 988 reply itself: drawn, not in a closed panel, and, in a chat, the last thing said or on the screen
// right now (an old one far up the thread is not). 'behind' when a window the student opened, or another tab, is over it: they see it once they
// close that window, so nothing comes up over what they are doing, and it is not taken as seen. Voice mode is not such a window: it takes the
// whole screen and can stay for long, so a reply under it is not on the page.
export function replyOnPage(doc = document, view = window) {
  const drawn = node => node.getClientRects().length > 0 && !node.closest('[inert]');
  const replies = [...doc.querySelectorAll('.tutor-crisis-text')].filter(node => {
    if (node.closest('.crisis-card') || !drawn(node)) return false;
    const message = node.closest('.cordia-tutor-message');
    if (!message) return true;
    const all = [...doc.querySelectorAll('.cordia-tutor-message')].filter(other => other.parentElement === message.parentElement);
    const box = node.getBoundingClientRect();
    return all.at(-1) === message || (box.bottom > 0 && box.top < view.innerHeight);
  });
  if (!replies.length) return '';
  if (doc.hidden) return 'behind'; // another app or tab is in front: not seen yet
  // A later window is on top: a reply in the top one is seen, whatever is open under it.
  const windows = [...doc.querySelectorAll('[aria-modal="true"]')].filter(drawn);
  const isUnder = (dialog, node) => Boolean(node.closest('[aria-modal="true"]')) && Boolean(dialog.compareDocumentPosition(node) & 4);
  const over = node => windows.filter(dialog => !dialog.contains(node) && !isUnder(dialog, node));
  if (replies.some(node => !over(node).length)) return 'seen';
  return replies.every(node => over(node).some(dialog => dialog.matches('.voice-view'))) ? '' : 'behind';
}

// Where Tab goes while the card is over a window that keeps Tab inside (`stops`: the window's controls, `cardStops`: the card's): from
// the window's end to the card, through it, and back to the window's start; Shift+Tab the other way. null: the window's own business.
export function cardTab(stops, cardStops, active, back) {
  const ring = [...stops, ...cardStops];
  const at = ring.indexOf(active);
  if (at < 0) return null;
  const next = ring[(at + (back ? -1 : 1) + ring.length) % ring.length];
  return cardStops.includes(active) || cardStops.includes(next) ? next : null;
}

// Where the card goes, down from `top` to `end`, clear of what is `taken` (a message box, voice mode's controls): the first free place that
// holds the whole reply (`need` tall), else the largest one, where its words scroll. It is never less than `least`, which shows both
// numbers: with no such place it covers what it must, up to the whole window (very large text: the words scroll).
export function cardPlace({ top, end, need, least, taken, gap = 8 }) {
  const free = [];
  let from = top;
  for (const box of [...taken].sort((a, b) => a.top - b.top)) {
    if (box.top - gap > from) free.push([from, Math.min(box.top - gap, end)]);
    from = Math.max(from, box.bottom + gap);
  }
  if (end > from) free.push([from, end]);
  const size = ([a, b]) => b - a;
  const whole = free.find(place => size(place) >= need);
  if (whole) return { top: whole[0], room: need };
  const [start, stop] = free.reduce((best, place) => (size(place) > size(best) ? place : best), [top, top]);
  const room = Math.min(Math.max(stop - start, Math.min(least, need)), end - top);
  return { top: Math.max(top, Math.min(start, end - room)), room };
}

// One look at the page: 'card' to show it, 'hide' while the page shows the reply or may still, 'done' once the page has shown it for
// SEEN_MS on end. A page can show a reply for a moment as the student leaves it: that one still follows them.
// A card that is up stays up when the reply comes to the page behind an open window: it goes once the reply is in front of them.
export function lookAgain(onPage, now = Date.now()) {
  if (onPage === 'behind' && waiting.up) return 'card';
  waiting.up = false;
  if (onPage) {
    waiting.from = now + SETTLE_MS; // if it goes, a page that is only being redrawn gets a moment
    waiting.seen = onPage === 'seen' ? waiting.seen || now : 0;
    return waiting.seen && now - waiting.seen >= SEEN_MS ? 'done' : 'hide';
  }
  waiting.seen = 0;
  waiting.up = now >= waiting.from;
  return waiting.up ? 'card' : 'hide';
}
