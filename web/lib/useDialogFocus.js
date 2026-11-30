import { useEffect } from 'react';
import { FOCUSABLE, tabTarget } from './dialogFocus.mjs';

// For a dialog marked aria-modal: focus moves into it on open (to the dialog itself, which needs
// tabIndex={-1}; the dialog may move it on to a button), Tab and Shift+Tab stay inside it, Escape closes it,
// and when it closes focus returns to what opened it (if that is still on the page).
export default function useDialogFocus(dialogRef, onClose) {
  useEffect(() => {
    const opener = document.activeElement;
    if (!dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, [dialogRef]);

  useEffect(() => {
    const onKey = event => {
      if (event.key === 'Escape') { onClose(); return; }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = [...dialog.querySelectorAll(FOCUSABLE)].filter(item => item.getClientRects().length > 0);
      const active = document.activeElement;
      const target = tabTarget(items, active, event.shiftKey, { dialog, inside: dialog.contains(active) });
      if (target) { event.preventDefault(); target.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialogRef, onClose]);
}
