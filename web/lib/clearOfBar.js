// A guide's tools lie over the end of the page on a phone (.guide-dock): something that has just come in and must be read or
// tapped, a 988 reply or a failed check's line to call 988, scrolls clear of them (scroll-margin in styles/phone.css).
// Also a ref callback: it then runs once, when the element comes in.
export function clearOfBar(node) {
  if (node && document.querySelector('.guide-dock')) node.scrollIntoView({ block: 'nearest' });
}

// The line to call 988 on an answer nobody could check: also on a computer, where it can come in below the window.
export function showLine(node) {
  node?.scrollIntoView({ block: 'nearest' });
}
