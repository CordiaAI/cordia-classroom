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
// Told whenever a dialog joins or leaves the stack (a form that waits for the stack to clear: UsernameClaim, AgeGate).
const watchers = new Set();
export function watchDialogs(fn) { watchers.add(fn); return () => watchers.delete(fn); }
const changed = () => { for (const fn of [...watchers]) fn(); };
export function pushDialog(dialog) { if (dialog && !openDialogs.includes(dialog)) { openDialogs.push(dialog); changed(); } }
export function removeDialog(dialog) { const at = openDialogs.indexOf(dialog); if (at >= 0) { openDialogs.splice(at, 1); changed(); } }
export function hasOpenDialog() { return openDialogs.length > 0; }
export function isTopDialog(dialog) { return Boolean(dialog) && openDialogs[openDialogs.length - 1] === dialog; }
export function topDialog() { return openDialogs[openDialogs.length - 1] || null; }

// Where focus goes when a dialog closes: back to what opened it, unless another dialog is still open and the
// opener isn't inside it (a limit hit while focus sat on a button that went away): then the dialog beneath gets it.
// Returns the element to focus, or null.
export function returnTarget(opener, beneath, home) {
  const usable = opener && opener.isConnected !== false && typeof opener.focus === 'function';
  if (!beneath) return usable ? opener : null;
  if (usable && beneath.contains(opener)) return opener;
  return home(beneath);
}

// One key press is handled by one dialog: the first to claim the event keeps it, so a dialog that closes
// during the press can't hand the same Escape to the one beneath it.
const claimed = new WeakSet();
export function claimKey(event) {
  if (claimed.has(event)) return false;
  claimed.add(event);
  return true;
}

// A form that should not open over another dialog (UsernameClaim, AgeGate): it shows once it is wanted and no stacked
// dialog is open, and once shown it stays (it joins the stack itself). Calls onShow(true) at most once per wait,
// at once if the stack is already clear, else when the last stacked dialog leaves. Returns a cancel function.
export function whenNoDialog(onShow) {
  if (!hasOpenDialog()) { onShow(true); return () => {}; }
  const stop = watchDialogs(() => { if (!hasOpenDialog()) { stop(); onShow(true); } });
  return stop;
}
