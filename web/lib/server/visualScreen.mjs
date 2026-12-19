import { createHash } from 'node:crypto';

// The student's own typed request gets the Tutor's crisis screen (layers 1 and 2, as POST /chat runs them) on the server, before
// anything is drawn or counted. The browser cannot skip it. { crisis, reply } -> the supportive reply; the screen
// unreachable or not answering -> the typed request is refused (nothing is drawn), never let through.
// A request that passed is remembered for a few minutes per caller and exact text, so the pending/resume rounds of one drawing
// (the page re-sends the same request each round) are not screened again. Only clean answers are kept; a crisis is never cached.
const CLEAN_TTL_MS = 5 * 60 * 1000;
const CLEAN_MAX = 500;
const clean = new Map();
export function clearScreenCache() { clean.clear(); }
const cleanKey = (authorization, request) => createHash('sha256').update(`${authorization}\n${request.slice(0, 20000)}`).digest('hex');

export async function screenRequest(authorization, request, { fetchImpl = globalThis.fetch, env = process.env, now = Date.now } = {}) {
  const key = cleanKey(authorization, request);
  if ((clean.get(key) || 0) > now()) return { crisis: false };
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  try {
    const response = await fetchImpl(`${apiBase}/tutor/crisis-screen`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: request.slice(0, 20000), light: true }),
      signal: AbortSignal.timeout(15000),
    });
    const data = response.ok ? await response.json().catch(() => null) : null;
    if (data && data.crisis === true && typeof data.reply === 'string' && data.reply) return { crisis: true, reply: data.reply };
    if (data && data.crisis === false) {
      if (clean.size >= CLEAN_MAX) clean.clear();
      clean.set(key, now() + CLEAN_TTL_MS);
      return { crisis: false };
    }
  } catch { /* falls through: unreachable */ }
  return { unavailable: true };
}
