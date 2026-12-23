// Server-only: visuals for /api/visual. Claude writes them (lib/server/claudeVisual.mjs) for the accounts
// in VISUAL_CLAUDE_USERS, or for everyone with VISUAL_ENGINE=claude; everyone else keeps the old Napkin
// path below until Claude's is verified live. Both share the sign-in, monthly limit, cache and storage.
//
// Napkin (VISUAL_ENGINE=napkin):
// Flow: verify the student (Classroom API /billing/status, which also gives the plan) ->
// cache lookup by hash(text + context + style + theme) -> monthly limit -> POST /v1/visual ->
// poll status every 1.5 s for up to 20 s -> download every file at once with the auth header
// (Napkin URLs expire after 30 minutes) -> store in our own bucket -> charge one use -> cache.
// A drawing still running after 20 s returns { status: 'pending', resume } and the page calls
// again with `resume` (a signed ticket) to keep waiting, up to 3 minutes in all, so a slow
// drawing never runs into the serverless time limit. Anything that goes wrong on Napkin's side
// returns { status: 'fallback' } so the page shows its own themed diagram instead.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { supabaseUrlFrom } from '../supabaseUrl.mjs';
import { chatProvider } from './aiProvider.mjs';
import { reserveUnits } from './aiMeter.mjs';
import { bakeSvg, writeVisual } from './claudeVisual.mjs';
import { createAiBudget, recordUsage } from './aiBudget.mjs';
import { DARK_PALETTE } from '../visualPalette.mjs';
import { DETAILED_UNITS, KINDS_2D, KINDS_ALL } from '../visualSpec.mjs';

export { DETAILED_UNITS };

export const NAPKIN_BASE = 'https://api.napkin.ai';
// Built-in "Pastel Field" (Casual): soft sage and orange fills, close to Cordia's palette, until
// NAPKIN_STYLE_ID picks another (https://api.napkin.ai/docs/styles).
export const DEFAULT_STYLE_ID = 'CDGQ6XB1DGPQ6VV6EGPQ4CG';
// Fallback only: /billing/status sends each tier's real limit (backend/services/entitlements.py).
export const LIMITS = { free: 10, pro: 10, weapon: 200 };
// Checked every second, so a finished drawing is picked up quickly.
export const POLL_MS = 1000;
export const BUDGET_MS = 20000;
export const TOTAL_MS = 180000;
export const VARIATIONS = 1;
// A student can ask for this many new drawings of the same highlight after the first.
export const MAX_REDRAWS = 3;
export const BUCKET = 'visuals';
const MAX_TEXT = 2000;
const MAX_CONTEXT = 1500;

export function cacheKey({ text, context = '', style, theme, variations = VARIATIONS, redraw = 0, engine = 'napkin', kinds = KINDS_2D, request = '', forCard = false, detail = 'basic', saver = false }) {
  const parts = engine === 'claude'
    // Claude's visuals are drawn in the page's colors, so one spec serves both themes. v2: molecules from
    // real geometry and checked visuals (v1 models are never served again). v3: no folded bonds.
    // v4: science conventions (dashed hydrogen bonds, CPK atoms, forces from the surface).
    // v5: richer 3D (tubes, turned and extruded parts, finishes, moving parts; 2D for shapeless ideas). A card's visual
    // is its own entry (it also carries the dark file). v6: repeated parts (blades, teeth) and solid models. A
    // detailed model (planned, then built) is its own entry beside the basic one.
    ? ['claude-v6', text, context, kinds.join(','), request, ...(forCard ? ['card'] : []), ...(detail === 'detailed' ? ['detailed'] : []), ...(saver ? ['saver'] : [])]
    : variations === 2 ? [text, context, style, theme] : [text, context, style, theme, variations];
  // Each redraw is its own drawing, so it never comes back from the cache as the one already shown.
  if (redraw > 0) parts.push(`redraw:${redraw}`);
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

// Alt text from the content itself: its first line, trimmed to a sentence.
export function altText(text) {
  const first = String(text || '').split('\n').map(line => line.replace(/^[#>*\-\d.)\s]+/, '').trim()).find(Boolean) || 'concept';
  return `Diagram: ${first.length > 120 ? first.slice(0, 117).trimEnd() + '…' : first}`;
}

// Generated SVGs are shown through <img>, where scripts never run. A diagram never needs a
// script, embedded HTML, an event handler or a javascript: link, so an SVG with any of them is
// not used at all (no partial cleaning that a crafted file could slip through).
const RISKY_SVG = /<\s*script|<\s*foreignObject|\son[a-z]+\s*=|javascript\s*:|<\s*[\w.-]+:script/i;
export function cleanSvg(svg) {
  const text = String(svg);
  return RISKY_SVG.test(text) ? '' : text;
}

export function currentMonth(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

// Napkin's error message, whichever field it arrives in.
function errorText(data) {
  const raw = data?.error?.message || data?.error || data?.message || data?.detail || '';
  return (typeof raw === 'string' ? raw : JSON.stringify(raw)).slice(0, 200);
}

const sleepReal = ms => new Promise(resolve => setTimeout(resolve, ms));

// Shared across requests in one server instance: when Napkin says the window is spent,
// nobody calls it again until the reset time.
const rateState = { blockedUntil: 0 };
export function resetRateState() { rateState.blockedUntil = 0; }

function noteRateHeaders(headers, now) {
  const remaining = headers.get('x-ratelimit-remaining');
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (remaining !== null && Number(remaining) <= 0 && reset) rateState.blockedUntil = Math.max(rateState.blockedUntil, reset * 1000);
  else if (now >= rateState.blockedUntil) rateState.blockedUntil = 0;
}

export function createVisualService({ env = process.env, fetch: fetchImpl = globalThis.fetch, sleep = sleepReal, now = () => Date.now() } = {}) {
  const supabaseUrl = supabaseUrlFrom(env);
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const napkinKey = env.NAPKIN_API_KEY || '';
  const napkinBase = (env.NAPKIN_API_BASE || NAPKIN_BASE).replace(/\/$/, '');
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  const style = env.NAPKIN_STYLE_ID || DEFAULT_STYLE_ID;
  // Who gets Claude's visuals while they are tried out: VISUAL_ENGINE=claude is everyone; otherwise
  // only the accounts in VISUAL_CLAUDE_USERS (comma-separated user ids), and everyone else keeps Napkin.
  const everyone = String(env.VISUAL_ENGINE || '').trim().toLowerCase() === 'claude';
  const testers = new Set(String(env.VISUAL_CLAUDE_USERS || '').split(',').map(id => id.trim().toLowerCase()).filter(Boolean));
  const engineFor = userId => (everyone || testers.has(String(userId || '').toLowerCase()) ? 'claude' : 'napkin');
  const setup = {};
  for (const engine of ['claude', 'napkin']) {
    const modelKey = engine === 'claude' ? chatProvider(env).key : napkinKey;
    // Which server settings are missing (names only), so "not set up" says what to add.
    const missing = [!modelKey && (engine === 'claude' ? 'ANTHROPIC_API_KEY' : 'NAPKIN_API_KEY'), !serviceKey && 'SUPABASE_SERVICE_ROLE_KEY'].filter(Boolean);
    setup[engine] = { enabled: Boolean(modelKey && supabaseUrl && serviceKey), missing };
  }
  const defaultEngine = everyone ? 'claude' : 'napkin';
  const { enabled } = setup[defaultEngine];
  if (setup[defaultEngine].missing.length) console.warn('[visual] not set up; missing', setup[defaultEngine].missing.join(', '));

  // The resume ticket: which Napkin request, when it started, for whom and for what content.
  const sign = value => createHmac('sha256', `cordia-visual:${serviceKey}`).update(value).digest('base64url');
  const ticket = (userId, key, id, startedAt) => `${id}.${startedAt}.${sign(`${userId}|${key}|${id}|${startedAt}`)}`;
  function readTicket(value, userId, key) {
    const [id, startedAt, mac] = String(value || '').split('.');
    if (!id || !startedAt || !mac) return null;
    const expected = Buffer.from(sign(`${userId}|${key}|${id}|${startedAt}`));
    const given = Buffer.from(mac);
    return given.length === expected.length && timingSafeEqual(given, expected) ? { id, startedAt: Number(startedAt) } : null;
  }

  const budget = createAiBudget({ env, fetch: fetchImpl });
  const db = (path, init = {}) => fetchImpl(`${supabaseUrl}${path}`, {
    ...init,
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });

  async function account(authorization) {
    if (!authorization) return null;
    const response = await fetchImpl(`${apiBase}/billing/status`, { headers: { Authorization: authorization } });
    if (!response.ok) return null;
    const data = await response.json();
    const userId = data?.user_id || userIdFromToken(authorization);
    if (!userId) return null;
    const plan = data?.plan === 'free' || !data?.plan ? 'free' : 'pro';
    const tier = LIMITS[data?.tier] !== undefined ? data.tier : (plan === 'free' ? 'free' : 'weapon');
    const limit = Number(data?.features?.visual?.limit) || LIMITS[tier];
    return { userId, plan, tier, budgetTier: data?.on_trial ? 'trial' : tier, limit, unlimited: Boolean(data?.unlimited) };
  }

  async function used(userId) {
    const response = await db('/rest/v1/rpc/feature_usage_counts', { method: 'POST', body: JSON.stringify({ p_user_id: userId, p_month: currentMonth(new Date(now())) }) });
    if (!response.ok) return 0;
    const rows = await response.json();
    return Number((rows || []).find(row => row.feature === 'visual')?.used || 0);
  }

  async function usage(who) {
    const limit = who.limit;
    const count = await used(who.userId);
    return { plan: who.plan, limit, used: count, left: who.unlimited ? limit : Math.max(0, limit - count) };
  }

  async function cached(key) {
    const response = await db(`/rest/v1/visual_cache?key=eq.${key}&select=files,alt,theme`);
    if (!response.ok) return null;
    const rows = await response.json();
    return rows?.[0] || null;
  }

  async function store(key, index, svg) {
    const path = `${key.slice(0, 2)}/${key}/${index}.svg`;
    const response = await db(`/storage/v1/object/${BUCKET}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/svg+xml', 'x-upsert': 'true', 'Cache-Control': 'max-age=31536000' },
      body: svg,
    });
    if (!response.ok) throw new Error('store');
    return `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`;
  }

  // Napkin's own words for a failure, logged so `vercel logs` shows why a visual failed.
  async function napkinFailure(step, response) {
    let body = '';
    try { body = await response.text(); } catch { /* no body */ }
    let detail = body;
    try { detail = errorText(JSON.parse(body)); } catch { /* not JSON */ }
    console.warn(`[visual] Napkin ${step} failed status=${response.status}`, String(body).slice(0, 500));
    return String(detail || `HTTP ${response.status}`).slice(0, 200);
  }

  // POST /v1/visual. On 429 wait for Retry-After and try once more (if it fits the budget).
  async function createRequest(body, deadline) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (rateState.blockedUntil > now()) {
        const wait = rateState.blockedUntil - now();
        if (attempt > 0 || now() + wait + POLL_MS > deadline) return { fallback: 'rate_limited' };
        await sleep(wait);
      }
      const response = await fetchImpl(`${napkinBase}/v1/visual`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${napkinKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      noteRateHeaders(response.headers, now());
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after')) || 0;
        const waitMs = Math.max(retryAfter * 1000, 1000);
        rateState.blockedUntil = Math.max(rateState.blockedUntil, now() + waitMs);
        if (attempt > 0 || now() + waitMs + POLL_MS > deadline) return { fallback: 'rate_limited' };
        await sleep(waitMs);
        continue;
      }
      if (!response.ok) {
        const detail = await napkinFailure('create', response);
        // Our Napkin account is out of credits: an owner problem, not something the student can fix.
        return /credit/i.test(detail) || response.status === 402 ? { fallback: 'no_credits' } : { fallback: 'napkin_error', detail };
      }
      const data = await response.json();
      if (!data?.id) console.warn('[visual] Napkin create returned no id', JSON.stringify(data).slice(0, 300));
      return data?.id ? { id: data.id } : { fallback: 'napkin_error' };
    }
    return { fallback: 'rate_limited' };
  }

  async function waitForFiles(id, deadline) {
    while (now() + POLL_MS <= deadline) {
      await sleep(POLL_MS);
      const response = await fetchImpl(`${napkinBase}/v1/visual/${encodeURIComponent(id)}/status`, { headers: { Authorization: `Bearer ${napkinKey}`, Accept: 'application/json' } });
      if (!response.ok) { if (response.status >= 500) continue; return { fallback: 'napkin_error', detail: await napkinFailure('status', response) }; }
      const data = await response.json();
      if (data?.status === 'completed') {
        if (!data.generated_files?.length) console.warn('[visual] Napkin finished with no files', id);
        return data.generated_files?.length ? { files: data.generated_files } : { fallback: 'no_visuals' };
      }
      if (data?.status === 'failed' || data?.error) {
        const detail = errorText(data);
        console.warn('[visual] Napkin request failed', id, detail);
        return { fallback: 'napkin_error', detail };
      }
    }
    return { fallback: 'timeout' };
  }

  // kinds: what this request may draw. The browser can only ask for 3D on top of the 2D kinds
  // (allow3d); server callers (note covers) can narrow it, e.g. ['svg'] for a stored image.
  async function generate({ authorization, text, context = '', theme = 'light', variations = VARIATIONS, redraw = 0, resume = '', request = '', detail: level = 'basic', allow3d = false, kinds: only = null, forCard = false, onEvent = null, timeoutMs, budgetMs, signal = null }) {
    const who = await account(authorization);
    if (!who) return { httpStatus: 401, body: { detail: 'Sign in again.' } };
    const content = String(text || '').trim().slice(0, MAX_TEXT);
    if (content.length < 3) return { httpStatus: 400, body: { detail: 'Nothing to draw.' } };
    const mode = theme === 'dark' ? 'dark' : 'light';
    const engine = engineFor(who.userId);
    // A visual for a flashcard is Claude's only (the button shows only for those accounts), and always a drawing:
    // one file that flips, prints and stays small. Napkin accounts are refused rather than charged for one.
    if (forCard && engine !== 'claude') return { httpStatus: 403, body: { detail: "Visuals on cards aren't on for this account yet." } };
    const { enabled: ready, missing } = setup[engine];
    if (!ready) return { httpStatus: 200, body: { status: 'fallback', reason: 'not_configured', missing } };

    const round = Math.trunc(Number(redraw) || 0);
    if (round < 0 || round > MAX_REDRAWS) return { httpStatus: 400, body: { detail: `You can redraw a visual ${MAX_REDRAWS} times.` } };
    const asked = String(request || '').trim().slice(0, 3000); // as long as the Tutor sends (REQUEST_CHARS)
    // Which kinds this request may draw. Within them the model chooses from what the student asked
    // (no word lists here); the server only checks the answer is one of them.
    const kinds = forCard ? ['svg'] : Array.isArray(only) && only.length ? only.filter(kind => KINDS_ALL.includes(kind)) : (allow3d ? KINDS_ALL : KINDS_2D);
    // Napkin's key keeps its old shape (full context), so its cached visuals still hit.
    // Detailed (planned, then built) only for a 3D-capable Claude visual the student asked more detail of.
    let detail = level === 'detailed' && engine === 'claude' && kinds.includes('scene3d') ? 'detailed' : 'basic';
    const keyFor = level => cacheKey({ text: content, context: engine === 'claude' ? String(context || '').slice(0, MAX_CONTEXT) : context, style, theme: mode, variations, redraw: round, engine, kinds, request: asked, forCard, detail: level });
    let key = keyFor(detail);
    let [hit, counts] = await Promise.all([cached(key), usage(who)]);
    // A detailed model uses DETAILED_UNITS visuals. With fewer left, the student gets the basic one instead of a refusal.
    let downgraded = false;
    // (With none left, a basic one already drawn is still shown rather than refused.)
    const toBasic = async () => {
      detail = 'basic';
      downgraded = true;
      key = keyFor(detail);
      hit = await cached(key);
    };
    if (detail === 'detailed' && !hit?.files?.length && !who.unlimited && counts.left < DETAILED_UNITS) await toBasic();
    // A detailed ask that came out flat is labelled basic, so Regenerate doesn't show a detailed cost for it.
    const levelOf = files => (files?.[0]?.spec?.kind === 'scene3d' && !files[0].spec.scene?.measured ? detail : 'basic');
    const fromCache = () => ({ httpStatus: 200, body: { status: 'ok', cached: true, visuals: hit.files, alt: hit.alt, theme: hit.theme || mode, left: counts.left, limit: counts.limit, ...(engine === 'claude' ? { detail: levelOf(hit.files), ...(downgraded ? { downgraded } : {}), ...(hit.files[0]?.partial === true ? { partial: true } : {}) } : {}) } });
    if (hit?.files?.length) return fromCache();
    const resumed = resume ? readTicket(resume, who.userId, key) : null;
    if (resume && !resumed) return { httpStatus: 400, body: { detail: 'That drawing request expired. Try again.' } };
    const withSaver = drawn => { if (drawn.body.status === 'ok') drawn.body.saver = true; return drawn; }; // the page says why it isn't the detailed one
    const limitReached = () => ({ httpStatus: 402, body: { detail: { code: 'limit_reached', feature: 'visual', plan: who.plan === 'pro' ? 'classroom_plus' : 'free', tier: who.tier, used: counts.used, limit: counts.limit, message: who.plan === 'pro' ? 'Limit reached' : "You've used this month's visuals." } } });
    if (!resumed && !who.unlimited && counts.left <= 0) return limitReached();

    // The month's AI budget (aiBudget.mjs). A drawing already running at Napkin is paid for, so its later rounds skip it.
    const estimate = engine === 'napkin' ? 'napkin' : detail === 'detailed' ? 'visual_detailed' : kinds.includes('scene3d') ? 'visual_3d' : 'visual';
    let spend = resumed ? null : await budget.start(who, { feature: 'visual', estimate });
    // No room this month for a detailed model: the basic 3D one if that still fits, and only then a flat one.
    let saver = false;
    if (detail === 'detailed' && spend?.mode === 'saver') {
      await spend.finish();
      saver = true;
      await toBasic();
      if (hit?.files?.length) return withSaver(fromCache());
      spend = await budget.start(who, { feature: 'visual', estimate: 'visual_3d' });
    }
    if (engine === 'claude') {
      if (spend.paused) return { httpStatus: 200, body: { engine, status: 'fallback', reason: 'ai_paused' } };
      const asks = () => ({ who, counts, key, content, context, kinds, request: asked, detail, downgraded, limitReached, mode, onEvent, timeoutMs, budgetMs, signal, forCard });
      if (spend.mode === 'saver') {
        const drawn = await spend.run(() => drawBasic({ ...asks(), detail: 'basic', downgraded: false, cache: { text: content, context: String(context || '').slice(0, MAX_CONTEXT), theme: mode, redraw: round, engine, request: asked, forCard } }));
        return downgraded ? withSaver(drawn) : drawn;
      }
      return spend.run(async () => {
        const drawn = await drawWithClaude(asks());
        if (!drawn.tooFew) return saver ? withSaver(drawn) : drawn;
        // The 4 couldn't be reserved after all (another draw took some meanwhile): the basic one instead of a refusal.
        [counts] = await Promise.all([usage(who), toBasic()]);
        return hit?.files?.length ? fromCache() : drawWithClaude(asks());
      });
    }
    // Napkin has no lighter drawing: past the cap the page draws its own diagram, which costs nothing.
    if (spend && spend.mode !== 'full') { await spend.finish?.(); return { httpStatus: 200, body: { status: 'fallback', reason: 'ai_paused' } }; }

    const deadline = now() + BUDGET_MS;
    const ask = {
      format: 'svg',
      content,
      // Napkin replaced context_before/context_after with one context field (API v0.5.1).
      ...(context ? { context: String(context).slice(0, MAX_CONTEXT) } : {}),
      language: 'en-US',
      style_id: style,
      number_of_visuals: variations,
      // Variations that differ in layout, so the choice is a real choice (API v1.1.4).
      sort_strategy: 'variation',
      transparent_background: true,
      color_mode: mode,
    };
    const created = resumed ? { id: resumed.id } : await spend.run(async () => {
      const made = await createRequest(ask, deadline);
      if (made.id) await recordUsage({ model: 'napkin', prompt: 1 }); // one drawing, priced per drawing in ai_prices
      return made;
    });
    if (created.fallback) return { httpStatus: 200, body: { status: 'fallback', reason: created.fallback, ...(created.detail ? { detail: created.detail } : {}) } };
    const startedAt = resumed?.startedAt || now();
    const result = await waitForFiles(created.id, Math.min(deadline, startedAt + TOTAL_MS));
    if (result.fallback === 'timeout' && now() + POLL_MS < startedAt + TOTAL_MS) {
      return { httpStatus: 200, body: { status: 'pending', resume: ticket(who.userId, key, created.id, startedAt) } };
    }
    if (result.fallback) return { httpStatus: 200, body: { status: 'fallback', reason: result.fallback, ...(result.detail ? { detail: result.detail } : {}) } };

    // Download now: Napkin's links expire after 30 minutes, and we never hotlink them.
    // All versions at once, each downloaded and stored in parallel.
    const saved = await Promise.all(result.files.slice(0, variations).map(async (file, index) => {
      try {
        const response = await fetchImpl(file.url, { headers: { Authorization: `Bearer ${napkinKey}` } });
        if (!response.ok) { console.warn(`[visual] Napkin file download failed status=${response.status}`); return null; }
        const clean = cleanSvg(await response.text());
        if (!clean) { console.warn('[visual] Napkin file was not a usable SVG'); return null; }
        // Without the "visuals" bucket (migration not run) the drawing is still shown, inline.
        const url = await store(key, index, clean).catch(() => `data:image/svg+xml;base64,${Buffer.from(clean).toString('base64')}`);
        return { url, width: file.width || null, height: file.height || null };
      } catch (error) { console.warn('[visual] Napkin file download error', error?.message); return null; /* skip this variation */ }
    }));
    const visuals = saved.filter(Boolean);
    if (!visuals.length) return { httpStatus: 200, body: { status: 'fallback', reason: 'download_failed' } };

    const alt = altText(content);
    await Promise.all([
      db('/rest/v1/rpc/record_feature_usage', { method: 'POST', body: JSON.stringify({ p_user_id: who.userId, p_feature: 'visual', p_month: currentMonth(new Date(now())), p_request_key: `visual:${key}`.slice(0, 120) }) }),
      db('/rest/v1/visual_cache', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ key, user_id: who.userId, theme: mode, alt, files: visuals }) }),
    ]);
    const left = who.unlimited ? counts.limit : Math.max(0, counts.left - 1);
    return { httpStatus: 200, body: { status: 'ok', cached: false, visuals, alt, theme: mode, left, limit: counts.limit } };
  }

  // Past the month's AI cap: the lighter model and flat visuals only, kept in the cache under their own key so a basic
  // drawing is never served later in place of a full one.
  async function drawBasic({ cache, ...draw }) {
    const kinds = draw.kinds.filter(kind => kind !== 'scene3d');
    const flat = kinds.length ? kinds : [...KINDS_2D];
    const key = cacheKey({ ...cache, kinds: flat, saver: true });
    const hit = await cached(key);
    if (hit?.files?.length) return { httpStatus: 200, body: { status: 'ok', cached: true, visuals: hit.files, alt: hit.alt, theme: hit.theme || draw.mode, left: draw.counts.left, limit: draw.counts.limit, detail: 'basic' } };
    return drawWithClaude({ ...draw, key, kinds: flat });
  }

  async function drawWithClaude({ who, counts, key, content, context, kinds, request, detail, downgraded, limitReached, mode, onEvent, timeoutMs, budgetMs, signal, forCard }) {
    // Charged before the model runs (lib/server/aiMeter.mjs reserveUnits, the shared plan metering), and given back
    // if nothing is drawn: a basic visual is 1 use, a detailed model DETAILED_UNITS.
    const units = who.unlimited ? 0 : detail === 'detailed' ? DETAILED_UNITS : 1;
    let hold = null;
    if (units) {
      const rpc = (name, params) => db(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(params) });
      // Each try has its own rows (never shared with a same-key request running at once), so giving back one try's
      // charge can never refund another's.
      const reserved = await reserveUnits(rpc, { userId: who.userId, feature: 'visual', month: currentMonth(new Date(now())), key: `visual:${key.slice(0, 40)}:${randomUUID()}`, limit: counts.limit, units });
      if (reserved.limit) return units > 1 ? { tooFew: true } : limitReached();
      if (reserved.unavailable) return { httpStatus: 503, body: { detail: "Couldn't check your visuals left right now. Try again in a moment." } };
      hold = reserved.ok ? reserved : null; // { missing }: the database function isn't there yet; recorded after, as before
    }
    const giveBack = async () => { await hold?.release(); };
    let written;
    try {
      written = await writeVisual({ text: content, context: String(context || '').slice(0, MAX_CONTEXT), request, detail, kinds, env, fetch: fetchImpl, onEvent, signal, ...(timeoutMs ? { timeoutMs } : {}), ...(budgetMs ? { budgetMs } : {}) });
    } catch (error) { await giveBack(); throw error; }
    if (written.fallback) { await giveBack(); return { httpStatus: 200, body: { engine: 'claude', status: 'fallback', reason: written.fallback } }; }
    const { spec } = written;
    let visual = { spec };
    if (spec.kind === 'svg') {
      // Also kept as a file, so it can be saved into an Outline or used as a cover like any image. A card's visual
      // (forCard) is also baked in the dark colors, since a card shows a file, where the page's colors never reach.
      const baked = bakeSvg(spec.svg);
      const url = await store(key, 0, baked).catch(() => `data:image/svg+xml;base64,${Buffer.from(baked).toString('base64')}`);
      const [, , width, height] = (/viewBox="([^"]+)"/.exec(spec.svg)?.[1] || '0 0 800 500').split(/[\s,]+/).map(Number);
      visual = { url, width: width || 800, height: height || 500, spec };
      if (forCard) {
        // A card keeps only stored files (lib/cardImageUrl.mjs): if either can't be stored, nothing is charged or
        // cached, so Try again really tries again.
        const darkSvg = bakeSvg(spec.svg, DARK_PALETTE);
        const dark = await store(key, 1, darkSvg).catch(() => store(key, 1, darkSvg)).catch(() => '');
        if (!url.startsWith('https://') || !dark) {
          // Nothing is cached, so account deletion couldn't find a stored light file: remove it now.
          if (url.startsWith('https://')) await db(`/storage/v1/object/${BUCKET}/${key.slice(0, 2)}/${key}/0.svg`, { method: 'DELETE' }).catch(() => null);
          await giveBack();
          return { httpStatus: 200, body: { engine: 'claude', status: 'fallback', reason: 'store' } };
        }
        visual.darkUrl = dark;
      }
    }
    // A detailed ask that came out flat (the plan chose a diagram, or the 3D build failed into one) is a basic visual:
    // the extra units go back.
    let charged = units;
    // A molecule is the same at either level (there is nothing more to add), so it is charged as basic too, and so is
    // a model that ran out of time and kept only the parts it had finished (written.partial). It is
    // cached as it was shown, marked partial, so the cache gives it back with the same note; Regenerate builds it again.
    const flat = spec.kind !== 'scene3d' || Boolean(spec.scene?.measured);
    const partial = Boolean(written.partial);
    if (units > 1 && (flat || partial)) { await hold?.release(hold.keys.slice(1)); charged = 1; }
    const alt = spec.alt || altText(content);
    const month = currentMonth(new Date(now()));
    await Promise.all([
      // Before reserve_feature_usage is deployed: recorded once drawn, one row per unit.
      ...(units && !hold ? Array.from({ length: charged }, (_, at) => db('/rest/v1/rpc/record_feature_usage', { method: 'POST', body: JSON.stringify({ p_user_id: who.userId, p_feature: 'visual', p_month: month, p_request_key: `visual:${key}${at ? `:${at + 1}` : ''}`.slice(0, 120) }) }).catch(() => null)) : []),
      // The visual is shown even if the cache write fails; it is just drawn again next time.
      db('/rest/v1/visual_cache', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ key, user_id: who.userId, theme: mode, alt, files: [partial ? { ...visual, partial: true } : visual] }) }).catch(() => null),
    ]);
    const left = who.unlimited ? counts.limit : Math.max(0, counts.left - charged);
    return { httpStatus: 200, body: { engine: 'claude', status: 'ok', cached: false, visuals: [visual], alt, title: spec.title, theme: mode, left, limit: counts.limit, detail: flat ? 'basic' : detail, ...(downgraded ? { downgraded } : {}), ...(partial ? { partial } : {}) } };
  }

  async function usageFor(authorization) {
    const who = await account(authorization);
    if (!who) return { httpStatus: 401, body: { detail: 'Sign in again.' } };
    const { enabled: ready, missing } = setup[engineFor(who.userId)];
    const engine = engineFor(who.userId);
    if (!ready) return { httpStatus: 200, body: { enabled: false, engine, missing, plan: who.plan, limit: who.limit, left: who.limit } };
    return { httpStatus: 200, body: { enabled: true, engine, ...(await usage(who)) } };
  }

  return { generate, usageFor, enabled, engine: defaultEngine, engineFor };
}

function userIdFromToken(authorization) {
  try {
    const payload = authorization.replace(/^Bearer\s+/i, '').split('.')[1];
    return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()).sub || '';
  } catch {
    return '';
  }
}
