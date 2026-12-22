// Server-only: the three subject icons for a class's cover (/api/cover-icons), picked by a small AI call from the
// fixed list in lib/coverDesign.mjs; keyword picks when the AI isn't set up or fails. Every call is rate limited
// per student in the shared store (lib/server/aiMeter.mjs). A refused call sends no icons and the app keeps its own picks.
import { aiChat } from './aiChat.mjs';
import { smallChatProvider } from './aiProvider.mjs';
import { createAiMeter } from './aiMeter.mjs';
import { COVER_ICONS, cleanIcons, keywordIcons } from '../coverDesign.mjs';

export const COVER_RATE = [{ max: 10, windowMs: 60_000 }, { max: 100, windowMs: 3_600_000 }];

const RULES = `You choose icons for a class's cover in a study app. From the allowed icon names, pick the 3 that best show what the class is about, judging from its name and the titles of its material. Prefer icons for the subject itself over generic study icons. Answer with JSON only: {"icons": ["Name", "Name", "Name"]}.
Allowed icon names: ${COVER_ICONS.join(', ')}`;

export function createCoverIcons({ env = process.env, fetch: fetchImpl = globalThis.fetch } = {}) {
  const meter = createAiMeter({ env, fetch: fetchImpl });
  async function pick(authorization, { name: rawName, titles: rawTitles } = {}) {
    const who = await meter.account(authorization);
    if (!who) return { status: 401, body: { detail: 'Sign in again.' } };
    const taken = await meter.guard(who, { route: 'cover_icons', estimate: 'cover_icons', windows: COVER_RATE });
    if (!taken.ok && !taken.paused) return { status: taken.status, headers: taken.headers, body: taken.body };
    const name = String(rawName || '').slice(0, 200);
    const titles = (Array.isArray(rawTitles) ? rawTitles : []).map(item => String(item || '').slice(0, 160)).filter(Boolean).slice(0, 15);
    const fallback = keywordIcons(name, titles);
    if (taken.paused) return { status: 200, body: { icons: fallback, ai: false } };
    const out = await taken.run(() => aiChat(smallChatProvider(env), { system: RULES, user: `Class: ${name}\nMaterial:\n${titles.map(title => `- ${title}`).join('\n') || '(none yet)'}`, maxTokens: 200, json: true, timeoutMs: 12000, retries: 0, fetchImpl })).catch(() => null);
    let icons = [];
    try { icons = cleanIcons(JSON.parse(out?.text || '{}').icons); } catch { /* not JSON */ }
    if (!icons.length) await taken.release();
    return { status: 200, body: { icons: icons.length ? [...icons, ...fallback.filter(icon => !icons.includes(icon))].slice(0, 3) : fallback, ai: icons.length > 0 } };
  }
  return { pick };
}
