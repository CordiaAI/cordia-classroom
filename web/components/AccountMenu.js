import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';

const BUBBLE = 44;
const GAP = 8;
const SIGN_OUT_EXTRA = 8;

// The account menu: one glass bubble per item, folding out from under the avatar.
// Open: bubbles start stacked behind the first one and slide down in order (40 ms stagger,
// 260 ms each). Close: last bubble first, back up behind the one above (30 ms stagger, 200 ms).
// Every move uses the everyday curve (DESIGN-SPEC 6.1, --ease), with no overshoot. Rendered on <body> so the top bar's blur can't make
// the bubbles see-through.
// items: [{ key, label, icon, onSelect, separated }]
export default function AccountMenu({ open, onClose, anchorRef, items, placement = 'below' }) {
  // below: right-aligned under a top-bar avatar. above: beside the sidebar's account row, folding up
  // from it.
  const above = placement === 'above';
  const [phase, setPhase] = useState(open ? 'opening' : 'closed'); // opening | open | closing | closed
  const [anchor, setAnchor] = useState(null);
  const listRef = useRef(null);
  const timer = useRef(null);
  const count = items.length;

  // Open and close drive the phases; closing waits for the last bubble to fold in.
  useEffect(() => {
    clearTimeout(timer.current);
    if (open) {
      setPhase('opening');
      timer.current = setTimeout(() => setPhase('open'), 260 + 40 * (count - 1) + 20);
    } else {
      setPhase(current => {
        if (current === 'closed') return current;
        timer.current = setTimeout(() => setPhase('closed'), reducedMotion() ? 160 : 200 + 30 * (count - 1) + 20);
        return 'closing';
      });
    }
    return () => clearTimeout(timer.current);
  }, [open, count]);

  // Sit right-aligned under the avatar.
  useLayoutEffect(() => {
    if (!open) return undefined;
    function place() {
      const rect = anchorRef.current?.getBoundingClientRect();
      // Above: beside the sidebar, bottom edge on the account row's, so it covers none of the sidebar.
      const side = anchorRef.current?.closest('.c-side')?.getBoundingClientRect();
      if (rect) setAnchor(above ? { bottom: Math.max(8, window.innerHeight - rect.bottom), left: (side?.right ?? rect.right) + GAP } : { top: rect.bottom + GAP, right: Math.max(8, window.innerWidth - rect.right) });
    }
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, anchorRef, above]);

  // First bubble takes focus; Escape and outside clicks close; focus goes back to the avatar.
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

  // Each bubble's distance from the first one's spot (where they all start, stacked).
  // Folding up, they start stacked behind the last one (nearest the account row) instead.
  let offset = 0;
  const offsets = items.map((item, index) => {
    if (index > 0) offset += BUBBLE + GAP + (item.separated ? SIGN_OUT_EXTRA : 0);
    return offset;
  });
  const span = offsets[offsets.length - 1] || 0;

  return (
    <BodyPortal>
      <div
        ref={listRef}
        className={`acct-bubbles is-${phase}`}
        role="menu"
        aria-label="Account"
        style={above ? { bottom: anchor.bottom, left: anchor.left } : { top: anchor.top, right: anchor.right }}
        onKeyDown={onKeyDown}
      >
        {items.map((item, index) => (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={'acct-bubble' + (item.separated ? ' is-separated' : '')}
            data-agent-wait={item.wait}
            style={{
              '--from': above ? `${span - offsets[index]}px` : `${-offsets[index]}px`,
              '--open-delay': `${(above ? count - 1 - index : index) * 40}ms`,
              '--close-delay': `${(above ? index : count - 1 - index) * 30}ms`,
              zIndex: above ? index + 1 : count - index,
            }}
            onClick={() => { onClose(true); item.onSelect(); }}
            aria-label={item.badge ? `${item.label}, ${item.badgeLabel || item.badge}` : item.dot ? `${item.label}, ${item.dotLabel || 'new'}` : undefined}
          >
            <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />
            {item.label}
            {item.badge ? <span className="acct-badge" aria-hidden="true">{item.badge}</span> : item.dot ? <span className="acct-dot" aria-hidden="true" /> : null}
          </button>
        ))}
      </div>
      <style jsx global>{`
        /* One column: every bubble as wide as the longest label (min 200px), right edge on the avatar's. */
        .acct-bubbles { position: fixed; z-index: 160; display: grid; grid-template-columns: minmax(200px, max-content); gap: ${GAP}px; pointer-events: none; }
        .acct-bubbles.is-open, .acct-bubbles.is-opening { pointer-events: auto; }
        .acct-bubble {
          position: relative; display: flex; align-items: center; justify-content: flex-start; gap: 12px; width: 100%;
          height: ${BUBBLE}px; padding: 0 20px 0 16px; border-radius: 999px; text-align: left;
          /* The glass the other glass buttons wear (glass.css "Glass controls"): control glass under the sheen, the rim
             as its edge, the frost and the control shadow, so it follows the Glass slider like they do. */
          background: var(--glass-sheen), var(--glass-control); border: 1px solid; border-color: var(--glass-rim-border);
          -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
          box-shadow: var(--glass-control-shadow);
          color: var(--ink); font: 500 0.9375rem/1 var(--font-sans); white-space: nowrap; cursor: pointer;
          /* Hover rises with a deeper shadow and never changes the fill (DESIGN-SPEC 6.1). */
          transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
        }
        /* On Cordia's glass (no look), the glass every button wears (styles/glass-buttons.css, GLASS.md 6a): the sheen
           and the lit edge over the control glass, and light for an edge (inner highlight, rim, soft drop), never a
           stroked white border (GLASS.md 1.3). A look (Paper & Clay) keeps its own flat edge above. */
        :root:not([data-look]) .acct-bubble { background: var(--glass-sheen), var(--gl-btn-edge), var(--glass-control); border-color: transparent; box-shadow: var(--gl-btn-shadow), var(--gl-btn-rim); }
        .acct-bubble .lucide { flex: 0 0 auto; width: 20px; height: 20px; color: var(--ink); }
        .acct-bubble.is-separated { margin-top: ${SIGN_OUT_EXTRA}px; }
        /* A count on an item (Friends: requests waiting on you). */
        .acct-dot { width: 8px; height: 8px; margin-left: auto; border-radius: 50%; background: var(--meter); flex: none; }
        .acct-badge { display: grid; place-items: center; min-width: 22px; height: 22px; margin-left: auto; padding: 0 7px; border-radius: 999px; background: var(--meter); color: var(--on-meter); font: 600 0.8125rem/1 var(--font-sans); }
        .acct-bubble:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
        @media (hover: hover) {
          .acct-bubbles.is-open .acct-bubble:hover {
            box-shadow: var(--glass-control-shadow-hover);
            transform: var(--lift);
          }
        }
        .acct-bubbles.is-open .acct-bubble:focus-visible { box-shadow: var(--glass-control-shadow-hover); transition: none; }
        @media (hover: hover) { :root:not([data-look]) .acct-bubbles.is-open .acct-bubble:hover { box-shadow: var(--gl-btn-shadow-hover), var(--gl-btn-rim); } }
        :root:not([data-look]) .acct-bubbles.is-open .acct-bubble:focus-visible { box-shadow: var(--gl-btn-shadow-hover), var(--gl-btn-rim); }
        /* Past Frosted the panes drop their frost; these float over page text, so they keep one (as the rail tips do). */
        :root:is([data-glass='level'], [data-glass='clear']) .acct-bubble { -webkit-backdrop-filter: blur(24px) saturate(120%); backdrop-filter: blur(24px) saturate(120%); }
        .acct-bubbles.is-open .acct-bubble:active { transform: var(--press); }
        .acct-bubbles.is-opening .acct-bubble { animation: acct-fold-out 260ms var(--ease) var(--open-delay) both; }
        /* Leaving gets out of the way: the exit curve, and quicker than the way in. */
        .acct-bubbles.is-closing .acct-bubble { animation: acct-fold-in 200ms var(--ease-exit) var(--close-delay) both; }
        @keyframes acct-fold-out {
          from { transform: translateY(var(--from)) scale(.9); opacity: 0; }
          to { transform: none; opacity: 1; }
        }
        @keyframes acct-fold-in {
          from { transform: none; opacity: 1; }
          to { transform: translateY(var(--from)) scale(.9); opacity: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          .acct-bubbles.is-opening .acct-bubble { animation: acct-fade-in 150ms var(--ease) both; }
          .acct-bubbles.is-closing .acct-bubble { animation: acct-fade-out 150ms var(--ease) both; }
          .acct-bubble:hover, .acct-bubble:active { transform: none !important; }
        }
        @keyframes acct-fade-in { from { opacity: 0; } to { opacity: 1; } }
        @keyframes acct-fade-out { from { opacity: 1; } to { opacity: 0; } }
      `}</style>
    </BodyPortal>
  );
}

function reducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
