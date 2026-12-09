import { apiFetch } from './api';
import { loadFolders } from './folders';
import { classLabel } from './classLabel';
import { readCalendarCache, rememberCalendar } from './calendarCache';
import { dueCount } from './studyQueue';
import { dayKey } from './learnEngine.mjs';
import { examPlan, nearestExam } from './examCountdown.mjs';
import { deadlineCourse, deadlineTitle } from './formatters';
import { soonestExam } from './homeContext.mjs';
import { classFacts } from './homeHeadline.mjs';
import { heldCanvasStatus } from './canvas';

// Everything the chat home shows (DESIGN-SPEC 4.1), loaded together so the page appears once:
// the soonest exam with a review set and Learn's pace for it (the Dashboard's exam countdown,
// lib/examCountdown.mjs, and Learn's own math, lib/learnEngine.mjs), due flashcards (Study now's
// count, lib/studyQueue.mjs), the next Canvas deadline (the Dashboard's Course work and feed) and the
// nearest exam of any kind for the context line (lib/homeContext.mjs), from the same items.
// For each class, what its headline can say (byClass, lib/homeHeadline.mjs classFacts), from the same
// data and nothing more, so picking a class asks for nothing: its exam and deadlines, only the ones
// linked to it by id (its folder or class id, or a Canvas course imported into it).
const CALENDAR_WAIT_MS = 2500;
const safe = promise => promise.catch(() => null);

export async function loadHome(today = dayKey()) {
  // The Canvas feed is slow: this device's copy first; otherwise wait a little, then go without it
  // (it is saved for next time).
  const cached = readCalendarCache();
  const feedRequest = cached ? Promise.resolve(cached) : safe(apiFetch('/calendar/connection')).then(data => { rememberCalendar(data); return data; });
  const [guidesData, folderData, coursework, canvas, calendar] = await Promise.all([
    safe(apiFetch('/guides?fields=summary&limit=500')),
    safe(loadFolders()),
    safe(apiFetch('/calendar/coursework')),
    // Which Canvas courses are in which class: the status the app already holds (lib/canvas.js), or, when
    // none is held, one shared read per tab session (heldCanvasStatus). A failed read: unknown, and a class
    // shows its plain line.
    safe(Promise.resolve(heldCanvasStatus())),
    Promise.race([feedRequest, new Promise(resolve => setTimeout(() => resolve(null), CALENDAR_WAIT_MS))]),
  ]);
  const guides = Array.isArray(guidesData?.guides) ? guidesData.guides : [];
  const folders = Array.isArray(folderData?.folders) ? folderData.folders : [];
  const feed = calendar?.connected ? calendar.items || [] : [];
  const upcoming = Array.isArray(coursework?.upcoming) ? coursework.upcoming : [];
  const exams = [...upcoming, ...feed].filter(item => item?.type === 'exam');

  const exam = nearestExam(guides, exams, today);
  let plan = null;
  let className = '';
  let examFolder = '';
  let examGuide = null;
  if (exam) {
    const full = await safe(apiFetch('/guides/' + encodeURIComponent(exam.guideId)));
    if (full?.guide) { examGuide = full.guide; plan = examPlan(full.guide, exam.date, today); }
    const folderId = guides.find(guide => guide.id === exam.guideId)?.folder_id;
    const folder = folderId && folders.find(item => String(item.id) === String(folderId));
    if (folder) className = classLabel(folder.name).title || classLabel(folder.name).code || folder.name;
    if (folder) examFolder = folder.name;
  }
  // The context line's exam: the nearest one, with or without a review set (a feed item's class is in its title).
  const nextExam = soonestExam(exams.map(item => ({ ...item, title: deadlineTitle(item), course: deadlineCourse(item) })),
    exam ? { title: exam.title, date: exam.date, course: examFolder } : null, today);

  // Each class's headline facts (lib/homeHeadline.mjs classFacts): only items linked to the class by id,
  // from what was loaded above; nothing more is asked for.
  const items = [...upcoming, ...feed].filter(item => item && item.type !== 'exam' && !item.done && !item.internal && item.id && item.due_at)
    .map(item => ({ ...item, title: deadlineTitle(item) }));
  const byClass = classFacts({ folders, guides, exams, items, canvas, exam, examGuide, today });

  const due = guides.reduce((sum, guide) => sum + (Number(guide.flashcard_count) > 0 ? dueCount(guide) : 0), 0);
  const now = Date.now();
  const deadline = [...upcoming, ...feed]
    .filter(item => item && item.type !== 'exam' && !item.done && !item.internal && item.id && item.due_at && new Date(item.due_at).getTime() >= now)
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at))[0] || null;

  return {
    exam,
    plan,
    className,
    byClass,
    nextExam,
    due,
    // The class travels with it (a feed item's is only in its title's section code) for the Plan suggestion.
    deadline: deadline ? { ...deadline, title: deadlineTitle(deadline), course: deadlineCourse(deadline) } : null,
    guideCount: guides.length,
  };
}
