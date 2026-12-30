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
//  - The queue is kept per account in sessionStorage, so a reload brings it back (H2b 4). The key is a declared student key
//    (lib/browserStore.mjs), so sign-out removes it with the rest of the student's data.
// Whose a waiting message is (H2b, third round). Never worked out from the chat's words (they change when a first turn fails or
// a crisis reply is not saved):
//  A. In memory, a waiting message belongs to the conversation that is open. That changes only on an explicit event (the
//     student starts a new chat or opens another: switchConversation, or the page being left), never because the messages
//     reverted, the session refreshed or the first message created a chat.
//  B. After a reload or a chat switch, a stored message is sent by itself ONLY when it records the real id of a chat and that is
//     the id of the open chat, which has finished loading (open({ chatId, loaded })).
//  C. Anything whose chat cannot be confirmed (no recorded id, or no id for the open chat: the Tutor page and the panel have
//     none) is never sent by itself and never hidden: it shows as "Didn't send" (put back in the box, or dismiss) in whatever
//     chat is open. A message recorded for a different, known chat waits in storage and is sent when that chat is open.
// createSendQueue holds all of this; lib/useTutorChat.js is glue (it supplies screen, deliver and isIdle). Pure JS, so the
// node tests drive the real logic.

import { screenFullChatSend } from './tutorCrisis.mjs';
import { crisisMark } from './crisisStay.mjs';

export const MAX_QUEUED = 3;
export const MAX_ATTEMPTS = 3;
export const BACKOFF_MS = [1000, 3000, 8000];
// The crisis screen is given this long, answer body included; after it the call counts as failed (the 988 reply shows with the
// message) and the same text can be sent again.
export const SCREEN_LIMIT_MS = 20_000;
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

// One key per account: cordiaTutorQueue:<user>, holding every stored message of that account, each with the chat it was sent in
// (chatId, '' when that was not known). With no account nothing is read or written.
export const queueKey = userId => (userId ? `${STORE_PREFIX}${userId}` : '');

let counter = 0;
export const queuedItem = (question, screenFailed = false, chatId = '') => (
  { id: `q${Date.now().toString(36)}${(counter += 1)}`, question, attempts: 0, notBefore: 0, screenFailed: Boolean(screenFailed), chatId: String(chatId || '') });

// The message goes to the back of the queue, unless the queue is full.
export function enqueue(queue, item, max = MAX_QUEUED) {
  return queue.length >= max ? { queue, accepted: false } : { queue: [...queue, item], accepted: true };
}

// The text a "Didn't send" message goes back to the box as: after what the student has typed since, never instead of it.
export const withRestored = (box, question) => (String(box || '').trim() ? `${String(box).replace(/\s+$/, '')}\n\n${question}` : question);

// The box after a message was taken from it (queued, or answered with the 988 reply): only the words that were sent go; anything
// typed while the screen call was out stays (H2b M-1). If the student has edited those words, the box is left as it is.
export function withoutSent(box, sent) {
  const text = String(box ?? '');
  const gone = String(sent ?? '').trim();
  if (!gone) return text;
  const at = text.indexOf(gone);
  if (at < 0) return text;
  const before = text.slice(0, at).trimEnd();
  const after = text.slice(at + gone.length).trimStart();
  return before && after ? `${before} ${after}` : before || after;
}

// A message sent while busy: { crisis: reply } (screened FIRST, before the limit: shown at once, never queued), { full: true }
// (the chat is full and it was not a crisis), { limit: true } (the queue is full) or { queued: true, screenFailed }.
// `screen(question)` resolves to the crisis reply ('' when none) or { reply, failed } (failed: the screen could not be
// reached). `getQueue()` reads the queue as it is now (another send may have joined it while the screen was out) and
// `setQueue(next)` stores it.
export async function sendWhileBusy({ question, getQueue, setQueue, screen, chatFull = false, max = MAX_QUEUED }) {
  const screened = await screen(question);
  const reply = typeof screened === 'string' ? screened : screened?.reply || '';
  const screenFailed = typeof screened === 'object' && Boolean(screened?.failed);
  if (reply) return { crisis: reply };
  // Not taken AND not screened: the caller must still show the standing 988 reply, so the flag goes back with the refusal.
  const unscreened = screenFailed ? { screenFailed: true } : {};
  if (chatFull) return { full: true, ...unscreened };
  // Read and written with nothing awaited between, so two sends racing the screen both join, in the order they were screened.
  const joined = enqueue(getQueue(), queuedItem(question, screenFailed), max);
  if (!joined.accepted) return { limit: true, ...unscreened };
  setQueue(joined.queue);
  return { queued: true, screenFailed };
}

// The crisis screen for a message sent while busy: the one a full chat uses (screenFullChatSend, unchanged), plus whether it
// was reached at all. screenTyped answers with the reply when the device's own word screen finds a crisis; with no verdict from
// the server and nothing found here, `failed` is true, and the message is then shown with the standing 988 reply (H2b 5).
export async function screenWhileBusy(apiFetch, text, attachments = [], attached = false, options = {}) {
  let verdict = null;
  const call = async (...args) => { verdict = await apiFetch(...args); return verdict; };
  const screened = await screenFullChatSend(call, text, attachments, attached, options);
  return { reply: screened.reply, clearIds: screened.clearIds, failed: !screened.reply && typeof verdict?.crisis !== 'boolean' };
}

const own = item => ({ id: item.id, question: item.question, attempts: item.attempts || 0,
  notBefore: item.notBefore || 0, screenFailed: Boolean(item.screenFailed), chatId: String(item.chatId || ''),
  ...(item.pasteUnread ? { pasteUnread: true } : {}),
  ...(item.stay ? { stay: true } : {}) }); // stay: sent before a 988 reply showed, so its answer opens no page (crisisStay.mjs)

// Whether the standing 988 reply shows: some message on screen was never screened because the screen could not be reached. It
// may be waiting, unsent (its chat filled up, or its tries ran out: the server never saw it), or turned away with the text
// still in the box (`refused`, nextRefused below). It also shows for a message that WAS screened, is a crisis and was never sent.
export const showsStandingReply = (waiting, unsent, refused = false) => Boolean(refused)
  || [...(waiting || []), ...(unsent || [])].some(item => item.screenFailed || item.pasteUnread);

// The standing 988 reply for a turned-away message (`refused`: { question, crisis }, or '').
//  - For a message that could not be screened, it stays until a later screen of a message succeeds, a message is sent, the box is
//    emptied or the student opens another chat; editing the text does not remove it (H2b M-2).
//  - For what IS a crisis (`crisis`), it stays until the Tutor has answered a later message or the student opens another chat:
//    deleting the words, or a message that goes out and fails, never takes the number away.
// `seq` numbers the replies in the order they came up; `asOf` is the newest one when the answered message was sent (or the switch
// began), so an answer that was already on its way never removes a reply that came up after it was asked for.
// `event`: { type: 'turned-away', question, crisis, seq } | 'screened' | 'sent' | { type: 'answered' | 'switch', asOf } | { type: 'box', box }.
export function nextRefused(current, event) {
  switch (event?.type) {
    case 'turned-away': return { question: String(event.question || ''), crisis: Boolean(event.crisis || current?.crisis), seq: event.seq || 0 };
    case 'screened': case 'sent': return current?.crisis ? current : '';
    case 'answered': case 'switch': return current?.seq > event.asOf ? current : '';
    case 'box': return current?.crisis || String(event.box || '').trim() ? current : '';
    default: return current;
  }
}

// What the stored queue holds, read defensively (it is sessionStorage: another version or a hand-edited value must not
// break the chat). Nothing is dropped here: a cap is for new sends, never for what was already stored (H2b M-3). A message
// that was being sent when the page closed comes back as waiting: sent again, never lost.
export function parseStored(text) {
  try {
    const data = JSON.parse(text || 'null');
    const keep = list => (Array.isArray(list) ? list : []).filter(item => item && typeof item.question === 'string' && item.question.trim() && typeof item.id === 'string');
    return {
      queued: keep(data?.queued).map(own),
      failed: keep(data?.failed).map(item => ({ ...own(item), reason: item.reason === 'full' ? 'full' : 'failed' })),
    };
  } catch {
    return { queued: [], failed: [] };
  }
}

// What becomes of one STORED message once the open chat is known (rules B and C above). `kind` is the list it was stored in.
//   'hold'  the open chat has not finished loading: nothing is decided, nothing is sent
//   'send'  waiting, and it records the open chat's real id: it goes out by itself, in order
//   'keep'  it records another, known chat: it stays in storage for that chat (and goes out there)
//   'show'  its chat cannot be confirmed (no recorded id, or the open chat has none): "Didn't send", in whatever chat is open
export function placement(item, kind, { chatId = '', loaded = false } = {}) {
  if (!loaded) return 'hold';
  const recorded = String(item?.chatId || '');
  if (chatId && recorded && recorded !== chatId) return 'keep';
  return kind === 'queued' && chatId && recorded === chatId ? 'send' : 'show';
}

// What becomes of a queued message after a try, as a pure step over { queued, failed }:
//   ok            it is gone (the thread has it as a real message now)
//   full          its chat filled up meanwhile: it moves to failed ("Not sent: this chat is full")
//   anything else (409 "already working", no connection): back to the front with a wait (BACKOFF_MS), and after
//                 MAX_ATTEMPTS tries to failed ("Didn't send")
//   unscreened    (with a failure) text pasted since it was queued went with it and no screen could be reached: it carries the
//                 standing 988 reply, as a message that was never screened does
// A message that fails is recorded under `chatId`, the chat it was sent in, when that is known.
export function applyResult({ queued, failed }, id, result, at = Date.now(), chatId = '') {
  const index = queued.findIndex(item => item.id === id);
  if (index < 0) return { queued, failed };
  const item = { ...queued[index] };
  delete item.sending;
  const rest = queued.filter((_, position) => position !== index);
  const record = extra => ({ ...own(item), chatId: item.chatId || chatId, ...extra });
  if (result?.ok) return { queued: rest, failed };
  item.pasteUnread = Boolean(result?.unscreened); // each try answers for itself: a later one that was read takes the reply away
  if (result?.full) return { queued: rest, failed: [...failed, record({ reason: 'full' })] };
  const attempts = (item.attempts || 0) + 1;
  if (result?.final || attempts >= MAX_ATTEMPTS) return { queued: rest, failed: [...failed, record({ attempts, reason: 'failed' })] };
  return { queued: [{ ...item, attempts, notBefore: at + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)] }, ...rest], failed };
}

// Every queue of a mounted hook in this window, so a message that finds no home in the hook that took it (the student left that
// page while the crisis screen was out) reaches the page they are on now.
const live = new Set();

// opts:
//   screen(question)  -> Promise<{ reply, failed, clearIds? }>: the crisis screen (see sendWhileBusy)
//   deliver(item)     -> Promise<{ ok } | { ok: false, full: true } | { ok: false }>: sends it as the chat's next message
//   isIdle()          -> whether the Tutor can take a message now
//   store             -> { get(key), set(key, value), remove(key) } or null (the browser's sessionStorage, through browserStore)
//   userId()          -> the signed-in account's id ('' with none)
export function createSendQueue({ screen, deliver, isIdle, store = null, userId = () => '', now = () => Date.now(),
  schedule = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); }, max = MAX_QUEUED, screenLimit = SCREEN_LIMIT_MS } = {}) {
  let user = '';
  let where = { chatId: '', loaded: false }; // the open chat: its real id ('' when it has none or it is not known) and whether it has loaded
  let queued = []; // this conversation's waiting messages: [{ id, question, attempts, notBefore, screenFailed, chatId, sending? }]
  let failed = []; // shown as "Didn't send": [{ ..., reason: 'full' | 'failed' }]
  const known = new Set(); // ids this queue holds or has held; stored messages of other chats are not in it and are never touched
  let inflight = null; // { id } while a message is being delivered
  let convo = 0; // changes only on an explicit event: a new chat, another chat, an account change
  let gone = false; // the hook that owns it is unmounted
  let cancelWake = null;
  const screening = new Set(); // texts whose crisis screen is out
  let snapshot = { queued: [], failed: [] };
  const listeners = new Set();

  const keyNow = () => queueKey(user);
  const readStore = () => {
    const key = keyNow();
    if (!store || !key) return { queued: [], failed: [] };
    try { return parseStored(store.get(key)); } catch { return { queued: [], failed: [] }; }
  };
  const writeStore = (lists, forUser = user) => {
    const key = queueKey(forUser);
    if (!store || !key) return;
    try {
      if (!lists.queued.length && !lists.failed.length) store.remove(key);
      else store.set(key, JSON.stringify({ v: 2, queued: lists.queued, failed: lists.failed }));
    } catch { /* storage blocked: the queue still works in memory */ }
  };
  // Memory goes to storage (stamped with the open chat's real id when it has one); what other chats stored stays as it was.
  const persist = () => {
    queued.forEach(item => known.add(item.id));
    failed.forEach(item => known.add(item.id));
    if (!store || !keyNow()) return;
    const stored = readStore();
    const others = list => list.filter(item => !known.has(item.id));
    writeStore({
      queued: [...others(stored.queued), ...queued.map(item => ({ ...own(item), chatId: item.chatId || where.chatId }))],
      failed: [...others(stored.failed), ...failed.map(item => ({ ...own(item), reason: item.reason }))],
    });
  };
  const publish = () => {
    // Shown: what is waiting (a message being sent right now is already the thread's own message) and what did not send.
    snapshot = { queued: queued.filter(item => !item.sending).map(own), failed: failed.map(item => ({ ...own(item), reason: item.reason })) };
    listeners.forEach(listener => listener());
  };
  const changed = () => { persist(); publish(); };
  const wake = ms => {
    if (cancelWake) cancelWake();
    cancelWake = schedule(() => { cancelWake = null; pump(); }, Math.max(0, ms));
  };
  const stopWake = () => { if (cancelWake) { cancelWake(); cancelWake = null; } };
  const clearMemory = () => { stopWake(); queued = []; failed = []; known.clear(); inflight = null; convo += 1; };

  // Takes what the account has stored into view, as placement decides. Whatever is moved is read once: it is in `known` after.
  function claim() {
    if (!where.loaded || !keyNow()) return false;
    const stored = readStore();
    let moved = false;
    for (const [kind, list] of [['queued', stored.queued], ['failed', stored.failed]]) {
      for (const each of list) {
        if (known.has(each.id)) continue;
        // Stored under the id this chat had before it was carried on: the same chat.
        const item = where.from && each.chatId === where.from ? { ...each, chatId: where.chatId } : each;
        const verdict = placement(item, kind, where);
        if (verdict === 'keep' || verdict === 'hold') continue;
        known.add(item.id);
        moved = true;
        if (verdict === 'send') queued.push(item);
        else failed.push({ ...item, reason: item.reason === 'full' ? 'full' : 'failed' });
      }
    }
    return moved;
  }

  // The open chat, as the page knows it: its real id ('' when it has none, or it is not known) and whether it has loaded. Called
  // whenever either changes. Messages in memory stay with the open conversation whatever this says (rule A); this only decides
  // what is taken in from storage, and what a message is recorded under (once, when the chat first has an id).
  // `from` is the id this same chat had before (a saved chat carried on gets a new one); `started` says a message sent here made it.
  // Any other change of id is the student opening a different chat, and ends the conversation like switchConversation does.
  function open({ chatId = '', loaded = false, from = '', started = false } = {}) {
    const account = userId() || '';
    if (account !== user) { clearMemory(); user = account; publish(); }
    const next = { chatId: chatId ? String(chatId) : '', loaded: Boolean(loaded), from: from ? String(from) : '' };
    const continues = started || (Boolean(next.from) && next.from === where.chatId);
    if (next.chatId && next.chatId !== where.chatId && !continues) switchConversation();
    const same = next.chatId === where.chatId && next.loaded === where.loaded;
    // A waiting message records the chat it was sent in as soon as that chat has a real id, and keeps it: the page falling back to
    // the home when a first message fails (no id) does not take it away, so a reload still sends it in its own chat. What is
    // still here after the check above is this conversation's, so it goes with the chat when its id changes.
    if (next.chatId && next.chatId !== where.chatId) queued = queued.map(item => (item.sending && inflight?.convo !== convo ? item : { ...item, chatId: next.chatId }));
    where = next;
    const claimed = claim();
    if (claimed || (!same && (queued.length || failed.length))) { persist(); publish(); }
    pump();
  }

  // The student started a new chat or opened another one (the only events that end a conversation). What waits in memory
  // cannot be told to belong to the new one: with a real chat id it stays with its chat, out of view, and goes out when that chat
  // is open; with none it shows as "Didn't send" in the chat they are in now.
  function switchConversation() {
    convo += 1;
    const waiting = queued.filter(item => !item.sending);
    if (waiting.length) {
      persist(); // each is stored under its own chat's id, when that is known
      const placed = waiting.filter(item => item.chatId || where.chatId);
      const unplaced = waiting.filter(item => !item.chatId && !where.chatId);
      placed.forEach(item => known.delete(item.id));
      failed = [...failed, ...unplaced.map(item => ({ ...own(item), reason: 'failed' }))];
      queued = queued.filter(item => item.sending);
      persist();
    }
    publish();
  }

  // Sign-out or a change of account: everything in memory goes (storage is cleared by sign-out itself: a declared student key).
  function reset() {
    clearMemory();
    user = '';
    publish();
  }

  // Another queue stored a message for this account (see holdElsewhere): looked at again.
  function refresh() {
    if ((userId() || '') !== user) return;
    if (claim()) { persist(); publish(); pump(); }
  }

  // The crisis screen, with an overall limit: if it has not answered in screenLimit ms (body included) it counts as failed, so the
  // duplicate guard is let go and the message is shown with the standing 988 reply.
  const limited = text => new Promise(resolve => {
    let done = false;
    let cancel = () => {};
    const finish = value => { if (!done) { done = true; cancel(); resolve(value); } };
    cancel = schedule(() => finish({ reply: '', clearIds: [], failed: true }), screenLimit);
    let call;
    try { call = Promise.resolve(screen(text)); } catch (error) { call = Promise.reject(error); }
    call.then(value => finish(value ?? { reply: '', clearIds: [], failed: true }), () => finish({ reply: '', clearIds: [], failed: true }));
  });

  // A message sent while the Tutor is busy. Resolves to
  //   { crisis: reply, clearIds }  the screen said crisis: shown at once, never queued (screened before anything else); `switched`
  //                                when the student has moved on meanwhile (it is shown where they are now)
  //   { full: true }               the chat is full and it was not a crisis
  //   { limit: true }              three are already waiting in this chat
  //   { duplicate: true }          the same text is already being screened: nothing happens (the first send carries it)
  //   { switched: true }           the student moved to another chat while it was screened: nothing queued, text stays in the box
  //   { held: true, screenFailed } moved on AND the screen could not be reached: it shows as "Didn't send" in the chat they are in now
  //   { accountChanged: true }     someone signed out (or another account signed in) while it was screened: the words, the verdict
  //                                and the reply belong to the first account, so nothing is kept or shown
  //   { queued: true, screenFailed }
  async function submit(question, { chatFull = false } = {}) {
    // The same text sent again while its crisis screen is still out (Enter pressed twice before the box emptied) is the same
    // message: it is not queued twice.
    if (screening.has(question)) return { duplicate: true };
    screening.add(question);
    try { return await take(question, chatFull); } finally { screening.delete(question); }
  }

  async function take(question, chatFull) {
    const startedConvo = convo;
    const asked = crisisMark();
    const startedUser = user;
    const startedAccount = userId() || '';
    const here = () => convo === startedConvo && user === startedUser && !gone;
    let details = {};
    const outcome = await sendWhileBusy({
      question, chatFull, max,
      // Read and written after the screen: if the student moved on meanwhile, nothing joins the conversation they are in now.
      getQueue: () => (here() ? queued : []),
      setQueue: next => { if (here()) queued = next.map(item => (item.chatId || !where.chatId ? item : { ...item, chatId: where.chatId })); if (here() && crisisMark() !== asked) stay(queued.at(-1)?.id); },
      screen: async text => { const screened = await limited(text); details = screened || {}; return screened; },
    });
    if ((userId() || '') !== startedAccount) return { accountChanged: true };
    if (outcome.crisis) return { ...outcome, clearIds: details.clearIds || [], ...(here() ? {} : { switched: true, gone }) };
    if (outcome.queued) {
      if (!here()) {
        if (!outcome.screenFailed) return { switched: true };
        holdElsewhere(question, startedUser);
        return { held: true, screenFailed: true };
      }
      changed();
      pump();
    }
    return outcome;
  }

  // Never screened and the student is elsewhere now: the message is kept as "Didn't send" where they are (with the standing 988
  // reply, which an unscreened message carries), not dropped and not sent into a chat it was not meant for.
  function holdElsewhere(question, forUser) {
    if (!forUser || (userId() || '') !== forUser) return; // another account is signed in: nothing of this one is shown to it
    const item = { ...queuedItem(question, true), reason: 'failed' };
    if (!gone && user === forUser) {
      known.add(item.id);
      failed = [...failed, item];
      changed();
      return;
    }
    const stored = parseStored(store?.get(queueKey(forUser)));
    writeStore({ queued: stored.queued, failed: [...stored.failed, item] }, forUser);
    [...live].forEach(other => other.refresh());
  }

  // The first waiting message goes out once the Tutor is idle and its wait (after a failed try) is over, and only once the open
  // chat has loaded.
  function pump() {
    if (inflight || gone || !where.loaded || !queued.length || !isIdle()) return;
    const item = queued[0];
    const wait = (item.notBefore || 0) - now();
    if (wait > 0) { wake(wait); return; }
    const sent = { id: item.id, convo };
    inflight = sent;
    queued = queued.map((each, position) => (position === 0 ? { ...each, sending: true } : each));
    changed();
    Promise.resolve().then(() => deliver(own(item))).then(
      result => settle(sent, result || { ok: false }),
      () => settle(sent, { ok: false }),
    );
  }

  function settle(sent, result) {
    if (inflight !== sent) return; // the queue was cleared meanwhile (sign-out)
    inflight = null;
    // It failed after the student moved to another chat: shown as "Didn't send", never tried again in the chat open now.
    const moved = sent.convo !== convo;
    ({ queued, failed } = applyResult({ queued, failed }, sent.id, moved ? { ...result, final: true } : result, now(), moved ? '' : where.chatId));
    changed();
    pump();
  }

  // A 988 reply is on screen now: the messages already waiting still go out, but their answers take the student nowhere.
  function stay(id) { queued = queued.map(item => (id && item.id !== id ? item : { ...item, stay: true })); }
  function stayHere() {
    if (!queued.some(item => !item.stay)) return;
    stay();
    changed();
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

  // The hook is mounted: its queue can be reached by other queues (holdElsewhere); the returned function is its cleanup.
  function connect() {
    gone = false;
    live.add(api);
    return () => { gone = true; live.delete(api); stopWake(); };
  }

  const api = {
    open, switchConversation, reset, submit, pump, stayHere, restore, dismiss, connect, refresh,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot,
    get where() { return { ...where }; },
  };
  return api;
}
