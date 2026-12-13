// Cordia's cursor's first-run line ("That's me. Press Esc anytime to stop me."): once per account, ever (TU4a round 5).
//
// Why it repeated: the line stayed in the cursor's snapshot after its walk, and the chat showed it under whatever reply
// came last (components/TutorMessages.js now ties it to its own reply), and the account's "seen" flag was read from a
// progress copy that might not have loaded yet, or still held the previous account's (lib/progress.js now resets it on
// sign-out and reloads it on sign-in; this waits for the account's own answer).
//
// The flag lives on the account: "agent-cursor" in progress `used`, saved in the account's user metadata ("cordia")
// with the Tutor and cursor settings. It is read before the line can show and written the first time it shows. When
// the account cannot be written (the save fails), a device flag (a short hash of the account id, never the id) keeps
// it to once per device. When the account has not answered within `wait`, the line is not shown this time: a later
// walk shows it, so it is never shown twice.
//
// deps: {
//   userId() -> string              the signed-in account now
//   seenOnDevice(id) -> bool, markSeenOnDevice(id)
//   load()                          start reading the account (lib/progress.js loadProgress)
//   read() -> bool                  the account has answered (progressRead)
//   used() -> string[]              the account's used features (getProgress().used)
//   markUsed()                      write the flag to the account (markUsed('agent-cursor'))
//   sleep(ms) -> Promise, now() -> ms
//   stopped() -> bool               optional: the student stopped the walk meanwhile (then the line is not spent)
// }
export const FIRST_RUN_FEATURE = 'agent-cursor';

export async function firstRunDue(deps, { wait = 1500 } = {}) {
  const id = deps.userId();
  if (!id || deps.seenOnDevice(id)) return false;
  deps.load();
  const until = deps.now() + wait;
  while (!deps.read() && deps.now() < until) await deps.sleep(50);
  if (!deps.read() || deps.userId() !== id) return false;
  if ((deps.used() || []).includes(FIRST_RUN_FEATURE)) { deps.markSeenOnDevice(id); return false; }
  // A stop during the wait (agentCursor's pre-walk): nothing shows, so the line is not spent (re-review 5, ITEM 3 edge).
  if (deps.stopped?.()) return false;
  deps.markUsed();
  deps.markSeenOnDevice(id);
  return true;
}

// The device flag's value for an account: a short FNV-1a hash, so no account id is kept on the device.
export function idHash(id) {
  let h = 2166136261;
  for (const ch of String(id)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
