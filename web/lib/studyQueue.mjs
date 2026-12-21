// What a student has learned lives in four places; this file reads all of them so Study now (and
// Daily review) shows one picture:
//   - flashcard_progress.schedule (lib/spacedReview.mjs): each flashcard's spaced-review box and
//     due day. The source of truth for flashcards.
//   - flashcard_progress.learn (lib/learnEngine.mjs, PATCH /guides/{id}/learn-progress): Learn's
//     level per idea (New, Learning, Familiar, Mastered; Mastered fades after FADE_DAYS). The
//     source of truth for Learn. Ideas are the guide's quiz_questions, by index.
//   - Retain misses (retain_misses on the server, lib/retainMisses.mjs): questions missed in Quiz
//     or Learn rounds, kept until answered right.
//   - quiz_attempts (server): scores only; nothing here reads it.
// Flashcards and Learn's ideas both come from the guide's Q&A pairs, so the same question can be
// due in more than one place. The queue holds it once, and an answer is saved to every place it
// came from (session.js), so no record says something the others contradict.
// Pure: the web app (lib/studyQueue.js) and the MCP server (get_due_cards) both order Study now here.
import { questionKey } from './retainMisses.mjs';
import { dueIndices } from './spacedReview.mjs';
import { FAMILIAR, LEARNING, answer, askCard, dayKey, isFading, restoreLevels, saveableLevels } from './learnEngine.mjs';
import { conceptAnswer } from './retainEngine.mjs';

// A card is due when it is new, or its spaced-review day has come (lib/spacedReview.mjs). `today`
// is the student's local day (the server passes the one in their time zone).
export function dueCards(guide, today = dayKey()) {
  const cards = Array.isArray(guide?.flashcards) ? guide.flashcards : [];
  const due = new Set(dueIndices(guide?.flashcard_progress, cards.length, today, cards));
  return cards.map((card, index) => ({ ...card, index })).filter(card => due.has(card.index));
}

// Works on a full guide or a list summary (flashcard_count, flashcard_progress and card_ids: the
// cards' idea ids in order, '' for none), aligned to the cards the same way dueCards is.
export function dueCount(guide) {
  if (Array.isArray(guide?.flashcards)) return dueCards(guide).length;
  const ids = Array.isArray(guide?.card_ids) ? guide.card_ids : null;
  const count = Number(guide?.flashcard_count) || 0;
  return dueIndices(guide?.flashcard_progress, count, dayKey(), ids ? ids.map(id => ({ idea_id: id })) : null).length;
}

// Open practice problems: saved sets with problems not yet answered right.
export function openProblems(practice) {
  const problems = Array.isArray(practice?.problems) ? practice.problems : [];
  const evaluations = practice?.progress?.evaluations || {};
  return problems.filter((_, index) => evaluations[index]?.status !== 'correct').length;
}

const SESSION_CARD_LIMIT = 30;
// The home's "Review flashcards (688 due)" starts a round of this many cards, not all 688.
export const DUE_REVIEW_CARDS = 50;
const MOST_CARDS = 100;

// How many flashcards a round takes, from ?cards= in the address bar: a whole number from 1 to 100,
// else the usual 30.
export function cardLimit(value) {
  const count = /^\d{1,4}$/.test(String(value ?? '').trim()) ? Number(value) : 0;
  return count >= 1 ? Math.min(count, MOST_CARDS) : SESSION_CARD_LIMIT;
}

// Learn ideas worth a look today: still being learned (Learning, Familiar) or Mastered and fading.
export function learnIdeas(guide, today = dayKey()) {
  const questions = Array.isArray(guide?.quiz_questions) ? guide.quiz_questions : [];
  const saved = guide?.flashcard_progress?.learn?.levels;
  if (!questions.length || !saved) return [];
  const levels = restoreLevels(questions, saved);
  return questions
    .map((question, concept) => ({ question, concept, entry: levels[concept] }))
    .filter(({ question, entry }) => conceptAnswer(question) && (entry.l === LEARNING || entry.l === FAMILIAR || isFading(entry, today)))
    .map(({ question, concept, entry }) => ({ concept, front: question.question, back: conceptAnswer(question), level: entry.l }));
}

// Several lists dealt in turn, one item from each, so no one list fills the round.
function dealt(lists) {
  const out = [];
  const longest = Math.max(0, ...lists.map(list => list.length));
  for (let at = 0; at < longest; at += 1) for (const list of lists) if (at < list.length) out.push(list[at]);
  return out;
}

// The round from what's loaded: misses the student was sure of, due flashcards, Learn ideas, then
// other misses. A question found in more than one place is one item carrying each source:
// index (flashcard), concept (Learn idea), miss (Retain miss). interleave (a folder or classroom
// round) deals cards and ideas one guide at a time, so the card cap takes from every guide. cards is
// that cap (30 unless a round asks for more: the home's due-flashcards button asks for 50).
export function buildStudyQueue(guides, stored = {}, { guideId = '', today = dayKey(), interleave = false, cards: cardCap = SESSION_CARD_LIMIT } = {}) {
  const cardLists = [];
  const learnLists = [];
  for (const guide of guides) {
    const cards = [];
    const learn = [];
    cardLists.push(cards);
    learnLists.push(learn);
    // Study now on a guide with nothing due still runs a full round of its cards.
    const due = dueCards(guide, today);
    const pool = guideId && !due.length ? (guide.flashcards || []).map((card, index) => ({ ...card, index })) : due;
    for (const card of pool) {
      cards.push({ kind: 'card', guideId: guide.id, guideTitle: guide.title, index: card.index, front: card.front, back: card.back, image: card.image, front_image: card.front_image, image_dark: card.image_dark, front_image_dark: card.front_image_dark });
    }
    for (const idea of learnIdeas(guide, today)) {
      learn.push({ kind: 'learn', guideId: guide.id, guideTitle: guide.title, concept: idea.concept, front: idea.front, back: idea.back });
    }
  }
  const cards = interleave ? dealt(cardLists) : cardLists.flat();
  const learn = interleave ? dealt(learnLists) : learnLists.flat();
  const misses = [];
  for (const [id, items] of Object.entries(stored || {})) {
    const guide = guides.find(item => item.id === id);
    if (!guide || !Array.isArray(items)) continue;
    items.forEach(item => misses.push({ kind: 'miss', guideId: id, guideTitle: guide.title, front: item.question, back: item.answer, miss: true, sure: Boolean(item.sure) }));
  }
  const ordered = [
    ...misses.filter(item => item.sure),
    ...cards.slice(0, cardCap),
    ...learn.slice(0, SESSION_CARD_LIMIT),
    ...misses.filter(item => !item.sure),
  ];
  const byKey = new Map();
  const items = [];
  for (const item of ordered) {
    const text = questionKey(item.front);
    const key = text && item.guideId + '\n' + text;
    const first = key && byKey.get(key);
    if (!first) { items.push({ ...item }); if (key) byKey.set(key, items[items.length - 1]); continue; }
    // Two flashcards (or two ideas) with the same words stay two items; anything else joins the first.
    const clash = (item.index !== undefined && first.index !== undefined) || (item.concept !== undefined && first.concept !== undefined);
    if (clash) { items.push({ ...item }); continue; }
    if (item.index !== undefined && first.index === undefined) Object.assign(first, { index: item.index, image: first.image || item.image, front_image: first.front_image || item.front_image, image_dark: first.image ? first.image_dark : item.image_dark, front_image_dark: first.front_image ? first.front_image_dark : item.front_image_dark });
    if (item.concept !== undefined && first.concept === undefined) first.concept = item.concept;
    if (item.miss) { first.miss = true; first.sure = first.sure || item.sure; }
  }
  return { items, cardTotal: cards.length, learnTotal: learn.length, missTotal: misses.length };
}

// Learn's saved progress after Study now answers ({ concept, known }), or null if nothing changed.
// A flip is a self-check: right moves a Learning idea to Familiar and masters a Familiar or fading
// one; a miss drops it back to Learning (lib/learnEngine.mjs answer()).
export function learnAfterReview(guide, results, today = dayKey()) {
  const questions = Array.isArray(guide?.quiz_questions) ? guide.quiz_questions : [];
  const saved = guide?.flashcard_progress?.learn || {};
  if (!questions.length || !results.length) return null;
  let levels = restoreLevels(questions, saved.levels || {});
  const round = { types: ['self'], queue: [], position: 0, nextId: 0, results: {} };
  for (const { concept, known } of results) {
    if (!questions[concept]) continue;
    const card = { id: 0, concept, ...askCard(questions[concept], levels[concept], today, ['self']), again: false };
    levels = answer(levels, round, card, known ? 1 : 0, { today }).levels;
  }
  return { levels: saveableLevels(questions, levels), test_date: saved.test_date || null };
}
