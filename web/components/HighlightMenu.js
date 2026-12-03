import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import BodyPortal from './BodyPortal';

// The highlight menu: one component for the Outline (Visualize, Make card, Ask) and By page (Ask, Make card).
// A small pane of menu glass stuck to the words the student marked: it sits just above them (below on touch
// screens, where the phone's own Copy menu takes the space above, or when there is no room), centred on the
// nearest line, inside the viewport and the reading column, with a nib pointing at the selection. It never
// covers the selected text, appears when the selection is released, follows it on scroll and hides when it
// scrolls away. One action leads (olive glass); the rest are quiet rows.

const GAP = 10;          // between the selected line and the nib's tip
const TOUCH_GAP = 32;    // below on touch: clears Android's teardrop handles under the line
const EDGE = 8;          // from the viewport and column edges
const NIB_INSET = 18;    // the nib stays this far from the bar's rounded ends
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

// Where the bar goes for a selection: the bar's box, its side and the nib's x, or null when the selection is out of view.
export function placeMenu(rects, size, view, column, touch) {
  const lines = rects.filter(rect => rect.width > 0 || rect.height > 0);
  if (!lines.length) return null;
  const top = Math.min(...lines.map(rect => rect.top));
  const bottom = Math.max(...lines.map(rect => rect.bottom));
  if (bottom < 0 || top > view.height) return null;
  const nib = size.nib;
  const above = top - GAP - nib - size.height;
  const below = bottom + (touch ? TOUCH_GAP : GAP) + nib;
  const fitsAbove = above >= EDGE;
  const fitsBelow = below + size.height <= view.height - EDGE;
  const side = touch ? (fitsBelow || !fitsAbove ? 'below' : 'above') : (fitsAbove || !fitsBelow ? 'above' : 'below');
  // Centred on the line nearest the bar: the first line above, the last line below.
  const line = side === 'above' ? lines.reduce((a, b) => (b.top < a.top ? b : a)) : lines.reduce((a, b) => (b.bottom > a.bottom ? b : a));
  const centre = line.left + line.width / 2;
  const minX = Math.max(EDGE, column ? column.left : EDGE);
  const maxX = Math.min(view.width - EDGE, column ? column.right : view.width - EDGE);
  const room = maxX - minX >= size.width ? [minX, maxX] : [EDGE, view.width - EDGE];
  const left = Math.round(Math.max(room[0], Math.min(room[1] - size.width, centre - size.width / 2)));
  const y = side === 'above' ? Math.max(EDGE, above) : Math.min(view.height - EDGE - size.height, below);
  const nibX = Math.round(Math.max(NIB_INSET, Math.min(size.width - NIB_INSET, centre - left)));
  return { left, top: Math.round(y), side, nibX };
}

// items: [{ kind, label, Icon, spot?, target? }]. lead: the kind that leads. busy: a kind in progress (it keeps its
// width and shows progress in its icon's place). onAction(kind) runs the action; onDismiss() closes it (Escape).
export default function HighlightMenu({ selection, items, lead, busy = null, onAction, onDismiss, columnRef }) {
  const ref = useRef(null);
  const nibRef = useRef(null);
  const returnFocus = useRef(null);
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
        { width: document.documentElement.clientWidth, height: window.innerHeight }, columnRef?.current?.getBoundingClientRect() || null, touch);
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

  // Keyboard: Tab moves into the menu from the selection; Escape closes it and gives the selection back.
  useEffect(() => {
    if (!selection) return undefined;
    function onKey(event) {
      const el = ref.current;
      if (!el) return;
      const inside = el.contains(document.activeElement);
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      if (event.key === 'Tab' && !inside && !event.shiftKey) {
        event.preventDefault();
        returnFocus.current = document.activeElement;
        el.querySelector('[role="menuitem"]')?.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selection]);

  function close() {
    const range = selection?.range;
    const back = returnFocus.current;
    returnFocus.current = null;
    onDismiss();
    if (back && back !== document.body && document.contains(back)) back.focus({ preventScroll: true });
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
    else if (event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (next) { event.preventDefault(); next.focus(); }
  }

  if (!selection) return null;
  return (
    <BodyPortal>
      <div ref={ref} className="hl-menu" role="menu" aria-label="Selection" aria-orientation="horizontal" data-side="above"
        onMouseDown={event => event.preventDefault()} onKeyDown={onMenuKey}>
        {ordered.map((item, index) => {
          const isBusy = busy === item.kind;
          const off = Boolean(busy);
          const Icon = isBusy ? LoaderCircle : item.Icon;
          return (
            <button key={item.kind} type="button" role="menuitem" tabIndex={index === 0 ? 0 : -1}
              className={'hl-item' + (item.kind === lead ? ' is-lead' : '') + (isBusy ? ' is-busy' : '')}
              aria-disabled={off || undefined} aria-busy={isBusy || undefined}
              data-spot={item.spot} data-agent-target={item.target}
              onClick={() => { if (!off) onAction(item.kind); }}>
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
            display: flex; align-items: center; gap: 4px; padding: 4px;
            width: max-content; max-width: calc(100vw - 16px);
            border: 1px solid; border-color: var(--glass-rim-border); border-radius: var(--r-row);
            background: var(--lg-menu);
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
          /* The nib: a corner of the same glass pointing at the words. */
          .hl-nib {
            position: absolute; left: var(--hl-nib-x, 50%); top: 100%; width: 12px; height: 12px;
            margin: -6px 0 0 -6px; transform: rotate(45deg);
            background: var(--lg-fill-menu);
            box-shadow: inset -1px -1px 0 var(--hairline);
            clip-path: polygon(100% 0, 100% 100%, 0 100%);
            pointer-events: none;
          }
          .hl-menu[data-side='below'] .hl-nib { top: 0; box-shadow: inset 1px 1px 0 var(--hairline); clip-path: polygon(0 0, 100% 0, 0 100%); }
          .hl-item {
            position: relative; display: inline-flex; align-items: center; gap: 8px; height: 44px; padding: 0 16px 0 12px;
            border: 0; border-radius: var(--r-input); background: transparent; color: var(--ink);
            font: 600 0.9375rem/1 var(--font-sans); white-space: nowrap; cursor: pointer;
            transition: background-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease), transform 150ms var(--ease);
          }
          .hl-item svg { flex: none; color: var(--muted); transition: color var(--dur) var(--ease); }
          @media (hover: hover) {
            .hl-item:hover { background: var(--lift-pane); box-shadow: var(--glass-inner-shadow); }
            .hl-item:hover svg { color: var(--ink); }
          }
          .hl-item:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; background: var(--lift-pane); transition: none; }
          .hl-item:focus-visible svg { color: var(--ink); }
          .hl-item:active { transform: var(--press); }
          /* The lead action: olive glass (DESIGN-SPEC 2.4), the one filled thing in the bar. */
          .hl-item.is-lead { background: var(--olive-glass-sheen), var(--olive); color: var(--on-olive); box-shadow: var(--olive-glass-shadow); }
          .hl-item.is-lead svg { color: var(--on-olive); }
          @media (hover: hover) { .hl-item.is-lead:hover { background: var(--olive-glass-sheen), var(--olive); box-shadow: var(--olive-glass-shadow-hover); } .hl-item.is-lead:hover svg { color: var(--on-olive); } }
          .hl-item.is-lead:active { background: var(--olive-glass-sheen), var(--olive-glass-press); }
          .hl-item.is-lead:focus-visible { outline-offset: 2px; }
          /* Busy: inert, the label stays (so the bar keeps its width) and the icon's place shows the progress. */
          .hl-item[aria-disabled='true'] { cursor: default; transform: none; }
          .hl-item[aria-disabled='true']:not(.is-lead) { color: var(--muted); }
          @media (hover: hover) { .hl-item[aria-disabled='true']:not(.is-lead):hover { background: transparent; box-shadow: none; } }
          .hl-item.is-busy svg { animation: hl-spin 900ms linear infinite; }
          @keyframes hl-spin { to { transform: rotate(360deg); } }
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
