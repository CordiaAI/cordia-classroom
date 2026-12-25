// Menus grow out of the button that opened them (styles/controls-motion.css, menu-grow). This is where the button's
// middle is, measured from the menu's own top left corner: the point the menu scales from.
export function growOrigin(button, { left, top }) {
  const box = button.getBoundingClientRect();
  return `${Math.round(box.left + box.width / 2 - left)}px ${Math.round(box.top + box.height / 2 - top)}px`;
}
