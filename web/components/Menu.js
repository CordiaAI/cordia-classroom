import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, Ellipsis } from 'lucide-react';
import BodyPortal from './BodyPortal';
import { dotsOf } from '../lib/physics/menu.mjs';
import useMenuMorph from '../lib/physics/useMenuMorph';

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const GAP = 6;
const TURN_MS = 420; // this long after it opens, another tap on the same spot turns it round (then the rows are there)
const EDGE = 8;

// Whether a menu's button can still be seen: in the window, inside every ancestor that clips it (a scrolling
// list), and not under something inside that list (a sticky heading). A floating layer over it (a toast)
// doesn't count: it isn't part of the list.
function buttonShown(button) {
  if (!button?.isConnected) return false;
  const box = button.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  if (y < 0 || y > window.innerHeight || x < 0 || x > window.innerWidth) return false;
  let clip = null;
  for (let element = button.parentElement; element && element !== document.body; element = element.parentElement) {
    const style = getComputedStyle(element);
    if (style.overflowY === 'visible' && style.overflowX === 'visible') continue;
    const area = element.getBoundingClientRect();
    if (y < area.top || y > area.bottom || x < area.left || x > area.right) return false;
    clip = clip || element;
  }
  const hit = document.elementFromPoint(x, y);
  if (!hit || button.contains(hit)) return true;
  return !(clip && clip.contains(hit));
}

// The toast slot's box in the window while it shows something, when it shares any of the columns [from, to] (null
// when not). The slot never moves (components/ToastHost.js); a menu keeps clear of it when it can.
function toastSlotBox(from, to) {
  const boxes = [...document.querySelectorAll('.c-toast-host .c-toast:not([data-leaving])')].map(toast => toast.getBoundingClientRect())
    .filter(box => box.width > 0 && box.right > from && box.left < to);
  if (!boxes.length) return null;
  return { top: Math.min(...boxes.map(box => box.top)), bottom: Math.max(...boxes.map(box => box.bottom)) };
}

// A ⋯ button with a small glass menu. items: [{ label, meta, icon, onSelect, danger, items, current, disabled }]
// trigger and triggerClassName: a different button face (the composer's class picker).
// An item with `items` opens a second level (e.g. Move to class), with a way back (its first row, or ←).
// disabled items stay in the list for the keyboard and screen readers but do nothing; note: one
// plain line under the items (why they are disabled). triggerRef: the ⋯ button, for callers that
// return focus to it. Arrows, Home and End move; Escape steps back out of a second level first
// (focus returns to the row that opened it) and then closes, returning focus to the button; Tab closes
// and carries on from the button; choosing an item also returns focus to the button (the item may then
// move focus somewhere else).
// The menu renders at the end of <body>, placed under its button (above it when there's no room
// below), so a list row or card never covers it. It follows its button when the page scrolls and closes
// once the button is off screen.
// anchorRef: an element the menu opens above or below instead of its button (the composer's + menu sits above the
// whole composer, so it never covers the message box); it still lines up with the button's side.
// pointerFocus 'menu': opened by a click or tap, focus goes to the menu itself, so no row looks picked until the pointer
// or a key moves (the first arrow lands on the first row); opened from the keyboard, the first row takes focus as usual.
// The menu is its button (lib/physics/menu.mjs): a ⋯ opens over itself and its dots become the rows' icons; any other
// button, or one with no room below, sends the menu out beside it. Used from the keyboard it is there at once.
// menuClassName and leaveMs: a menu with a motion of its own in the stylesheet (the composer's + menu). It stays for
// leaveMs as data-leaving (inert, no clicks) so its exit can play; focus still returns at once.
// currentMark: drawn in the current row in place of the ✓ after its label (the class picker's check).
export default function Menu({ label = 'More', items, align = 'right', trigger, triggerClassName = 'c-icon-btn', note = '', triggerRef = null, target, menuClassName = '', leaveMs = 0, anchorRef = null, pointerFocus = 'item', currentMark = null }) {
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leaveTimer = useRef(null);
  const [sub, setSub] = useState(null);
  const [place, setPlace] = useState(null); // { top, left }
  const [instant, setInstant] = useState(false); // opened or closed by a key
  const openedAt = useRef(0);
  const wentAbove = useRef(false); // it opened above its button, and stays there while it fits, whatever scrolls
  const rootRef = useRef(null);
  const menuRef = useRef(null);
  const buttonRef = useRef(null);
  const menuId = useId();
  const opener = useRef(''); // the row that opened the second level, to land back on
  const byPointer = useRef(false); // the menu was opened by a click or tap, not a key
  const [phase, settle] = useMenuMorph({ open: open && !leaveMs, placed: Boolean(place), instant, covers: Boolean(place?.covers), menuRef, buttonRef });
  const closing = leaveMs ? leaving : phase === 'closing';
  const mounted = open || leaving || phase !== 'closed'; // also in the one render between closing and its motion

  // Where the menu goes for where its button is now: { top, left } in the window, or null.
  function placeFor() {
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (!button || !menu) return null;
    const anchor = (anchorRef?.current || button).getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const side = button.getBoundingClientRect();
    let left = align === 'left' ? side.left : side.right - width;
    left = Math.min(Math.max(EDGE, left), window.innerWidth - width - EDGE);
    // The toast slot (components/ToastHost.js) does not move for a menu: the menu keeps clear of it, opening below
    // its button when above would cover the slot. Where neither side has room it sits over the slot (its layer is
    // above the toasts'), so its items are never under a toast.
    const stack = toastSlotBox(left, left + width);
    const floor = Math.min(window.innerHeight - EDGE, stack && stack.top > anchor.bottom ? stack.top - GAP : Infinity);
    const ceiling = Math.max(EDGE, stack && stack.bottom < anchor.top ? stack.bottom + GAP : -Infinity);
    const below = anchor.bottom + GAP;
    const above = anchor.top - GAP - height;
    const fitsBelow = below + height <= floor;
    const fitsAbove = above >= ceiling;
    const staysAbove = wentAbove.current && fitsAbove;
    if (!staysAbove && !anchorRef && !leaveMs && dotsOf(button) && anchor.top + height <= floor) {
      wentAbove.current = false;
      return { top: anchor.top, left, above: false, covers: true };
    }
    let top;
    if (staysAbove) top = above;
    else if (fitsBelow) top = below;
    else if (fitsAbove) top = above;
    else top = below + height <= window.innerHeight - EDGE || above < EDGE ? below : above;
    top = Math.max(EDGE, top);
    wentAbove.current = top < anchor.top;
    return { top, left, above: wentAbove.current };
  }
  const placedFor = useRef({}); // the rows, and where the button's middle was (a pressed button is a little smaller)
  const spot = () => {
    const { left, right, top, bottom } = buttonRef.current.getBoundingClientRect();
    return { rows: (sub ? sub.items : items).map(item => item.label).join('\n'), x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  const inPlace = () => { const now = spot(); const was = placedFor.current; return Boolean(place) && now.rows === was.rows && Math.abs(now.x - was.x) < 1 && Math.abs(now.y - was.y) < 1; };
  function position() {
    const next = placeFor();
    if (next) { setPlace(next); placedFor.current = spot(); }
  }

  // Opened again on its way back it is still in its place, and carries on from there.
  useLayoutEffect(() => { if (open && !inPlace()) { settle(); position(); } }, [open, sub]);
  useEffect(() => { if (!mounted) { setSub(null); setPlace(null); wentAbove.current = false; } }, [mounted]);

  useEffect(() => () => clearTimeout(leaveTimer.current), []);

  useEffect(() => {
    if (!open || leaving) return undefined;
    const menu = menuRef.current;
    const back = !sub && opener.current ? [...menu.querySelectorAll('[role="menuitem"]')].find(item => item.dataset.item === opener.current) : null;
    opener.current = '';
    // preventScroll: this can run before the menu is placed (it waits at -9999 until position() lands), and a
    // focus that scrolled the page to it fired the scroll below and closed the menu as it opened.
    if (pointerFocus === 'menu' && byPointer.current && !sub && !back) menu?.focus({ preventScroll: true });
    else (back || menu?.querySelector('[role="menuitem"][aria-current="true"]') || menu?.querySelector(sub ? '[role="menuitem"]:not(.c-menu-back)' : '[role="menuitem"]'))?.focus({ preventScroll: true });
    byPointer.current = false;
    const inside = target => rootRef.current?.contains(target) || menuRef.current?.contains(target);
    const onDown = event => { if (!inside(event.target)) close(false); };
    // A scroll that moves the button (the page, or a list the button is in) carries the menu with it; the menu
    // closes once its button can't be seen: out of the window, out of a list that clips it, or under something
    // inside that list (a sticky heading). A scroll the student didn't make (the page settling as a list reloads
    // behind it, scroll anchoring, a scroll still easing out) used to close a menu just opened.
    let sync = null;
    const onScroll = event => {
      const target = event.target;
      if (menuRef.current?.contains(target)) return;
      if (!(target === document || target === document.documentElement || target === document.body || (target instanceof Node && target.contains(buttonRef.current)))) return;
      if (!buttonShown(buttonRef.current)) {
        // Focus was in the menu: it goes back to the button (still in the page, only scrolled out of view), not to the page's top.
        const hadFocus = menuRef.current?.contains(document.activeElement);
        close(false);
        if (hadFocus) buttonRef.current?.focus({ preventScroll: true });
        return;
      }
      // Scroll events come once a frame: the menu moves in the same frame as its button, written straight to its
      // style (a React render would land a frame or more late and the menu would trail the button). The state
      // follows once the scroll has stopped.
      settle();
      const next = placeFor();
      if (next && menuRef.current) { menuRef.current.style.top = `${next.top}px`; menuRef.current.style.left = `${next.left}px`; }
      clearTimeout(sync);
      sync = setTimeout(position, 150);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    const onResize = () => { settle(); position(); };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(sync);
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, sub, leaving]);

  function close(focus = true, byKey = false) {
    opener.current = '';
    if (byKey) setInstant(true);
    const done = () => { setLeaving(false); setOpen(false); };
    if (leaveMs && open && !instant && !reducedMotion()) {
      setLeaving(true);
      clearTimeout(leaveTimer.current);
      leaveTimer.current = setTimeout(done, leaveMs);
    } else done();
    if (focus) buttonRef.current?.focus();
  }
  function reopen() {
    clearTimeout(leaveTimer.current);
    openedAt.current = performance.now();
    setLeaving(false);
    setSub(null);
    setOpen(true);
  }

  function onKeyDown(event) {
    event.stopPropagation();
    const list = [...menuRef.current.querySelectorAll('[role="menuitem"]')];
    const index = list.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); if (sub) { opener.current = sub.key || ''; setSub(null); } else close(true, true); }
    if (event.key === 'ArrowDown') { event.preventDefault(); list[(index + 1) % list.length]?.focus(); }
    if (event.key === 'ArrowUp') { event.preventDefault(); list[(index < 0 ? list.length - 1 : index - 1 + list.length) % list.length]?.focus(); }
    if (event.key === 'Home') { event.preventDefault(); list[0]?.focus(); }
    if (event.key === 'End') { event.preventDefault(); list[list.length - 1]?.focus(); }
    if (event.key === 'ArrowLeft' && sub) { event.preventDefault(); opener.current = sub.key || ''; setSub(null); }
    if (event.key === 'Tab') close(true, true);
  }

  const shown = sub ? sub.items : items;

  return (
    <div className="c-menu-wrap" ref={rootRef} onClick={event => event.stopPropagation()}>
      <button ref={element => { buttonRef.current = element; if (triggerRef) triggerRef.current = element; }} type="button" className={triggerClassName} aria-label={label} data-agent-target={target} aria-haspopup="menu" aria-expanded={open && !closing} aria-controls={open && !closing ? menuId : undefined} onClick={event => { byPointer.current = event.detail > 0; setInstant(!byPointer.current); if (open && !closing) close(false); else reopen(); }}>
        {trigger || <Ellipsis size={20} strokeWidth={1.75} aria-hidden="true" />}
      </button>
      {mounted && (
        <BodyPortal>
          <div
            ref={menuRef}
            id={menuId}
            className={'c-menu is-floating' + (sub ? ' is-sub' : '') + (menuClassName ? ` ${menuClassName}` : '')}
            data-side={place ? (place.above ? 'above' : 'below') : undefined}
            data-leaving={closing || undefined}
            inert={closing || undefined}
            role="menu"
            tabIndex={-1}
            aria-label={sub ? sub.label : label}
            onKeyDown={onKeyDown}
            onClick={event => event.stopPropagation()}
            onClickCapture={event => {
              if (!place?.covers || !event.detail || performance.now() - openedAt.current > TURN_MS) return;
              const box = buttonRef.current.getBoundingClientRect();
              if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) return;
              event.stopPropagation();
              close(false);
            }}
            style={place ? { top: place.top, left: place.left } : { top: -9999, left: -9999 }}
          >
            {sub && (
              <button type="button" role="menuitem" className="c-menu-back" onClick={() => { opener.current = sub.key || ''; setSub(null); }}>
                <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />{sub.label}
              </button>
            )}
            {shown.map(item => (
              <button
                key={item.key || item.label}
                type="button"
                role="menuitem"
                className={(item.danger ? 'is-danger' : '') + (item.meta ? ' has-meta' : '')}
                data-item={item.key || undefined}
                data-agent-wait={item.wait}
                aria-current={item.current ? 'true' : undefined}
                aria-disabled={item.disabled ? 'true' : undefined}
                onClick={event => {
                  if (item.disabled) return;
                  if (item.items) { setSub(item); return; }
                  close(true, event.detail === 0);
                  item.onSelect?.();
                }}
              >
                {item.icon && <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />}
                <span className="c-menu-text">
                  <span className="c-menu-label">{item.label}</span>
                  {item.meta && <span className="c-menu-meta">{item.meta}</span>}
                </span>
                {item.current && currentMark}
              </button>
            ))}
            {note && !sub && <p className="c-menu-note">{note}</p>}
          </div>
        </BodyPortal>
      )}
    </div>
  );
}
