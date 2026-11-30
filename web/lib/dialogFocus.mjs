// Keeping the keyboard inside an open dialog: Tab and Shift+Tab wrap at its ends (and pull focus back in
// if it ever sits outside or on the dialog itself), Escape closes, and focus goes back to the opener.

export const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Where Tab or Shift+Tab goes from `active` among the dialog's `items`, or null to let the browser move on
// (focus is on an item in the middle). `inside` says whether `active` is one of the dialog's own elements.
export function tabTarget(items, active, shift, { dialog, inside }) {
  if (!items.length) return dialog || null;
  const first = items[0];
  const last = items[items.length - 1];
  if (!inside || active === dialog) return shift ? last : first;
  if (shift && active === first) return last;
  if (!shift && active === last) return first;
  return null;
}

// Open dialogs, oldest first. Only the last one (the one on top) takes Tab and Escape, so a window opened
// from inside another (the upgrade window over the print sheet) gets the keyboard and the one under it waits.
const openDialogs = [];
export function pushDialog(dialog) { if (dialog && !openDialogs.includes(dialog)) openDialogs.push(dialog); }
export function removeDialog(dialog) { const at = openDialogs.indexOf(dialog); if (at >= 0) openDialogs.splice(at, 1); }
export function hasOpenDialog() { return openDialogs.length > 0; }
export function isTopDialog(dialog) { return Boolean(dialog) && openDialogs[openDialogs.length - 1] === dialog; }

// One key press is handled by one dialog: the first to claim the event keeps it, so a dialog that closes
// during the press can't hand the same Escape to the one beneath it.
const claimed = new WeakSet();
export function claimKey(event) {
  if (claimed.has(event)) return false;
  claimed.add(event);
  return true;
}
