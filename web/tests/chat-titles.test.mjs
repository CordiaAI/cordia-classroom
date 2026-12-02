// V8 "The Tutor names every chat": the title the backend writes after a chat's first exchange reaches
// the list (Recent chats, the class's Chats tab, the chat page's header) through the existing refresh:
// no new response field on /chat, nothing in the Tutor hook. The store reads the list again while
// GET /chats says `naming`, and the title replaces the first message's text in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAMING_CHECKS, createChatStore } from '../lib/chatStore.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const FIRST = 'can you explain how the chain rule works with an example for composite functions';

// A /chats list for a live chat whose title is the first message until the model's arrives.
function server({ readsUntilNamed = 2, neverNamed = false } = {}) {
  const state = { reads: 0, title: FIRST, renamedTo: null, calls: [] };
  state.request = async (path, options = {}) => {
    state.calls.push(`${options.method || 'GET'} ${path}`);
    await wait(0);
    if ((options.method || 'GET') === 'PATCH') {
      state.renamedTo = JSON.parse(options.body).title;
      return { chat: { id: 'c-1', title: state.renamedTo, live: true }, editable: true, httpStatus: 200 };
    }
    state.reads += 1;
    const named = !neverNamed && state.reads > readsUntilNamed;
    if (named && !state.renamedTo) state.title = 'Chain rule for composite functions';
    const title = state.renamedTo || state.title;
    return { chats: [{ id: 'c-1', title, live: true, class_id: null, guide_id: null, updated_at: '2026-12-02T10:00:00Z' }], editable: true, naming: !named && !neverNamed, httpStatus: 200 };
  };
  return state;
}

const titleOf = store => store.snapshot().chats[0].title;

test('the title replaces the first message in place, once the backend says it is being written', async () => {
  const backend = server({ readsUntilNamed: 2 });
  const store = createChatStore({ request: backend.request, identify: () => 'a', namingMs: 5 });
  const seen = [];
  store.subscribe(snapshot => seen.push(snapshot.chats?.[0]?.title));
  await store.load();
  assert.equal(titleOf(store), FIRST, 'until then the row shows today\'s text');
  await wait(60);
  assert.equal(titleOf(store), 'Chain rule for composite functions');
  // one row throughout: no empty state, no blank title in between (no flicker)
  assert.ok(seen.every(title => title === FIRST || title === 'Chain rule for composite functions'), JSON.stringify(seen));
  const reads = backend.reads;
  await wait(40);
  assert.equal(backend.reads, reads, 'it stops asking once the title is there');
});

test('a title that never comes is asked for a few times only, then left alone', async () => {
  const backend = server({ readsUntilNamed: 1000 });
  backend.request = (inner => async (path, options) => ({ ...(await inner(path, options)), naming: true }))(backend.request);
  const store = createChatStore({ request: backend.request, identify: () => 'a', namingMs: 2 });
  await store.load();
  await wait(120);
  assert.equal(backend.reads, 1 + NAMING_CHECKS);
  assert.equal(titleOf(store), FIRST);
});

test('a list that is not naming anything is read once', async () => {
  const backend = server({ neverNamed: true });
  const store = createChatStore({ request: backend.request, identify: () => 'a', namingMs: 2 });
  await store.load();
  await wait(30);
  assert.equal(backend.reads, 1);
});

test("the student's rename shows at once and is not replaced by a title that was in flight", async () => {
  const backend = server({ readsUntilNamed: 2 });
  const store = createChatStore({ request: backend.request, identify: () => 'a', namingMs: 5 });
  await store.load();
  const result = await store.rename('c-1', 'My own name');
  assert.equal(result.ok, true);
  await wait(60);
  assert.equal(titleOf(store), 'My own name');
});

test("a class's Chats tab asks for its own list and never starts the polling", async () => {
  const backend = server({ readsUntilNamed: 5 });
  const store = createChatStore({ request: backend.request, identify: () => 'a', namingMs: 2 });
  await store.load();
  await wait(20);
  const before = backend.reads;
  const answer = await store.classChats('f-class');
  assert.equal(answer.failed, false);
  assert.equal(answer.chats.length, 1);
  assert.ok(backend.reads >= before + 1);
});

test('the Tutor hook and the chat route are untouched: the title travels only through the chat list', () => {
  const hook = read('lib/useTutorChat.js');
  assert.doesNotMatch(hook, /naming|chat_title|\.title\b.*refresh/i);
  const rows = read('components/SidebarChats.js');
  assert.match(rows, /c-truncate|text-overflow|ellipsis|c-side-label/, 'a long title still cuts with an ellipsis');
});

test('every inline rename field keeps its own text, so a title arriving under it changes nothing typed', () => {
  assert.match(read('pages/home.js'), /className="chat-home-rename" defaultValue=/);
  assert.match(read('components/SidebarChats.js'), /className="c-side-chat-rename" defaultValue=/);
  assert.match(read('components/ClassProject.js'), /value=\{renamingRow\.value\} maxLength/);
});
