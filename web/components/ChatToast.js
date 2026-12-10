import { useEffect, useRef } from 'react';
import { MESSAGE_MS, UNDO_MS } from '../lib/chatStore.mjs';
import { dismissChatToast, restoreChat, useChats } from '../lib/chats';
import { toasts } from '../lib/toasts';

// Puts focus somewhere sensible when the thing that had it goes away: the chat's row in Recent
// chats, else the folded sidebar's chats button, else New chat.
export function focusChatRow(id) {
  requestAnimationFrame(() => {
    const row = id ? document.querySelector(`[data-chat-row="${CSS.escape(String(id))}"] .c-side-chat`) : null;
    const target = [row, document.querySelector('.c-side-chats-icon'), document.querySelector('.c-side-new')]
      .find(element => element && element.offsetParent !== null);
    target?.focus({ preventScroll: true });
  });
}
const chatsWayIn = () => [document.querySelector('.c-side-chats-icon'), document.querySelector('.c-side-new')].find(element => element && element.offsetParent !== null) || null;

// The saved-chats toast (lib/chats.js): "<chat title> deleted" with Undo for 6 seconds, or one plain line (a rename the
// server refused, a chat that can't come back) for 5. It draws nothing itself: it hands the store's toast to the
// app's one toast host (lib/toasts.js, components/ToastHost.js), so it shares the one live Undo with every page
// and can never cover a page's toast or be covered by one. Mounted once, by the sidebar. As before: the time stops
// while the pointer or keyboard focus is on it (hold), and Undo also answers to Ctrl+Z (Command+Z on a Mac) from
// anywhere except a box that holds text (shortcut); the host's live region says so to a screen reader.
export default function ChatToast() {
  const { toast } = useChats();
  const hosted = useRef({ storeId: null, hostId: null });

  useEffect(() => {
    const was = hosted.current;
    if (toast?.id === was.storeId) return;
    // The store's toast went (restored elsewhere, signed out): its Undo leaves the host without a word. A newer
    // store toast does not withdraw it: a newer Undo takes its place in the host (and the line names it), and a
    // plain message stacks above it.
    if (was.hostId && !toast) toasts.withdraw(was.hostId);
    hosted.current = { storeId: toast?.id ?? null, hostId: null };
    if (was.hostId && toast && toast.kind !== 'deleted') hosted.current.hostId = was.hostId;
    if (!toast) return;
    if (toast.kind === 'deleted') {
      const storeId = toast.id;
      const chatId = toast.chatId;
      hosted.current.hostId = toasts.undo({
        title: toast.title || 'Chat', verb: 'deleted', ms: UNDO_MS, hold: true, shortcut: true, className: 'c-chat-toast',
        onUndo: async () => { const result = await restoreChat(chatId); focusChatRow(result.ok ? chatId : ''); },
        // Its window ended, or a newer Undo anywhere made it final: the delete stands.
        onFinal: () => dismissChatToast(storeId),
        onGone: () => { if (hosted.current.storeId === storeId) hosted.current.hostId = null; },
        focusAfter: chatsWayIn,
      });
      return;
    }
    toasts.say(toast.text, { ms: MESSAGE_MS, className: 'c-chat-toast' });
  }, [toast?.id]);

  return null;
}
