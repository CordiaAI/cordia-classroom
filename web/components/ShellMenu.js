import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import BodyPortal from './BodyPortal';
import { growOrigin } from '../lib/growFrom';

const GAP = 14;
const EDGE = 8;
const EXIT_MS = 130; // --dur-menu-out

// A menu that opens beside the shell: the sidebar's More, and the folded sidebar's Recent chats,
// to its right. Its bottom lines up with its button and it never covers the pane it came
// from. It grows out of its button and goes back into it (styles/controls-motion.css; none when opened
// from the keyboard, DESIGN-SPEC 6.1). Arrow keys, Home and End move, Escape closes and returns focus.
// items: [{ key, label, meta, icon, href, onSelect, current, separated }] (separated: a line above it)
export default function ShellMenu({ open, onClose, anchorRef, side = 'right', label, items, instant = false }) {
  const [phase, setPhase] = useState(open ? 'open' : 'closed'); // open | closing | closed
  const [place, setPlace] = useState(null);
  const listRef = useRef(null);
  const timer = useRef(null);

  useEffect(() => {
    clearTimeout(timer.current);
    if (open) setPhase('open');
    else setPhase(current => {
      if (current === 'closed') return current;
      timer.current = setTimeout(() => setPhase('closed'), EXIT_MS);
      return 'closing';
    });
    return () => clearTimeout(timer.current);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    function position() {
      const button = anchorRef.current;
      if (!button) return;
      const rect = button.getBoundingClientRect();
      const pane = button.closest('.c-side')?.getBoundingClientRect() || rect;
      const bottom = Math.max(EDGE, window.innerHeight - rect.bottom - 6);
      setPlace(side === 'left' ? { bottom, right: window.innerWidth - pane.left + GAP } : { bottom, left: pane.right + GAP });
    }
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [open, anchorRef, side]);

  // A long menu beside a button near the top would run off the window: it moves down until it fits.
  useLayoutEffect(() => {
    const menu = listRef.current;
    if (!open || !place || !menu) return;
    const bottom = Math.max(EDGE, Math.min(place.bottom, window.innerHeight - EDGE - menu.offsetHeight));
    if (anchorRef.current) menu.style.setProperty('--grow-from', growOrigin(anchorRef.current, { left: menu.offsetLeft, top: window.innerHeight - bottom - menu.offsetHeight }));
    if (bottom !== place.bottom) setPlace({ ...place, bottom });
  }, [open, place, items.length]);

  useEffect(() => {
    if (!open) return undefined;
    const raf = requestAnimationFrame(() => listRef.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true }));
    // Tab closes too, from the button: the browser then moves on from there, not from the end of the page.
    const onKey = event => {
      if (event.key === 'Escape') event.preventDefault();
      if (event.key === 'Escape' || event.key === 'Tab') onClose(true);
    };
    const onPointer = event => {
      if (listRef.current?.contains(event.target) || anchorRef.current?.contains(event.target)) return;
      onClose(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open, onClose, anchorRef]);

  function onKeyDown(event) {
    const list = [...listRef.current.querySelectorAll('[role="menuitem"]')];
    const index = list.indexOf(document.activeElement);
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move) { event.preventDefault(); list[(index + move + list.length) % list.length]?.focus(); }
    if (event.key === 'Home') { event.preventDefault(); list[0]?.focus(); }
    if (event.key === 'End') { event.preventDefault(); list[list.length - 1]?.focus(); }
  }

  if (phase === 'closed' || !place) return null;
  return (
    <BodyPortal>
      <div ref={listRef} role="menu" aria-label={label} onKeyDown={onKeyDown} style={place}
        className={`c-menu c-shell-menu is-${side} is-${phase}${instant ? ' is-instant' : ''}`}>
        {items.map(item => {
          const body = (
            <>
              {item.icon && <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />}
              <span className="c-menu-text">
                <span className="c-menu-label">{item.label}</span>
                {item.meta && <span className="c-menu-meta">{item.meta}</span>}
              </span>
            </>
          );
          const className = item.meta ? 'has-meta' : undefined;
          const current = item.current ? 'page' : undefined;
          const row = item.href ? (
            <Link href={item.href} role="menuitem" tabIndex={-1} className={className} aria-current={current} data-agent-target={item.target}
              onClick={() => { onClose(false); item.onSelect?.(); }}>{body}</Link>
          ) : (
            <button type="button" role="menuitem" tabIndex={-1} className={className} aria-current={current} data-agent-target={item.target}
              onClick={() => { onClose(true); item.onSelect?.(); }}>{body}</button>
          );
          return <Fragment key={item.key}>{item.separated && <hr />}{row}</Fragment>;
        })}
      </div>
    </BodyPortal>
  );
}
