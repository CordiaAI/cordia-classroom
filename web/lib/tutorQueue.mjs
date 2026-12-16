// Messages sent while the Tutor is still answering (H2, Jude 2026-12-11: "I sent it 3 times and 2 got no reply and no
// notice"; H2b 2026-12-16: the safety review's fixes).
//
// Nothing a student sends is dropped:
//  - Every message sent while a turn runs is crisis-screened AT ONCE (POST /tutor/crisis-screen, the same screen a full
//    chat uses). A crisis shows the 988 reply straight away and is never queued, whatever else is waiting: the screen
//    runs BEFORE the queue is looked at, so a full queue never turns a crisis line away (H2b 1).
//  - Anything else waits in a small queue (shown in the thread as pending) and is sent, in order, when the running turn
//    ends. The server screens every message again when it is sent (POST /chat), so a queued message is never unscreened.
//  - A message that cannot go out is tried again after a short wait (1 s, 3 s, 8 s); after the last try, or when its chat
//    filled up meanwhile, it stays in the thread as "Didn't send" with its text until the student puts it back in the box
//    (added after whatever they have typed since) or dismisses it. It is never put back only when the box happens to be
//    empty, and never thrown away (H2b 2, 3).
//  - The queue is kept per account and chat in sessionStorage, so a reload brings it back (H2b 4). The key is a declared
//    student key (lib/browserStore.mjs), so sign-out removes it with the rest of the student's data.
// createSendQueue holds all of this; lib/useTutorChat.js is glue (it supplies screen, deliver and isIdle). Pure JS, so the
// node tests drive the real logic.

import { screenFullChatSend } from './tutorCrisis.mjs';

export const MAX_QUEUED = 3;
export const MAX_ATTEMPTS = 3;
export const BACKOFF_MS = [1000, 3000, 8000];
export const QUEUED_NOTE = 'Sending after your last message…';
export const QUEUE_FULL = 'Three messages are already waiting. Send more once the Tutor catches up.';
export const NOT_SENT_FULL = 'Not sent: this chat is full. Start a new chat, then put this back in the box to send it there.';
export const NOT_SENT = "Didn't send. Put it back in the box to try again.";
// The line under the box while the Tutor is answering. Only a typed message queues; a new guide or sheet (and voice) waits
// for the Tutor and is not sent, so it must not be told "it goes out right after" (H2b 7).
export const busyHint = kind => (kind === 'ask'
  ? 'The Tutor is still answering. Send it and it goes out right after.'
  : 'The Tutor is still answering. A new guide or sheet starts once it is done: send this then.');
export const STORE_NAME = 'cordiaTutorQueue';
export const STORE_PREFIX = `${STORE_NAME}:`;

// One key per account and chat: cordiaTutorQueue:<user>:<chat>. With no account or no chat nothing is read or written.
export const queueKey = (userId, chatId) => (userId && chatId ? `${STORE_PREFIX}${userId}:${chatId}` : '');

let counter = 0;
export const queuedItem = (question, sessionId = '', screenFailed = false) => (
  { id: `q${Date.now().toString(36)}${(counter += 1)}`, question, sessionId, attempts: 0, notBefore: 0, screenFailed: Boolean(screenFailed) });

// The message goes to the back of the queue, unless the queue is full.
export function enqueue(queue, item, max = MAX_QUEUED) {
  return queue.length >= max ? { queue, accepted: false } : { queue: [...queue, item], accepted: true };
}

// The text a "Didn't send" message goes back to the box as: after what the student has typed since, never instead of it.
export const withRestored = (box, question) => (String(box || '').trim() ? `${String(box).replace(/\s+$/, '')}\n\n${question}` : question);

// A message sent while busy: { crisis: reply } (screened FIRST, before the limit: shown at once, never queued), { full: true }
// (the chat is full and it was not a crisis), { limit: true } (the queue is full) or { queued: true, screenFailed }.
// `screen(question)` resolves to the crisis reply ('' when none) or { reply, failed } (failed: the screen could not be
// reached). `getQueue()` reads the queue as it is now (another send may have joined it while the screen was out) and
// `setQueue(next)` stores it.
export async function sendWhileBusy({ question, getQueue, setQueue, screen, chatFull = false, sessionId = '', max = MAX_QUEUED }) {
  const screened = await screen(question);
  const reply = typeof screened === 'string' ? screened : screened?.reply || '';
  const screenFailed = typeof screened === 'object' && Boolean(screened?.failed);
  if (reply) return { crisis: reply };
  // Not taken AND not screened: the caller must still show the standing 988 reply, so the flag goes back with the refusal.
  const unscreened = screenFailed ? { screenFailed: true } : {};
  if (chatFull) return { full: true, ...unscreened };
  // Read and written with nothing awaited between, so two sends racing the screen both join, in the order they were screened.
  const joined = enqueue(getQueue(), queuedItem(question, sessionId, screenFailed), max);
  if (!joined.accepted) return { limit: true, ...unscreened };
  setQueue(joined.queue);
  return { queued: true, screenFailed };
}

// The crisis screen for a message sent while busy: the one a full chat uses (screenFullChatSend, unchanged), plus whether it
// was reached at all. screenTyped folds "could not reach it" into "not a crisis", so the call is watched here: a failed
// call or an answer that is not a verdict means `failed`, and the message is then shown with the standing 988 reply (H2b 5).
export async function screenWhileBusy(apiFetch, text, attachments = [], attached = false) {
  let verdict = null;
  const call = async (...args) => { verdict = await apiFetch(...args); return verdict; };
  const screened = await screenFullChatSend(call, text, attachments, attached);
  return { reply: screened.reply, clearIds: screened.clearIds, failed: !(verdict && typeof verdict.crisis === 'boolean') };
}

const own = item => ({ id: item.id, question: item.question, sessionId: item.sessionId || '', attempts: item.attempts || 0,
  notBefore: item.notBefore || 0, screenFailed: Boolean(item.screenFailed), anchor: String(item.anchor || '') });

// Whether the standing 988 reply shows: some message on screen was never screened because the screen could not be reached. It
// may be waiting, unsent (its chat filled up, or its tries ran out: the server never saw it), or turned away with the
// text still in the box (`refused`).
// Which chat the queue belongs to. The server has ONE Tutor session per account (its id never changes between chats), so the
// session id alone would show chat A's waiting messages in chat B and send them there. The chat page knows the chat it opened
// (`pageChat`): that is the key. The Tutor page and the panel only know the live conversation, so their key is the session and
// each message also carries an `anchor`, the words that open its conversation (anchorOf): it is shown, and sent, only in the
// chat that starts with them.
export const chatKeyFor = ({ pageChat = '', sessionId = '' } = {}) => (pageChat ? String(pageChat) : String(sessionId || ''));
export const anchorOf = (messages, pageChat = '') => {
  if (pageChat) return '';
  const first = (messages || []).find(message => message?.role === 'user');
  return String(first?.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
};

// The turned-away message (queue or chat full, screen unreachable) keeps the 988 reply showing only while its text is still in the box.
export const refusedShown = (refused, box) => Boolean(refused) && String(box || '').trim() === refused;

export const showsStandingReply = (waiting, unsent, refused = false) => Boolean(refused)
  || [...(waiting || []), ...(unsent || [])].some(item => item.screenFailed);

// What the stored queue holds, read defensively (it is sessionStorage: another version or a hand-edited value must not
// break the chat). A message that was being sent when the page closed comes back as waiting: sent again, never lost.
export function parseStored(text) {
  try {
    const data = JSON.parse(text || 'null');
    const keep = list => (Array.isArray(list) ? list : []).filter(item => item && typeof item.question === 'string' && item.question.trim() && typeof item.id === 'string');
    return {
      queued: keep(data?.queued).map(own).slice(0, MAX_QUEUED),
      failed: keep(data?.failed).map(item => ({ ...own(item), reason: item.reason === 'full' ? 'full' : 'failed' })),
    };
  } catch {
    return { queued: [], failed: [] };
  }
}

// What becomes of a queued message after a try, as a pure step over { queued, failed }:
//   ok            it is gone (the thread has it as a real message now)
//   full          its chat filled up meanwhile: it moves to failed ("Not sent: this chat is full")
//   anything else (409 "already working", no connection): back to the front with a wait (BACKOFF_MS), and after
//                 MAX_ATTEMPTS tries to failed ("Didn't send")
export function applyResult({ queued, failed }, id, result, at = Date.now()) {
  const index = queued.findIndex(item => item.id === id);
  if (index < 0) return { queued, failed };
  const item = { ...queued[index] };
  delete item.sending;
  const rest = queued.filter((_, position) => position !== index);
  if (result?.ok) return { queued: rest, failed };
  if (result?.full) return { queued: rest, failed: [...failed, { ...own(item), reason: 'full' }] };
  const attempts = (item.attempts || 0) + 1;
  if (attempts >= MAX_ATTEMPTS) return { queued: rest, failed: [...failed, { ...own(item), attempts, reason: 'failed' }] };
  return { queued: [{ ...item, attempts, notBefore: at + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)] }, ...rest], failed };
}

// opts:
//   screen(question)  -> Promise<{ reply, failed, clearIds? }>: the crisis screen (see sendWhileBusy)
//   deliver(item)     -> Promise<{ ok } | { ok: false, full: true } | { ok: false }>: sends it as the chat's next message
//   isIdle()          -> whether the Tutor can take a message now
//   store             -> { get(key), set(key, value), remove(key) } or null (the browser's sessionStorage, through browserStore)
//   userId()          -> the signed-in account's id ('' with none)
export function createSendQueue({ screen, deliver, isIdle, store = null, userId = () => '', now = () => Date.now(),
  schedule = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); }, max = MAX_QUEUED } = {}) {
  let chat = '';
  let anchor = ''; // which conversation under this key (see anchorOf); '' where the key is the chat itself
  let queued = []; // [{ id, question, sessionId, attempts, notBefore, screenFailed, sending? }]
  let failed = []; // [{ ..., reason: 'full' | 'failed' }]
  let inflight = null; // { id, chat } while a message is being delivered
  let cancelWake = null;
  const screening = new Set(); // texts whose crisis screen is out
  let snapshot = { queued: [], failed: [] };
  const listeners = new Set();

  const keyFor = chatId => queueKey(userId(), chatId);
  // `mine`: the anchor whose messages `lists` holds; what the key stores for other anchors is kept. null: `lists` is everything.
  const write = (chatId, lists, mine = anchor) => {
    const where = keyFor(chatId);
    if (!store || !where) return;
    try {
      const others = mine === null ? { queued: [], failed: [] } : parseStored(store.get(where));
      const keep = list => list.filter(item => (item.anchor || '') !== mine);
      const queuedAll = [...(mine === null ? [] : keep(others.queued)), ...lists.queued];
      const failedAll = [...(mine === null ? [] : keep(others.failed)), ...lists.failed];
      if (!queuedAll.length && !failedAll.length) store.remove(where);
      else store.set(where, JSON.stringify({ v: 1, queued: queuedAll, failed: failedAll }));
    } catch { /* storage blocked: the queue still works in memory */ }
  };
  const read = chatId => {
    const where = keyFor(chatId);
    if (!store || !where) return { queued: [], failed: [] };
    try { return parseStored(store.get(where)); } catch { return { queued: [], failed: [] }; }
  };
  const publish = () => {
    // Shown: what is waiting (a message being sent right now is already the thread's own message) and what did not send.
    snapshot = { queued: queued.filter(item => !item.sending).map(own), failed: failed.map(item => ({ ...own(item), reason: item.reason })) };
    listeners.forEach(listener => listener());
  };
  const changed = () => { write(chat, { queued, failed }); publish(); };
  const wake = ms => {
    if (cancelWake) cancelWake();
    cancelWake = schedule(() => { cancelWake = null; pump(); }, Math.max(0, ms));
  };
  const stopWake = () => { if (cancelWake) { cancelWake(); cancelWake = null; } };

  // Moves the queue to a chat: its stored messages come back; the chat it leaves keeps its own stored copy.
  function attach(chatId, nextAnchor = '') {
    const next = chatId || '';
    if (next === chat && nextAnchor === anchor) { pump(); return; }
    stopWake();
    chat = next;
    anchor = nextAnchor;
    const stored = read(chat);
    const mine = item => (!item.sessionId || item.sessionId === chat) && (item.anchor || '') === anchor;
    queued = stored.queued.filter(mine);
    failed = stored.failed.filter(mine);
    publish();
    pump();
  }

  // Sign-out or a change of account: everything in memory goes (storage is cleared by sign-out itself: a declared student key).
  function reset() {
    stopWake();
    chat = '';
    anchor = '';
    queued = [];
    failed = [];
    inflight = null;
    publish();
  }

  // A message sent while the Tutor is busy. Resolves to
  //   { crisis: reply, clearIds }  the screen said crisis: shown at once, never queued (screened before anything else)
  //   { full: true }               the chat is full and it was not a crisis
  //   { limit: true }              three are already waiting
  //   { duplicate: true }          the same text is already being screened: nothing happens (the first send carries it)
  //   { switched: true }           the student moved to another chat while it was screened: nothing queued, text stays in the box
  //   { queued: true, screenFailed }
  async function submit(question, { chatFull = false } = {}) {
    // The same text sent again while its crisis screen is still out (Enter pressed twice before the box emptied) is the same
    // message: it is not queued twice.
    if (screening.has(question)) return { duplicate: true };
    screening.add(question);
    try { return await take(question, chatFull); } finally { screening.delete(question); }
  }

  async function take(question, chatFull) {
    const startedIn = chat;
    const startedAnchor = anchor;
    let details = {};
    let switched = false;
    const outcome = await sendWhileBusy({
      question, chatFull, sessionId: startedIn, max,
      // Read and written after the screen: if the student moved to another chat meanwhile, nothing joins that chat's list.
      getQueue: () => { switched = chat !== startedIn || anchor !== startedAnchor || !chat; return switched ? [] : queued; },
      setQueue: next => { if (!switched) queued = next.map(item => (item.anchor === undefined ? { ...item, anchor } : item)); },
      screen: async text => { const screened = await screen(text); details = screened || {}; return screened; },
    });
    if (outcome.queued) {
      if (switched) return { switched: true };
      changed();
      pump();
    }
    return outcome.crisis ? { ...outcome, clearIds: details.clearIds || [] } : outcome;
  }

  // The first waiting message goes out once the Tutor is idle and its wait (after a failed try) is over.
  function pump() {
    if (inflight || !chat || !queued.length || !isIdle()) return;
    const item = queued[0];
    const wait = (item.notBefore || 0) - now();
    if (wait > 0) { wake(wait); return; }
    inflight = { id: item.id, chat, anchor };
    queued = queued.map((each, position) => (position === 0 ? { ...each, sending: true } : each));
    changed();
    const sent = inflight;
    Promise.resolve().then(() => deliver(own(item))).then(
      result => settle(sent.id, result || { ok: false }),
      () => settle(sent.id, { ok: false }),
    );
  }

  function settle(id, result) {
    const where = inflight?.chat;
    const sameAnchor = inflight?.anchor === anchor;
    inflight = null;
    if (where === chat && sameAnchor) {
      ({ queued, failed } = applyResult({ queued, failed }, id, result, now()));
      changed();
    } else if (where) {
      // The student left that chat while it was being sent: its stored copy is brought up to date too.
      const stored = read(where);
      write(where, applyResult(stored, id, result, now()), null);
    }
    pump();
  }

  // A "Didn't send" message leaves the list; the caller puts its text back in the box (withRestored).
  function restore(id) {
    const item = failed.find(each => each.id === id);
    if (!item) return '';
    failed = failed.filter(each => each.id !== id);
    changed();
    return item.question;
  }

  // The student chose to let a "Didn't send" message go.
  function dismiss(id) {
    failed = failed.filter(each => each.id !== id);
    changed();
  }

  return {
    attach, reset, submit, pump, restore, dismiss,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot,
    get chat() { return chat; },
  };
}
