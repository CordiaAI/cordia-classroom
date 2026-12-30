// A guide's tools lie over the end of the page on a phone (.guide-dock): something that has just come in and must be read or
// tapped, a 988 reply or a failed check's line to call 988, scrolls clear of them (scroll-margin in styles/phone.css).
// Also a ref callback: it then runs once, when the element comes in.
export function clearOfBar(node) {
  if (node && document.querySelector('.guide-dock')) node.scrollIntoView({ block: 'nearest' });
}
