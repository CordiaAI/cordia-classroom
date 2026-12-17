// "Your own" background (W1). Flow: verify the student (Classroom API /billing/status) -> check the bytes are
// really a WebP or JPEG under 6 MB (the browser already shrank and re-encoded it) -> store it in the private
// "wallpapers" bucket at <user id>/<random>.<ext> -> remove the student's older ones -> return a signed link.
// One photo per student at a time, so storage stays bounded. Server env: SUPABASE_SERVICE_ROLE_KEY.
// The bucket and its owner-only rules: supabase/migrations/20261217120000_wallpapers.sql.
import { randomUUID } from 'node:crypto';
import { supabaseUrlFrom } from '../supabaseUrl.mjs';
import { sniffImage, verifiedUserId } from './cardImages.mjs';
import { WALLPAPER_STORED_MAX_BYTES, isWallpaperPath } from '../wallpaper.mjs';

export const BUCKET = 'wallpapers';
export const LINK_SECONDS = 7 * 24 * 60 * 60; // the browser keeps the link a week and asks again a day before it ends
const NOT_SET_UP = { status: 503, body: { detail: "Your own background isn't set up yet. Pick one of the others for now.", code: 'not_configured' } };

export function createWallpapers({ env = process.env, fetch: fetchImpl = fetch, now = () => Date.now() } = {}) {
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
    return (Array.isArray(items) ? items : []).map(item => `${userId}/${item?.name}`).filter(isWallpaperPath);
  }

  async function removePaths(paths) {
    if (!paths.length) return true;
    const gone = await fetchImpl(`${storage}/object/${BUCKET}`, {
      method: 'DELETE', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: paths }),
    }).catch(() => null);
    return Boolean(gone?.ok);
  }

  // POST { image: data URL } -> { path, url, expiresAt }
  async function upload(authorization, body) {
    if (!serviceKey) return NOT_SET_UP;
    const userId = await student(authorization);
    if (!userId) return { status: 401, body: { detail: 'Sign in again to add your own background.' } };
    const match = /^data:image\/(?:webp|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(body?.image || ''));
    if (!match) return { status: 400, body: { detail: 'That file is not a photo.' } };
    const bytes = Buffer.from(match[1], 'base64');
    if (bytes.length > WALLPAPER_STORED_MAX_BYTES) return { status: 413, body: { detail: 'That photo is too large. Try a smaller one.' } };
    const kind = sniffImage(bytes);
    if (!kind || !['image/webp', 'image/jpeg'].includes(kind.type)) return { status: 400, body: { detail: 'That file is not a photo.' } };
    const older = (await list(userId)) || [];
    const path = `${userId}/${randomUUID()}.${kind.ext}`;
    const stored = await fetchImpl(`${storage}/object/${BUCKET}/${path}`, {
      method: 'POST', headers: { ...headers, 'Content-Type': kind.type, 'Cache-Control': 'max-age=31536000' }, body: bytes,
    }).catch(() => null);
    if (!stored?.ok) {
      const text = stored ? await stored.text().catch(() => '') : '';
      if (/bucket not found/i.test(text)) return NOT_SET_UP; // the migration hasn't run
      console.error('[wallpaper] store failed', stored?.status, text.slice(0, 300));
      return { status: 502, body: { detail: "The photo didn't upload. Try again." } };
    }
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
    if (!isWallpaperPath(path) || !path.startsWith(`${userId}/`)) return { status: 404, body: { detail: 'Not found' } };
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

  return { upload, link, remove };
}
