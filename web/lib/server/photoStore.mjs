// A private photo per student in a Supabase storage bucket: the "Your own" background (W1, lib/server/wallpapers.mjs)
// and the profile photo (lib/server/avatars.mjs). The photo goes straight from the browser to storage, so Vercel's
// 4.5 MB request limit never applies: `start` verifies the student (Classroom API /billing/status) and hands back a
// one-time signed upload URL for <user id>/<random>.webp (the bucket itself refuses anything over its limit or not
// WebP/JPEG); the browser PUTs the WebP it made there; `finish` checks the stored bytes really are a WebP or JPEG
// within the limit (deleting them if not), removes the student's older photos and returns a signed read link. One
// photo per student, so storage stays bounded. Server env: SUPABASE_SERVICE_ROLE_KEY.
import { randomUUID } from 'node:crypto';
import { supabaseUrlFrom } from '../supabaseUrl.mjs';
import { sniffImage, verifiedUserId } from './cardImages.mjs';

const MAX_STORED = 5; // photos one student may have in storage at once (one in use; the rest unfinished uploads)
export const LINK_SECONDS = 7 * 24 * 60 * 60; // the browser keeps the link a week and asks again a day before it ends
// Every stored photo's path: <user id>/<random>.webp (or .jpg). Each bucket's own check (`isPath`) is at least this
// strict; this one is checked again right before a path goes into a storage address, so nothing else can.
const STORED_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg)$/;

export function createPhotoStore(kind, { env = process.env, fetch: fetchImpl = fetch, now = () => Date.now() } = {}) {
  const { bucket: BUCKET, isPath, maxBytes, signIn, notSetUp } = kind;
  const NOT_SET_UP = { status: 503, body: { detail: notSetUp, code: 'not_configured' } };
  const apiBase = (env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  const supabaseUrl = supabaseUrlFrom(env);
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const storage = `${supabaseUrl}/storage/v1`;

  async function student(authorization) {
    const id = String(await verifiedUserId(authorization, { apiBase, fetch: fetchImpl })).toLowerCase();
    return /^[0-9a-f-]{36}$/.test(id) ? id : '';
  }

  async function sign(path) {
    if (!STORED_PATH.test(path)) return null;
    const signed = await fetchImpl(`${storage}/object/sign/${BUCKET}/${path}`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: LINK_SECONDS }),
    }).catch(() => null);
    if (!signed?.ok) return null;
    const data = await signed.json().catch(() => ({}));
    const relative = data.signedURL || data.signedUrl || '';
    if (!relative.startsWith('/')) return null;
    return { url: `${storage}${relative}`, expiresAt: now() + LINK_SECONDS * 1000 };
  }

  async function list(userId) {
    const listed = await fetchImpl(`${storage}/object/list/${BUCKET}`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: userId, limit: 100 }),
    }).catch(() => null);
    if (!listed?.ok) return null;
    const items = await listed.json().catch(() => []);
    return (Array.isArray(items) ? items : []).map(item => `${userId}/${item?.name}`).filter(isPath);
  }

  async function removePaths(paths) {
    if (!paths.length) return true;
    const gone = await fetchImpl(`${storage}/object/${BUCKET}`, {
      method: 'DELETE', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: paths }),
    }).catch(() => null);
    return Boolean(gone?.ok);
  }

  // The stored object's size (from the listing) and its first bytes, or null when it isn't there.
  async function inspect(userId, path) {
    const listed = await fetchImpl(`${storage}/object/list/${BUCKET}`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: userId, limit: 100, search: path.slice(userId.length + 1) }),
    }).catch(() => null);
    const items = listed?.ok ? await listed.json().catch(() => []) : [];
    const item = (Array.isArray(items) ? items : []).find(entry => `${userId}/${entry?.name}` === path);
    if (!item || !STORED_PATH.test(path)) return null;
    const head = await fetchImpl(`${storage}/object/${BUCKET}/${path}`, { headers: { ...headers, Range: 'bytes=0-31' } }).catch(() => null);
    if (!head?.ok) return null;
    const bytes = Buffer.from(await head.arrayBuffer().catch(() => new ArrayBuffer(0))).subarray(0, 32);
    return { size: Number(item.metadata?.size ?? item.metadata?.contentLength ?? NaN), kind: sniffImage(bytes) };
  }

  // POST { step: 'start', keep?: the photo in use } -> { path, uploadUrl } (the browser PUTs the WebP there, then calls finish).
  async function start(authorization, body) {
    if (!serviceKey) return NOT_SET_UP;
    const userId = await student(authorization);
    if (!userId) return { status: 401, body: { detail: signIn } };
    const keep = String(body?.keep || '');
    // An upload link that was never finished leaves a photo behind. One student has at most a few in their folder:
    // past that, everything but the photo in use (`keep`, sent by the browser) is cleared before a new link is made.
    const existing = await list(userId);
    if (existing && existing.length >= MAX_STORED) await removePaths(existing.filter(item => item !== keep));
    const path = `${userId}/${randomUUID()}.webp`;
    const signed = await fetchImpl(`${storage}/object/upload/sign/${BUCKET}/${path}`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}', // as storage-js sends it
    }).catch(() => null);
    if (!signed?.ok) {
      const text = signed ? await signed.text().catch(() => '') : '';
      if (/bucket not found/i.test(text)) return NOT_SET_UP; // the migration hasn't run
      console.error(`[${BUCKET}] sign upload failed`, signed?.status, text.slice(0, 300));
      return { status: 502, body: { detail: "The photo didn't upload. Try again." } };
    }
    const data = await signed.json().catch(() => ({}));
    const relative = String(data.url || '');
    if (!relative.startsWith(`/object/upload/sign/${BUCKET}/${path}?`) || !/[?&]token=[^&]+/.test(relative)) return { status: 502, body: { detail: "The photo didn't upload. Try again." } };
    return { status: 200, body: { path, uploadUrl: `${storage}${relative}` } };
  }

  // POST { step: 'finish', path } -> { path, url, expiresAt }
  async function finish(authorization, body) {
    if (!serviceKey) return NOT_SET_UP;
    const userId = await student(authorization);
    if (!userId) return { status: 401, body: { detail: signIn } };
    const path = String(body?.path || '');
    if (!isPath(path) || !path.startsWith(`${userId}/`)) return { status: 400, body: { detail: 'That file is not a photo.' } };
    const stored = await inspect(userId, path);
    if (!stored) return { status: 404, body: { detail: "The photo didn't upload. Try again." } };
    const fits = Number.isFinite(stored.size) && stored.size > 0 && stored.size <= maxBytes;
    if (!fits || !stored.kind || !['image/webp', 'image/jpeg'].includes(stored.kind.type) || !path.endsWith(`.${stored.kind.ext}`)) {
      await removePaths([path]);
      return fits ? { status: 400, body: { detail: 'That file is not a photo.' } } : { status: 413, body: { detail: 'That photo is too large. Try a smaller one.' } };
    }
    const older = (await list(userId)) || [];
    await removePaths(older.filter(item => item !== path)); // best effort: the next upload or Remove tries again
    const link = await sign(path);
    if (!link) return { status: 502, body: { detail: "The photo didn't upload. Try again." } };
    return { status: 200, body: { path, ...link } };
  }

  // GET ?path= -> { url, expiresAt } for the student's own photo only.
  async function link(authorization, path) {
    if (!serviceKey) return NOT_SET_UP;
    const userId = await student(authorization);
    if (!userId) return { status: 401, body: { detail: 'Sign in again.' } };
    if (!isPath(path) || !path.startsWith(`${userId}/`)) return { status: 404, body: { detail: 'Not found' } };
    const signed = await sign(path);
    return signed ? { status: 200, body: signed } : { status: 404, body: { detail: 'Not found' } };
  }

  // DELETE -> every photo the student stored is removed.
  async function remove(authorization) {
    if (!serviceKey) return NOT_SET_UP;
    const userId = await student(authorization);
    if (!userId) return { status: 401, body: { detail: 'Sign in again.' } };
    const paths = await list(userId);
    if (paths === null) return { status: 502, body: { detail: "The photo couldn't be removed. Try again." } };
    if (!(await removePaths(paths))) return { status: 502, body: { detail: "The photo couldn't be removed. Try again." } };
    return { status: 200, body: { deleted: paths.length } };
  }

  return { start, finish, link, remove };
}
