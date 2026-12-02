import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toasts, useToastHost } from '../lib/toasts';

// The app's one toast host (lib/toastHost.mjs has the rules). Mounted once, by the layout, so it outlives every
// page: an Undo made on the guide page is still here, and still works, in Library. Nothing else draws a toast.
// One fixed column in one z-index layer (--z-toast), placed clear of what holds the bottom of the window: the
// tab bar, a composer, the Tutor bubble; and between the sidebar and the tool rail. Placement is measured, not
// guessed, so it holds at every width and on every page.

const EXIT_MS = 200; // tokens.css --dur-exit
const GAP = 12; // between the stack and what it keeps clear of
const EDGE = 16; // the stack's side gutter
// What holds the bottom of the window (the stack never covers these), and the side columns it centres between.
// An open menu counts too: the stack steps clear of the student's own menu rather than sit over its items.
const OBSTACLES = '.c-tabbar, form.composer, .c-tutor-bubble, .miy-foot, .c-menu.is-floating';
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const mac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '');
// A text box that holds text keeps its own Undo (typing); an empty one has nothing to undo.
const editing = target => {
  if (!target || target.nodeType !== 1) return false;
  if (target.isContentEditable) return true;
  if (target.matches?.('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"])')) return Boolean(target.value);
  return false;
};
const shown = element => {
  if (!element) return null;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') return null;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight ? rect : null;
};

// Where the column goes: { left, right, bottom } or { left, right, top } when nothing at the bottom leaves room.
function placement(root) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const side = shown(document.querySelector('.app-shell .c-side'));
  const rail = shown(document.querySelector('.app-shell .c-rail'));
  const left = side && side.right < vw / 2 ? Math.round(side.right) : 0;
  const right = rail && rail.left > vw / 2 ? Math.round(vw - rail.left) : 0;
  const items = [...root.children].filter(child => child.dataset.toast);
  const height = items.length ? items.at(-1).getBoundingClientRect().bottom - items[0].getBoundingClientRect().top : 0;
  const widths = items.map(child => child.getBoundingClientRect().width);
  const width = Math.max(0, ...widths);
  const centre = left + (vw - left - right) / 2;
  const span = [centre - width / 2 - 4, centre + width / 2 + 4];
  const blocks = [...document.querySelectorAll(OBSTACLES)].map(shown).filter(Boolean).filter(rect => rect.right > span[0] && rect.left < span[1]);
  let bottom = vw < 768 ? EDGE : 24;
  for (let round = 0; round < 6; round += 1) {
    const top = vh - bottom - height;
    const hit = blocks.find(rect => rect.top < vh - bottom && rect.bottom > top);
    if (!hit) break;
    bottom = Math.round(vh - hit.top + GAP);
  }
  if (vh - bottom - height < 8) return { left, right, top: 72 };
  return { left, right, bottom };
}

export default function ToastHost() {
  const { items, undo } = useToastHost();
  const [leaving, setLeaving] = useState([]); // items that just left, kept for their exit
  const before = useRef(items);
  const root = useRef(null);
  const [place, setPlace] = useState(null);

  // What left gets a short fade (none with reduced motion), inert meanwhile so it catches no click or focus.
  useEffect(() => {
    const now = new Set(items.map(item => item.id));
    const gone = before.current.filter(item => !now.has(item.id)).map((item, _i, all) => ({ ...item, at: before.current.indexOf(item) }));
    before.current = items;
    if (!gone.length || reducedMotion()) return undefined;
    setLeaving(current => [...current.filter(item => !now.has(item.id)), ...gone]);
    const timer = setTimeout(() => setLeaving(current => current.filter(item => !gone.some(left => left.id === item.id))), EXIT_MS);
    return () => clearTimeout(timer);
  }, [items]);

  // While toasts show, the page gets that much more room at its end (--toast-room, on #classroom-main::after), so the
  // last row and its ⋯ can always be scrolled clear of the stack: the stack covers no control for good.
  useEffect(() => {
    const room = items.length && place && place.top == null && root.current ? Math.ceil(root.current.getBoundingClientRect().height + place.bottom + GAP) : 0;
    document.documentElement.style.setProperty('--toast-room', `${room}px`);
  }, [items, place]);

  // The column is placed after every change, and again when the window or what holds its bottom changes.
  useLayoutEffect(() => {
    if (!root.current || (!items.length && !leaving.length)) return undefined;
    let frame = 0;
    const measure = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { if (root.current) setPlace(placement(root.current)); }); };
    if (root.current) setPlace(placement(root.current));
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    document.querySelectorAll(OBSTACLES).forEach(element => watch?.observe(element));
    const poll = setInterval(measure, 120); // a composer, tab bar or menu that comes or goes while a toast shows
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); watch?.disconnect(); clearInterval(poll); };
  }, [items, leaving.length]);

  // Ctrl+Z / Command+Z presses an Undo that offers it, from anywhere except a box that holds text.
  useEffect(() => {
    if (!undo?.shortcut) return undefined;
    const onKey = event => {
      if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.defaultPrevented) return;
      if (editing(event.target)) return;
      event.preventDefault();
      toasts.press(undo.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo?.id, undo?.shortcut]);

  // Escape on a toast takes focus back to the page without pressing anything; the Undo stays for its window.
  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    document.getElementById('classroom-main')?.focus({ preventScroll: true });
  }

  const drawn = [...items];
  for (const item of leaving) drawn.splice(Math.min(item.at, drawn.length), 0, { ...item, leaving: true });
  // Each toast is its own live region (a failure an alert); an Undo with a shortcut also says the shortcut.
  const shortcut = items.find(item => item.kind === 'undo' && item.shortcut);
  const said = shortcut ? `${shortcut.text}. Press ${mac() ? 'Command' : 'Control'} Z to undo.` : '';
  const style = place ? { left: place.left, right: place.right, ...(place.top != null ? { top: place.top, bottom: 'auto' } : { bottom: place.bottom }) } : undefined;

  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{said}</div>
      <div ref={root} className="c-toast-host" data-at={place?.top != null ? 'top' : 'bottom'} style={style} onKeyDown={onKeyDown}>
        {drawn.map(item => (
          <div key={item.id} data-toast-id={item.id} className={'c-toast' + (item.className ? ' ' + item.className : '')} data-toast={item.kind}
            role={item.leaving || item.shortcut ? undefined : item.kind === 'problem' ? 'alert' : 'status'}
            data-leaving={item.leaving || undefined} inert={item.leaving || undefined} aria-hidden={item.leaving || undefined}
            {...(item.kind === 'undo' && undo?.hold && !item.leaving ? {
              onMouseEnter: () => toasts.hold(item.id), onMouseLeave: () => toasts.release(item.id),
              onFocus: event => { if (!event.currentTarget.contains(event.relatedTarget)) toasts.hold(item.id); },
              onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) toasts.release(item.id); },
            } : {})}>
            <span>{item.text}</span>
            {item.kind === 'undo' && (
              <button type="button" className="c-btn c-btn--quiet" onClick={() => toasts.press(item.id)} data-agent-target="toast.undo"
                aria-keyshortcuts={item.shortcut ? 'Control+Z Meta+Z' : undefined}>Undo</button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
