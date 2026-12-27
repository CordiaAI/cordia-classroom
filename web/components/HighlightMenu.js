import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';
import { peelWords } from '../lib/physics/peel.mjs';

// The highlight menu: one component, used by the Outline (Visualize, Make card, Ask).
// A small pane of menu glass stuck to the words the student marked: it sits just above them (below on touch
// screens, where the phone's own Copy menu takes the space above, or when there is no room), centred on the
// nearest line, inside the viewport and the reading column, with a nib pointing at the selection. It never
// covers the selected text, appears when the selection is released, follows it on scroll and hides when it
// scrolls away, and stays clear of the app's own bars (the top bar, and the tab bar on phones). One action leads
// (olive glass); the rest are quiet rows.

const GAP = 10;          // between the selected line and the nib's tip
const TOUCH_GAP = 32;    // below on touch: clears Android's teardrop handles under the line
const EDGE = 8;          // from the viewport and column edges
const NIB_INSET = 28;    // the nib stays clear of the pill bar's rounded ends (radius ~28px)
export const SETTLE_MS = 350; // a touch selection (handles, no pointerup) counts as released after this pause

const coarse = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
const MENU = '.hl-menu';

// The text selected inside rootRef, once released: { text, range, anchorNode }, or null. Hidden as soon as a new
// press starts or the selection moves, so the menu never chases a drag. Escape (handled by the menu) dismisses it
// for this selection only.
export function useTextSelection(rootRef, { minLength = 1 } = {}) {
  const [selection, setSelection] = useState(null);
  const dismissed = useRef(null);
  useEffect(() => {
    let down = false;
    let settle = 0;
    const same = (a, b) => a && b && a.startContainer === b.startContainer && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset;
    function read() {
      const current = window.getSelection();
      const text = current?.toString().replace(/\s+/g, ' ').trim();
      const root = rootRef.current;
      if (!text || text.length < minLength || !current.rangeCount || !root?.contains(current.anchorNode) || !root.contains(current.focusNode)) { setSelection(null); return; }
      const range = current.getRangeAt(0).cloneRange();
      if (same(range, dismissed.current)) return;
      dismissed.current = null;
      setSelection(previous => (same(previous?.range, range) ? previous : { text: text.slice(0, 600), range, anchorNode: current.anchorNode }));
    }
    const inMenu = event => event.target?.closest?.(MENU);
    // A new press starts a new selection: the one Escape dismissed may be chosen again.
    const onDown = event => { if (inMenu(event)) return; down = true; dismissed.current = null; clearTimeout(settle); setSelection(null); };
    const onUp = event => { if (inMenu(event)) return; down = false; clearTimeout(settle); setTimeout(read, 0); };
    const onKeyUp = event => { if (inMenu(event) || event.key === 'Escape' || event.key === 'Tab') return; clearTimeout(settle); setTimeout(read, 0); };
    // Phones select by long-press and drag handles, which don't end in a pointerup: wait for the handles to rest.
    const onChange = () => {
      if (down) return;
      clearTimeout(settle);
      if (window.getSelection()?.isCollapsed) dismissed.current = null;
      setSelection(previous => {
        const current = window.getSelection();
        return previous && current?.rangeCount && same(previous.range, current.getRangeAt(0)) ? previous : null;
      });
      settle = setTimeout(read, SETTLE_MS);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('selectionchange', onChange);
    return () => {
      clearTimeout(settle);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('selectionchange', onChange);
    };
  }, [rootRef, minLength]);
  const dismiss = () => { dismissed.current = selection?.range || null; setSelection(null); };
  return [selection, setSelection, dismiss];
}

// The part of the viewport the menu may use: below the top bar and above the phone's tab bar, when they show, and
// what it must not cover inside that: the floating Tutor bubble.
export function menuView() {
  const shown = selector => [...document.querySelectorAll(selector)].map(el => el.getBoundingClientRect()).filter(rect => rect.width && rect.height);
  const height = window.innerHeight;
  const top = Math.max(0, ...shown('.c-topbar').filter(rect => rect.top < height / 2).map(rect => Math.min(rect.bottom, height)));
  const bottom = Math.min(height, ...shown('.c-tabbar').filter(rect => rect.bottom > height / 2).map(rect => Math.max(rect.top, top)));
  return { width: document.documentElement.clientWidth, top, bottom, avoid: shown('.c-tutor-bubble') };
}

// Where the bar goes for a selection: the bar's box, its side and the nib's x, or null when the selection is out of
// view. view: { width, top, bottom, avoid? }, the viewport less the app's bars (a line behind a bar counts as out of
// view); avoid: boxes the bar must never cover (it slides sideways off them, still pointing at the line, or takes
// the other side).
export function placeMenu(rects, size, view, column, touch) {
  const lines = rects.filter(rect => rect.width > 0 || rect.height > 0);
  const viewTop = view.top ?? 0;
  const viewBottom = view.bottom ?? view.height;
  // In view when some line's middle is clear of the bars: a selection scrolled under the top bar or behind the
  // tab bar hides the menu, as one scrolled off screen does.
  if (!lines.some(rect => { const middle = (rect.top + rect.bottom) / 2; return middle >= viewTop && middle <= viewBottom; })) return null;
  const top = Math.min(...lines.map(rect => rect.top));
  const bottom = Math.max(...lines.map(rect => rect.bottom));
  const nib = size.nib;
  const above = top - GAP - nib - size.height;
  const below = bottom + (touch ? TOUCH_GAP : GAP) + nib;
  const fitsAbove = above >= viewTop + EDGE;
  const fitsBelow = below + size.height <= viewBottom - EDGE;
  const side = touch ? (fitsBelow || !fitsAbove ? 'below' : 'above') : (fitsAbove || !fitsBelow ? 'above' : 'below');
  const other = side === 'above' ? 'below' : 'above';
  const sides = (other === 'above' ? fitsAbove : fitsBelow) ? [side, other] : [side];
  const avoid = view.avoid || [];
  const minX = Math.max(EDGE, column ? column.left : EDGE);
  const maxX = Math.min(view.width - EDGE, column ? column.right : view.width - EDGE);
  const viewport = [EDGE, view.width - EDGE];
  const rooms = maxX - minX >= size.width ? [[minX, maxX], viewport] : [viewport];
  const hits = (left, y) => avoid.some(box => left < box.right && box.left < left + size.width && y < box.bottom && box.top < y + size.height);
  for (const at of sides) {
    // Centred on the line nearest the bar: the first line above, the last line below.
    const line = at === 'above' ? lines.reduce((a, b) => (b.top < a.top ? b : a)) : lines.reduce((a, b) => (b.bottom > a.bottom ? b : a));
    const centre = line.left + line.width / 2;
    // Never over a bar: clamped inside the view on both sides.
    const y = Math.round(Math.max(viewTop + EDGE, Math.min(viewBottom - EDGE - size.height, at === 'above' ? above : below)));
    const nibOf = left => Math.round(Math.max(NIB_INSET, Math.min(size.width - NIB_INSET, centre - left)));
    for (const [index, room] of rooms.entries()) {
      const clamp = left => Math.round(Math.max(room[0], Math.min(room[1] - size.width, left)));
      const centred = clamp(centre - size.width / 2);
      if (index === 0 && !hits(centred, y)) return { left: centred, top: y, side: at, nibX: nibOf(centred) };
      // Slid clear of whatever it would cover, as long as the nib still points at the line.
      for (const left of avoid.flatMap(box => [clamp(box.left - EDGE - size.width), clamp(box.right + EDGE)])) {
        const tip = left + nibOf(left);
        if (!hits(left, y) && tip >= line.left && tip <= line.right) return { left, top: y, side: at, nibX: nibOf(left) };
      }
    }
  }
  return null;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

// The first control after the range's end (backward: the last one before its start) that Tab can reach, outside the
// menu; when there is none that way (the selection is in the last block of the page), the nearest the other way.
function focusBeside(range, backward, menu) {
  const all = [...document.querySelectorAll(FOCUSABLE)].filter(el => !menu?.contains(el) && el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const after = el => { try { return range.comparePoint(el, 0) > 0; } catch { return false; } };
  const before = el => { try { return range.comparePoint(el, 0) < 0 && !el.contains(range.startContainer); } catch { return false; } };
  const first = all.find(after);
  const last = all.filter(before).pop();
  return backward ? last || first : first || last;
}

// items: [{ kind, label, Icon, spot?, target? }]. lead: the kind that leads. onAction(kind) runs the action (the menu
// closes with it); onDismiss() closes it (Escape).
export default function HighlightMenu({ selection, items, lead, onAction, onDismiss, columnRef }) {
  const ref = useRef(null);
  const nibRef = useRef(null);
  const returnFocus = useRef(null);
  // Roving tabindex: the item that has (or last had) focus is the one Tab reaches.
  const [active, setActive] = useState(0);
  useEffect(() => { setActive(0); }, [selection]);
  const ordered = lead ? [...items.filter(item => item.kind === lead), ...items.filter(item => item.kind !== lead)] : items;

  // Place before paint, then follow the selection on scroll and resize (no re-render: straight to the style).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !selection) return undefined;
    let frame = 0;
    const touch = coarse();
    function place() {
      const nibSize = nibRef.current?.offsetHeight / 2 || 6;
      const box = placeMenu([...selection.range.getClientRects()], { width: el.offsetWidth, height: el.offsetHeight, nib: nibSize },
        menuView(), columnRef?.current?.getBoundingClientRect() || null, touch);
      if (!box) { el.dataset.hidden = 'true'; return; }
      delete el.dataset.hidden;
      el.dataset.side = box.side;
      el.style.left = `${box.left}px`;
      el.style.top = `${box.top}px`;
      el.style.setProperty('--hl-nib-x', `${box.nibX}px`);
    }
    place();
    el.dataset.placed = 'true';
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
    window.addEventListener('scroll', later, true);
    window.addEventListener('resize', later);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', later, true); window.removeEventListener('resize', later); };
  }, [selection, columnRef]);

  // Keyboard: Tab moves into the menu from the selection; Escape closes it and gives the selection back. Only while
  // the menu shows: once the selection scrolls away (or before it is placed) Tab and Escape do what they always do.
  useEffect(() => {
    if (!selection) return undefined;
    function onKey(event) {
      const el = ref.current;
      if (!el || !el.dataset.placed || el.dataset.hidden) return;
      const inside = el.contains(document.activeElement);
      // Escape closes the menu only: whatever else listens for it (the Tutor drawer) waits for the next press.
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key === 'Tab' && !inside && !event.shiftKey) {
        event.preventDefault();
        returnFocus.current = document.activeElement;
        el.querySelector('[role="menuitem"]')?.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selection]);

  // Leaving the menu by keyboard puts focus back where it was, or (after a mouse or touch selection, when that was
  // the page itself) on the first control after the selection (Shift+Tab: the last one before it). Never on <body>,
  // where the next Tab would start again from the top of the page.
  function close({ backward = false } = {}) {
    const range = selection?.range;
    const back = returnFocus.current;
    returnFocus.current = null;
    onDismiss();
    const target = back && back !== document.body && document.contains(back) ? back : range && focusBeside(range, backward, ref.current);
    if (target) target.focus({ preventScroll: true });
    else if (ref.current?.contains(document.activeElement)) document.activeElement.blur();
    if (range) { const current = window.getSelection(); current.removeAllRanges(); current.addRange(range); }
  }

  function onMenuKey(event) {
    const buttons = [...ref.current.querySelectorAll('[role="menuitem"]')];
    const at = buttons.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    let next = null;
    if (step) next = buttons[(at + step + buttons.length) % buttons.length];
    else if (event.key === 'Home') next = buttons[0];
    else if (event.key === 'End') next = buttons[buttons.length - 1];
    else if (event.key === 'Tab') {
      // Out of the menu: on to the control after the selection (Shift+Tab: before it), not back to the start.
      event.preventDefault(); event.stopPropagation();
      if (!event.shiftKey) returnFocus.current = null;
      close({ backward: event.shiftKey });
      return;
    }
    if (next) { event.preventDefault(); setActive(buttons.indexOf(next)); next.focus(); }
  }

  if (!selection) return null;
  return (
    <BodyPortal>
      <div ref={ref} className="hl-menu" role="menu" aria-label="Selection" aria-orientation="horizontal" data-side="above"
        onMouseDown={event => event.preventDefault()} onKeyDown={onMenuKey}>
        {ordered.map((item, index) => {
          const Icon = item.Icon;
          return (
            <button key={item.kind} type="button" role="menuitem" tabIndex={index === active ? 0 : -1}
              className={'hl-item' + (item.kind === lead ? ' is-lead' : '')}
              data-spot={item.spot} data-agent-target={item.target}
              onFocus={() => setActive(index)} onClick={event => { if (item.kind === 'card' && event.detail) peelWords(selection.range); onAction(item.kind); }}>
              <Icon size={20} strokeWidth={1.75} aria-hidden="true" />{item.label}
            </button>
          );
        })}
        <span ref={nibRef} className="hl-nib" aria-hidden="true" />
        <style jsx global>{`
          /* Solid menu glass (DESIGN-SPEC 2.3; glass.css's menus): opaque fill under the sheen, so text behind never
             reads through and the edge holds on ivory, white, dark or a photo, at every glass level. */
          .hl-menu {
            position: fixed; z-index: 150; left: 0; top: 0;
            display: flex; align-items: center; gap: 4px; padding: 5px;
            width: max-content; max-width: calc(100vw - 16px);
            border: 1px solid; border-color: var(--glass-rim-border); border-radius: var(--r-pill);
            background: var(--glass-sheen), var(--menu-frost-dense);
            box-shadow: var(--glass-shadow-edge), 0 0 0 1px var(--hairline), var(--lg-depth-float);
            color: var(--ink); isolation: isolate;
            transform-origin: var(--hl-nib-x, 50%) 100%;
          }
          .hl-menu:not([data-placed]) { visibility: hidden; }
          .hl-menu[data-hidden] { visibility: hidden; pointer-events: none; }
          .hl-menu[data-side='below'] { transform-origin: var(--hl-nib-x, 50%) 0; }
          /* Enter from the selection: a short rise toward the bar's resting place, no overshoot. Exit is instant. */
          .hl-menu[data-placed] { animation: hl-in 160ms var(--ease) both; }
          .hl-menu[data-side='below'][data-placed] { animation-name: hl-in-below; }
          @keyframes hl-in { from { opacity: 0; transform: translateY(4px) scale(0.97); } }
          @keyframes hl-in-below { from { opacity: 0; transform: translateY(-4px) scale(0.97); } }
          /* The nib: a corner of the same glass pointing at the words. Its two outer sides carry the bar's edge (the
             hairline ring with the rim's weight), so it reads on a white page as well as a dark one. */
          .hl-nib {
            position: absolute; left: var(--hl-nib-x, 50%); top: 100%; width: 12px; height: 12px;
            margin: -6px 0 0 -6px; transform: rotate(45deg);
            background: var(--lg-fill-menu);
            box-shadow: inset -1px -1px 0 var(--line-strong);
            clip-path: polygon(100% 0, 100% 100%, 0 100%);
            pointer-events: none;
          }
          .hl-menu[data-side='below'] .hl-nib { top: 0; box-shadow: inset 1px 1px 0 var(--line-strong); clip-path: polygon(0 0, 100% 0, 0 100%); }
          .hl-item {
            position: relative; display: inline-flex; align-items: center; gap: 8px; height: 44px; padding: 0 16px 0 12px;
            border: 0; border-radius: var(--r-pill); background: transparent; color: var(--ink);
            font: 600 0.9375rem/1 var(--font-sans); white-space: nowrap; cursor: pointer;
            transition: background-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease), transform var(--dur) var(--ease);
          }
          .hl-item svg { flex: none; color: var(--muted); transition: color var(--dur) var(--ease); }
          /* Phones: tighter rows, so the Outline's three fit its 320px column (each stays 44px high). */
          @media (max-width: 767px) { .hl-item { gap: 6px; padding: 0 10px 0 8px; } }
          @media (hover: hover) {
            .hl-item:hover { background: var(--glass-sheen), var(--glass-control); box-shadow: var(--glass-control-shadow); }
            .hl-item:hover svg { color: var(--ink); }
          }
          .hl-item:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; background: var(--glass-sheen), var(--glass-control); transition: none; }
          .hl-item:focus-visible svg { color: var(--ink); }
          .hl-item:active { transform: var(--press); }
          /* GUIDE-BAR (Jude, 2026-12-17): the bar and its items are pills of liquid glass. Hovered, an item is clear
             glass, not a grey box. The lead action is sea glass, the accent tinted into the glass with the ink label,
             the same main-action glass as every other screen (GLASS.md 6a), and the one tinted thing in the bar. */
          .hl-item.is-lead { background: var(--glass-sheen), var(--gl-btn-edge), linear-gradient(180deg, var(--sea-top), var(--sea-bottom)), var(--sea-cool), var(--glass-control); color: var(--ink); box-shadow: var(--gl-btn-shadow), var(--gl-btn-rim), inset 0 0 0 0.5px rgba(var(--sea-rgb), 0.22); }
          .hl-item.is-lead svg { color: var(--ink); }
          @media (hover: hover) { .hl-item.is-lead:hover { background: var(--glass-sheen), var(--gl-btn-edge), linear-gradient(180deg, var(--sea-top), var(--sea-bottom)), var(--sea-cool), var(--glass-control); box-shadow: var(--gl-btn-shadow-hover), var(--gl-btn-rim), inset 0 0 0 0.5px rgba(var(--sea-rgb), 0.28); } .hl-item.is-lead:hover svg { color: var(--ink); } }
          .hl-item.is-lead:active { background: var(--glass-sheen), var(--gl-btn-edge), linear-gradient(180deg, var(--sea-top-press), var(--sea-bottom-press)), var(--sea-cool), var(--glass-control); }
          .hl-item.is-lead:focus-visible { outline-offset: 2px; }
          @media (prefers-reduced-motion: reduce) {
            .hl-menu[data-placed] { animation: none; }
            .hl-item { transition: none; }
            .hl-item:active { transform: none; }
          }
        `}</style>
      </div>
    </BodyPortal>
  );
}
