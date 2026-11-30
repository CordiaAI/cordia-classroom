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
