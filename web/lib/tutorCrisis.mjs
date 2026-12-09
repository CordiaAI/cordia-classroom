// The Tutor's crisis reply on the client (hotfix C2). The server screens every typed message (backend/services/
// tutor_crisis.py) and answers a crisis with CRISIS_TEXT. Three things happen here:
//  1. A reply that comes back UNSAVED (the chat was busy, moved on, or the save failed: POST /chat answers 200 with the
//     text and no session) is shown as a normal Tutor message and kept in the chat, with the student's own message.
//  2. A full chat (30 questions) asks POST /tutor/crisis-screen about the message; a crisis gets the same reply, anything
//     else gets "This chat is full".
//  3. The grading and check pages treat { crisis: true, reply } as a message, not a grade.
// Pure functions with the browser's storage passed in, so node tests can run them.

// Byte for byte the server's tutor_crisis.CRISIS_TEXT (tests/test_crisis_clients_web keeps the two in step).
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

// Asks the server whether a message from a full chat is a crisis. Resolves to the reply text, or '' when it is not one
// or the screen couldn't be reached (the chat then says it is full, as before).
export async function screenFullChat(call, question) {
  try {
    const data = await call('/tutor/crisis-screen', { method: 'POST', quiet: true, timeoutMs: 15000, body: JSON.stringify({ question: String(question).slice(0, 50_000) }) });
    return crisisReply(data);
  } catch {
    return '';
  }
}

// ---- Unsaved crisis turns kept in the chat ----
// { at, question, answer }: `at` is how many saved messages the chat had when the student wrote. They are kept per chat
// (session id) for this tab, so the conversation shows them again after a reload; they never leave the browser.
const KEY = 'cordiaCrisisTurns:';
const MAX_TURNS = 30;

export function loadTurns(storage, sessionId) {
  if (!storage || !sessionId) return [];
  try {
    const list = JSON.parse(storage.getItem(KEY + sessionId) || '[]');
    return Array.isArray(list) ? list.filter(turn => turn && typeof turn.question === 'string' && turn.answer === CRISIS_TEXT && Number.isInteger(turn.at)) : [];
  } catch {
    return [];
  }
}

export function addTurn(storage, sessionId, turns, turn) {
  const next = [...turns, turn].slice(-MAX_TURNS);
  if (storage && sessionId) {
    try { storage.setItem(KEY + sessionId, JSON.stringify(next)); } catch { /* storage full or blocked: the chat still shows it */ }
  }
  return next;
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
