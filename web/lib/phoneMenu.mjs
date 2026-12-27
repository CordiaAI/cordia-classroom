// Whether the phone menu (components/PhoneMenu.js) is open. Kept outside React because its button is in two places:
// the top bar, and a chat's own header.
let open = false;
const watchers = new Set();
function set(next) {
  if (open === next) return;
  open = next;
  for (const fn of [...watchers]) fn();
}

export const phoneMenuOpen = () => open;
export const openPhoneMenu = () => set(true);
export const closePhoneMenu = () => set(false);
export function watchPhoneMenu(fn) { watchers.add(fn); return () => watchers.delete(fn); }
