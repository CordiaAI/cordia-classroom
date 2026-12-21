// The two card numbers the app shows, each with one definition and one function.
//
// Cards due: a card whose spaced-review day has come (lib/spacedReview.mjs isDue: a card never
// reviewed is due too, so it appears in Study now). Home's "Review flashcards (N due)", Library's
// per-set counts and the Knowledge map's "Due now" all add up the same per-guide count
// (dueCount in lib/studyQueue.mjs), so they cannot disagree.
//
// Cards reviewed: cards answered in a flashcard round, from the server's study log (the days of
// /stats/activity, one entry per day with its `cards`). Progress's "Cards reviewed" tile and the
// semester recap both add up the same days; they differ only in how far back they look.
import { dueCount } from './studyQueue.mjs';

// guides: full guides or list summaries (flashcard_count plus flashcard_progress).
export function cardsDueTotal(guides) {
  return (guides || []).reduce((sum, guide) => sum + (Number(guide?.flashcard_count) > 0 || Array.isArray(guide?.flashcards) ? dueCount(guide) : 0), 0);
}

// days: [{ date: 'YYYY-MM-DD', cards }]; from: first day to count ('' for all of them).
export function cardsReviewed(days, from = '') {
  return (days || []).filter(day => !from || String(day?.date || '') >= from).reduce((sum, day) => sum + (Number(day?.cards) > 0 ? Number(day.cards) : 0), 0);
}
