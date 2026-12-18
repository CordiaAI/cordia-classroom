// Did a 3D frame actually draw? A WebGL canvas can be created, sized and "rendered" while the
// GPU paints nothing (a lost or broken context, a blocked driver), which showed students a card
// of floating labels over an empty frame. The scene's canvas is transparent where nothing is
// drawn, so after a render we read its pixels back and count the ones with any coverage.

// Share (0-1) of pixels with visible coverage in an RGBA byte buffer. Samples every `step`-th
// pixel so a large frame stays cheap.
export function paintedShare(pixels, step = 4) {
  if (!pixels || pixels.length < 4) return 0;
  const stride = 4 * Math.max(1, step | 0);
  let seen = 0;
  let painted = 0;
  for (let i = 3; i < pixels.length; i += stride) {
    seen += 1;
    if (pixels[i] > 8) painted += 1;
  }
  return seen ? painted / seen : 0;
}

// The least coverage that counts as a drawn model: a framed model fills far more than this, so
// only a blank (or nearly blank) frame falls under it.
export const MIN_PAINTED = 0.002;

// Frames after the model is full size at which the check runs; after the last miss the frame
// is called blank. Spaced out so a slow first shader compile gets a fair chance.
export const CHECK_FRAMES = [2, 20, 60];

// A context the browser keeps taking away (more than this many times in LOSS_WINDOW_MS) is not
// rebuilt again: the frame says plainly that 3D can't be drawn here.
export const MAX_LOSSES = 2;
export const LOSS_WINDOW_MS = 20000;

// What to do after a check: 'drawn' (show the labels), 'wait' (check again later) or 'blank'.
export function drawVerdict({ share, attempt }) {
  if (share >= MIN_PAINTED) return 'drawn';
  return attempt >= CHECK_FRAMES.length - 1 ? 'blank' : 'wait';
}

// Whether a context loss at `now` is one too many, given earlier loss times. Returns the kept
// loss times and the answer.
export function tooManyLosses(losses, now) {
  const recent = losses.filter(at => now - at < LOSS_WINDOW_MS).concat(now);
  return { losses: recent, giveUp: recent.length > MAX_LOSSES };
}
