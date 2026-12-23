// The recorder itself, clicked the way a browser clicks it (every onClick gets an event): with no saved consent for
// this account the permission screen shows and the microphone is never requested; ticking the box starts it.
// Runs the real component with a small stand-in for React's hooks, because these tests have no DOM.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import * as recordConsent from '../lib/recordConsent.mjs';

const require = createRequire(import.meta.url);
const babel = require('next/dist/compiled/babel/core');
const { code } = babel.transformSync(readFileSync(new URL('../components/LectureRecorder.js', import.meta.url), 'utf8'), {
  babelrc: false,
  configFile: false,
  presets: [[require('next/dist/compiled/babel/preset-react'), { runtime: 'classic', pragma: 'h' }]],
  plugins: [require('next/dist/compiled/babel/plugin-transform-modules-commonjs')],
});

const event = target => ({ type: 'click', target, preventDefault() {}, stopPropagation() {} });
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); };

function mount({ user = 'user-a', consentFor = [], permission = 'prompt' } = {}) {
  const store = new Map(consentFor.map(id => [`cordiaRecordConsent:${id}`, '1']));
  const calls = { mic: 0, started: 0 };
  const now = { user, permission };
  const localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) };

  const slots = [];
  let at = 0;
  let queued = [];
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]));
  const react = {
    useState(initial) { const i = at++; if (!(i in slots)) slots[i] = initial; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial) { const i = at++; slots[i] ||= { current: initial }; return slots[i]; },
    useMemo(make) { at += 1; return make(); },
    useEffect(run, deps) { const i = at++; if (changed(slots[i], deps)) queued.push(run); slots[i] = deps; },
  };
  const track = { readyState: 'live' };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const modules = {
    react,
    '../lib/lectureRecorder': {
      ChunkedRecorder: class { start() { calls.started += 1; } stop() { return Promise.resolve(); } elapsed() { return 0; } },
      keepAwake: () => () => {}, levelMeter: () => () => {}, micPermission: async () => now.permission,
      openMicrophone: async () => { calls.mic += 1; return stream; },
      pickMimeType: () => 'audio/webm', recordingSupported: () => true, roomVoice: async () => ({ stream, context: null, release() {} }),
    },
    '../lib/lectureUploads': { ChunkUploader: class { dispose() {} } },
    '../lib/api': { apiFetch: async () => null, authHeaders: () => ({}), authOnlyHeaders: () => ({}), getUserId: () => now.user, openUpgrade() {} },
    '../lib/recordConsent.mjs': recordConsent,
    '../lib/browserStore.mjs': { onStudentReset: () => () => {}, studentSet: (area, key, value) => store.set(key, value) },
    '../lib/agentTargets.mjs': { agentAttrs: () => ({}) },
    '../lib/walkthrough': { walkthroughEvent() {} },
    '../lib/lectureText.mjs': { fallbackTitle: () => '', mergedSegments: () => [], transcriptText: () => '' },
  };
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const load = name => modules[name] || new Proxy({ __esModule: true }, { get: (target, key) => target[key] ?? (key === 'default' ? 'stub' : `stub-${String(key)}`) });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'h', 'localStorage', 'window', 'navigator', 'fetch', 'setInterval', code)(
    load, module, module.exports, h, localStorage, { addEventListener() {}, removeEventListener() {} }, {}, async () => ({ ok: false }), () => 0);

  function render() {
    let tree;
    for (let pass = 0; pass < 5; pass += 1) {
      at = 0;
      tree = module.exports.default({});
      const effects = queued;
      queued = [];
      if (!effects.length) break;
      effects.forEach(run => run());
    }
    return tree;
  }
  const all = (node, found = []) => {
    if (Array.isArray(node)) node.forEach(child => all(child, found));
    else if (node?.props) { found.push(node); all(node.children, found); }
    return found;
  };
  const text = node => (Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.children) : typeof node === 'string' ? node : '');
  const button = label => all(render()).find(node => node.type === 'button' && text(node) === label);
  return {
    calls, now, store, button,
    shows: words => text(render()).includes(words),
    box: () => all(render()).find(node => node.props.type === 'checkbox'),
    async click(label) {
      const node = button(label);
      assert.ok(node, `there is a "${label}" button`);
      assert.ok(!node.props.disabled, `"${label}" is enabled`);
      node.props.onClick(event(node));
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
