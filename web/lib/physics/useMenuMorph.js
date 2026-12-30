import { useCallback, useEffect, useRef, useState } from 'react';
import { MenuMorph } from './menu.mjs';
import { useIsoLayoutEffect } from './useMover';

// Opens a menu out of its button and runs it back in (menu.mjs). Returns 'open', 'closing' (still on the page, on its
// way back: make it inert) or 'closed' (take it off the page).
//   placed   true once the menu is on the page where it belongs
//   instant  no motion: it was opened from the keyboard
//   covers   it opens over its button instead of beside it
export default function useMenuMorph({ open, placed = true, instant = false, covers = false, menuRef, buttonRef }) {
  const [phase, setPhase] = useState(open ? 'open' : 'closed');
  const morph = useRef(null);
  const shown = useRef(false);
  if (open && phase !== 'open') setPhase('open');

  useIsoLayoutEffect(() => {
    if (open) {
      if (!placed || !menuRef.current || !buttonRef.current || (shown.current && morph.current?.menu === menuRef.current)) return;
      if (morph.current?.menu !== menuRef.current) morph.current = new MenuMorph(menuRef.current, buttonRef.current, { covers });
      shown.current = true;
      morph.current.open(instant);
      return;
    }
    if (!shown.current) { if (morph.current?.state !== 'closing') setPhase('closed'); return; }
    shown.current = false;
    setPhase('closing');
    morph.current.close(() => setPhase(now => (now === 'closing' ? 'closed' : now)), instant);
  }, [open, placed, instant, covers, phase, menuRef, buttonRef]);
  useEffect(() => () => { morph.current?.end(); morph.current = null; shown.current = false; }, []);

  const settle = useCallback(() => morph.current?.settle(), []);
  return [phase, settle];
}
