// What a screen reader hears from the toast host (components/ToastHost.js), with no DOM: every line, in order,
// none skipped, the same words twice said twice (F3 review of 78559896, M-1).
//
// Two lanes, one per live region: 'polite' (messages and Undo) and 'alert' (failures). A failure never waits behind
// messages: its lane is its own.
//
// A line stays in its region SAY_HOLD_MS, then the region is emptied for SAY_GAP_MS before the next line, so the next
// one (or the same words again) is a new change. 450ms because a screen reader picks up a live region's change within
// a frame or two of it (VoiceOver, NVDA and JAWS take the text from the change event, then speak it from their own
// queue: a polite line is not cut off when the region is emptied), and 450ms keeps a margin for a busy page. It is not
// held for the time it takes to say: holding 1.5 to 5s a line put an Undo's line 5s behind its action (the review's
// sequence: a failure, a move and a delete within 1.4s). Three lines in a burst are all in their region within 1s.
export const SAY_HOLD_MS = 450;
export const SAY_GAP_MS = 50;

// show(kind, text): put text in that region ('' empties it).
export function createAnnouncer({ show, holdMs = SAY_HOLD_MS, gapMs = SAY_GAP_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const lane = () => ({ queue: [], current: null, timer: null });
  const lanes = { polite: lane(), alert: lane() };
  let paused = false;

  function next(kind) {
    const l = lanes[kind];
    if (paused || l.current || l.timer || !l.queue.length) return;
    l.current = l.queue.shift();
    show(kind, l.current);
    l.timer = setTimer(() => {
      l.current = null;
      show(kind, '');
      l.timer = setTimer(() => { l.timer = null; next(kind); }, gapMs);
    }, holdMs);
  }

  return {
    // A failure goes to 'alert'; anything else to 'polite'.
    add(kind, text) {
      const k = kind === 'alert' ? 'alert' : 'polite';
      if (!text) return;
      lanes[k].queue.push(String(text));
      next(k);
    },
    // Unmounting: stop, and keep the line being said at the front of its lane, so resuming says it again.
    pause() {
      paused = true;
      for (const [kind, l] of Object.entries(lanes)) {
        if (l.timer) clearTimer(l.timer);
        l.timer = null;
        if (l.current) { l.queue.unshift(l.current); l.current = null; show(kind, ''); }
      }
    },
    resume() { paused = false; next('polite'); next('alert'); },
    waiting: kind => lanes[kind].queue.length,
  };
}
