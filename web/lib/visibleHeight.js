import { useEffect } from 'react';

// While `on`, --visible-h and --visible-top on <html> follow the part of the window the student can see. iOS slides the
// keyboard over the page without resizing it, so a full-height phone chat sized to the window would leave its message
// box under the keyboard (styles/system.css, .chat-home.is-chat).
// The keyboard takes half the thread: when the newest reply is the crisis one, it stays in view from its first line, so its
// numbers are never behind the message box.
export function keepCrisisInView() {
  const thread = document.querySelector('.chat-home-thread');
  const last = [...(thread?.querySelectorAll('.cordia-tutor-message.ai') || [])].at(-1);
  if (!last?.matches('[data-crisis="true"], .is-crisis')) return;
  thread.scrollTo({ top: Math.max(0, thread.scrollTop + last.getBoundingClientRect().top - thread.getBoundingClientRect().top - 8) });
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
    };
  }, [on]);
}
