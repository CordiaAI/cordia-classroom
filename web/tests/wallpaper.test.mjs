// "Your own" background (W1): what a saved wallpaper may be, how it reaches <html> (first paint included), the
// Dim slider (at 0 nothing lies over the photo), and the private storage behind it.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import {
  MAX_BLUR_PX, MAX_DIM, MAX_ZOOM, cleanWallpaper, wallBlur, isWallpaperPath, washAlpha, wallUrlValue, wallVariables,
} from '../lib/wallpaper.mjs';
import { DEFAULT_SETTINGS, applySettings, attributesFor, bootCache, lookVariables, validateSettings } from '../lib/themeSettings.mjs';
import { bootScript, lookKeyFor } from '../lib/themeBoot.mjs';
import { createWallpapers } from '../lib/server/wallpapers.mjs';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const PATH = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
const LINK = `https://db.example.co/storage/v1/object/sign/wallpapers/${PATH}?token=abc.def`;
const wall = { path: PATH, x: 30, y: 70, dim: 20, z: 1.5 };

test('only a photo in a student\'s own folder is a wallpaper; numbers are clamped', () => {
  assert.equal(isWallpaperPath(PATH), true);
  for (const bad of ['../x.webp', `${USER}/x.webp`, `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.svg`, `https://evil/${PATH}`, null]) assert.equal(isWallpaperPath(bad), false, bad);
  assert.equal(cleanWallpaper({ path: 'nope' }), null);
  // A photo saved by the first version still carries its automatic dims (al, ad): they are dropped.
  assert.deepEqual(cleanWallpaper({ path: PATH, x: 140, y: -3, dim: 'loud', al: 2, ad: 0.333 }), { path: PATH, x: 100, y: 0, dim: 0, z: 1 });
  // Zoom stays between cover (1) and MAX_ZOOM.
  assert.equal(cleanWallpaper({ path: PATH, z: 9 }).z, MAX_ZOOM);
  assert.equal(cleanWallpaper({ path: PATH, z: 0.2 }).z, 1);
  assert.equal(cleanWallpaper({ path: PATH, z: 1.456 }).z, 1.46);
});

test('"Your own" is a background only while a wallpaper is saved, and the photo is kept when another is picked', () => {
  assert.equal(validateSettings({ bg: 'own' }).bg, 'clouds');
  const own = validateSettings({ bg: 'own', wallpaper: wall });
  assert.equal(own.bg, 'own');
  assert.equal(attributesFor(own)['data-bg'], 'own');
  const dusk = validateSettings({ bg: 'dusk', wallpaper: wall });
  assert.deepEqual(dusk.wallpaper, wall);
  assert.equal(attributesFor(dusk)['data-bg'], 'dusk');
  assert.equal(DEFAULT_SETTINGS.wallpaper, null);
});

test('its place and dims go on <html>, with the link only when it is a plain https address', () => {
  const own = validateSettings({ bg: 'own', wallpaper: wall });
  assert.deepEqual(wallVariables(wall), { '--wall-pos': '30% 70%', '--wall-zoom': '1.5', '--wall-dim-light': '0.17', '--wall-dim-dark': '0.17', '--wall-filter': 'blur(1.2px)' });
  assert.equal(lookVariables(own, LINK)['--wall-url'], `url("${LINK}")`);
  for (const bad of ['http://x.co/a', 'https://x.co/a") ; background:red', "https://x.co/a'", 'https://x.co/a b', 'javascript:alert(1)']) {
    assert.equal(wallUrlValue(bad), null, bad);
    assert.equal(lookVariables(own, bad)['--wall-url'], undefined, bad);
  }
  // Another background: no wallpaper variables at all, and applySettings clears any left from before.
  assert.deepEqual(lookVariables({ ...own, bg: 'clouds' }, LINK), {});
  const style = new Map([['--wall-url', 'x'], ['--wall-pos', 'y']]);
  const root = { getAttribute: () => null, setAttribute() {}, removeAttribute() {}, style: { setProperty: (n, v) => style.set(n, v), removeProperty: n => style.delete(n) } };
  applySettings({ ...own, bg: 'clouds' }, { root, wallUrl: LINK });
  assert.equal(style.has('--wall-url'), false);
  assert.equal(style.has('--wall-pos'), false);
  applySettings(own, { root, wallUrl: LINK });
  assert.equal(style.get('--wall-url'), `url("${LINK}")`);
});

function paint(cache) {
  const props = new Map();
  const attrs = new Map();
  const root = { setAttribute: (k, v) => attrs.set(k, v), getAttribute: k => attrs.get(k) ?? null, style: { setProperty: (n, v) => props.set(n, v) } };
  const store = new Map([['userId', 'me'], ['authToken', 'x'], [lookKeyFor('me'), JSON.stringify(cache)]]);
  const localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), get length() { return store.size; }, key: i => [...store.keys()][i] ?? null };
  vm.runInNewContext(bootScript(), {
    document: { documentElement: root, head: { appendChild() {} }, createElement: () => ({}) }, location: { pathname: '/home' },
    localStorage, window: {}, Date,
  });
  return { props, attrs };
}

test('first paint draws the saved photo, and nothing that could break out of the value', () => {
  const own = validateSettings({ bg: 'own', wallpaper: wall });
  const good = paint(bootCache(own, LINK));
  assert.equal(good.attrs.get('data-bg'), 'own');
  assert.equal(good.props.get('--wall-url'), `url("${LINK}")`);
  assert.equal(good.props.get('--wall-pos'), '30% 70%');
  assert.equal(good.props.get('--wall-zoom'), '1.5');
  assert.equal(good.props.get('--wall-filter'), 'blur(1.2px)');
  const tampered = bootCache(own, LINK);
  tampered.v['--wall-url'] = 'url("https://x.co/a"); background: url(https://evil)';
  tampered.v['--wall-pos'] = '1px; color: red';
  tampered.v['--wall-evil'] = '1';
  tampered.v['--wall-zoom'] = '2; transform: none';
  tampered.v['--wall-filter'] = 'url(https://evil)';
  const bad = paint(tampered);
  assert.equal(bad.props.has('--wall-url'), false);
  assert.equal(bad.props.has('--wall-pos'), false);
  assert.equal(bad.props.has('--wall-evil'), false);
  assert.equal(bad.props.has('--wall-zoom'), false);
  assert.equal(bad.props.has('--wall-filter'), false);
});

test('Dim at 0 lays nothing over the photo and blurs nothing; it only ever adds from there, up to MAX_DIM', () => {
  assert.equal(wallVariables({ path: PATH, dim: 0 })['--wall-filter'], 'none');
  assert.equal(wallBlur(0), 0);
  assert.equal(wallBlur(100), MAX_BLUR_PX);
  assert.ok(MAX_BLUR_PX <= 8, 'a little blur, never a smear');
  for (let dim = 5; dim <= 100; dim += 5) assert.ok(wallBlur(dim) > wallBlur(dim - 5), `blur ${dim}`);
  assert.equal(washAlpha(0), 0);
  assert.equal(wallVariables({ path: PATH, dim: 0 })['--wall-dim-light'], '0');
  assert.equal(wallVariables({ path: PATH, dim: 0 })['--wall-dim-dark'], '0');
  for (let dim = 5; dim <= 100; dim += 5) assert.ok(washAlpha(dim) > washAlpha(dim - 5), `${dim}`);
  assert.equal(washAlpha(100), MAX_DIM);
  assert.ok(MAX_DIM < 1, 'the photo always shows a little');
  assert.equal(washAlpha(-20), 0);
  assert.equal(washAlpha(400), MAX_DIM);
});

test('the backdrop keeps the clouds under the photo, so a failed load never shows a flat colour', () => {
  const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  assert.match(css, /:root\[data-bg='own'\] \{[^}]*--backdrop-sky: var\(--wall-url, url\('\/classroom-clouds\.webp'\)\), url\('\/classroom-clouds\.webp'\), var\(--backdrop-sky-still\);/);
  assert.match(css, /\[data-theme='dark'\]\[data-bg='own'\] \{[^}]*--wall-dim-dark/);
  assert.match(css, /background-position: var\(--backdrop-sky-pos, center\)/);
  // The photo is drawn sharp and, with no Dim, with nothing over it (the fallbacks are 0 too).
  const own = css.match(/:root\[data-bg='own'\] \{[^}]*\}/)[0];
  assert.match(own, /--backdrop-sky-filter: var\(--wall-filter, none\);/); // no blur unless Dim adds it
  assert.match(own, /--backdrop-sky-transform: scale\(var\(--wall-zoom, 1\)\);/);
  assert.match(own, /var\(--wall-dim-light, 0\)/);
  assert.match(css.match(/\[data-theme='dark'\]\[data-bg='own'\] \{[^}]*\}/)[0], /var\(--wall-dim-dark, 0\)/);
});

// ---------- Storage (pages/api/wallpaper.js) ----------
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const auth = sub => `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub })}.sig`;
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const UPLOADED = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-000000000001.webp`;

// Storage as the server sees it: a signed upload link, the listing (with sizes), the first bytes of a stored photo.
function world({ signedIn = true, key = 'svc', signStatus = 200, signBody = null, listed = [], stored = null } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/billing/status')) return new Response('{}', { status: signedIn ? 200 : 401 });
    if (url.includes('/object/upload/sign/wallpapers/')) {
      const path = url.split('/object/upload/sign/wallpapers/')[1];
      return new Response(signBody ?? JSON.stringify({ url: `/object/upload/sign/wallpapers/${path}?token=up`, token: 'up' }), { status: signStatus });
    }
    if (url.includes('/object/list/wallpapers')) {
      const { search } = JSON.parse(init.body);
      const items = [...listed.map(name => ({ name, id: name, metadata: { size: 1000 } })), ...(stored ? [{ name: stored.name, id: 'new', metadata: { size: stored.size } }] : [])];
      return new Response(JSON.stringify(search ? items.filter(item => item.name.startsWith(search)) : items), { status: 200 });
    }
    if (url.includes('/object/sign/wallpapers/')) return new Response(JSON.stringify({ signedURL: `/object/sign/wallpapers/${url.split('/object/sign/wallpapers/')[1]}?token=t` }), { status: 200 });
    if (init.method === 'DELETE') return new Response('[]', { status: 200 });
    if (url.includes('/object/wallpapers/') && stored) return new Response(stored.bytes, { status: 206 });
    if (url.includes('/object/wallpapers/')) return new Response('{"error":"not_found"}', { status: 400 });
    throw new Error(`unexpected ${url}`);
  };
  const env = { NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: key };
  return { store: createWallpapers({ env, fetch, now: () => 1000 }), calls };
}
const storedAs = (bytes, size = bytes.length) => ({ name: UPLOADED.split('/')[1], bytes, size });

test('start hands back a one-time upload link into the student\'s own folder, never the photo route through Vercel', async () => {
  const { store, calls } = world();
  const result = await store.start(auth(USER));
  assert.equal(result.status, 200);
  assert.match(result.body.path, new RegExp(`^${USER}/[0-9a-f-]{36}\\.webp$`));
  assert.equal(result.body.uploadUrl, `https://db.example.co/storage/v1/object/upload/sign/wallpapers/${result.body.path}?token=up`);
  assert.equal(calls.filter(call => call.url.includes('/object/upload/sign/')).length, 1);
  assert.equal((await world({ signedIn: false }).store.start(auth(USER))).status, 401);
  assert.equal((await world({ key: '' }).store.start(auth(USER))).body.code, 'not_configured');
  assert.equal((await world({ signStatus: 400, signBody: '{"error":"Bucket not found"}' }).store.start(auth(USER))).body.code, 'not_configured');
  // A link storage made for some other path is not passed on.
  assert.equal((await world({ signBody: JSON.stringify({ url: '/object/upload/sign/wallpapers/x/y.webp?token=up' }) }).store.start(auth(USER))).status, 502);
});

test('start clears unfinished uploads past a few, but never the photo in use', async () => {
  const names = ['1', '2', '3', '4', '5'].map(n => `aaaaaaaa-bbbb-4ccc-8ddd-00000000000${n}.webp`);
  const { store, calls } = world({ listed: names });
  const keep = `${USER}/${names[2]}`;
  assert.equal((await store.start(auth(USER), { keep })).status, 200);
  const removed = JSON.parse(calls.find(call => call.init.method === 'DELETE').init.body).prefixes;
  assert.equal(removed.length, 4);
  assert.ok(!removed.includes(keep));
  const few = world({ listed: names.slice(0, 2) });
  await few.store.start(auth(USER), {});
  assert.ok(!few.calls.some(call => call.init.method === 'DELETE'), 'a couple of photos are left alone');
});

test('finish checks what arrived, removes older photos and returns a signed link', async () => {
  const { store, calls } = world({ listed: ['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp', 'notes.txt'], stored: storedAs(WEBP, 3_900_000) });
  const result = await store.finish(auth(USER), { path: UPLOADED });
  assert.equal(result.status, 200);
  assert.equal(result.body.path, UPLOADED);
  assert.equal(result.body.url, `https://db.example.co/storage/v1/object/sign/wallpapers/${UPLOADED}?token=t`);
  assert.equal(result.body.expiresAt, 1000 + 7 * 24 * 3600 * 1000);
  const removed = calls.filter(call => call.init.method === 'DELETE');
  assert.deepEqual(removed.map(call => JSON.parse(call.init.body)), [{ prefixes: [PATH] }]); // the old one, never the new one
  assert.ok(!calls.some(call => call.url.includes('/object/public/')));
});

test('finish deletes and refuses anything that is not a WebP within the bucket limit, and strangers\' paths', async () => {
  const refused = async (stored, status) => {
    const { store, calls } = world({ stored });
    assert.equal((await store.finish(auth(USER), { path: UPLOADED })).status, status);
    assert.deepEqual(JSON.parse(calls.find(call => call.init.method === 'DELETE').init.body), { prefixes: [UPLOADED] });
  };
  await refused(storedAs(PNG), 400);
  await refused(storedAs(WEBP, 7 * 1024 * 1024), 413);
  await refused(storedAs(Buffer.from('ffd8ffe000104a4649460001', 'hex')), 400); // a JPEG under a .webp name
  assert.equal((await world().store.finish(auth(USER), { path: UPLOADED })).status, 404); // nothing was uploaded
  const { store, calls } = world({ stored: storedAs(WEBP) });
  assert.equal((await store.finish(auth(OTHER), { path: UPLOADED })).status, 400);
  assert.equal((await store.finish(auth(USER), { path: '../x.webp' })).status, 400);
  assert.ok(!calls.some(call => call.init.method === 'DELETE'));
  assert.equal((await world({ signedIn: false, stored: storedAs(WEBP) }).store.finish(auth(USER), { path: UPLOADED })).status, 401);
});

test('a link is only ever signed for the student\'s own photo; Remove deletes all of theirs', async () => {
  const { store, calls } = world({ listed: ['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp'] });
  assert.equal((await store.link(auth(USER), PATH)).status, 200);
  assert.equal((await store.link(auth(OTHER), PATH)).status, 404);
  assert.equal((await store.link(auth(USER), `${USER}/../${OTHER}/x.webp`)).status, 404);
  const removed = await store.remove(auth(USER));
  assert.deepEqual(removed, { status: 200, body: { deleted: 1 } });
  assert.deepEqual(JSON.parse(calls.filter(call => call.init.method === 'DELETE').at(-1).init.body), { prefixes: [PATH] });
});
