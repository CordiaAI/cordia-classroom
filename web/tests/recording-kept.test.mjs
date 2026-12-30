// A lecture being recorded is only ended by Stop: Escape and a click outside shrink the New sheet to its pill, and the
// sheet stays mounted when a signed-in student goes to a public page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as crisisStay from '../lib/crisisStay.mjs';
import { mountComponent, settle } from './helpers/component.mjs';

async function recordingSheet({ props = {}, slow = null } = {}) {
  const notes = [];
  const listeners = {};
  const resets = new Set();
  let user = 'user-a';
  const pushed = [];
  const jobs = [];
  const forgotten = [];
  const page = mountComponent('NewSheet.js', {
    props,
    modules: {
      'next/router': { useRouter: () => ({ push: href => pushed.push(href) }) },
      '../lib/guideJobs': { useGuideJobs: () => [], startGuideJob: job => { jobs.push(job.title); return 'job'; }, dismissGuideJob() {} },
      '../lib/newSheet': { NEW_SHEET_EVENT: 'cordia:new', END_SHEET_EVENT: 'cordia:end-sheet' },
      '../lib/fileDrop': { useFileDropZone: () => false, unsupportedFileMessage: () => '' },
      '../lib/walkthrough': { walkthroughEvent() {} },
      '../lib/lectureUploads': { holdRecording: () => () => {}, forgetRecording: id => { forgotten.push(id); } },
      '../lib/folders': { loadFolders: async () => null },
      '../lib/sheetClass.mjs': { classLoadResult: () => ({ folders: [], folderId: '', state: 'ready' }) },
      '../lib/api': { apiFetch: () => slow || Promise.resolve(null), authHeaders: () => ({}), getUserId: () => user },
      '../lib/crisisStay.mjs': crisisStay,
      '../lib/browserStore.mjs': { onStudentReset: fn => { resets.add(fn); return () => resets.delete(fn); } },
      '../lib/guideCreate': { MAX_SOURCE_CHARS: 1e6, newRequestId: () => 'r', fileKey: file => file.name, baseName: name => name, combinedSource: items => items.map(item => item.text).join(' '), combinedPages: () => [], extractFileText: () => slow },
      '../lib/noteMeta.mjs': { heuristicTitle: () => 'T', sensibleTitle: title => title },
      '../lib/lectures': { localDate: () => '', saveLecture: () => slow, saveTranscriptNote: async note => { notes.push(note.title); return null; } },
    },
    globals: {
      window: {
        addEventListener: (type, fn) => { (listeners[type] ||= new Set()).add(fn); },
        removeEventListener: (type, fn) => listeners[type]?.delete(fn),
      },
      document: { activeElement: null },
    },
  });
  const fire = (type, event) => { [...(listeners[type] || [])].forEach(fn => fn({ type, ...event })); page.render(); };
  const recorder = () => page.all().find(node => node.type === 'LectureRecorder');
  fire('cordia:new', { detail: { mode: 'record' } });
  await settle();
  return { ...page, fire, recorder, pushed, jobs, notes, forgotten, signIn: next => { user = next; resets.forEach(fn => fn()); page.render(); }, scrim: () => page.all().find(node => String(node.props.className).startsWith('c-scrim')) };
}

test('Escape during a recording minimizes it, again and again, and never closes it', async () => {
  const page = await recordingSheet();
  page.recorder().props.onActiveChange(true);
  page.render();
  for (let i = 0; i < 2; i += 1) {
    page.fire('keydown', { key: 'Escape' });
    assert.ok(page.recorder(), 'the recorder is still there');
    assert.match(page.scrim().props.className, /is-minimized/);
  }
});

test('a click outside during a recording minimizes it too', async () => {
  const page = await recordingSheet();
  page.recorder().props.onActiveChange(true);
  page.press(page.scrim());
  assert.ok(page.recorder());
  assert.match(page.scrim().props.className, /is-minimized/);
  assert.equal(page.button('Back'), undefined, 'and there is no Back while recording');
});

test('with nothing recording, Escape still closes the sheet', async () => {
  const page = await recordingSheet();
  page.fire('keydown', { key: 'Escape' });
  assert.equal(page.render(), null);
});

const later = () => { let done; const promise = new Promise(resolve => { done = resolve; }); return { promise, done }; };

test('a guide still being read when the sheet is closed never takes over a recording started since', async () => {
  const file = later();
  const page = await recordingSheet({ slow: file.promise });
  page.fire('cordia:new', { detail: { mode: 'upload' } });
  await settle(); // the class list
  const input = page.all().find(node => node.type === 'input' && node.props.type === 'file');
  input.props.onChange({ target: { files: [{ name: 'week1.pdf', type: 'application/pdf' }] } });
  page.press(page.button('Make guide'));
  page.press(page.button('Close'));
  page.fire('cordia:new', { detail: { mode: 'record' } });
  page.recorder().props.onActiveChange(true);
  file.done({ text: 'Enough text to build a study guide from.', pages: [] });
  await settle();
  assert.equal(page.jobs.length, 1, 'the guide still builds, at the top right');
  assert.ok(page.recorder(), 'and the recording goes on');
});

test('a lecture still being saved when the next one starts never closes it', async () => {
  const save = later();
  const page = await recordingSheet({ slow: save.promise });
  page.recorder().props.onDone({ title: 'First', transcript: 'words' });
  page.press(page.button('Close'));
  page.fire('cordia:new', { detail: { mode: 'record' } });
  page.recorder().props.onActiveChange(true);
  page.render();
  save.done({ lecture: { id: 'l1' } });
  await settle();
  assert.ok(page.recorder());
  assert.deepEqual(page.pushed, [], 'nor takes the student off the page');
});

test('a lecture saved with the sheet still open opens its page', async () => {
  const page = await recordingSheet({ slow: Promise.resolve({ lecture: { id: 'l1' } }) });
  page.recorder().props.onDone({ title: 'First', transcript: 'words' });
  await settle();
  assert.equal(page.render(), null);
  assert.deepEqual(page.pushed, ['/lecture/l1']);
});

test('the words kept on the device go once the lecture is saved, and stay when nothing could save it or parts are missing', async () => {
  for (const [result, partial, gone] of [[{ lecture: { id: 'l1' } }, false, ['rec_1']], [{ lecture: { id: 'l1' } }, true, []], [null, false, []]]) {
    const page = await recordingSheet({ slow: Promise.resolve(result) });
    page.recorder().props.onDone({ title: 'First', transcript: 'words', recordingId: 'rec_1', partial });
    await settle();
    assert.deepEqual(page.forgotten, gone);
  }
});

test('a lecture being saved is only ever written under the account that recorded it', async () => {
  for (const [next, written] of [['user-b', 0], ['user-a', 1]]) {
    const save = later();
    const page = await recordingSheet({ slow: save.promise });
    page.recorder().props.onDone({ title: 'First', transcript: 'A transcript long enough to build from.' });
    page.signIn('');
    page.signIn(next);
    save.done(null); // that save failed: the fallbacks are a note, then a guide
    await settle();
    assert.deepEqual([page.notes.length, page.jobs.length], [written, written], next);
  }
});

test('New opened again while a lecture is being saved: the sheet still closes when its page opens', async () => {
  const save = later();
  const page = await recordingSheet({ slow: save.promise });
  page.recorder().props.onDone({ title: 'First', transcript: 'words' });
  page.render(); // the build card is up
  page.fire('cordia:new', { detail: { mode: 'record' } });
  save.done({ lecture: { id: 'l1' } });
  await settle();
  assert.equal(page.render(), null);
  assert.deepEqual(page.pushed, ['/lecture/l1']);
});

test('an expired sign-in keeps recording, also after the same student signs in again; another account ends it', async () => {
  const page = await recordingSheet();
  page.recorder().props.onActiveChange(true);
  page.render();
  page.signIn('');
  assert.ok(page.recorder(), 'expired');
  page.signIn('user-a');
  assert.ok(page.recorder(), 'signed in again');
  page.signIn('user-b');
  assert.equal(page.render(), null, 'someone else');
});

test('a recording started after the sign-in expired survives the same student signing in again', async () => {
  const page = await recordingSheet();
  page.signIn('');
  page.fire('cordia:new', { detail: { mode: 'record' } });
  page.recorder().props.onActiveChange(true);
  page.render();
  page.signIn('user-a');
  assert.ok(page.recorder());
});

test('signing out on purpose ends the recording', async () => {
  const page = await recordingSheet();
  page.recorder().props.onActiveChange(true);
  page.render();
  page.fire('cordia:end-sheet');
  assert.equal(page.render(), null);
  for (const [file, before] of [['../lib/signOut.js', 'clearAuth();'], ['../lib/ageCheck.js', 'clearAuth();'], ['../pages/settings.js', 'clearAuth();']]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const at = source.indexOf('endNewSheet();');
    assert.ok(at > 0 && at < source.indexOf(before, at), `${file} ends it before the account goes`);
  }
});

test('a new note still being made never closes a recording started meanwhile', async () => {
  const note = later();
  const page = await recordingSheet({ slow: note.promise });
  page.fire('cordia:new', { detail: {} });
  await settle();
  page.all().find(node => node.props.onNote).props.onNote();
  page.all().find(node => node.props.onPick).props.onPick('record');
  page.recorder().props.onActiveChange(true);
  page.render();
  note.done({ guide: { id: 'g1' } });
  await settle();
  assert.ok(page.recorder());
  assert.deepEqual(page.pushed, []);
});

test('signed out with nothing recording: the sheet closes', async () => {
  const page = await recordingSheet();
  page.signIn('');
  assert.equal(page.render(), null);
});

test('on a public page only a recording keeps the sheet open', async () => {
  for (const recording of [true, false]) {
    const props = { inApp: true };
    const page = await recordingSheet({ props });
    page.recorder().props.onActiveChange(recording);
    page.render();
    props.inApp = false;
    page.render();
    assert.equal(Boolean(page.render()), recording);
  }
});

test('the sheet sits outside the shell under one key, so going Back to a public page keeps the recording', () => {
  const app = readFileSync(new URL('../pages/_app.js', import.meta.url), 'utf8');
  assert.match(app, /const newSheet = <NewSheet key="new-sheet" inApp=\{!isLoginPage\} \/>;/);
  assert.match(app, /<ToastHost \/>\{usedApp && newSheet\}/, 'public pages, whatever has become of the sign-in');
  assert.match(app, /\n {6}\{newSheet\}\n/, 'the app');
  assert.doesNotMatch(readFileSync(new URL('../components/Layout.js', import.meta.url), 'utf8'), /NewSheet/, 'the shell unmounts there');
});
