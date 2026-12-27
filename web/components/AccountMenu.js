import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';
import useMenuMorph from '../lib/physics/useMenuMorph';

const GAP = 8;

// The account menu: one pane of the app's menu glass (styles/glass-menus.css), running out of its avatar and
// back into it (lib/physics/menu.mjs). Rendered on <body> so the bar's or sidebar's blur can't make it
// see-through.
// items: [{ key, label, icon, onSelect, separated }]
export default function AccountMenu({ open, onClose, anchorRef, items, placement = 'below', instant = false }) {
  // below: right-aligned under a top-bar avatar. above: beside the sidebar's account row, its bottom on the row's.
  const above = placement === 'above';
  const [anchor, setAnchor] = useState(null);
  const listRef = useRef(null);
  const [phase, settle] = useMenuMorph({ open, placed: Boolean(anchor), instant, menuRef: listRef, buttonRef: anchorRef });

  // Sit right-aligned under the avatar.
  useLayoutEffect(() => {
    if (!open) return undefined;
    function place() {
      const rect = anchorRef.current?.getBoundingClientRect();
      // Above: beside the sidebar, bottom edge on the account row's, so it covers none of the sidebar.
      const side = anchorRef.current?.closest('.c-side')?.getBoundingClientRect();
      // The phone menu fills the width, so there it opens over the row instead of beside it.
      if (rect && above && !side) setAnchor({ bottom: Math.max(8, window.innerHeight - rect.top + GAP), left: rect.left, maxHeight: rect.top - GAP - 8 });
      else if (rect) setAnchor(above ? { bottom: Math.max(8, window.innerHeight - rect.bottom), left: side.right + GAP } : { top: rect.bottom + GAP, right: Math.max(8, window.innerWidth - rect.right) });
    }
    place();
    const onResize = () => { settle(); place(); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, anchorRef, above, settle]);

  // The first item takes focus; Escape and outside clicks close; focus goes back to the avatar.
  useEffect(() => {
    if (!open) return undefined;
    const raf = requestAnimationFrame(() => listRef.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true }));
    function onKey(event) {
      if (event.key === 'Escape') { event.preventDefault(); onClose(true); }
    }
    function onPointer(event) {
      if (listRef.current?.contains(event.target) || anchorRef.current?.contains(event.target)) return;
      onClose(false);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open, onClose, anchorRef]);

  function onKeyDown(event) {
    const buttons = [...listRef.current.querySelectorAll('[role="menuitem"]')];
    const index = buttons.indexOf(document.activeElement);
    const move = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (move) { event.preventDefault(); buttons[(index + move + buttons.length) % buttons.length]?.focus(); }
    if (event.key === 'Home') { event.preventDefault(); buttons[0]?.focus(); }
    if (event.key === 'End') { event.preventDefault(); buttons[buttons.length - 1]?.focus(); }
    if (event.key === 'Tab') onClose(false);
  }

  if (phase === 'closed' || !anchor) return null;

  return (
    <BodyPortal>
      <div
        ref={listRef}
        className={`c-menu acct-menu is-${phase}${above ? ' is-above' : ''}`}
        role="menu"
        inert={phase === 'closing' || undefined}
        aria-label="Account"
        style={above ? { bottom: anchor.bottom, left: anchor.left, maxHeight: anchor.maxHeight } : { top: anchor.top, right: anchor.right }}
        onKeyDown={onKeyDown}
      >
        {items.map(item => (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={item.separated ? 'is-separated' : undefined}
            data-agent-wait={item.wait}
            onClick={() => { onClose(true); item.onSelect(); }}
            aria-label={item.badge ? `${item.label}, ${item.badgeLabel || item.badge}` : item.dot ? `${item.label}, ${item.dotLabel || 'new'}` : undefined}
          >
            <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />
            <span>{item.label}</span>
            {item.badge ? <span className="acct-badge" aria-hidden="true">{item.badge}</span> : item.dot ? <span className="acct-dot" aria-hidden="true" /> : null}
          </button>
        ))}
      </div>
      <style jsx global>{`
        /* The surface, corner, rows, hover and focus are every menu's (styles/glass-menus.css). */
        .c-menu.acct-menu { position: fixed; z-index: 160; width: max-content; min-width: 232px; max-width: calc(100vw - 16px); max-height: calc(100dvh - 16px); overflow-y: auto; }
        .acct-menu .lucide { flex: 0 0 auto; color: var(--muted); }
        .acct-menu > .is-separated { position: relative; margin-top: 13px; }
        .acct-menu > .is-separated::before { content: ''; position: absolute; top: -7px; left: 8px; right: 8px; height: 1px; background: var(--line); }
        /* A count on an item (Friends: requests waiting on you). */
        .acct-dot { width: 8px; height: 8px; margin-left: auto; border-radius: 50%; background: var(--meter); flex: none; }
        .acct-badge { display: grid; place-items: center; min-width: 22px; height: 22px; margin-left: auto; padding: 0 7px; border-radius: 999px; background: var(--meter); color: var(--on-meter); font: 600 0.8125rem/1 var(--font-sans); }
        .acct-menu.is-closing { pointer-events: none; }
      `}</style>
    </BodyPortal>
  );
}
