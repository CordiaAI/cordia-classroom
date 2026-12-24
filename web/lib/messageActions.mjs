import { parseTutorAnswer } from './tutorFormat.mjs';

// What a Tutor answer can become (components/MessageActions.js): judged from how much the answer holds and how it is
// built, never from which words it uses. An answer with too little in it to make a set from offers none of the sets;
// a one-line answer offers nothing.

const words = text => (String(text || '').match(/\S+/g) || []).length;

// The answer's shape: its words and the parts it is built from (points, list items, table rows, steps, code).
export function answerShape(text) {
  const prose = String(text || '').replace(/```mermaid\s*\n[\s\S]*?```/g, ' ');
  const blocks = parseTutorAnswer(prose);
  const count = type => blocks.filter(block => block.type === type).length;
  const rows = blocks.filter(block => block.type === 'table').reduce((sum, block) => sum + block.rows.length, 0);
  const items = count('bullet') + count('numbered') + rows;
  const steps = count('step');
  const paragraphs = count('paragraph');
  const code = count('code');
  // Bold terms mark the answer's main points (the Tutor's format: bold main points).
  const terms = (prose.match(/\*\*[^*\n]{2,80}\*\*/g) || []).length;
  // Worked material: steps with the work beneath, code, or a line of working (numbers and an operator together).
  const worked = steps >= 2 || code > 0 || /\d\s*[=×÷*/+−-]\s*\d/.test(prose);
  return { words: words(prose), items, steps, paragraphs, code, terms, worked, parts: items + steps + paragraphs + code };
}

// Sets first (the chips in the answer's row, the quick ones before the long guide), then the two follow-ups the latest
// answer suggests under its row.
export const MAKE_ITEMS = [
  { kind: 'flashcards', label: 'Flashcards' },
  { kind: 'quiz', label: 'Quiz' },
  { kind: 'practice', label: 'Practice' },
  { kind: 'guide', label: 'Guide' },
  { kind: 'deeper', label: 'Go deeper on this' },
  { kind: 'simpler', label: 'Explain it more simply' },
];
export const FOLLOW_UPS = ['deeper', 'simpler'];

// What this answer can support, in MAKE_ITEMS order. A set (guide, cards, quiz, practice) is built from the
// answer's own text, so it needs enough of it: separate points to turn into cards and questions.
export function makeOptions(text) {
  const shape = answerShape(text);
  const points = Math.max(shape.items + shape.steps, shape.terms, shape.paragraphs);
  const allowed = {
    guide: shape.words >= 150 && shape.parts >= 3,
    flashcards: shape.words >= 80 && points >= 3,
    quiz: shape.words >= 120 && points >= 3,
    practice: shape.words >= 60 && shape.worked,
    deeper: shape.words >= 25,
    simpler: shape.words >= 60,
  };
  return MAKE_ITEMS.filter(item => allowed[item.kind]);
}

// The follow-ups the Tutor is asked in the chat, as the student's own message.
export function followUp(kind, quote = '') {
  if (kind === 'deeper') return 'Go deeper on that: explain the reasoning behind it and the details that matter most.';
  if (kind === 'simpler') return 'Explain that more simply, in plain words, with an everyday example.';
  if (kind === 'explain') return `Explain this: “${String(quote).trim().slice(0, 600)}”`;
  return '';
}

// Where a made set opens: its tool in the chat's pane (lib/toolPane.mjs), or its page.
export const MADE_TOOL = { guide: 'outline', flashcards: 'flashcards', quiz: 'quiz', practice: 'practice' };
export function madeHref(kind, guideId) {
  const id = encodeURIComponent(guideId);
  if (kind === 'flashcards') return `/flashcards/study?guideId=${id}`;
  if (kind === 'quiz') return `/quiz/${id}`;
  if (kind === 'practice') return `/practice/${id}`;
  return `/guide/${id}`;
}
export const MADE_LABEL = { guide: 'Open guide', flashcards: 'Open flashcards', quiz: 'Start quiz', practice: 'Start practice' };
export const MAKING_LABEL = { guide: 'Making a guide', flashcards: 'Making flashcards', quiz: 'Making a quiz', practice: 'Making practice' };

// The answer as clean text to copy: the markdown the Tutor wrote, with diagram code left out and blank runs closed up.
export function copyText(text) {
  return String(text || '')
    .replace(/```mermaid\s*\n[\s\S]*?```/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// A selection long enough to make cards from: a few sentences, not a word or a phrase.
export const SELECTION_CARDS_MIN_WORDS = 25;
export function selectionCanMakeCards(text) {
  return words(text) >= SELECTION_CARDS_MIN_WORDS;
}
