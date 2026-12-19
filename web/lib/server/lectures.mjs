// Server-only: lecture recording for /api/lectures/*. The OpenAI key never leaves the server.
//
// chunk: transcribe one short piece of audio (gpt-4o-mini-transcribe) with the transcript tail
//        and class terms as the prompt, and charge each minute of audio once per recording.
// notes: rolling notes (headings, definitions, terms, "on the exam") from recent transcript.
// title: a short AI title for the finished lecture.
// usage: recording minutes left this month.
//
// Minutes are metered in Supabase (feature "lecture_minute") when SUPABASE_SERVICE_ROLE_KEY is set. The length
// of a part is measured on the server (the transcription's own duration), never taken from the browser's timings.
// When usage can't be read the request is refused (503), not allowed. Notes and titles are rate limited per
// student in the shared store (lib/server/aiMeter.mjs).

import { aiProvider, chatProvider } from './aiProvider.mjs';
import { aiChat } from './aiChat.mjs';
import { supabaseUrlFrom } from '../supabaseUrl.mjs';
import { collapseLoops, whisperText } from '../lectureText.mjs';
import { createAiMeter } from './aiMeter.mjs';
// Fallback only: /billing/status sends each tier's real limit (backend/services/entitlements.py).
export const LIMITS = { free: 30, pro: 150, weapon: 1200 };
export const MAX_CHUNK_BYTES = 4_300_000; // under Vercel's 4.5 MB request limit
export const MAX_TURN_BYTES = 2_000_000; // one spoken turn in voice mode (about a minute)
const FEATURE = 'lecture_minute';
// Voice mode's spoken turns (POST /api/lectures/transcribe). Each costs one Whisper call, so they are limited two ways:
//   a rate: VOICE_TURN_RATE turns a minute per student (every try counts, one that fails too), kept in this server
//     process like the Classroom API's ai_rate_limit, so a loop of calls is stopped with a 429 and a Retry-After;
//   a monthly cap per plan, counted from the student's own usage_events rows (feature VOICE_FEATURE, one row per
//     turn that was written down), the same table the API's measured limits use. The Tutor already allows Free
//     10 messages a month, so 40 turns leaves room for turns that are heard badly and tried again, and costs
//     cents at most (a turn is under a minute of audio). Pro and Academic Weapon get twice their Tutor messages.
// The student's own browser listening is the fallback when either stops them (components/VoiceMode.js).
export const VOICE_TURN_RATE = { max: 20, windowMs: 60_000 };
export const VOICE_TURN_LIMITS = { free: 40, pro: 600, weapon: 2000 };
// Read from the plan's Tutor messages (/billing/status), so the two move together: Free gets 4 turns per message, paid tiers 2.
export const VOICE_TURNS_PER_TUTOR_MESSAGE = { free: 4, pro: 2, weapon: 2 };
// Per-student tries in the shared store: a part every ~20 s while recording; notes every ~3 minutes.
export const CHUNK_RATE = [{ max: 20, windowMs: 60_000 }, { max: 600, windowMs: 3_600_000 }];
export const NOTES_RATE = [{ max: 6, windowMs: 60_000 }, { max: 120, windowMs: 3_600_000 }];
export const TITLE_RATE = [{ max: 6, windowMs: 60_000 }, { max: 40, windowMs: 3_600_000 }];
export const VOICE_FEATURE = 'tutor_voice_turn';
const turnHits = new Map(); // student -> times of their turns this minute (per server process)
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const EXTENSIONS = {
  'audio/webm': 'webm', 'video/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
  'audio/aac': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
};

export const NOTES_RULES = `You turn a lecture transcript into short running notes. Use only what the speaker said.
Return JSON: {"notes": [{"kind": "heading"|"definition"|"term"|"exam", "text": "...", "at_ms": <start_ms of the line it came from>}], "class_id": "<id or empty>"}
- heading: the speaker moves to a new topic (a few words).
- definition: the speaker explains what something is or means.
- term: a key term, name, date, formula or idea the speaker stresses.
- exam: anything the speaker flags as important for a test, assignment or grade.
- Every item must be supported by the transcript. Do not add outside knowledge.
- class_id: the id of the class whose name best matches the lecture's subject, or "" if none fits.`;

export const TITLE_RULES = `Give this lecture a short, specific title (3 to 8 words) naming its subject, as a
student would label their notes. No quotes, no date, no trailing punctuation. Return only the title.`;

const sleepReal = ms => new Promise(resolve => setTimeout(resolve, ms));

export function currentMonth(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

// How long a part of a recording is, as the server knows it. The transcription's own duration (Whisper's
// verbose_json, seconds) wins. Without one (a model that sends text only) the browser's claim is kept only
// between what the file's size allows: no shorter than the size at 256 kbit/s, no longer than at 16 kbit/s.
// Zero, missing or forged timings therefore never make a part free.
export function serverDurationMs({ data, bytes, claimedMs }) {
  const measured = Number(data?.duration) * 1000;
  if (Number.isFinite(measured) && measured > 0) return Math.round(measured);
  const floor = Math.ceil(bytes / 32);
  const ceiling = Math.max(floor, Math.floor(bytes / 2));
  const claimed = Math.round(Number(claimedMs)) || 0;
  return Math.min(ceiling, Math.max(floor, claimed));
}

export function extensionFor(contentType) {
  return EXTENSIONS[String(contentType || '').split(';')[0].trim().toLowerCase()] || '';
}

function userIdFromToken(authorization) {
  try {
    const payload = authorization.replace(/^Bearer\s+/i, '').split('.')[1];
    return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()).sub || '';
  } catch {
    return '';
  }
}

// For tests: forget every student's recent turns.
export function resetVoiceTurns() { turnHits.clear(); }

export function createLectureService({ env = process.env, fetch: fetchImpl = globalThis.fetch, sleep = sleepReal, now = () => new Date() } = {}) {
  const provider = aiProvider(env);
  const openaiKey = provider.key;
  const { transcribeModel } = provider;
  // Notes and titles are written by chatProvider (Claude when set); audio stays with Whisper.
  const writer = chatProvider(env);
  const supabaseUrl = supabaseUrlFrom(env);
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const metered = Boolean(supabaseUrl && serviceKey);
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');

  const meter = createAiMeter({ env, fetch: fetchImpl, now });
  const db = (path, init = {}) => fetchImpl(`${supabaseUrl}${path}`, {
    ...init,
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });

  // The Classroom API checks the sign-in and knows the plan.
  async function account(authorization) {
    if (!authorization) return null;
    let response;
    try { response = await fetchImpl(`${apiBase}/billing/status`, { headers: { Authorization: authorization } }); } catch { return null; }
    if (!response.ok) return null;
    const data = await response.json().catch(() => ({}));
    const userId = userIdFromToken(authorization);
    if (!userId) return null;
    const plan = !data?.plan || data.plan === 'free' ? 'free' : 'pro';
    const tier = LIMITS[data?.tier] !== undefined ? data.tier : (plan === 'free' ? 'free' : 'weapon');
    const limit = Number(data?.features?.[FEATURE]?.limit) || LIMITS[tier];
    const tutorLeft = Number.isFinite(Number(data?.features?.tutor?.remaining)) ? Number(data.features.tutor.remaining) : null;
    const tutorLimit = Number(data?.features?.tutor?.limit);
    const voiceTurnLimit = tutorLimit > 0 ? tutorLimit * (VOICE_TURNS_PER_TUTOR_MESSAGE[tier] || VOICE_TURNS_PER_TUTOR_MESSAGE.free) : 0;
    return { userId, plan, tier, limit, unlimited: Boolean(data?.unlimited), tutorLeft, voiceTurnLimit, features: data?.features || {} };
  }

  // Minutes used this month, or null when they can't be read (the caller then refuses: never fail open).
  async function used(userId) {
    if (!metered) return 0;
    try {
      const response = await db('/rest/v1/rpc/feature_usage_counts', { method: 'POST', body: JSON.stringify({ p_user_id: userId, p_month: currentMonth(now()) }) });
      if (!response.ok) return null;
      const rows = await response.json();
      return Number((rows || []).find(row => row.feature === FEATURE)?.used || 0);
    } catch {
      return null;
    }
  }

  // Minutes left, or null when usage can't be read.
  async function left(who) {
    if (who.unlimited || !metered) return who.limit;
    const spent = await used(who.userId);
    return spent === null ? null : Math.max(0, who.limit - spent);
  }

  const unreadable = { status: 503, body: { detail: { code: 'metering_unavailable', message: "Couldn't check your recording minutes right now. It will be retried." } } };

  // Charge the minutes of a part from the length the server measured. In the database (charge_lecture_audio) each
  // part's milliseconds are added to its recording's total and the recording is charged whole minutes of it, so
  // short parts add up and the browser's own start and duration play no part. Until that migration is applied each
  // part is charged its own whole minutes under its own keys (never free, a little generous to the house).
  async function charge(who, recordingId, seq, durationMs) {
    if (!metered || who.unlimited) return;
    const month = currentMonth(now());
    try {
      const response = await db('/rest/v1/rpc/charge_lecture_audio', { method: 'POST', body: JSON.stringify({ p_user_id: who.userId, p_recording: recordingId, p_seq: Math.max(0, Math.round(seq) || 0), p_ms: durationMs, p_month: month }) });
      if (response.ok) return;
      if (!/charge_lecture_audio|PGRST202/i.test(await response.text().catch(() => ''))) { console.error('[lectures] minutes were not charged', response.status); return; }
      for (let minute = 0; minute < Math.max(1, Math.ceil(durationMs / 60000)); minute += 1) {
        await db('/rest/v1/rpc/record_feature_usage', { method: 'POST', body: JSON.stringify({ p_user_id: who.userId, p_feature: FEATURE, p_month: month, p_request_key: `${FEATURE}:${recordingId}:s${seq}:${minute}`.slice(0, 120) }) });
      }
    } catch (error) {
      console.error('[lectures] minutes were not charged', error?.message || error);
    }
  }

  // The student's turn rate: false (and the seconds to wait) once they are over VOICE_TURN_RATE.
  function takeTurn(userId) {
    const at = now().getTime();
    const hits = (turnHits.get(userId) || []).filter(time => at - time < VOICE_TURN_RATE.windowMs);
    if (hits.length >= VOICE_TURN_RATE.max) {
      turnHits.set(userId, hits);
      return { ok: false, wait: Math.max(1, Math.ceil((hits[0] + VOICE_TURN_RATE.windowMs - at) / 1000)) };
    }
    hits.push(at);
    turnHits.set(userId, hits);
    if (turnHits.size > 5000) for (const [id, times] of turnHits) if (!times.some(time => at - time < VOICE_TURN_RATE.windowMs)) turnHits.delete(id);
    return { ok: true, wait: 0 };
  }

  // Spoken turns written down this month (usage_events rows), or null when they can't be counted (the caller refuses).
  async function turnsUsed(userId) {
    try {
      const month = currentMonth(now());
      const response = await db(`/rest/v1/usage_events?select=id&user_id=eq.${encodeURIComponent(userId)}&feature=eq.${VOICE_FEATURE}&created_at=gte.${month}-01T00:00:00Z`, {
        headers: { Prefer: 'count=exact', 'Range-Unit': 'items', Range: '0-0' },
      });
      if (!response.ok) return null;
      const total = Number(/\/(\d+)$/.exec(response.headers.get('content-range') || '')?.[1]);
      return Number.isFinite(total) ? total : null;
    } catch {
      return null;
    }
  }

  async function chargeTurn(who) {
    if (!metered) return;
    try {
      await db('/rest/v1/usage_events', {
        method: 'POST', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ user_id: who.userId, feature: VOICE_FEATURE, model: transcribeModel, prompt_tokens: 1, completion_tokens: 0, cached_tokens: 0 }),
      });
    } catch { /* best effort, like lecture minutes */ }
  }

  // AI call (Groq or OpenAI) with a time limit and one retry for timeouts, rate limits and server errors.
  async function openai(path, init, { timeoutMs = 45000 } = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${provider.base}${path}`, { ...init, headers: { Authorization: `Bearer ${openaiKey}`, ...(init.headers || {}) }, signal: controller.signal });
        if (response.ok) return await response.json();
        if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
          const wait = Math.min(4000, (Number(response.headers.get('retry-after')) || 1) * 1000);
          await sleep(wait);
          continue;
        }
        return null;
      } catch {
        if (attempt === 0) continue;
        return null;
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  async function usage(authorization) {
    const who = await account(authorization);
    if (!who) return { status: 401, body: { detail: 'Sign in again.' } };
    const minutesLeft = await left(who);
    if (minutesLeft === null) return unreadable;
    return { status: 200, body: { minutes_left: minutesLeft, minutes_limit: who.limit, metered, ready: Boolean(openaiKey) } };
  }

  async function chunk(authorization, { audio, contentType, recordingId, seq, startMs, durationMs, prompt = '', keep = false }) {
    if (!openaiKey) return { status: 503, body: { detail: "Transcription isn't set up yet.", code: 'not_configured' } };
    const who = await account(authorization);
    if (!who) return { status: 401, body: { detail: 'Sign in again.' } };
    if (!ID.test(recordingId || '')) return { status: 400, body: { detail: 'Invalid recording.' } };
    if (!audio?.length) return { status: 200, body: { seq, start_ms: startMs, text: '' } };
    if (audio.length > MAX_CHUNK_BYTES) return { status: 413, body: { detail: 'This part of the recording is too large.' } };
    const ext = extensionFor(contentType);
    if (!ext) return { status: 415, body: { detail: 'Use an mp3, m4a, wav or webm recording.' } };
    const minutesLeft = await left(who);
    if (minutesLeft === null) return unreadable;
    const slowed = await meter.guard(who, { route: 'lecture_chunk', windows: CHUNK_RATE });
    if (!slowed.ok) return { status: slowed.status, headers: slowed.headers, body: slowed.body };
    if (minutesLeft <= 0) {
      return { status: 402, body: { detail: { code: 'limit_reached', feature: FEATURE, plan: who.plan === 'pro' ? 'classroom_plus' : 'free', limit: who.limit, message: "You've used this month's recording minutes." } } };
    }
    const form = new FormData();
    form.append('file', new Blob([audio], { type: String(contentType).split(';')[0] }), `chunk.${ext}`);
    form.append('model', transcribeModel);
    // Whisper models send each segment's confidence (verbose_json), so made-up text over music or
    // noise can be dropped (lib/lectureText.mjs). Other models only send text.
    form.append('response_format', /^whisper/i.test(transcribeModel) ? 'verbose_json' : 'json');
    // The prompt carries the transcript so far: a loop left in it would be copied into this part.
    const hint = collapseLoops(prompt).slice(-600);
    if (hint) form.append('prompt', hint);
    const data = await openai('/audio/transcriptions', { method: 'POST', body: form });
    if (!data) return { status: 502, body: { detail: "Couldn't transcribe this part. It will be retried." } };
    await charge(who, recordingId, seq, serverDurationMs({ data, bytes: audio.length, claimedMs: durationMs }));
    if (keep && metered) {
      const path = `${who.userId}/${recordingId}/${String(seq).padStart(5, '0')}.${ext}`;
      db(`/storage/v1/object/lecture-audio/${path}`, { method: 'POST', headers: { 'Content-Type': String(contentType).split(';')[0], 'x-upsert': 'true' }, body: audio }).catch(() => {});
    }
    return { status: 200, body: { seq, start_ms: startMs, text: whisperText(data) } };
  }

  // Voice mode (components/VoiceMode.js): one spoken turn to the Tutor, written down by the same Whisper call
  // as a lecture part. It is not lecture minutes and the audio is never stored; the student needs Tutor
  // messages left this month, since the words go straight to the Tutor. Limited by VOICE_TURN_RATE (429, with
  // Retry-After) and the monthly VOICE_TURN_LIMITS (402, feature voice_turns); voice mode then falls back to the
  // browser's own speech recognition, or says so in one line.
  async function transcribe(authorization, { audio, contentType }) {
    if (!openaiKey) return { status: 503, body: { detail: "Transcription isn't set up yet.", code: 'not_configured' } };
    const who = await account(authorization);
    if (!who) return { status: 401, body: { detail: 'Sign in again.' } };
    const turn = takeTurn(who.userId);
    if (!turn.ok) {
      return { status: 429, headers: { 'Retry-After': String(turn.wait) }, body: { detail: { code: 'rate_limited', message: 'That was a lot of voice turns in a minute. Wait a moment and try again.' } } };
    }
    if (!audio?.length) return { status: 200, body: { text: '' } };
    if (audio.length > MAX_TURN_BYTES) return { status: 413, body: { detail: 'That was too long to send at once.' } };
    const ext = extensionFor(contentType);
    if (!ext) return { status: 415, body: { detail: 'Use an mp3, m4a, wav or webm recording.' } };
    if (!who.unlimited && who.tutorLeft !== null && who.tutorLeft <= 0) {
      return { status: 402, body: { detail: { code: 'limit_reached', feature: 'tutor', message: "You've used this month's Tutor messages." } } };
    }
    const cap = Number(who.voiceTurnLimit) || VOICE_TURN_LIMITS[who.tier] || VOICE_TURN_LIMITS.free;
    const turns = metered && !who.unlimited ? await turnsUsed(who.userId) : 0;
    if (turns === null) return unreadable;
    if (turns >= cap) {
      return { status: 402, body: { detail: { code: 'limit_reached', feature: 'voice_turns', plan: who.plan === 'pro' ? 'classroom_plus' : 'free', limit: cap, message: "You've used this month's voice listening." } } };
    }
    const form = new FormData();
    form.append('file', new Blob([audio], { type: String(contentType).split(';')[0] }), `turn.${ext}`);
    form.append('model', transcribeModel);
    form.append('response_format', /^whisper/i.test(transcribeModel) ? 'verbose_json' : 'json');
    const data = await openai('/audio/transcriptions', { method: 'POST', body: form }, { timeoutMs: 15000 });
    if (!data) return { status: 502, body: { detail: "Couldn't hear that clearly. Try again." } };
    await chargeTurn(who);
    return { status: 200, body: { text: whisperText(data) } };
  }

  async function notes(authorization, { segments = [], classes = [] } = {}) {
    const who = await account(authorization);
    if (!who) return { status: 401, body: { detail: 'Sign in again.' } };
    const lines = segments.filter(item => String(item?.text || '').trim()).sort((a, b) => a.start_ms - b.start_ms).map(item => `[${Math.round(item.start_ms)}] ${String(item.text).trim()}`);
    if (!lines.length || !writer.key) return { status: 200, body: { notes: [], class_id: '' } };
    const slowed = await meter.guard(who, { route: 'lecture_notes', windows: NOTES_RATE });
    if (!slowed.ok) return { status: slowed.status, headers: slowed.headers, body: slowed.body };
    const classList = classes.slice(0, 200).map(item => `${item.id}: ${item.name}`).join('\n') || '(none)';
    const out = await aiChat(writer, {
      system: NOTES_RULES,
      user: `Classes:\n${classList}\n\nTranscript (each line starts with [start_ms]):\n${lines.join('\n').slice(-24000)}`,
      maxTokens: 1400, json: true, timeoutMs: 25000, fetchImpl,
    });
    let parsed = {};
    try { parsed = JSON.parse(out?.text || '{}'); } catch { parsed = {}; }
    const starts = segments.map(item => Math.round(item.start_ms)).sort((a, b) => a - b);
    const items = (parsed.notes || []).filter(item => ['heading', 'definition', 'term', 'exam'].includes(item?.kind) && String(item?.text || '').trim()).slice(0, 40).map(item => {
      const at = Number(item.at_ms) || 0;
      return { kind: item.kind, text: String(item.text).trim().slice(0, 300), at_ms: starts.filter(start => start <= at).pop() ?? starts[0] ?? 0 };
    });
    const classId = classes.some(item => item.id === parsed.class_id) ? parsed.class_id : '';
    return { status: 200, body: { notes: items, class_id: classId } };
  }

  async function title(authorization, { text = '' } = {}) {
    const who = await account(authorization);
    if (!who) return { status: 401, body: { detail: 'Sign in again.' } };
    if (!writer.key || String(text).trim().length < 40) return { status: 200, body: { title: '' } };
    const slowed = await meter.guard(who, { route: 'lecture_title', windows: TITLE_RATE });
    if (!slowed.ok) return { status: slowed.status, headers: slowed.headers, body: slowed.body };
    const out = await aiChat(writer, { system: TITLE_RULES, user: String(text).slice(0, 6000), maxTokens: 30, timeoutMs: 12000, fetchImpl });
    const raw = String(out?.text || '').trim().replace(/^["']|["'.]+$/g, '');
    return { status: 200, body: { title: raw.slice(0, 120) } };
  }

  return { usage, chunk, transcribe, notes, title };
}
