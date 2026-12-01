// One flashcard round's bookkeeping (components/FlashcardViewer.js): { queue, known, missed } with
// queue and known as card indexes and missed a Set. Again marks the card missed and sends it to the
// back of the queue; Got it marks it known and takes it off. The round ends when the queue is empty,
// so every card ends up known, and a card missed on the way stays in missed as well: the spaced
// review sends it back to the first box (lib/spacedReview.mjs applyResults).
export function gotItStep({ queue, known, missed }) {
  return { queue: queue.slice(1), known: [...known, queue[0]], missed };
}

export function againStep({ queue, known, missed }) {
  return { queue: [...queue.slice(1), queue[0]], known, missed: new Set([...missed, queue[0]]) };
}

// What onFinish gets: every card known this round, and every card missed at least once in it.
export function roundResults({ known, missed }) {
  return { known: [...known], missed: [...missed] };
}

// A round part-way through, kept in this browser (lib/resume.js) so a refresh or the chat pane's "Open full
// screen" carries on at the same card with the same tallies. `deck` names the cards it was for: a round
// saved for other cards (the set was edited, or reordered) is not picked up.
export function deckPrint(cards) {
  const text = (cards || []).map(card => `${card?.front || ''}\u0000${card?.back || ''}`).join('\u0001');
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0;
  return `${(cards || []).length}:${(hash >>> 0).toString(36)}`;
}

export function roundToSave({ queue, known, missed }, cards) {
  return { deck: deckPrint(cards), queue: [...queue], known: [...known], missed: [...missed] };
}

// The saved round for these cards, as { queue, known, missed } (missed a Set), or null when there is none,
// it was for other cards, or it doesn't add up (each card once, in the queue or known, never both).
export function savedRound(saved, cards) {
  const total = (cards || []).length;
  if (!saved || saved.deck !== deckPrint(cards) || !Array.isArray(saved.queue) || !Array.isArray(saved.known) || !Array.isArray(saved.missed)) return null;
  const valid = index => Number.isInteger(index) && index >= 0 && index < total;
  const all = [...saved.queue, ...saved.known];
  if (!saved.queue.length || all.length !== total || !all.every(valid) || new Set(all).size !== total || !saved.missed.every(valid)) return null;
  return { queue: [...saved.queue], known: [...saved.known], missed: new Set(saved.missed) };
}
