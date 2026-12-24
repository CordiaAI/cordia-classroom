import { useEffect, useSyncExternalStore } from 'react';
import { apiFetch, getUserId } from './api';
import { onTutorChats } from './tutorChats';
import { createChatStore } from './chatStore.mjs';
import { keepTutorChat, peekKeptTutorChat } from './tutorKept.mjs';
import { TURNS_PREFIX } from './tutorCrisis.mjs';
import { HOME_ROUTE } from './newShell.mjs';

// Saved chats in the browser: one store for this page load (the rules: lib/chatStore.mjs). The chat
// page (pages/home.js, also at /chat/[id]), the sidebar's Recent chats (components/Sidebar.js) and a
// class page's Chats tab read and change chats only through here.
//
// For a class page's Chats tab:
//   classChats(classId) -> Promise<{ chats: Chat[], editable: boolean, failed: boolean }>
//   onChatsChanged(listener) -> unsubscribe; call classChats again when it fires.
//   Chat: { id, title, guide_id, class_id, live, created_at, updated_at }, newest activity first.
//   Each opens at chatHref(chat.id). title is '' until the chat has a first message ("Tutor chat").

// Every request answers with its body and HTTP status, or { failed } when there was no answer.
const request = (path, options = {}) => apiFetch(path, { ...options, reportFailure: true, withStatus: true });

// Deleting the live chat, or starting or opening one, changes the Tutor's conversation: any Tutor
// on the page reloads its session (lib/useTutorChat.js listens).
const tutorChanged = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event('cordia:tutor-refresh')); };

// The store belongs to the signed-in account (getUserId): another account signing in, or signing out,
// empties it at once (lib/chatStore.mjs), so one account's chat titles never show for another.
const store = createChatStore({ request, identify: getUserId, onTutorChanged: tutorChanged });

if (typeof window !== 'undefined') {
  // The Tutor panel or page started, resumed or deleted a chat, or its conversation grew.
  onTutorChats(() => store.refreshSoon());
  // Another tab may have changed things: look again when this one comes back (at most every 15s).
  const onBack = () => { if (!document.hidden) store.load({ maxAge: 15000 }); };
  window.addEventListener('focus', onBack);
  document.addEventListener('visibilitychange', onBack);
  // This tab signed out or in (api.js setToken and clearAuth post this), or another tab did (the
  // saved sign-in is shared): the store lets go of the other account's chats right now.
  window.addEventListener('message', event => { if (event.source === window && event.data?.type === 'CORDIA_AUTH_UPDATED') store.check(); });
  window.addEventListener('storage', event => { if (!event.key || ['authToken', 'userId'].includes(event.key)) store.check(); });
}

const serverSnapshot = { chats: null, editable: false, failed: false, loaded: false, toast: null };

// { chats, editable, failed, loaded, toast }, kept current. Loads the list the first time.
export function useChats() {
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot, () => serverSnapshot);
  useEffect(() => { store.load(); }, []);
  return snapshot;
}

export const chatHref = id => `/chat/${encodeURIComponent(id)}`;
// The chat the Tutor is in now (the live one), as its page: '' when there is none.
export const liveChatHref = () => { const live = (store.snapshot().chats || []).find(chat => chat.live); return live ? chatHref(live.id) : ''; };

export const loadChats = options => store.load(options);
export const getChat = id => store.getChat(id);
export const startChat = options => store.start(options);
export const openChat = (id, options) => store.openChat(id, options);
export const renameChat = (id, title) => store.rename(id, title);
export const moveChat = (id, classId) => store.move(id, classId);
export const deleteChat = id => store.remove(id);
export const restoreChat = id => store.restore(id);
export const classChats = classId => store.classChats(classId);
export const keepOpenChat = chat => store.keepOpen(chat);
export const showChatMessage = text => store.say(text);
export const showMoreChats = () => store.showMore();
export const dismissChatToast = id => store.dismiss(id);
export const onChatsChanged = listener => store.subscribe(listener);
// A guide moved to another class or was deleted (lib/guideActions.js): chats are filed by their guide's class.
export const guidesChanged = () => store.guidesChanged();

// Unsaved crisis replies kept in this tab under no listed chat: a listed chat's own page shows its own.
function hasLooseTurns(chats) {
  const own = `${TURNS_PREFIX}${getUserId()}:`;
  const listed = new Set((chats || []).map(chat => String(chat.id)));
  try { return Object.keys(window.sessionStorage).some(key => key.startsWith(own) && !listed.has(key.slice(own.length))); } catch { return false; }
}

// Whether this tab still keeps a crisis reply the server could not save, in any chat.
export const keepsCrisisReply = () => hasLooseTurns([]);

// A crisis reply that could not be saved has no chat to open: the Tutor page shows it (lib/tutorCrisis.mjs keeps it).
// It opens on that conversation (the kept mark): a new one there would drop the reply. A kept draft stays as it is.
// '' when there is none.
export async function crisisTutorHref() {
  if (!keepsCrisisReply()) return '';
  await inTime(store.load());
  if (!hasLooseTurns(store.snapshot().chats)) return '';
  if (!peekKeptTutorChat(getUserId())) keepTutorChat(getUserId());
  return '/tutor';
}

// Where a phone's Tutor button goes with the new shell on: back to the live chat when one was kept for this account
// (Cordia's cursor closed the Tutor, Learn's Back to Tutor: lib/tutorKept.mjs), else the chat home, on the guide the
// student is looking at.
// The tap never waits long on a slow connection: past TAP_WAIT_MS it opens the Tutor page, which finds the kept chat itself.
const TAP_WAIT_MS = 800;
const inTime = work => Promise.race([work.then(() => true, () => false), new Promise(resolve => setTimeout(() => resolve(false), TAP_WAIT_MS))]);
export async function phoneTutorHref(guideId = '') {
  if (peekKeptTutorChat(getUserId())) {
    if (!await inTime(store.load({ fresh: true }))) return '/tutor';
    const live = liveChatHref();
    if (live) return live;
  }
  const crisis = await crisisTutorHref();
  if (crisis) return crisis;
  return guideId ? `${HOME_ROUTE}?guide=${encodeURIComponent(guideId)}` : HOME_ROUTE;
}

// Where a chat opens with the new shell's switch off: the Tutor page with that chat.
// The live conversation reopens as it is; a saved one through the Tutor page's own resume
// (/tutor?chat=<id>); a chat that can't be found sends the student to the Dashboard.
export async function tutorPageFor(id) {
  const found = await store.getChat(id);
  if (found.ok && found.chat.live) return { href: '/tutor', keep: true };
  if (found.ok) return { href: `/tutor?chat=${encodeURIComponent(found.chat.id)}`, keep: false };
  return { href: '/dashboard', keep: false };
}
