// H1b (Jude 2026-12-11): under "All classes" the composer sends no guide at all: not the last one opened
// (cordiaLastGuide), not the first. "How are you today" then gets a plain reply with no material and no "Based on" chip.
// A picked class still sends its material, the guide page still sends its guide, and what the student attached stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chatMaterialFields, fallbackPick } from '../lib/composerMaterial.mjs';
import { createChatStore } from '../lib/chatStore.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const MUSIC = 'g-music';
const BIO = 'g-bio';
const BIO2 = 'g-bio-2';
const GUIDES = [
  { id: MUSIC, folder_id: 'c-music', title: 'Music Appreciation Final - 120 Key Flashcards', study_guide: 'Q1: What is a fugue?', kind: 'guide', key: `guide:${MUSIC}` },
  { id: BIO, folder_id: 'c-bio', title: 'Biology 1', study_guide: 'Q1: What is mitosis?', kind: 'guide', key: `guide:${BIO}` },
  { id: BIO2, folder_id: 'c-bio', title: 'Biology 2', study_guide: 'Q1: What is meiosis?', kind: 'guide', key: `guide:${BIO2}` },
];

// What the hook does on the chat home / a class's composer: hold a key, offer the materials of the picked class, run the
// fallback effect until it settles, then send. Returns what /chat and POST /chats would carry.
function composer({ classId = '', lastGuideId = MUSIC, held = '', auto = '', attach = false, guides = GUIDES } = {}) {
  let state = { key: held, auto };
  const materials = [...guides.filter(item => !classId || item.folder_id === classId), ...(attach ? [{ kind: 'attachment', key: 'attachment', title: 'notes.pdf', content: 'pasted' }] : [])];
  for (let round = 0; round < 3; round += 1) {
    const pick = fallbackPick({ contextKey: state.key, autoKey: state.auto, allClasses: !classId, materials, lastGuideId });
    if (!pick) break;
    state = { key: pick.key, auto: pick.auto ? pick.key : '' };
  }
  const material = materials.find(item => item.key === state.key);
  return {
    state,
    material,
    chat: chatMaterialFields(material, { scopeClassId: classId }),
    // pages/home.js startNew: the guide the chat is about
    startGuide: material?.kind === 'guide' ? material.id : null,
  };
}

test('All classes sends no guide, material or class, even with a last-opened guide and guides present', () => {
  const sent = composer({ classId: '', lastGuideId: MUSIC });
  assert.equal(sent.material, undefined);
  assert.deepEqual(sent.chat, { class_id: undefined });
  for (const field of ['guide_id', 'note_id', 'context_title', 'context_url']) assert.equal(field in sent.chat, false, field);
  assert.equal(sent.startGuide, null, 'POST /chats gets no guide');
  // With no last guide recorded it is no different: the first guide is not picked either.
  assert.deepEqual(composer({ classId: '', lastGuideId: '' }).chat, { class_id: undefined });
});

test('POST /chats under All classes carries no guide_id and stays unfiled', async () => {
  const posted = [];
  const request = async (path, options = {}) => {
    if (path === '/chats' && options.method === 'POST') {
      posted.push(JSON.parse(options.body));
      return { chat: { id: 'c-new', live: true }, session: { id: 's-1', messages: [], conversation_version: 5 }, httpStatus: 200 };
    }
    if (path.startsWith('/chats')) return { chats: [], editable: true, httpStatus: 200 };
    return { guides: [], httpStatus: 200 };
  };
  const store = createChatStore({ request, identify: () => 'user-a' });
  const sent = composer({ classId: '', lastGuideId: MUSIC });
  await store.start({ session: { id: 's-1' }, guideId: sent.startGuide, classId: null, unfiled: true });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].guide_id, null);
  assert.equal(posted[0].class_id, null);
  assert.equal(posted[0].unfiled, true);
});

test('a picked class sends its material: the last guide opened if it is in the class, else the class\'s first', () => {
  const first = composer({ classId: 'c-bio', lastGuideId: MUSIC });
  assert.equal(first.material.id, BIO, 'the last guide is in another class, so the class\'s first guide');
  assert.equal(first.chat.guide_id, BIO);
  assert.equal(first.chat.class_id, 'c-bio');
  assert.equal(first.startGuide, BIO);
  const last = composer({ classId: 'c-bio', lastGuideId: BIO2 });
  assert.equal(last.chat.guide_id, BIO2);
  assert.equal(last.chat.class_id, 'c-bio');
});

test('a guide the fallback picked for a class does not follow the student back to All classes; one they chose does', () => {
  const inClass = composer({ classId: 'c-bio' });
  assert.equal(inClass.state.auto, `guide:${BIO}`);
  const back = composer({ classId: '', held: inClass.state.key, auto: inClass.state.auto });
  assert.equal(back.material, undefined);
  assert.deepEqual(back.chat, { class_id: undefined });
  const chosen = composer({ classId: '', held: `guide:${BIO}`, auto: '' });
  assert.equal(chosen.chat.guide_id, BIO, 'a guide named by a button or the chat itself stays');
  assert.equal(chosen.chat.class_id, 'c-bio');
});

test('a student who chose no material keeps none, in a class or under All classes', () => {
  assert.equal(composer({ classId: 'c-bio', held: 'none' }).material, undefined);
  assert.equal(composer({ classId: '', held: 'none' }).material, undefined);
});

test('files attached under All classes are sent as the material', () => {
  const sent = composer({ classId: '', held: 'attachment', attach: true });
  assert.equal(sent.chat.context_title, 'notes.pdf');
  assert.equal('guide_id' in sent.chat, false);
  assert.equal(sent.startGuide, null);
});

test('a guide chosen under All classes is sent, and the organize destination is still sent', () => {
  const sent = composer({ classId: '', held: `guide:${MUSIC}` });
  assert.equal(sent.chat.guide_id, MUSIC);
  assert.deepEqual(chatMaterialFields(undefined, { needsTargetClass: true, targetClassId: 'c-bio' }), { class_id: 'c-bio' });
});

test('the guide page (AIChatWidget with a preferred guide) still sends its guide: its hook is not an all-classes composer', () => {
  const hook = read('lib/useTutorChat.js');
  // The fallback only withholds a guide where the composer is the chat home / a class composer (freshOnSend) with no class picked.
  assert.match(hook, /allClasses: freshOnSend && !scopeClassId/);
  // The page's own material is applied before any fallback and as the student's own choice.
  assert.match(hook, /if \(preferred && preferred !== appliedPreferred\.current && materials\.some\(item => item\.key === preferred\)\) \{\s*appliedPreferred\.current = preferred;\s*setContextKey\(preferred\);\s*return;/);
  const widget = read('components/AIChatWidget.js');
  assert.match(widget, /useTutorChat\(props\)/);
  assert.match(read('components/TutorDrawer.js'), /<AIChatWidget preferredGuideId=\{preferredGuideId\}/);
  assert.match(read('components/Layout.js'), /<TutorDrawer preferredGuideId=\{activeGuideId\}/);
  const bio = chatMaterialFields({ ...GUIDES[1] }, {});
  assert.equal(bio.guide_id, BIO);
  assert.equal(bio.class_id, 'c-bio');
});

test('the class composer and the chat home both go through the same fallback', () => {
  const project = read('components/ClassProject.js');
  assert.match(project, /freshOnSend: true, scopeClassId: classId/);
  const home = read('pages/home.js');
  assert.match(home, /freshOnSend: true,\s*scopeClassId: classId,/);
});
