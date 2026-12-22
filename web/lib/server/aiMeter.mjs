// Server-only: plan metering and a per-user rate limit for the web app's own AI routes (lectures, guide notes,
// cover icons). The Classroom API checks the sign-in and knows the plan (/billing/status); usage lives in
// Supabase, the same store the API uses, so the limits hold across every server instance:
//   - a rate limit: take_ai_rate counts the tries in each window and records this one in a single locked call,
//     so parallel calls can't all slip under the line and a refused try leaves nothing behind. Until that function
//     exists, each try inserts a usage_events row (feature "ai_rate:<route>"), counts, and deletes its own row
//     again when it is refused.
//   - a plan charge (feature "light"): reserve_feature_usage takes the use under a database lock BEFORE the
//     model is called, release_feature_usage gives it back if the call fails.
// A usage read or write that fails closes the door (503), never opens it. Unlimited accounts
// (UNLIMITED_USER_IDS, reported by /billing/status) skip both. Without SUPABASE_SERVICE_ROLE_KEY (local
// development) there is nowhere to count, so nothing is limited, as in lib/server/lectures.mjs; in production
// (VERCEL_ENV or NODE_ENV "production") a missing key is a misconfiguration and the request is refused (503).
import { supabaseUrlFrom } from '../supabaseUrl.mjs';
import { createAiBudget } from './aiBudget.mjs';
import { functionMissing } from './databaseErrors.mjs';

// Only used when /billing/status doesn't send a limit.
export const FALLBACK_LIMITS = { light: { free: 30, pro: 500, weapon: 500 } };
export const currentMonth = (date = new Date()) => date.toISOString().slice(0, 7);

export function userIdFromToken(authorization) {
  try {
    const payload = String(authorization || '').replace(/^Bearer\s+/i, '').split('.')[1];
    return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()).sub || '';
  } catch {
    return '';
  }
}

export { functionMissing };
export const isProduction = env => env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production';
// What account() returns when the Classroom API can't be reached (not the same as a refused sign-in).
export const ACCOUNT_UNAVAILABLE = Object.freeze({ unavailable: true });
const STATUS_TIMEOUT_MS = 8000;

// Take `units` uses of one plan feature before the work runs (reserve_feature_usage, one ledger row each), all or
// nothing: the first row is taken only if every unit fits under `limit`, and if a later one is refused (another
// request took the last room in between) the ones already taken are given back. rpc(name, params) -> Response.
// Returns { ok: true, keys, release(only?) } (release gives them all back when the work fails, or just the keys in
// `only`), or { limit: true },
// { missing: true } (the database function isn't there yet) or { unavailable: true }. Shared by every metered
// route, so a per-plan cap added here covers them all.
export async function reserveUnits(rpc, { userId, feature, month, key, limit, units = 1 }) {
  const count = Math.max(1, Math.trunc(units) || 1);
  const keys = Array.from({ length: count }, (_, at) => (at ? `${key}:${at + 1}` : key).slice(0, 120));
  const taken = [];
  const release = async (only = null) => {
    await Promise.all(taken.filter(item => !only || only.includes(item)).map(item => rpc('release_feature_usage', { p_user_id: userId, p_request_key: item }).catch(() => null)));
  };
  for (const [at, item] of keys.entries()) {
    let response;
    try {
      response = await rpc('reserve_feature_usage', { p_user_id: userId, p_feature: feature, p_month: month, p_request_key: item, p_limit: at ? limit : limit - (count - 1) });
    } catch { taken.push(item); await release(); return { unavailable: true }; } // the row may have been written before the error
    if (!response?.ok) {
      const text = await response?.text?.().catch(() => '') ?? '';
      await release();
      return functionMissing(text) ? { missing: true } : { unavailable: true };
    }
    const granted = await response.json().catch(() => undefined);
    if (granted === undefined) { taken.push(item); await release(); return { unavailable: true }; } // unreadable: the row may exist
    if (granted !== true) { await release(); return { limit: true }; }
    taken.push(item);
  }
  return { ok: true, keys, release };
}

const refuse = (status, code, message, extra = {}, headers = undefined) => ({ ok: false, status, ...(headers ? { headers } : {}), body: { detail: { code, message, ...extra } } });
export const UNAVAILABLE = refuse(503, 'metering_unavailable', "Couldn't check your usage right now. Try again in a moment.");

export function createAiMeter({ env = process.env, fetch: fetchImpl = globalThis.fetch, now = () => new Date(), makeKey = () => globalThis.crypto.randomUUID() } = {}) {
  const supabaseUrl = supabaseUrlFrom(env);
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const metered = Boolean(supabaseUrl && serviceKey);
  const production = isProduction(env);
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  const db = (path, init = {}) => fetchImpl(`${supabaseUrl}${path}`, {
    signal: AbortSignal.timeout(8000),
    ...init, headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const budget = createAiBudget({ env, fetch: fetchImpl });
  const rpc = (name, params) => db(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(params) });

  // The signed-in student and their plan, from the Classroom API. null when the sign-in is not accepted;
  // ACCOUNT_UNAVAILABLE when the API can't be reached in time or fails (the caller answers 503, not 401).
  async function account(authorization) {
    if (!authorization) return null;
    let response;
    try {
      response = await fetchImpl(`${apiBase}/billing/status`, { headers: { Authorization: authorization }, signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
    } catch { return ACCOUNT_UNAVAILABLE; }
    if (!response) return ACCOUNT_UNAVAILABLE;
    if (response.status >= 500) return ACCOUNT_UNAVAILABLE;
    if (!response.ok) return null;
    const data = await response.json().catch(() => ({}));
    const userId = userIdFromToken(authorization);
    if (!userId) return null;
    const plan = !data?.plan || data.plan === 'free' ? 'free' : 'pro';
    const tier = ['free', 'pro', 'weapon'].includes(data?.tier) ? data.tier : (plan === 'free' ? 'free' : 'weapon');
    return { userId, plan, tier, budgetTier: data?.on_trial ? 'trial' : tier, unlimited: Boolean(data?.unlimited), features: data?.features || {} };
  }

  // One try in the rate window(s). null = fine, otherwise the refusal to send back.
  const tooMany = windows => {
    const wait = Math.max(1, Math.ceil(Math.min(...windows.map(item => item.windowMs)) / 1000));
    return refuse(429, 'rate_limited', 'That was a lot of requests in a short time. Wait a moment and try again.', {}, { 'Retry-After': String(wait) });
  };

  async function rateCheck(who, route, windows) {
    try {
      const taken = await rpc('take_ai_rate', { p_user_id: who.userId, p_route: route, p_windows_s: windows.map(item => Math.ceil(item.windowMs / 1000)), p_maxes: windows.map(item => item.max) });
      if (taken.ok) {
        const answer = await taken.json();
        if (answer === true) return null;
        return answer === false ? tooMany(windows) : UNAVAILABLE;
      }
      if (!functionMissing(await taken.text().catch(() => ''))) return UNAVAILABLE;
      return await legacyRateCheck(who, route, windows);
    } catch {
      return UNAVAILABLE;
    }
  }

  // Before take_ai_rate exists: insert, count, and take the row back out when the try is refused.
  async function legacyRateCheck(who, route, windows) {
    const feature = `ai_rate:${route}`;
    const inserted = await db('/rest/v1/usage_events?select=id', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ user_id: who.userId, feature, model: 'rate', prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 }),
    });
    if (!inserted.ok) return UNAVAILABLE;
    const id = (await inserted.json().catch(() => null))?.[0]?.id;
    const takeBack = async () => { if (id !== undefined) await db(`/rest/v1/usage_events?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {}); };
    for (const { max, windowMs } of windows) {
      const since = new Date(now().getTime() - windowMs).toISOString();
      const counted = await db(`/rest/v1/usage_events?select=id&user_id=eq.${encodeURIComponent(who.userId)}&feature=eq.${encodeURIComponent(feature)}&created_at=gte.${encodeURIComponent(since)}`, {
        headers: { Prefer: 'count=exact', 'Range-Unit': 'items', Range: '0-0' },
      });
      const total = counted.ok ? Number(/\/(\d+)$/.exec(counted.headers.get('content-range') || '')?.[1]) : NaN;
      if (!Number.isFinite(total)) { await takeBack(); return UNAVAILABLE; }
      if (total > max) { await takeBack(); return tooMany(windows); }
    }
    return null;
  }

  // The plan's limit for a feature: a number, null when /billing/status sends the feature with no limit (nothing
  // to take), or the fallback table when it doesn't send the feature.
  const limitFor = (who, feature) => {
    const entry = who.features?.[feature];
    if (entry && entry.limit == null) return null;
    const sent = Number(entry?.limit);
    return Number.isFinite(sent) && sent >= 0 ? sent : (FALLBACK_LIMITS[feature]?.[who.tier] ?? 0);
  };
  const limitRefusal = (who, feature, limit) => refuse(402, 'limit_reached', "You've used all of this month's AI reading actions.", {
    feature, plan: who.plan === 'pro' ? 'classroom_plus' : 'free', limit,
  });

  // Take one use of `feature` now. Returns { ok: true, key } or a refusal.
  async function charge(who, feature, route) {
    const limit = limitFor(who, feature);
    if (limit === null) return { ok: true, key: '' };
    const key = `${feature}:${route}:${makeKey()}`.slice(0, 120);
    const month = currentMonth(now());
    try {
      const reserved = await reserveUnits(rpc, { userId: who.userId, feature, month, key, limit });
      if (reserved.ok) return { ok: true, key };
      if (reserved.limit) return limitRefusal(who, feature, limit);
      if (!reserved.missing) return UNAVAILABLE;
      // The migration with reserve_feature_usage isn't applied yet: check, then charge under the same server key.
      const counts = await rpc('feature_usage_counts', { p_user_id: who.userId, p_month: month });
      if (!counts.ok) return UNAVAILABLE;
      const used = Number(((await counts.json()) || []).find(row => row.feature === feature)?.used || 0);
      if (used >= limit) return limitRefusal(who, feature, limit);
      const recorded = await rpc('record_feature_usage', { p_user_id: who.userId, p_feature: feature, p_month: month, p_request_key: key });
      return recorded.ok ? { ok: true, key } : UNAVAILABLE;
    } catch {
      return UNAVAILABLE;
    }
  }

  async function release(who, key) {
    if (!key) return;
    try { await rpc('release_feature_usage', { p_user_id: who.userId, p_request_key: key }); } catch { /* a refund that fails must not hide the real result */ }
  }

  // Before a model call: { ok: true, release(), run(fn) } or { ok: false, status, body, headers? } to send back as is.
  //   route: the name the rate limit and the charge are kept under.   feature: charge this plan feature, or leave out
  //   for a rate limit alone.   estimate: what the call may cost (aiBudget.mjs ESTIMATES); then the model is called inside
  //   run(), and a refusal with `paused` means the month's AI budget is used up.   windows: [{ max, windowMs }] tries per student.
  async function guard(who, { route, feature = '', estimate = '', windows = [{ max: 6, windowMs: 60_000 }] }) {
    const free = { ok: true, key: '', release: async () => {}, run: fn => fn() };
    if (!who) return { ok: false, status: 401, body: { detail: 'Sign in again.' } };
    if (who.unavailable) return UNAVAILABLE;
    if (who.unlimited) return estimate ? { ...free, ...(await budget.start(who, { feature: route, estimate })) } : free;
    if (!metered) {
      if (!production) return free;
      console.error('[ai-meter] SUPABASE_SERVICE_ROLE_KEY or the Supabase URL is missing in production: refusing the request instead of running it unmetered');
      return UNAVAILABLE;
    }
    const slowed = await rateCheck(who, route, windows);
    if (slowed) return slowed;
    const spend = estimate ? await budget.start(who, { feature: route, estimate }) : free;
    if (!spend.ok) return spend;
    if (!feature) return { ...free, ...spend };
    const taken = await charge(who, feature, route);
    if (!taken.ok) { await spend.finish?.(); return taken; }
    return { ...free, ...spend, key: taken.key, release: () => release(who, taken.key) };
  }

  return { account, guard, metered, production };
}
