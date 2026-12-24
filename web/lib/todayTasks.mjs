// Today's one list of what to study (components/today/TodayTasks.js): the nearest exam with a guide to learn from, the
// study time still ahead on today's calendar, the flashcards that are due, and the guide to go on with. Pure, so the
// order and the wording can be tested in Node (web/tests/today-page.test.mjs).
import { sameDay, span } from './calendarViews.mjs';
import { minutesLabel } from './studyTime.mjs';

// An exam's calendar day ('2026-12-26') as "Dec 26".
const dayLabel = date => new Date(date + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
const readLabel = guide => { const read = Math.round((Number(guide?.read_progress) || 0) * 100); return read ? `${read}% read` : ''; };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const guideHref = id => `/guide/${encodeURIComponent(id)}`;

// exam: lib/examCountdown.mjs nearestExam; percent: its readiness, null until known; examGuide: the guide it is
// studied from; blocks: lib/calendarViews.mjs
// buildBlocks; cardsDue: lib/cardCounts.mjs cardsDueTotal; guide: the one to continue. Each task is
// { key, kind, title, meta, href }, with `guideId` where the row also offers that guide's other tools, and, for study
// time, the `block` whose plan it opens.
export function todayTasks({ exam = null, percent = null, examGuide = null, blocks = [], cardsDue = 0, guide = null, now = new Date() } = {}) {
  const tasks = [];
  if (exam) {
    const when = exam.daysLeft === 0 ? 'Exam today' : exam.daysLeft === 1 ? 'Exam tomorrow' : `Exam in ${exam.daysLeft} days, ${dayLabel(exam.date)}`;
    tasks.push({ key: 'exam', kind: 'exam', title: exam.title, meta: [when, percent !== null && `${percent}% ready`, readLabel(examGuide)].filter(Boolean).join(' · '), href: `/learn/${encodeURIComponent(exam.guideId)}?test=${exam.date}`, guideId: exam.guideId });
  }
  for (const block of blocks) {
    if (block.done || !sameDay(block.start, now) || block.end <= now) continue;
    tasks.push({ key: block.key, kind: 'study', title: block.fullTitle, meta: [span(block.start, block.end), block.cls?.code].filter(Boolean).join(' · '), href: '/calendar', block });
  }
  if (cardsDue > 0) tasks.push({ key: 'cards', kind: 'cards', title: `${plural(cardsDue, 'flashcard')} due`, meta: 'From all your guides', href: '/session' });
  if (guide && guide.id !== exam?.guideId) {
    tasks.push({ key: 'guide', kind: 'guide', title: guide.title, meta: readLabel(guide) || 'Not started', href: guideHref(guide.id), guideId: guide.id });
  }
  return tasks;
}

// Where "Study now" goes: the exam, else due cards, else the guide. Study time waits for its own hour.
export const studyNowHref = tasks => ['exam', 'cards', 'guide'].map(kind => tasks.find(task => task.kind === kind)?.href).find(Boolean) || '';

// "3 things to study · 45 min planned"
export function tasksLine(tasks) {
  const minutes = tasks.reduce((sum, task) => sum + (task.block ? (task.block.end - task.block.start) / 60000 : 0), 0);
  return [plural(tasks.length, 'thing') + ' to study', minutes && `${minutesLabel(minutes)} planned`].filter(Boolean).join(' · ');
}

// The Canvas announcement an alert came from: its own ("announcement:5"), or the one a date change was found in.
export function announcementOf(alert) {
  if (alert?.source === 'canvas_announcement') return String(alert.source_id);
  return /^announcement:(.+)$/.exec(String(alert?.id))?.[1] || '';
}

// Class updates: what needs an answer or a look (alerts) first, then the announcements no alert already shows. One that
// asked for something (changes) and was answered or dismissed (read_at) is done, so it is left out.
export function classUpdates(alerts = [], announcements = []) {
  const shown = new Set(alerts.map(announcementOf));
  return [
    ...alerts.map(alert => ({ key: String(alert.id), alert })),
    ...announcements.filter(row => !shown.has(String(row.canvas_announcement_id)) && !(row.read_at && row.changes !== 'none')).map(row => ({ key: `news:${row.canvas_announcement_id}`, news: row })),
  ];
}
