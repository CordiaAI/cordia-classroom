// The sidebar a student arranges (Edit sidebar…): lib/navItems.mjs, and how the choice is kept on the account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAV_ITEMS, navLayout, withMoved, withShown } from '../lib/navItems.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const keys = list => list.map(item => item.key);
const all = { discover: true, nursing: true };
const TODAY = ['make', 'search', 'dashboard', 'library', 'calendar', 'progress'];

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

test('a phone leaves out only what its top bar has, and keeps the same choice and order', () => {
  const choice = { show: { make: false, calendar: false, assistant: true }, order: ['assistant', ...keys(NAV_ITEMS).filter(key => key !== 'assistant')] };
  const [wide, phone] = [navLayout(choice, all), navLayout(choice, { ...all, phone: true })];
  for (const part of ['all', 'shown', 'more']) assert.deepEqual(keys(phone[part]), keys(wide[part]).filter(key => key !== 'make' && key !== 'search'), part);
  // Moved on a phone, an item passes the two that are not listed there, and they stay in the sidebar.
  const visible = keys(navLayout(null, { phone: true }).all);
  assert.deepEqual(keys(navLayout(withMoved(null, 'library', 0, visible)).shown).slice(0, 4), ['make', 'search', 'library', 'dashboard']);
  assert.match(read('components/PhoneMenu.js'), /navLayout\(useProgress\(\)\.nav, \{[^\n]*phone: true/);
  assert.match(read('components/LegacySidebar.js'), /data-search-button[^]*c-new-btn/, 'Search and New are in the phone top bar');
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
  assert.deepEqual(keys(navLayout(moved).all).slice(5, 7), ['write', 'progress']);
  assert.deepEqual(keys(navLayout(withMoved(null, 'assistant', 0, visible)).all)[0], 'assistant');
  assert.equal(withMoved(withMoved(null, 'make', 1, visible), 'make', 0, visible), null, 'back in place is the default again');
  assert.equal(withMoved(null, 'make', 0, visible), null);
  assert.deepEqual(withMoved({ show: { calendar: false } }, 'search', 0, visible).show, { calendar: false }, 'the switches stay');
});

test('a choice saved while Plan my week was an item still works; Plan my week is on Today now', () => {
  const now = navLayout({ show: { week: false, calendar: false }, order: ['week', 'search', 'make', ...keys(NAV_ITEMS).slice(2)] });
  assert.deepEqual(keys(now.shown).slice(0, 2), ['search', 'make']);
  assert.ok(![...keys(now.shown), ...keys(now.more)].includes('week'));
  assert.equal(withShown({ show: { week: false, calendar: false } }, 'calendar', true), null);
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

// One browser tab running lib/progress.js on its own. `account.server` is the account's copy, shared by every tab given
// the same account; `store` is the browser's storage. `run()` plays the waiting timers. `account.online = false` fails.
function tab(account, { store = new Map(), windowEvents = {} } = {}) {
  const timers = [];
  const storage = { getItem: key => store.get(key) ?? null, removeItem: key => store.delete(key) };
  const fetch = async (_url, { method, body }) => {
    if (account.hold) await account.hold;
    if (account.online === false) throw new Error('offline');
    if (method === 'PUT') { account.server = JSON.parse(body).data.cordia; account.puts = (account.puts || 0) + 1; }
    return { ok: true, json: async () => ({ id: 'u1', user_metadata: { cordia: account.server && JSON.parse(JSON.stringify(account.server)) } }) };
  };
  const names = ['loadProgress', 'updateProgress', 'getProgress', 'flushProgress', 'lookFromTab'];
  const source = read('lib/progress.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const make = new Function('useEffect', 'useState', 'getToken', 'getUserId', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'studentSet', 'onStudentReset', 'setTimeout', 'clearTimeout', 'fetch', 'localStorage', 'window', `${source}\nreturn { ${names.join(', ')} };`);
  const page = make(null, null, () => 't', () => 'u1', '', '', (_area, key, value) => { store.set(key, value); return true; }, () => {},
    run => { timers.push(run); return run; }, run => { const at = timers.indexOf(run); if (at >= 0) timers.splice(at, 1); }, fetch, storage,
    { addEventListener: (name, listener) => { windowEvents[name] = listener; } });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { ...page, store, windowEvents, timers, settle, run: async () => { for (const timer of timers.splice(0)) timer(); for (let i = 0; i < 5; i += 1) await settle(); } };
}
const hidden = { show: { week: false } };
const account = server => ({ server: { v: 1, at: 5, first: 1, ...server } });

test('a new device never saves over an account it has not read, however late or broken the answer', async () => {
  const cloud = account({ nav: hidden, avatar: { path: 'u1/a.webp' }, done: ['welcome'] });
  cloud.online = false;
  const page = tab(cloud);
  await page.loadProgress();
  page.updateProgress(() => ({ used: ['insights'] }));
  await page.run();
  assert.equal(cloud.puts, undefined, 'nothing is sent while the account cannot be read');
  cloud.online = true;
  await page.run(); // the retry
  assert.equal(cloud.puts, 1);
  assert.deepEqual(cloud.server.nav, hidden);
  assert.deepEqual(cloud.server.avatar, { path: 'u1/a.webp' });
  assert.deepEqual(cloud.server.done, ['welcome']);
  assert.deepEqual(cloud.server.used, ['insights']);
  assert.deepEqual(page.getProgress().nav, hidden);
});

test("an open page's unrelated save keeps a sidebar edit, a Reset and a removed photo made elsewhere", async () => {
  const cloud = account({ nav: hidden, avatar: { path: 'u1/a.webp' } });
  const [first, second] = [tab(cloud), tab(cloud)];
  await first.loadProgress(); await second.loadProgress();
  first.updateProgress(() => ({ nav: null, avatar: null }));
  await first.run();
  second.updateProgress(() => ({ used: ['insights'] }));
  await second.run();
  assert.equal(cloud.server.nav, null);
  assert.equal(cloud.server.avatar, null);
  assert.deepEqual(cloud.server.used, ['insights']);
  assert.equal(second.getProgress().nav, null, 'and the open page follows');
});

test('another tab of the browser shows the change at once', async () => {
  const cloud = account({});
  const store = new Map();
  const [first, second] = [tab(cloud, { store }), tab(cloud, { store })];
  await first.loadProgress(); await second.loadProgress();
  first.updateProgress(() => ({ nav: hidden }));
  second.windowEvents.storage({ key: 'cordiaProgress:u1', newValue: store.get('cordiaProgress:u1') });
  assert.deepEqual(second.getProgress().nav, hidden);
  second.windowEvents.storage({ key: 'cordiaProgress:other', newValue: '{"nav":null,"at":9e15}' });
  assert.deepEqual(second.getProgress().nav, hidden, "another account's copy is left alone");
});

test('copies saved before the change times existed go by which changed last', async () => {
  for (const [at, server, expected] of [[1, { avatar: { path: 'new' } }, { path: 'new' }], [9, { avatar: { path: 'old' } }, null]]) {
    const page = tab(account(server), { store: new Map([['cordiaProgress:u1', JSON.stringify({ at, first: 1, avatar: null })]]) });
    assert.deepEqual((await page.loadProgress()).avatar, expected);
  }
});

test('signing out sends a change that is still waiting', async () => {
  const cloud = account({});
  const page = tab(cloud);
  await page.loadProgress();
  page.updateProgress(() => ({ nav: hidden }));
  await page.flushProgress(2000);
  assert.deepEqual(cloud.server.nav, hidden);
});

test('signing out waits for a save already on its way', async () => {
  const cloud = account({});
  const page = tab(cloud);
  await page.loadProgress();
  page.updateProgress(() => ({ nav: hidden }));
  let release;
  cloud.hold = new Promise(resolve => { release = resolve; });
  await page.run(); // the save has started and waits for the account
  let done = false;
  const flushed = page.flushProgress(2000).then(() => { done = true; });
  await page.settle();
  assert.equal(done, false);
  release();
  await flushed;
  assert.deepEqual(cloud.server.nav, hidden);
});

test('a change sticks when an earlier one came from a device whose clock runs ahead', async () => {
  const ahead = Date.now() + 3600e3;
  const cloud = account({ nav: hidden, avatar: { path: 'old' }, set: { nav: ahead, avatar: ahead } });
  const page = tab(cloud);
  await page.loadProgress();
  page.updateProgress(() => ({ nav: null, avatar: { path: 'new' } }));
  await page.run();
  assert.equal(cloud.server.nav, null);
  assert.deepEqual(cloud.server.avatar, { path: 'new' });
});

test('three devices: the same choice made again keeps its later time', async () => {
  const cloud = account({ nav: hidden, set: { nav: 100 } });
  const page = tab(cloud);
  await page.loadProgress();
  cloud.server = { ...cloud.server, set: { nav: 300 } };
  page.updateProgress(() => ({ used: ['insights'] }));
  await page.run();
  assert.equal(cloud.server.set.nav, 300);
});

test('a choice that never reached the account is sent on the next visit', async () => {
  const cloud = account({ set: { nav: 100 }, nav: null });
  const page = tab(cloud, { store: new Map([['cordiaProgress:u1', JSON.stringify({ at: 200, first: 1, nav: hidden, set: { nav: 200 } })]]) });
  await page.loadProgress();
  await page.run();
  assert.deepEqual(cloud.server.nav, hidden);
});

// The "Make it yours" look (lib/themeSettings.mjs) goes by the same rule, and joins choices made in two places.
const olive = { accent: 'olive', customAccent: null, bg: 'own', font: 'cordia', size: 'default', appearance: 'light' };

test("an open page's unrelated save keeps a look picked on another device", async () => {
  const cloud = account({ look: olive });
  const [first, second] = [tab(cloud), tab(cloud)];
  await first.loadProgress(); await second.loadProgress();
  first.updateProgress(() => ({ look: { ...olive, appearance: 'dark' } }));
  await first.run();
  second.updateProgress(() => ({ used: ['insights'] }));
  await second.run();
  assert.equal(cloud.server.look.appearance, 'dark');
  assert.equal(second.getProgress().look.appearance, 'dark', 'and the open page follows');
});

test('an accent picked here keeps the font and background picked on another device meanwhile', async () => {
  const cloud = account({ look: olive });
  const [phone, desk] = [tab(cloud), tab(cloud)];
  await phone.loadProgress(); await desk.loadProgress();
  phone.updateProgress(() => ({ look: { ...olive, font: 'bookish', bg: 'clouds' } }));
  await phone.run();
  desk.updateProgress(() => ({ look: { ...olive, accent: 'custom', customAccent: '#1E6EC8' } }));
  await desk.run();
  assert.deepEqual(cloud.server.look, { ...olive, font: 'bookish', bg: 'clouds', wallpaper: null, accent: 'custom', customAccent: '#1E6EC8' });
  assert.deepEqual(desk.getProgress().look, cloud.server.look, 'the page shows both');
});

test('the same choice made in two places goes to the later one, whichever saves last', async () => {
  const cloud = account({ look: olive });
  const [early, late] = [tab(cloud), tab(cloud)];
  await early.loadProgress(); await late.loadProgress();
  early.updateProgress(() => ({ look: { ...olive, accent: 'plum' } }));
  await new Promise(resolve => setTimeout(resolve, 5));
  late.updateProgress(() => ({ look: { ...olive, accent: 'custom', customAccent: '#1E6EC8' } }));
  await late.run();
  await early.run();
  assert.deepEqual([cloud.server.look.accent, cloud.server.look.customAccent], ['custom', '#1E6EC8']);
});

test('an account copy with no look never wipes the one here, and the other way round', async () => {
  const cloud = account({ at: 9e12 });
  const page = tab(cloud, { store: new Map([['cordiaProgress:u1', JSON.stringify({ at: 1, first: 1, look: olive })]]) });
  assert.deepEqual((await page.loadProgress()).look, olive);
  const other = tab(account({ at: 1, look: olive }), { store: new Map([['cordiaProgress:u1', JSON.stringify({ at: 9e12, first: 1, look: null })]]) });
  assert.deepEqual((await other.loadProgress()).look, olive);
});

test('a look joined from two devices is not undone by a later, unrelated save from either', async () => {
  const cloud = account({ look: olive });
  const [a, b] = [tab(cloud), tab(cloud)];
  await a.loadProgress(); await b.loadProgress();
  a.updateProgress(() => ({ look: { ...olive, accent: 'plum' } }));
  await new Promise(resolve => setTimeout(resolve, 5));
  b.updateProgress(() => ({ look: { ...olive, font: 'bookish' } }));
  await b.run();
  await a.run();
  assert.deepEqual([cloud.server.look.accent, cloud.server.look.font], ['plum', 'bookish']);
  b.updateProgress(() => ({ used: ['insights'] }));
  await b.run();
  assert.deepEqual([cloud.server.look.accent, cloud.server.look.font], ['plum', 'bookish']);
});

test('the account returning a wallpaper with its keys in another order is not a change', async () => {
  const wallpaper = { path: 'p', x: 50, y: 50, dim: 0, z: 1 };
  const cloud = account({ look: { ...olive, wallpaper } });
  const [phone, desk] = [tab(cloud), tab(cloud)];
  await phone.loadProgress(); await desk.loadProgress();
  desk.updateProgress(() => ({ look: { ...olive, wallpaper: { ...wallpaper, dim: 40 } } }));
  await new Promise(resolve => setTimeout(resolve, 5));
  phone.updateProgress(() => ({ look: { ...olive, wallpaper, font: 'bookish' } }));
  await phone.run();
  cloud.server.look.wallpaper = { x: 50, y: 50, z: 1, dim: 0, path: 'p' };
  await desk.run();
  assert.equal(cloud.server.look.wallpaper.dim, 40);
  assert.equal(cloud.server.look.font, 'bookish');
});

test("a look another tab picked is shown from the cache both share, not written back over that tab's newer one", async () => {
  const cloud = account({ look: olive });
  const store = new Map();
  const [first, second] = [tab(cloud, { store }), tab(cloud, { store })];
  await first.loadProgress(); await second.loadProgress();
  assert.equal(second.lookFromTab(), false);
  first.updateProgress(() => ({ look: { ...olive, font: 'bookish' } }));
  second.windowEvents.storage({ key: 'cordiaProgress:u1', newValue: store.get('cordiaProgress:u1') });
  assert.equal(second.lookFromTab(), true);
  second.updateProgress(() => ({ look: { ...second.getProgress().look, accent: 'plum' } }));
  assert.equal(second.lookFromTab(), false, 'its own pick is its own');
});

test('a pick that ends up matching the account, or is undone, does not bring an older look back with it', async () => {
  const cases = [
    { phone: { font: 'bookish', appearance: 'dark' }, desk: [{ appearance: 'dark' }] },
    { phone: { font: 'bookish' }, desk: [{ accent: 'plum' }, { accent: olive.accent }] },
  ];
  for (const { phone, desk } of cases) {
    const cloud = account({ look: olive });
    const [a, b] = [tab(cloud), tab(cloud)];
    await a.loadProgress(); await b.loadProgress();
    a.updateProgress(() => ({ look: { ...olive, ...phone } }));
    await a.run();
    await new Promise(resolve => setTimeout(resolve, 5));
    for (const pick of desk) b.updateProgress(() => ({ look: { ...olive, ...pick } }));
    await b.run();
    assert.deepEqual(cloud.server.look, { ...olive, ...phone });
    assert.deepEqual(b.getProgress().look, { ...olive, ...phone });
  }
});
