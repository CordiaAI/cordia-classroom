import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import BodyPortal from './BodyPortal';
import useMenuMorph from '../lib/physics/useMenuMorph';

const GAP = 14;
const EDGE = 8;

// A menu that opens beside the shell: the sidebar's More, and the folded sidebar's Recent chats,
// to its right. Its bottom lines up with its button and it never covers the pane it came
// from. It runs out of its button and back into it (lib/physics/menu.mjs; none when opened
// from the keyboard, DESIGN-SPEC 6.1). Arrow keys, Home and End move, Escape closes and returns focus.
// items: [{ key, label, meta, icon, href, onSelect, current, separated }] (separated: a line above it)
export default function ShellMenu({ open, onClose, anchorRef, side = 'right', label, items, instant = false }) {
  const [place, setPlace] = useState(null);
  const listRef = useRef(null);
  const [phase, settle] = useMenuMorph({ open, placed: Boolean(place?.fits), instant, menuRef: listRef, buttonRef: anchorRef });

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
    const onResize = () => { settle(); position(); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, anchorRef, side, settle]);

  // A long menu beside a button near the top would run off the window: it moves down until it fits.
  useLayoutEffect(() => {
    const menu = listRef.current;
    if (!open || !place || !menu) return;
    const bottom = Math.max(EDGE, Math.min(place.bottom, window.innerHeight - EDGE - menu.offsetHeight));
    if (!place.fits || bottom !== place.bottom) setPlace({ ...place, bottom, fits: true });
  }, [open, place, items.length]);
  useEffect(() => { if (phase === 'closed') setPlace(null); }, [phase]);
  useLayoutEffect(settle, [items.length, settle]); // a row more or less: its size is another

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
      <div ref={listRef} role="menu" aria-label={label} onKeyDown={onKeyDown} inert={phase === 'closing' || undefined} style={{ bottom: place.bottom, left: place.left, right: place.right }}
        className={`c-menu c-shell-menu is-${side} is-${phase}`}>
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
