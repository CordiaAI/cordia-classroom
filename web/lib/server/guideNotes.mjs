// Server-only: a guide's Notes, an outline summary of the whole topic (/api/guide-notes).
// Reads the guide with the student's own sign-in (so only their guides), organises all of its
// information into topic headings with points, and saves that as the guide's notes.
// Runs once per guide: notes already in this form are kept. Needs GROQ_API_KEY or OPENAI_API_KEY (lib/server/aiProvider.mjs).

import { KEY_POINTS, isStudyGuideNotes } from '../formatters.js';
import { chatProvider } from './aiProvider.mjs';
import { aiChat } from './aiChat.mjs';
import { createAiMeter } from './aiMeter.mjs';

// Per-student tries in the shared store. A rewrite the student asks for (force) is also one AI reading action of the plan.
export const NOTES_RATE = [{ max: 4, windowMs: 60_000 }, { max: 40, windowMs: 3_600_000 }];

export const NOTES_RULES = `You write the notes of a study guide from a student's material: a short overview, the whole topic as a full outline, then the key points to remember. Use only what the material says.
Return JSON: {"overview": "...", "sections": [{"heading": "...", "points": [{"text": "...", "sub": ["..."]}]}], "key_points": ["..."]}
- overview: one or two sentences on what the topic is and how its parts fit together.
- sections: the full outline, grouped by topic in a logical teaching order (foundations first, then what builds on them), not in question order. 3 to 12 sections, each with a short heading (2 to 6 words).
- points: complete statements in plain language (under 30 words): definitions, roles, causes and effects, steps or stages, comparisons, examples, relationships and other meaningful detail. Put the supporting detail of a point (the items of a list, steps, examples, exceptions) in its "sub" list (under 20 words each).
- Put each key term in **double asterisks** where it is first defined.
- Cover all of the information in the material; keep names, numbers, dates and formulas exactly as written.
- A quoted passage, or any passage meant to be known word for word (a creed, oath, motto, poem, scripture, statute), goes in one point whole and word for word, in quotation marks, with no word limit. Never split, shorten or paraphrase it.
- key_points: 4 to 8 of the most important takeaways, one sentence each. They sum up the outline and add nothing new.
- No questions, no answers-to-questions phrasing, no filler such as "This section covers", and no remarks about the material itself (how it is numbered, what is a joke or an error): write the content, not commentary on it.`;

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();

// The text lib/formatters.js parseStudyNotes reads: "> overview", "## Heading", "- point",
// "  - detail", and "## Key points" at the end. Takes the AI's JSON (or a plain list of sections).
export function outlineText(notes) {
  const { overview = '', sections = [], key_points: keyPoints = [] } = Array.isArray(notes) ? { sections: notes } : (notes || {});
  const blocks = (sections || []).map(section => {
    const heading = clean(section?.heading);
    const points = (section?.points || []).map(point => (typeof point === 'string' ? { text: point, sub: [] } : point))
      .map(point => ({ text: clean(point?.text), sub: (point?.sub || []).map(clean).filter(Boolean).slice(0, 8) }))
      .filter(point => point.text);
    return heading && points.length ? [`## ${heading}`, ...points.flatMap(point => [`- ${point.text}`, ...point.sub.map(item => `  - ${item}`)])].join('\n') : '';
  }).filter(Boolean);
  if (!blocks.length) return '';
  // Always end with Key points (that marks notes as written); without any, each section's lead point.
  let key = (keyPoints || []).map(clean).filter(Boolean).slice(0, 10);
  if (!key.length) key = blocks.map(block => block.split('\n')[1].slice(2)).slice(0, 8);
  return [clean(overview) ? `> ${clean(overview)}` : '', ...blocks, [`## ${KEY_POINTS}`, ...key.map(point => `- ${point}`)].join('\n')]
    .filter(Boolean).join('\n\n');
}

// Notes written before the study-guide form (flat lists, outlines without key points) are rewritten.
export function needsOutline(notes) {
  return !isStudyGuideNotes(notes);
}

export function createGuideNotesService({ env = process.env, fetch: fetchImpl = globalThis.fetch } = {}) {
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  const provider = chatProvider(env);
  const meter = createAiMeter({ env, fetch: fetchImpl });
  const openaiKey = provider.key;

  // force: rewrite even notes already in outline form (the student asked: Make it an outline).
  async function make(authorization, guideId, { force = false } = {}) {
    if (!authorization || !/^[0-9a-f-]{36}$/i.test(guideId || '')) return { status: 400, body: { detail: 'Invalid guide.' } };
    const response = await fetchImpl(`${apiBase}/guides/${encodeURIComponent(guideId)}`, { headers: { Authorization: authorization } }).catch(() => null);
    if (!response?.ok) return { status: response?.status === 401 ? 401 : 404, body: { detail: 'Guide not found.' } };
    const guide = (await response.json())?.guide;
    if (!guide) return { status: 404, body: { detail: 'Guide not found.' } };
    if (!force && !needsOutline(guide.notes)) return { status: 200, body: { notes: guide.notes } };
    if (!openaiKey) return { status: 200, body: { notes: guide.notes || '', reason: 'not_configured' } };
    const content = [String(guide.study_guide || '').trim(), String(guide.notes || '').trim()].filter(Boolean).join('\n\n');
    if (content.length < 40) return { status: 200, body: { notes: '', reason: 'empty' } };

    // Every model call is rate limited per student; a forced rewrite also takes one AI reading action, given back if nothing is written.
    const taken = await meter.guard(await meter.account(authorization), { route: 'guide_notes', feature: force ? 'light' : '', estimate: 'guide_notes', windows: NOTES_RATE });
    if (taken.paused && !force) return { status: 200, body: { notes: guide.notes || '', reason: 'ai_paused' } }; // nobody asked for this one
    if (!taken.ok) return { status: taken.status, ...(taken.headers ? { headers: taken.headers } : {}), body: taken.body };
    let written = null;
    const out = await taken.run(() => aiChat(provider, { system: NOTES_RULES, user: `Title: ${guide.title}\n\n${content.slice(0, 60000)}`, maxTokens: 4500, json: true, timeoutMs: 40000, fetchImpl }));
    try { written = out ? JSON.parse(out.text || '{}') : null; } catch { written = null; }
    const notes = outlineText(written && Array.isArray(written.sections) ? { ...written, sections: written.sections.slice(0, 12) } : null);
    if (!notes) { await taken.release(); return { status: 200, body: { notes: guide.notes || '', reason: 'failed' } }; }
    await fetchImpl(`${apiBase}/guides/${encodeURIComponent(guideId)}`, {
      method: 'PATCH', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: guide.title, notes }),
    }).catch(() => null);
    return { status: 200, body: { notes } };
  }

  return { make };
}
