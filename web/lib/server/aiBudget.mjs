// Server-only: the student's monthly AI budget for the web app's own AI routes, the same one the Classroom API keeps
// (backend/services/ai_budget.py; prices, caps and totals are in the database, supabase/migrations/*_ai_budget.sql).
//   start(who, {...})  before an AI request: { ok: true, mode, run, finish }, or the 402 to send back when the month's
//                      AI is paused. mode 'saver' is past the cap: lighter model, flat visuals.
//   run(fn)            runs fn; every aiChat call inside it uses the mode's model and is written down as the student's
//                      usage, and the held estimate is given back when fn ends.
// If the budget can't be read the request runs as 'saver'. Before the migration is applied nothing is capped, as the
// API does. An unlimited account is never capped but its usage is still written down.
import { AsyncLocalStorage } from 'node:async_hooks';
import { supabaseUrlFrom } from '../supabaseUrl.mjs';
import { functionMissing } from './databaseErrors.mjs';
import { nextReset } from '../plans.js';

const running = new AsyncLocalStorage();
export const LIGHT_MODEL = 'claude-haiku-5-5';

// Held while a request runs, in millionths of a dollar: [normal models, light model]. Above the usual measured cost.
export const ESTIMATES = {
  lecture_chunk: [1000, 1000],
  lecture_notes: [30_000, 2000],
  lecture_title: [10_000, 1000],
  lecture_save: [250_000, 15_000],
  guide_notes: [120_000, 8000],
  cover_icons: [1000, 1000],
  note_label: [15_000, 1000],
  visual_part: [1000, 1000],
  visual: [60_000, 4000],
  visual_3d: [200_000, 4000],
  visual_detailed: [350_000, 4000], // planned, checked (planned again), then built: about $0.15 to $0.20, more with a second try
  napkin: [100_000, 100_000],
};

// The model a call inside run() uses.
export function budgetedProvider(provider) {
  if (running.getStore()?.mode !== 'saver' || provider?.name !== 'anthropic') return provider;
  return { ...provider, chatModel: LIGHT_MODEL };
}

// Writes one call down for the student it runs for: { model, prompt, completion }. Outside run() it does nothing.
export async function recordUsage(usage) {
  await running.getStore()?.record(usage);
}

// Tokens of a call that never said (stopped or timed out part way): the prompt by its length, the answer by how long it
// was written for at a fast 120 tokens a second, never more than it was allowed.
export function estimateTokens({ chars, ms, maxTokens }) {
  return { prompt: Math.ceil(chars / 3), completion: Math.min(maxTokens, Math.ceil(ms * 0.12)) };
}

const NEVER_REACHED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

export function createAiBudget({ env = process.env, fetch: fetchImpl = globalThis.fetch, makeKey = () => globalThis.crypto.randomUUID() } = {}) {
  const supabaseUrl = supabaseUrlFrom(env);
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const metered = Boolean(supabaseUrl && serviceKey);
  const post = (path, body) => fetchImpl(`${supabaseUrl}/rest/v1/${path}`, {
    method: 'POST', signal: AbortSignal.timeout(5000), body: JSON.stringify(body),
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
  });

  // One usage row: a lost row is spend nobody sees. Tried again only when the first try can't have been written (refused,
  // or never reached), so no call is counted twice. Never throws.
  async function write(userId, feature, { model, prompt = 0, completion = 0, cached = 0 }) {
    if (!metered || !userId) return;
    const row = { user_id: userId, feature, model, prompt_tokens: Math.round(prompt), completion_tokens: Math.round(completion), cached_tokens: Math.round(cached) };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await post('usage_events', row);
        if (response?.ok) return;
        if (response.status >= 500) break;
      } catch (error) {
        if (!NEVER_REACHED.has(error?.cause?.code)) break;
      }
    }
    console.error('[ai-budget] a usage row was not written', feature);
  }

  async function decide(who, key, [full, saver]) {
    if (!metered || who.unlimited) return 'full';
    try {
      const response = await post('rpc/ai_budget_start', { p_user_id: who.userId, p_tier: who.budgetTier || who.tier, p_key: key, p_full: full, p_saver: saver });
      if (response.ok) {
        const mode = (await response.json())?.mode;
        if (['full', 'saver', 'stop'].includes(mode)) return mode;
      } else if (functionMissing(await response.text().catch(() => ''))) return 'full';
    } catch { /* unreadable: the light model */ }
    console.error('[ai-budget] the budget could not be read; using the light model');
    return 'saver';
  }

  // feature: the name its usage rows carry. estimate: a key of ESTIMATES.
  async function start(who, { feature, estimate = feature }) {
    const key = makeKey();
    const mode = await decide(who, key, ESTIMATES[estimate]);
    if (mode === 'stop') return paused(who);
    let open = metered && !who.unlimited;
    async function finish() {
      if (!open) return;
      open = false;
      try { await post('rpc/ai_budget_finish', { p_key: key }); } catch { /* it runs out by itself after 20 minutes */ }
    }
    const store = { mode, record: usage => write(who.userId, feature, usage) };
    return { ok: true, mode, finish, run: async fn => { try { return await running.run(store, fn); } finally { await finish(); } } };
  }

  return { start };
}

function paused(who) {
  const trial = who.budgetTier === 'trial';
  const resets = nextReset();
  return {
    ok: false, paused: true, status: 402,
    body: { detail: {
      code: 'limit_reached', feature: 'ai_budget', plan: who.plan === 'pro' ? 'classroom_plus' : 'free', tier: who.tier,
      upgrade_tier: trial || who.tier === 'pro' ? 'weapon' : who.tier === 'free' ? 'pro' : null,
      resets_at: resets, message: "You've hit this month's AI limit.",
    } },
  };
}
