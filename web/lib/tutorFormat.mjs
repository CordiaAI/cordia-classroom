// Turns a Tutor answer into display blocks: bold main points, numbered steps with the work beneath, plain-language
// notes, headings, tables, rules, bullets, checklists and nested lists, code, links, and real math symbols. Same rules as the extension side panel
// (extension/tutor-chat.js; tests/tutor-format-extension.test.cjs checks they agree). FB2-5: safe markdown. The
// result is plain data (text, flags, a checked href) that the renderers turn into elements and text nodes; model text
// is never treated as HTML, raw HTML shows as typed, and images are never loaded (![alt](url) stays as text). Links:
// http, https and mailto only (anything else stays as typed), opened in a new tab with rel="noopener noreferrer",
// with the host shown when the label names a different host (or none). Not markdown: 2*3*4, snake_case, a lone *;
// an unclosed marker stays as typed. Every pattern is bounded, so hostile input (markers nested thousands deep)
// costs time in line with its length.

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

const CODE_SPAN = /`([^`\n]{1,500})`/g;
// [label](url), not ![alt](url) (no images). The url has no spaces or brackets; the label no brackets.
const LINK = /(?<!!)\[([^[\]\n]{1,300})\]\(([^()\s]{1,2000})\)/g;
const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const NEST = 2; // emphasis inside bold or italic, two levels at most

// Math outside inline code only: code is shown exactly as written.
function mathOutsideCode(line) {
  let out = '';
  let at = 0;
  for (const match of line.matchAll(CODE_SPAN)) {
    out += readableMath(line.slice(at, match.index)) + match[0];
    at = match.index + match[0].length;
  }
  return out + readableMath(line.slice(at));
}

// The url, normalised, when it is http, https or mailto; null for anything else (javascript:, data:, a relative path).
export function safeHref(url) {
  let parsed;
  try { parsed = new URL(String(url || '')); } catch { return null; }
  return LINK_SCHEMES.has(parsed.protocol) ? parsed.href : null;
}

// What to show after a link's label: the host (or a mailto's address) when the label doesn't name it; '' when it does.
export function linkHost(label, href) {
  const url = new URL(href);
  const named = String(label || '').trim().toLowerCase();
  if (url.protocol === 'mailto:') {
    let address = url.pathname;
    try { address = decodeURIComponent(address); } catch { /* shown as written */ }
    // A query (cc, bcc, subject, body) or a second address is carried into the draft: the label can't hide it, so the note is
    // always the WHOLE target as written, even when the label is the first address (review 10, B-L1).
    if (url.search || /[,;]/.test(address)) return `${address}${url.search}`;
    return named === address.toLowerCase() || named === `mailto:${address.toLowerCase()}` ? '' : address;
  }
  const host = url.hostname.replace(/^www\./, '');
  const labelHost = named.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '').split(/[/?#:\s]/)[0];
  return labelHost === host ? '' : host;
}

// Inline emphasis: ***bold italic***, **bold**, *italic* and _italic_. An italic asterisk or underscore must hug its words
// (no space just inside) and sit outside a word, so a lone "*", multiplication ("2 * 3 * 4", "a*b*c") and snake_case
// stay as typed (TU2 final round: "*Pierrot lunaire*" showed raw). Bold may hold italic (and the reverse), NEST deep.
const INLINE = new RegExp([
  String.raw`\*\*\*(?=\S)([^*\n]{1,500}?)(?<=\S)\*\*\*`,
  String.raw`\*\*(?=[^\s*])([^\n]{1,500}?)(?<=[^\s*])\*\*`,
  String.raw`(?<![\w*])\*(?=[^\s*])([^*\n]{1,500}?)(?<=[^\s*])\*(?![\w*])`,
  String.raw`(?<![\w_])_(?=[^\s_])([^_\n]{1,500}?)(?<=[^\s_])_(?![\w_])`,
  String.raw`(?<!~)~~(?=[^\s~])([^~\n]{1,500}?)(?<=[^\s~])~~(?!~)`,
].join('|'), 'g');

function emphasis(source, parts, bold, italic, depth, strike = false) {
  const plain = value => { if (value) parts.push({ text: value, bold, italic, ...(strike ? { strike } : {}) }); };
  if (depth > NEST) { plain(source); return; }
  let at = 0;
  for (const match of source.matchAll(INLINE)) {
    plain(source.slice(at, match.index));
    const [, both, strong, star, under, struck] = match;
    if (both !== undefined) emphasis(both, parts, true, true, depth + 1, strike);
    else if (strong !== undefined) emphasis(strong, parts, true, italic, depth + 1, strike);
    else if (struck !== undefined) emphasis(struck, parts, bold, italic, depth + 1, true);
    else emphasis(star ?? under, parts, bold, true, depth + 1, strike);
    at = match.index + match[0].length;
  }
  plain(source.slice(at));
}

function links(source, parts) {
  let at = 0;
  for (const match of source.matchAll(LINK)) {
    const href = safeHref(match[2]);
    if (!href) continue; // not a link we open: it stays as typed, inside the text around it
    emphasis(source.slice(at, match.index), parts, false, false, 0);
    const host = linkHost(match[1], href);
    parts.push({ text: match[1], bold: false, italic: false, href, ...(host ? { host } : {}) });
    at = match.index + match[0].length;
  }
  emphasis(source.slice(at), parts, false, false, 0);
}

// "**bold** and *italic* rest" -> [{ text: 'bold', bold: true, italic: false }, { text: ' and ', ... }, { text: 'italic',
// bold: false, italic: true }, { text: ' rest', ... }]. Inline code is { text, code: true, ... } and is never parsed
// further; a link is { text: label, href, host? }. Neighbouring plain pieces with the same style are joined.
export function inlineParts(text) {
  const source = String(text || '');
  const parts = [];
  let at = 0;
  for (const match of source.matchAll(CODE_SPAN)) {
    links(source.slice(at, match.index), parts);
    parts.push({ text: match[1], bold: false, italic: false, code: true });
    at = match.index + match[0].length;
  }
  links(source.slice(at), parts);
  return parts.reduce((joined, part) => {
    const last = joined[joined.length - 1];
    const simple = value => value && !value.code && !value.href;
    if (simple(last) && simple(part) && last.bold === part.bold && last.italic === part.italic && last.strike === part.strike) last.text += part.text;
    else joined.push({ ...part });
    return joined;
  }, []);
}

const FENCE_OPEN = /^\s*```([\w+#.-]{0,30})\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const INDENTED = 2; // spaces (a tab counts 4) that make a list line a nested one

function indentOf(raw) {
  const lead = raw.match(/^[ \t]*/)[0];
  return lead.replace(/\t/g, '    ').length;
}

// A list item that starts with "> " ("- > text", "1. > text") is a quote inside a list: it shows as a note, like a
// top-level quote, and never prints the ">". A ">" later in the text ("x > 5", "->") is content and stays.
const QUOTE_IN_LIST = /^>\s+(.*)$/;
const stripQuote = value => value.replace(/^>\s+/, '');

// Headings ("## Title"), a rule ("---" or "***"; a line of underscores is a blank to fill in and stays) and checklist items.
const HEADING = /^(#{1,6})\s+(\S.*)$/;
const RULE = /^(?:-\s*){3,}$|^(?:\*\s*){3,}$/;
const TASK = /^\[([ xX])\]\s+(\S.*)$/;
const MAX_DEPTH = 3;
const MAX_COLUMNS = 12;

// One table row's cells: split at each | that isn't escaped (\|) or inside `code`; the outer pipes are optional.
function tableCells(raw) {
  const row = raw.trim();
  const cells = [''];
  let code = false;
  for (let at = 0; at < row.length; at += 1) {
    const char = row[at];
    if (char === '\\' && row[at + 1] === '|') { cells[cells.length - 1] += '|'; at += 1; continue; }
    if (char === '`') code = !code && row.indexOf('`', at + 1) !== -1;
    if (char === '|' && !code) cells.push('');
    else cells[cells.length - 1] += char;
  }
  if (cells.length > 1 && !cells[0].trim()) cells.shift();
  if (cells.length > 1 && !cells[cells.length - 1].trim()) cells.pop();
  return cells.map(cell => cell.trim());
}

// A table starting at this line, { block, last } (last: its final line), or null: a header row, a row of dashes with as many
// cells, then every following line with a | in it. A short row is filled, and a long one keeps the rest in its last cell.
function tableAt(lines, index) {
  const head = lines[index];
  const under = lines[index + 1];
  if (!head.includes('|') || !under?.includes('-') || !under.includes('|')) return null;
  const marks = tableCells(under);
  const header = tableCells(head);
  if (header.length !== marks.length || header.length > MAX_COLUMNS || !marks.every(mark => /^:?-+:?$/.test(mark))) return null;
  const align = marks.map(mark => (mark.endsWith(':') ? (mark.startsWith(':') ? 'center' : 'right') : 'left'));
  const rows = [];
  let last = index + 1;
  const outer = head.trim().startsWith('|'); // then its rows start with one too: "The value |x| is 3" is a new paragraph
  while (lines[last + 1]?.includes('|') && (!outer || lines[last + 1].trim().startsWith('|'))) {
    last += 1;
    const cells = tableCells(lines[last]);
    if (cells.length > header.length) cells.push(cells.splice(header.length - 1).join(' | ')); // nothing written is dropped
    rows.push(header.map((_, column) => mathOutsideCode(cells[column] || '')));
  }
  return { block: { type: 'table', align, header: header.map(mathOutsideCode), rows }, last };
}

// Blocks: { type: 'paragraph' | 'note', text }, { type: 'heading', level: 1 | 2, text }, { type: 'rule' },
// { type: 'table', align, header, rows }, { type: 'bullet', text, depth?, done? } (done: a checklist item) and
// { type: 'numbered', number, text, depth } (depth 1-3: nested), { type: 'code', lang, text } (a fenced block, exactly as written), and
// { type: 'step', number, title, children: [{ type: 'work' | 'bullet' | 'numbered' | 'note' | 'code' | 'table', ... }] }.
// A fence with no closing line stays as typed.
export function parseTutorAnswer(text) {
  const lines = String(text || '').split('\n');
  let lastClose = -1;
  lines.forEach((raw, index) => { if (FENCE_CLOSE.test(raw)) lastClose = index; });
  const blocks = [];
  let step = null;
  let fence = null;
  let tableEnd = -1;
  let indents = []; // how far in each open level of nested items sits
  lines.forEach((raw, index) => {
    if (index <= tableEnd) return;
    if (fence) {
      if (FENCE_CLOSE.test(raw)) {
        (step ? step.children : blocks).push({ type: 'code', lang: fence.lang, text: fence.lines.join('\n') });
        fence = null;
      } else {
        fence.lines.push(raw);
      }
      return;
    }
    const open = raw.match(FENCE_OPEN);
    if (open && lastClose > index) { fence = { lang: open[1], lines: [] }; return; }
    const table = tableAt(lines, index);
    if (table) {
      (step ? step.children : blocks).push(table.block);
      tableEnd = table.last;
      return;
    }
    const line = mathOutsideCode(raw.trim());
    if (!line) { step = null; return; }
    const heading = line.match(HEADING);
    if (heading) {
      step = null;
      blocks.push({ type: 'heading', level: heading[1].length <= 2 ? 1 : 2, text: heading[2].replace(/\s#+$/, '') });
      return;
    }
    if (RULE.test(line)) { step = null; blocks.push({ type: 'rule' }); return; }
    const indent = indentOf(raw);
    const nested = indent >= INDENTED;
    const numbered = line.match(/^(\d{1,4})[.)]\s+(.*)$/);
    const bullet = line.match(/^[-•*+]\s+(.*)$/);
    const target = step ? step.children : blocks;
    if (!nested) indents = [];
    else if (numbered || bullet) indents = [...indents.filter(open => open < indent), indent];
    const depth = Math.min(indents.length, MAX_DEPTH);
    if (numbered && !nested) {
      step = { type: 'step', number: numbered[1], title: stripQuote(numbered[2]), children: [] };
      blocks.push(step);
    } else if (numbered) {
      target.push({ type: 'numbered', number: numbered[1], text: stripQuote(numbered[2]), depth });
    } else if (line.startsWith('>')) {
      target.push({ type: 'note', text: line.replace(/^>\s?/, '') });
    } else if (bullet) {
      const quoted = bullet[1].match(QUOTE_IN_LIST);
      const task = bullet[1].match(TASK);
      target.push(quoted ? { type: 'note', text: quoted[1] }
        : { type: 'bullet', text: task ? task[2] : bullet[1], ...(nested ? { depth } : {}), ...(task ? { done: task[1] !== ' ' } : {}) });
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

// Which chip a Tutor reply shows: 'material' for "Based on <material>" (the server sends that source only when the answer
// used it); 'general' for "General knowledge, not your study material", on a general answer only when the claims check
// ran and found a factual claim, or when it did not run or failed (the safe default, TU2 round 15); null for small talk, a
// question about the Tutor, a general answer the check found no claim in, and while the check is running (message.checking).
export function sourceChip(message) {
  if (!message || isCrisisReply(message)) return null; // a crisis reply shows only its words (L1b/MD1 crisis rule)
  const source = message.source;
  if (!source) return null;
  if (source.type === 'general') {
    if (message.checking) return null;
    return Array.isArray(message.unchecked) ? (uncheckedLine(message.unchecked) ? 'general' : null) : 'general';
  }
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
  };
}

// The supportive reply to a crisis message (backend services/tutor_crisis; saved on the message as `crisis: true`) shows
// no scope label ("Based on ..."), no source, guide link, tool card, visual, study plan or evidence: only its words.
// This is true for a saved message when the chat is reopened too, since the flag is stored with the message.
export function isCrisisReply(message) {
  return Boolean(message) && message.crisis === true;
}
// The reply cut into its words and its numbers: "Please call or text 988 ... call 911" becomes links that call 988, text 988
// and call 911. The parts joined are always the reply itself, unchanged.
const CRISIS_NUMBERS = /\b(call)(?= or text 988\b)|\b(text 988)\b|\b(call 911)\b/gi;
export function crisisParts(text) {
  const words = String(text || '');
  const parts = [];
  let at = 0;
  for (const match of words.matchAll(CRISIS_NUMBERS)) {
    if (match.index > at) parts.push({ text: words.slice(at, match.index) });
    parts.push({ text: match[0], ...(match[1] ? { href: 'tel:988', label: 'Call 988' } : match[2] ? { href: 'sms:988', label: 'Text 988' } : { href: 'tel:911', label: 'Call 911' }) });
    at = match.index + match[0].length;
  }
  if (at < words.length) parts.push({ text: words.slice(at) });
  return parts;
}

// The material label under a reply: the message's source, or null when there is none or the reply is a crisis reply.
export function scopeLabel(message) {
  if (!message || isCrisisReply(message)) return null;
  return message.source && typeof message.source === 'object' ? message.source : null;
}
