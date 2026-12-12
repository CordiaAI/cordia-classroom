// Messages sent while the Tutor is still answering (H2, Jude 2026-12-11: "I sent it 3 times and 2 got no reply and no notice").
// They are never dropped: each is screened for a crisis AT ONCE (POST /tutor/crisis-screen, the same screen a full chat
// uses: a crisis shows the 988 reply straight away and nothing is queued), and anything else waits in a small queue,
// shown in the thread as pending, and is sent when the running turn ends. The server screens every message again when
// it is sent (POST /chat), so a queued message is never unscreened. Pure functions, so node tests can run them; the hook
// (lib/useTutorChat.js) holds the state.

export const MAX_QUEUED = 3;
export const MAX_ATTEMPTS = 3;
export const QUEUED_NOTE = 'Sending after your last message…';
export const QUEUE_FULL = 'Three messages are already waiting. Send more once the Tutor catches up.';

let counter = 0;
export const queuedItem = (question, sessionId = '') => ({ id: `q${++counter}`, question, sessionId, attempts: 0 });

// The message goes to the back of the queue, unless the queue is full.
export function enqueue(queue, item, max = MAX_QUEUED) {
  return queue.length >= max ? { queue, accepted: false } : { queue: [...queue, item], accepted: true };
}

// What to send next: the first waiting message, once the Tutor is idle.
export function nextQueued(queue, busy) {
  return busy || !queue.length ? null : { item: queue[0], rest: queue.slice(1) };
}

// A queued message that failed to send goes back to the front to try again (a 409 "already working" from the server, or no
// connection), up to MAX_ATTEMPTS; after that null, and the caller puts the text back in the box.
export function retry(rest, item, max = MAX_ATTEMPTS) {
  return item.attempts + 1 >= max ? null : [{ ...item, attempts: item.attempts + 1 }, ...rest];
}

// A message sent while busy: { crisis: reply } (screened first; shown at once, never queued), { full: true } (nothing to
// queue), { limit: true } (the queue is full) or { queued: true }. `screen(question)` resolves to the crisis reply
// or ''; `getQueue()` reads the queue as it is now (another send may have joined it while the screen was out) and
// `setQueue(next)` stores it.
export async function sendWhileBusy({ question, getQueue, setQueue, screen, chatFull = false, sessionId = '', max = MAX_QUEUED }) {
  if (!chatFull && getQueue().length >= max) return { limit: true };
  const reply = await screen(question);
  if (reply) return { crisis: reply };
  if (chatFull) return { full: true };
  // Read and written with nothing awaited between, so two sends racing the screen both join, in the order they were screened.
  const joined = enqueue(getQueue(), queuedItem(question, sessionId), max);
  if (!joined.accepted) return { limit: true };
  setQueue(joined.queue);
  return { queued: true };
}
