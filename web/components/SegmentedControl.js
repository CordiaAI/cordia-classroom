import { useCallback, useEffect, useRef } from 'react';
import { swallowClick, track } from '../lib/physics/engine.mjs';
import { TabsMotion } from '../lib/physics/tabs.mjs';
import useMover, { useIsoLayoutEffect } from '../lib/physics/useMover';

// Every tab bar and segmented switch in the app (feedback 14): one pill of glass slides to the
// chosen segment. The children stay plain buttons (or links) that mark the chosen one the usual
// way (aria-selected, aria-checked, aria-pressed or .is-active), so each place keeps its own
// labels, badges and panels.
//
//   kind  'tabs'  -> role="tablist" (children are role="tab"): arrow keys move and select
//         'radio' -> role="radiogroup" (children role="radio"): the same keys
//         'group' -> role="group" (toggle buttons with aria-pressed): arrows move focus only
//
// The pill is a drop of liquid glass (lib/physics/tabs.mjs): it stretches to the next segment and gathers itself there,
// and it can be dragged and thrown. A change made from the keyboard shows on the next frame, and with reduced motion it
// jumps. Keys: Left/Right (Up/Down too), Home, End. Only the chosen segment is in the tab order.
const DRAG_START = 4; // px of travel before a press becomes a drag
const CHOSEN = "[aria-selected='true'], [aria-checked='true'], [aria-pressed='true'], .is-active";
const ROLES = { tabs: 'tablist', radio: 'radiogroup', group: 'group' };

export default function SegmentedControl({ kind = 'tabs', label, labelledBy, className = '', scroller = false, children, innerRef, ...rest }) {
  const ref = useRef(null);
  const pill = useRef(null);
  const keyed = useRef(false); // the change now arriving came from the keyboard: no slide
  const motion = useMover(() => new TabsMotion(ref.current, pill.current));

  const setRefs = useCallback(node => {
    ref.current = node;
    if (typeof innerRef === 'function') innerRef(node);
    else if (innerRef) innerRef.current = node;
  }, [innerRef]);

  const segments = () => [...(ref.current?.children || [])].filter(node => node.matches('button, a') && !node.classList.contains('c-seg-pill'));

  // Puts the pill under the chosen segment: it travels when the choice changed, and is simply there on the first
  // placement, after a key, or when the segments themselves moved.
  const place = useCallback(() => {
    if (!ref.current || !pill.current) return; // a size change can be reported just after the row has left the page
    const all = segments();
    const at = all.findIndex(node => node.matches(CHOSEN));
    pill.current.hidden = at < 0;
    if (at < 0) { motion().at = -1; return; }
    const moving = motion();
    const moved = moving.measure(all);
    if (moving.at === at && !moved) return;
    if (moving.at === at && moving.busy()) moving.aim(at); // the row changed shape on the way: carry on to the new place
    else if (moving.at < 0 || moving.at === at || keyed.current) moving.place(at);
    else moving.go(at);
    keyed.current = false;
  }, [motion]);

  // After every render: the chosen segment may have changed. Roving tabindex for tabs and radios.
  useIsoLayoutEffect(() => {
    place();
    if (kind !== 'group') {
      const all = segments();
      const chosen = all.find(node => node.matches(CHOSEN)) || all[0];
      all.forEach(node => node.setAttribute('tabindex', node === chosen ? '0' : '-1'));
    }
  });

  // Fonts loading, a resize, or a label changing width moves the segments.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !ref.current) return undefined;
    const observer = new ResizeObserver(() => place());
    observer.observe(ref.current);
    segments().forEach(node => observer.observe(node));
    return () => observer.disconnect();
  }, [place]);

  function onKeyDown(event) {
    rest.onKeyDown?.(event);
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
    const all = segments().filter(node => !node.disabled && node.getAttribute('aria-disabled') !== 'true');
    const at = all.indexOf(document.activeElement);
    if (at < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    let next = null;
    if (step) next = all[(at + step + all.length) % all.length];
    else if (event.key === 'Home') next = all[0];
    else if (event.key === 'End') next = all[all.length - 1];
    if (!next) return;
    event.preventDefault();
    keyed.current = true;
    setTimeout(() => { keyed.current = false; }, 250); // it chose nothing new
    next.focus();
    next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (kind !== 'group') next.click();
  }

  // The chosen segment is the handle: pressed, the glass swells; dragged, it follows; let go or thrown, it chooses the
  // segment it ends on. A press that doesn't move stays an ordinary click, and so does a press on any other segment.
  useEffect(() => {
    if (kind === 'group') return undefined;
    let dragged = false;
    let from = 0; // where the row was scrolled to when it was pressed
    return track(ref.current, {
      onDown({ event }) {
        const target = event.target.closest?.('button, a');
        if (!target || target.parentElement !== ref.current || !target.matches(CHOSEN)) return false;
        dragged = false;
        from = ref.current.scrollLeft;
        motion().press();
        return true;
      },
      onMove({ event, dx, x, vx }) {
        if (scroller && event.pointerType !== 'mouse') return; // there a finger scrolls the row
        if (!dragged && Math.abs(dx) < DRAG_START) return;
        dragged = true;
        motion().drag(x + ref.current.scrollLeft - from, vx);
      },
      onUp({ ok, vx }) {
        const moving = motion();
        const before = moving.at;
        const to = moving.release(ok ? vx : 0, node => !node.disabled && node.getAttribute('aria-disabled') !== 'true');
        if (!dragged) return;
        if (!ok) { moving.go(before); return; } // the page took the touch (a scroll): put it back, choose nothing
        const node = moving.seg[to].node;
        const hadFocus = ref.current.contains(document.activeElement);
        if (!node.matches(CHOSEN)) {
          node.click();
          setTimeout(() => { if (ref.current && !node.matches(CHOSEN)) { const at = segments().findIndex(one => one.matches(CHOSEN)); if (at >= 0) moving.go(at); } }, 250); // the page said no
        }
        swallowClick();
        if (hadFocus) node.focus({ preventScroll: true }); // arrow keys carry on from the new choice
      },
    });
  }, [kind, scroller, motion]);

  const { onKeyDown: _ignored, ...attrs } = rest;
  return (
    <div
      ref={setRefs}
      role={ROLES[kind] || 'group'}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      className={['c-seg', 'has-pill', scroller ? 'is-scroller' : '', className].filter(Boolean).join(' ')}
      onKeyDown={onKeyDown}
      {...attrs}
    >
      <span ref={pill} className="c-seg-pill" aria-hidden="true" hidden><i /></span>
      {children}
    </div>
  );
}
