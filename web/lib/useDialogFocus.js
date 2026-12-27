import { useEffect, useRef, useState } from 'react';
import { FOCUSABLE, claimKey, isTopDialog, pushDialog, removeDialog, returnTarget, tabTarget, topDialog, whenNoDialog } from './dialogFocus.mjs';

const homeOf = dialog => dialog.querySelector('[data-dialog-start]') || dialog;

// For a dialog marked aria-modal: focus moves into it on open (to the element marked data-dialog-start, the
// title with tabIndex={-1}, so it is read first and shows no ring; else to the dialog itself, which needs
// tabIndex={-1}; the dialog may move it on to a button), Tab and Shift+Tab stay inside it, Escape closes it,
// and when it closes focus returns to what opened it (if that is still on the page). With two dialogs open,
// only the topmost one acts. `active` is for a dialog that stays mounted while closed: pass whether it is open.
// Options: `alsoRef`, an element outside the dialog whose controls Tab also visits (Make it yours' Undo toast);
// `returnFocus: false` for a dialog that puts focus back itself (Make it yours knows its opener better);
// `ownEscape`, a selector for controls inside that use Escape themselves (a title being edited): it goes to them.
// Outside clicks: a dialog closes on a click on its own backdrop only while isTopDialog(dialog) (lib/dialogFocus.mjs).
export default function useDialogFocus(dialogRef, onClose, active = true, { alsoRef = null, returnFocus = true, ownEscape = '' } = {}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!active || !dialog) return undefined;
    const opener = document.activeElement;
    pushDialog(dialog);
    const home = () => homeOf(dialog);
    if (!dialog.contains(document.activeElement)) home().focus({ preventScroll: true });

    // Heard first (window, capture phase), and Escape and Tab stop here: the topmost stacked dialog owns them, so no
    // listener of a dialog beneath it (stacked or not: a guide's sheet, Search, a settings form) also closes or
    // pulls focus back on the same press. Every other key goes on as usual.
    const onKey = event => {
      if (ownEscape && event.key === 'Escape' && isTopDialog(dialog) && document.activeElement?.closest(ownEscape)) return;
      if (!isTopDialog(dialog) || (event.key !== 'Escape' && event.key !== 'Tab')) return;
      event.stopPropagation();
      if (event.key === 'Escape') {
        if (!event.isComposing && claimKey(event)) closeRef.current();
        return;
      }
      const also = alsoRef?.current ? [...alsoRef.current.querySelectorAll(FOCUSABLE)] : [];
      const items = [...dialog.querySelectorAll(FOCUSABLE), ...also].filter(item => item.getClientRects().length > 0);
      const current = document.activeElement;
      // Focus resting on the title counts as the start of the dialog, like focus on the dialog itself.
      const at = current === home() ? dialog : current;
      const inside = dialog.contains(current) || also.includes(current);
      const target = tabTarget(items, at, event.shiftKey, { dialog, inside });
      if (target) { event.preventDefault(); (target === dialog ? home() : target).focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      removeDialog(dialog);
      // Back to the dialog beneath if one is still open (to the control that opened this one when it is in there),
      // else to the opener.
      const beneath = topDialog();
      if (!returnFocus && !beneath) return;
      const target = returnTarget(opener instanceof HTMLElement ? opener : null, beneath, homeOf);
      if (target) target.focus({ preventScroll: true });
    };
  }, [dialogRef, active, alsoRef, returnFocus, ownEscape]);
}

// For a form that asks something unprompted (UsernameClaim, AgeGate): `wanted` says it has something to ask; it shows
// only when no stacked dialog is open, as soon as the last one closes (no polling), and then stays until `wanted`
// goes false. Returns whether to show it now.
export function useWhenNoDialog(wanted) {
  const [clear, setClear] = useState(false);
  useEffect(() => {
    if (!wanted) { setClear(false); return undefined; }
    return whenNoDialog(() => setClear(true));
  }, [wanted]);
  return Boolean(wanted) && clear;
}
