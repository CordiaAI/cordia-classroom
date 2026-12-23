// What the guide page knows about an outline's text without touching the page: its topics (the jump list)
// and which line answers a question. Pure, so web/tests/outline-topics.test.mjs can run it.

// The topics in page order, one per heading (lib/outlineDoc.js draws each "## " line as the page's next <h2>).
export function outlineTopics(notes) {
  return String(notes || '').split('\n').map(line => line.trim()).filter(line => line.startsWith('## '))
    .map(line => line.slice(3).replace(/\*\*/g, '').trim()).filter(Boolean);
}

const COMMON = new Set(['what', 'which', 'when', 'where', 'does', 'that', 'this', 'with', 'from', 'have', 'they', 'their', 'there', 'these', 'those', 'into', 'about', 'would', 'should', 'could', 'because', 'between', 'being', 'been', 'were', 'will', 'than', 'then', 'them', 'also', 'explain', 'describe', 'identify']);
export const words = text => new Set(String(text || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter(word => word.length >= 4 && !COMMON.has(word)));

// The outline line that best covers a question and its answer (its index), or -1 when none is close: at least two of
// their words, and a third of the line's own. The question's words count double, as the answer's are often shared by
// the lines around it. bestLine takes each line's words, for matching many questions against one outline.
export function bestLine(lineWords, { question = '', answer = '' }) {
  const asked = words(question);
  const told = words(answer);
  let best = -1;
  let bestScore = 0;
  lineWords.forEach((own, index) => {
    const shared = own.filter(word => asked.has(word) || told.has(word));
    if (shared.length < 2 || shared.length / own.length < 1 / 3) return;
    const score = shared.reduce((sum, word) => sum + (asked.has(word) ? 2 : 1), 0) + shared.length / own.length;
    if (score > bestScore) { best = index; bestScore = score; }
  });
  return best;
}

export const lineForQuestion = (lines, pair) => bestLine(lines.map(line => [...words(line)]), pair);
