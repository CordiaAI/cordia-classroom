// How a guide's text is stored and read, shared by the web app and the MCP server (pure: no
// browser or React).
/**
 * Parse "Q1: ...\nA1: ..." text into [{index, question, answer}]
 */
export function parseQAPairs(text) {
  if (!text) return [];
  const pairs = [];
  const lines = text.split('\n');
  let currentQ = null;
  let lastPair = null;
  for (const line of lines) {
    const qMatch = line.match(/^Q(\d+):\s*(.+)/);
    const aMatch = line.match(/^A(\d+):\s*(.+)/);
    const imgMatch = line.match(/^\[IMG:(data:image\/.+)\]$/);
    if (qMatch) {
      currentQ = { index: parseInt(qMatch[1]), question: qMatch[2].trim() };
    } else if (aMatch && currentQ) {
      lastPair = { ...currentQ, answer: aMatch[2].trim(), image: null };
      pairs.push(lastPair);
      currentQ = null;
    } else if (imgMatch && lastPair) {
      lastPair.image = imgMatch[1];
    }
  }
  return pairs;
}

// A guide's Notes, written like a study guide (lib/server/guideNotes.mjs writes it):
//   > overview
//   ## Topic heading
//   - point, with **key terms** in bold
//     - supporting detail under that point
//   ## Key points
//   - the takeaways, at the end
export const KEY_POINTS = 'Key points';

export function parseStudyNotes(text) {
  const notes = { overview: '', sections: [], keyPoints: [] };
  let current = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (line.startsWith('> ')) notes.overview = [notes.overview, line.slice(2).trim()].filter(Boolean).join(' ');
    else if (line.startsWith('## ')) {
      const heading = line.slice(3).trim();
      current = heading.toLowerCase() === KEY_POINTS.toLowerCase() ? 'key' : { heading, points: [] };
      if (current !== 'key') notes.sections.push(current);
    } else if (line.startsWith('- ')) {
      const point = line.slice(2).trim();
      if (current === 'key') { notes.keyPoints.push(point); continue; }
      if (!current) { current = { heading: '', points: [] }; notes.sections.push(current); }
      const last = current.points[current.points.length - 1];
      if (/^(\s{2,}|\t)- /.test(raw) && last) last.sub.push(point);
      else current.points.push({ text: point, sub: [] });
    }
  }
  notes.sections = notes.sections.filter(section => section.points.length);
  return notes;
}

export const hasStudyNotes = notes => notes.sections.length + notes.keyPoints.length > 0;

// Notes in the current study-guide form end with a Key points section; older notes get rewritten.
export const isStudyGuideNotes = text => /^##\s+key points\s*$/im.test(String(text || ''));

// What the guide's Notes tab shows: its notes, or, until AI has written them, the key points the
// guide's own answers make (so Notes is never empty).
export function guideNotes(guide) {
  const notes = parseStudyNotes(guide?.notes);
  if (hasStudyNotes(notes)) return notes;
  return { overview: '', sections: [], keyPoints: parseQAPairs(guide?.study_guide).map(pair => pair.answer).filter(Boolean) };
}

// Guide or uploaded-file HTML as plain text that keeps its paragraph breaks (Practice reads it in
// blocks). Tags come off until none are left, and &amp; is decoded last, so "&amp;lt;" stays the
// text "&lt;" (the same order as htmlToText in lib/noteMeta.mjs).
export function readableText(value) {
  let text = String(value || '').replace(/<\/?(?:p|div|li|h[1-6]|blockquote|br)[^<>]*>/gi, '\n');
  let previous;
  do { previous = text; text = text.replace(/<[^<>]*>/g, ''); } while (text !== previous);
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .trim();
}

// Practice's Source panel (PRACTICE-REVEAL): a guide's Q/A pairs as { question, answer }, so each question stays in
// view and only its answer is hidden. Text without Q/A pairs (notes, an uploaded file) comes as its paragraphs, each
// hidden on its own ({ question: '', answer: paragraph }).
// Every line is kept: a line after "A1:" belongs to that answer, a line after "Q1:" (before its answer) to the question,
// and text before the first question is hidden like an answer.
export function sourceItems(text) {
  const raw = String(text || '');
  if (!/^Q\d+:/m.test(raw)) return raw.split(/\n\s*\n/).map(block => block.trim()).filter(Boolean).map(answer => ({ question: '', answer }));
  const items = [];
  let item = null;
  let part = 'answer';
  for (const line of raw.split('\n')) {
    if (/^\[IMG:data:image\//.test(line.trim())) continue;
    const q = line.match(/^Q\d+:\s*(.*)$/);
    const a = line.match(/^A\d+:\s*(.*)$/);
    if (q) { item = { question: q[1].trim(), answer: '' }; items.push(item); part = 'question'; continue; }
    if (a && item) { item.answer = a[1].trim(); part = 'answer'; continue; }
    if (!line.trim() && part === 'question') continue;
    if (!item) { item = { question: '', answer: '' }; items.push(item); part = 'answer'; }
    item[part] = item[part] ? item[part] + '\n' + line : line;
  }
  return items.map(entry => ({ question: entry.question.trim(), answer: entry.answer.trim() })).filter(entry => entry.question || entry.answer);
}

// "- bullet\n- bullet" text as string[].
export function parseNotes(text) {
  if (!text) return [];
  return text.split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('- '))
    .map(l => l.substring(2));
}
