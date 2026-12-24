import { clearAuth, getUserId } from './api';
import { flushLearningEvents } from './learningEvents';
import { countUnsent, uploadUnsent } from './lectureResume';
import { flushProgress } from './progress';
import { endNewSheet, stopRecording } from './newSheet';

// A sign-out the student clicked (the account menus, Settings). TU4a round 6, Jude:
//  1. "Unsent learning events: at sign-out, try to send them first (2-second timeout), then clear."
//  2. Unsent lecture recordings: "At sign-out, if any are unsent, ask: 'You have 1 recording that hasn't uploaded.
//     Upload now / Keep it for next time I sign in'." Kept ones stay tied to this account (never deleted).
//  3. Then clearAuth (lib/api.js): everything of the student's goes, every in-memory store resets.
// An expired token and another tab's sign-out go straight to clearAuth: no token to send with, so the events are
// dropped and recordings are kept silently, tied to the account.
export const ASK_EVENT = 'cordia:ask-unsent-recordings';

// components/RecordingsPrompt.js answers: 'upload' or 'keep'. Nothing mounted to ask: keep (never lose a recording).
function ask(count) {
  return new Promise(resolve => {
    let answered = false;
    const answer = choice => { if (!answered) { answered = true; resolve(choice); } };
    window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: { count, answer, upload: () => stopRecording().then(() => uploadUnsent(getUserId(), { includeLive: true })) } }));
    setTimeout(() => { if (!window.__cordiaRecordingsPromptMounted) answer('keep'); }, 0);
  });
}

let running = null;
export function signOut() {
  if (running) return running;
  running = (async () => {
    const owner = getUserId();
    await Promise.allSettled([flushLearningEvents(2000), flushProgress(2000)]); // sent or not, sign-out goes on
    let count = 0;
    try { count = owner ? await countUnsent(owner, { includeLive: true }) : 0; } catch { count = 0; }
    if (count > 0) await ask(count);
    endNewSheet();
    clearAuth();
  })().finally(() => { running = null; });
  return running;
}
