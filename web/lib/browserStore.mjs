// Everything the web app keeps in this browser, in one place (TU4a round 5, Jude: "everything kept in the browser
// that belongs to a student ... is keyed to the signed-in account, cleared on sign-out, and ignored if the account
// changes. Theme and look settings can stay per device.").
//
// Every key is declared here once, by its name (the part before the first ':'), as one of:
//   student  a student's own data or state: cleared on sign-out (lib/api.js clearAuth, also when a token expires
//            or another tab signs out) and whenever the signed-in account is not the one this browser's student data
//            belongs to (ensureOwner: an account switch without a sign-out, a crash, a cleared token);
//   device   how this device looks or behaves (theme, sidebar folded, list or cards, the cursor demo flag): kept;
//   account  kept on this device across sign-outs, but tied to one account: the key names the account
//            (name:<userId>...) and nothing reads it for another account (round 6, Jude: game bests, and unsent
//            lecture recordings, which are never deleted). Never cleared by sign-out, an account switch or ensureOwner;
//   auth     the sign-in itself and what must survive it (the token, the return path across Google's redirect, the
//            under-13 block): lib/api.js owns these.
// Writes go through storeSet / studentSet / deviceSet, which refuse a key that is not declared; web/tests/
// browser-store.test.mjs fails on any raw setItem (or indexedDB.open) in web/ outside this file and the files listed
// in RAW_WRITERS, so a new key cannot be added without choosing student or device.
// In-memory stores that hold a student's data (chat lists, caches, the progress copy) register a reset with
// onStudentReset; it runs on the same events.

export const STORE_KEYS = [
  // ---- student: chats, drafts, scope, the Tutor and the cursor ----
  { name: 'cordiaTutorKept', area: 'session', kind: 'student', what: 'The chat (and unsent draft) Cordia\'s cursor closed on a phone, to reopen on /tutor: { user, at, draft }, 1 hour at most' },
  { name: 'cordiaChatAssignment', area: 'session', kind: 'student', what: 'The assignment the open chat page is about, so a reload keeps it: { user, chat, key, title }; lib/chatAssignment.mjs writes it' },
  { name: 'cordiaTutorKeep', area: 'session', kind: 'student', what: 'Old name of cordiaTutorKept (before round 5): removed' },
  { name: 'cordiaTutorDraft', area: 'session', kind: 'student', what: 'Old unsent-draft key (before round 5): removed' },
  { name: 'cordiaTutorQueue', area: 'session', kind: 'student', what: 'Messages the student sent while the Tutor was still answering, waiting to go out, and any that did not send, kept per account (each with the chat it was sent in, when known) so a reload does not lose them: cordiaTutorQueue:<user> (H2b); lib/tutorQueue.mjs via lib/useTutorChat.js writes it, sign-out clears it' },
  { name: 'cordiaCrisisTurns', area: 'session', kind: 'student', what: 'Crisis replies the server could not save, kept in the chat they were written in: cordiaCrisisTurns:<user>:<chat> (C2); lib/tutorCrisis.mjs writes it' },
  { name: 'cordiaTutorOpen', area: 'local', kind: 'student', what: 'Whether the Tutor drawer was open (panel state)' },
  { name: 'cordiaTutorMode', area: 'local', kind: 'student', what: 'The Tutor mode chosen (Explain, Practice, ...)' },
  { name: 'cordiaTutorVoice', area: 'local', kind: 'student', what: 'The Tutor voice chosen' },
  { name: 'cordiaCrisisCard', area: 'session', kind: 'student', what: 'When a 988 reply started waiting on the card that follows the student, so a reload keeps it for 10 minutes: cordiaCrisisCard:<user>. A time only, none of their words; lib/crisisCard.mjs writes it' },
  { name: 'cordiaPage', area: 'session', kind: 'student', what: 'Page data cache per account (classes, guides, chats lists): cordiaPage:<user>:<page>' },
  { name: 'cordiaProgress', area: 'local', kind: 'student', what: 'The account\'s progress copy (walkthroughs, used features, cursor settings, first-run flag); the server restores it' },
  { name: 'cordiaAvatar', area: 'local', kind: 'student', what: 'The signed link to the account\'s own profile photo, per account: cordiaAvatar:<user> { p: path, u: link, e: expiry ms } (lib/useAvatar.js)' },
  { name: 'cordiaAccount', area: 'local', kind: 'student', what: 'The account\'s creation time, per account' },
  { name: 'cordiaShell', area: 'local', kind: 'student', what: 'The new shell answer for this account { user, on }' },
  { name: 'cordiaLastGuide', area: 'local', kind: 'student', what: 'The last guide opened (id, title, page): Continue and the Tutor\'s default scope' },
  { name: 'cordiaRetainMisses', area: 'local', kind: 'student', what: 'Missed questions per guide; the server restores it' },
  { name: 'cordiaAiLimitClosed', area: 'local', kind: 'student', what: 'Which AI limit notice was closed (mode, month and plan), so it stays closed (components/AiBudgetNotice.js)' },
  { name: 'cordiaAppSetupHidden', area: 'local', kind: 'student', what: 'App setup card hidden' },
  { name: 'guideVisuals', area: 'local', kind: 'student', what: 'Pictures added to a guide outline, not yet saved' },
  { name: 'guideVisualSizes', area: 'local', kind: 'student', what: 'Picture sizes in a guide outline' },
  { name: 'cordiaLearn', area: 'local', kind: 'student', what: 'Learn progress on a guide (the account copy is the server\'s)' },
  { name: 'cordiaResume', area: 'local', kind: 'student', what: 'Where a study tool was left on a guide (24 hours)' },
  { name: 'practiceDrawings', area: 'local', kind: 'student', what: 'Practice: drawings on a guide\'s problems' },
  { name: 'cordiaNavTrail', area: 'session', kind: 'student', what: 'Which page came before each page in this tab, so the app\'s Back buttons step back instead of looping (FB2-1, lib/navBack.mjs)' },
  { name: 'practiceHandoff', area: 'session', kind: 'student', what: 'Practice: a set handed from Library' },
  { name: 'retainTypes', area: 'local', kind: 'student', what: 'Quiz: question types chosen' },
  { name: 'autostudy_manual_draft', area: 'local', kind: 'student', what: 'Write cards: an unsaved set (title and cards)' },
  { name: 'autostudy_text_draft', area: 'local', kind: 'student', what: 'Create: pasted source text' },
  { name: 'cordiaLectureNotesDraft', area: 'local', kind: 'student', what: 'Record lecture: typed notes not yet saved' },
  { name: 'cordiaRecordConsent', area: 'local', kind: 'student', what: 'Record lecture: consent given, per account' },
  { name: 'cordiaSchool', area: 'local', kind: 'student', what: 'The student\'s school name' },
  { name: 'cordiaOpenClasses', area: 'local', kind: 'student', what: 'Sidebar: classes whose chats are open under them' },
  { name: 'cordiaClosedClasses', area: 'local', kind: 'student', what: 'Library: classes folded shut' },
  { name: 'cordiaCanvasCalendarFeed', area: 'local', kind: 'student', what: 'The Canvas calendar feed address, per account' },
  { name: 'cordiaCalendarReminders', area: 'local', kind: 'student', what: 'Due-today reminders on, per account' },
  { name: 'cordiaCalendarNotified', area: 'local', kind: 'student', what: 'A due-today reminder already shown (user, item, day)' },
  { name: 'cordiaCalendarCache', area: 'local', kind: 'student', what: 'The last calendar feed, per account' },
  { name: 'cordiaActivity', area: 'local', kind: 'student', what: 'Study log per account (days studied); the server keeps the record' },
  { name: 'cordiaDuplicatesSeen', area: 'local', kind: 'student', what: 'Duplicate sets already shown, per account' },
  { name: 'cordiaWhatsNew', area: 'local', kind: 'student', what: 'What\'s new items seen, per account' },
  { name: 'cordiaTimeZoneSent', area: 'local', kind: 'student', what: 'The time zone last sent to the account' },
  { name: 'cordiaServerCopies', area: 'local', kind: 'student', what: 'This browser\'s copies were sent to the account once' },
  { name: 'cordiaLearningQueue', area: 'local', kind: 'student', what: 'Learning events not yet sent, per account (a click sign-out sends them first, 2 s at most; then cleared)' },
  { name: 'cordiaLearningViews', area: 'local', kind: 'student', what: 'Cards viewed per guide, per account' },
  { name: 'cordiaVisibilityNoteSeen', area: 'local', kind: 'student', what: 'Library: the sharing note was seen, per account' },
  { name: 'cordiaFirstGuideDismissed', area: 'local', kind: 'student', what: 'Dashboard: the first-guide card dismissed, per account' },
  { name: 'cordiaGotIt', area: 'local', kind: 'student', what: 'Guide: the questions marked Got it, by a hash of the question, per account' },
  { name: 'cordiaNclexSeen', area: 'local', kind: 'student', what: 'Guide: the NCLEX note seen, per account' },
  { name: 'cordiaUsernameAsked', area: 'session', kind: 'student', what: 'The username prompt was shown this session' },
  { name: 'cordiaCanvasReminder', area: 'session', kind: 'student', what: 'The Canvas reminder was shown this session' },
  { name: 'cordiaWhatsNewCard', area: 'session', kind: 'student', what: 'The What\'s new card shown this session' },
  { name: 'cordiaTipShown', area: 'session', kind: 'student', what: 'The tip shown this session' },
  { name: 'cordiaRecordingsAsked', area: 'session', kind: 'student', what: 'The unsent-recordings prompt was answered this sign-in (Later asks again at the next sign-in)' },
  // ---- account: kept on this device, tied to one account (key names it), never shown to another ----
  { name: 'cordiaMatchBest', area: 'local', kind: 'account', what: 'Match race best per guide, per account (kept across sign-out; Jude round 6)' },
  { name: 'blocksBest', area: 'local', kind: 'account', what: 'Block game best score, per account (kept across sign-out; Jude round 6)' },
  // ---- device: how this device looks and behaves ----
  { name: 'cordiaCrisisSignedOut', area: 'session', kind: 'device', what: 'When the sign-in ended under a crisis message, so the sign-in page shows the 988 reply for 10 minutes. A time only, no words and no account; lib/crisisSignOut.mjs writes it, signing in clears it' },
  { name: 'theme', area: 'local', kind: 'device', what: 'Light or dark (old key, still written)' },
  { name: 'cordiaLook', area: 'local', kind: 'device', what: 'Make it yours look cache (lib/theme.js clears it on sign-out, as before)' },
  { name: 'cordiaSide', area: 'local', kind: 'device', what: 'Sidebar folded or open' },
  { name: 'cordiaTutorWidth', area: 'local', kind: 'device', what: 'The Tutor drawer\'s width' },
  { name: 'cordiaPaneWidth', area: 'local', kind: 'device', what: 'The tool pane\'s width' },
  { name: 'cordiaLibraryView', area: 'local', kind: 'device', what: 'Library as a list or cards' },
  { name: 'cordiaCalendarView', area: 'local', kind: 'device', what: 'Calendar view (month, week, ...)' },
  { name: 'cordiaCalendarShowDone', area: 'local', kind: 'device', what: 'Calendar: show finished deadlines and study time' },
  { name: 'cordiaShuffle', area: 'local', kind: 'device', what: 'Flashcards shuffle on or off' },
  { name: 'cordiaLearnAskSure', area: 'local', kind: 'device', what: 'Learn: ask "how sure" on or off' },
  { name: 'cordiaLearnTypes', area: 'local', kind: 'device', what: 'Learn: question formats chosen' },
  { name: 'cordiaLearnRecallNote', area: 'local', kind: 'device', what: 'Learn: the recall note was seen' },
  { name: 'cordiaCursorDemo', area: 'session', kind: 'device', what: '?cursor=demo for this tab' },
  { name: 'cordiaCursorTest', area: 'session', kind: 'device', what: '?cursor=test for this tab (tests only)' },
  { name: 'cordiaCursorSeen', area: 'local', kind: 'device', what: 'The cursor\'s first-run line was shown here: short hashes of account ids, never an id (the fallback while the account cannot be written)' },
  { name: 'cordiaFirstTouch', area: 'local', kind: 'device', what: 'Signed-out first landing (attribution), sent once with sign-up' },
  { name: 'cordiaStoreVersion', area: 'local', kind: 'device', what: 'Round 6: this browser\'s data was sorted once (untagged game bests went to the first account to sign in)' },
  // ---- auth: the sign-in, and what must outlive it ----
  { name: 'authToken', area: 'local', kind: 'auth', what: 'Access token' },
  { name: 'refreshToken', area: 'local', kind: 'auth', what: 'Refresh token' },
  { name: 'userId', area: 'local', kind: 'auth', what: 'Signed-in account id' },
  { name: 'userEmail', area: 'local', kind: 'auth', what: 'Signed-in email' },
  { name: 'userName', area: 'local', kind: 'auth', what: 'Signed-in name' },
  { name: 'cordiaDataOwner', area: 'both', kind: 'auth', what: 'Which account this browser\'s student data belongs to (ensureOwner)' },
  { name: 'cordiaReturnTo', area: 'session', kind: 'auth', what: 'Where to go after signing in (survives Google\'s redirect)' },
  { name: 'cordiaSharedReturn', area: 'both', kind: 'auth', what: 'The shared guide or classroom invite a signed-out visitor opened, to come back to once after signing in: { path, until, who }, who short hashes of the account id and email once known. Good for 24 hours in the tab; for 1 hour in the browser, only when an email was sent, then deleted on the next signed-out page. Gone at sign-out; lib/returnTo.mjs' },
  { name: 'cordiaInstructorPending', area: 'session', kind: 'auth', what: 'Instructor sign-up in progress (school, email) before the account exists' },
  { name: 'cordiaAgeBlock', area: 'local', kind: 'auth', what: 'Under 13: this browser stays blocked' },
  { name: 'cordiaPendingAge', area: 'local', kind: 'auth', what: 'Birth month and year typed before the account exists, sent once' },
  // ---- IndexedDB ----
  { name: 'cordia-lectures', area: 'idb', kind: 'account', what: 'Recorded lecture chunks not yet uploaded, and the words and typed notes of a recording not yet saved as a lecture, each with its owner account. Never deleted by sign-out (Jude round 6); only the owner is asked about them or uploads them (lib/lectureResume.js). Deleted with the account; its id stays, so a recorder still closing can save nothing more' },
];

// Files that write with a storage object handed to them (pure modules the tests drive with a fake storage). Their
// keys are declared above; nothing else may call setItem or indexedDB.open directly.
export const RAW_WRITERS = {
  'lib/attribution.mjs': ['cordiaFirstTouch'],
  'lib/newShell.mjs': ['cordiaShell'],
  'lib/lectureUploads.js': ['cordia-lectures'],
  'lib/tutorCrisis.mjs': ['cordiaCrisisTurns'],
  // The Chrome extension's content script (no imports there): it renews the same account's token in place.
  '../extension/asai-bridge.js': ['authToken', 'refreshToken'],
};

const BY_NAME = new Map(STORE_KEYS.map(entry => [entry.name, entry]));
export const keyName = key => String(key || '').split(':')[0];
export const declaration = key => BY_NAME.get(keyName(key)) || null;
export const isStudentKey = key => declaration(key)?.kind === 'student';
// An account key names its account: name:<userId>[:...]. One without an account is refused.
const namesAccount = key => String(key || '').split(':').length > 1 && Boolean(String(key).split(':')[1]);

// The global storage objects (the browser's, or a test's stand-ins).
const areaOf = area => {
  try { return (area === 'session' ? globalThis.sessionStorage : globalThis.localStorage) || null; } catch { return null; }
};

function write(area, key, value, kinds) {
  const entry = declaration(key);
  if (!entry || !kinds.includes(entry.kind)) {
    // Refused: declare the key in STORE_KEYS (student or device) first.
    if (typeof console !== 'undefined') console.error('[browserStore] undeclared or wrong-kind key refused:', key);
    return false;
  }
  if (entry.kind === 'account' && !namesAccount(key)) {
    if (typeof console !== 'undefined') console.error('[browserStore] an account key must name its account:', key);
    return false;
  }
  const store = areaOf(area);
  if (!store) return false;
  try { store.setItem(key, String(value)); return true; } catch { return false; }
}

export const studentSet = (area, key, value) => write(area, key, value, ['student']);
export const deviceSet = (area, key, value) => write(area, key, value, ['device']);
export const authSet = (area, key, value) => write(area, key, value, ['auth']);
export const accountSet = (area, key, value) => write(area, key, value, ['account']);
// lib/userStore.js writeUserValue: a per-account value, student data or kept-per-account as declared.
export const userSet = (area, key, value) => write(area, key, value, ['student', 'account']);
export const storeSet = (area, key, value) => write(area, key, value, ['student', 'device', 'auth', 'account']);
export function storeGet(area, key) {
  const store = areaOf(area);
  try { return store ? store.getItem(key) : null; } catch { return null; }
}
export const deviceGet = storeGet;
export function storeRemove(area, key) {
  const store = areaOf(area);
  try { store?.removeItem(key); } catch { /* blocked */ }
}

// ---- In-memory stores ----
const resets = new Set();
export function onStudentReset(reset) {
  resets.add(reset);
  return () => resets.delete(reset);
}
export function resetStudentMemory() {
  resets.forEach(reset => { try { reset(); } catch { /* one store failing must not keep the others */ } });
}

// Every student key in both storage areas (any account), then every in-memory store. The keys are collected first
// and removed after: a browser may reorder its keys when one is removed (Chromium does, for sessionStorage), so
// removing while walking by index can skip a key (re-review 5, M-3).
export function clearStudentData({ areas = ['local', 'session'], keep = () => false } = {}) {
  for (const area of areas) {
    const store = areaOf(area);
    if (!store) continue;
    try {
      const doomed = [];
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key && isStudentKey(key) && !keep(key)) doomed.push(key);
      }
      doomed.forEach(key => { try { store.removeItem(key); } catch { /* blocked */ } });
      // Anything a reorder hid from the walk: walk again until nothing of a student's is left (bounded).
      for (let pass = 0; pass < 3; pass += 1) {
        const left = [];
        for (let i = 0; i < store.length; i += 1) {
          const key = store.key(i);
          if (key && isStudentKey(key) && !keep(key)) left.push(key);
        }
        if (!left.length) break;
        left.forEach(key => { try { store.removeItem(key); } catch { /* blocked */ } });
      }
    } catch { /* blocked */ }
  }
  resetStudentMemory();
}

// Round 6 (Jude): the first sign-in after this deploy keeps the game bests and tags any best saved without an
// account (name with no :<id>) to the account signing in. Runs once per browser (cordiaStoreVersion).
const STORE_VERSION = '6';
function sortOnce(userId) {
  const store = areaOf('local');
  if (!store || storeGet('local', 'cordiaStoreVersion') === STORE_VERSION) return;
  try {
    const untagged = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && declaration(key)?.kind === 'account' && !namesAccount(key)) untagged.push(key);
    }
    for (const key of untagged) {
      const value = store.getItem(key);
      const tagged = `${key}:${userId}`;
      if (value !== null && store.getItem(tagged) === null) accountSet('local', tagged, value);
      store.removeItem(key);
    }
  } catch { /* blocked */ }
  deviceSet('local', 'cordiaStoreVersion', STORE_VERSION);
}

// The student data in this browser belongs to `userId`, or it goes. Run before anything reads it: at load (lib/api.js),
// on every sign-in (lib/api.js setToken). With no owner recorded (data written before round 5, or a browser after a
// sign-out), only keys that name this account (name:<userId>...) are kept; everything else of a student's goes.
const OWNER = 'cordiaDataOwner';
export function ensureOwner(userId) {
  if (!userId || !areaOf('local')) return false;
  sortOnce(userId);
  let cleared = false;
  for (const area of ['local', 'session']) {
    const owner = storeGet(area, OWNER);
    if (owner && owner !== userId) {
      clearStudentData({ areas: area === 'local' ? ['local', 'session'] : ['session'] });
      cleared = true;
    } else if (!owner) {
      const mine = key => key.split(':').slice(1).includes(String(userId));
      clearStudentData({ areas: [area], keep: area === 'local' ? mine : () => false });
    }
    authSet(area, OWNER, userId);
  }
  return cleared;
}
export function dropOwner() {
  storeRemove('local', OWNER);
  storeRemove('session', OWNER);
}
