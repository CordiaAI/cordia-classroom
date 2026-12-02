// The home's headline by class picker (FEEDBACK-BATCH-1 H1). All classes: a greeting with the
// student's first name. A class picked: the first of an exam within a week with a review set, a
// deadline within three days, a weak idea from Learn, or a plain line about the class. Pure and
// seeded, so it can be tested in Node (web/tests/home-headline.test.mjs); pages/home.js uses it, and
// lib/homeData.js builds the per-class facts it reads from data the home already loads.

import { HEADLINE_DAYS, MINOR_WORDS, classShort, courseCodes, homeHeadline, planTitle } from './homeText.mjs';
import { LEARNING, dayKey, restoreLevels } from './learnEngine.mjs';
import { examReadiness, learnQuestions } from './examCountdown.mjs';

export const DEADLINE_DAYS = 3;
// A weak idea is one Learn put at Learning (a miss, or a guess) in the last week.
export const WEAK_DAYS = 7;
// Assignment names and topics are cut near this many characters, at a word.
export const NAME_MAX = 40;
const NAME_MIN = 24;
const BRACKET_MIN = 12;
const DAY = 86400000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Calendar days from one YYYY-MM-DD to another (negative when it is behind).
export function dayDiff(from, to) {
  return Math.round((new Date(String(to) + 'T12:00:00') - new Date(String(from) + 'T12:00:00')) / DAY);
}

// A number from text, the same each time: FNV-1a with a final mix, so the low bits are even.
export function seedOf(text) {
  let hash = 2166136261;
  for (const char of String(text)) { hash ^= char.codePointAt(0); hash = Math.imul(hash, 16777619); }
  hash ^= hash >>> 15; hash = Math.imul(hash, 2246822507); hash ^= hash >>> 13; hash = Math.imul(hash, 3266489909); hash ^= hash >>> 16;
  return hash >>> 0;
}

// The same line for a student, a class ('' for All classes) and a calendar day.
export const headlineSeed = (studentKey, classId, today) => seedOf(`${studentKey || ''}|${classId || ''}|${today}`);

// "Jane Q. Smith" -> "Jane"; "" when there is no usable name (nothing, an email or phone, initials, a
// username like "jane.doe", or a placeholder like "User" or "Student").
const TITLES = /^(?:dr|mr|mrs|ms|mx|prof|professor|sr|rev|fr|sir)\.?$/i;
const SUFFIXES = /^(?:jr|ii|iii|iv|md|phd|rn|np|dnp|dds)\.?$/i;
const PLACEHOLDERS = new Set(['user', 'student', 'anonymous', 'guest', 'test', 'me', 'null', 'undefined', 'unknown', 'name']);
export function firstName(full) {
  const words = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (words.some(word => PLACEHOLDERS.has(word.toLowerCase().replace(/[^\p{L}]/gu, '')))) return '';
  // Titles come off the front. Nothing left, or one word that only a title put in front of it ("Dr.
  // Smith", "Ms."), is a surname or a title, not a first name.
  let titled = 0;
  while (words.length && TITLES.test(words[0])) { words.shift(); titled += 1; }
  while (titled && words.length > 1 && SUFFIXES.test(words[words.length - 1])) words.pop();
  if (!words.length || (titled && words.length === 1)) return '';
  const word = words[0];
  if (/[@\d]/.test(word) || String(full || '').includes(',')) return '';
  const name = word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  if (/[._]/.test(name) || (name.match(/\p{L}/gu) || []).length < 2 || name.length > 24) return '';
  return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name;
}

// 5 to 11:59 AM, noon to 4:59 PM, 5 to 10:59 PM, and 11 PM to 4:59 AM.
export function dayPart(hour) {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 23) return 'evening';
  return 'late';
}

// Six lines: four by the time of day, two for any time. The seed picks one of four slots, two of
// them the time-of-day line, so those come up twice as often as either of the others; a neutral
// line stays the day's line, and the time-of-day one follows the clock.
export function greeting({ name = '', hour = 12, seed = 0 } = {}) {
  const slot = seed % 4;
  const say = (base, mark = '') => (name ? `${base}, ${name}${mark}` : `${base}${mark}`);
  if (slot === 2) return say("What's on your mind", '?');
  if (slot === 3) return say('Ready when you are');
  const part = dayPart(hour);
  if (part === 'late') return say('Up late', '?');
  return say(part === 'morning' ? 'Good morning' : part === 'afternoon' ? 'Good afternoon' : 'Good evening');
}

// Cut near NAME_MAX at a word, with an ellipsis; short names stay as they are. A cut never ends on a
// small word ("... in The…") or inside an open bracket ("Dynamic Programming (Knapsack…").
export function shortenName(text, max = NAME_MAX) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  let cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  if (space >= NAME_MIN) cut = cut.slice(0, space);
  // Inside an open bracket, "(" or "[": cut before it, when what is left still says something. When
  // it is only a word or two (under BRACKET_MIN), the cut at the last word stands, bracket and all:
  // "Lab (Something very long..." is not "Lab…".
  const open = Math.max(cut.lastIndexOf('('), cut.lastIndexOf('['));
  if (open >= BRACKET_MIN && open > Math.max(cut.lastIndexOf(')'), cut.lastIndexOf(']'))) cut = cut.slice(0, open);
  for (;;) {
    const trimmed = cut.replace(/[\s,;:.–—-]+$/, '');
    const last = trimmed.match(/\s(\S+)$/);
    if (last && MINOR_WORDS.has(last[1].toLowerCase())) cut = trimmed.slice(0, last.index); else { cut = trimmed; break; }
  }
  return cut + '…';
}

const upperFirst = text => text.charAt(0).toUpperCase() + text.slice(1);

// An assignment's name for the sentence: plain words (lib/homeText.mjs planTitle), in the title's own
// case, without the class's course code when the title starts with it ("NUR 220 Week 5 Discussion" in
// NUR 220 -> "Week 5 Discussion"); when it is longer than NAME_MAX, the part before its colon if that
// stands alone ("Packback Discussion: Seven Ethical Frameworks and ..." -> "Packback Discussion"), else
// cut at a word.
const plain = raw => planTitle(raw, { lowerLast: false });
export function assignmentName(raw, code = '') {
  let title = plain(raw);
  const lead = title.match(/^([A-Za-z]{2,5}[\s_-]*\d{3,4}[A-Za-z]?)(?:[-_]\d{1,3})?\b/);
  if (lead && code && classShort(lead[1]).toLowerCase() === String(code).toLowerCase()) title = plain(title.slice(lead[0].length).replace(/^[\s:–—,.-]+/, ''));
  if (title.length <= NAME_MAX) return title;
  const head = title.split(/:\s/)[0];
  if (head !== title && head.length >= 8 && head.length <= NAME_MAX) return plain(head) || head;
  return shortenName(title);
}

// A class's name as the headline says it: the picker's name, or its code when it has none or the
// name is long and the code is short.
export function classWords(pick) {
  const name = pick?.name && pick.name !== 'Class' ? String(pick.name).trim() : '';
  const code = String(pick?.code || '').trim();
  if (!name) return code;
  return name.length > 36 && code && code.length < name.length ? code : name;
}

// The course code the way students say it ("BUS 210"); the picker's own code when it names no course.
export const courseCode = pick => classShort(pick?.code) || String(pick?.code || '').trim();

const clock = date => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// "today", "tomorrow" or the weekday of a due date, and the second line's "Due ... at 11:59 PM".
function deadlineWords(due, days, allDay) {
  const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : WEEKDAYS[due.getDay()];
  return { when, line: `Due ${when}${allDay ? '' : ` at ${clock(due)}`}` };
}

// A guide's topic name: its title without the review-set suffix, cut near NAME_MAX.
export const topicName = title => shortenName(String(title || '').replace(/\s*:\s*review\s*$/i, ''));

// Which class a Canvas item belongs to (Jude's rule: a wrong class in the headline is worse than no class;
// when in doubt, no match). By the Canvas course id when the item's link names a course Canvas knows on
// the connected school, and then by that id alone; otherwise by an exact course code that only this one
// of the student's classes holds. No words, no subtitles, no part of a code: "BUS-210-004" is not
// "BUS 210" and "Calculus I" is not "Calculus II".

// A code as its parts: lowercase, any run of spaces or hyphens one separator, and letters written
// straight onto digits split there. "NUR 220", "nur-220" and "NUR220" are one code; a separator between
// two groups of digits stays, so "CS-101-1" is not "CS 1011" and "MATH-1010-04" is not "MATH-101-004".
export const codeKey = text => String(text || '').toLowerCase().trim().split(/[\s-]+/).filter(Boolean)
  .map(part => part.replace(/^([a-z]+)(?=\d)/, '$1 ')).join(' ');

// The Canvas course in a link to its work ("https://x.instructure.com/courses/123/assignments/9" ->
// { host: 'x.instructure.com', id: '123' }), or null. The host is the one the browser would open, so
// "https://school.instructure.com@other.com/courses/5" is other.com's.
export function canvasCourse(url) {
  let link;
  try { link = new URL(String(url || '')); } catch { return null; }
  if (link.protocol !== 'https:' && link.protocol !== 'http:') return null;
  const found = link.pathname.match(/^\/courses\/(\d+)(?:\/|$)/);
  return found ? { host: link.hostname.toLowerCase(), id: found[1] } : null;
}

// One class's codes, as codeKey keys: the codes of the Canvas courses imported into it when it has any
// (never its name then), else the codes its name starts with (lib/homeText.mjs courseCodes).
function ownCodes(folder, courses) {
  const own = folder?.class_id ? courses.filter(course => course?.class_id && String(course.class_id) === String(folder.class_id)) : [];
  const codes = own.length ? own.map(course => course?.code) : courseCodes(folder?.name);
  return { own, codes: [...new Set(codes.map(codeKey).filter(Boolean))] };
}

// What names one class, from its folder { id, name, class_id }, Canvas's list of courses (GET
// /canvas/status: { id, code, class_id }, domain) and all the student's classes (folders):
//   ids: the Canvas courses imported into it; known: every course Canvas lists; unknown: Canvas's list was not read; host: the school's Canvas
//   codes: its codes (ownCodes) that no other class holds: a code two classes share (a lecture and its
//   lab, a cross-listed or retaken course) names neither, whether the other holds it by its Canvas
//   courses or by its name.
export function classIdentity(folder, courses = null, domain = '', classes = []) {
  const list = Array.isArray(courses) ? courses : [];
  const { own, codes } = ownCodes(folder, list);
  const sameFolder = other => other === folder || (other?.id != null && folder?.id != null && String(other.id) === String(folder.id));
  const elsewhere = new Set();
  for (const other of Array.isArray(classes) ? classes : []) if (!sameFolder(other)) ownCodes(other, list).codes.forEach(code => elsewhere.add(code));
  // A course imported into another class holds its code for that class, listed among the folders or not.
  for (const course of list) if (course?.class_id && String(course.class_id) !== String(folder?.class_id ?? '')) elsewhere.add(codeKey(course.code));
  return {
    // Canvas's list was not read (the status call failed, timed out or sent no courses): no item with a
    // Canvas link can be placed.
    unknown: !Array.isArray(courses),
    ids: own.map(course => String(course.id)),
    known: list.map(course => String(course?.id ?? '')).filter(Boolean),
    host: String(domain || '').toLowerCase(),
    codes: codes.filter(code => !elsewhere.has(code)),
  };
}

// Is this Canvas item { course, url } in that class (classIdentity)? Canvas's list unknown (the status
// failed or timed out) and a link naming a Canvas course: no class, and its code is not tried. A link to a
// course Canvas knows on the connected school: that id alone. Otherwise an exact code (codeKey) that only
// this one class holds.
export function sameClass(item, identity) {
  const link = canvasCourse(item?.url);
  if (link && identity?.unknown) return false;
  if (link && identity?.host && link.host === identity.host && identity.known?.includes(link.id)) return Boolean(identity.ids?.includes(link.id));
  const code = codeKey(item?.course);
  return Boolean(code) && Boolean(identity?.codes?.includes(code));
}

// The next few deadlines in one class, soonest first. items: Canvas items { title, course, url, due_at,
// all_day } that are not exams and not done. Kept raw: the page decides what is "within three days"
// when it draws, since the saved copy may be a day old.
export function classDeadlines(identity, items, now = new Date(), limit = 3) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return (items || [])
    .filter(item => item?.due_at && !Number.isNaN(new Date(item.due_at).getTime()) && new Date(item.due_at).getTime() >= start && sameClass(item, identity))
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at))
    .slice(0, limit)
    .map(({ id, title, course, due_at, all_day }) => ({ id, title, course, due_at, ...(all_day ? { all_day: true } : {}) }));
}

// The guides in this class with an idea Learn holds at Learning (a miss, or a right guess) in the
// last WEAK_DAYS, the one missed most recently first. Reads the list summaries the home already loads
// (flashcard_progress.learn.levels); the summary has no questions, so it only names the guide, and
// the number comes from the guide itself (weakFromGuide). Returns [{ guideId, title, at }].
export function weakIdeas(guides, today = dayKey()) {
  const found = [];
  for (const guide of guides || []) {
    const levels = guide?.flashcard_progress?.learn?.levels;
    const entries = levels && typeof levels === 'object' ? Object.values(levels).filter(entry => entry && Number.isFinite(Number(entry.l))) : [];
    const title = topicName(guide?.title);
    if (!title || !entries.length) continue;
    const recent = entries.filter(entry => Number(entry.l) === LEARNING && entry.at && dayDiff(entry.at, today) >= 0 && dayDiff(entry.at, today) <= WEAK_DAYS);
    if (recent.length) found.push({ guideId: guide.id, title, at: recent.map(entry => entry.at).sort().pop(), missed: recent.length });
  }
  return found.sort((a, b) => b.at.localeCompare(a.at) || b.missed - a.missed).map(({ guideId, title, at }) => ({ guideId, title, at }));
}

export const weakIdea = (guides, today = dayKey()) => weakIdeas(guides, today)[0] || null;

// A whole guide's weak idea and its readiness, the way Learn counts: only ideas that are current
// questions (a level saved for a question since edited out is not one), and the same number as the
// Dashboard's exam countdown (lib/examCountdown.mjs examReadiness). guide: GET /guides/<id>'s guide.
// Returns { percent, at } or null when nothing in it was missed in the last WEAK_DAYS.
export function weakFromGuide(guide, today = dayKey()) {
  const questions = learnQuestions(guide);
  const learn = guide?.flashcard_progress?.learn;
  if (!questions.length) return null;
  const recent = Object.values(restoreLevels(questions, learn?.levels || {}))
    .filter(entry => entry.l === LEARNING && entry.at && dayDiff(entry.at, today) >= 0 && dayDiff(entry.at, today) <= WEAK_DAYS);
  if (!recent.length) return null;
  return { percent: examReadiness(questions, learn, today), at: recent.map(entry => entry.at).sort().pop() };
}

// Milliseconds from `now` to the next moment the headline can read differently: 5:00 AM, noon, 5 PM,
// 11 PM, midnight (a new day), or the hour a timed deadline in this class passes. At least a second, so
// a timer set at the boundary does not fire at it again.
export function nextHeadlineChange(now = new Date(), info = null) {
  const at = (hour, plusDays = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + plusDays, hour, 0, 0, 0).getTime();
  const times = [5, 12, 17, 23].map(hour => at(hour)).concat(at(0, 1), at(5, 1));
  for (const item of info?.deadlines || []) {
    const due = new Date(item?.due_at).getTime();
    if (!item?.all_day && Number.isFinite(due)) times.push(due);
  }
  const next = Math.min(...times.filter(time => time > now.getTime()));
  return Math.max(1000, next - now.getTime() + 50);
}

// The four lines for a class with nothing pressing, by the seed.
const CLASS_LINES = [name => `What's next in ${name}?`, name => `Picking up ${name}?`, name => `Where were we in ${name}?`, name => `Let's work on ${name}`];

// A course code is kept on one line: "BUS 210" has a no-break space.
const tight = text => text.replace(/\b([A-Z]{2,5}) (\d{3,4}[A-Z]?)\b/g, '$1\u00a0$2');

// The headline and the line under it.
//   pick: the picked class { id, name, code } or null for All classes
//   info: that class's facts from lib/homeData.js { exam, plan, className, deadlines, weak } or undefined
//   now, name (the student's first name), studentKey (their id): what makes the line theirs today
// Returns { title, line, kind: 'greeting' | 'exam' | 'deadline' | 'weak' | 'class' }.
export function homeHeadlineFor({ pick = null, info = null, now = new Date(), name = '', studentKey = '' } = {}) {
  const today = dayKey(now);
  const seed = headlineSeed(studentKey, pick?.id, today);
  if (!pick) return { title: greeting({ name, hour: now.getHours(), seed }), line: '', kind: 'greeting' };
  const words = classWords(pick);
  const code = courseCode(pick);
  const say = (title, line, kind) => ({ title: tight(title), line: tight(line), kind });

  const exam = info?.exam;
  if (exam?.date) {
    const daysLeft = dayDiff(today, exam.date);
    if (daysLeft >= 0 && daysLeft <= HEADLINE_DAYS) {
      // The pace is examPlan's (lib/examCountdown.mjs), the class's name classLabel's (lib/homeData.js).
      const named = info.className ? classWords({ name: info.className, code: pick.code }) : words;
      const { title, line } = homeHeadline({ title: exam.title, date: exam.date, daysLeft }, info.plan || null, named);
      return say(title, line, 'exam');
    }
  }

  const deadlines = [...(info?.deadlines || [])].sort((a, b) => new Date(a.due_at) - new Date(b.due_at));
  for (const item of deadlines) {
    const due = new Date(item.due_at);
    if (Number.isNaN(due.getTime())) continue;
    const days = dayDiff(today, dayKey(due));
    if (days < 0 || days > DEADLINE_DAYS || (!item.all_day && due.getTime() < now.getTime())) continue;
    const { when, line } = deadlineWords(due, days, Boolean(item.all_day));
    const what = upperFirst(assignmentName(item.title, code) || 'your next assignment');
    return say(`${what} for ${code} is due ${when}.`, line, 'deadline');
  }

  const weak = info?.weak;
  if (weak?.title && weak.at && dayDiff(weak.at, today) >= 0 && dayDiff(weak.at, today) <= WEAK_DAYS) {
    return say(`Want another look at ${weak.title}?`, Number.isFinite(weak.percent) ? `${weak.percent}% ready in ${code}` : '', 'weak');
  }

  return say(CLASS_LINES[seed % CLASS_LINES.length](words), '', 'class');
}
