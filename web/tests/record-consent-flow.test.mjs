// The recorder itself, clicked the way a browser clicks it (every onClick gets an event): with no saved consent for
// this account the permission screen shows and the microphone is never requested; ticking the box starts it. And a
// recorder that is closed while the browser asks for the microphone never records.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as recordConsent from '../lib/recordConsent.mjs';
import { mountComponent, settle } from './helpers/component.mjs';

function mount({ user = 'user-a', consentFor = [], permission = 'prompt' } = {}) {
  const store = new Map(consentFor.map(id => [`cordiaRecordConsent:${id}`, '1']));
  const calls = { mic: 0, started: 0 };
  const now = { user, permission };
  const tracks = [];
  const prompt = { wait: null }; // a promise: the browser's prompt is up until it resolves
  const upload = { wait: null };
  const saved = [];
  const waiting = { seqs: [] }; // chunks not transcribed yet
  const kept = new Map(); // what this device holds: recordingId -> { recordingId, owner, chunks }
  const device = {
    holdRecording: () => () => {},
    isSaving: () => false,
    keepText: async text => { kept.set(text.recordingId, { ...text, chunks: waiting.seqs.map(seq => ({ seq })) }); return !device.full; },
    forgetRecording: async id => { kept.delete(id); },
    unsentRecordings: async owner => [...kept.values()].filter(item => item.owner === owner && !device.full),
    full: false,
  };
  const page = mountComponent('LectureRecorder.js', {
    props: { onDone: lecture => saved.push(lecture) },
    modules: {
      '../lib/lectureRecorder': {
        ChunkedRecorder: class { start() { calls.started += 1; } stop() { return Promise.resolve(); } elapsed() { return 0; } },
        keepAwake: () => () => {}, levelMeter: () => () => {}, micPermission: async () => now.permission,
        openMicrophone: async () => {
          calls.mic += 1;
          await prompt.wait;
          const track = { readyState: 'live', stop() { track.readyState = 'ended'; } };
          tracks.push(track);
          return { getAudioTracks: () => [track], getTracks: () => [track] };
        },
        pickMimeType: () => 'audio/webm', recordingSupported: () => true,
        roomVoice: async stream => ({ stream, context: null, release: () => stream.getTracks().forEach(track => track.stop()) }),
      },
      '../lib/lectureFile': { fileKind: () => 'mp3', audioDuration: async () => 1, splitAudioFile: async () => [] },
      '../lib/lectureUploads': { ...device, ChunkUploader: class { pending() { return waiting.seqs; } dispose() {} drained() { return Promise.resolve(upload.wait).then(() => ({ ok: !waiting.seqs.length })); } } },
      '../lib/api': { apiFetch: async () => null, authHeaders: () => ({}), authOnlyHeaders: () => ({}), getUserId: () => now.user, openUpgrade() {} },
      '../lib/recordConsent.mjs': recordConsent,
      '../lib/browserStore.mjs': { onStudentReset: () => () => {}, studentSet: (area, key, value) => store.set(key, value), storeRemove() {} },
      '../lib/agentTargets.mjs': { agentAttrs: () => ({}) },
      '../lib/walkthrough': { walkthroughEvent() {} },
      '../lib/lectureText.mjs': { fallbackTitle: () => '', mergedSegments: () => [], transcriptText: () => 'A transcript that is long enough to be saved as a lecture.' },
      '../lib/notesDraft': { readDraft: () => '', writeDraft() {}, dropDraft() {} },
    },
    globals: {
      localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) },
      window: { addEventListener() {}, removeEventListener() {} },
      navigator: {},
      fetch: async () => ({ ok: false }),
      setInterval: () => 0,
      clearInterval() {},
    },
  });
  return {
    ...page, waiting, kept, device, calls, now, store, prompt, upload, saved,
    live: () => tracks.filter(track => track.readyState === 'live').length,
    shows: words => page.text().includes(words),
    box: () => page.all().find(node => node.props.type === 'checkbox'),
    async click(label) {
      const node = page.button(label);
      assert.ok(node, `there is a "${label}" button`);
      assert.ok(!node.props.disabled, `"${label}" is enabled`);
      page.press(node);
      await settle();
    },
  };
}

const PERMISSION = 'I have permission to record this lecture';

test('no saved consent: Record shows the permission screen and never requests the microphone', async () => {
  const page = mount();
  await page.click('Record');
  assert.ok(page.shows(PERMISSION));
  assert.equal(page.box().props.checked, false, 'the box is not ticked');
  assert.equal(page.button('Continue').props.disabled, true);
  assert.equal(page.calls.mic, 0);
});

test('ticking the box and Continue starts the recording and keeps the answer for this account', async () => {
  const page = mount();
  await page.click('Record');
  page.box().props.onChange({ target: { checked: true } });
  assert.equal(page.calls.mic, 0, 'ticking alone starts nothing');
  await page.click('Continue');
  assert.deepEqual(page.calls, { mic: 1, started: 1 });
  assert.deepEqual([...page.store.keys()], ['cordiaRecordConsent:user-a']);
});

test('saved consent for this account starts straight away', async () => {
  const page = mount({ consentFor: ['user-a'] });
  await page.click('Record');
  assert.deepEqual(page.calls, { mic: 1, started: 1 });
  assert.equal(page.live(), 1);
});

test("another account's consent, or the old shared answer, never applies", async () => {
  for (const user of ['user-b', '']) {
    const page = mount({ user, consentFor: ['user-a', 'anon'] });
    await page.click('Record');
    assert.ok(page.shows(PERMISSION), `asked as "${user}"`);
    assert.equal(page.calls.mic, 0);
  }
});

test('Try again after a blocked microphone checks consent again', async () => {
  const page = mount({ consentFor: ['user-a'], permission: 'denied' });
  await page.click('Record');
  assert.ok(page.shows('Turn the microphone on'));
  Object.assign(page.now, { user: 'user-b', permission: 'granted' });
  await page.click('Try again');
  assert.ok(page.shows(PERMISSION), 'a different account is asked');
  assert.equal(page.calls.mic, 0);
});

test('closed while the browser asks for the microphone: pressing Allow afterwards records nothing and lets it go', async () => {
  const page = mount({ consentFor: ['user-a'] });
  let allow;
  page.prompt.wait = new Promise(resolve => { allow = resolve; });
  await page.click('Record');
  assert.equal(page.calls.mic, 1, 'the prompt is up');
  page.unmount();
  allow();
  await settle();
  assert.equal(page.calls.started, 0);
  assert.equal(page.live(), 0, 'the microphone is released');
});

test('choosing a file to upload while the browser asks for the microphone cancels that recording', async () => {
  const page = mount({ consentFor: ['user-a'] });
  let allow;
  page.prompt.wait = new Promise(resolve => { allow = resolve; });
  await page.click('Record');
  page.all().find(node => node.props.type === 'file').props.onChange({ target: { files: [{ name: 'a.mp3' }] } });
  allow();
  await settle();
  assert.equal(page.calls.started, 0);
  assert.equal(page.live(), 0);
});

test('closed while the last part is transcribed (signed out, say): nothing is saved afterwards', async () => {
  for (const close of [true, false]) {
    const page = mount({ consentFor: ['user-a'] });
    let drained;
    page.upload.wait = new Promise(resolve => { drained = resolve; });
    await page.click('Record');
    await page.click('Stop');
    if (close) page.unmount();
    drained();
    await settle();
    assert.equal(page.saved.length, close ? 0 : 1);
  }
});

test('a double click on Record opens one microphone, not two', async () => {
  const page = mount({ consentFor: ['user-a'] });
  const record = page.button('Record');
  page.press(record);
  page.press(record);
  await settle();
  assert.deepEqual(page.calls, { mic: 1, started: 1 });
  assert.equal(page.live(), 1);
});

test('Stop with parts missing: closing keeps the recording on this device and goes back to Record', async () => {
  const page = mount({ consentFor: ['user-a'] });
  await page.click('Record');
  page.waiting.seqs = [3];
  await page.click('Stop');
  await page.click('Close, keep the audio on this device');
  assert.equal(page.kept.size, 1);
  assert.ok(page.shows('Your recording is kept.'));
  assert.ok(page.button('Record'));
  assert.deepEqual(page.saved, []);
});

test('Stop with parts missing and a device that could not keep them: the screen stays', async () => {
  const page = mount({ consentFor: ['user-a'] });
  await page.click('Record');
  page.waiting.seqs = [3];
  await page.click('Stop');
  page.device.full = true;
  await page.click('Close, keep the audio on this device');
  assert.ok(page.shows("It couldn't be kept on this device."));
  assert.ok(page.button('Try again'));
});

test('Stop after the sign-in expired: nothing is sent, and it is saved once the same student is back', async () => {
  const page = mount({ consentFor: ['user-a'] });
  await page.click('Record');
  page.now.user = '';
  await page.click('Stop');
  assert.ok(page.shows('Sign in again to save your lecture.'));
  assert.deepEqual(page.saved, []);
  page.now.user = 'user-a';
  await page.click('Try again');
  assert.equal(page.saved.length, 1);
});
