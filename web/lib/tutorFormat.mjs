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

// "**bold** rest" -> [{ text: 'bold', bold: true }, { text: ' rest', bold: false }]
export function inlineParts(text) {
  return String(text || '').split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map(part => {
    const bold = part.match(/^\*\*([^*]+)\*\*$/);
    return bold ? { text: bold[1], bold: true } : { text: part.replace(/`/g, ''), bold: false };
  });
}

// A list item that starts with "> " ("- > text", "1. > text") is a quote inside a list: it shows as a note, like a
// top-level quote, and never prints the ">". A ">" later in the text ("x > 5", "->") is content and stays.
const QUOTE_IN_LIST = /^>\s+(.*)$/;
const stripQuote = value => value.replace(/^>\s+/, '');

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
      step = { type: 'step', number: numbered[1], title: stripQuote(numbered[2]), children: [] };
      blocks.push(step);
    } else if (line.startsWith('>')) {
      target.push({ type: 'note', text: line.replace(/^>\s?/, '') });
    } else if (bullet) {
      const quoted = bullet[1].match(QUOTE_IN_LIST);
      target.push(quoted ? { type: 'note', text: quoted[1] } : { type: 'bullet', text: bullet[1] });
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

// The supportive reply to a crisis message (backend services/tutor_crisis; saved on the message as `crisis: true`) shows
// no scope label ("Based on ..."), no source, guide link, tool card, visual, study plan or evidence: only its words.
// This is true for a saved message when the chat is reopened too, since the flag is stored with the message.
export function isCrisisReply(message) {
  return Boolean(message) && message.crisis === true;
}
// The material label under a reply: the message's source, or null when there is none or the reply is a crisis reply.
export function scopeLabel(message) {
  if (!message || isCrisisReply(message)) return null;
  return message.source && typeof message.source === 'object' ? message.source : null;
}
