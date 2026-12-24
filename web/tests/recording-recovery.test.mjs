// A recording's words are kept on the device while it goes, for its own account only, until it is a lecture.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as lock from '../lib/recordingLock.mjs';
import * as lectureText from '../lib/lectureText.mjs';
import { savedLabel, savedResult } from '../lib/recordingPrompt.mjs';
import { loadModule, settle } from './helpers/component.mjs';

// The one IndexedDB store the app uses, in memory; `items` outlives a "reload" (a second device() on the same Map). As in a browser,
// a transaction completes (or aborts, when full) only once every request made in it has answered, however long `answered` takes.
function memoryDb(items, full = () => false, answered = setImmediate) {
  const db = {
    close() {},
    transaction() {
      const tx = {};
      let waiting = 0;
      const request = result => {
        const made = { result };
        waiting += 1;
        answered(() => { made.onsuccess?.(); waiting -= 1; if (!waiting) setImmediate(end); });
        return made;
      };
      let ended = false;
      const end = () => { if (waiting || ended) return; ended = true; (full() ? tx.onabort : tx.oncomplete)?.(); };
      setImmediate(end); // one that asks for nothing completes too
      tx.objectStore = () => ({
        get: key => request(items.get(key)),
        getAll: () => request([...items.values()]),
        put: item => { if (!full()) items.set(item.key, structuredClone(item)); return request(); },
        delete: key => { items.delete(key); return request(); },
      });
      return tx;
    },
  };
  return { open: () => { const opened = { result: db }; answered(() => opened.onsuccess?.()); return opened; } };
}

function device(items = new Map(), { user = 'user-a', words = {}, save = body => ({ lecture: { id: `lecture-${body.recording_id}` } }), answered } = {}) {
  const now = { user, online: true, notes: true };
  const lectures = [];
  const notes = [];
  const api = { LIMIT_EVENT: 'x', authOnlyHeaders: () => ({}), getUserId: () => now.user };
  const globals = {
    indexedDB: memoryDb(items, () => now.full, answered),
    navigator: {},
    window: { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
    setInterval: (fn, ms) => { const timer = setInterval(fn, Math.min(ms, 5)); if (ms > 10000) timer.unref(); return timer; },
    fetch: async url => {
      const seq = new URL(url, 'https://x.test').searchParams.get('seq');
      if (!now.online) throw new Error('offline');
      return { ok: true, status: 200, json: async () => ({ text: words[seq] || '' }) };
    },
  };
  const uploads = loadModule('../lib/lectureUploads.js', { modules: { './api': api, './recordingLock.mjs': lock }, globals });
  const resume = loadModule('../lib/lectureResume.js', {
    modules: {
      './api': api, './lectureUploads': uploads, './lectureText.mjs': lectureText, './notesDraft': { dropDraft() {} },
      './lectures': { localDate: () => '2026-01-01', saveLecture: async body => { const saved = save(body, lectures); lectures.push(body); return saved; }, saveTranscriptNote: async body => { notes.push(body); return now.notes ? 'note-1' : ''; } },
    },
  });
  return { ...uploads, ...resume, items, now, lectures, notes, find: owner => uploads.unsentRecordings(owner, { quietMs: 0 }) };
}

const said = 'The mitochondria make most of the energy a cell uses.';
const text = { recordingId: 'rec_12345678', owner: 'user-a', startedAt: 1000, durationMs: 60000, folderId: 'f1', notes: 'Ask about ATP', segments: [{ seq: 0, start_ms: 0, text: said }] };
const chunk = { key: 'rec_12345678:1', recordingId: 'rec_12345678', owner: 'user-a', savedAt: 1, seq: 1, startMs: 18000, durationMs: 18000, blob: {} };

test('after a reload the words are offered to their own account only', async () => {
  const before = device();
  assert.equal(await before.keepText(text), true);
  const after = device(before.items);
  assert.equal((await after.find('user-a')).length, 1);
  assert.deepEqual(await after.find('user-b'), []);
  assert.deepEqual(await after.find(''), []);
});

test('a device whose storage answers slowly keeps and finds the words all the same', async () => {
  const slowly = done => setTimeout(done, 20);
  const page = device(new Map(), { answered: slowly });
  assert.equal(await page.keepText(text), true);
  assert.equal((await page.find('user-a')).length, 1);
});

test('recovering saves the words, notes and class as one lecture, then deletes them', async () => {
  const page = device(new Map([['rec_12345678:1', chunk]]), { words: { 1: 'Plants also have chloroplasts.' } });
  await page.keepText(text);
  const result = await page.uploadUnsent('user-a', { quietMs: 0 });
  await settle();
  assert.equal(result.saved, 1);
  assert.equal(result.lectureId, 'lecture-rec_12345678');
  const [lecture] = page.lectures;
  assert.match(lecture.transcript, /mitochondria[\s\S]*chloroplasts/);
  assert.equal(lecture.my_notes, 'Ask about ATP');
  assert.equal(lecture.folder_id, 'f1');
  assert.deepEqual([...page.items.keys()].filter(key => !key.startsWith('claim:')), []);
});

test('a save that fails keeps the words for another try', async () => {
  const page = device(new Map(), { save: () => ({ failed: true }) });
  await page.keepText(text);
  assert.equal((await page.uploadUnsent('user-a', { quietMs: 0 })).missing, 1);
  assert.equal((await page.find('user-a')).length, 1);
});

test('never sent while another account is signed in', async () => {
  const page = device(new Map(), { user: 'user-b' });
  await page.keepText(text);
  await page.uploadUnsent('user-a', { quietMs: 0 });
  await page.uploadUnsent('user-b', { quietMs: 0 });
  assert.deepEqual(page.lectures, []);
  assert.equal(await page.deleteRecording(text.recordingId, 'user-b'), true);
  assert.equal((await page.find('user-a')).length, 1, 'nor deleted by them');
});

test('a guide made from the parts that were ready: the whole recording is saved once the rest is transcribed', async () => {
  const save = (body, before) => (body.recording_id === text.recordingId ? { lecture: { id: 'first' }, duplicate: true } : { lecture: { id: 'whole' } });
  const page = device(new Map([['rec_12345678:1', chunk]]), { words: { 1: 'Plants also have chloroplasts.' }, save });
  await page.keepText(text);
  assert.equal((await page.uploadUnsent('user-a', { quietMs: 0 })).lectureId, 'whole');
  const only = device(new Map(), { save });
  await only.keepText(text);
  assert.equal((await only.uploadUnsent('user-a', { quietMs: 0 })).lectureId, 'first', 'nothing new: no second lecture');
});

test('a guide from the ready parts, then the save of the whole fails: the rest is still here, and saved next time', async () => {
  let up = false;
  const save = body => (body.recording_id === text.recordingId ? { lecture: { id: 'first' }, duplicate: true } : up ? { lecture: { id: 'whole' } } : { failed: true });
  const page = device(new Map([['rec_12345678:1', chunk]]), { words: { 1: 'Plants also have chloroplasts.' }, save });
  await page.keepText(text);
  assert.equal((await page.uploadUnsent('user-a', { quietMs: 0 })).missing, 1);
  up = true;
  assert.equal((await page.uploadUnsent('user-a', { quietMs: 0 })).lectureId, 'whole');
  assert.match(page.lectures.at(-1).transcript, /chloroplasts/);
});

test('words kept by the upload are not overwritten by a recorder that has fewer', async () => {
  const page = device();
  await page.keepText({ ...text, segments: [...text.segments, { seq: 1, start_ms: 18000, text: 'More.' }] });
  await page.keepText(text);
  assert.deepEqual((await page.find('user-a'))[0].text.segments.map(item => item.seq).sort(), [0, 1]);
});

test('a lecture being saved is neither offered nor sent again by a sign-out', async () => {
  const page = device();
  await page.keepText(text);
  const letGo = page.holdRecording(text.recordingId, { saving: true });
  assert.equal(await page.countUnsent('user-a', { includeLive: true }), 0);
  letGo();
  await settle();
  await Promise.all([page.uploadUnsent('user-a', { includeLive: true }), page.uploadUnsent('user-a', { includeLive: true })]);
  assert.equal(page.lectures.length, 1, 'two uploads at once save it once');
});

test('too little speech for a lecture: the typed notes go to Notes, or stay when that fails', async () => {
  const page = device();
  await page.keepText({ ...text, segments: [{ seq: 0, start_ms: 0, text: 'Hello.' }] });
  page.now.notes = false;
  assert.equal((await page.uploadUnsent('user-a', { quietMs: 0 })).missing, 1);
  assert.equal((await page.find('user-a'))[0].text.notes, 'Ask about ATP');
  page.now.notes = true;
  assert.equal((await page.uploadUnsent('user-a', { quietMs: 0 })).noted, 1);
  assert.match(page.notes.at(-1).transcript, /Ask about ATP/);
  assert.deepEqual(await page.find('user-a'), []);
});

test('words said while a sign-out uploads the recording stay, and the whole of it is saved later', async () => {
  let page;
  const more = { ...text, segments: [...text.segments, { seq: 5, start_ms: 90000, text: 'Said while it was uploading.' }] };
  const seen = new Set();
  page = device(new Map(), { save: body => {
    if (!seen.size) page.keepText(more);
    const duplicate = seen.has(body.recording_id);
    seen.add(body.recording_id);
    return { lecture: { id: body.recording_id }, duplicate };
  } });
  await page.keepText(text);
  await page.uploadUnsent('user-a', { includeLive: true });
  await page.uploadUnsent('user-a', { quietMs: 0 });
  assert.equal(page.lectures.at(-1).recording_id, 'rec_12345678-all');
  assert.match(page.lectures.at(-1).transcript, /Said while it was uploading/);
  assert.deepEqual(await page.find('user-a'), []);
});

test('a full device: nothing hangs, recording goes on being transcribed', async () => {
  const page = device(new Map(), { words: { 1: said } });
  page.now.full = true;
  const heard = [];
  assert.equal(await page.keepText(text), false);
  const uploader = new page.ChunkUploader({ recordingId: text.recordingId, owner: 'user-a', onText: ({ seq }) => { heard.push(seq); return page.keepText(text); } });
  for (let seq = 1; seq < 6; seq += 1) uploader.enqueue({ ...chunk, seq });
  assert.equal((await uploader.drained({ timeoutMs: 1000 })).ok, true);
  uploader.dispose();
  assert.equal(heard.length, 5);
  assert.equal(await page.countUnsent('user-a', { includeLive: true }), 0);
});

test('notes typed and erased before a word was said leave nothing behind', async () => {
  const page = device();
  await page.keepText({ ...text, segments: [] });
  await page.keepText({ ...text, segments: [], notes: '' });
  assert.deepEqual(await page.find('user-a'), []);
});

test('the account deleted: a recorder closing just then does not write its words back', async () => {
  const page = device();
  await page.keepText(text);
  assert.equal(await page.deleteRecordingsOf('user-a'), 1);
  assert.equal(await page.keepText(text), false);
  assert.deepEqual([...page.items.keys()], ['gone:user-a']); // only the mark that refuses late writes
});

test('the account deleted while its first words are still being written: they go too, and nobody else\'s', async () => {
  const page = device();
  await page.keepText({ ...text, recordingId: 'rec_someone_else', owner: 'user-b' });
  const writing = page.keepText(text);
  await page.deleteRecordingsOf('user-a');
  await writing;
  assert.equal(await page.keepText(text), false);
  assert.deepEqual(await page.find('user-a'), []);
  assert.equal((await page.find('user-b')).length, 1);
});

test('the account deleted: the last audio of a recorder still closing is refused, here and in another tab', async () => {
  const page = device();
  const other = device(page.items);
  const uploaders = [page, other].map(tab => new tab.ChunkUploader({ recordingId: text.recordingId, owner: 'user-a' }));
  assert.equal(await page.deleteRecordingsOf('user-a'), 0); // nothing was saved yet
  for (const uploader of uploaders) { uploader.dispose(); await uploader.add({ ...chunk, blob: { type: 'audio/webm' } }); await uploader.saved; }
  assert.equal(await other.keepText(text), false);
  assert.deepEqual([...page.items.keys()].filter(key => !key.startsWith('claim:')), ['gone:user-a']);
  const uploader = new other.ChunkUploader({ recordingId: 'rec_someone_else', owner: 'user-b' });
  uploader.dispose();
  await uploader.add({ ...chunk, blob: { type: 'audio/webm' } });
  await uploader.saved;
  assert.deepEqual(await page.recordingsOf('user-b'), ['rec_someone_else']);
});

test('deleted or saved, late words do not bring it back', async () => {
  const page = device(new Map([['rec_12345678:1', chunk]]));
  await page.keepText(text);
  await page.deleteRecording(text.recordingId, 'user-a');
  assert.equal(await page.keepText(text), false);
  assert.deepEqual(await page.find('user-a'), []);
});

test('a recording in progress is not offered', async () => {
  const page = device();
  const letGo = page.holdRecording(text.recordingId);
  await page.keepText(text);
  assert.deepEqual(await page.find('user-a'), []);
  letGo();
  await settle();
  assert.equal((await page.find('user-a')).length, 1);
});

test('the audio goes only after its words are kept, and stays when nobody is left to keep them', async () => {
  for (const closed of [false, true]) {
    const page = device(new Map([['rec_12345678:1', chunk]]), { words: { 1: said } });
    let heldThen = null;
    const uploader = new page.ChunkUploader({ recordingId: text.recordingId, owner: 'user-a', onText: async () => { await settle(); heldThen = page.items.has('rec_12345678:1'); } });
    uploader.enqueue(chunk);
    if (closed) uploader.dispose();
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(heldThen, closed ? null : true);
    assert.equal(page.items.has('rec_12345678:1'), closed);
    uploader.dispose();
  }
});

test('the list and its results in words', () => {
  assert.equal(savedLabel({ text }).length, '1 min');
  assert.equal(savedLabel({ chunks: [chunk] }).length, 'Under a minute');
  assert.equal(savedResult({ saved: 1, uploaded: 1 }), 'Your lecture is saved.');
  assert.match(savedResult({ uploaded: 1, missing: 1 }), /still saved here/);
});
