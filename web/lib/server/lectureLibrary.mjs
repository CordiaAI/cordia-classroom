// Server-only: the Lectures section (/api/lectures/*). Lectures are transcripts (no audio is
// stored): a recording's transcript, an uploaded recording's, or notes / a transcript pasted in.
// Each one is read once by the AI for a summary, what to watch for, to-dos with dates, key
// terms and the professor's questions, and once more for a full study outline (Markdown,
// shown as the lecture's note). Every watch-for item and to-do must quote
// the lecture, or it is dropped. To-dos reach Calendar and Today only once confirmed.
// Storage: tables lectures + lecture_todos (supabase/migrations/20261019120000_lectures.sql),
// read and written with the service role, always filtered to the signed-in student.
import { sensibleTitle } from '../noteMeta.mjs';
import { chatProvider } from './aiProvider.mjs';
import { aiChat } from './aiChat.mjs';
import { outlineHtml } from '../lectureOutline.mjs';
import { supabaseUrlFrom } from '../supabaseUrl.mjs';
import { createAiMeter } from './aiMeter.mjs';

export { outlineHtml };

// Per-student tries in the shared store (lib/server/aiMeter.mjs). Saving, analysing and merging each cost one AI reading
// action of the plan (feature "light"), taken before the model is called and given back if it fails.
export const SAVE_RATE = [{ max: 6, windowMs: 60_000 }, { max: 60, windowMs: 3_600_000 }];
export const MERGE_RATE = [{ max: 4, windowMs: 60_000 }, { max: 30, windowMs: 3_600_000 }];

export const ANALYSIS_RULES = `You read a lecture (a transcript, or a student's notes from it) and pull out what the student needs. Use only what is in the text; never add outside knowledge.
Return JSON:
{"title": "...", "class_id": "<id or empty>",
 "summary": ["..."],
 "watch_for": [{"point": "...", "why": "exam" | "mistake" | "emphasis" | "requirement", "quote": "...", "at_ms": 0}],
 "todos": [{"title": "...", "kind": "assignment" | "reading" | "exam" | "other", "said": "...", "due_date": "YYYY-MM-DD or empty", "quote": "...", "at_ms": 0}],
 "terms": [{"term": "...", "definition": "...", "at_ms": 0}],
 "questions": [{"question": "...", "at_ms": 0}]}
- title: 3 to 8 words naming the subject, as a student would label it.
- summary: 3 to 5 points on what the lecture covered.
- watch_for: anything the speaker flags for a test, grade or requirement, calls a common mistake, says to remember, or repeats for emphasis. "point" says it plainly.
- todos: assignments, readings, exams and deadlines the speaker mentions. "said" is how the date was said ("next Friday"). Work out due_date from the lecture date given below; leave it empty if no date was given.
- quote: the speaker's exact words from the text, under 25 words. Required for watch_for and todos.
- terms: terms the speaker defines or explains, with the definition as given.
- questions: questions the speaker asks the class.
- at_ms: the number in [brackets] at the start of the line it came from; 0 if the lines have no numbers.
- class_id: the id of the class whose name best matches the subject, or "" if none fits.
- Use empty lists when there is nothing of a kind.`;

export const OUTLINE_RULES = `You turn a class lecture transcript into a complete study outline a student can learn from. Use only what the speaker taught.
Write Markdown only, in this shape:
# <Subject of the lecture>
## I. <Section>
### A. <Subsection>
* <point>
   * <supporting detail or example>
1. <item> (for lists or steps the speaker gave in order)
- Cover all of the teaching in the order it was taught: definitions, explanations, lists, comparisons, causes and effects, examples, requirements, deadlines and instructions. A full class usually needs several sections, each with subsections.
- Points are short, clear statements in plain language, not quotes. Nest details and examples under the point they support; label examples "Example:".
- When the speaker sums up the lesson, end with those takeaways as a numbered list under "## Key Takeaways".
- Leave out anything that is not part of the class: side conversations, chatter, small talk, garbled or inaudible stretches. If you left any out, end with the line "Note: unrelated side conversation was left out."
- The transcript comes from speech recognition. When a word was plainly misheard and the context makes the intended word certain, write the intended word. When a date, number or name is unclear or conflicts with the rest, write what was said and add "(confirm)".
- Never add facts, definitions or advice the speaker did not give.`;

// A long lecture is written in parts, all at once. One call for a 40-minute class runs past the
// server's time limit and the notes never arrive, so each part gets its own short call and the
// parts are joined in order.
export const PART_CHARS = 6000;
export function splitLecture(text, size = PART_CHARS) {
  const value = String(text || '').trim();
  if (value.length <= size) return value ? [value] : [];
  const target = Math.ceil(value.length / Math.ceil(value.length / size));
  const cuts = [0];
  while (cuts.at(-1) < value.length) {
    const start = cuts.at(-1);
    let end = Math.min(value.length, start + target);
    if (end < value.length) {
      // Break at a line, else at a sentence end, in the last fifth of the part.
      const from = start + Math.floor(target * 0.8);
      const tail = value.slice(from, end);
      const line = tail.lastIndexOf('\n');
      const sentence = Math.max(tail.lastIndexOf('. '), tail.lastIndexOf('? '), tail.lastIndexOf('! '));
      if (line >= 0) end = from + line + 1;
      else if (sentence >= 0) end = from + sentence + 2;
    }
    cuts.push(end);
  }
  // A scrap left over from breaking early joins the part before it.
  if (cuts.length > 2 && value.length - cuts.at(-2) < target * 0.3) cuts.splice(-2, 1);
  const parts = cuts.slice(1).map((end, index) => value.slice(cuts[index], end).trim());
  return parts.filter(Boolean);
}

function partNote(index, count, kind) {
  const where = `This is part ${index + 1} of ${count} of one lecture; the other parts are handled separately.`;
  if (kind === 'analysis') return `${where} Cover only this part. Give the title of the whole lecture as far as this part shows it.\n`;
  const start = index === 0 ? 'Start with the "# " title line.' : 'Leave out the "# " title line and start at the first "## " section.';
  const end = index < count - 1 ? ' Leave out Key Takeaways and the side-conversation note; the lecture goes on after this part.' : '';
  return `${where} ${start}${end}\n`;
}

const ROMAN = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
const roman = number => ROMAN.reduce((out, [value, letters]) => { while (number >= value) { out += letters; number -= value; } return out; }, '');

// The parts' outlines as one: one title, sections numbered straight through, the
// side-conversation note once at the end.
export function joinOutlines(parts) {
  let section = 0;
  let sideTalk = false;
  const lines = [];
  parts.forEach((part, index) => {
    for (const line of String(part).split('\n')) {
      if (/^note: unrelated side conversation/i.test(line.trim())) { sideTalk = true; continue; }
      if (index > 0 && /^#\s/.test(line)) continue;
      const heading = /^##\s+(?:[IVXLCDM]+\.\s+)?(.+)$/.exec(line);
      if (heading && !/^key takeaways/i.test(heading[1].trim())) { section += 1; lines.push(`## ${roman(section)}. ${heading[1].trim()}`); continue; }
      lines.push(line);
    }
    lines.push('');
  });
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}${sideTalk ? '\n\nNote: unrelated side conversation was left out.' : ''}`;
}

// The parts' findings as one analysis. The summary takes each part's first point, then each
// part's second, so it covers the whole lecture and not just its start.
export function mergeAnalyses(list) {
  const found = list.filter(item => item && typeof item === 'object');
  if (!found.length) return null;
  const all = key => found.flatMap(item => (Array.isArray(item[key]) ? item[key] : []));
  const seen = new Set();
  const terms = all('terms').filter(item => {
    const key = String(item?.term || '').trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const summaries = found.map(item => (Array.isArray(item.summary) ? item.summary : []));
  const summary = [];
  for (let round = 0; round < 5; round += 1) summaries.forEach(points => { if (points[round]) summary.push(points[round]); });
  const votes = {};
  found.forEach(item => { if (item.class_id) votes[item.class_id] = (votes[item.class_id] || 0) + 1; });
  const classId = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || '';
  return { title: found.find(item => item.title)?.title || '', class_id: classId, summary, watch_for: all('watch_for'), todos: all('todos'), outline: all('outline'), terms, questions: all('questions') };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RECORDING_ID = /^[A-Za-z0-9_-]{8,64}$/; // lib/server/lectures.mjs ID: the id a recording's chunks were sent under
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const words = text => String(text || '').toLowerCase().replace(/[’']/g, "'").match(/[\p{L}\p{N}']+/gu) || [];

// A quote counts when its words appear, in order, in the lecture (punctuation and case ignored).
export function supported(quote, text) {
  const quoteWords = words(quote);
  if (quoteWords.length < 3) return false;
  return ` ${words(text).join(' ')} `.includes(` ${quoteWords.slice(0, 8).join(' ')} `);
}

// The start of the transcript segment a quote was said in: its first words, in order, inside one
// segment or across two neighbours. null when none matches, so no timestamp shows rather than a wrong one.
export function locate(quote, segments) {
  const head = words(quote).slice(0, 6);
  if (head.length < 3 || !segments?.length) return null;
  const needle = ` ${head.join(' ')} `;
  const spoken = segments.map(item => words(cleanSpeech(item?.text)).join(' '));
  for (let index = 0; index < segments.length; index += 1) {
    if (` ${spoken[index]} `.includes(needle)) return Math.max(0, Math.round(Number(segments[index].start_ms) || 0));
  }
  for (let index = 0; index + 1 < segments.length; index += 1) {
    if (` ${spoken[index]} ${spoken[index + 1]} `.includes(needle)) return Math.max(0, Math.round(Number(segments[index].start_ms) || 0));
  }
  return null;
}

const clip = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

function snap(at, starts) {
  const value = Math.max(0, Math.round(Number(at) || 0));
  if (!starts.length) return 0;
  return starts.filter(start => start <= value).pop() ?? starts[0];
}

// Keep only well-formed, supported items; cap every list.
export function cleanAnalysis(raw, { text, starts = [], segments = [], classes = [] }) {
  const at = value => snap(value, starts);
  // A quote's time is where it was said, not where the model guessed.
  const said = item => (segments.length ? locate(item.quote, segments) : at(item.at_ms));
  const watch = (raw.watch_for || []).filter(item => clip(item?.point, 300) && supported(item?.quote, text)).slice(0, 30)
    .map(item => ({ point: clip(item.point, 300), why: ['exam', 'mistake', 'emphasis', 'requirement'].includes(item.why) ? item.why : 'emphasis', quote: clip(item.quote, 300), at_ms: said(item) }));
  const todos = (raw.todos || []).filter(item => clip(item?.title, 200) && supported(item?.quote, text)).slice(0, 20)
    .map(item => ({ title: clip(item.title, 200), kind: ['assignment', 'reading', 'exam', 'other'].includes(item.kind) ? item.kind : 'assignment', said: clip(item.said, 80), due_date: ISO_DATE.test(item.due_date || '') ? item.due_date : '', quote: clip(item.quote, 300), at_ms: said(item) }));
  const outline = (raw.outline || []).filter(item => clip(item?.heading, 120)).slice(0, 20)
    .map(item => ({ heading: clip(item.heading, 120), at_ms: at(item.at_ms), points: (item.points || []).map(point => clip(point, 300)).filter(Boolean).slice(0, 10) }));
  const terms = (raw.terms || []).filter(item => clip(item?.term, 120) && clip(item?.definition, 400)).slice(0, 40)
    .map(item => ({ term: clip(item.term, 120), definition: clip(item.definition, 400), at_ms: at(item.at_ms) }));
  const questions = (raw.questions || []).filter(item => clip(item?.question, 300)).slice(0, 20)
    .map(item => ({ question: clip(item.question, 300), at_ms: at(item.at_ms) }));
  return {
    title: sensibleTitle(raw.title, text),
    class_id: classes.some(item => item.id === raw.class_id) ? raw.class_id : '',
    summary: (raw.summary || []).map(point => clip(point, 300)).filter(Boolean).slice(0, 6),
    watch_for: watch, todos, outline, terms, questions,
  };
}

// Speech-recognition noise the AI should never see: runs of hyphenated letters ("T-C- T-C-",
// "i-i-i-i"), dot runs, stray question marks and the same short phrase repeated back to back.
export function cleanSpeech(text) {
  return String(text || '')
    .replace(/(?:\b[\p{L}]{1,3}-+\s*){3,}[\p{L}]{0,3}[.!?]?/gu, ' ')
    .replace(/(?:\.\s*){4,}/g, '. ')
    .replace(/(?:\?\s*){2,}/g, '? ')
    .replace(/(\b[^.!?]{2,40}[.!?])(?:\s+\1)+/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,!?])/g, '$1')
    .trim();
}

// The lecture as the model reads it: "[start_ms] text" lines when there are timed segments.
export function lectureText(transcript, segments) {
  const timed = (segments || []).map(item => ({ ...item, text: cleanSpeech(item?.text) })).filter(item => item.text.length > 1);
  return timed.length ? timed.map(item => `[${Math.round(item.start_ms || 0)}] ${item.text}`).join('\n') : cleanSpeech(transcript);
}

const escapeHtml = text => String(text || '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
// The lecture as a note for the Notes tab: the outline, or else summary, notes by section, what to watch for, key
// terms and to-dos. Without AI notes yet, the transcript itself in paragraphs.
// The student's own notes, typed while recording, lead the note as they wrote them (a line each).
function myNotesHtml(text) {
  const lines = String(text || '').split('\n').map(line => line.trim()).filter(Boolean);
  return lines.length ? `<h2>Your notes</h2><ul>${lines.map(line => `<li>${escapeHtml(line.replace(/^[-*•]\s*/, ''))}</li>`).join('')}</ul>` : '';
}

export function lectureNoteHtml(lecture, analysis = {}, todos = []) {
  const mine = myNotesHtml(analysis.my_notes);
  // The full outline is the note when there is one; the transcript stays one tap away.
  if (analysis.outline_md) return mine + outlineHtml(analysis.outline_md);
  const list = items => `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>`;
  const parts = mine ? [mine] : [];
  if (analysis.summary?.length) parts.push('<h2>Summary</h2>', list(analysis.summary.map(escapeHtml)));
  (analysis.outline || []).forEach(section => {
    parts.push(`<h2>${escapeHtml(section.heading)}</h2>`);
    if (section.points?.length) parts.push(list(section.points.map(escapeHtml)));
  });
  if (analysis.watch_for?.length) parts.push('<h2>What to watch for</h2>', list(analysis.watch_for.map(item => `<strong>${escapeHtml(item.point)}</strong>: “${escapeHtml(item.quote)}”`)));
  if (analysis.terms?.length) parts.push('<h2>Key terms</h2>', list(analysis.terms.map(item => `<strong>${escapeHtml(item.term)}</strong>: ${escapeHtml(item.definition)}`)));
  if (todos.length) parts.push('<h2>To do</h2>', list(todos.map(item => `${escapeHtml(item.title)}${item.said ? ` (${escapeHtml(item.said)})` : ''}`)));
  if (parts.length === (mine ? 1 : 0)) {
    const sentences = String(lecture.transcript || '').split(/(?<=[.!?])\s+/);
    const paragraphs = [];
    for (let i = 0; i < sentences.length; i += 5) paragraphs.push(sentences.slice(i, i + 5).join(' '));
    parts.push('<h2>Transcript</h2>', ...paragraphs.filter(Boolean).map(paragraph => `<p>${escapeHtml(paragraph)}</p>`));
  }
  return parts.join('');
}

export function createLectureLibrary({ env = process.env, fetch: fetchImpl = globalThis.fetch, today = () => new Date() } = {}) {
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  const supabaseUrl = supabaseUrlFrom(env);
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const provider = chatProvider(env);
  const openaiKey = provider.key;
  const enabled = Boolean(supabaseUrl && serviceKey);
  const meter = createAiMeter({ env, fetch: fetchImpl });
  const NOT_SET_UP = { status: 503, body: { detail: "Lectures aren't set up on this site yet.", code: 'not_configured' } };

  const db = (path, init = {}) => fetchImpl(`${supabaseUrl}/rest/v1${path}`, {
    ...init,
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });

  // One /billing/status answer per sign-in, shared by who() and the meter for a few seconds, so a request asks the
  // Classroom API once.
  const statuses = new Map();
  function status(authorization) {
    const hit = statuses.get(authorization);
    if (hit && Date.now() - hit.at < 5000) return hit.promise;
    if (statuses.size > 200) statuses.clear();
    const promise = meter.account(authorization);
    statuses.set(authorization, { at: Date.now(), promise });
    return promise;
  }

  // Check and charge one AI reading action before any model call. { ok: true, release } or the response to return.
  async function gate(authorization, route, { charge = true, windows = SAVE_RATE } = {}) {
    const taken = await meter.guard(await status(authorization), { route, feature: charge ? 'light' : '', estimate: charge ? 'lecture_save' : '', windows });
    return taken.ok ? taken : { ok: false, status: taken.status, headers: taken.headers, body: taken.body };
  }
  const refusal = ({ status, headers, body }) => ({ status, ...(headers ? { headers } : {}), body });

  async function who(authorization) {
    if (!authorization) return '';
    const account = await status(authorization);
    return account && !account.unavailable ? account.userId : '';
  }
  // The answer when who() found no student: 503 if the Classroom API could not be reached, else 401.
  async function signInProblem(authorization) {
    if (authorization && (await status(authorization))?.unavailable) return { status: 503, body: { detail: "Couldn't check your sign-in right now. Try again in a moment." } };
    return { status: 401, body: { detail: 'Sign in again.' } };
  }

  // One writing call; null when it failed. A cut-off answer would not parse, so it is logged.
  // 45 s with no retry, so even a slow call ends inside the 60 s request and the lecture is saved.
  async function complete(system, user, { json = false, maxTokens = 8000 } = {}) {
    const out = await aiChat(provider, { system, user, maxTokens, json, timeoutMs: 45000, retries: 0, fetchImpl });
    if (out?.cutOff) console.error('Lecture AI answer was cut off at', maxTokens, 'tokens');
    return out?.text || null;
  }

  async function analyze(text, { lectureDate, classes }) {
    if (!openaiKey || text.trim().length < 40) return null;
    const date = new Date(`${lectureDate}T12:00:00Z`);
    const weekday = date.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    const head = `Lecture date: ${lectureDate} (${weekday})\nClasses:\n${classes.map(item => `${item.id}: ${item.name}`).join('\n') || '(none)'}\n\n`;
    const parse = content => { try { return content ? JSON.parse(content) : null; } catch { return null; } };
    const parts = splitLecture(text.slice(0, 80000));
    if (parts.length === 1) return parse(await complete(ANALYSIS_RULES, `${head}Lecture:\n${parts[0]}`, { json: true, maxTokens: 8000 }));
    const found = await Promise.all(parts.map((part, index) => complete(ANALYSIS_RULES, `${partNote(index, parts.length, 'analysis')}${head}Lecture:\n${part}`, { json: true, maxTokens: 4000 }).then(parse)));
    return mergeAnalyses(found);
  }

  // The full study outline, as Markdown. Plain text in, so the [ms] markers don't cost tokens.
  async function writeOutline(transcript, { lectureDate }) {
    const text = cleanSpeech(transcript);
    if (!openaiKey || text.length < 200) return '';
    const tidy = markdown => String(markdown || '').replace(/^```(?:markdown)?\s*|```\s*$/g, '').trim();
    const usable = clean => /^#{1,4}\s|^[*\-]\s/m.test(clean);
    const parts = splitLecture(text.slice(0, 80000));
    if (parts.length === 1) {
      const clean = tidy(await complete(OUTLINE_RULES, `Lecture date: ${lectureDate}\n\nTranscript:\n${parts[0]}`, { maxTokens: 16000 }));
      return usable(clean) ? clean.slice(0, 60000) : '';
    }
    const written = (await Promise.all(parts.map((part, index) => complete(OUTLINE_RULES, `${partNote(index, parts.length, 'outline')}Lecture date: ${lectureDate}\n\nTranscript:\n${part}`, { maxTokens: 5000 })))).map(tidy);
    // A missing part would leave a silent gap in the notes, so it's all parts or none (Try again).
    if (written.some(clean => !usable(clean))) {
      console.error('Lecture outline: part failed', written.map(usable));
      return '';
    }
    return joinOutlines(written).slice(0, 60000);
  }

  async function rows(path) {
    const response = await db(path).catch(() => null);
    if (!response?.ok) return null;
    return response.json();
  }

  // Every lecture has a note in the Notes tab (made with the student's own sign-in, filed in
  // the lecture's class). An existing note is refreshed when the AI notes arrive later.
  async function syncNote(authorization, lecture, analysis, todos) {
    const content = lectureNoteHtml(lecture, analysis, todos);
    const headers = { Authorization: authorization, 'Content-Type': 'application/json' };
    let noteId = analysis.note_id || '';
    if (!noteId) {
      const created = await fetchImpl(`${apiBase}/smart_notes`, { method: 'POST', headers, body: JSON.stringify({ title: lecture.title }) }).catch(() => null);
      noteId = created?.ok ? (await created.json())?.note?.id || '' : '';
      if (!noteId) return '';
    }
    await fetchImpl(`${apiBase}/smart_notes/${noteId}`, {
      method: 'PUT', headers, body: JSON.stringify({ title: lecture.title, content, ...(lecture.folder_id ? { folder_id: lecture.folder_id } : {}) }),
    }).catch(() => null);
    return noteId;
  }

  async function saveAnalysis(userId, lectureId, analysis) {
    await db(`/lectures?id=eq.${lectureId}&user_id=eq.${userId}`, { method: 'PATCH', body: JSON.stringify({ analysis, updated_at: new Date().toISOString() }) }).catch(() => null);
  }

  async function insertTodos(userId, lectureId, todos) {
    if (!todos.length) return;
    await db('/lecture_todos', {
      method: 'POST',
      body: JSON.stringify(todos.map(item => ({ user_id: userId, lecture_id: lectureId, title: item.title, kind: item.kind, due_at: item.due_date ? `${item.due_date}T23:59:00Z` : null, said: item.said, quote: item.quote, at_ms: item.at_ms }))),
    }).catch(() => null);
  }

  // A lecture saved before its AI notes could be written gets them now (when it is opened).
  async function analyzeLecture(authorization, { id, rewrite = false } = {}) {
    if (!enabled) return NOT_SET_UP;
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    if (!UUID.test(id || '')) return { status: 404, body: { detail: 'Lecture not found.' } };
    const found = await rows(`/lectures?id=eq.${id}&user_id=eq.${userId}&select=*`);
    const lecture = found?.[0];
    if (!lecture) return { status: 404, body: { detail: 'Lecture not found.' } };
    const todosNow = async () => (await rows(`/lecture_todos?lecture_id=eq.${id}&user_id=eq.${userId}&status=neq.dismissed&select=id,title,kind,due_at,said,quote,at_ms,status&order=due_at.asc.nullslast`)) || [];
    // The note behind "Open in Notes" can be deleted from the Library; the lecture then makes a
    // new one instead of linking to a note that isn't there.
    const noteGone = async noteId => {
      const response = await fetchImpl(`${apiBase}/smart_notes/${noteId}`, { headers: { Authorization: authorization } }).catch(() => null);
      return response?.status === 404;
    };
    // Without AI notes yet, the lecture still gets its note (the transcript) in the Notes tab.
    const keepNote = async (current, reason) => {
      const todos = await todosNow();
      let analysis = current;
      if (!current.note_id || await noteGone(current.note_id)) {
        const noteId = await syncNote(authorization, lecture, { ...current, note_id: '' }, todos);
        if (noteId) { analysis = { ...current, note_id: noteId }; await saveAnalysis(userId, id, analysis); }
      }
      return { status: 200, body: { analysis, todos, ...(reason ? { reason } : {}) } };
    };
    // A finished lecture is left alone unless the student asks for its outline (rewrite).
    if (lecture.analysis?.analyzed && (lecture.analysis?.outline_md || !rewrite)) return keepNote(lecture.analysis);
    if (!openaiKey) return keepNote(lecture.analysis || {}, 'not_configured');
    const taken = await gate(authorization, 'lecture_analyze');
    if (!taken.ok) return refusal(taken);
    const segments = lecture.segments || [];
    const text = lectureText(lecture.transcript, segments);
    const folders = await fetchImpl(`${apiBase}/folders`, { headers: { Authorization: authorization } }).then(response => (response.ok ? response.json() : null)).catch(() => null);
    const classes = (folders?.folders || []).map(item => ({ id: item.id, name: item.name }));
    const already = lecture.analysis?.analyzed;
    const [raw, outlineMd] = await taken.run(() => Promise.all([
      already ? null : analyze(text, { lectureDate: lecture.lecture_date, classes }),
      writeOutline(lecture.transcript, { lectureDate: lecture.lecture_date }),
    ]));
    if (!raw && !outlineMd) await taken.release(); // nothing was written: the use is given back
    if (!already && !raw && !outlineMd) return keepNote(lecture.analysis || {}, 'failed');
    const analysis = raw ? cleanAnalysis(raw, { text, starts: segments.map(item => item.start_ms), segments, classes }) : { ...(lecture.analysis || {}), todos: [] };
    const { todos, title: _t, class_id: _c, ...stored } = analysis;
    const next = { ...stored, analyzed: Boolean(already || raw), outline_md: outlineMd || lecture.analysis?.outline_md || '', note_id: lecture.analysis?.note_id || '', my_notes: lecture.analysis?.my_notes || '', ...(lecture.analysis?.recording_id ? { recording_id: lecture.analysis.recording_id } : {}) }; // the recording id stays with the lecture (one recording, one lecture)
    await insertTodos(userId, id, todos);
    next.note_id = await syncNote(authorization, lecture, next, todos) || next.note_id;
    await saveAnalysis(userId, id, next);
    return { status: 200, body: { analysis: next, todos: await todosNow() } };
  }

  async function save(authorization, body = {}, { keepOnRefusal = true } = {}) {
    if (!enabled) return NOT_SET_UP;
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    const segments = Array.isArray(body.segments) ? body.segments.slice(0, 5000).map(item => ({ start_ms: Math.max(0, Math.round(Number(item.start_ms) || 0)), text: clip(item.text, 5000) })).filter(item => item.text) : [];
    const transcript = String(body.transcript || segments.map(item => item.text).join(' ')).slice(0, 500000).trim();
    if (transcript.length < 40) return { status: 400, body: { detail: 'There is not enough here to save as a lecture.' } };
    // One recording, one lecture (TU4a round 7): a recording saved already (a second tab, a retry after a timeout)
    // answers with the lecture it made, before any AI is called. The id is kept in the lecture's analysis (no new column).
    const recordingId = RECORDING_ID.test(body.recording_id || '') ? body.recording_id : '';
    if (recordingId) {
      const same = await rows(`/lectures?user_id=eq.${userId}&analysis->>recording_id=eq.${encodeURIComponent(recordingId)}&select=id,title&order=created_at.asc&limit=1`);
      if (same?.[0]?.id) return { status: 200, body: { lecture: { id: same[0].id, title: same[0].title }, duplicate: true } };
    }
    const lectureDate = ISO_DATE.test(body.lecture_date || '') ? body.lecture_date : today().toISOString().slice(0, 10);
    const classes = (Array.isArray(body.classes) ? body.classes : []).filter(item => UUID.test(item?.id || '')).slice(0, 200).map(item => ({ id: item.id, name: clip(item.name, 120) }));
    const taken = await gate(authorization, 'lecture_save', { charge: Boolean(openaiKey) });
    // A refused gate (plan limit, rate limit, metering unavailable) only skips the AI: the transcript is still saved,
    // with an empty analysis, and the summary can be made later (analyzeLecture still refuses until the gate allows it).
    if (!taken.ok && !keepOnRefusal) return refusal(taken);
    const skipped = taken.ok ? '' : taken.status === 402 || taken.status === 429 ? 'limit_reached' : 'unavailable';
    const text = lectureText(transcript, segments);
    const [raw, outlineMd] = skipped ? [null, ''] : await taken.run(() => Promise.all([analyze(text, { lectureDate, classes }), writeOutline(transcript, { lectureDate })]));
    if (!skipped && !raw && !outlineMd) await taken.release(); // nothing was written: the use is given back, the transcript is still saved
    const analysis = raw ? cleanAnalysis(raw, { text, starts: segments.map(item => item.start_ms), segments, classes }) : { summary: [], watch_for: [], todos: [], outline: [], terms: [], questions: [] };
    const folderId = UUID.test(body.folder_id || '') ? body.folder_id : analysis.class_id || null;
    const title = analysis.title || sensibleTitle(body.title, transcript) || `Lecture ${new Date(`${lectureDate}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
    const source = ['recording', 'upload', 'notes'].includes(body.source) ? body.source : 'recording';
    const { todos, title: _t, class_id: _c, ...stored } = analysis;
    const created = await db('/lectures', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ user_id: userId, folder_id: folderId, title, source, lecture_date: lectureDate, duration_ms: Math.max(0, Math.round(Number(body.duration_ms) || 0)), transcript, segments, analysis: { ...stored, outline_md: outlineMd, analyzed: Boolean(raw), my_notes: String(body.my_notes || '').replace(/\r/g, '').trim().slice(0, 20000), ...(recordingId ? { recording_id: recordingId } : {}) } }),
    }).catch(() => null);
    if (!created?.ok) return NOT_SET_UP;
    const lecture = (await created.json())?.[0];
    await insertTodos(userId, lecture.id, todos);
    // Notes always: the lecture's note goes into the Notes tab right away.
    const noteId = await syncNote(authorization, lecture, lecture.analysis || {}, todos);
    if (noteId) await saveAnalysis(userId, lecture.id, { ...(lecture.analysis || {}), note_id: noteId });
    return { status: 200, body: { lecture: { id: lecture.id, title }, ...(skipped ? { analysis_skipped: skipped } : {}) } };
  }

  async function list(authorization) {
    if (!enabled) return { status: 200, body: { enabled: false, lectures: [] } };
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    const lectures = await rows(`/lectures?user_id=eq.${userId}&select=id,title,folder_id,source,lecture_date,duration_ms,analysis,created_at&order=lecture_date.desc,created_at.desc&limit=500`);
    if (!lectures) return { status: 200, body: { enabled: false, lectures: [] } };
    const todos = (await rows(`/lecture_todos?user_id=eq.${userId}&status=in.(suggested,confirmed)&select=lecture_id,status`)) || [];
    return {
      status: 200,
      body: {
        enabled: true,
        lectures: lectures.map(({ analysis, ...item }) => ({
          ...item,
          summary: (analysis?.summary || [])[0] || '',
          note_id: analysis?.note_id || '',
          has_outline: Boolean(analysis?.outline_md),
          watch_count: (analysis?.watch_for || []).length,
          todo_count: todos.filter(todo => todo.lecture_id === item.id).length,
        })),
      },
    };
  }

  async function get(authorization, id) {
    if (!enabled) return NOT_SET_UP;
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    if (!UUID.test(id || '')) return { status: 404, body: { detail: 'Lecture not found.' } };
    const found = await rows(`/lectures?id=eq.${id}&user_id=eq.${userId}&select=*`);
    if (!found?.length) return { status: 404, body: { detail: 'Lecture not found.' } };
    const todos = (await rows(`/lecture_todos?lecture_id=eq.${id}&user_id=eq.${userId}&status=neq.dismissed&select=id,title,kind,due_at,said,quote,at_ms,status&order=due_at.asc.nullslast`)) || [];
    return { status: 200, body: { lecture: found[0], todos } };
  }

  async function update(authorization, { id, title, folder_id: folderId, lecture_date: lectureDate, guide_id: guideId } = {}) {
    if (!enabled) return NOT_SET_UP;
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    if (!UUID.test(id || '')) return { status: 404, body: { detail: 'Lecture not found.' } };
    const patch = { updated_at: new Date().toISOString() };
    if (typeof title === 'string' && title.trim()) patch.title = clip(title, 200);
    if (folderId === '' || folderId === null) patch.folder_id = null;
    else if (UUID.test(folderId || '')) patch.folder_id = folderId;
    if (ISO_DATE.test(lectureDate || '')) patch.lecture_date = lectureDate;
    if (UUID.test(guideId || '')) patch.guide_id = guideId;
    const response = await db(`/lectures?id=eq.${id}&user_id=eq.${userId}`, { method: 'PATCH', body: JSON.stringify(patch) }).catch(() => null);
    return response?.ok ? { status: 200, body: { updated: true } } : { status: 404, body: { detail: 'Lecture not found.' } };
  }

  async function remove(authorization, { id } = {}) {
    if (!enabled) return NOT_SET_UP;
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    if (!UUID.test(id || '')) return { status: 404, body: { detail: 'Lecture not found.' } };
    const response = await db(`/lectures?id=eq.${id}&user_id=eq.${userId}`, { method: 'DELETE' }).catch(() => null);
    return response?.ok ? { status: 200, body: { deleted: true } } : { status: 502, body: { detail: "That lecture wasn't deleted. Try again." } };
  }

  // Confirm, dismiss, mark done or change the date of a to-do.
  async function todo(authorization, { id, status, due_date: dueDate, title } = {}) {
    if (!enabled) return NOT_SET_UP;
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    if (!UUID.test(id || '')) return { status: 404, body: { detail: 'To-do not found.' } };
    const patch = {};
    if (['suggested', 'confirmed', 'dismissed', 'done'].includes(status)) patch.status = status;
    if (dueDate === '') patch.due_at = null;
    else if (ISO_DATE.test(dueDate || '')) patch.due_at = `${dueDate}T23:59:00Z`;
    if (typeof title === 'string' && title.trim()) patch.title = clip(title, 200);
    const response = await db(`/lecture_todos?id=eq.${id}&user_id=eq.${userId}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch) }).catch(() => null);
    if (!response?.ok) return { status: 404, body: { detail: 'To-do not found.' } };
    return { status: 200, body: { todo: (await response.json())?.[0] || null } };
  }

  // Confirmed to-dos with their lecture's title and class, for Calendar and Today.
  async function todos(authorization) {
    if (!enabled) return { status: 200, body: { todos: [] } };
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    const found = (await rows(`/lecture_todos?user_id=eq.${userId}&status=eq.confirmed&due_at=not.is.null&select=id,title,kind,due_at,lecture_id,lectures(title,folder_id)&order=due_at.asc&limit=200`)) || [];
    return { status: 200, body: { todos: found.map(({ lectures, ...item }) => ({ ...item, lecture_title: lectures?.title || '', folder_id: lectures?.folder_id || null })) } };
  }

  // A lecture recorded in parts, joined back into one: transcripts in order (by date, then when
  // each was saved), each part's timings shifted past the parts before it, notes written fresh
  // for the whole lecture. The parts and their notes pages are removed once the merge is saved.
  const MERGE_MAX = 8;
  async function merge(authorization, { ids = [] } = {}) {
    if (!enabled) return NOT_SET_UP;
    const userId = await who(authorization);
    if (!userId) return signInProblem(authorization);
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).filter(id => UUID.test(id || '')))];
    if (wanted.length < 2) return { status: 400, body: { detail: 'Pick at least two lectures to merge.' } };
    if (wanted.length > MERGE_MAX) return { status: 400, body: { detail: `Merge up to ${MERGE_MAX} lectures at a time.` } };
    const slowed = await gate(authorization, 'lecture_merge', { charge: false, windows: MERGE_RATE }); // the use itself is charged by the save below
    if (!slowed.ok) return refusal(slowed);
    const parts = (await rows(`/lectures?user_id=eq.${userId}&id=in.(${wanted.join(',')})&select=*`)) || [];
    if (parts.length !== wanted.length) return { status: 404, body: { detail: 'Some of those lectures were not found.' } };
    parts.sort((a, b) => String(a.lecture_date).localeCompare(String(b.lecture_date)) || String(a.created_at).localeCompare(String(b.created_at)));
    let offset = 0;
    const segments = [];
    for (const part of parts) {
      const own = (part.segments || []).filter(item => item?.text);
      own.forEach(item => segments.push({ start_ms: offset + Math.max(0, Number(item.start_ms) || 0), text: item.text }));
      const lastStart = own.length ? Math.max(...own.map(item => Number(item.start_ms) || 0)) : 0;
      // The recorded length when known; notes or old rows without one get room past their last line.
      offset += Number(part.duration_ms) > 0 ? Number(part.duration_ms) : lastStart + 20000;
    }
    const first = parts[0];
    const folders = await fetchImpl(`${apiBase}/folders`, { headers: { Authorization: authorization } }).then(response => (response.ok ? response.json() : null)).catch(() => null);
    const saved = await save(authorization, {
      transcript: parts.map(part => String(part.transcript || '').trim()).filter(Boolean).join('\n\n'),
      segments,
      lecture_date: first.lecture_date,
      folder_id: parts.find(part => part.folder_id)?.folder_id || '',
      source: parts.every(part => part.source === 'notes') ? 'notes' : first.source === 'upload' ? 'upload' : 'recording',
      title: first.title,
      duration_ms: parts.reduce((sum, part) => sum + (Number(part.duration_ms) || 0), 0),
      classes: (folders?.folders || []).map(item => ({ id: item.id, name: item.name })),
    }, { keepOnRefusal: false }); // a merge replaces parts that already have notes, so at the limit it stops before deleting anything
    if (saved.status !== 200) return saved;
    // Only after the merged lecture exists: remove the parts and the notes pages made for them.
    for (const part of parts) {
      await db(`/lectures?id=eq.${part.id}&user_id=eq.${userId}`, { method: 'DELETE' }).catch(() => null);
      const noteId = part.analysis?.note_id;
      if (noteId) await fetchImpl(`${apiBase}/smart_notes/${encodeURIComponent(noteId)}`, { method: 'DELETE', headers: { Authorization: authorization } }).catch(() => null);
    }
    return { status: 200, body: { lecture: saved.body.lecture, merged: parts.length } };
  }

  return { save, list, get, update, remove, merge, todo, todos, analyze: analyzeLecture, enabled };
}
