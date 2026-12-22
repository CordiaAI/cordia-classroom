// One labeled part of a visual, explained for the student who clicked it (POST /api/visual-part).
// Small and quick: Haiku when Claude is set up. Plain text only; the page shows it as paragraphs.
// Every call is rate limited per student in the shared store (lib/server/aiMeter.mjs), like the other small jobs.
import { aiChat } from './aiChat.mjs';
import { smallChatProvider } from './aiProvider.mjs';
import { createAiMeter } from './aiMeter.mjs';

export const PART_RATE = [{ max: 12, windowMs: 60_000 }, { max: 150, windowMs: 3_600_000 }];

const RULES = `You explain one labeled part of a model or diagram to a student who clicked on it. Explain what the part is, what it does in the whole, how it works with the parts beside it, and one detail worth remembering. Be accurate; where something is uncertain or simplified in the model, say so. Write for a student new to the topic: plain words, any term explained the first time.
Answer with JSON only: {"text": "..."}. The text is plain sentences in short paragraphs separated by a blank line: no markdown, no lists, no headings.`;
const SHORT = 'Length: 70 to 120 words.';
const DEEP = 'Length: 180 to 280 words. Go deeper than a first explanation: how it works step by step, standard figures where they are well established, and one common misconception.';

// Strings only: anything else in the request body counts as missing.
const clip = (value, size) => (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, size);

export function partRequest({ title, alt, request, part, parts, deeper }) {
  return [
    `MODEL: ${clip(title, 120) || '(untitled)'}`,
    alt ? `WHAT IT SHOWS: ${clip(alt, 400)}` : '',
    request ? `THE STUDENT ASKED FOR: ${clip(request, 600)}` : '',
    Array.isArray(parts) && parts.length ? `ITS PARTS: ${parts.slice(0, 60).map(item => clip(item, 60)).filter(Boolean).join('; ')}` : '',
    `EXPLAIN THIS PART: ${clip(part, 80)}`,
    deeper ? DEEP : SHORT,
  ].filter(Boolean).join('\n');
}

export async function explainPart(ask, { env = process.env, fetch: fetchImpl = globalThis.fetch } = {}) {
  if (!clip(ask?.part, 80)) return null;
  const reply = await aiChat(smallChatProvider(env), { system: RULES, user: partRequest(ask), maxTokens: ask.deeper ? 900 : 450, json: true, timeoutMs: 20000, retries: 1, fetchImpl }).catch(() => null);
  try {
    const text = String(JSON.parse(reply?.text || '{}').text || '').trim();
    return text.length >= 40 ? text.slice(0, 3000) : null;
  } catch {
    return null;
  }
}

// POST /api/visual-part: signed in, rate limited (no plan feature is charged), inside the month's AI budget, then explained.
export function createPartExplain({ env = process.env, fetch: fetchImpl = globalThis.fetch } = {}) {
  const meter = createAiMeter({ env, fetch: fetchImpl });
  async function explain(authorization, body = {}) {
    const who = await meter.account(authorization);
    if (!who) return { status: 401, body: { detail: 'Sign in again.' } };
    if (!clip(body.part, 80)) return { status: 400, body: { detail: 'Pick a part.' } };
    const taken = await meter.guard(who, { route: 'visual_part', estimate: 'visual_part', windows: PART_RATE });
    if (!taken.ok) return { status: taken.status, headers: taken.headers, body: taken.body };
    const { title, alt, request, part, parts, deeper } = body;
    const text = await taken.run(() => explainPart({ title, alt, request, part, parts: Array.isArray(parts) ? parts : [], deeper: deeper === true }, { env, fetch: fetchImpl }));
    if (!text) { await taken.release(); return { status: 502, body: { detail: "Couldn't explain that part just now. Try again." } }; }
    return { status: 200, body: { text } };
  }
  return { explain };
}
