// "Make visuals" on a card set: which cards get one (front still has no picture and says enough to draw from), and
// how many this run draws: never more than the visuals left this month, and at most MAX_PER_RUN at a time so one
// press can't spend a whole month on a big set. Pure, for components/CardVisualsBulk.js and its tests.
export const MAX_PER_RUN = 20;

// Only whole cards (a half-written row isn't saved), and one drawing per term: a second card with the same front
// would pay for the same picture again.
export function cardsToDraw(pairs) {
  const out = [];
  const list = Array.isArray(pairs) ? pairs : [];
  // Fronts that already have a picture count as drawn.
  const seen = new Set(list.filter(pair => pair?.frontImage).map(pair => String(pair.term || '').trim().toLowerCase()));
  list.forEach((pair, index) => {
    const term = String(pair?.term || '').trim();
    const other = String(pair?.definition || '').trim();
    const key = term.toLowerCase();
    if (term.length < 3 || !other || pair.frontImage || seen.has(key)) return;
    seen.add(key);
    out.push({ index, term, other });
  });
  return out;
}

// Whether a drawing for this job still has a card to go on (same term, front still empty).
export function hasPlace(pairs, { index, term }) {
  const list = Array.isArray(pairs) ? pairs : [];
  const fits = pair => pair && String(pair.term || '').trim() === term && !pair.frontImage;
  return fits(list[index]) || list.some(fits);
}

export function runSize(waiting, left, max = MAX_PER_RUN) {
  return Math.max(0, Math.min(waiting, Number.isFinite(left) ? left : 0, max));
}
