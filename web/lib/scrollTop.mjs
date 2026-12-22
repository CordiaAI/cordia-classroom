// Brings a screen's top (its header and round bar) back into view: on opening, and on each new
// question, so a card that grew (Ask why, a memory trick) doesn't leave the next one scrolled past
// its header. Instant under reduced motion.
export function scrollToTop(node, reduced = false) {
  if (!node || typeof node.scrollIntoView !== 'function') return false;
  node.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
  return true;
}
