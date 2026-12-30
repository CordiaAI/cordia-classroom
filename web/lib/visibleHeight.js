import { useEffect } from 'react';

// While `on`, --visible-h and --visible-top on <html> follow the part of the window the student can see. iOS slides the
// keyboard over the page without resizing it, so a full-height phone chat sized to the window would leave its message
// box under the keyboard (styles/system.css, .chat-home.is-chat).
// --visible-h under SHORT also sets data-short: a 988 reply then gets the room of the line under the message box (styles/phone.css).
const SHORT = 480;
const EDGE = 12; // clear of the thread's faded edges

// Where a thread scrolls to for a 988 reply: its first line at the top. Where that would leave its numbers below the thread (a
// small phone with the keyboard up), its numbers instead.
export function crisisTop(thread, reply) {
  const box = thread.getBoundingClientRect();
  const at = y => thread.scrollTop + y - box.top;
  const links = [...reply.querySelectorAll('a')].map(link => link.getBoundingClientRect());
  const firstLine = at(reply.getBoundingClientRect().top) - 8;
  if (!links.length) return Math.max(0, firstLine);
  const first = at(Math.min(...links.map(link => link.top)));
  const last = at(Math.max(...links.map(link => link.bottom)));
  const spare = (thread.clientHeight - (last - first)) / 2; // the numbers' lines in the middle, when they only just fit
  return Math.max(0, firstLine, Math.min(last + EDGE - thread.clientHeight, first - (spare > 0 ? Math.min(EDGE, spare) : EDGE)));
}

// The thread, and its newest reply when that is the 988 one.
function lastCrisis() {
  const thread = document.querySelector('.chat-home-thread');
  const last = [...(thread?.querySelectorAll('.cordia-tutor-message.ai') || [])].at(-1);
  return { thread, reply: last?.matches('[data-crisis="true"], .is-crisis') ? last : null };
}

function keepCrisisInView() {
  const { thread, reply } = lastCrisis();
  if (reply) thread.scrollTo({ top: crisisTop(thread, reply) });
}

// Where a thread scrolls to for what came under its 988 reply (a message that failed and its notice): as far down as the reply's
// numbers stay on the screen. `node`: what to show, else the thread's end. null: the newest reply isn't the 988 one.
export function underCrisis(node = null) {
  const { thread, reply } = lastCrisis();
  const links = [...(reply?.querySelectorAll('a') || [])];
  if (!links.length) return null;
  const at = y => thread.scrollTop + y - thread.getBoundingClientRect().top;
  const end = (node ? at(node.getBoundingClientRect().bottom) + EDGE : thread.scrollHeight) - thread.clientHeight;
  const first = at(Math.min(...links.map(link => link.getBoundingClientRect().top))) - EDGE;
  return Math.max(0, Math.min(node ? Math.max(end, thread.scrollTop) : end, first));
}

// When a chat's newest reply is the 988 one, its numbers are in view as the chat opens (a reload, Back, a link: it would start at
// its first line), and stay there when the thread gets shorter under them (a notice, a longer message in the box). A student who
// scrolled away from them is left where they are. `chat` and `ready`: which chat is open, and whether the page is drawn.
export function useCrisisInView(open, chat, ready) {
  useEffect(() => {
    if (!open) return undefined;
    keepCrisisInView();
    const { thread } = lastCrisis();
    if (!thread) return undefined;
    let height = thread.clientHeight;
    const watch = new ResizeObserver(() => {
      const before = height;
      height = thread.clientHeight;
      const links = height < before ? [...(lastCrisis().reply?.querySelectorAll('a') || [])] : [];
      const top = thread.getBoundingClientRect().top;
      if (links.length && links.every(link => { const at = link.getBoundingClientRect(); return at.top >= top && at.bottom <= top + before; })) keepCrisisInView();
    });
    watch.observe(thread);
    return () => watch.disconnect();
  }, [open, chat, ready]);
}

export function useVisibleHeight(on) {
  useEffect(() => {
    const view = window.visualViewport;
    if (!on || !view) return undefined;
    const root = document.documentElement;
    let shown = 0;
    const update = () => {
      if (view.scale > 1.01) return; // pinched in: the page keeps its size
      const height = Math.round(view.height);
      root.style.setProperty('--visible-h', `${height}px`);
      root.style.setProperty('--visible-top', `${Math.round(view.offsetTop)}px`);
      root.toggleAttribute('data-short', height < SHORT);
      if (shown && height !== shown) requestAnimationFrame(keepCrisisInView); // once the thread has its new height
      shown = height;
    };
    update();
    view.addEventListener('resize', update);
    view.addEventListener('scroll', update);
    return () => {
      view.removeEventListener('resize', update);
      view.removeEventListener('scroll', update);
      root.style.removeProperty('--visible-h');
      root.style.removeProperty('--visible-top');
      root.removeAttribute('data-short');
    };
  }, [on]);
}
