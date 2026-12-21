// TU4a round 7: one recording is uploaded and transcribed once even with two tabs open (the claim, the server save by
// recording id), the Delete account note and its deletion, the recordings sheet's focus and its sign-out note.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAIM_TTL_MS, claimFree, claimKey, heldElsewhere, isClaimRecord, lockName, takeWebLock, touchOwnClaimIn } from '../lib/recordingLock.mjs';
import { deleteNote, keptLine, uploadedLine } from '../lib/recordingPrompt.mjs';
import { createLectureLibrary } from '../lib/server/lectureLibrary.mjs';
import { fakeMeterStore } from './helpers/meter-fake.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = file => readFileSync(join(web, file), 'utf8');

// A browser's Web Locks, shared by its tabs: ifAvailable requests only (what the claim uses), held until released.
function lockManager() {
  const held = new Set();
  return {
    held,
    async request(name, options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try { return await callback({ name }); } finally { held.delete(name); }
    },
    async query() { return { held: [...held].map(name => ({ name })) }; },
  };
}

test('claim (Web Locks): the first tab to take a recording keeps it; the other gets null until it is released', async () => {
  const locks = lockManager();
  const first = await takeWebLock(locks, 'rec_abc12345');
  assert.equal(typeof first, 'function');
  assert.equal(await takeWebLock(locks, 'rec_abc12345'), null, 'a second tab is refused');
  assert.ok(await takeWebLock(locks, 'rec_other678'), 'another recording is its own claim');
  first();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(typeof (await takeWebLock(locks, 'rec_abc12345')), 'function', 'free again once released');
});

test('claim (Web Locks): two tabs pressing Upload now at the same moment: exactly one sends', async () => {
  const locks = lockManager();
  const sent = [];
  const tab = async name => {
    const release = await takeWebLock(locks, 'rec_race1234');
    if (!release) return 'elsewhere';
    sent.push(name);
    await new Promise(resolve => setTimeout(resolve, 20));
    release();
    return 'sent';
  };
  const outcomes = await Promise.all([tab('tab 1'), tab('tab 2')]);
  assert.deepEqual(outcomes.sort(), ['elsewhere', 'sent']);
  assert.equal(sent.length, 1);
});

test('claim (marker fallback): its own, absent and stale markers can be taken; another tab\'s fresh one cannot', () => {
  const now = 1_000_000;
  assert.equal(claimFree(undefined, { tab: 'a', now }), true);
  assert.equal(claimFree({ tab: 'a', at: now }, { tab: 'a', now }), true, 'its own');
  assert.equal(claimFree({ tab: 'b', at: now - 5000 }, { tab: 'a', now }), false, 'another tab, fresh');
  assert.equal(claimFree({ tab: 'b', at: now - CLAIM_TTL_MS - 1 }, { tab: 'a', now }), true, 'another tab that stopped refreshing it');
});

test('held elsewhere: a recording live or uploading in another tab is not offered here (Web Locks and markers)', () => {
  const now = 1_000_000;
  const mine = new Set(['rec_mine0001']);
  const viaLocks = heldElsewhere({ lockNames: [lockName('rec_paused01'), lockName('rec_mine0001'), 'unrelated'], tab: 'a', now, heldHere: mine });
  assert.deepEqual([...viaLocks], ['rec_paused01'], 'its own claim is not "elsewhere"');
  const items = [
    { key: claimKey('rec_paused01'), tab: 'b', at: now - 3000 },
    { key: claimKey('rec_dead0001'), tab: 'b', at: now - CLAIM_TTL_MS - 5 },
    { key: claimKey('rec_mine0001'), tab: 'a', at: now },
    { key: 'rec_mine0001:0', recordingId: 'rec_mine0001', owner: 'x' },
  ];
  const viaMarkers = heldElsewhere({ lockNames: null, items, tab: 'a', now, heldHere: mine });
  assert.deepEqual([...viaMarkers], ['rec_paused01'], 'a dead tab\'s marker has expired; chunks are not markers');
  assert.equal(items.filter(isClaimRecord).length, 3);
});

test('wiring: a live recorder holds its claim for as long as it lives; a resume upload claims, reads again, saves with the id', () => {
  const uploads = read('lib/lectureUploads.js');
  assert.match(uploads, /if \(claim\) claimRecording\(recordingId\)/);
  assert.match(uploads, /this\.releaseClaim\?\.\(\)/, 'released at dispose');
  assert.match(uploads, /elsewhere\.has\(item\.recordingId\)/, 'a recording held in another tab is never listed');
  const resume = read('lib/lectureResume.js');
  assert.match(resume, /const release = await claimRecording\(recordingId\)/);
  assert.match(resume, /if \(!release\) \{ result\.elsewhere \+= 1; continue; \}/);
  assert.match(resume, /unsentRecordings\(owner, \{ includeLive: true \}\)\)\.find\(/, 'the chunks are read again under the claim');
  assert.match(resume, /recording_id: recordingId/);
  assert.match(resume, /claim: false/);
  assert.match(read('components/LectureRecorder.js'), /recordingId,\n\s*\}\);/, 'a live recording saves under its id too');
  assert.match(read('components/NewSheet.js'), /recording_id: recordingId/);
});

test('words: the other-tab line, the kept line', () => {
  assert.equal(uploadedLine({ elsewhere: 1 }), 'Another tab is already uploading it.');
  assert.equal(uploadedLine({ elsewhere: 1, saved: 1, uploaded: 1 }), 'Uploaded. Your lecture is in Lectures.');
  assert.equal(keptLine(), "Couldn't upload. It's kept for next time you sign in.");
});

// ---- the server: one recording, one lecture ----
const USER = '11111111-2222-4333-8444-555555555555';
const LECTURE = 'c0000000-0000-4000-8000-000000000001';
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const AUTH = `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: USER })}.sig`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const TEXT = 'Today we cover the Krebs cycle, which turns acetyl groups into carbon dioxide and energy carriers.';

function serverWorld({ existing = [] } = {}) {
  const state = { urls: [], inserts: [], ai: 0 };
  const meterStore = fakeMeterStore();
  const fetch = async (url, init = {}) => {
    const metered = meterStore.handle(url, init);
    if (metered) return metered;
    const method = init.method || 'GET';
    state.urls.push(`${method} ${url}`);
    if (url === 'https://api.example.com/billing/status') return json({ plan: 'free' });
    if (url === 'https://api.openai.com/v1/chat/completions') { state.ai += 1; return json({ choices: [{ message: { content: '{}' } }] }); }
    if (url.startsWith('https://api.example.com/smart_notes')) return json({ note: { id: 'note-1' } });
    if (url.startsWith('https://db.example.co/rest/v1/lectures') && method === 'POST') { const body = JSON.parse(init.body); state.inserts.push(body); return json([{ id: LECTURE, ...body }], 201); }
    if (url.startsWith('https://db.example.co/rest/v1/lectures?user_id=') && url.includes('analysis-%3E%3Erecording_id=eq.') || url.includes('analysis->>recording_id=eq.')) {
      const id = decodeURIComponent(url.match(/recording_id=eq\.([^&]+)/)[1]);
      return json(existing.filter(row => row.analysis.recording_id === id).map(({ id: rowId, title }) => ({ id: rowId, title })));
    }
    if (url.startsWith('https://db.example.co/rest/v1/lecture_todos') && method === 'POST') return json(null, 201);
    if (url.startsWith('https://db.example.co/rest/v1/lectures?id=eq.')) return method === 'GET' ? json([]) : json(null, 204);
    throw new Error(`unexpected ${method} ${url}`);
  };
  const library = createLectureLibrary({
    env: { NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', OPENAI_API_KEY: 'sk' },
    fetch, today: () => new Date('2026-10-17T15:00:00Z'),
  });
  return { library, state };
}

test('server: a lecture saved with a recording id keeps the id; the same id again returns that lecture, before any AI', async () => {
  const first = serverWorld();
  const saved = await first.library.save(AUTH, { transcript: TEXT, recording_id: 'rec_abcdef123456', source: 'recording' });
  assert.equal(saved.status, 200);
  assert.equal(first.state.inserts[0].analysis.recording_id, 'rec_abcdef123456');

  // The second save (a second tab, or a retry after a timeout) finds it.
  const stored = [{ id: LECTURE, title: 'Krebs', analysis: { recording_id: 'rec_abcdef123456' } }];
  const second = serverWorld({ existing: stored });
  const again = await second.library.save(AUTH, { transcript: TEXT, recording_id: 'rec_abcdef123456' });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, { lecture: { id: LECTURE, title: 'Krebs' }, duplicate: true });
  assert.equal(second.state.inserts.length, 0, 'nothing inserted');
  assert.equal(second.state.ai, 0, 'no AI call for a duplicate');
  assert.ok(second.state.urls.some(url => url.includes(`user_id=eq.${USER}`) && url.includes('recording_id')), 'looked up for this student only');
});

test('server: no recording id, or an invalid one, saves as before (no lookup)', async () => {
  for (const body of [{ transcript: TEXT }, { transcript: TEXT, recording_id: 'x' }, { transcript: TEXT, recording_id: 'bad id with spaces' }]) {
    const world = serverWorld();
    const saved = await world.library.save(AUTH, body);
    assert.equal(saved.status, 200);
    assert.equal(world.state.urls.some(url => url.includes('recording_id')), false);
    assert.equal(world.state.inserts[0].analysis.recording_id, undefined);
  }
});

// ---- Delete account ----
test('Delete account: the confirm names the unsent recordings on this device, singular and plural; none, no line', () => {
  assert.equal(deleteNote(1), 'Your 1 unsent recording on this device will also be deleted.');
  assert.equal(deleteNote(2), 'Your 2 unsent recordings on this device will also be deleted.');
  assert.equal(deleteNote(12), 'Your 12 unsent recordings on this device will also be deleted.');
  assert.equal(deleteNote(0), '');
});

test('Delete account wiring: the note shows for this account\'s recordings; deleting the account deletes them, then signs out', () => {
  const settings = read('pages/settings.js');
  assert.match(settings, /recordingsOf\(owner\)/);
  assert.match(settings, /\{unsentHere > 0 && <p className="delete-unsent" data-delete-unsent>\{deleteNote\(unsentHere\)\}<\/p>\}/);
  const at = settings.indexOf('if (data?.deleted) {');
  assert.ok(at > 0);
  const block = settings.slice(at, at + 400);
  assert.ok(block.indexOf('deleteRecordingsOf(owner)') > 0 && block.indexOf('deleteRecordingsOf(owner)') < block.indexOf('clearAuth()'), 'deleted before the sign-out clears');
  const uploads = read('lib/lectureUploads.js');
  assert.match(uploads, /item\.owner === owner && item\.recordingId/, 'only this account\'s chunks');
});

// ---- the recordings sheet ----
test('recordings sheet: focus goes in, Tab stays in, Esc is Later, focus returns (lib/useDialogFocus.js); a failed sign-out upload says so', () => {
  const prompt = read('components/RecordingsPrompt.js');
  assert.match(prompt, /useDialogFocus\(dialogRef, \(\) => \{ if \(!busy\) close\('keep'\); \}, Boolean\(ask\)\)/);
  assert.match(prompt, /ref=\{dialogRef\} tabIndex=\{-1\}/);
  assert.match(prompt, /<button ref=\{firstRef\} type="button" className="c-btn c-btn--secondary"/, 'the first button is where focus lands');
  assert.match(prompt, /data-dialog-start id="rec-ask-title"/, 'the heading is the dialog\'s start for the hook, so Tab from the first button goes on to the next');
  assert.match(prompt, /useEffect\(\(\) => \{ if \(ask\) firstRef\.current\?\.focus/, 'focus moves to the first button after the sheet has mounted');
  assert.match(prompt, /document\.addEventListener\('focusin', hold, true\)/, 'and is held there while the sheet is the top dialog');
  assert.match(prompt, /setDone\(keptLine\(\)\)/);
});

// ---- review 7: a marker another tab took over is not deleted by the old owner's release ----
function fakeStore(initial) {
  const rows = new Map(initial.map(item => [item.key, item]));
  return {
    rows,
    get: key => { const request = { result: rows.get(key) }; queueMicrotask(() => request.onsuccess?.()); return request; },
    put: item => rows.set(item.key, item),
    delete: key => rows.delete(key),
  };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('marker fallback: release deletes only this tab\'s own marker, and the heartbeat refreshes only its own', async () => {
  const key = claimKey('rec_abcdef123456');
  // Its own: the release removes it; the heartbeat refreshes it.
  let store = fakeStore([{ key, tab: 'A', at: 1 }]);
  touchOwnClaimIn(store, { recordingId: 'rec_abcdef123456', tab: 'A', drop: false, now: 99 });
  await tick();
  assert.deepEqual(store.rows.get(key), { key, tab: 'A', at: 99 });
  touchOwnClaimIn(store, { recordingId: 'rec_abcdef123456', tab: 'A', drop: true, now: 100 });
  await tick();
  assert.equal(store.rows.has(key), false);
  // Taken over by tab B (A slept past the TTL): A's release and heartbeat leave B's marker exactly as it is.
  store = fakeStore([{ key, tab: 'B', at: 50 }]);
  touchOwnClaimIn(store, { recordingId: 'rec_abcdef123456', tab: 'A', drop: true, now: 100 });
  touchOwnClaimIn(store, { recordingId: 'rec_abcdef123456', tab: 'A', drop: false, now: 100 });
  await tick();
  assert.deepEqual(store.rows.get(key), { key, tab: 'B', at: 50 });
  // No marker at all: nothing is written back by a heartbeat.
  store = fakeStore([]);
  touchOwnClaimIn(store, { recordingId: 'rec_abcdef123456', tab: 'A', drop: false, now: 100 });
  await tick();
  assert.equal(store.rows.size, 0);
  assert.match(read('lib/lectureUploads.js'), /touchOwnClaimIn\(store, \{ recordingId, tab: TAB, drop, now: Date\.now\(\) \}\)/, 'the upload code uses it for both');
  assert.doesNotMatch(read('lib/lectureUploads.js'), /remove\(claimKey\(/, 'no blind delete of a marker');
});

// ---- review 7: analyzing a lecture keeps its recording id ----
test('server: a lecture saved with no AI and analysed later keeps its recording id; saving again returns it (duplicate, no second transcription)', async () => {
  const row = { id: LECTURE, title: 'Krebs', folder_id: null, lecture_date: '2026-10-17', transcript: TEXT, segments: [], analysis: null };
  let ai = 0;
  const inserts = [];
  const meterStore = fakeMeterStore();
  const fetch = async (url, init = {}) => {
    const metered = meterStore.handle(url, init);
    if (metered) return metered;
    const method = init.method || 'GET';
    if (url === 'https://api.example.com/billing/status') return json({ plan: 'free' });
    if (url === 'https://api.example.com/folders') return json({ folders: [] });
    if (url === 'https://api.openai.com/v1/chat/completions') {
      ai += 1;
      return json({ choices: [{ message: { content: JSON.stringify({ title: 'Krebs', summary: ['The Krebs cycle.'], watch_for: [], todos: [], outline: [{ heading: 'Krebs', at_ms: 0, points: ['Acetyl groups'] }], terms: [], questions: [] }) } }] });
    }
    if (url.startsWith('https://api.example.com/smart_notes')) return json({ note: { id: 'note-1' } });
    if (url.startsWith('https://db.example.co/rest/v1/lectures') && method === 'POST') { const body = JSON.parse(init.body); row.analysis = body.analysis; inserts.push(body); return json([{ ...row }], 201); }
    if (url.includes('analysis->>recording_id=eq.') || url.includes('analysis-%3E%3Erecording_id=eq.')) {
      const id = decodeURIComponent(url.match(/recording_id=eq\.([^&]+)/)[1]);
      return json(row.analysis?.recording_id === id ? [{ id: row.id, title: row.title }] : []);
    }
    if (url.startsWith('https://db.example.co/rest/v1/lecture_todos')) return method === 'POST' ? json(null, 201) : json([]);
    if (url.startsWith(`https://db.example.co/rest/v1/lectures?id=eq.${LECTURE}`)) {
      if (method === 'PATCH') { row.analysis = JSON.parse(init.body).analysis; return json(null, 204); }
      return json([{ ...row }]);
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const env = { NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' };
  const make = key => createLectureLibrary({ env: { ...env, OPENAI_API_KEY: key }, fetch, today: () => new Date('2026-10-17T15:00:00Z') });

  // Saved without AI (no key): analysed false, the id is kept.
  const saved = await make('').save(AUTH, { transcript: TEXT, recording_id: 'rec_abcdef123456', source: 'recording' });
  assert.equal(saved.status, 200);
  assert.equal(row.analysis.analyzed, false);
  assert.equal(row.analysis.recording_id, 'rec_abcdef123456');
  // Analysed later (the AI now runs): the stored analysis keeps the id.
  const library = make('sk');
  const analysed = await library.analyze(AUTH, { id: LECTURE });
  assert.equal(analysed.status, 200);
  assert.equal(row.analysis.analyzed, true, 'the AI ran and its notes are stored');
  assert.equal(row.analysis.recording_id, 'rec_abcdef123456', 'the recording id survives analyze');
  assert.equal(analysed.body.analysis.recording_id, 'rec_abcdef123456');
  // A retry or a second tab saves the same recording: the same lecture, no insert, no second transcription.
  const aiBefore = ai;
  const again = await library.save(AUTH, { transcript: TEXT, recording_id: 'rec_abcdef123456', source: 'recording' });
  assert.deepEqual(again.body, { lecture: { id: LECTURE, title: 'Krebs' }, duplicate: true });
  assert.equal(inserts.length, 1, 'one lecture only');
  assert.equal(ai, aiBefore, 'no AI call for the duplicate');
});
