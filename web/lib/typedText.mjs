// How much of a streamed answer to show on the next animation frame, so text that arrives in bursts reads as typed.
// It catches up faster the further behind it is (an eighth of the gap a frame, at least 2 characters), so it never
// trails the model by more than a few frames. A shorter target (the model turned to a tool) starts over.
export function nextShown(shown, target) {
  if (shown >= target) return target;
  return Math.min(target, shown + Math.max(2, Math.ceil((target - shown) / 8)));
}
