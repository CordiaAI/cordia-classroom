// Profile photo: the order shown (own photo, Google photo, initials), which Google addresses are trusted, and the
// private "avatars" bucket behind the own photo (pages/api/avatar.js, the shared lib/server/photoStore.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AVATAR_STORED_MAX_BYTES, googlePhoto, initialsFor, isAvatarPath } from '../lib/avatar.mjs';
import { createAvatars } from '../lib/server/avatars.mjs';
import { STORE_KEYS } from '../lib/browserStore.mjs';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const PATH = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');

test('the Google photo comes only from Google\'s photo host, sized for a sharp circle', () => {
  assert.equal(googlePhoto({ avatar_url: 'https://lh3.googleusercontent.com/a/ACg8ocK=s96-c' }), 'https://lh3.googleusercontent.com/a/ACg8ocK=s192-c');
  assert.equal(googlePhoto({ picture: 'https://lh3.googleusercontent.com/a/xyz' }), 'https://lh3.googleusercontent.com/a/xyz=s192-c');
  assert.equal(googlePhoto({ avatar_url: 'https://lh3.googleusercontent.com/a/x=s96-c?foo=1#y' }), 'https://lh3.googleusercontent.com/a/x=s192-c');
  for (const bad of ['http://lh3.googleusercontent.com/a/x', 'https://evil.example/a.png', 'https://lh3.googleusercontent.com.evil.example/a',
    'https://user:pw@lh3.googleusercontent.com/a', 'https://lh3.googleusercontent.com:444/a', 'javascript:alert(1)', 'nope', 42, null]) {
    assert.equal(googlePhoto({ avatar_url: bad }), '', String(bad));
  }
  assert.equal(googlePhoto(null), '');
  assert.equal(googlePhoto({}), '');
});

test('initials come from the real name, else the email\'s local part', () => {
  assert.equal(initialsFor('Jane Doe', 'x@y.z'), 'JD');
  assert.equal(initialsFor('', 'jane.doe@school.edu'), 'JD');
  assert.equal(initialsFor('', ''), '');
});

test('only a photo in a student\'s own folder is an avatar path', () => {
  assert.equal(isAvatarPath(PATH), true);
  for (const bad of ['../x.webp', `${USER}/x.webp`, `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.svg`, `https://evil/${PATH}`, null]) assert.equal(isAvatarPath(bad), false, bad);
});

test('the CSP lets images load from Google\'s photo host and nowhere new', () => {
  assert.match(read('../next.config.js'), /`img-src 'self' data: blob: https:\/\/\$\{supabaseHost\} https:\/\/lh3\.googleusercontent\.com`/);
});

test('the signed link is student data: cleared at sign-out', () => {
  assert.equal(STORE_KEYS.find(entry => entry.name === 'cordiaAvatar')?.kind, 'student');
});

test('every account avatar shows the photo, with initials as the fallback', () => {
  // LegacySidebar's third is the phone menu's account row.
  for (const [file, count] of [['../components/Sidebar.js', 2], ['../components/LegacySidebar.js', 3]]) {
    assert.equal((read(file).match(/<AvatarPhoto>\{initials \|\|/g) || []).length, count, file);
  }
  assert.match(read('../pages/settings.js'), /<AccountPhotoButton initials=\{initials\}/);
  assert.match(read('../components/AvatarPhoto.js'), /referrerPolicy="no-referrer"/);
});

test('removing the photo deletes it after the Undo, unless a new one took its place', () => {
  const source = read('../components/AccountPhoto.js');
  assert.match(source, /if \(mine !== removal \|\| avatarPath\(\)\) return;/);
  assert.match(source, /if \(skipped && !avatarPath\(\)\) removeAvatar\(\)/);
  assert.match(source, /onFinal: finish/);
  assert.match(source, /addEventListener\('pagehide', finish\)/);
});

test('the bucket migration is private, server-writes-only, and owner-scoped', () => {
  const sql = read('../../supabase/migrations/20261218180000_avatars.sql');
  assert.match(sql, /values \('avatars', 'avatars', false, 2097152, array\['image\/webp', 'image\/jpeg'\]\)/);
  assert.equal(2097152, AVATAR_STORED_MAX_BYTES);
  assert.doesNotMatch(sql, /for (insert|update)/i);
  assert.equal((sql.match(/\(storage\.foldername\(name\)\)\[1\] = \(select auth\.uid\(\)\)::text/g) || []).length, 2);
});

test('account deletion clears the avatars bucket', () => {
  assert.match(read('../../backend/routers/auth.py'), /_remove_card_images\(supabase, user_id, "avatars"\)/);
});

// ---------- Storage ----------
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const auth = sub => `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub })}.sig`;
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);
const UPLOADED = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-000000000001.webp`;

function world({ signedIn = true, listed = [], stored = null } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/billing/status')) return new Response('{}', { status: signedIn ? 200 : 401 });
    if (url.includes('/object/upload/sign/avatars/')) {
      const path = url.split('/object/upload/sign/avatars/')[1];
      return new Response(JSON.stringify({ url: `/object/upload/sign/avatars/${path}?token=up` }), { status: 200 });
    }
    if (url.includes('/object/list/avatars')) {
      const { search } = JSON.parse(init.body);
      const items = [...listed.map(name => ({ name, id: name, metadata: { size: 1000 } })), ...(stored ? [{ name: stored.name, id: 'new', metadata: { size: stored.size } }] : [])];
      return new Response(JSON.stringify(search ? items.filter(item => item.name.startsWith(search)) : items), { status: 200 });
    }
    if (url.includes('/object/sign/avatars/')) return new Response(JSON.stringify({ signedURL: `/object/sign/avatars/${url.split('/object/sign/avatars/')[1]}?token=t` }), { status: 200 });
    if (init.method === 'DELETE') return new Response('[]', { status: 200 });
    if (url.includes('/object/avatars/') && stored) return new Response(stored.bytes, { status: 206 });
    throw new Error(`unexpected ${url}`);
  };
  const env = { NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' };
  return { store: createAvatars({ env, fetch, now: () => 1000 }), calls };
}

test('uploads go into the student\'s own folder of the avatars bucket and are checked on arrival', async () => {
  const started = await world().store.start(auth(USER));
  assert.equal(started.status, 200);
  assert.match(started.body.uploadUrl, new RegExp(`/storage/v1/object/upload/sign/avatars/${USER}/[0-9a-f-]{36}\\.webp\\?token=up$`));
  assert.equal((await world({ signedIn: false }).store.start(auth(USER))).body.detail, 'Sign in again to add your photo.');
  const name = UPLOADED.split('/')[1];
  const { store, calls } = world({ listed: [PATH.split('/')[1]], stored: { name, bytes: WEBP, size: 50_000 } });
  const finished = await store.finish(auth(USER), { path: UPLOADED });
  assert.equal(finished.status, 200);
  assert.equal(finished.body.url, `https://db.example.co/storage/v1/object/sign/avatars/${UPLOADED}?token=t`);
  assert.deepEqual(JSON.parse(calls.find(call => call.init.method === 'DELETE').init.body), { prefixes: [PATH] });
  // Over the bucket's 2 MB: deleted and refused.
  const big = world({ stored: { name, bytes: WEBP, size: 3 * 1024 * 1024 } });
  assert.equal((await big.store.finish(auth(USER), { path: UPLOADED })).status, 413);
  assert.equal((await world({ stored: { name, bytes: WEBP, size: 10 } }).store.finish(auth(OTHER), { path: UPLOADED })).status, 400);
});

test('a link is only signed for the student\'s own photo; Remove deletes all of theirs', async () => {
  const { store, calls } = world({ listed: [PATH.split('/')[1]] });
  assert.equal((await store.link(auth(USER), PATH)).status, 200);
  assert.equal((await store.link(auth(OTHER), PATH)).status, 404);
  assert.deepEqual(await store.remove(auth(USER)), { status: 200, body: { deleted: 1 } });
  assert.deepEqual(JSON.parse(calls.filter(call => call.init.method === 'DELETE').at(-1).init.body), { prefixes: [PATH] });
});
