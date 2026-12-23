// What a Library picker row says about a set for one tool (components/ToolPicker.js). Pure, so
// web/tests/rail-every-page.test.mjs can check the wording.
import { dueCount } from './studyQueue.mjs';

function shortDate(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

// What the row says about the set for this tool, and how far along it is (0-1, or null).
export function pickStatus(tool, guide) {
  const cards = Number(guide.flashcard_count) || 0;
  if (tool === 'learn') {
    const levels = Object.values(guide?.flashcard_progress?.learn?.levels || {});
    const mastered = levels.filter(entry => Number(entry?.l) === 3).length;
    if (!levels.length) return { line: cards ? `${cards} ideas · Not started` : 'Not started', done: null };
    const total = Math.max(cards, levels.length);
    return { line: `${mastered} of ${total} mastered`, done: total ? mastered / total : 0 };
  }
  if (tool === 'flashcards') {
    const due = dueCount(guide);
    return { line: due ? `${due} due · ${cards} cards` : `All caught up · ${cards} cards`, done: null, hot: due > 0 };
  }
  const read = Math.round((Number(guide.read_progress) || 0) * 100);
  return { line: [read > 0 ? `Read ${read}%` : '', `Added ${shortDate(guide.created_at)}`].filter(Boolean).join(' · '), done: null };
}
