// Short-lived memory cache for read requests, so moving between tabs shows data at once instead of
// refetching everything. It lives for the page session only (no storage), per signed-in account.
//
// Rules:
// - Only GETs to read-mostly paths are cached (CACHED); polls and anything that changes on its own
//   (jobs, Tutor, billing, Canvas sync, notifications) always go to the server.
// - An answer is reused for FRESH_MS. Two screens asking for the same path at once share one request.
// - Any successful write (POST/PUT/PATCH/DELETE) clears the whole cache, except telemetry writes,
//   because a write can change what several lists show. Signing in or out clears it too.

export const FRESH_MS = 60_000;
const MAX_ENTRIES = 300;

const CACHED = /^\/(guides|folders|classes|classrooms|auth\/me|profiles\/me|stats\/(overview|streak|insights)|smart_notes|calendar\/(coursework|connection)|connectors(\?|$)|sharing\/settings|onboarding|memories|quiz\/)/;
const TELEMETRY_WRITES = /^\/(stats\/log-session|stats\/beacon)/;

const entries = new Map(); // key -> { at, data }
const inflight = new Map(); // key -> Promise
let generation = 0; // bumps on every clear, so a request started before a write never refills the cache

export const isCacheable = (method, path) => (method || 'GET').toUpperCase() === 'GET' && CACHED.test(path);
export const clearsCache = (method, path) => (method || 'GET').toUpperCase() !== 'GET' && !TELEMETRY_WRITES.test(path);

const copy = data => (data && typeof data === 'object' ? structuredClone(data) : data);

export function clearApiCache() {
  entries.clear();
  inflight.clear();
  generation += 1;
}

// load() does the real request and resolves to { data, ok }; only ok answers are kept.
export async function cachedRead(key, load, now = Date.now) {
  const hit = entries.get(key);
  if (hit && now() - hit.at < FRESH_MS) return copy(hit.data);
  if (inflight.has(key)) return copy(await inflight.get(key));

  const started = generation;
  const request = load().then(({ data, ok }) => {
    if (ok && started === generation) {
      entries.delete(key);
      entries.set(key, { at: now(), data });
      if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
    }
    return data;
  }).finally(() => {
    if (inflight.get(key) === request) inflight.delete(key);
  });
  inflight.set(key, request);
  return copy(await request);
}
