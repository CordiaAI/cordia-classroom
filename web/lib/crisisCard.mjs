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
let waiting = null; // { from, user, since, seen }: when the card may show, to whom, when the verdict came, and since when the page shows it
const listeners = new Set();
const changed = () => [...listeners].forEach(listener => listener());
onStudentReset(() => { account += 1; waiting = null; changed(); });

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
  waiting = { from: waiting && !waiting.seen && waiting.from <= now ? waiting.from : now + SETTLE_MS, since: now };
  changed();
}

// The page has shown the reply, or the student closed the card.
export function cardDone(user) {
  waiting = null;
  storeRemove('session', `cordiaCrisisCard:${user}`);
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
// close that window, so nothing comes up over what they are doing, and it is not taken as seen.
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
  return replies.some(node => windows.every(dialog => dialog.contains(node) || isUnder(dialog, node))) ? 'seen' : 'behind';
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

// One look at the page: 'card' to show it, 'hide' while the page shows the reply or may still, 'done' once the page has shown it for
// SEEN_MS on end. A page can show a reply for a moment as the student leaves it: that one still follows them.
export function lookAgain(onPage, now = Date.now()) {
  if (onPage) {
    waiting.from = now + SETTLE_MS; // if it goes, a page that is only being redrawn gets a moment
    waiting.seen = onPage === 'seen' ? waiting.seen || now : 0;
    return waiting.seen && now - waiting.seen >= SEEN_MS ? 'done' : 'hide';
  }
  waiting.seen = 0;
  return now >= waiting.from ? 'card' : 'hide';
}
