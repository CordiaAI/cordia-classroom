// Once per page load for the signed-in student: tells the server their time zone, and brings
// Retain misses and the daily study log down from the server into this browser's copy. The first
// time (per browser) it uploads what this browser kept before the server had it, merged with what
// the server already has from other devices. Until the migration that adds these tables has run,
// every call fails quietly and the browser's copy stays as it was.
import { apiFetch, getToken, getUserId } from './api';
import { readUserValue, replaceRetainMisses, retainMisses, writeUserValue } from './userStore';
import { KEEP_ACTIVITY_DAYS, dayKey, readActivity, replaceActivity } from './activity';
import { rowToDay } from './studyDays.mjs';
import { UPSERT, supabaseRest } from './serverCopies';
import { ownedIdsFrom, uploadBrowserCopies } from './serverUpload.mjs';

const UPLOADED = 'cordiaServerCopies';
const ZONE_SENT = 'cordiaTimeZoneSent';
let syncedFor = '';

async function sendTimeZone(rest) {
  let zone = '';
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { zone = ''; }
  if (!zone || readUserValue(ZONE_SENT) === zone) return;
  const { ok } = await rest('/rest/v1/rpc/set_my_timezone', { method: 'POST', body: { tz: zone } });
  if (ok) writeUserValue(ZONE_SENT, zone);
}

// What this browser had before the server kept it, merged into the server's copy.
async function uploadOnce(rest, userId, serverMisses, serverDays) {
  const ownedIds = ownedIdsFrom(await apiFetch('/guides/ids', { cache: 'no-store', quiet: true }));
  return uploadBrowserCopies({
    rest, userId, ownedIds, serverMisses, serverDays,
    localMisses: retainMisses(), localActivity: readActivity(),
    cutoffDay: dayKey(Date.now() - KEEP_ACTIVITY_DAYS * 86400000), upsertHeaders: UPSERT,
  });
}

// Two tabs opening together: the second waits for the first, then sees its marker and skips.
async function withUploadLock(work) {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
  return locks?.request ? locks.request('cordia-server-upload', work) : work();
}

export async function syncServerCopies() {
  const userId = getUserId();
  if (typeof window === 'undefined' || !getToken() || !userId || syncedFor === userId) return;
  syncedFor = userId;
  const rest = supabaseRest();
  try {
    await sendTimeZone(rest);
    // One tab at a time reads, uploads and refreshes, so a second tab opening together sees the
    // first one's marker and server copy instead of uploading again.
    const done = await withUploadLock(async () => {
      // The account may have changed while this waited for the lock: touch nothing then.
      if (getUserId() !== userId) return false;
      const cutoff = dayKey(Date.now() - KEEP_ACTIVITY_DAYS * 86400000);
      const [misses, days] = await Promise.all([
        rest('/rest/v1/retain_misses?select=guide_id,items'),
        rest(`/rest/v1/study_days?select=day,minutes,cards,right_count,total,guides&day=gte.${cutoff}`),
      ]);
      if (getUserId() !== userId) return false;
      if (!misses.ok || !days.ok || !Array.isArray(misses.data) || !Array.isArray(days.data)) return false;
      const serverMisses = Object.fromEntries(misses.data.map(row => [row.guide_id, Array.isArray(row.items) ? row.items : []]));
      const serverDays = Object.fromEntries(days.data.map(row => [row.day, rowToDay(row)]));
      if (!readUserValue(UPLOADED)) {
        if (!(await uploadOnce(rest, userId, serverMisses, serverDays))) return false;
        writeUserValue(UPLOADED, 1);
      }
      replaceRetainMisses(serverMisses);
      replaceActivity(serverDays);
      return true;
    });
    if (!done && syncedFor === userId) syncedFor = '';
  } catch {
    syncedFor = '';
  }
}
