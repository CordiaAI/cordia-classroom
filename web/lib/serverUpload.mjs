// The one-time upload of what this browser kept before the server had it (Retain misses and the
// study log), merged with what the server already holds from other devices. Pure: the caller
// passes everything in, so it runs under node --test.
//
// Which guides the student owns comes from the Classroom API (GET /guides/ids, taken from their
// token), never from the browser reading study_guides: that table has no grants for the browser,
// by design. The writes go to retain_misses and study_days, where row-level security lets a
// student write only rows whose user_id is theirs, and the primary keys (user_id, guide_id) and
// (user_id, day) make an upsert land on the same row however often it repeats.
import { mergeRetainMisses } from './retainMisses.mjs';
import { dayToRow, mergeDay } from './studyDays.mjs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ownedIds: the ids the API says this student owns, or null when it could not say.
// Returns true when everything was written (the caller then sets its once-only marker).
export async function uploadBrowserCopies({ rest, userId, ownedIds, serverMisses, serverDays, localMisses, localActivity, cutoffDay, upsertHeaders, now = () => new Date().toISOString() }) {
  if (!Array.isArray(ownedIds)) return false;
  const owned = new Set(ownedIds);
  const missRows = [];
  for (const [guideId, items] of Object.entries(localMisses || {})) {
    if (!owned.has(guideId) || !Array.isArray(items) || !items.length) continue;
    const merged = mergeRetainMisses(serverMisses[guideId] || [], items);
    serverMisses[guideId] = merged;
    missRows.push({ user_id: userId, guide_id: guideId, items: merged, updated_at: now() });
  }
  const dayRows = [];
  for (const [day, entry] of Object.entries(localActivity || {})) {
    if (day < cutoffDay || !DAY.test(day)) continue;
    serverDays[day] = mergeDay(serverDays[day], entry);
    dayRows.push(dayToRow(userId, day, serverDays[day]));
  }
  for (const [table, rows] of [['retain_misses', missRows], ['study_days', dayRows]]) {
    for (let start = 0; start < rows.length; start += 200) {
      const { ok } = await rest(`/rest/v1/${table}`, { method: 'POST', headers: upsertHeaders, body: rows.slice(start, start + 200) });
      if (!ok) return false;
    }
  }
  return true;
}

// ids from the answer of GET /guides/ids, or null when it isn't one.
export function ownedIdsFrom(answer) {
  return answer && Array.isArray(answer.ids) ? answer.ids.filter(id => typeof id === 'string') : null;
}
