import { apiFetch } from './api';
import { loadFolders } from './folders';
import { classLabel } from './classLabel';
import { readCalendarCache, rememberCalendar } from './calendarCache';
import { dueCount } from './studyQueue';
import { dayKey } from './learnEngine.mjs';
import { examPlan, nearestExam } from './examCountdown.mjs';
import { deadlineCourse, deadlineTitle } from './formatters';
import { HEADLINE_DAYS } from './homeText.mjs';
import { classDeadlines, classIdentity, weakFromGuide, weakIdeas } from './homeHeadline.mjs';
import { soonestExam } from './homeContext.mjs';
import { canvasStatus } from './canvas';

// Everything the chat home shows (DESIGN-SPEC 4.1), loaded together so the page appears once:
// the soonest exam with a review set (the Dashboard's exam countdown, lib/examCountdown.mjs), due
// flashcards (Study now's count, lib/studyQueue.mjs), the next Canvas deadline (the Dashboard's Course
// work and feed) and the nearest exam of any kind for the context line (lib/homeContext.mjs), and for
// each class what its headline can say (byClass, lib/homeHeadline.mjs): its exam within a week with
// Learn's pace for it (examPlan, lib/examCountdown.mjs: Learn's own math), its name (classLabel), its next deadlines (a Canvas item is a
// class's by its Canvas course id, or else by an exact course code no other class holds, nothing looser), and a weak idea from Learn with that guide's readiness (read from the guide, as the exam's
// is, so it is the number Learn shows). All of it in the same load, so picking a class asks for nothing more.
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
    // Which Canvas courses are in which class (shared with the sidebar and Settings, kept for a minute).
    safe(canvasStatus()),
    Promise.race([feedRequest, new Promise(resolve => setTimeout(() => resolve(null), CALENDAR_WAIT_MS))]),
  ]);
  const guides = Array.isArray(guidesData?.guides) ? guidesData.guides : [];
  const folders = Array.isArray(folderData?.folders) ? folderData.folders : [];
  const feed = calendar?.connected ? calendar.items || [] : [];
  const upcoming = Array.isArray(coursework?.upcoming) ? coursework.upcoming : [];
  const exams = [...upcoming, ...feed].filter(item => item?.type === 'exam');

  const exam = nearestExam(guides, exams, today);

  // What each class's headline reads. A class's exam is found among its own guides; its review set
  // is read in full only when the exam is within the headline's week.
  const items = [...upcoming, ...feed].filter(item => item && item.type !== 'exam' && !item.done && !item.internal && item.id && item.due_at)
    .map(item => ({ ...item, title: deadlineTitle(item), course: deadlineCourse(item) }));
  const entries = await Promise.all(folders.map(async folder => {
    const own = guides.filter(guide => String(guide.folder_id || '') === String(folder.id));
    const classExam = own.length ? nearestExam(own, exams, today) : null;
    const label = classLabel(folder.name);
    const facts = { exam: classExam, weak: null, className: label.title || label.code || folder.name, deadlines: classDeadlines(classIdentity(folder, canvas && Array.isArray(canvas.courses) ? canvas.courses : null, canvas?.domain, folders), items) };
    if (classExam && classExam.daysLeft <= HEADLINE_DAYS) {
      const full = await safe(apiFetch('/guides/' + encodeURIComponent(classExam.guideId)));
      // Learn's own pace to the exam (lib/examCountdown.mjs examPlan), the number the Dashboard shows.
      if (full?.guide) facts.plan = examPlan(full.guide, classExam.date, today);
    } else {
      // A weak idea shows only without an exam this week. The list summary names the guides missed
      // recently; the guide itself says which of those ideas are current questions, and how ready it is
      // (a guide that cannot be read still names the idea, without a number).
      const candidates = weakIdeas(own, today).slice(0, 3);
      for (const candidate of candidates) {
        const full = await safe(apiFetch('/guides/' + encodeURIComponent(candidate.guideId)));
        if (!full?.guide) { facts.weak = facts.weak || { ...candidate, percent: null }; continue; }
        const found = weakFromGuide(full.guide, today);
        if (found) { facts.weak = { ...candidate, ...found }; break; }
      }
    }
    return [String(folder.id), facts];
  }));
  const byClass = Object.fromEntries(entries.filter(([, facts]) => facts.exam || facts.weak || facts.deadlines.length));

  // The context line's exam: the nearest one, with or without a review set (a feed item's class is in its title).
  const examFolderId = exam && guides.find(guide => guide.id === exam.guideId)?.folder_id;
  const examFolder = examFolderId && folders.find(item => String(item.id) === String(examFolderId));
  const nextExam = soonestExam(exams.map(item => ({ ...item, title: deadlineTitle(item), course: deadlineCourse(item) })),
    exam ? { title: exam.title, date: exam.date, course: examFolder?.name || '' } : null, today);

  const due = guides.reduce((sum, guide) => sum + (Number(guide.flashcard_count) > 0 ? dueCount(guide) : 0), 0);
  const now = Date.now();
  const deadline = [...upcoming, ...feed]
    .filter(item => item && item.type !== 'exam' && !item.done && !item.internal && item.id && item.due_at && new Date(item.due_at).getTime() >= now)
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at))[0] || null;

  return {
    exam,
    byClass,
    nextExam,
    due,
    // The class travels with it (a feed item's is only in its title's section code) for the Plan suggestion.
    deadline: deadline ? { ...deadline, title: deadlineTitle(deadline), course: deadlineCourse(deadline) } : null,
    guideCount: guides.length,
  };
}
