// Server-only: plan metering and a per-user rate limit for the web app's own AI routes (lectures, guide notes,
// cover icons). The Classroom API checks the sign-in and knows the plan (/billing/status); usage lives in
// Supabase, the same store the API uses, so the limits hold across every server instance:
//   - a rate limit: each try inserts one usage_events row (feature "ai_rate:<route>") and then counts the rows
//     in each window. Insert first, count after, so parallel calls can't all slip under the line.
//   - a plan charge (feature "light"): reserve_feature_usage takes the use under a database lock BEFORE the
//     model is called, release_feature_usage gives it back if the call fails.
// A usage read or write that fails closes the door (503), never opens it. Unlimited accounts
// (UNLIMITED_USER_IDS, reported by /billing/status) skip both. Without SUPABASE_SERVICE_ROLE_KEY (local
// development) there is nowhere to count, so nothing is limited, as in lib/server/lectures.mjs.
import { supabaseUrlFrom } from '../supabaseUrl.mjs';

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

const refuse = (status, code, message, extra = {}, headers = undefined) => ({ ok: false, status, ...(headers ? { headers } : {}), body: { detail: { code, message, ...extra } } });
export const UNAVAILABLE = refuse(503, 'metering_unavailable', "Couldn't check your usage right now. Try again in a moment.");

export function createAiMeter({ env = process.env, fetch: fetchImpl = globalThis.fetch, now = () => new Date(), makeKey = () => globalThis.crypto.randomUUID() } = {}) {
  const supabaseUrl = supabaseUrlFrom(env);
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const metered = Boolean(supabaseUrl && serviceKey);
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  const db = (path, init = {}) => fetchImpl(`${supabaseUrl}${path}`, {
    ...init, headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const rpc = (name, params) => db(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(params) });

  // The signed-in student and their plan, from the Classroom API. null when the sign-in is not accepted.
  async function account(authorization) {
    if (!authorization) return null;
    let response;
    try { response = await fetchImpl(`${apiBase}/billing/status`, { headers: { Authorization: authorization } }); } catch { return null; }
    if (!response?.ok) return null;
    const data = await response.json().catch(() => ({}));
    const userId = userIdFromToken(authorization);
    if (!userId) return null;
    const plan = !data?.plan || data.plan === 'free' ? 'free' : 'pro';
    const tier = ['free', 'pro', 'weapon'].includes(data?.tier) ? data.tier : (plan === 'free' ? 'free' : 'weapon');
    return { userId, plan, tier, unlimited: Boolean(data?.unlimited), features: data?.features || {} };
  }

  // One try in the rate window(s). null = fine, otherwise the refusal to send back.
  async function rateCheck(who, route, windows) {
    try {
      const inserted = await db('/rest/v1/usage_events', {
        method: 'POST', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ user_id: who.userId, feature: `ai_rate:${route}`, model: 'rate', prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 }),
      });
      if (!inserted.ok) return UNAVAILABLE;
      for (const { max, windowMs } of windows) {
        const since = new Date(now().getTime() - windowMs).toISOString();
        const counted = await db(`/rest/v1/usage_events?select=id&user_id=eq.${encodeURIComponent(who.userId)}&feature=eq.${encodeURIComponent(`ai_rate:${route}`)}&created_at=gte.${encodeURIComponent(since)}`, {
          headers: { Prefer: 'count=exact', 'Range-Unit': 'items', Range: '0-0' },
        });
        if (!counted.ok) return UNAVAILABLE;
        const total = Number(/\/(\d+)$/.exec(counted.headers.get('content-range') || '')?.[1]);
        if (!Number.isFinite(total)) return UNAVAILABLE;
        if (total > max) {
          const wait = Math.max(1, Math.ceil(windowMs / 1000));
          return refuse(429, 'rate_limited', 'That was a lot of requests in a short time. Wait a moment and try again.', {}, { 'Retry-After': String(wait) });
        }
      }
      return null;
    } catch {
      return UNAVAILABLE;
    }
  }

  const limitFor = (who, feature) => {
    const sent = Number(who.features?.[feature]?.limit);
    return Number.isFinite(sent) && sent >= 0 ? sent : (FALLBACK_LIMITS[feature]?.[who.tier] ?? 0);
  };
  const limitRefusal = (who, feature, limit) => refuse(402, 'limit_reached', "You've used all of this month's AI reading actions.", {
    feature, plan: who.plan === 'pro' ? 'classroom_plus' : 'free', limit,
  });

  // Take one use of `feature` now. Returns { ok: true, key } or a refusal.
  async function charge(who, feature, route) {
    const limit = limitFor(who, feature);
    const key = `${feature}:${route}:${makeKey()}`.slice(0, 120);
    const month = currentMonth(now());
    try {
      const reserved = await rpc('reserve_feature_usage', { p_user_id: who.userId, p_feature: feature, p_month: month, p_request_key: key, p_limit: limit });
      if (reserved.ok) return (await reserved.json()) === true ? { ok: true, key } : limitRefusal(who, feature, limit);
      const text = await reserved.text().catch(() => '');
      if (!/reserve_feature_usage|PGRST202/i.test(text)) return UNAVAILABLE;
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

  // Before a model call: { ok: true, release() } or { ok: false, status, body, headers? } to send back as is.
  //   route: the name the rate limit and the charge are kept under.   feature: charge this plan feature, or leave out
  //   for a rate limit alone.   windows: [{ max, windowMs }] tries per student.
  async function guard(who, { route, feature = '', windows = [{ max: 6, windowMs: 60_000 }] }) {
    const free = { ok: true, key: '', release: async () => {} };
    if (!who) return { ok: false, status: 401, body: { detail: 'Sign in again.' } };
    if (who.unlimited || !metered) return free;
    const slowed = await rateCheck(who, route, windows);
    if (slowed) return slowed;
    if (!feature) return free;
    const taken = await charge(who, feature, route);
    if (!taken.ok) return taken;
    return { ok: true, key: taken.key, release: () => release(who, taken.key) };
  }

  return { account, guard, metered };
}
