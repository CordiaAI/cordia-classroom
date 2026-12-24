// The sidebar a student arranges (Edit sidebar…): lib/navItems.mjs, and how the choice is kept on the account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAV_ITEMS, navLayout, withMoved, withShown } from '../lib/navItems.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const keys = list => list.map(item => item.key);
const all = { discover: true, nursing: true };
const TODAY = ['make', 'search', 'dashboard', 'library', 'calendar', 'week', 'progress'];

test('with nothing chosen it is the layout everyone has; Discover and NCLEX only where they apply', () => {
  assert.deepEqual(keys(navLayout(null).shown), TODAY);
  assert.deepEqual(keys(navLayout(undefined).more), ['write', 'record', 'study', 'assistant']);
  assert.deepEqual(keys(navLayout(null, all).shown), [...TODAY, 'discover']);
  assert.ok(keys(navLayout(null, all).more).includes('nclex'));
});

test('every item is in exactly one place, whatever the choice', () => {
  for (const choice of [null, {}, { show: { make: false, assistant: true } }, { order: ['assistant', 'gone', 'assistant'] }, { show: 'x', order: 'y' }, { show: Object.fromEntries(NAV_ITEMS.map(item => [item.key, false])) }]) {
    const { shown, more } = navLayout(choice, all);
    assert.deepEqual([...keys(shown), ...keys(more)].sort(), keys(NAV_ITEMS).sort(), JSON.stringify(choice));
  }
});

test('a switch keeps only what differs from the default, and switching back leaves nothing', () => {
  const off = withShown(null, 'calendar', false);
  assert.deepEqual(off, { show: { calendar: false } });
  assert.deepEqual(withShown(off, 'assistant', true), { show: { calendar: false, assistant: true } });
  assert.equal(withShown(off, 'calendar', true), null);
});

test('a moved item lands where the student sees it, past items that do not apply to them', () => {
  const visible = keys(navLayout(null).all); // no Discover, no NCLEX
  const moved = withMoved(null, 'progress', visible.indexOf('write'), visible);
  assert.deepEqual(keys(navLayout(moved).all).slice(6, 8), ['write', 'progress']);
  assert.deepEqual(keys(navLayout(withMoved(null, 'assistant', 0, visible)).all)[0], 'assistant');
  assert.equal(withMoved(withMoved(null, 'make', 1, visible), 'make', 0, visible), null, 'back in place is the default again');
  assert.equal(withMoved(null, 'make', 0, visible), null);
  assert.deepEqual(withMoved({ show: { week: false } }, 'search', 0, visible).show, { week: false }, 'the switches stay');
});

test('an item added after the student saved an order goes after the one it follows by default', () => {
  const order = keys(NAV_ITEMS).filter(key => key !== 'calendar').reverse();
  const now = keys(navLayout({ order }, all).all);
  assert.equal(now[now.indexOf('library') + 1], 'calendar');
});

test("a walkthrough's own button is there while it points at it", () => {
  assert.ok(keys(navLayout({ show: { make: false } }, { keep: ['make'] }).shown).includes('make'));
});

test('the panel saves with the rest of the account settings, and Reset clears the choice', () => {
  const panel = read('components/EditSidebar.js');
  assert.match(panel, /updateProgress\(current => \(\{ nav: change\(current\.nav\) \}\)\)/);
  assert.match(panel, /save\(\(\) => null\)/);
});

test('the sidebar has an icon for every item', () => {
  const icons = read('components/navIcons.js');
  for (const item of NAV_ITEMS) assert.ok(new RegExp(`\\b${item.icon}\\b`).test(icons.split('NAV_ICONS')[1]), item.icon);
});

// lib/progress.js on its own: `server` is the account's copy, `local` this device's. Its server answer waits for
// `answer()`, so a change can be made before it.
async function device({ server, local }) {
  const store = new Map(local ? [['cordiaProgress:u1', JSON.stringify(local)]] : []);
  globalThis.localStorage = { getItem: key => store.get(key) ?? null, removeItem: key => store.delete(key) };
  let answer;
  const answered = new Promise(resolve => { answer = resolve; });
  globalThis.fetch = async (_url, { method }) => {
    if (method === 'GET') await answered;
    return { ok: true, json: async () => ({ id: 'u1', user_metadata: { cordia: server } }) };
  };
  const names = ['loadProgress', 'updateProgress', 'getProgress'];
  const source = read('lib/progress.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const make = new Function('useEffect', 'useState', 'getToken', 'getUserId', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'studentSet', 'onStudentReset', 'setTimeout', `${source}\nreturn { ${names.join(', ')} };`);
  return { ...make(null, null, () => 't', () => 'u1', '', '', (_area, key, value) => { store.set(key, value); return true; }, () => {}, () => 0), answer };
}

test('a new device that saves something before the account answers keeps the account\'s sidebar and photo', async () => {
  const nav = { show: { calendar: false } };
  const { loadProgress, updateProgress, getProgress, answer } = await device({ server: { v: 1, at: 5, first: 1, nav, avatar: { path: 'u1/a.webp' } } });
  const loading = loadProgress();
  updateProgress(() => ({ used: ['insights'] }));
  answer();
  await loading;
  assert.deepEqual(getProgress().nav, nav);
  assert.deepEqual(getProgress().avatar, { path: 'u1/a.webp' });
  assert.deepEqual(getProgress().used, ['insights']);
});

test('Reset on one device resets the others, whichever copy is asked first', async () => {
  for (const [server, local] of [[{ at: 9, first: 1, nav: null }, { at: 5, first: 1, nav: { show: { week: false } } }], [{ at: 5, first: 1, nav: { show: { week: false } } }, { at: 9, first: 1, nav: null }]]) {
    const { loadProgress, getProgress, answer } = await device({ server, local });
    answer();
    assert.equal((await loadProgress()).nav, null);
    assert.equal(getProgress().nav, null);
  }
});
