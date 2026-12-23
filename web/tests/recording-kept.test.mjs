// A lecture being recorded is only ended by Stop: Escape and a click outside shrink the New sheet to its pill, and the
// sheet stays mounted when a signed-in student goes to a public page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { mountComponent, settle } from './helpers/component.mjs';

async function recordingSheet() {
  const listeners = {};
  const page = mountComponent('NewSheet.js', {
    modules: {
      'next/router': { useRouter: () => ({ push() {} }) },
      '../lib/guideJobs': { useGuideJobs: () => [], startGuideJob() {}, dismissGuideJob() {} },
      '../lib/newSheet': { NEW_SHEET_EVENT: 'cordia:new' },
      '../lib/fileDrop': { useFileDropZone: () => false },
      '../lib/walkthrough': { walkthroughEvent() {} },
      '../lib/folders': { loadFolders: async () => null },
      '../lib/sheetClass.mjs': { classLoadResult: () => ({ folders: [], folderId: '', state: 'ready' }) },
      '../lib/api': { apiFetch: async () => null },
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
  return { ...page, fire, recorder, scrim: () => page.all().find(node => String(node.props.className).startsWith('c-scrim')) };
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

test('the sheet sits outside the shell under one key, so going Back to a public page keeps the recording', () => {
  const app = readFileSync(new URL('../pages/_app.js', import.meta.url), 'utf8');
  assert.match(app, /const newSheet = <NewSheet key="new-sheet" \/>;/);
  assert.match(app, /<ToastHost \/>\{signedIn && newSheet\}/, 'public pages, signed in');
  assert.match(app, /\n {6}\{newSheet\}\n/, 'the app');
  assert.doesNotMatch(readFileSync(new URL('../components/Layout.js', import.meta.url), 'utf8'), /NewSheet/, 'the shell unmounts there');
});
