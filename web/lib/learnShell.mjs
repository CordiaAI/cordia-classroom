// Learn in the new shell (docs/redesign/DESIGN-SPEC 4.5, screens/4-learn-in-shell.html): the words and
// dots pages/learn/[guideId].js shows around a round. Pure, so it is tested in Node (web/tests/learn-shell.test.mjs).

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const noon = day => new Date(String(day) + 'T12:00:00');

// "exam today", "exam tomorrow", "exam Thursday" within a week, "exam Thu, Nov 19" further out; '' with no
// date or one that has passed.
export function examWhen(testDate, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(testDate || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))) return '';
  const days = Math.round((noon(testDate) - noon(today)) / 86400000);
  if (days < 0) return '';
  if (days === 0) return 'exam today';
  if (days === 1) return 'exam tomorrow';
  const date = noon(testDate);
  if (days < 7) return 'exam ' + WEEKDAYS[date.getDay()];
  return `exam ${WEEKDAYS[date.getDay()].slice(0, 3)}, ${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

// One dot per idea in the round: 'done' for each answered, 'current' for the one being asked, 'rest' after.
export function roundDots(size, done, answered) {
  const total = Math.max(0, Math.floor(Number(size) || 0));
  const finished = Math.max(0, Math.min(total, Math.floor(Number(done) || 0)));
  return Array.from({ length: total }, (_, index) => (index < finished ? 'done' : index === finished && !answered ? 'current' : 'rest'));
}

// What "Ask the Tutor about this" puts in the Tutor's box: the question, for the student to add to.
export function learnAskPrompt(question) {
  const text = String(question || '').replace(/\s+/g, ' ').trim();
  return text ? `Help me understand this question from Learn: "${text}"` : 'Help me understand this question from Learn.';
}
