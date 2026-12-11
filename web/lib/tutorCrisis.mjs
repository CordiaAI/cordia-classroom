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
// Resolves to the reply text, or '' when it is not one or the screen couldn't be reached (the page then carries on as
// it did before: a full chat says it is full, a card marks the answer).
// The server reads up to 2 x 20,000 characters whole (the first 20,000 and the last 20,000 of anything longer, the way
// /chat's screen reads an oversized message), so a longer text is sent as its first and last 20,000.
export const SCREEN_HALF = 20_000;
// (More than 40,000 is unreachable from the composer: its cap is 20,000 and a longer paste becomes a chip, which goes in whole.)
export const forScreen = text => {
  const value = String(text);
  return value.length > 2 * SCREEN_HALF ? value.slice(0, SCREEN_HALF) + value.slice(-SCREEN_HALF) : value;
};

// `pasted`: the student's own "Pasted text" chips (the same pastedTextField source /chat uses), screened whole there.
export async function screenTyped(call, text, pasted = {}) {
  try {
    const chips = Array.isArray(pasted?.pasted_text) ? { pasted_text: pasted.pasted_text } : {};
    const data = await call('/tutor/crisis-screen', { method: 'POST', quiet: true, quietLimit: true, timeoutMs: 15000, body: JSON.stringify({ question: forScreen(text), ...chips }) });
    return crisisReply(data);
  } catch {
    return '';
  }
}

// A message from a full chat (30 questions).
export function screenFullChat(call, question, pasted = {}) {
  return screenTyped(call, question, pasted);
}

// A full chat's send: screens the typed message and the student's pasted chips (only while attachments are the material),
// and says which chips to clear: exactly the ones sent, and only when the screen answered with the crisis reply (L1b: a
// crisis paste never makes the next message get a second reply). With no reply (not a crisis, or the screen failed) the
// chips stay, like the typed text, for the next try.
export async function screenFullChatSend(call, question, files, usesAttachments) {
  const sent = usesAttachments ? files : [];
  const reply = await screenFullChat(call, question, pastedTextField(sent));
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

export function loadTurns(storage, userId, chatId) {
  if (!storage || !userId || !chatId) return [];
  try {
    const list = JSON.parse(storage.getItem(turnsKey(userId, chatId)) || '[]');
    return Array.isArray(list) ? list.filter(turn => turn && typeof turn.question === 'string' && turn.answer === CRISIS_TEXT && Number.isInteger(turn.at)) : [];
  } catch {
    return [];
  }
}

export function addTurn(storage, userId, chatId, turns, turn) {
  const next = [...turns, turn].slice(-MAX_TURNS);
  if (storage && userId && chatId) {
    try { storage.setItem(turnsKey(userId, chatId), JSON.stringify(next)); } catch { /* storage full or blocked: the chat still shows it */ }
  }
  return next;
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
export function withTurns(messages, turns) {
  const saved = Array.isArray(messages) ? messages : [];
  if (!turns?.length) return saved;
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
