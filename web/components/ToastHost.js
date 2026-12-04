import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toasts, useToastHost } from '../lib/toasts';

// The app's one toast host (lib/toastHost.mjs has the rules). Mounted once, by the layout, so it outlives every
// page: an Undo made on the guide page is still here, and still works, in Library. Nothing else draws a toast.
// One fixed column in one z-index layer (--z-toast), placed clear of what holds the bottom of the window: the
// tab bar, a composer, the Tutor bubble, the Tutor's disclaimer; between the sidebar and the tool rail, and left of
// a tool pane open beside the chat. Placement is measured, not guessed, so it holds at every width and on every page.
// Nothing in it jumps (F3 r4): when a toast comes, goes or the column moves, every toast glides from where it was
// drawn to where it now belongs (none of that with reduced motion). An open menu does not move it: the menu keeps
// clear of the stack instead (components/Menu.js), and sits above it when it can't.

const EXIT_MS = 200; // tokens.css --dur-exit
const GAP = 12; // between the stack and what it keeps clear of
const EDGE = 16; // the stack's side gutter
// What holds the bottom of the window (the stack never covers these). A disclaimer is one wherever it is: the
// Tutor's line under the composer (.chat-home-note), and anything marked data-toast-clear.
export const OBSTACLES = '.c-tabbar, form.composer, .c-tutor-bubble, .miy-foot, .chat-home-note, [data-toast-clear]';
// A move's speed: never more than about 2.6px a frame at its fastest (sine in-out peaks at 1.57x its average), so a
// glide reads as one motion, never a jump. Short moves take at least MOVE_MIN_MS, long ones at most MOVE_MAX_MS.
const MOVE_MS_PER_PX = 10;
const MOVE_MIN_MS = 200;
const MOVE_MAX_MS = 1000;
const MOVE_EASE = 'cubic-bezier(0.37, 0, 0.63, 1)';
// A leaving toast's fade (--dur-exit in tokens.css).
const LEAVE_MS = 200;
// A toast's place in the stack. The Undo has one place whichever Undo is in it: a newer Undo takes the place over (its
// words change where they are) instead of one leaving and another arriving, so an Undo is on screen all along.
const slot = item => (item.kind === 'undo' ? 'undo' : item.id);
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
  // A tool pane open beside the chat (T6): the stack belongs to the chat column, never across the divider.
  const pane = shown(document.querySelector('.tool-pane-slot.is-split'));
  const left = side && side.right < vw / 2 ? Math.round(side.right) : 0;
  let right = rail && rail.left > vw / 2 ? Math.round(vw - rail.left) : 0;
  if (pane && pane.left > vw / 3) right = Math.max(right, Math.round(vw - pane.left));
  // Layout boxes (offsets), not drawn ones: a toast mid-glide or mid-rise must not move where the column goes.
  const items = [...root.children].filter(child => child.dataset.toast && !child.dataset.leaving);
  const height = items.length ? items.at(-1).offsetTop + items.at(-1).offsetHeight - items[0].offsetTop : 0;
  const width = Math.max(0, ...items.map(child => child.offsetWidth));
  const centre = left + (vw - left - right) / 2;
  const span = [centre - width / 2 - 4, centre + width / 2 + 4];
  const blocks = [...document.querySelectorAll(OBSTACLES)].map(shown).filter(Boolean).filter(rect => rect.right > span[0] && rect.left < span[1]);
  let bottom = vw < 768 ? EDGE : 24;
  for (let round = 0; round < 8; round += 1) {
    const top = vh - bottom - height;
    const hit = blocks.find(rect => rect.top < vh - bottom && rect.bottom > top);
    if (!hit) break;
    bottom = Math.round(vh - hit.top + GAP);
  }
  if (vh - bottom - height < 8) return { left, right, top: 72 };
  return { left, right, bottom };
}
const samePlace = (a, b) => Boolean(a && b) && a.left === b.left && a.right === b.right && a.top === b.top && a.bottom === b.bottom;

// The glide: what a toast is translated by right now (a glide in progress), from its computed `translate`.
function translated(element) {
  const value = getComputedStyle(element).translate;
  if (!value || value === 'none') return [0, 0];
  const [x = '0', y = '0'] = value.split(' ');
  return [parseFloat(x) || 0, parseFloat(y) || 0];
}

export default function ToastHost() {
  const { items, undo } = useToastHost();
  const before = useRef(items);
  // What just left, kept drawn for its exit. Worked out while rendering (not after), so a toast that leaves is never
  // missing for a frame and then drawn again: it stays the same element from its last frame to its exit's end.
  const seen = useRef(items);
  const leavingRef = useRef([]); // [{ ...item, leaving: true }]
  const [, setExited] = useState(0);
  if (seen.current !== items) {
    const now = new Set(items.map(slot));
    const kept = leavingRef.current.filter(item => !now.has(slot(item)));
    const gone = reducedMotion() ? [] : seen.current.filter(item => !now.has(slot(item)) && !kept.some(left => slot(left) === slot(item))).map(item => ({ ...item, leaving: true }));
    leavingRef.current = [...kept, ...gone];
    seen.current = items;
  }
  const leaving = leavingRef.current;
  const root = useRef(null);
  const [place, setPlace] = useState(null);
  const exits = useRef(new Set()); // the exit timers running
  const laid = useRef(new Map());
  const painted = useRef(new Set()); // toast ids whose position has been on screen // toast id -> its layout position last time ({ x, y } in the window)
  // What a screen reader hears: polite for messages and Undo, assertive for failures. Both regions are always in the
  // page (a region added with its text is often not read); each line is cleared when its toast leaves, so the same
  // message again is heard again.
  const [polite, setPolite] = useState({ id: '', text: '' });
  const [alert, setAlert] = useState({ id: '', text: '' });
  const politeSaid = useRef('');
  const alertSaid = useRef('');
  politeSaid.current = polite.text;
  alertSaid.current = alert.text;

  // What left gets a short fade (none with reduced motion), inert meanwhile so it catches no click or focus.
  useEffect(() => {
    const now = new Set(items.map(item => item.id));
    const was = before.current;
    const gone = was.filter(item => !now.has(item.id)).map(item => ({ ...item, at: was.indexOf(item) }));
    const came = items.filter(item => !was.some(old => old.id === item.id));
    before.current = items;
    // The live regions: a new toast is said once; a region whose toast went is emptied. The same words again while
    // they still show are emptied for a frame first, so a screen reader hears them again.
    for (const item of came) {
      const text = item.kind === 'undo' && item.shortcut ? `${item.text}. Press ${mac() ? 'Command' : 'Control'} Z to undo.` : item.text;
      const set = item.kind === 'problem' ? setAlert : setPolite;
      const said = item.kind === 'problem' ? alertSaid : politeSaid;
      const entry = { id: item.id, text };
      if (said.current === text) {
        set({ id: item.id, text: '' });
        requestAnimationFrame(() => requestAnimationFrame(() => set(current => (current.id === entry.id ? entry : current))));
      } else set(entry);
    }
    if (!came.some(item => item.kind === 'problem')) setAlert(current => (current.id && !now.has(current.id) ? { id: '', text: '' } : current));
    if (!came.some(item => item.kind !== 'problem')) setPolite(current => (current.id && !now.has(current.id) ? { id: '', text: '' } : current));
    if (!gone.length) return;
    // Each exit ends on its own timer: a newer change must not cancel an older exit (it would stay drawn, invisible,
    // until the next one).
    const ids = gone.map(item => item.id);
    const timer = setTimeout(() => {
      exits.current.delete(timer);
      leavingRef.current = leavingRef.current.filter(item => !ids.includes(item.id));
      setExited(count => count + 1);
    }, EXIT_MS);
    exits.current.add(timer);
  }, [items]);
  useEffect(() => () => { exits.current.forEach(clearTimeout); }, []);

  // While toasts show, the page gets that much more room at its end (--toast-room, on #classroom-main::after), so the
  // last row and its ⋯ can always be scrolled clear of the stack: the stack covers no control for good.
  useEffect(() => {
    const room = items.length && place && place.top == null && root.current ? Math.ceil(root.current.offsetHeight + place.bottom + GAP) : 0;
    document.documentElement.style.setProperty('--toast-room', `${room}px`);
  }, [items, place]);

  // The column is placed after every change, and again when the window or what holds its bottom changes.
  useLayoutEffect(() => {
    if (!root.current || (!items.length && !leaving.length)) return undefined;
    let frame = 0;
    const update = () => { if (root.current) { const next = placement(root.current); setPlace(current => (samePlace(current, next) ? current : next)); } };
    const measure = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    document.querySelectorAll(OBSTACLES).forEach(element => watch?.observe(element));
    const poll = setInterval(measure, 120); // a composer, tab bar or pane that comes or goes while a toast shows
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); watch?.disconnect(); clearInterval(poll); };
  }, [items, leaving.length]);

  // No jumps: after every render, each toast whose layout position changed (one came above it, one left, the column
  // moved) glides there from where it was drawn, even from the middle of an earlier glide. A new toast has no earlier
  // position: it rises in (CSS). The glide uses `translate`, apart from the rise and exit's `transform`.
  // A toast that leaves is lifted out of the column where it was drawn (position absolute) and fades there, so the
  // space it held closes with the others' glide, never at once. A position never painted (a toast's first, before the
  // column was measured) is not glided from: the toast rises in where it belongs.
  useLayoutEffect(() => {
    const host = root.current;
    if (!host) return;
    const box = host.getBoundingClientRect();
    const reduce = reducedMotion();
    const next = new Map();
    // A toast lifted out now fades where it was drawn; one arriving now may take that very slot, so it waits the fade.
    let leftNow = false;
    for (const element of host.children) {
      // Taken back before its exit ended (a new Undo in the Undo's slot): back in the column.
      if (!element.dataset.leaving && element.pinAt) { element.pinAt = null; delete element.dataset.pinned; }
      if (!element.dataset.leaving || element.pinAt) continue;
      leftNow = true;
      const was = laid.current.get(element.dataset.slot);
      const [tx, ty] = translated(element);
      element.glide?.cancel();
      // Where it was drawn, in the window: it stays there, whatever the column does meanwhile.
      element.pinAt = { x: was ? was.x + tx : box.left + element.offsetLeft, y: was ? was.y + ty : box.top + element.offsetTop, w: element.offsetWidth, h: element.offsetHeight };
      element.dataset.pinned = 'true';
    }
    // The column without what was lifted out of it (its height, and so its top, may have changed).
    const after = host.getBoundingClientRect();
    // Placed again after every change to the column (its box moves; the toast does not).
    for (const element of host.children) {
      const pin = element.pinAt;
      if (!pin) continue;
      element.style.setProperty('--pin-x', `${pin.x - after.left}px`);
      element.style.setProperty('--pin-w', `${pin.w}px`);
      element.style.setProperty('--pin-top', `${pin.y - after.top}px`);
    }
    // How long the others take to make room this time, and the longest upward glide (the push from below).
    let roomMs = 0;
    let push = null;
    const arrived = [];
    let last = null; // the column's bottom toast
    for (const element of host.children) {
      const id = element.dataset.slot;
      if (!id || element.dataset.leaving) continue;
      const x = after.left + element.offsetLeft;
      const y = after.top + element.offsetTop;
      const was = laid.current.get(id);
      next.set(id, { x, y, fresh: !was || (was.fresh && !painted.current.has(id)) });
      last = element;
      if (!was) arrived.push(element);
      if (!was || was.fresh || reduce || (Math.abs(was.x - x) < 0.5 && Math.abs(was.y - y) < 0.5)) continue;
      const [tx, ty] = translated(element);
      const dx = was.x + tx - x;
      const dy = was.y + ty - y;
      element.glide?.cancel();
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const ms = Math.min(MOVE_MAX_MS, Math.max(MOVE_MIN_MS, Math.hypot(dx, dy) * MOVE_MS_PER_PX));
      // Into the space of one that has just left: held where it is (fill backwards) until that one has faded.
      const delay = leftNow ? LEAVE_MS : 0;
      element.glide = element.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], { duration: ms, delay, fill: 'backwards', easing: MOVE_EASE });
      roomMs = Math.max(roomMs, delay + ms);
      if (dy > 0.5 && (!push || dy > push.dy)) push = { dy, ms, delay };
    }
    // A toast arriving at the bottom (an Undo, a message) that pushes the others up comes up with them, from the
    // column's bottom edge: the same distance, time and easing, so the gap between them holds and it is on screen at
    // once. Until it is all the way up the column is clipped at its bottom edge, so it never shows below the stack
    // (over a composer, the tab bar or a disclaimer).
    const atBottom = host.dataset.at !== 'top';
    for (const element of arrived) {
      if (reduce) continue;
      if (push && atBottom && element === last) {
        element.style.animationDelay = push.delay ? `${push.delay}ms` : '';
        element.glide = element.animate([{ translate: `0px ${push.dy}px` }, { translate: '0px 0px' }], { duration: push.ms, delay: push.delay, fill: 'backwards', easing: MOVE_EASE });
        const token = {};
        host.clipToken = token;
        host.style.clipPath = 'inset(-100vh -100vw 0px -100vw)';
        element.glide.finished.catch(() => {}).finally(() => { if (host.clipToken === token) host.style.clipPath = ''; });
        continue;
      }
      // Anywhere else it waits until the others have made room (at most 1s, so an Undo is up for its 5s minimum).
      const waitMs = Math.min(MOVE_MAX_MS, Math.max(roomMs, leftNow ? LEAVE_MS : 0));
      if (waitMs) element.style.animationDelay = `${Math.round(waitMs)}ms`;
    }
    laid.current = next;
    // Once this frame is painted, every position in it has been seen.
    const ids = [...next.keys()];
    requestAnimationFrame(() => { ids.forEach(id => painted.current.add(id)); for (const id of ids) { const entry = laid.current.get(id); if (entry) entry.fresh = false; } });
  });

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

  // Leaving toasts are drawn last (they are lifted out of the column, so their place in it does not matter).
  const drawn = [...items, ...leaving];
  const style = place ? { left: place.left, right: place.right, ...(place.top != null ? { top: place.top, bottom: 'auto' } : { bottom: place.bottom }) } : undefined;

  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-toast-said="polite">{polite.text}</div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="true" data-toast-said="alert">{alert.text}</div>
      <div ref={root} className="c-toast-host" data-at={place?.top != null ? 'top' : 'bottom'} style={style} onKeyDown={onKeyDown}>
        {drawn.map(item => (
          <div key={slot(item)} data-toast-id={item.id} data-slot={slot(item)} className={'c-toast' + (item.className ? ' ' + item.className : '')} data-toast={item.kind}
            data-settled={item.settled || undefined}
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
