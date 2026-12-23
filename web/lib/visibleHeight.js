import { useEffect } from 'react';

// While `on`, --visible-h and --visible-top on <html> follow the part of the window the student can see. iOS slides the
// keyboard over the page without resizing it, so a full-height phone chat sized to the window would leave its message
// box under the keyboard (styles/system.css, .chat-home.is-chat).
export function useVisibleHeight(on) {
  useEffect(() => {
    const view = window.visualViewport;
    if (!on || !view) return undefined;
    const root = document.documentElement;
    const update = () => {
      if (view.scale > 1.01) return; // pinched in: the page keeps its size
      root.style.setProperty('--visible-h', `${Math.round(view.height)}px`);
      root.style.setProperty('--visible-top', `${Math.round(view.offsetTop)}px`);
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
