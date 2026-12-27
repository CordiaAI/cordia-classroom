// The Tutor's crisis reply on the client (hotfix C2). The server screens every typed message (backend/services/
// tutor_crisis.py) and answers a crisis with CRISIS_TEXT. Three things happen here:
//  1. A reply that comes back UNSAVED (the chat was busy, moved on, or the save failed: POST /chat answers 200 with the
//     text and no session) is shown as a normal Tutor message and kept in the chat, with the student's own message.
//  2. A full chat (30 questions) asks POST /tutor/crisis-screen about the message; a crisis gets the same reply, anything
//     else gets "This chat is full". After a crisis reply in a full chat, the next message carries on in a new chat
//     (continuesInNewChat), so the student can keep talking.
//  3. The grading and check pages treat { crisis: true, reply } as a message, not a grade. Cards that mark a typed answer
//     on the device (Learn's fill-in and fill-the-blank) ask POST /tutor/crisis-screen first (screenTyped).
// Pure functions with the browser's storage passed in, so node tests can run them.

// Byte for byte the server's tutor_crisis.CRISIS_TEXT (tests/test_crisis_clients_web keeps the two in step).
import { pastedTextField, sentPasteIds } from './tutorLimits.mjs';
import { screenOnDevice } from './crisisWords.mjs';
import { cardAccount, crisisArrived } from './crisisCard.mjs';
export const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
  + "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
  + "if you want to keep talking.";

export const FULL_CHAT_MESSAGE = 'This chat is full. Start a new chat from the sidebar.';

// The reply POST /chat sent back without a saved session: its text is the crisis reply and it has no session.
export function isUnsavedCrisisReply(data) {
  return Boolean(data) && !data.session?.id && data.answer === CRISIS_TEXT;
}

// A grading or check answer that is the crisis reply: { crisis: true, reply }. Returns the text, or ''.
export function crisisReply(data) {
  return data && data.crisis === true && typeof data.reply === 'string' && data.reply ? data.reply : '';
}

// Asks the server (POST /tutor/crisis-screen: the screen alone, nothing saved, no model) whether typed text is a crisis.
// When the server gives no verdict (no connection, an error, a limit), the same words are looked for on this device
// (lib/crisisWords.mjs), so losing the connection never hides the number from someone who typed or said them.
// Resolves to the reply text, or '' when it is not one (the page then carries on as it did before: a full chat says it is
// full, a card marks the answer).
// The server reads up to 2 x 20,000 characters whole (the first 20,000 and the last 20,000 of anything longer, the way
// /chat's screen reads an oversized message), so a longer text is sent as its first and last 20,000.
export const SCREEN_HALF = 20_000;
// (More than 40,000 is unreachable from the composer: its cap is 20,000 and a longer paste becomes a chip, which goes in whole.)
export const forScreen = text => {
  const value = String(text);
  return value.length > 2 * SCREEN_HALF ? value.slice(0, SCREEN_HALF) + value.slice(-SCREEN_HALF) : value;
};

// `pasted`: the student's own "Pasted text" chips (the same pastedTextField source /chat uses), screened whole there.
// `light`: the full screen POST /chat runs on typed text (the soft phrases and their one light check too), for words that
// may never reach /chat.
// `limitMs`: an answer that has started but never finishes counts as none (`call`'s own timeout ends with the headers), so the
// device reads the words and nothing waits on it for ever. Just under the queue's own limit (SCREEN_LIMIT_MS, tutorQueue.mjs).
export async function screenTyped(call, text, pasted = {}, { light = false, limitMs = 17_000 } = {}) {
  const chips = Array.isArray(pasted?.pasted_text) ? { pasted_text: pasted.pasted_text } : {};
  const asked = cardAccount();
  let timer;
  const limit = new Promise(resolve => { timer = setTimeout(resolve, limitMs, null); });
  try {
    const answer = call('/tutor/crisis-screen', { method: 'POST', quiet: true, quietLimit: true, timeoutMs: 15000, body: JSON.stringify({ question: forScreen(text), ...chips, ...(light ? { light: true } : {}) }) });
    const data = await Promise.race([answer, limit]);
    if (typeof data?.crisis === 'boolean') return crisisReply(data);
  } catch { /* no answer: the device reads it */ } finally { clearTimeout(timer); }
  if (!screenOnDevice(text, chips.pasted_text, { light })) return '';
  crisisArrived(asked); // the reply follows the student if this page is gone (a verdict from the server says so in sendWords)
  return CRISIS_TEXT;
}

// A message from a full chat (30 questions).
export function screenFullChat(call, question, pasted = {}, options = {}) {
  return screenTyped(call, question, pasted, options);
}

// The line shown with the error when a message did not get through and the screen could not be reached either.
export const CRISIS_LINE = "If you're in crisis, call or text 988.";
export const withCrisisLine = message => `${message || "That didn't send."} ${CRISIS_LINE}`;
export const crisisLineIf = (failed, message) => (failed ? withCrisisLine(message) : message);

// POST /chat refuses with these only after its crisis screen has read the message (backend routers/chat.py _chat): a plan
// limit, or a chat that is busy or moved on. Any other failure may have come first (the rate limit, a lost connection).
const serverScreened = status => status === 402 || status === 409;

// Whether a message (typed or spoken) that got no answer still has to be screened by the web app. `result` is what
// useTutorChat's send() resolved to; `screened` marks one this app has screened already.
export const needsScreen = (question, result) => Boolean(question) && !result?.ok && !result?.screened && !serverScreened(result?.status);

// A typed answer sent to be marked, checked or answered. Those endpoints screen first and answer { crisis, reply }; an answer that
// came back with no mark (a limit, an error, no connection) may never have been read, so it is screened here, by the same free
// screen they use. Resolves to { reply, failed }: the supportive reply or '', and whether the screen could not be reached.
// `light`: the guide's Ask box, whose endpoint runs the full screen. `texts`: the typed text, or several (an answer and its work), each screened on its own as the server does.
export async function screenMarked(call, data, texts, { light = false } = {}) {
  const marked = typeof data?.credit === 'number' || typeof data?.correct === 'boolean' || Boolean(data?.verdict) || typeof data?.answer === 'string';
  if (marked || crisisReply(data)) return { reply: crisisReply(data), failed: false };
  const screened = await Promise.all([].concat(texts).filter(text => String(text || '').trim()).map(async text => {
    let verdict = null;
    const reply = await screenTyped(async (...args) => { verdict = await call(...args); return verdict; }, text, {}, { light });
    return { reply, failed: typeof verdict?.crisis !== 'boolean' };
  }));
  const reply = screened.find(item => item.reply)?.reply || '';
  return { reply, failed: !reply && screened.some(item => item.failed) };
}

// A full chat's send: screens the typed message and the student's pasted chips (only while attachments are the material),
// and says which chips to clear: exactly the ones sent, and only when the screen answered with the crisis reply (L1b: a
// crisis paste never makes the next message get a second reply). With no reply (not a crisis, or the screen failed) the
// chips stay, like the typed text, for the next try.
export async function screenFullChatSend(call, question, files, usesAttachments, options = {}) {
  const sent = usesAttachments ? files : [];
  const reply = await screenFullChat(call, question, pastedTextField(sent), options);
  return { reply, clearIds: reply ? sentPasteIds(sent) : [] };
}

// A full chat that has just given the crisis reply (a kept turn written after its last saved message): the next message
// is not turned away with "This chat is full"; it starts a new chat and is sent there.
export function continuesInNewChat(remaining, turns, savedCount) {
  return remaining <= 0 && Array.isArray(turns) && turns.some(turn => Number.isInteger(turn?.at) && turn.at >= savedCount);
}

// ---- Unsaved crisis turns kept in the chat ----
// { at, question, answer }: `at` is how many saved messages the chat had when the student wrote. They hold the student's
// own words, so they are kept per ACCOUNT and chat (cordiaCrisisTurns:<userId>:<chatId>) for this tab only, are never read
// for another account, and are all removed at sign-out (clearTurns, called by clearAuth in lib/api.js). With no account
// id nothing is read or written. This is the ONE place the key is written (the browser-store port is one declaration:
// { name: 'cordiaCrisisTurns', area: 'session', kind: 'student' }).
export const TURNS_PREFIX = 'cordiaCrisisTurns:';
const MAX_TURNS = 30;
const turnsKey = (userId, chatId) => `${TURNS_PREFIX}${userId}:${chatId}`;

// Which conversation a turn was written in (FB-PHANTOM, Jude 2026-12-17: "it keeps sending im suicidal every message even if i
// dont send that"). The live Tutor session keeps ONE id for every chat of an account (POST /tutor/session/new swaps its messages,
// not its id), so a turn kept under that id used to show in every later chat. Each turn now records the chat it belongs to by its
// saved messages: the text of the first one and of the one right before it. It shows only in a list that still reads that way.
// `at` = END (the page that sent it was gone before the reply came) shows last, only for END_MS after it was written.
export const END = Number.MAX_SAFE_INTEGER;
export const END_MS = 10 * 60 * 1000;
// Where a turn at END waits: apart from every chat, so leaving or opening a chat never drops it before it has been shown.
export const NEXT_CHAT = 'next';
// Sent when what waits there changes: an open chat reads it again.
export const CRISIS_TURNS_EVENT = 'cordia:crisis-turns';
const textOf = message => String(message?.text ?? message?.content ?? '');
export function anchorFor(messages, at, now = Date.now()) {
  const list = Array.isArray(messages) ? messages : [];
  if (at === END) return { first: '', after: '', written: now };
  return { first: textOf(list[0]), after: at > 0 ? textOf(list[at - 1]) : '' };
}
const anchored = turn => typeof turn.first === 'string' && typeof turn.after === 'string';
export function turnFits(messages, turn, now = Date.now()) {
  const list = Array.isArray(messages) ? messages : [];
  if (!turn || !anchored(turn) || !Number.isInteger(turn.at)) return false;
  if (turn.at === END) return Number.isFinite(turn.written) && now - turn.written >= 0 && now - turn.written < END_MS;
  if (turn.at < 0 || turn.at > list.length) return false;
  // A chat with no saved messages yet: only a turn written in an empty chat, and (the first message being unknown) only while
  // it stays empty, unless the turn names the message that starts it (`first`, carried on after a full chat).
  if (!list.length) return turn.at === 0 && turn.first === '';
  return textOf(list[0]) === turn.first && (turn.at === 0 || textOf(list[turn.at - 1]) === turn.after);
}

export function loadTurns(storage, userId, chatId) {
  if (!storage || !userId || !chatId) return [];
  try {
    const list = JSON.parse(storage.getItem(turnsKey(userId, chatId)) || '[]');
    // A turn written before FB-PHANTOM records no chat, so it can't be placed: it is never shown again.
    return Array.isArray(list) ? list.filter(turn => turn && typeof turn.question === 'string' && turn.answer === CRISIS_TEXT && Number.isInteger(turn.at) && anchored(turn)) : [];
  } catch {
    return [];
  }
}

// The turns kept under one key go (the student started or opened another chat: those under the shared session id belonged to the
// conversation being left).
export function dropTurns(storage, userId, chatId) {
  if (!storage || !userId || !chatId) return;
  try { storage.removeItem(turnsKey(userId, chatId)); } catch { /* storage blocked */ }
}

function writeTurns(storage, userId, chatId, list) {
  if (storage && userId && chatId) {
    try { storage.setItem(turnsKey(userId, chatId), JSON.stringify(list)); } catch { /* storage full or blocked: the chat still shows it */ }
  }
}

export function addTurn(storage, userId, chatId, turns, turn) {
  const next = [...turns, turn].slice(-MAX_TURNS);
  writeTurns(storage, userId, chatId, next);
  return next;
}

// A turn whose chat was not fully known when it was written is tied to the chat it is shown in, the first time it is shown there:
//  - written in an empty chat (first === ''): once that chat has its first message (the list is then one or two long: the
//    message and its reply), the turn records it, so the pair stays in this chat as it goes on and never shows in another;
//  - written for a page the student had left (at === END): it is placed last in the chat they are in now, for good.
// Returns the turns with those changes and whether any changed. Pure; the hook stores the result (saveSettled).
const sameTurn = (a, b) => a.question === b.question && a.at === b.at && a.first === b.first && a.after === b.after;
// `justStarted`: this same chat had no messages a moment ago (the hook tracks it), the only time an empty-chat turn is tied to it.
export function settleTurns(messages, turns, now = Date.now(), { justStarted = false } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  let changed = false;
  const next = (turns || []).map(turn => {
    const startsHere = justStarted && turn?.at === 0 && turn.first === '' && list.length && list.length <= 2 && textOf(list[0]) !== '' && anchored(turn);
    if (!startsHere && !turnFits(list, turn, now)) return turn;
    if (turn.at === END) { changed = true; return { at: list.length, question: turn.question, answer: turn.answer, ...anchorFor(list, list.length) }; }
    if (startsHere) { changed = true; return { ...turn, first: textOf(list[0]) }; }
    return turn;
  });
  return { turns: next, changed };
}

// A reply that waited for the student's next chat (NEXT_CHAT) has been shown: it now belongs to that chat alone (saveSettled).
export function takeNextTurns(storage, userId, shown) {
  const waiting = loadTurns(storage, userId, NEXT_CHAT);
  const left = waiting.filter(turn => !shown.some(old => sameTurn(old, turn)));
  if (left.length === waiting.length) return;
  if (left.length) writeTurns(storage, userId, NEXT_CHAT, left);
  else dropTurns(storage, userId, NEXT_CHAT);
}

// The settled turns replace the ones they came from under each key (other turns kept there stay as they are). Under `home`, the
// key of the chat it is shown in, a settled turn that is not there yet is added, so that chat keeps it after a reload.
export function saveSettled(storage, userId, chatIds, before, after, home = '') {
  [...new Set([home, ...chatIds].filter(Boolean))].forEach(chatId => {
    const stored = loadTurns(storage, userId, chatId);
    let touched = false;
    const next = stored.map(turn => {
      const index = before.findIndex(old => sameTurn(old, turn));
      if (index < 0 || sameTurn(before[index], after[index])) return turn;
      touched = true;
      return after[index];
    });
    if (chatId === home) {
      after.forEach((turn, index) => {
        if (!(before[index] && sameTurn(before[index], turn)) && !next.some(kept => sameTurn(kept, turn))) { next.push(turn); touched = true; }
      });
    }
    if (touched) writeTurns(storage, userId, chatId, next.slice(-MAX_TURNS));
  });
}

// Sign-out, an expired sign-in or a change of account: every kept turn goes (any account's).
export function clearTurns(storage) {
  if (!storage) return;
  try {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key && key.startsWith(TURNS_PREFIX)) storage.removeItem(key);
    }
  } catch { /* storage blocked */ }
}

// The chat's saved messages with each kept crisis turn placed where it was written, as a normal pair of messages: the
// student's own words, then the Tutor's reply. A turn whose place is past the end goes last.
// Only turns written in THIS chat (turnFits) are placed.
export function withTurns(messages, allTurns, now = Date.now()) {
  const saved = Array.isArray(messages) ? messages : [];
  const turns = (allTurns || []).filter(turn => turnFits(saved, turn, now));
  if (!turns.length) return saved;
  const out = [];
  const placed = new Set();
  const place = at => turns.forEach((turn, index) => {
    if (!placed.has(index) && turn.at <= at) {
      placed.add(index);
      out.push({ role: 'user', text: turn.question, local: true }, { role: 'ai', text: turn.answer, local: true, crisis: true });
    }
  });
  saved.forEach((message, index) => { place(index); out.push(message); });
  place(Infinity);
  return out;
}
