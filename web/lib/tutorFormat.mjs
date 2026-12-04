// Turns a Tutor answer into display blocks: bold main points, numbered steps with the
// work beneath, plain-language notes, bullets, and real math symbols. Same rules as the
// extension side panel (extension/tutor-chat.js). Model text is never treated as HTML.

const LATEX = [
  [/\\\(|\\\)|\\\[|\\\]|\$\$?/g, ''], [/\\equiv/g, '≡'], [/\\times/g, '×'], [/\\cdot/g, '·'], [/\\div/g, '÷'],
  [/\\pmod\{([^}]*)\}/g, '(mod $1)'], [/\\(?:bmod|mod)\b/g, 'mod'], [/\\leq?\b/g, '≤'], [/\\geq?\b/g, '≥'],
  [/\\neq?\b/g, '≠'], [/\\approx/g, '≈'], [/\\pi/g, 'π'], [/\\infty/g, '∞'], [/\\(?:rightarrow|to)\b/g, '→'],
  [/\\Rightarrow/g, '⇒'], [/\\pm/g, '±'], [/\\sqrt\{([^}]*)\}/g, '√($1)'], [/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)'],
  [/\^\{?-1\}?/g, '⁻¹'], [/\^\{?2\}?/g, '²'], [/\^\{?3\}?/g, '³'], [/\\(?:text|mathrm|mathbf)\{([^}]*)\}/g, '$1'],
  [/\\([a-zA-Z]+)/g, '$1'],
];

// Any math the model still writes as LaTeX becomes real symbols.
export function readableMath(text) {
  return LATEX.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), String(text || ''));
}

// Inline emphasis: ***bold italic***, **bold**, *italic* and _italic_. An italic asterisk or underscore must hug its words
// (no space just inside) and sit outside a word, so a lone "*", multiplication ("2 * 3 * 4", "a*b*c") and snake_case
// stay as typed (TU2 final round: "*Pierrot lunaire*" showed raw).
const INLINE = new RegExp([
  String.raw`\*\*\*(?=\S)([^*]+?)(?<=\S)\*\*\*`,
  String.raw`\*\*([^*]+)\*\*`,
  String.raw`(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*(?![\w*])`,
  String.raw`(?<![\w_])_(?=[^\s_])([^_\n]+?)(?<=[^\s_])_(?![\w_])`,
].join('|'), 'g');

// "**bold** and *italic* rest" -> [{ text: 'bold', bold: true, italic: false }, { text: ' and ', ... }, { text: 'italic',
// bold: false, italic: true }, { text: ' rest', ... }]
export function inlineParts(text) {
  const source = String(text || '');
  const parts = [];
  const plain = value => { if (value) parts.push({ text: value.replace(/`/g, ''), bold: false, italic: false }); };
  let at = 0;
  for (const match of source.matchAll(INLINE)) {
    plain(source.slice(at, match.index));
    const [, both, bold, star, under] = match;
    if (both !== undefined) parts.push({ text: both, bold: true, italic: true });
    else if (bold !== undefined) parts.push({ text: bold, bold: true, italic: false });
    else parts.push({ text: (star ?? under).replace(/`/g, ''), bold: false, italic: true });
    at = match.index + match[0].length;
  }
  plain(source.slice(at));
  return parts;
}

// Blocks: { type: 'paragraph' | 'bullet' | 'note', text } and
// { type: 'step', number, title, children: [{ type: 'work' | 'bullet' | 'note', text }] }.
export function parseTutorAnswer(text) {
  const blocks = [];
  let step = null;
  readableMath(text).split('\n').forEach(raw => {
    const line = raw.trim();
    if (!line) { step = null; return; }
    const numbered = line.match(/^(\d+)[.)]\s+(.*)$/);
    const bullet = line.match(/^[-•*]\s+(.*)$/);
    const target = step ? step.children : blocks;
    if (numbered) {
      step = { type: 'step', number: numbered[1], title: numbered[2], children: [] };
      blocks.push(step);
    } else if (line.startsWith('>')) {
      target.push({ type: 'note', text: line.replace(/^>\s?/, '') });
    } else if (bullet) {
      target.push({ type: 'bullet', text: bullet[1] });
    } else {
      target.push({ type: step ? 'work' : 'paragraph', text: line });
    }
  });
  return blocks;
}

// The "unchecked" line under a general answer (no material selected): the specific claims a light model call
// found that the student's material doesn't support (POST /tutor/check-claims, backend services/llm.py
// check_unsupported_claims). Shown only when there are any; null otherwise. Same words for every subject.
export const MAX_SHOWN_CLAIMS = 8;

// Which chip a Tutor reply shows (TU2 final round): 'material' for "Based on <material>" (the server sends that source
// only when the answer used it), 'general' for the general-knowledge chip only once F6b's claims check has found a
// claim to flag, and null otherwise (small talk, a question about the Tutor, or a general answer with nothing flagged).
export function sourceChip(message) {
  const source = message?.source;
  if (!source) return null;
  if (source.type === 'general') return uncheckedLine(message.unchecked) ? 'general' : null;
  return 'material';
}
export function uncheckedLine(claims) {
  const shown = (Array.isArray(claims) ? claims : [])
    .filter(claim => typeof claim === 'string' && claim.trim())
    .map(claim => claim.trim().slice(0, 120))
    .slice(0, MAX_SHOWN_CLAIMS);
  if (!shown.length) return null;
  return {
    lead: 'Unchecked:',
    claims: shown,
    offer: shown.length === 1 ? 'Pick a guide or attach your notes and I’ll check it.' : 'Pick a guide or attach your notes and I’ll check them.',
  };
}
