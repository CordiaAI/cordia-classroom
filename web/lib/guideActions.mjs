// Moving a guide to another class and deleting one (feedback F3). The rules, with no browser in them so
// they can be tested: lib/guideActions.js wires them to the backend and to the pages.
//
// What went wrong before: a move or a delete that failed (offline, a slow first answer, an expired
// session, a class deleted in another tab) came back as nothing, and the page said nothing; a delete
// that did go through left the row in the page's list, so it came back when the Undo toast ended.
// Now every request is judged by its HTTP status and its body, and the answer is either done, or a
// plain sentence for the student.

// Every failure names what did not happen and why, so the student knows whether to try again.
export const SUBJECTS = {
  move: "That guide wasn't moved",
  delete: "That guide wasn't deleted",
  deleteNote: "That note wasn't deleted",
  deleteClass: "That class wasn't deleted",
  undoMove: "That move wasn't undone",
};
export const CAUSES = {
  offline: "Classroom couldn't be reached.",
  slow: 'Classroom took too long to answer.',
  server: 'Classroom ran into a problem.',
};

// What the student does next when a delete went only part of the way. A note that is left is a row in Library,
// so it can be deleted there. A shared class that is left has no control of its own anywhere in the app (the
// class's page was its only door and that page is gone), so the notice says where it still shows.
export const NEXT_STEP = {
  note: 'Delete the note from Library to finish.',
  class: 'It still shows under Classes in Library.',
};

const done = status => status >= 200 && status < 300;

// A server sentence made fit to follow a colon: one sentence, ending in a full stop, no exclamation.
const sentence = text => { const plain = String(text).trim().replace(/!+$/, ''); return /[.?]$/.test(plain) ? plain : `${plain}.`; };

// Why a request did not go through, as a sentence, or '' when nothing is known. The server's own words
// are used only for a 4xx (its detail is written for the student, lib/api.js); a 5xx says so plainly
// instead of showing whatever the server happened to print.
export function causeOf(data) {
  if (data?.failed === 'timeout') return CAUSES.slow;
  if (data?.failed === 'network') return CAUSES.offline;
  const status = Number(data?.httpStatus) || 0;
  if (status >= 500) return CAUSES.server;
  const detail = typeof data?.detail === 'string' ? data.detail.trim() : '';
  return status >= 400 && detail ? sentence(detail) : '';
}

// "<what did not happen>: <why> Try again." A 4xx reason is the server's, and retrying will not change it,
// so it ends there. `data` is { failed } or an answer with its httpStatus (or null when signed out).
export function failureMessage(data, subject, { retry = true } = {}) {
  const cause = causeOf(data);
  const status = Number(data?.httpStatus) || 0;
  const again = retry && !(status >= 400 && status < 500 && cause) ? ' Try again.' : '';
  return cause ? `${subject}: ${cause}${again}` : `${subject}.${again}`;
}

// The toast after a move. unsharedFrom: the shared class a shared guide stopped being shared with (the
// answer's unshared_from). Decided by the owner: the share is tied to the class's course code, so a guide that
// leaves its class goes private (the new class's share default is not applied), and the toast offers Undo.
export function movedMessage(className, unsharedFrom) {
  return `Moved to ${className}${unsharedFrom ? '. Now private.' : ''}`;
}

// The no-class bucket has one name everywhere (Library's word; the class page's move menu says it too).
export const NO_CLASS = 'Miscellaneous';

// How long a message stays: a long one (a reason, or a move that also changed sharing) takes longer to read.
export const toastMs = text => (String(text).length > 45 ? 6000 : 2500);

// THE Undo rule, in one place: Undo is never hidden while its window is open. A message (a failure, or a plain
// confirmation) goes ABOVE the Undo toast and never in its place, so the stack is [message?, Undo?] from the
// top. A failure wins over a plain confirmation for the one message slot. And the window itself never runs
// shorter than UNDO_MIN_MS (createUndoQueue clamps its delay to it), so Undo is on screen at least that long.
export const UNDO_MIN_MS = 5000;
// A move that made a guide private has its own Undo (moveUndo: the toast's text); a delete's Undo stays last.
export function toastStack({ problem = '', toast = '', undoPending = false, undoText = 'Deleted', moveUndo = '' } = {}) {
  const stack = [];
  const message = problem || toast;
  if (message) stack.push({ kind: problem ? 'problem' : 'note', text: message });
  if (moveUndo) stack.push({ kind: 'undo-move', text: moveUndo });
  if (undoPending) stack.push({ kind: 'undo', text: undoText });
  return stack;
}

// How long the Undo of a move stays (never under UNDO_MIN_MS; the text is a sentence, so a little longer).
export const MOVE_UNDO_MS = Math.max(6000, UNDO_MIN_MS);

// request(path, options) resolves like apiFetch with reportFailure and withStatus: the body and its
// httpStatus, or { failed, detail } when there was no answer (or null when signed out).
export async function moveGuide(request, id, folderId, { restoreShare = false, subject = SUBJECTS.move } = {}) {
  const target = folderId || null;
  const data = await request(`/guides/${encodeURIComponent(id)}/move`, { method: 'PATCH', body: JSON.stringify({ folder_id: target, ...(restoreShare ? { restore_share: true } : {}) }) });
  const status = Number(data?.httpStatus) || 0;
  // Only the server's own "updated, and to here" counts: an empty or odd body is not a move.
  if (done(status) && data?.updated === true && (data.folder_id || null) === target) {
    const moved = { ok: true, folderId: target, unsharedFrom: typeof data.unshared_from === 'string' ? data.unshared_from : '' };
    if (!restoreShare) return moved;
    return { ...moved, shareRestored: data.share_restored === true, leftClass: typeof data.left_class === 'string' ? data.left_class : '' };
  }
  const folderMissing = status === 404 && /folder|class/i.test(String(data?.detail || ''));
  const gone = status === 404 && !folderMissing;
  return {
    ok: false, gone, folderMissing,
    message: folderMissing ? `${subject} because that class no longer exists.` : gone ? `${subject} because it no longer exists.` : failureMessage(data, subject),
  };
}

// What a page does with a move: ask for it, then say what happened. Pages call this and only show the
// result: message for the toast, reload when what the page lists is out of date (the guide or the class
// is gone). className is what the student calls the place it went.
export async function moveAndReport(move, { id, folderId, className }) {
  const result = await move(id, folderId);
  if (!result.ok) return { ok: false, message: result.message, reload: Boolean(result.gone || result.folderMissing) };
  return { ok: true, folderId: result.folderId, message: movedMessage(className, result.unsharedFrom), unsharedFrom: result.unsharedFrom };
}

// What a page offers after a move made a guide private: the toast's text, and what Undo needs to put it back.
// from: the class (folder id, or null) the guide was in; unsharedFrom: the class it was shared with.
export const moveUndoOffer = ({ id, from, unsharedFrom, text }) => ({ id, from: from || null, unsharedFrom, text });

// Undo that move: the guide goes back to its class and is shared with it again, exactly as before. The server
// only shares it if the student is still in the class; the message says which of the two happened.
export async function undoMove(request, offer) {
  const result = await moveGuide(request, offer.id, offer.from, { restoreShare: true, subject: SUBJECTS.undoMove });
  if (!result.ok) return result;
  const label = offer.unsharedFrom;
  const message = result.shareRestored ? `Moved back. Shared with ${label} again.`
    : result.leftClass ? `Moved back. Sharing couldn't be restored because you're no longer in ${result.leftClass}.`
      : "Moved back. Sharing couldn't be restored.";
  return { ...result, message };
}

// One delete. A 404 means it is already gone (another tab, a second try after the first answer was
// lost): the student's goal is met, so it counts as done.
export async function deletePath(request, path, subject = SUBJECTS.delete, key = 'deleted') {
  const data = await request(path, { method: 'DELETE' });
  const status = Number(data?.httpStatus) || 0;
  if (done(status) && data?.[key] === true) return { ok: true };
  if (status === 404) return { ok: true, gone: true };
  return { ok: false, message: failureMessage(data, subject), cause: causeOf(data) };
}

export const deleteGuide = (request, id) => deletePath(request, `/guides/${encodeURIComponent(id)}`);

export const pathsOf = item => [item.path || `/guides/${item.id}`, ...(item.also || [])];

const subjectOf = path => (path.startsWith('/smart_notes/') ? SUBJECTS.deleteNote : SUBJECTS.delete);

// Delete an item with everything that goes with it (a guide moved in from an old note takes the note).
// The first path is the item itself. If it is gone but a part is not, the answer is `partial`: the item
// no longer exists, so the page must not stay open on it; the message says what is left.
export async function deleteItem(request, item) {
  const paths = pathsOf(item);
  const results = await Promise.all(paths.map(path => deletePath(request, path, subjectOf(path))));
  const [main, ...parts] = results;
  const failed = results.filter(result => !result.ok);
  if (!main.ok) return { ok: false, message: main.message, failedCount: failed.length };
  const left = parts.filter(result => !result.ok);
  if (!left.length) return { ok: true };
  const cause = left[0].cause;
  const subject = `That guide was deleted, but its note wasn't`;
  const leftPaths = paths.slice(1).filter((_path, index) => !parts[index].ok);
  return { ok: false, partial: true, message: `${cause ? `${subject}: ${cause}` : `${subject}.`} ${NEXT_STEP.note}`, failedCount: left.length, left: leftPaths };
}

// Delete a class: its Library folder first, then (when it has a course code) leaving the shared class, so a
// folder that could not be deleted is not left behind with its class already gone. If the folder is gone
// but the shared class was not left, the answer is `partial` (the class page no longer exists).
export async function removeClass(request, folder) {
  const gone = await deletePath(request, `/folders/${encodeURIComponent(folder.id)}`, SUBJECTS.deleteClass);
  if (!gone.ok) return gone;
  if (!folder.class_id) return { ok: true };
  const left = await deletePath(request, `/classes/${encodeURIComponent(folder.class_id)}`, SUBJECTS.deleteClass, 'ok');
  if (left.ok) return left;
  const subject = `${folder.name || 'That class'} was deleted, but you are still in its shared class`;
  return { ok: false, partial: true, message: `${left.cause ? `${subject}: ${left.cause}` : `${subject}.`} ${NEXT_STEP.class}` };
}

// Delete with a few seconds to Undo. The row is hidden at once and stays hidden until the server has
// answered; then it is gone for good (onDeleted) or it comes back with the reason (onFailed), so the
// list never shows something the server deleted, or hides something it kept.
export function createUndoQueue({ send, delay: asked = 6000, onChange = () => {}, onDeleted = () => {}, onFailed = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const delay = Math.max(asked, UNDO_MIN_MS);
  let pending = null;
  let timer = null;
  const sending = new Map(); // id -> item whose request is out
  let snapshot = { pending: null, hidden: new Set() };

  function publish() {
    snapshot = { pending, hidden: new Set([...(pending ? [pending.id] : []), ...sending.keys()]) };
    onChange(snapshot);
  }

  async function commit(item) {
    sending.set(item.id, item);
    publish();
    let result;
    try { result = await send(item); } catch { result = { ok: false, message: failureMessage(null, SUBJECTS.delete) }; }
    sending.delete(item.id);
    publish();
    // A partial delete took the guide (its note is what is left): it is gone from the lists as well as reported.
    if (result?.partial) onDeleted({ ...item, also: (item.also || []).filter(path => !(result.left || []).includes(path)) });
    else if (result?.ok) onDeleted(item);
    if (!result?.ok) onFailed(item, result?.message || failureMessage(null, SUBJECTS.delete));
    return result;
  }

  function flush() {
    clearTimer(timer);
    const item = pending;
    pending = null;
    if (!item) { publish(); return Promise.resolve(null); }
    return commit(item);
  }

  return {
    snapshot: () => snapshot,
    pendingItem: () => pending,
    remove(item) {
      const earlier = pending ? flush() : null;
      pending = item;
      publish();
      timer = setTimer(flush, delay);
      return earlier;
    },
    undo() {
      clearTimer(timer);
      const item = pending;
      pending = null;
      publish();
      return item;
    },
    // The page is closing: hand over what is waiting (the caller sends it with keepalive) and forget it.
    leave() {
      clearTimer(timer);
      const item = pending;
      pending = null;
      publish();
      return item;
    },
    flush,
  };
}

// Changes made on this page while a list was loading. A list that was asked for before a move or a
// delete answers after it; applying it as it is would put the row back where it was.
export function createLocalChanges() {
  let moved = new Map();
  let removed = new Set();
  return {
    // A load is about to start: only changes from now on can be older than its answer.
    begin() { moved = new Map(); removed = new Set(); },
    moved(id, folderId) { moved.set(String(id), folderId || null); },
    removed(ids) { for (const id of ids) removed.add(String(id)); },
    // The load's rows with the changes made since it began.
    apply(rows, { folderKey = 'folder_id' } = {}) {
      return (rows || []).filter(row => !removed.has(String(row.id))).map(row => (moved.has(String(row.id)) ? { ...row, [folderKey]: moved.get(String(row.id)) } : row));
    },
  };
}
