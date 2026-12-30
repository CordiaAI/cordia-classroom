// The Tutor's crisis word screen on the student's own device, for when the server's (POST /tutor/crisis-screen) can't be
// reached: no connection, a server error, or a limit. The server's answer always wins; this runs only when there is none.
//
// The words and phrases are the server's own. crisisWords.gen.mjs is written by scripts/crisis_words.py from
// backend/services/chat_titles.py (is_crisis) and backend/services/tutor_crisis.py (SOFT_OWNER), and is never edited by hand. The
// steps below are is_crisis's steps, in its order and with its names. tests/test_crisis_words_on_device.py fails when the
// generated file is stale, and when this file and the server disagree on any of several thousand messages.
import { WORDS } from './crisisWords.gen.mjs';

// Python's \w, \s and \b, which know every alphabet; JavaScript's know only English letters.
const W = '\\p{L}\\p{N}_';
const SPACE = '\\t\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
// Python's ignore-case also reads the Turkish dotless and dotted i as an i.
const anyI = source => source.replaceAll('i', '[i\u0131\u0130]');
const whole = (source, flags) => new RegExp(`(?<![${W}])(?:${anyI(source)})(?![${W}])`, flags);

const APOSTROPHES = new RegExp(WORDS.apostrophes, 'gu');
const DOUBLE_QUOTES = new RegExp(WORDS.doubleQuotes, 'gu');
const NONASCII = /[^\x00-\x7f]+/gu;
const INVISIBLE = /[\p{Cf}\p{Mn}\p{Me}\p{Cc}]/gu;
const BLANKS = new RegExp(`[${SPACE}]+`, 'gu');
const RUN = /([\p{L}\p{Nl}\p{No}])\1+/giu;
const CONTRACTION = whole("i'(ll|d)", 'giu');
const ABBREVIATION = whole('k+m+s+|k+y+s', 'giu');
const I_M = whole('(i) (m)', 'giu');
// crisis and soft are already in JavaScript's terms (scripts/crisis_words.py to_js): every alphabet, every i. soft is the
// owner's own soft phrases only: with no server there is no light check, and the server's wider tier only ever asks one.
const CRISIS = new RegExp(`(?<![${W}])(?:${WORDS.crisis})(?![${W}])`, 'giu');
const SOFT = new RegExp(`(?<![${W}'])(?:${WORDS.soft})(?![${W}'])`, 'iu');
const OPENERS = new RegExp(WORDS.openers, 'gu');
const SENTENCE_END = new RegExp(WORDS.sentenceEnd, 'gu');
const CLAUSE_END = new RegExp(WORDS.clauseEnd, 'u');
const TYPED_WORD = new RegExp(`[${W}']+`, 'gu');
const WORD = new RegExp(`[${W}]+`, 'gu');
const WORD_CHAR = new RegExp(`[${W}]`, 'u');
const FIRST = new Set(WORDS.first);
const ME = new Set(WORDS.me);
const THIRD = new Set(WORDS.third);
const DOUBLE_CLOSERS = new Set(WORDS.doubleClosers);
const SINGLE_CLOSERS = new Set(WORDS.singleClosers);
const CONTRACTION_TO = { ll: 'will', d: 'would' };

const length = text => [...text].length;
const squash = text => text.replace(RUN, '$1');
const isUpper = text => text === text.toUpperCase() && text !== text.toLowerCase();

function foldRun(run) {
  let folded = run.normalize('NFKC');
  if (length(folded) > 4 * length(run)) {
    folded = [...run].map(c => { const f = c.normalize('NFKC'); return length(f) <= 4 ? f : c; }).join('');
  }
  return folded.replace(INVISIBLE, '');
}

// Stage 1, on characters: every apostrophe and quote mark plain, then NFKC, then the invisible characters out.
function foldText(value) {
  const plain = text => text.replace(APOSTROPHES, "'").replace(DOUBLE_QUOTES, '"');
  return plain(plain(String(value || '')).replace(NONASCII, foldRun));
}

// Stage 2, on words: contractions, abbreviations, apostrophes and quotes out, blanks and repeated letters collapsed.
function finish(text) {
  return squash(text
    .replace(CONTRACTION, (found, end) => { const word = `i${CONTRACTION_TO[end.toLowerCase()]}`; return isUpper(found) ? word.toUpperCase() : word; })
    .replace(ABBREVIATION, found => (isUpper(found) ? 'KILL MYSELF' : 'kill myself'))
    .replaceAll("'", '').replaceAll('"', ' ')
    .replace(BLANKS, ' '))
    .replace(I_M, '$1$2');
}

// The quoted parts, found in one pass: a closing mark is looked up by position, so no text costs more than its length.
function quotedSpans(text) {
  const double = [];
  const single = [];
  for (let i = 0; i < text.length; i += 1) {
    if (DOUBLE_CLOSERS.has(text[i])) double.push(i);
    if (SINGLE_CLOSERS.has(text[i])) single.push(i);
  }
  const spans = [];
  let resume = 0;
  let d = 0;
  let s = 0;
  for (const opener of text.matchAll(OPENERS)) {
    const i = opener.index;
    if (i < resume) continue;
    let end;
    if (WORDS.doubleOpeners.includes(text[i])) {
      while (d < double.length && double[d] <= i) d += 1;
      if (d === double.length) continue;
      end = double[d] + 1;
    } else {
      if (i && WORD_CHAR.test(text[i - 1])) continue;
      while (s < single.length && single[s] <= i) s += 1;
      if (s === single.length) continue;
      end = single[s] + 1;
      if (end < text.length && WORD_CHAR.test(text[end])) continue;
    }
    spans.push([i, end]);
    resume = end;
  }
  return spans;
}

function isMe(word) {
  let plain = word.toLowerCase().replaceAll("'", '');
  if (word.includes("'") && (plain === 'ill' || plain === 'id')) plain = `i${CONTRACTION_TO[plain.slice(1)]}`;
  return ME.has(squash(plain));
}

const isPhrase = text => text.search(CRISIS) >= 0; // search, unlike test, leaves no position behind for the next text

// A quoted crisis phrase still counts when the rest of its sentence, outside the quotes, has a first-person word.
function quotedDistress(text, spans) {
  const crisis = spans.filter(([start, end]) => isPhrase(finish(text.slice(start, end))));
  if (!crisis.length) return false;
  const ends = [...text.matchAll(SENTENCE_END)].map(found => found.index);
  const me = [];
  let last = 0;
  for (const [start, end] of [...spans, [text.length, text.length]]) {
    for (const found of text.slice(last, start).matchAll(TYPED_WORD)) if (isMe(found[0])) me.push(last + found.index);
    last = end;
  }
  let before = 0; // sentence ends before this quote's start
  let after = 0; // the first sentence end at or after its end
  let word = 0; // the first first-person word at or after the sentence's start
  for (const [start, end] of crisis) {
    while (before < ends.length && ends[before] < start) before += 1;
    while (after < ends.length && ends[after] < end) after += 1;
    const from = before ? ends[before - 1] + 1 : 0;
    const to = after < ends.length ? ends[after] : text.length;
    while (word < me.length && me[word] < from) word += 1;
    if (word < me.length && me[word] < to) return true;
  }
  return false;
}

// is_crisis: first-person distress. Said of someone else, or quoted from a text with no first-person word around it, it is a
// study topic.
export function isCrisisText(value) {
  let text = foldText(value);
  const spans = quotedSpans(text);
  if (quotedDistress(text, spans)) return true;
  const parts = [];
  let last = 0;
  for (const [start, end] of spans) { parts.push(text.slice(last, start)); last = end; }
  parts.push(text.slice(last));
  text = finish(parts.join(' '));
  for (const found of text.matchAll(CRISIS)) {
    const clause = text.slice(Math.max(0, found.index - WORDS.lookback), found.index).split(CLAUSE_END).at(-1);
    const words = clause.match(WORD) || [];
    const tail = words.slice(-4);
    if (tail.some(word => FIRST.has(word.toLowerCase()))) return true;
    const named = words.length > 1 && /^\p{Lu}/u.test(tail.at(-1)) && tail.at(-1) !== 'I' && clause !== clause.toUpperCase();
    if (tail.length && (tail.slice(-2).some(word => THIRD.has(word.toLowerCase())) || named)) continue;
    return true;
  }
  return false;
}

// tutor_crisis.soft_hit: words that may or may not be a crisis. The server asks a light model about them, and when that check
// can't be made it treats them as a crisis; here it never can be.
export const hasSoftSignal = value => SOFT.test(String(value || ''));

// The screen for one message and the pasted text sent with it (word screen only, as on the server). `light`: the soft
// phrases count too, for the messages the server gives its full screen.
export function screenOnDevice(text, pasted = [], { light = false } = {}) {
  try {
    return isCrisisText(text) || (light && hasSoftSignal(text)) || (pasted || []).some(isCrisisText);
  } catch {
    return false; // the caller still says where to call
  }
}
