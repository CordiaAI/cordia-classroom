// What the student is looking at, for a question like "what is this asking?" (sent with a Tutor message as `screen`,
// backend schemas.OnScreen). The page is one of a fixed list the server also knows; the question is the one showing in a
// quiz, Learn, Practice or a flashcard round, from the student's own set. Nothing else on the page is ever read or sent.
const PAGES = {
  '/home': 'home', '/dashboard': 'home', '/library': 'library', '/calendar': 'calendar', '/week': 'week', '/progress': 'progress',
  '/settings': 'settings', '/guide/[id]': 'guide', '/folder/[id]': 'class', '/lecture/[id]': 'lecture',
  '/learn/[guideId]': 'learn', '/quiz/[guideId]': 'quiz', '/practice': 'practice', '/practice/[guideId]': 'practice',
  '/flashcards/study': 'flashcards',
};
export const MAX_ITEM = 1500; // backend schemas.OnScreen

let item = null;

// A cut can split a two-part character (an emoji, 𝑥); half of one is not valid text, so it goes.
const whole = text => text.replace(/[\uD800-\uDBFF]$/, '');

// lib/useOnScreen.js sets it. The clean-up it returns clears only its own, so a page change can't clear the next page's.
export function showing(next) {
  item = next;
  return () => { if (item === next) item = null; };
}

// answered: they have already answered it (or turned the card), so its answer is theirs to ask about.
export function screenFields(pathname) {
  const page = PAGES[pathname];
  if (!page) return {};
  const question = whole(String(item?.question || '').trim().slice(0, MAX_ITEM));
  return { screen: { page, ...(question ? { question, answered: Boolean(item.answered) } : {}) } };
}
