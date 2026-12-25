import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { glideFrames, rubberBand } from '../lib/motionMath.mjs';

// Every tab bar and segmented switch in the app (feedback 14): one pill of glass slides to the
// chosen segment. The children stay plain buttons (or links) that mark the chosen one the usual
// way (aria-selected, aria-checked, aria-pressed or .is-active), so each place keeps its own
// labels, badges and panels.
//
//   kind  'tabs'  -> role="tablist" (children are role="tab"): arrow keys move and select
//         'radio' -> role="radiogroup" (children role="radio"): the same keys
//         'group' -> role="group" (toggle buttons with aria-pressed): arrows move focus only
//
// The pill glides over 260ms, stretching a little along its way (more for a longer way) and never overshooting; a
// change made from the keyboard shows on the next frame, and with reduced motion it jumps.
// Keys: Left/Right (Up/Down too), Home, End. Only the chosen segment is in the tab order.
//
// GL-TABS (Jude, 2026-12-17): the pill is a thumb of liquid glass you can drag, as in iOS 26. Press the chosen
// segment and the thumb swells a little; drag it and it follows the pointer 1:1, stretching along the way it moves
// with its speed (volume kept), rubber-banding past either end; let go and it springs to the nearest segment, which
// is then chosen. A press that doesn't move is an ordinary click. With reduced motion it never swells or stretches.
const DRAG_START = 4;      // px of travel before a press becomes a drag
const STRETCH_MAX = 0.14;  // the most the thumb stretches along its travel
const STRETCH_PER_PX_MS = 0.06; // stretch per px/ms of pointer speed
const BAND = 28;           // px: the most the thumb gives past either end (lib/motionMath.mjs rubberBand)
const CHOSEN = "[aria-selected='true'], [aria-checked='true'], [aria-pressed='true'], .is-active";
const ROLES = { tabs: 'tablist', radio: 'radiogroup', group: 'group' };
const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export default function SegmentedControl({ kind = 'tabs', label, labelledBy, className = '', scroller = false, children, innerRef, ...rest }) {
  const ref = useRef(null);
  const [pill, setPill] = useState(null); // { x, y, w, h } of the chosen segment, null when none
  const [ready, setReady] = useState(false); // no slide on the first placement
  const [keyed, setKeyed] = useState(false); // the last change came from the keyboard: no slide
  const [drag, setDrag] = useState(null); // { x, stretch } while the thumb is dragged
  const [pressed, setPressed] = useState(false); // the chosen segment is held down: the thumb swells
  const [settling, setSettling] = useState(false); // just let go: the thumb springs home
  const gesture = useRef(null); // { id, startX, pillX, x, lastX, lastT, speed, moved, unlisten }
  const swallowClick = useRef(false);
  const pillRef = useRef(null);
  const glide = useRef(null); // the thumb's running glide
  const restedAt = useRef(null); // where the thumb last came to rest: { x, y }
  useEffect(() => () => gesture.current?.unlisten?.(), []); // no window listeners left behind on unmount

  const setRefs = useCallback(node => {
    ref.current = node;
    if (typeof innerRef === 'function') innerRef(node);
    else if (innerRef) innerRef.current = node;
  }, [innerRef]);

  const segments = () => [...(ref.current?.children || [])].filter(node => node.matches('button, a') && !node.classList.contains('c-seg-pill'));

  const place = useCallback(() => {
    const chosen = segments().find(node => node.matches(CHOSEN));
    if (!chosen) { setPill(null); return; }
    const next = { x: chosen.offsetLeft, y: chosen.offsetTop, w: chosen.offsetWidth, h: chosen.offsetHeight };
    setPill(current => (current && current.x === next.x && current.y === next.y && current.w === next.w && current.h === next.h ? current : next));
  }, []);

  // After every render: the chosen segment may have changed. Roving tabindex for tabs and radios.
  useIsoLayoutEffect(() => {
    place();
    if (kind !== 'group') {
      const all = segments();
      const chosen = all.find(node => node.matches(CHOSEN)) || all[0];
      all.forEach(node => node.setAttribute('tabindex', node === chosen ? '0' : '-1'));
    }
  });

  useEffect(() => {
    if (pill && !ready) {
      const frame = requestAnimationFrame(() => setReady(true));
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [pill, ready]);

  // The thumb came to a new segment by a tap or the page's own change: it glides there. A drag places it itself, a key
  // shows it at once, and a resize that only nudges it is no journey.
  useIsoLayoutEffect(() => {
    const before = restedAt.current;
    restedAt.current = pill && { x: pill.x, y: pill.y };
    if (!pill || !before || !ready || !pillRef.current?.animate || pill.y !== before.y || Math.abs(pill.x - before.x) < 8) return;
    const now = new DOMMatrix(getComputedStyle(pillRef.current).transform);
    glide.current?.cancel();
    glide.current = null;
    if (keyed || drag || settling || reduced()) return;
    const stretch = Math.min(STRETCH_MAX, (Math.abs(pill.x - now.e) / pill.w) * 0.07);
    glide.current = pillRef.current.animate(glideFrames({ from: { x: now.e, sx: now.a || 1, sy: now.d || 1 }, to: pill.x, y: pill.y, width: pill.w, stretch }), 260);
  }, [pill]);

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
    setKeyed(true);
    next.focus();
    next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (kind !== 'group') next.click();
  }

  // Clears a press or drag that never got its pointerup (released off the control before the 4px capture, a lost
  // capture, a window blur): the thumb settles back where it was and nothing is chosen.
  function dropGesture() {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    g.unlisten?.();
    setPressed(false);
    setDrag(null);
  }

  function onPointerDown(event) {
    rest.onPointerDown?.(event);
    if (keyed) setKeyed(false);
    if (kind === 'group' || !pill || event.button !== 0 || event.isPrimary === false) return;
    const target = event.target.closest?.('button, a');
    if (!target || !target.matches(CHOSEN) || target.parentElement !== ref.current) return;
    dropGesture();
    const g = { id: event.pointerId, startX: event.clientX, pillX: pill.x, x: null, lastX: event.clientX, lastT: event.timeStamp, speed: 0, moved: false };
    // A release anywhere ends the press, even off the control before the pointer was captured.
    const onWindowUp = up => { if (up.pointerId === g.id && gesture.current === g) dropGesture(); };
    window.addEventListener('pointerup', onWindowUp);
    window.addEventListener('pointercancel', onWindowUp);
    window.addEventListener('blur', dropGesture);
    g.unlisten = () => {
      window.removeEventListener('pointerup', onWindowUp);
      window.removeEventListener('pointercancel', onWindowUp);
      window.removeEventListener('blur', dropGesture);
    };
    gesture.current = g;
    glide.current?.cancel();
    if (!reduced()) setPressed(true);
  }

  function onPointerMove(event) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.id) return;
    if (!(event.buttons & 1)) { dropGesture(); return; } // the button came up somewhere we never heard about
    const dx = event.clientX - g.startX;
    if (!g.moved) {
      if (Math.abs(dx) < DRAG_START) return;
      g.moved = true;
      try { ref.current.setPointerCapture(event.pointerId); } catch {}
    }
    const dt = Math.max(1, event.timeStamp - g.lastT);
    g.speed = g.speed * 0.6 + ((event.clientX - g.lastX) / dt) * 0.4;
    g.lastX = event.clientX; g.lastT = event.timeStamp;
    const all = segments();
    const min = all[0].offsetLeft;
    const max = all[all.length - 1].offsetLeft + all[all.length - 1].offsetWidth - pill.w;
    let x = g.pillX + dx;
    if (x < min) x = min - rubberBand(min - x, BAND);
    if (x > max) x = max + rubberBand(x - max, BAND);
    g.x = x; // read on release: React state may not have caught up with a fast flick
    const stretch = reduced() ? 0 : Math.min(STRETCH_MAX, Math.abs(g.speed) * STRETCH_PER_PX_MS);
    setDrag({ x, stretch });
  }

  function endGesture(event) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.id) return;
    const moved = g.moved;
    const x = g.x ?? g.pillX;
    dropGesture();
    if (!moved) return;
    if (!reduced()) { setSettling(true); setTimeout(() => setSettling(false), 420); }
    if (event.type === 'pointercancel') return; // the page took the touch (a scroll): put the thumb back, choose nothing
    const center = x + pill.w / 2;
    const all = segments().filter(node => !node.disabled && node.getAttribute('aria-disabled') !== 'true');
    const nearest = all.reduce((best, node) => {
      const d = Math.abs(node.offsetLeft + node.offsetWidth / 2 - center);
      return !best || d < best.d ? { node, d } : best;
    }, null);
    const hadFocus = ref.current?.contains(document.activeElement);
    if (nearest && !nearest.node.matches(CHOSEN)) nearest.node.click();
    swallowClick.current = true; // the browser's own click after a drag must not choose anything else
    setTimeout(() => { swallowClick.current = false; }, 0);
    if (hadFocus && nearest) nearest.node.focus({ preventScroll: true }); // arrow keys carry on from the new choice
  }

  function onClickCapture(event) {
    if (swallowClick.current) { event.preventDefault(); event.stopPropagation(); swallowClick.current = false; }
    rest.onClickCapture?.(event);
  }

  const pillX = drag ? drag.x : pill?.x;
  const sx = drag ? 1 + drag.stretch : 1;
  const sy = drag ? 1 / (1 + drag.stretch * 0.6) : 1;
  const lift = pressed || drag ? ' scale(1.06)' : '';

  const { onKeyDown: _ignored, onPointerDown: _ignoredPointer, onClickCapture: _ignoredClick, ...attrs } = rest;
  return (
    <div
      ref={setRefs}
      role={ROLES[kind] || 'group'}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      className={['c-seg', 'has-pill', scroller ? 'is-scroller' : '', ready ? 'is-ready' : '', keyed ? 'is-keyed' : '', drag ? 'is-dragging' : '', pressed ? 'is-pressed' : '', settling ? 'is-settling' : '', className].filter(Boolean).join(' ')}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onClickCapture={onClickCapture}
      {...attrs}
    >
      {pill && (
        <span
          ref={pillRef}
          className="c-seg-pill"
          aria-hidden="true"
          style={{ width: pill.w, height: pill.h, transform: `translate3d(${pillX}px, ${pill.y}px, 0) scale(${sx}, ${sy})${lift}` }}
        />
      )}
      {children}
    </div>
  );
}
