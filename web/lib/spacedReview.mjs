// Spaced review for flashcards. Each card climbs a box when the student gets it and drops to
// the first box when they miss it; the box sets how many days until it comes back.
// Stored in a guide's flashcard_progress: { known, unknown, last_studied, schedule: { [index]: { box, due, id } } }.
// `id` is the card's idea id (backend/services/ideas.py): it makes an entry follow its card when the
// cards are reordered or one is inserted. Entries saved before it exist have no id and are read by
// position, as they always were; alignProgress stamps them on the next save (stampChanges).
export const INTERVALS = [1, 2, 4, 7, 15, 30];
const LAST_BOX = INTERVALS.length - 1;
// Cards marked "Got it" before scheduling existed come back a week after they were last studied.
const LEGACY_DAYS = 7;

// A local calendar day as YYYY-MM-DD, so "due today" follows the student's own midnight.
export function dayKey(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  const pad = number => String(number).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export function addDays(key, days) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

const IDEA_ID = /^[a-z0-9]{6,32}$/;

// A card's idea id, or '' when it has none (older guides, cards typed in by hand).
export function cardId(card) {
  const id = card && typeof card === 'object' ? card.idea_id : '';
  return typeof id === 'string' && IDEA_ID.test(id) ? id : '';
}

// Read-time migration from positions to ideas. Returns the progress with schedule, known and
// unknown laid out for `cards` as they are now. An entry stamped with an idea id moves to its
// card's current position (when several cards share an id, that id's entries and cards pair off in
// order; extra entries are dropped); an entry whose card was removed is left out. Stamped entries
// claim their positions first: an unstamped entry (the only thing to go on is its position) keeps
// its place only if no stamped entry claimed it, otherwise it is dropped rather than overwrite one.
// Progress with no stamped entries is returned as it came.
export function alignProgress(progress, cards) {
  const schedule = progress?.schedule;
  if (!schedule || !Array.isArray(cards)) return progress;
  const keys = Object.keys(schedule).sort((a, b) => Number(a) - Number(b));
  if (!keys.some(key => schedule[key]?.id)) return progress;
  const positions = new Map();
  cards.forEach((card, index) => { const id = cardId(card); if (id) positions.set(id, [...(positions.get(id) || []), index]); });
  const target = new Map(); // old key -> new index, -1 when dropped
  const taken = new Set();
  const used = new Map();
  for (const key of keys) {
    const id = schedule[key]?.id;
    if (!id) continue;
    const seen = used.get(id) || 0;
    used.set(id, seen + 1);
    const at = positions.get(id)?.[seen] ?? -1;
    target.set(key, at);
    if (at >= 0) taken.add(at);
  }
  const place = (key) => {
    if (target.has(key)) return target.get(key);
    const at = Number(key);
    return at < cards.length && !taken.has(at) ? at : -1;
  };
  const next = {};
  for (const key of keys) {
    const at = place(key);
    if (at >= 0) next[at] = schedule[key];
  }
  const remap = list => [...new Set((list || []).map(index => place(String(index))).filter(index => index >= 0))];
  return { ...progress, schedule: next, known: remap(progress.known), unknown: remap(progress.unknown) };
}

// The entries to save along with a round so older cards get their idea id too: scheduled cards
// that have an id but whose entry has none, as { [index]: { box, due, known, id } }. Only cards in
// the known or unknown list (the save puts every card in one of them), at most `limit` per save.
export function stampChanges(progress, cards, limit = 50) {
  const out = {};
  if (!Array.isArray(cards)) return out;
  const known = new Set(progress?.known || []);
  const unknown = new Set(progress?.unknown || []);
  for (const [key, entry] of Object.entries(progress?.schedule || {})) {
    const index = Number(key);
    const id = cardId(cards[index]);
    if (!id || entry?.id || (!known.has(index) && !unknown.has(index))) continue;
    out[index] = { box: entry.box, due: entry.due, known: known.has(index), id };
    if (Object.keys(out).length >= limit) break;
  }
  return out;
}

function legacyDue(progress) {
  const studied = progress?.last_studied ? new Date(progress.last_studied) : null;
  return studied && !Number.isNaN(studied.getTime()) ? addDays(dayKey(studied), LEGACY_DAYS) : '';
}

// The day a card is next due ('' means it is new and due now).
export function cardDue(progress, index) {
  const entry = progress?.schedule?.[index];
  if (entry?.due) return entry.due;
  if ((progress?.known || []).includes(index)) return legacyDue(progress);
  return '';
}

export function isDue(progress, index, today = dayKey()) {
  return cardDue(progress, index) <= today;
}

// Whether a card was answered today: a session sets its next day from today and its box (applyResults).
export function studiedToday(progress, index, today = dayKey()) {
  const entry = progress?.schedule?.[index];
  return Boolean(entry?.due) && entry.due === addDays(today, INTERVALS[entry.box] ?? INTERVALS[LAST_BOX]);
}

// cards (optional): the guide's flashcards, so entries follow their cards (alignProgress).
export function dueIndices(progress, count, today = dayKey(), cards = null) {
  if (cards) progress = alignProgress(progress, cards);
  return Array.from({ length: Math.max(0, count || 0) }, (_, index) => index).filter(index => isDue(progress, index, today));
}

// Progress after a session: known cards move up a box, missed cards go back to the first.
// cards (optional): the guide's flashcards; entries are aligned to them first and stamped with each
// card's idea id.
export function applyResults(progress, { known = [], missed = [] }, now = new Date(), cards = null) {
  const today = dayKey(now);
  const before = (cards ? alignProgress(progress, cards) : progress) || {};
  const stamp = index => { const id = cardId(cards?.[index]); return id ? { id } : {}; };
  const schedule = { ...(before.schedule || {}) };
  const wasKnown = new Set(before.known || []);
  const missedSet = new Set(missed);
  for (const index of known) {
    if (missedSet.has(index)) continue;
    const previous = schedule[index]?.box ?? (wasKnown.has(index) ? 1 : -1);
    const box = Math.min(previous + 1, LAST_BOX);
    schedule[index] = { box, due: addDays(today, INTERVALS[box]), ...stamp(index) };
  }
  for (const index of missedSet) schedule[index] = { box: 0, due: addDays(today, INTERVALS[0]), ...stamp(index) };
  const knownAll = [...new Set([...(before.known || []), ...known])].filter(index => !missedSet.has(index));
  const unknownAll = [...new Set([...(before.unknown || []), ...missed])].filter(index => !knownAll.includes(index));
  return { known: knownAll, unknown: unknownAll, last_studied: now.toISOString(), schedule };
}

// What a session changed, for saving just those cards (merge_study_progress in the database, which
// both the app and connected apps save through): { [index]: { box, due, known, id } } from the
// progress applyResults returned. id is the card's idea id when it has one; the database uses it to
// find the card if the guide's cards moved since this screen loaded.
export function scheduleChanges(progress, indices, cards = null) {
  const known = new Set(progress?.known || []);
  const out = {};
  for (const index of new Set(indices)) {
    const entry = progress?.schedule?.[index];
    if (!entry) continue;
    const id = cardId(cards?.[index]);
    out[index] = { box: entry.box, due: entry.due, known: known.has(index), ...(id ? { id } : {}) };
  }
  return out;
}
