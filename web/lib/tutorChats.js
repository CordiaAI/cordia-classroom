import { apiFetch } from './api';
import { onStudentReset } from './browserStore.mjs';

// Recent chats for the sidebar: the Tutor's open conversation and its saved chats (GET /tutor/chats).
// The Tutor (components/AIChatWidget.js) is always mounted, so it reports its conversation here as
// it changes, and says when the saved list changed (a new chat started, one resumed or deleted).
let live = [];
const listeners = new Set();
// Sign-out or another account: the open conversation is nobody's now (lib/browserStore.mjs).
onStudentReset(() => { live = []; listeners.forEach(listener => listener({ saved: true })); });

export function liveMessages() {
  return live;
}

export function reportTutorSession(messages) {
  const next = Array.isArray(messages) ? messages : [];
  const count = (list, user) => list.filter(message => (message?.role === 'user') === user).length;
  const asked = count(live, true);
  const replies = count(live, false);
  live = next;
  // A new question, or a new reply: the chat list is read again (a reply is when the backend starts naming the chat,
  // and the list says `naming` until the title is there).
  if (count(next, true) !== asked || count(next, false) > replies) listeners.forEach(listener => listener({ saved: false }));
}

export function tutorChatsChanged() {
  listeners.forEach(listener => listener({ saved: true }));
}

export function onTutorChats(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The saved chats, newest first; [] when there are none or the list can't load.
export async function loadSavedChats() {
  const data = await apiFetch('/tutor/chats').catch(() => null);
  return Array.isArray(data?.chats) ? data.chats : [];
}
