// Once a crisis reply (or the standing 988 reply) is on screen, nothing the student asked for before it takes them away from it:
// not the Tutor's earlier answer still on its way, not a walk already moving (lib/agentCursor.js), not a message that was
// waiting its turn (lib/tutorQueue.mjs). What they ask for after it works as always. The earlier answer itself still shows, with
// its link, so the place is one tap away.
//
// An asker takes crisisMark() when the student asks and gives it to mayLeave() before it opens anything. One count for the whole
// window: the reply may be shown by another part of the app than the one that is about to open a page. Pure JS (node tests).

let shown = 0; // crisis replies shown so far
const screens = new Set(); // crisis screens still out
const listeners = new Set();

export const crisisMark = () => shown;
export const NEVER_LEAVE = -1; // the mark of a message that was already waiting when a crisis reply showed

// A crisis reply is on screen (or is being put there now).
export function crisisShown() {
  shown += 1;
  [...listeners].forEach(listener => listener());
}
export function onCrisisShown(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// The standing 988 reply for messages that never got a screen: it counts when one of them is new here, not each time a page draws
// the same ones again (a walk to another page would stop itself).
const unscreened = new Set();
export function unscreenedShown(ids) {
  const fresh = ids.filter(id => !unscreened.has(id));
  fresh.forEach(id => unscreened.add(id));
  if (fresh.length) crisisShown();
}

// A message whose crisis screen is still out: nothing opens until its verdict is in. Resolves to what `promise` does.
export function whileScreening(promise) {
  const settled = Promise.resolve(promise).then(() => {}, () => {});
  screens.add(settled);
  settled.then(() => screens.delete(settled));
  return promise;
}

export const screeningNow = () => screens.size > 0;

// Whether something asked for at `mark` may still take the student to another page.
export async function mayLeave(mark) {
  while (screens.size && mark === shown) await Promise.all([...screens]);
  return mark === shown;
}
