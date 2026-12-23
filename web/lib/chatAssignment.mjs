import { storeGet, storeRemove, studentSet } from './browserStore.mjs';

// The assignment a chat is about: { key, title }. Its instructions and rubric go with every question (lib/useTutorChat.js).
// It arrives in the address (?assignment=canvas-123&title=...&ask=...), which the chat page leaves for /chat/<id> at the
// first message, so the open chat's assignment is kept in this tab: a reload still has it.
const KEY = 'cordiaChatAssignment';

export function assignmentFromQuery(query = {}) {
  const key = typeof query.assignment === 'string' && /^[\w@.:-]{1,200}$/.test(query.assignment) ? query.assignment : '';
  if (!key) return null;
  return { key, title: typeof query.title === 'string' ? query.title.slice(0, 200) : '' };
}

// ?ask=... fills the box with a first question (e.g. "Check my draft against the rubric").
export const askFromQuery = (query = {}) => (typeof query.ask === 'string' ? query.ask.slice(0, 500) : '');

export function keepChatAssignment(userId, chatId, assignment) {
  if (!userId || !chatId || !assignment?.key) return false;
  return studentSet('session', KEY, JSON.stringify({ user: String(userId), chat: String(chatId), key: assignment.key, title: assignment.title || '' }));
}

export function chatAssignment(userId, chatId) {
  let kept = null;
  try { kept = JSON.parse(storeGet('session', KEY) || 'null'); } catch { kept = null; }
  if (!kept?.key || !userId || !chatId || kept.user !== String(userId) || kept.chat !== String(chatId)) return null;
  return { key: kept.key, title: kept.title || '' };
}

export const dropChatAssignment = () => storeRemove('session', KEY);
