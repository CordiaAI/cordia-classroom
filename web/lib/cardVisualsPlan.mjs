// "Make visuals" on a card set: which cards get one (front still has no picture and says enough to draw from), and
// how many this run draws: never more than the visuals left this month, and at most MAX_PER_RUN at a time so one
// press can't spend a whole month on a big set. Pure, for components/CardVisualsBulk.js and its tests.
export const MAX_PER_RUN = 20;

export function cardsToDraw(pairs) {
  const out = [];
  (Array.isArray(pairs) ? pairs : []).forEach((pair, index) => {
    const term = String(pair?.term || '').trim();
    if (term.length >= 3 && !pair.frontImage) out.push({ index, term, other: String(pair.definition || '').trim() });
  });
  return out;
}

export function runSize(waiting, left, max = MAX_PER_RUN) {
  return Math.max(0, Math.min(waiting, Number.isFinite(left) ? left : 0, max));
}
