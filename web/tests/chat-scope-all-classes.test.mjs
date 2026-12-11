// H1b (Jude 2026-12-11) on S1's chat scope: under "All classes" the composer sends no guide at all, not the last one opened
// (cordiaLastGuide), not the first. "How are you today" then gets a plain reply with no material and no "Based on" chip.
// S1's picker (lib/chatScope.mjs) replaces H1b's composerMaterial.mjs: nothing but the picker picks material in the chat page
// and a class's composer. This runs the hook's real request code and the chat page's real new-chat call (their source text,
// run here with stub inputs), so a change to either shows up here. A picked class sends the class; a picked guide sends the guide.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChatStore } from '../lib/chatStore.mjs';
import { requestClass, scopedKey } from '../lib/chatScope.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const HOOK = read('lib/useTutorChat.js');
const HOME = read('pages/home.js');

const MUSIC = { id: 'g-music', folder_id: 'c-music', title: 'Music Appreciation Final', kind: 'guide', key: 'guide:g-music' };
const BIO = { id: 'g-bio', folder_id: 'c-bio', title: 'Biology 1', kind: 'guide', key: 'guide:g-bio' };
const GUIDES = [MUSIC, BIO];

// Run source text with some names given and every other name harmless (a Proxy scope for `with`).
function run(code, given) {
  const scope = new Proxy(given, {
    has: (target, name) => typeof name === 'string' && (name in target || !(name in globalThis)),
    get: (target, name) => (name === Symbol.unscopables ? undefined : name in target ? target[name] : undefined),
  });
  return new Function('scope', `with (scope) { return (${code}); }`)(scope);
}

// What /chat carries: the hook's own body literal (up to the fields that are not material) with the picker's state.
function chatBody({ classId = '', pickerGuide = '', attached = false, lastGuideId = MUSIC.id }) {
  const start = HOOK.indexOf('...(material?.kind === \'guide\' ? { guide_id: material.id } : {}),');
  const end = HOOK.indexOf('assignment_key:', start);
  const literal = `{\n${HOOK.slice(start, end)}\n}`;
  const attachments = attached ? [{ title: 'notes.pdf', content: 'pasted', pasted: true }] : [];
  const materials = [...GUIDES.filter(item => !classId || item.folder_id === classId || item.id === pickerGuide), ...(attached ? [{ kind: 'attachment', key: 'attachment', title: 'notes.pdf' }] : [])];
  // The hook: contextKey from the picker alone (scoped), material found among those on offer. cordiaLastGuide is not an input.
  const key = scopedKey({ guideId: pickerGuide, attached });
  const material = materials.find(item => item.key === key);
  return run(literal, {
    material, attachments, scoped: true, needsTargetClass: false, targetClassId: '', scopeClassId: classId, scopeGuideId: pickerGuide,
    requestClass, pastedTextField: () => ({}), retainContext: '', skillOverride: '', savedMode: '', autoSkill: '', current: {}, lastGuideId,
  });
}

// What POST /chats carries: the chat page's own startChat call for the first message.
async function startBody({ classId = '', pickerGuide = '', lastGuideId = MUSIC.id }) {
  const call = HOME.slice(HOME.indexOf('await startChat({'), HOME.indexOf('\n', HOME.indexOf('await startChat({')));
  const expression = call.replace('await startChat(', '').replace(/\);?$/, '');
  const material = pickerGuide ? GUIDES.find(item => item.id === pickerGuide) : undefined;
  const posted = [];
  const request = async (path, options = {}) => {
    if (path === '/chats' && options.method === 'POST') {
      posted.push(JSON.parse(options.body));
      return { chat: { id: 'c-new', live: true }, session: { id: 's-1', messages: [], conversation_version: 5 }, httpStatus: 200 };
    }
    return path.startsWith('/chats') ? { chats: [], editable: true, httpStatus: 200 } : { guides: [], httpStatus: 200 };
  };
  const store = createChatStore({ request, identify: () => 'user-a' });
  const args = run(expression, { session: { id: 's-1' }, material, classId, tutor: { scopeGuideId: pickerGuide }, lastGuideId });
  await store.start(args);
  assert.equal(posted.length, 1);
  return posted[0];
}

test('All classes on the chat home: /chat has no guide_id, note_id, context or class_id, even with a last-opened guide', () => {
  const sent = chatBody({ classId: '', lastGuideId: MUSIC.id });
  for (const field of ['guide_id', 'note_id', 'context_title', 'context_url']) assert.equal(field in sent, false, field);
  assert.equal(sent.class_id, undefined);
  assert.equal(chatBody({ classId: '', lastGuideId: '' }).class_id, undefined);
});

test('All classes on the chat home: POST /chats has guide_id null and unfiled true, even with cordiaLastGuide set', async () => {
  for (const lastGuideId of [MUSIC.id, BIO.id, '']) {
    const posted = await startBody({ classId: '', lastGuideId });
    assert.equal(posted.guide_id, null);
    assert.equal(posted.class_id, null);
    assert.equal(posted.unfiled, true);
  }
});

test('the last-opened guide (cordiaLastGuide) is only the panel\'s fallback: the chat page and a class composer never read it', () => {
  const effect = HOOK.indexOf('if (scoped) return;');
  assert.ok(effect > 0, 'the scoped early return is in the preferred-material effect');
  assert.equal(HOOK.indexOf('lastGuide()'), HOOK.lastIndexOf('lastGuide()'), 'one use');
  assert.ok(HOOK.indexOf('lastGuide()') > effect, 'and it is after that return');
  assert.match(HOME, /freshOnSend: true,\s*scopeClassId: classId,/);
});

test('a picked class sends the class (the class\'s composer picks no guide for the student)', async () => {
  const sent = chatBody({ classId: 'c-bio', lastGuideId: BIO.id });
  assert.equal(sent.class_id, 'c-bio');
  for (const field of ['guide_id', 'note_id', 'context_title']) assert.equal(field in sent, false, field);
  const posted = await startBody({ classId: 'c-bio' });
  assert.deepEqual([posted.guide_id, posted.class_id, posted.unfiled], [null, 'c-bio', undefined]);
});

test('a picked guide sends the guide alone (the server reads its class); a chat started from it is filed by the server', async () => {
  const sent = chatBody({ classId: '', pickerGuide: BIO.id });
  assert.equal(sent.guide_id, BIO.id);
  assert.equal(sent.class_id, undefined);
  const posted = await startBody({ classId: '', pickerGuide: BIO.id });
  assert.deepEqual([posted.guide_id, posted.class_id, posted.unfiled], [BIO.id, null, undefined]);
});

test('files attached under All classes are the material, and the organize destination is still sent', () => {
  const sent = chatBody({ classId: '', attached: true });
  assert.equal(sent.context_title, 'notes.pdf');
  assert.equal('guide_id' in sent, false);
  assert.equal(requestClass({ scoped: true, needsTarget: true, targetClassId: 'c-bio' }), 'c-bio');
});
