// Whether the student's last input was a key, not a mouse, pen or finger. The app shell loads this (components/Sidebar.js),
// so a page that opens can ask how it was opened, even when the link that opened it is already gone.
let keyboard = false;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => { keyboard = true; }, true);
  window.addEventListener('pointerdown', () => { keyboard = false; }, true);
}
export const lastInputWasKey = () => keyboard;
