import { useEffect, useRef } from 'react';
import { FOCUSABLE, claimKey, isTopDialog, pushDialog, removeDialog, tabTarget } from './dialogFocus.mjs';

// For a dialog marked aria-modal: focus moves into it on open (to the dialog itself, which needs
// tabIndex={-1}; the dialog may move it on to a button), Tab and Shift+Tab stay inside it, Escape closes it,
// and when it closes focus returns to what opened it (if that is still on the page). With two dialogs open,
// only the topmost one acts. `active` is for a dialog that stays mounted while closed: pass whether it is open.
export default function useDialogFocus(dialogRef, onClose, active = true) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!active || !dialog) return undefined;
    const opener = document.activeElement;
    pushDialog(dialog);
    if (!dialog.contains(document.activeElement)) dialog.focus();

    const onKey = event => {
      if (!isTopDialog(dialog)) return;
      if (event.key === 'Escape') {
        if (claimKey(event)) closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = [...dialog.querySelectorAll(FOCUSABLE)].filter(item => item.getClientRects().length > 0);
      const current = document.activeElement;
      const target = tabTarget(items, current, event.shiftKey, { dialog, inside: dialog.contains(current) });
      if (target) { event.preventDefault(); target.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      removeDialog(dialog);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [dialogRef, active]);
}
