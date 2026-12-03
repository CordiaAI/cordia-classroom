// Moving a guide to another class and deleting one (feedback F3: "often doesn't take"). lib/guideActions.mjs
// is the rules; these tests run it against a small backend that can fail the ways the real one does
// (offline, slow, a class deleted in another tab, a guide already gone), and then check each page
// is wired to it so a failure becomes a sentence and a success stays true after the lists are read again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { CAUSES, NEXT_STEP, NO_CLASS, SETTLED_MS, SUBJECTS, UNDO_MIN_MS, settledLine, settledMs, undoLine, createLocalChanges, createUndoQueue, deleteItem, failureMessage, moveAndReport, moveGuide, movedMessage, movedUndoText, pathsOf, removeClass, toastMs, toastStack, undoMove } from '../lib/guideActions.mjs';
import { createChatStore } from '../lib/chatStore.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

const MGT = 'f-mgt300';
const FILM = 'f-film201';
const ok = body => ({ ...body, httpStatus: 200 });
const status = (code, detail) => ({ detail, httpStatus: code });

// The backend as routers/guides.py and routers/folders.py now answer: done, or a status and a reason.
function server() {
  const state = {
    calls: [],
    guides: [{ id: 'g1', folder_id: MGT }, { id: 'g2', folder_id: MGT }],
    notes: [{ id: 'n1', folder_id: null }],
    folders: [{ id: MGT, class_id: 'c-mgt' }, { id: FILM, class_id: null }],
    sharedWith: {}, // guide id -> the shared class it is shared with
    unsharedWas: {}, // guide id -> the class a move made it private from (what Undo puts back)
    leftClasses: [], // shared classes the student is no longer in
    down: null, // 'network' | 'timeout': no answer at all
    fail: {}, // 'METHOD path' -> [status, detail]
  };
  state.request = async (path, options = {}) => {
    const method = options.method || 'GET';
    state.calls.push(`${method} ${path}`);
    await tick();
    if (state.down) return { failed: state.down, detail: 'no answer' };
    const forced = state.fail[`${method} ${path}`];
    if (forced) return status(...forced);
    let match;
    if ((match = path.match(/^\/guides\/([^/]+)\/move$/))) {
      const guide = state.guides.find(item => item.id === match[1]);
      if (!guide) return status(404, 'Guide not found');
      const { folder_id: target, restore_share: restore } = JSON.parse(options.body);
      if (target && !state.folders.some(folder => folder.id === target)) return status(404, 'Folder not found');
      const was = guide.folder_id;
      guide.folder_id = target;
      // routers/guide_moves.py: an Undo (restore_share) shares it with the class again, only if the student is still in it.
      if (restore) {
        const lost = state.unsharedWas[guide.id];
        if (!lost) return ok({ updated: true, folder_id: target, share_restored: false });
        if (state.leftClasses.includes(lost)) return ok({ updated: true, folder_id: target, share_restored: false, left_class: lost });
        state.sharedWith[guide.id] = lost; delete state.unsharedWas[guide.id];
        return ok({ updated: true, folder_id: target, share_restored: true });
      }
      // routers/guides.py: a guide shared with a class goes private when it leaves that class.
      const unshared = state.sharedWith[guide.id] && was !== target ? state.sharedWith[guide.id] : null;
      if (unshared) { delete state.sharedWith[guide.id]; state.unsharedWas[guide.id] = unshared; }
      return ok({ updated: true, folder_id: target, ...(unshared ? { unshared_from: unshared } : {}) });
    }
    if ((match = path.match(/^\/guides\/([^/]+)$/)) && method === 'DELETE') {
      const index = state.guides.findIndex(item => item.id === match[1]);
      if (index < 0) return status(404, 'Guide not found');
      state.guides.splice(index, 1);
      return ok({ deleted: true });
    }
    if ((match = path.match(/^\/smart_notes\/([^/]+)$/)) && method === 'DELETE') {
      const index = state.notes.findIndex(item => item.id === match[1]);
      if (index < 0) return status(404, 'Note not found');
      state.notes.splice(index, 1);
      return ok({ deleted: true });
    }
    if ((match = path.match(/^\/folders\/([^/]+)$/)) && method === 'DELETE') {
      const index = state.folders.findIndex(item => item.id === match[1]);
      if (index < 0) return status(404, 'Class not found');
      state.folders.splice(index, 1);
      return ok({ deleted: true });
    }
    if (path.startsWith('/classes/') && method === 'DELETE') return ok({ ok: true });
    return status(404, 'Not Found');
  };
  return state;
}

// Move -------------------------------------------------------------------------------------------------
test('a move is done only when the server says the guide is now in that class', async () => {
  const api = server();
  assert.deepEqual(await moveGuide(api.request, 'g1', FILM), { ok: true, folderId: FILM, unsharedFrom: '' });
  assert.equal(api.guides[0].folder_id, FILM);
  assert.deepEqual(await moveGuide(api.request, 'g1', null), { ok: true, folderId: null, unsharedFrom: '' });
  assert.equal(api.guides[0].folder_id, null);
  // 200 with the wrong class, or no body at all, is not a move.
  assert.equal((await moveGuide(async () => ok({ updated: true, folder_id: MGT }), 'g1', FILM)).ok, false);
  assert.equal((await moveGuide(async () => ok({}), 'g1', FILM)).ok, false);
  assert.equal((await moveGuide(async () => null, 'g1', FILM)).ok, false);
});

test('a move that did not go through says what did not happen and why, in plain words', async () => {
  const api = server();
  api.down = 'network';
  assert.equal((await moveGuide(api.request, 'g1', FILM)).message, "That guide wasn't moved: Classroom couldn't be reached. Try again.");
  api.down = 'timeout';
  assert.equal((await moveGuide(api.request, 'g1', FILM)).message, "That guide wasn't moved: Classroom took too long to answer. Try again.");
  api.down = null;
  // A 5xx never shows the server's own text: it says Classroom had a problem.
  api.fail['PATCH /guides/g1/move'] = [500, 'Traceback: KeyError folder_id'];
  const failed = await moveGuide(api.request, 'g1', FILM);
  assert.equal(failed.ok, false);
  assert.equal(failed.message, "That guide wasn't moved: Classroom ran into a problem. Try again.");
  // A 4xx uses the server's reason, which a retry will not change.
  api.fail['PATCH /guides/g1/move'] = [403, 'You can only move your own guides'];
  assert.equal((await moveGuide(api.request, 'g1', FILM)).message, "That guide wasn't moved: You can only move your own guides.");
  // An error with no words still names the action.
  api.fail['PATCH /guides/g1/move'] = [400, ''];
  assert.equal((await moveGuide(api.request, 'g1', FILM)).message, "That guide wasn't moved. Try again.");
  assert.equal(api.guides[0].folder_id, MGT);
});

test('failure copy is sentence case with no exclamation marks, whatever the server said', () => {
  for (const data of [{ failed: 'network' }, { failed: 'timeout' }, { httpStatus: 503, detail: 'Down!' }, { httpStatus: 422, detail: 'Folder id is bad!' }, { httpStatus: 400, detail: '' }, null]) {
    for (const subject of Object.values(SUBJECTS)) {
      const message = failureMessage(data, subject);
      assert.match(message, /^[A-Z][^!]*\.$/, message);
    }
  }
  for (const text of Object.values(CAUSES)) assert.match(text, /^[A-Z][^!]*\.$/, text);
});

test('a class deleted in another tab, or a guide already gone, is told apart', async () => {
  const api = server();
  const noClass = await moveGuide(api.request, 'g1', 'f-deleted');
  assert.deepEqual([noClass.ok, noClass.folderMissing, noClass.gone, noClass.message], [false, true, false, "That guide wasn't moved because that class no longer exists."]);
  const noGuide = await moveGuide(api.request, 'g-gone', FILM);
  assert.deepEqual([noGuide.ok, noGuide.gone, noGuide.folderMissing, noGuide.message], [false, true, false, "That guide wasn't moved because it no longer exists."]);
});

test('a guide shared with its old class: the move says it is now private, and says nothing otherwise', async () => {
  const api = server();
  api.sharedWith.g1 = 'MGT 300';
  const moved = await moveGuide(api.request, 'g1', FILM);
  assert.deepEqual(moved, { ok: true, folderId: FILM, unsharedFrom: 'MGT 300' });
  assert.equal(movedMessage('FILM 201', moved.unsharedFrom), 'Moved to FILM 201. Now private.');
  const plain = await moveGuide(api.request, 'g2', FILM);
  assert.equal(plain.unsharedFrom, '');
  assert.equal(movedMessage('FILM 201', plain.unsharedFrom), 'Moved to FILM 201');
  // The Undo that pages show instead names the guide (T7: every Undo names its item).
  assert.equal(movedUndoText('Supply chains', 'FILM 201'), 'Supply chains moved to FILM 201. Now private.');
  assert.equal(movedUndoText('Supply chains', '', { verb: 'removed from its class' }), 'Supply chains removed from its class. Now private.');
});

// Undo of a move that made a guide private (feedback F3): back in its class AND shared with it again.
test('Undo puts a private-by-move guide back in its class and shares it with the class again', async () => {
  const api = server();
  api.sharedWith.g1 = 'MGT 300';
  const moved = await moveGuide(api.request, 'g1', FILM);
  assert.deepEqual(api.sharedWith, {});
  const undone = await undoMove(api.request, { id: 'g1', from: MGT, unsharedFrom: moved.unsharedFrom });
  assert.deepEqual([undone.ok, undone.folderId, undone.shareRestored, undone.message], [true, MGT, true, 'Moved back. Shared with MGT 300 again.']);
  assert.equal(api.guides[0].folder_id, MGT);
  assert.deepEqual(api.sharedWith, { g1: 'MGT 300' });
  assert.deepEqual(api.calls.at(-1), 'PATCH /guides/g1/move');
});

test('Undo after the student left the class moves the guide back and says sharing could not be restored', async () => {
  const api = server();
  api.sharedWith.g1 = 'MGT 300';
  const moved = await moveGuide(api.request, 'g1', FILM);
  api.leftClasses.push('MGT 300');
  const undone = await undoMove(api.request, { id: 'g1', from: MGT, unsharedFrom: moved.unsharedFrom });
  assert.deepEqual([undone.ok, undone.shareRestored, undone.message], [true, false, "Moved back. Sharing couldn't be restored because you're no longer in MGT 300."]);
  assert.equal(api.guides[0].folder_id, MGT);
  assert.deepEqual(api.sharedWith, {});
});

test('Undo that cannot happen says why: the guide or the class is gone, or Classroom did not answer', async () => {
  const api = server();
  api.sharedWith.g1 = 'MGT 300';
  const moved = await moveGuide(api.request, 'g1', FILM);
  const offer = { id: 'g1', from: MGT, unsharedFrom: moved.unsharedFrom };
  api.down = 'network';
  assert.equal((await undoMove(api.request, offer)).message, "That move wasn't undone: Classroom couldn't be reached. Try again.");
  api.down = null;
  api.folders.splice(0, 1);
  const noClass = await undoMove(api.request, offer);
  assert.deepEqual([noClass.ok, noClass.folderMissing, noClass.message], [false, true, "That move wasn't undone because that class no longer exists."]);
  api.guides.splice(0, 1);
  const noGuide = await undoMove(api.request, { ...offer, from: null });
  assert.deepEqual([noGuide.ok, noGuide.gone, noGuide.message], [false, true, "That move wasn't undone because it no longer exists."]);
});

test('an ordinary move never asks for sharing back; the Undo always does', async () => {
  const api = server();
  const sent = [];
  const request = (path, options) => { sent.push(JSON.parse(options.body)); return api.request(path, options); };
  await moveGuide(request, 'g1', FILM);
  await undoMove(request, { id: 'g1', from: MGT, unsharedFrom: 'MGT 300' });
  assert.deepEqual(sent, [{ folder_id: FILM }, { folder_id: MGT, restore_share: true }]);
});

// What a page does with a move: this runs the handler the class page, Library and the guide page share.
// (The class page crashed on every move: its own handler was named moveGuide and called itself.)
test('the page handler for a move: asks once, says where it went, and reports every failure', async () => {
  const api = server();
  const asked = [];
  const move = (id, folderId) => { asked.push(`${id}->${folderId}`); return moveGuide(api.request, id, folderId); };
  const done = await moveAndReport(move, { id: 'g1', folderId: FILM, className: 'FILM 201' });
  assert.deepEqual([done.ok, done.message, done.folderId, done.reload], [true, 'Moved to FILM 201', FILM, undefined]);
  assert.deepEqual(asked, [`g1->${FILM}`]);
  assert.deepEqual(api.calls, ['PATCH /guides/g1/move']);
  assert.equal(api.guides[0].folder_id, FILM);
  const unfiled = await moveAndReport(move, { id: 'g1', folderId: null, className: NO_CLASS });
  assert.equal(unfiled.message, 'Moved to Miscellaneous');
  api.sharedWith.g2 = 'MGT 300';
  assert.equal((await moveAndReport(move, { id: 'g2', folderId: FILM, className: 'FILM 201' })).message, 'Moved to FILM 201. Now private.');
  // Failures: a message, and a reload only when what the page lists is out of date.
  api.down = 'network';
  const offline = await moveAndReport(move, { id: 'g1', folderId: MGT, className: 'MGT 300' });
  assert.deepEqual([offline.ok, offline.reload, offline.message], [false, false, "That guide wasn't moved: Classroom couldn't be reached. Try again."]);
  api.down = null;
  const goneClass = await moveAndReport(move, { id: 'g1', folderId: 'f-deleted', className: 'Old' });
  assert.deepEqual([goneClass.ok, goneClass.reload], [false, true]);
});

// Delete -----------------------------------------------------------------------------------------------
test('deleting a guide with its note: done only when every part is gone', async () => {
  const api = server();
  assert.deepEqual(pathsOf({ id: 'g1', also: ['/smart_notes/n1'] }), ['/guides/g1', '/smart_notes/n1']);
  assert.deepEqual(await deleteItem(api.request, { id: 'g1', also: ['/smart_notes/n1'] }), { ok: true });
  assert.deepEqual([api.guides.length, api.notes.length], [1, 0]);
  // Already gone (another tab): the goal is met.
  assert.equal((await deleteItem(api.request, { id: 'g1' })).ok, true);
  // One part fails: not done, and it says so.
  api.fail['DELETE /smart_notes/n9'] = [500, 'Traceback: boom'];
  const partial = await deleteItem(api.request, { id: 'g2', also: ['/smart_notes/n9'] });
  // The guide itself went; its note did not: the answer is partial, and says what is left.
  assert.deepEqual([partial.ok, partial.partial], [false, true]);
  assert.equal(partial.message, "That guide was deleted, but its note wasn't: Classroom ran into a problem. Delete the note from Library to finish.");
  assert.equal(partial.message.endsWith(NEXT_STEP.note), true);
  assert.deepEqual(partial.left, ['/smart_notes/n9']);
  assert.deepEqual(api.guides.map(guide => guide.id), []);
  api.guides.push({ id: 'g3', folder_id: MGT });
  api.down = 'network';
  assert.equal((await deleteItem(api.request, { id: 'g3' })).message, "That guide wasn't deleted: Classroom couldn't be reached. Try again.");
  // A note's own delete names a note.
  assert.equal((await deleteItem(api.request, { id: 'n1', path: '/smart_notes/n1' })).message, "That note wasn't deleted: Classroom couldn't be reached. Try again.");
});

test('deleting a class: the folder first, and a folder that stays keeps its shared class too', async () => {
  const api = server();
  api.fail['DELETE /folders/f-mgt300'] = [500, ''];
  const failed = await removeClass(api.request, { id: MGT, class_id: 'c-mgt' });
  assert.deepEqual([failed.ok, failed.partial, failed.message], [false, undefined, "That class wasn't deleted: Classroom ran into a problem. Try again."]);
  assert.ok(!api.calls.some(call => call.startsWith('DELETE /classes/')), 'the shared class is left only after the folder is gone');
  delete api.fail['DELETE /folders/f-mgt300'];
  assert.equal((await removeClass(api.request, { id: MGT, class_id: 'c-mgt' })).ok, true);
  assert.ok(api.calls.includes('DELETE /classes/c-mgt'));
  assert.equal((await removeClass(api.request, { id: FILM, class_id: null })).ok, true);
});

test('deleting a class whose folder is gone but whose shared class was not left says so (partial)', async () => {
  const api = server();
  api.fail['DELETE /classes/c-mgt'] = [503, 'unavailable'];
  const result = await removeClass(api.request, { id: MGT, name: 'MGT 300', class_id: 'c-mgt' });
  assert.deepEqual([result.ok, result.partial], [false, true]);
  assert.equal(result.message, 'MGT 300 was deleted, but you are still in its shared class: Classroom ran into a problem. It still shows under Classes in Library.');
  assert.ok(!api.folders.some(folder => folder.id === MGT), 'the folder really is gone');
});

// Undo ---------------------------------------------------------------------------------------------------
function undoRig(api, delay = 6000) {
  const timers = [];
  const log = { deleted: [], failed: [] };
  const queue = createUndoQueue({
    send: item => deleteItem(api.request, item),
    delay,
    onDeleted: item => log.deleted.push(item.id),
    onFailed: (item, message) => log.failed.push([item.id, message]),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: handle => { if (handle) timers[handle - 1] = { fn: () => {}, ms: -1 }; },
  });
  const fire = () => timers.at(-1).fn();
  return { queue, log, fire, timers };
}

test('Undo: the row is hidden at once, nothing is sent until the time is up, and Undo sends nothing', async () => {
  const api = server();
  const { queue, log, fire, timers } = undoRig(api);
  queue.remove({ id: 'g1', title: 'Chain rule' });
  assert.deepEqual([...queue.snapshot().hidden], ['g1']);
  assert.equal(timers[0].ms, 6000);
  assert.deepEqual(api.calls, []);
  assert.equal(queue.undo().id, 'g1');
  assert.deepEqual([...queue.snapshot().hidden], []);
  fire();
  await tick(); await tick();
  assert.deepEqual(api.calls, []);
  assert.deepEqual(log, { deleted: [], failed: [] });
});

test('a delete that went through stays gone: hidden until the answer, then reported as deleted', async () => {
  const api = server();
  const { queue, log, fire } = undoRig(api);
  queue.remove({ id: 'g1', title: 'Chain rule' });
  fire();
  // The request is out: the row must not flash back into the list.
  assert.deepEqual([...queue.snapshot().hidden], ['g1']);
  await tick(); await tick();
  assert.deepEqual(api.guides.map(guide => guide.id), ['g2']);
  assert.deepEqual(log.deleted, ['g1']);
  assert.deepEqual([...queue.snapshot().hidden], []);
});

test('a delete that failed comes back with the reason, never silently', async () => {
  const api = server();
  const { queue, log, fire } = undoRig(api);
  api.down = 'network';
  queue.remove({ id: 'g1', title: 'Chain rule' });
  fire();
  assert.deepEqual([...queue.snapshot().hidden], ['g1']);
  await tick(); await tick();
  assert.deepEqual(log.deleted, []);
  assert.deepEqual(log.failed, [['g1', "That guide wasn't deleted: Classroom couldn't be reached. Try again."]]);
  assert.deepEqual([...queue.snapshot().hidden], []);
  assert.equal(api.guides.length, 2);
});

test('deleting a second item sends the first right away and keeps both hidden', async () => {
  const api = server();
  const { queue, log, fire } = undoRig(api);
  queue.remove({ id: 'g1', title: 'One' });
  const first = queue.remove({ id: 'g2', title: 'Two' });
  assert.deepEqual([...queue.snapshot().hidden].sort(), ['g1', 'g2']);
  await first;
  assert.deepEqual(log.deleted, ['g1']);
  fire();
  await tick(); await tick();
  assert.deepEqual(log.deleted, ['g1', 'g2']);
  assert.equal(api.guides.length, 0);
});

test('leaving the page hands over what is waiting, once', () => {
  const { queue, fire } = undoRig(server());
  queue.remove({ id: 'g1', title: 'One' });
  assert.equal(queue.leave().id, 'g1');
  assert.equal(queue.leave(), null);
  fire();
  assert.deepEqual([...queue.snapshot().hidden], []);
});

// The one Undo rule ----------------------------------------------------------------------------------------
// Undo is never hidden while its window is open. This runs the real queue on a clock with a failing
// backend, and at every step asks the real stack rule what the page would draw.
test('the Undo rule: a failure message stacks above Undo, and Undo shows for its whole window (at least 5s)', async () => {
  // The rule on its own, for every combination of what can be waiting to show.
  for (const problem of ['', 'It failed.']) {
    for (const toast of ['', 'Moved to FILM 201']) {
      for (const undoPending of [false, true]) {
        const stack = toastStack({ problem, toast, undoPending });
        assert.equal(stack.some(item => item.kind === 'undo'), undoPending, 'Undo shows exactly while its window is open');
        if (undoPending) assert.equal(stack.at(-1).kind, 'undo', 'and sits last, so a message appears above it and never moves it');
        assert.ok(stack.length <= 3, 'without a became-final line: at most a failure, a message and Undo');
        if (problem) assert.equal(stack[0].text, problem, 'a failure sits on top');
        if (toast) assert.ok(stack.some(item => item.text === toast), 'and never hides a plain message');
      }
    }
  }

  // Now the story: a delete fails (problem toast, 6s), and a second delete 0.8s later.
  let now = 0;
  const timers = [];
  const api = server();
  const log = { failed: [] };
  const queue = createUndoQueue({
    send: item => deleteItem(api.request, item),
    delay: 6000,
    onFailed: (item, message) => { log.failed.push(message); problemAt = now; problem = message; },
    setTimer: (fn, ms) => { timers.push({ at: now + ms, fn }); return timers.length; },
    clearTimer: handle => { if (handle) timers[handle - 1] = { at: Infinity, fn: () => {} }; },
  });
  let problem = '';
  let problemAt = 0;
  const seen = [];
  const draw = () => toastStack({ problem: problem && now - problemAt < toastMs(problem) ? problem : '', undoPending: Boolean(queue.snapshot().pending) });
  const advance = async ms => {
    const end = now + ms;
    for (;;) {
      const next = timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      now = next.at; timers.splice(timers.indexOf(next), 1, { at: Infinity, fn: () => {} }); next.fn(); await tick(); await tick();
    }
    now = end;
  };
  api.down = 'network';
  queue.remove({ id: 'g1', title: 'One' });
  await advance(6000);               // the first delete is sent, and fails
  assert.equal(log.failed.length, 1);
  assert.equal(draw()[0].kind, 'problem');
  api.down = null;
  await advance(800);                // the second delete, 0.8s after the failure message appeared
  queue.remove({ id: 'g2', title: 'Two' });
  const startedAt = now;
  const undoSeconds = [];
  for (let step = 0; step < 14; step += 1) {
    const stack = draw();
    undoSeconds.push([now - startedAt, stack.map(item => item.kind)]);
    await advance(500);
  }
  // Undo is drawn at once and at every half second up to the end of its window; the failure sits above it.
  assert.deepEqual(undoSeconds[0][1], ['problem', 'undo']);
  for (const [elapsed, kinds] of undoSeconds) {
    if (elapsed < 6000) assert.ok(kinds.includes('undo'), `Undo is showing ${elapsed}ms after the delete`);
  }
  assert.ok(undoSeconds.filter(([elapsed]) => elapsed < 6000).length >= 10, 'sampled across the window');
  assert.ok(UNDO_MIN_MS >= 5000);
});

test('the Undo window can not be made shorter than 5 seconds', () => {
  const { queue, timers } = undoRig(server(), 800);
  queue.remove({ id: 'g1', title: 'One' });
  assert.equal(timers[0].ms, UNDO_MIN_MS);
  assert.ok(UNDO_MIN_MS >= 5000);
});

test('a delete that took the guide but not its note leaves the lists (onDeleted) and says what is left (onFailed)', async () => {
  const api = server();
  api.fail['DELETE /smart_notes/n9'] = [500, 'boom'];
  const log = { deleted: [], failed: [] };
  const timers = [];
  const queue = createUndoQueue({
    send: item => deleteItem(api.request, item),
    onDeleted: item => log.deleted.push(item),
    onFailed: (item, message) => log.failed.push([item.id, message]),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  queue.remove({ id: 'g1', title: 'One', also: ['/smart_notes/n9'] });
  timers.at(-1).fn();
  await tick(); await tick();
  // The guide is gone from the list; the note that is still on the server is not removed from it.
  assert.deepEqual(log.deleted.map(item => [item.id, item.also]), [['g1', []]]);
  assert.equal(log.failed.length, 1);
  assert.match(log.failed[0][1], /Delete the note from Library to finish\.$/);
  assert.deepEqual([...queue.snapshot().hidden], []);
});

test('one toast host: every toast in the app is drawn by it, in one fixed column, and a phone toast keeps its width', () => {
  const host = read('components/ToastHost.js');
  assert.match(host, /className="c-toast-host"/);
  assert.match(read('pages/_app.js'), /<ToastHost \/>/);
  // Nothing else draws a toast (the host is the only file with a c-toast element).
  const drawers = execFileSync('grep', ['-rl', '--include=*.js', 'className=["{\'].*c-toast', 'components', 'pages'], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(drawers, ['components/ToastHost.js']);
  const chip = read('components/ClassChip.js');
  assert.match(chip, /toasts\.undo\(\{ title: title \|\| 'This guide', verb: `added to \$\{result\.code\}`, onUndo: \(\) => undo\(result\) \}\)/);
  const glass = read('styles/glass.css');
  assert.match(glass, /\.c-toast \{[^}]*width: max-content; max-width: min\(560px, calc\(100vw - 32px\)\);/);
  const system = read('styles/system.css');
  assert.match(system, /\.c-toast-host \{[^}]*left: 0; right: 0; bottom: var\(--toast-bottom\); z-index: var\(--z-toast\);/);
  assert.match(system, /\.c-toast-host > \.c-toast \{[^}]*position: relative;/);
  assert.match(system, /:root \{ --z-toast: 2200; --toast-room: 0px; \}/);
});

test('the class page and Library call the no-class place by one name', () => {
  assert.equal(NO_CLASS, 'Miscellaneous');
  // The class page lives in components/ClassPageLegacy.js and components/ClassProject.js (pages/folder/[id].js picks one).
  const folder = read('components/ClassPageLegacy.js');
  const project = read('components/ClassProject.js');
  const library = read('pages/library.js');
  assert.doesNotMatch(folder, /Unfiled/);
  assert.match(folder, /label: NO_CLASS, onSelect: \(\) => moveItem\(item, null\)/);
  assert.match(project, /\{ key: 'none', label: NO_CLASS, onSelect: \(\) => onMove\(null\) \}/);
  assert.match(library, /const MISC = NO_CLASS;/);
});

// A list that loads while the student moves or deletes -------------------------------------------------
test('a list asked for before a move and answered after it does not undo the move', () => {
  const changes = createLocalChanges();
  const before = [{ id: 'g1', folder_id: MGT }, { id: 'g2', folder_id: MGT }, { id: 'g3', folder_id: MGT }];
  changes.begin(); // the load starts...
  changes.moved('g1', FILM); // ...the student files g1 in another class and deletes g3...
  changes.removed(['g3']);
  // ...and the load answers with how things were when it started.
  assert.deepEqual(changes.apply(before), [{ id: 'g1', folder_id: FILM }, { id: 'g2', folder_id: MGT }]);
  // A load that starts after the move reads it from the server: nothing left to apply.
  changes.begin();
  assert.deepEqual(changes.apply([{ id: 'g1', folder_id: FILM }]), [{ id: 'g1', folder_id: FILM }]);
});

// The Recent chats data module ---------------------------------------------------------------------------
test("a guide moved to another class moves its chats too, without waiting for the 30-second cache", async () => {
  const guides = [{ id: 'g-derivs', folder_id: MGT }];
  const saved = [{ id: 'c-1', title: 'Chain rule', guide_id: 'g-derivs', updated_at: '2026-11-17T15:10:00Z' }];
  const request = async path => {
    await tick();
    const route = path.split('?')[0];
    if (route === '/guides') return ok({ guides: guides.map(guide => ({ ...guide })) });
    if (route === '/tutor/chats') return ok({ chats: saved });
    if (route === '/tutor/session') return ok({ id: 's-1', messages: [], conversation_version: 1 });
    return status(404, 'Not Found');
  };
  const store = createChatStore({ request, identify: () => 'user-a', onTutorChanged() {} });
  assert.deepEqual((await store.classChats(MGT)).chats.map(chat => chat.id), ['c-1']);
  guides[0].folder_id = FILM; // moved on the Library page
  store.guidesChanged();
  assert.deepEqual((await store.classChats(MGT)).chats.map(chat => chat.id), []);
  assert.deepEqual((await store.classChats(FILM)).chats.map(chat => chat.id), ['c-1']);
});

test('guidesChanged tells whoever shows a class\'s chats to ask again', async () => {
  const store = createChatStore({ request: async () => status(404, 'Not Found'), identify: () => 'user-a', onTutorChanged() {} });
  let heard = 0;
  store.subscribe(() => { heard += 1; });
  store.guidesChanged();
  assert.equal(heard, 1);
});

// The pages use it ---------------------------------------------------------------------------------------
test('Library: a failed move shows its message; a deleted row leaves the lists; errors reload quietly', () => {
  const library = read('pages/library.js');
  assert.match(library, /moveAndReport\(\(id, target\) => moveGuide\(id, target, \{ source: 'library' \}\)/);
  assert.match(library, /if \(!result\.ok\) \{\s*toasts\.problem\(result\.message\)/);
  assert.match(library, /onDeleted: item => \{[\s\S]*?setGuides\(current => current\.filter\(guide => !ids\.includes\(guide\.id\)\)\)/);
  assert.match(library, /onFailed: \(\) => loadData\(\{ quiet: true \}\),/);
  assert.match(library, /rows\.filter\(row => !hidden\.has\(row\.id\)\)/);
  // An older answer never overwrites a newer one or a change made meanwhile.
  assert.match(library, /if \(mine !== loadSeq\.current\) return;/);
  assert.match(library, /setGuides\(local\.current\.apply\(guidesData\.guides\)\)/);
  // Every message and Undo goes through the app's toast host: the page keeps no toast state and draws none.
  assert.doesNotMatch(library, /ToastStack|toastStack|setToast|setProblem|useSettledLine/);
  // Delete from a row: the host's Undo takes focus; it goes back to the row on Undo, else to the row after.
  assert.match(library, /remove\(\{ \.\.\.payload, row: key, next \}, \{\s*focusAfter: why => \(why === 'undone' \? rowFocus\(key\) : rowFocus\(next\)/);
  // A shared guide moved out of its class: the named Undo puts back the class and the share.
  assert.match(library, /if \(result\.unsharedFrom\) \{\s*const key = 'guide:' \+ item\.id;\s*offerMoveUndo\(\{ id: item\.id, title: item\.title, from, className, unsharedFrom: result\.unsharedFrom,\s*focusAfter: \(\) => rowFocus\(key\),/);
  assert.doesNotMatch(library, /onSelect: \(\) => remove\(/, 'every row delete goes through deleteRow');
  assert.doesNotMatch(library, /className="c-toast"/, 'Library draws no toast of its own, so nothing can sit where Undo is');
  assert.doesNotMatch(library, /apiFetch\('\/guides\/' \+ item\.id \+ '\/move'/);
  assert.match(library, /const result = await removeClass\(folder, \{ source: 'library' \}\);[\s\S]*?if \(!result\.ok\) toasts\.problem\(result\.message\)/);
});

test("a class's page, a guide's page and the Tutor go through the same move and delete", () => {
  // The class page today (components/ClassPageLegacy.js, shown with the new shell off and on phones;
  // pages/folder/[id].js picks it or components/ClassProject.js).
  const folder = read('components/ClassPageLegacy.js');
  // The handler must not share a name with the import it calls (it crashed every move from this page).
  assert.match(folder, /async function moveItem\(item, folderId\)/);
  assert.doesNotMatch(folder, /function moveGuide\b/);
  assert.match(folder, /moveAndReport\(moveGuide,/);
  assert.match(folder, /const result = await removeClass\(folder\);[\s\S]*?if \(result\.partial\) \{ carryNotice\(result\.message\); router\.push\('\/library'\); return; \}\s*if \(!result\.ok\) \{ toasts\.problem\(result\.message\); return; \}\s*router\.push\('\/library'\)/);
  // Both class pages and the guide page draw no toast of their own: everything goes through the host.
  assert.match(folder, /if \(!result\.ok\) \{ toasts\.problem\(result\.message\); if \(result\.reload\) loadData\(\); return; \}/);
  assert.match(folder, /if \(result\.unsharedFrom\) offerMoveUndo\(\{ id: item\.id,/);
  // The class page in the new shell (components/ClassProject.js, T7) goes through the same helpers.
  const project = read('components/ClassProject.js');
  assert.doesNotMatch(project, /function moveGuide\b/);
  assert.match(project, /moveAndReport\(\(guideId, folderId\) => moveGuide\(guideId, folderId, \{ source: 'class' \}\)/);
  assert.match(project, /const result = await removeClass\(\{ \.\.\.folder, name \}, \{ source: 'class' \}\);/);
  assert.match(project, /useUndoDelete\(\{\s*source: 'class',/);
  const guide = read('pages/guide/[id].js');
  assert.match(guide, /const result = await moveGuide\(id, folderId\)/);
  assert.match(guide, /\} else toasts\.problem\(result\.message\);/);
  assert.match(guide, /if \(result\.unsharedFrom\) \{\s*offerMoveUndo\(\{ id, title: guide\?\.title \|\| 'This guide', from,/);
  assert.match(guide, /const result = await deleteGuideRequest\(id, noteId \? \['\/smart_notes\/' \+ noteId\] : \[\]\);[\s\S]*?if \(result\.partial\) \{ carryNotice\(result\.message\); router\.push\('\/library'\); return; \}\s*if \(!result\.ok\) \{ toasts\.problem\(result\.message\); return; \}/);
  for (const [name, text] of [['folder', folder], ['class', project], ['guide', guide]]) {
    assert.doesNotMatch(text, /className="c-toast"|ToastStack|toastStack|setProblem\(/, `${name} draws no toast of its own`);
  }
  const tutor = read('lib/useTutorChat.js');
  assert.match(tutor, /const done = await deleteGuide\(confirm\.guide_id\);\s*if \(!done\.ok\)/);
  assert.match(tutor, /if \(data\?\.action === 'organized_material'\) guidesReorganized\(\)/);
  assert.match(tutor, /window\.addEventListener\(GUIDES_ORGANIZED, onOrganized\)/);
  // The Tutor keeps its text reply ("No longer shared with Y.", backend/routers/chat.py): no Undo in chat.
  assert.doesNotMatch(tutor, /offerMoveUndo|undoMove/);
  for (const [name, text] of [['library', read('pages/library.js')], ['folder', folder], ['class', project], ['guide', guide], ['tutor', tutor]]) {
    assert.doesNotMatch(text, /\/move', \{ method: 'PATCH'/, `${name} sends no move of its own`);
  }
});

test('the delete and move requests report failures (reportFailure) and their status', () => {
  const wiring = read('lib/guideActions.js');
  assert.match(wiring, /apiFetch\(path, \{ \.\.\.options, reportFailure: true, withStatus: true \}\)/);
  assert.match(wiring, /guidesChanged\(\);/);
  assert.match(read('lib/undoDelete.js'), /const result = await sendDeleteFrom\(item\.source\)\(item\);\s*if \(result\?\.ok \|\| result\?\.partial\) committed\.add\(item\.id\);/);
});

test('every Undo names its item, and the line for what a newer action made final names it too', () => {
  assert.equal(undoLine('3.9 Related rates'), '3.9 Related rates deleted');
  assert.equal(undoLine('Homework 10', 'marked done'), 'Homework 10 marked done');
  assert.equal(undoLine(''), 'Untitled deleted');
  assert.equal(undoLine('x'.repeat(60)), `${'x'.repeat(39)}… deleted`);
  assert.equal(settledLine([{ title: 'One' }]), 'One deleted');
  assert.equal(settledLine([{ title: 'One' }, { title: 'Two' }]), 'One and Two deleted');
  assert.equal(settledLine([{ title: 'One' }, { title: 'Two' }, { title: 'Three' }]), 'One, Two and Three deleted');
  assert.equal(settledLine([{ title: 'Quiz 8', verb: 'marked done' }, { title: 'One' }]), 'Quiz 8 marked done. One deleted');
  assert.equal(settledLine([]), '');
  // It stays at least 4 seconds, longer when it is long to read.
  assert.ok(SETTLED_MS >= 4000);
  assert.equal(settledMs('One deleted'), SETTLED_MS);
  assert.equal(settledMs('x'.repeat(60)), 6000);
  // In the stack it sits above a plain message and the Undo, and hides neither ("Moved back…" stays readable).
  const kinds = stack => stack.map(item => [item.kind, item.text]);
  assert.deepEqual(kinds(toastStack({ settled: 'One deleted', toast: 'Moved back. Shared with MGT 300 again.', undoPending: true, undoText: 'Two deleted' })), [['note', 'One deleted'], ['note', 'Moved back. Shared with MGT 300 again.'], ['undo', 'Two deleted']]);
  // A failure never hides it: failure, then the line, then the Undo, all at once.
  assert.deepEqual(kinds(toastStack({ problem: 'It failed.', settled: 'One deleted', undoPending: true, undoText: 'Two deleted' })), [['problem', 'It failed.'], ['note', 'One deleted'], ['undo', 'Two deleted']]);
  assert.deepEqual(kinds(toastStack({ problem: 'It failed.', settled: 'One deleted' })), [['problem', 'It failed.'], ['note', 'One deleted']]);
  // All four at once: failure, line, message, Undo.
  assert.deepEqual(kinds(toastStack({ problem: 'It failed.', settled: 'One deleted', toast: 'Moved to FILM 201', undoPending: true, undoText: 'Two deleted' })), [['problem', 'It failed.'], ['note', 'One deleted'], ['note', 'Moved to FILM 201'], ['undo', 'Two deleted']]);
});
