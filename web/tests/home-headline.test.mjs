// The home headline by class picker (FEEDBACK-BATCH-1 H1): for All classes main's exam headline, or
// the greeting when there is no exam this week; for a picked class its exam, its deadline or a plain
// line, in that order, from items linked to the class by id only; the same line for a student, class
// and day; the motion and the words' rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CALENDAR_EVENT_ID, DEADLINE_DAYS, canvasCourse, classDeadlines, classFacts, classIdentity, classWords, courseCode, dayDiff, dayPart, firstName, greeting, headlineSeed, homeHeadlineFor,
  assignmentName, linkedTo, nextHeadlineChange, seedOf, shortenName,
} from '../lib/homeHeadline.mjs';
import { EMPTY_HEADLINE, homeHeadline, planTitle } from '../lib/homeText.mjs';
import { examPlan, nearestExam } from '../lib/examCountdown.mjs';
import { classLabel } from '../lib/classLabel.js';
import { testPlan } from '../lib/learnEngine.mjs';

// A course code is kept on one line: "BIO 101" has a no-break space.
const nb = text => text.replace(/\b([A-Z]{2,5}) (\d{3,4}[A-Z]?)\b/g, '$1\u00a0$2');
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Wednesday, November 18, 2026, 9:30 AM, local time.
const NOW = new Date(2026, 10, 18, 9, 30);
const at = (day, hour = 23, minute = 59) => new Date(2026, 10, day, hour, minute);
const clock = date => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const BIO = { id: 'f-bio', name: 'Introduction to Biology', code: 'BIO 101', tone: 2 };
const BUS = { id: 'f-bus', name: 'Business Ethics', code: 'BUS 210', tone: 3 };
// A seed per slot of the greeting (seed % 4).
const seedFor = slot => { for (let n = 0; ; n += 1) if (seedOf('s' + n) % 4 === slot) return seedOf('s' + n); };
const SAMPLE = Array.from({ length: 400 }, (_, index) => `student-${index}`);

test('All classes greets by first name, by the hour: 5 AM, noon, 5 PM and 11 PM start a new window', () => {
  const pick = hour => greeting({ name: 'Jane', hour, seed: seedFor(0) });
  assert.deepEqual([5, 11].map(pick), ['Good morning, Jane', 'Good morning, Jane']);
  assert.deepEqual([12, 16].map(pick), ['Good afternoon, Jane', 'Good afternoon, Jane']);
  assert.deepEqual([17, 22].map(pick), ['Good evening, Jane', 'Good evening, Jane']);
  assert.deepEqual([23, 0, 4].map(pick), ['Up late, Jane?', 'Up late, Jane?', 'Up late, Jane?']);
  assert.deepEqual([4, 5, 11, 12, 16, 17, 22, 23].map(dayPart), ['late', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'late']);
  assert.equal(greeting({ name: 'Jane', hour: 9, seed: seedFor(1) }), 'Good morning, Jane');
  assert.equal(greeting({ name: 'Jane', hour: 9, seed: seedFor(2) }), "What's on your mind, Jane?");
  assert.equal(greeting({ name: 'Jane', hour: 9, seed: seedFor(3) }), 'Ready when you are, Jane');
});

test('with no name there is no name, no comma and no stray space', () => {
  assert.deepEqual([0, 1, 2, 3].map(slot => greeting({ hour: 9, seed: seedFor(slot) })), ['Good morning', 'Good morning', "What's on your mind?", 'Ready when you are']);
  assert.equal(greeting({ hour: 2, seed: seedFor(0) }), 'Up late?');
  for (const seed of [0, 1, 2, 3, 77]) for (const hour of [3, 9, 14, 20]) assert.doesNotMatch(greeting({ hour, seed }), /,|\s{2}|\s$|undefined/);
  assert.equal(homeHeadlineFor({ now: NOW, name: '', studentKey: 'u1' }).title.includes(','), false);
  assert.equal(firstName(''), '');
  assert.equal(firstName(null), '');
});

test('the first name comes from the profile name: a title and a surname go; an email, phone or initial is no name', () => {
  assert.equal(firstName('Jane Q. Smith'), 'Jane');
  assert.equal(firstName('  Maria-Elena   Ortiz '), 'Maria-Elena');
  assert.equal(firstName('Dr. Amara Okafor'), 'Amara');
  assert.equal(firstName('jordan'), 'Jordan');
  assert.equal(firstName('Zoë Lindqvist'), 'Zoë');
  assert.equal(firstName('Test Student'), '', 'a placeholder, not a name');
  assert.equal(firstName('test.student@example.com'), '');
  assert.equal(firstName('+1 (555) 010-2030'), '');
  assert.equal(firstName('J'), '');
  assert.equal(firstName('Smith, Jane'), '');
  assert.equal(firstName('A'.repeat(40)), '');
});

test('time-of-day lines are twice as likely as each of the other two', () => {
  const counts = {};
  SAMPLE.forEach(key => { const line = greeting({ hour: 9, seed: headlineSeed(key, '', '2026-11-18') }); counts[line] = (counts[line] || 0) + 1; });
  assert.deepEqual(Object.keys(counts).sort(), ['Good morning', 'Ready when you are', "What's on your mind?"]);
  const morning = counts['Good morning'];
  assert.ok(morning > 160 && morning < 240, `morning ${morning} of ${SAMPLE.length}`);
  assert.ok(counts['Ready when you are'] > 70 && counts['Ready when you are'] < 130, `ready ${counts['Ready when you are']}`);
  assert.ok(counts["What's on your mind?"] > 70 && counts["What's on your mind?"] < 130, `mind ${counts["What's on your mind?"]}`);
});

test('a picked class with an exam in a week or less and a review set keeps the exam headline and pace line', () => {
  const info = { exam: { title: 'Exam 3', date: '2026-11-20', guideId: 'g1' }, plan: testPlan({ total: 40, new: 10, learning: 10, familiar: 0, mastered: 10, fading: 0 }, '2026-11-20', '2026-11-18') };
  assert.deepEqual(homeHeadlineFor({ pick: BIO, info, now: NOW }), { title: 'Friday is your Introduction to Biology exam.', line: '30 ideas left to master. 15 today keeps you on pace.', kind: 'exam' });
  assert.equal(homeHeadlineFor({ pick: BIO, info: { ...info, exam: { ...info.exam, date: '2026-11-19' } }, now: NOW }).title, 'Tomorrow is your Introduction to Biology exam.');
  assert.equal(homeHeadlineFor({ pick: BIO, info: { ...info, exam: { ...info.exam, date: '2026-11-18' } }, now: NOW }).title, 'Today is your Introduction to Biology exam.');
  assert.equal(homeHeadlineFor({ pick: BIO, info: { ...info, exam: { ...info.exam, date: '2026-11-25' } }, now: NOW }).title, 'Wednesday is your Introduction to Biology exam.', 'seven days out still counts');
  assert.equal(homeHeadlineFor({ pick: BIO, info: { ...info, plan: undefined }, now: NOW }).line, '', 'no plan, no pace line');
  // The exam wins over a deadline.
  const busy = { ...info, deadlines: [{ title: 'Lab report', due_at: at(19).toISOString() }] };
  assert.equal(homeHeadlineFor({ pick: BIO, info: busy, now: NOW }).kind, 'exam');
});

test('an exam more than a week out, or already past, is not the headline', () => {
  const far = { exam: { title: 'Midterm', date: '2026-11-26' } };
  assert.notEqual(homeHeadlineFor({ pick: BIO, info: far, now: NOW }).kind, 'exam');
  const past = { exam: { title: 'Midterm', date: '2026-11-17' } };
  assert.notEqual(homeHeadlineFor({ pick: BIO, info: past, now: NOW }).kind, 'exam');
});

test('a deadline within three days: "<Assignment> for <course code> is due <weekday>." and "Due <weekday> at <time>"', () => {
  const due = at(20);
  const result = homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'Packback Discussion', course: 'BUS-210-004', due_at: due.toISOString() }] }, now: NOW });
  assert.deepEqual(result, { title: nb('Packback Discussion for BUS 210 is due Friday.'), line: `Due Friday at ${clock(due)}`, kind: 'deadline' });
  const tomorrow = at(19, 17, 0);
  const next = homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'Career Portfolio', due_at: tomorrow.toISOString() }] }, now: NOW });
  assert.deepEqual([next.title, next.line], [nb('Career Portfolio for BUS 210 is due tomorrow.'), `Due tomorrow at ${clock(tomorrow)}`]);
  const later = at(18, 20, 0);
  assert.equal(homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'Quiz 4', due_at: later.toISOString() }] }, now: NOW }).title, nb('Quiz 4 for BUS 210 is due today.'));
  // An all-day item has no time to give.
  const allDay = homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'Reading response', due_at: at(21, 0, 0).toISOString(), all_day: true }] }, now: NOW });
  assert.deepEqual([allDay.title, allDay.line], [nb('Reading response for BUS 210 is due Saturday.'), 'Due Saturday']);
  assert.equal(DEADLINE_DAYS, 3);
});

test('the soonest deadline inside the window is the one named; one that has passed or is four days out is not', () => {
  const info = { deadlines: [
    { title: 'Late one', due_at: at(21).toISOString() },
    { title: 'Already due', due_at: at(18, 8, 0).toISOString() },
    { title: 'Soon one', due_at: at(19).toISOString() },
  ] };
  assert.equal(homeHeadlineFor({ pick: BUS, info, now: NOW }).title, nb('Soon one for BUS 210 is due tomorrow.'));
  const none = { deadlines: [{ title: 'Already due', due_at: at(18, 8, 0).toISOString() }, { title: 'Far off', due_at: at(22).toISOString() }] };
  assert.notEqual(homeHeadlineFor({ pick: BUS, info: none, now: NOW }).kind, 'deadline');
});

test('assignment names are cut near 40 characters, at a word, and read as plain words', () => {
  const long = 'Annotated Bibliography for the Harlem Renaissance Research Paper';
  const cut = shortenName(long);
  assert.ok(cut.length <= 40 && cut.endsWith('…'), cut);
  assert.equal(cut, 'Annotated Bibliography for the Harlem…');
  assert.equal(shortenName('Quiz 4'), 'Quiz 4');
  assert.equal(shortenName('x'.repeat(60)).length, 40, 'a name with no spaces is cut at the limit');
  const result = homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'A05 ' + long + ' [BUS-210-004]', due_at: at(20).toISOString() }] }, now: NOW });
  assert.equal(result.title, nb('Annotated Bibliography for the Harlem… for BUS 210 is due Friday.'));
  // A long name with a colon keeps the part that stands alone, in plain words; a short one keeps all of it.
  assert.equal(assignmentName('A05 Packback Discussion: Seven Ethical Frameworks and the Case for Stakeholder Theory [BUS-210-004]'), 'Packback Discussion', 'the title keeps its own case');
  assert.equal(assignmentName('Quiz 4: Chapters 5 to 7'), 'Quiz 4: Chapters 5 to 7');
  assert.equal(assignmentName(long), 'Annotated Bibliography for the Harlem…');
  assert.ok(assignmentName('Reflection: ' + 'x'.repeat(50)).length <= 40);
  // Only an id left: the sentence still reads.
  assert.equal(homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'NUR-210-01 [A05]', due_at: at(20).toISOString() }] }, now: NOW }).title, nb('Your next assignment for BUS 210 is due Friday.'));
  assert.equal(homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'quiz 4', due_at: at(20).toISOString() }] }, now: NOW }).title, nb('Quiz 4 for BUS 210 is due Friday.'));
});

test('with no exam or deadline (or an exam out of range) one of four class lines, no line under it; there is no weak-idea line', () => {
  const info = { deadlines: [{ title: 'Lab report', due_at: at(19).toISOString() }] };
  assert.equal(homeHeadlineFor({ pick: BIO, info, now: NOW }).kind, 'deadline');
  // A saved copy from before this change may still carry a weak idea: it is not a headline any more.
  assert.equal(homeHeadlineFor({ pick: BIO, info: { weak: { title: 'Cell membranes', percent: 40, at: '2026-11-17' } }, now: NOW }).kind, 'class');
  const lines = new Set();
  for (const key of SAMPLE) {
    const result = homeHeadlineFor({ pick: BIO, info: null, now: NOW, studentKey: key });
    assert.equal(result.kind, 'class');
    assert.equal(result.line, '');
    lines.add(result.title);
  }
  assert.deepEqual([...lines].sort(), ["Let's work on Introduction to Biology", "Picking up Introduction to Biology?", "What's next in Introduction to Biology?", "Where were we in Introduction to Biology?"]);
  assert.equal(homeHeadlineFor({ pick: BIO, info: undefined, now: NOW }).kind, 'class', 'a saved copy from before this change has no per-class facts');
});

test('the same line for a student, class and calendar day; it changes with the class or the day', () => {
  const run = (pick, now = NOW, studentKey = 'student-7') => homeHeadlineFor({ pick, info: null, now, name: 'Jane', studentKey }).title;
  assert.equal(run(BIO), run(BIO));
  assert.equal(run(BIO), run(BIO, new Date(2026, 10, 18, 23, 59)), 'a class line stays all day');
  assert.equal(run(null, new Date(2026, 10, 18, 5, 0)).length > 0, true);
  // Across classes and days, more than one line comes up (a different seed), but each is steady.
  const byClass = new Set(SAMPLE.map(key => run(BIO, NOW, key)));
  assert.ok(byClass.size === 4);
  const days = new Set(Array.from({ length: 14 }, (_, day) => run(BIO, new Date(2026, 10, 1 + day, 9, 0))));
  assert.ok(days.size > 1, 'it changes with the day');
  const classes = new Set(Array.from({ length: 12 }, (_, index) => homeHeadlineFor({ pick: { id: 'class-' + index, name: 'Class number ' + index, code: 'CL ' + (100 + index) }, now: NOW, studentKey: 'student-7' }).title.replace(/Class number \d+/, 'X')));
  assert.ok(classes.size > 1, 'it changes with the class');
  assert.notEqual(headlineSeed('a', 'c1', '2026-11-18'), headlineSeed('a', 'c2', '2026-11-18'));
  assert.notEqual(headlineSeed('a', 'c1', '2026-11-18'), headlineSeed('a', 'c1', '2026-11-19'));
  assert.notEqual(headlineSeed('a', 'c1', '2026-11-18'), headlineSeed('b', 'c1', '2026-11-18'));
  assert.equal(headlineSeed('a', 'c1', '2026-11-18'), headlineSeed('a', 'c1', '2026-11-18'));
  // A neutral greeting is the day's greeting at any hour; a time-of-day one follows the clock.
  const neutral = key => { for (let n = 0; ; n += 1) if (seedOf(`${key}${n}`) % 4 >= 2) return `${key}${n}`; };
  const key = neutral('k');
  assert.equal(homeHeadlineFor({ now: new Date(2026, 10, 18, 6, 0), name: 'Jane', studentKey: key }).title, homeHeadlineFor({ now: new Date(2026, 10, 18, 21, 0), name: 'Jane', studentKey: key }).title);
});

test('the words follow the rules: sentence case, no exclamation marks, no emoji, no guilt or streaks', () => {
  const all = [];
  for (const key of SAMPLE.slice(0, 120)) {
    for (const hour of [2, 8, 14, 19]) all.push(homeHeadlineFor({ now: new Date(2026, 10, 18, hour), name: 'Jane', studentKey: key }));
    all.push(homeHeadlineFor({ pick: BIO, now: NOW, studentKey: key }));
    all.push(homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'Packback Discussion', due_at: at(20).toISOString() }] }, now: NOW, studentKey: key }));
    all.push(homeHeadlineFor({ pick: BIO, info: { exam: { title: 'Exam 3', date: '2026-11-20' }, plan: testPlan({ total: 9, new: 9, learning: 0, familiar: 0, mastered: 0, fading: 0 }, '2026-11-20', '2026-11-18') }, now: NOW, studentKey: key }));
  }
  for (const { title, line } of all) {
    for (const text of [title, line]) {
      assert.doesNotMatch(text, /!/, text);
      assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, text);
      assert.doesNotMatch(text, /streak|don't break|behind|miss(ed)? out|falling|only \d+ days|haven't/i, text);
    }
    assert.match(title, /^[A-Z]/, title);
    assert.doesNotMatch(title, /\b(?:What|Where|Want|Good|Up|Ready)\s+[A-Z][a-z]+\s+(?:are|in|your|another)\b/, 'sentence case: ' + title);
  }
});

test('class words: the picker\'s name, or its code when the name is long or missing', () => {
  assert.equal(classWords(BIO), 'Introduction to Biology');
  assert.equal(classWords({ name: 'Class', code: 'BIO 101' }), 'BIO 101');
  assert.equal(classWords({ name: 'Introduction to Comparative Government and Politics', code: 'POLS 201' }), 'POLS 201');
  assert.equal(classWords({ name: 'Calculus I', code: 'Calculus I' }), 'Calculus I');
  assert.equal(courseCode({ code: 'EH-102-136' }), 'EH 102');
  assert.equal(courseCode({ code: 'BUS 210' }), 'BUS 210');
  assert.equal(courseCode({ code: 'Calculus I' }), 'Calculus I');
  assert.equal(dayDiff('2026-11-18', '2026-11-21'), 3);
  assert.equal(dayDiff('2026-03-07', '2026-03-09'), 2, 'across the clocks changing');
});

test('a course code the title already starts with is not said twice', () => {
  assert.equal(assignmentName('NUR 220 Week 5 Discussion: Care of the Patient Receiving Anticoagulant Therapy', 'NUR 220'), 'Week 5 Discussion');
  assert.equal(assignmentName('NUR 220 Week 5 Discussion', 'NUR 220'), 'Week 5 Discussion');
  assert.equal(assignmentName('NUR-220: Week 5 Discussion', 'NUR 220'), 'Week 5 Discussion');
  assert.equal(assignmentName('A05 NUR 220 Week 5 Discussion', 'NUR 220'), 'Week 5 Discussion');
  assert.equal(assignmentName('NUR 210 Week 5 Discussion', 'NUR 220'), 'NUR 210 Week 5 Discussion', 'another class\'s code stays');
  assert.equal(assignmentName('NUR 220', 'NUR 220'), '', 'nothing left but the code');
  assert.equal(assignmentName('Week 5 Discussion', 'NUR 220'), 'Week 5 Discussion');
  const nur = { id: 'f-nur', name: 'Pharmacology', code: 'NUR 220' };
  const result = homeHeadlineFor({ pick: nur, info: { deadlines: [{ title: 'NUR 220 Week 5 Discussion: Care of the Patient Receiving Anticoagulant Therapy', due_at: at(20).toISOString() }] }, now: NOW });
  assert.equal(result.title, nb('Week 5 Discussion for NUR 220 is due Friday.'));
  assert.equal(homeHeadlineFor({ pick: nur, info: { deadlines: [{ title: 'NUR 220', due_at: at(20).toISOString() }] }, now: NOW }).title, nb('Your next assignment for NUR 220 is due Friday.'));
});

test('an assignment keeps its own case: no half-lowercased titles', () => {
  assert.equal(assignmentName('Visual Analysis Paper: Caravaggio\'s The Calling of Saint Matthew'), 'Visual Analysis Paper');
  assert.equal(assignmentName('Final Exam Review Worksheet — Chapters 12 through 18 (Pharmacology)'), 'Final Exam Review Worksheet');
  assert.equal(assignmentName('Close Reading: Toni Morrison\'s Beloved, Chapters 1-3'), 'Close Reading');
  assert.equal(assignmentName('Packback discussion'), 'Packback discussion');
  assert.equal(assignmentName('Lab report'), 'Lab report');
  // The Plan label's own wording (lib/homeText.mjs planTitle) is unchanged.
  assert.equal(planTitle('Packback Discussion'), 'Packback discussion');
});

test('a course code stays on one line: a no-break space between its department and number', () => {
  const nbsp = ' ';
  const result = homeHeadlineFor({ pick: BUS, info: { deadlines: [{ title: 'Packback Discussion', due_at: at(20).toISOString() }] }, now: NOW });
  assert.ok(result.title.includes(`BUS${nbsp}210`), JSON.stringify(result.title));
  assert.doesNotMatch(result.title, /BUS 210/);
  const exam = homeHeadlineFor({ pick: { id: 'f', name: 'Introduction to Comparative Government and Politics', code: 'POLS 201' }, info: { exam: { title: 'Midterm', date: '2026-11-20' } }, now: NOW });
  assert.equal(exam.title, `Friday is your POLS${nbsp}201 exam.`);
  assert.equal(homeHeadlineFor({ pick: { id: 'f', name: 'Class', code: 'ENG 220' }, now: NOW, studentKey: 'a' }).title.includes('ENG 220'), false, 'a class line too');
});

test('a cut name stops before a trailing small word or an open bracket', () => {
  assert.equal(shortenName('Essay 2: Unreliable Narrators in The Great Gatsby and Wuthering Heights'), 'Essay 2: Unreliable Narrators…');
  assert.equal(shortenName('Dynamic Programming (Knapsack, LCS, Edit Distance)'), 'Dynamic Programming…');
  assert.equal(shortenName('Implementing a Hash Table with Linear Probing for Collisions'), 'Implementing a Hash Table with Linear…');
  assert.equal(shortenName('Annotated Bibliography for the Harlem Renaissance Research Paper'), 'Annotated Bibliography for the Harlem…');
  assert.equal(shortenName('Reading Response on the Role of the Narrator in Modern Fiction'), 'Reading Response on the Role…', 'no trailing "of the"');
  for (const text of ['Essay 2: Unreliable Narrators in The Great Gatsby and Wuthering Heights', 'Dynamic Programming (Knapsack, LCS, Edit Distance)', 'Reading Response on the Role of the Narrator in Modern Fiction']) {
    const cut = shortenName(text);
    assert.ok(cut.length <= 40, cut);
    assert.doesNotMatch(cut, /\s(?:a|an|and|as|at|by|for|in|of|on|or|the|to|with)…$/i, cut);
    assert.doesNotMatch(cut, /\([^)]*…$/, cut);
  }
  assert.equal(shortenName('Quiz 4'), 'Quiz 4');
  assert.equal(shortenName('x'.repeat(60)).length, 40);
});

test('the first name: more titles go, an address or a placeholder is no name', () => {
  assert.equal(firstName('Sr. Maria Lopez'), 'Maria');
  assert.equal(firstName('Rev. John Adams'), 'John');
  assert.equal(firstName('Fr. Thomas Reilly'), 'Thomas');
  assert.equal(firstName('Sir Ian McKellen'), 'Ian');
  assert.equal(firstName('Sra. Elena Ruiz'), 'Sra', 'only the listed titles');
  for (const bad of ['jane.doe', 'jane_doe', 'jane.doe smith', 'User', 'user', 'New User', 'Student', 'Cordia Student', 'Test Student', 'Anonymous', 'Guest', 'null', 'undefined']) assert.equal(firstName(bad), '', bad);
  assert.equal(firstName('Jane Smith'), 'Jane');
  assert.equal(firstName('Mary-Kate O\'Neil'), 'Mary-Kate');
  assert.equal(firstName('Jean-Luc Picard'), 'Jean-Luc');
});

test('the headline changes when the clock does: the next 5:00, noon, 5 PM, 11 PM or midnight, or a deadline passing', () => {
  const wait = (date, info) => nextHeadlineChange(date, info);
  const minutes = ms => Math.round(ms / 60000);
  assert.equal(minutes(wait(new Date(2026, 10, 22, 22, 58))), 2, '22:58 -> 23:00');
  assert.equal(minutes(wait(new Date(2026, 10, 22, 23, 30))), 30, '23:30 -> midnight');
  assert.equal(minutes(wait(new Date(2026, 10, 22, 4, 30))), 30, '4:30 -> 5:00');
  assert.equal(minutes(wait(new Date(2026, 10, 22, 9, 0))), 180, '9:00 -> noon');
  assert.equal(minutes(wait(new Date(2026, 10, 22, 12, 0))), 300, 'noon -> 5 PM');
  assert.equal(minutes(wait(new Date(2026, 10, 22, 17, 0))), 360, '5 PM -> 11 PM');
  assert.equal(minutes(wait(new Date(2026, 10, 22, 0, 0))), 300, 'midnight -> 5:00');
  assert.ok(wait(new Date(2026, 10, 22, 22, 59, 59, 999)) >= 1, 'never zero');
  // A deadline that passes before the next boundary is a boundary too: its headline goes when it is due.
  const info = { deadlines: [{ title: 'Quiz', due_at: new Date(2026, 10, 22, 10, 0).toISOString() }, { title: 'Later', due_at: new Date(2026, 10, 22, 15, 0).toISOString() }] };
  assert.equal(minutes(wait(new Date(2026, 10, 22, 9, 0), info)), 60);
  assert.equal(minutes(wait(new Date(2026, 10, 22, 10, 30), info)), 90, 'noon comes first, the 3 PM deadline after');
  assert.equal(minutes(wait(new Date(2026, 10, 22, 9, 0), { deadlines: [{ title: 'No time', due_at: new Date(2026, 10, 22, 10, 0).toISOString(), all_day: true }] })), 180, 'an all-day item has no hour');
  // Each boundary really changes a time-of-day greeting.
  const key = (() => { for (let n = 0; ; n += 1) if (headlineSeed(`s${n}`, '', '2026-11-22') % 4 < 2) return `s${n}`; })();
  const say = (day, hour, minute) => homeHeadlineFor({ now: new Date(2026, 10, day, hour, minute), name: 'Jane', studentKey: key }).title;
  assert.notEqual(say(22, 22, 59), say(22, 23, 0));
  assert.equal(say(22, 23, 0), 'Up late, Jane?');
  assert.equal(say(22, 23, 59), say(22, 23, 0));
});

test('the home takes the headline from the picker, with no extra load, and fades it in 150ms', () => {
  const home = read('pages/home.js');
  const data = read('lib/homeData.js');
  const hero = read('components/HomeHero.js');
  const css = read('styles/system.css');
  assert.match(home, /pickedInfo = picked \? data\?\.byClass/);
  assert.match(home, /homeHeadlineFor\(\{[^}]*pick: picked[^}]*info: pickedInfo/);
  assert.match(home, /\[picked, data, clock\]/, 'worked out again when the class, the loaded data or the clock changes');
  assert.match(home, /nextHeadlineChange\(new Date\(\), pickedInfo\)/, 'a timer to the next change');
  assert.match(home, /addEventListener\('visibilitychange'/, 'checked again when the tab comes back');
  assert.match(home, /<HomeHero key="hero" title=\{headline\.title\} line=\{headline\.line\} clock=\{clock\} \/>/);
  assert.match(hero, /seen\.clock !== clock/, 'a change the clock made does not fade');
  // Every class's facts come with the home's own load; the picker's change asks for nothing.
  assert.match(data, /byClass/);
  assert.doesNotMatch(home, /apiFetch|loadHome\([^)]*classId/);
  assert.match(hero, /HERO_FADE_MS = 150/);
  assert.match(hero, /prefers-reduced-motion: reduce/);
  assert.match(hero, /lastInput\.keyboard \|\|/, 'a change made from the keyboard is instant');
  assert.match(hero, /aria-hidden="true"/, 'the fading copy is hidden from assistive tech');
  assert.match(css, /\.chat-home-copy\.is-entering \{[^}]*150ms/);
  assert.match(css, /\.chat-home-copy\.is-leaving \{[^}]*150ms/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{[\s\S]*?\.chat-home-copy\.is-entering, \.chat-home-copy\.is-leaving \{ animation: none; \}/);
});

test('round 2: a title and one word, or a title alone, is no first name', () => {
  for (const bad of ['Dr. Smith', 'Dr Smith', 'Ms.', 'Dr', 'Mr. Okafor', 'Prof. Dr. Lindqvist', 'Mrs', 'Sir Ian', 'Dr. Smith Jr.', 'Prof.', 'Professor']) assert.equal(firstName(bad), '', bad);
  assert.equal(firstName('Dr. Amara Okafor'), 'Amara');
  assert.equal(firstName('Ms. Jane Smith'), 'Jane');
  assert.equal(firstName('Prof. Dr. Amara Okafor'), 'Amara');
  assert.equal(firstName('Jane Smith Jr.'), 'Jane');
  assert.equal(firstName('Drew Carter'), 'Drew', 'a name that only starts like a title');
  assert.equal(firstName('Mia'), 'Mia');
});

test('round 2: a cut treats "[" like "(", and a bracket never leaves a stub', () => {
  assert.equal(shortenName('Dynamic Programming [Knapsack, LCS, Edit Distance]'), 'Dynamic Programming…');
  assert.equal(shortenName('Dynamic Programming (Knapsack, LCS, Edit Distance)'), 'Dynamic Programming…');
  for (const text of ['Lab (Something very long and detailed that goes on and on)', 'Lab [Something very long and detailed that goes on and on]', 'Quiz (Chapters one through five and the appendix)']) {
    const cut = shortenName(text);
    assert.notEqual(cut, 'Lab…', text);
    assert.notEqual(cut, 'Quiz…', text);
    assert.ok(cut.length > 12 && cut.length <= 40, `${text} -> ${cut}`);
    assert.ok(cut.startsWith(text.slice(0, 8)) && cut.endsWith('…'), cut);
  }
  assert.equal(shortenName('Lab (Short)'), 'Lab (Short)');
});

test('round 2: the old copy leaves when its animation ends, with a timer only as a fallback', () => {
  const hero = read('components/HomeHero.js');
  assert.match(hero, /onAnimationEnd=\{\(\) => dropPrevious\(previous\.key\)\}/, 'removed on animationend');
  assert.match(hero, /HERO_FALLBACK_MS = HERO_FADE_MS \+ 50/, 'a fallback a little longer than the fade');
  assert.match(hero, /setTimeout\(\(\) => dropPrevious\(previous\.key\), HERO_FALLBACK_MS\)/);
  assert.doesNotMatch(hero, /setTimeout\([^;]*HERO_FADE_MS\)/, 'no timer as short as the fade itself');
  assert.match(hero, /fade = [^;]*!quiet\(\)/, 'reduced motion: no old copy at all');
});

// Final round (Jude: "A class's headline uses only items linked to that class by id"). Everything below
// runs the home's own per-class build (lib/homeHeadline.mjs classFacts, which lib/homeData.js calls with
// what it loaded) and draws the headline from it.
const HOST = 'school.instructure.com';
const LINK = (id, host = HOST) => `https://${host}/courses/${id}/assignments/9`;
const TODAY = '2026-11-18';
const F_BIO = { id: 'f-bio', name: 'BIO 101: Introduction to Biology', class_id: 'cls-bio' };
const F_CHM = { id: 'f-chm', name: 'CHM 110: General Chemistry', class_id: 'cls-chm' };
const F_ENG = { id: 'f-eng', name: 'ENG 220: American Literature', class_id: 'cls-eng' };
const FOLDERS = [F_BIO, F_CHM, F_ENG];
const CANVAS = { connected: true, domain: HOST, courses: [
  { id: 2, code: 'BIO-101-002', class_id: 'cls-bio' }, { id: 3, code: 'CHM-110-001', class_id: 'cls-chm' }, { id: 4, code: 'ENG-220-001', class_id: 'cls-eng' }] };
const PICK = { BIO: { id: 'f-bio', name: 'Introduction to Biology', code: 'BIO 101' }, CHM: { id: 'f-chm', name: 'General Chemistry', code: 'CHM 110' }, ENG: { id: 'f-eng', name: 'American Literature', code: 'ENG 220' } };
const PLAIN = new RegExp(`^(?:What's next in|Picking up|Where were we in|Let's work on) `);
// The BIO review set, read in full by main's load (the one /guides/<id> read the home makes).
const REVIEW = { id: 'g-bio', title: 'Exam 3: review', folder_id: 'f-bio', flashcard_progress: { learn: { levels: {} } } };
const FULL_REVIEW = { ...REVIEW, quiz_questions: Array.from({ length: 12 }, (_, index) => ({ question: `What does step ${index} of mitosis do?`, options: ['a'], correct_index: 0 })) };
const CHM_EXAM = { id: 'canvas-9', title: 'Exam 3', course: 'CHM 110', type: 'exam', due_at: at(19, 10, 0).toISOString(), url: LINK(3) };
const BIO_EXAM = { id: 'canvas-1', title: 'Exam 3', course: 'BIO-101-002', type: 'exam', due_at: at(20, 10, 0).toISOString(), url: LINK(2) };

// The home as lib/homeData.js builds it from these lists: main's exam, plan and class name, and byClass.
function home({ guides = [REVIEW], exams = [], items = [], canvas = CANVAS, folders = FOLDERS } = {}) {
  const exam = nearestExam(guides, exams, TODAY);
  const examGuide = exam ? FULL_REVIEW : null;
  const plan = examGuide ? examPlan(examGuide, exam.date, TODAY) : null;
  const folderId = exam && guides.find(guide => guide.id === exam.guideId)?.folder_id;
  const folder = folderId && folders.find(item => item.id === folderId);
  const className = folder ? classLabel(folder.name).title || classLabel(folder.name).code || folder.name : '';
  return { exam, plan, className, byClass: classFacts({ folders, guides, exams, items, canvas, exam, examGuide, today: TODAY, now: NOW }) };
}
const draw = (data, pick) => homeHeadlineFor({ pick, info: pick ? data.byClass[pick.id] : null, home: data, now: NOW, name: 'Jane', studentKey: 'u1' });

test('BIO 101 with "Exam 3: review" and CHM 110\'s "Exam 3" tomorrow: BIO never shows CHM\'s exam or pace', () => {
  // With BIO's own "Exam 3" (Friday, linked to BIO's Canvas course): BIO shows its own date and its own pace.
  const both = home({ exams: [CHM_EXAM, BIO_EXAM] });
  assert.equal(both.exam.date, '2026-11-19', 'main\'s exam is still main\'s (the title match), for All classes');
  const bio = draw(both, PICK.BIO);
  assert.equal(bio.kind, 'exam');
  assert.equal(bio.title, 'Friday is your Introduction to Biology exam.');
  assert.equal(both.byClass['f-bio'].exam.date, '2026-11-20');
  const ownPace = homeHeadline({ title: 'Exam 3', date: '2026-11-20', daysLeft: 2 }, examPlan(FULL_REVIEW, '2026-11-20', TODAY), 'x').line;
  const chmPace = homeHeadline({ title: 'Exam 3', date: '2026-11-19', daysLeft: 1 }, both.plan, 'x').line;
  assert.notEqual(ownPace, chmPace);
  assert.equal(bio.line, ownPace, 'the pace to BIO\'s own date');
  assert.doesNotMatch(bio.title + bio.line, /Tomorrow/);
  // Without BIO's own exam: the plain class line, never CHM's exam or pace.
  const chmOnly = home({ exams: [CHM_EXAM] });
  const plain = draw(chmOnly, PICK.BIO);
  assert.equal(plain.kind, 'class');
  assert.match(plain.title, PLAIN);
  assert.equal(plain.line, '');
  assert.equal(chmOnly.byClass['f-bio'], undefined);
  // CHM has the exam, but no guide of its own for it: CHM's headline is its plain line too.
  assert.equal(draw(chmOnly, PICK.CHM).kind, 'class');
  // BIO's "Exam 3" with no id link (no Canvas link, only its course text): the plain class line.
  const unlinked = home({ exams: [CHM_EXAM, { ...BIO_EXAM, url: null }] });
  assert.equal(draw(unlinked, PICK.BIO).kind, 'class');
  assert.equal(draw(home({ exams: [{ ...BIO_EXAM, url: null, course: 'BIO 101' }] }), PICK.BIO).kind, 'class', 'a matching code alone links nothing');
});

test('a calendar event "Study session [CHM-110-01]" held in room "ENG 220": ENG 220 shows the plain class line, status working or failing', () => {
  const event = { id: 'ev-1', title: 'Study session', course: 'ENG 220', type: 'event', url: `https://${HOST}/calendar?event_id=5&include_contexts=course_3`, due_at: at(19, 18, 0).toISOString() };
  for (const canvas of [CANVAS, null, { connected: false, status: 'none' }]) {
    const data = home({ items: [event], canvas });
    const eng = draw(data, PICK.ENG);
    assert.equal(eng.kind, 'class', JSON.stringify(canvas));
    assert.match(eng.title, PLAIN);
    assert.deepEqual(data.byClass, {}, 'nobody\'s deadline');
    assert.equal(draw(data, PICK.CHM).kind, 'class');
  }
});

test('an assignment on another school\'s Canvas, or in a course Canvas does not list, whose code is the class\'s: the plain class line', () => {
  const cases = [
    { id: 'cc-1', title: 'Essay 2', course: 'ENG 220', type: 'assignment', url: LINK(4, 'cc.instructure.com'), due_at: at(19).toISOString() },
    { id: 'cc-2', title: 'Essay 2', course: 'ENG-220-001', type: 'assignment', url: LINK(77, 'cc.instructure.com'), due_at: at(19).toISOString() },
    { id: 'un-1', title: 'Essay 2', course: 'ENG 220', type: 'assignment', url: LINK(555), due_at: at(19).toISOString() },
    { id: 'un-2', title: 'Essay 2', course: 'ENG 220', type: 'assignment', url: `https://${HOST}@evil.com/courses/4/a`, due_at: at(19).toISOString() },
    { id: 'no-1', title: 'Essay 2 for ENG 220', course: 'ENG 220', type: 'assignment', url: null, due_at: at(19).toISOString() },
  ];
  for (const item of cases) {
    const data = home({ items: [item] });
    assert.equal(draw(data, PICK.ENG).kind, 'class', item.id);
    assert.match(draw(data, PICK.ENG).title, PLAIN);
    assert.deepEqual(data.byClass, {}, item.id);
  }
  // An empty course list from a good status: every Canvas link is unlisted.
  assert.deepEqual(home({ items: [{ ...cases[0], url: LINK(4) }], canvas: { ...CANVAS, courses: [] } }).byClass, {});
});

test('linked by id: by Canvas course id, by folder id; status unknown; an event linked by id is still not a deadline', () => {
  const essay = { id: 'a-1', title: 'Essay 2 [ENG-220-001]', course: 'whatever text', type: 'assignment', url: LINK(4), due_at: at(19).toISOString() };
  // By Canvas course id: a course on the connected school that Canvas lists, imported into this class.
  const data = home({ items: [essay] });
  assert.deepEqual(Object.keys(data.byClass), ['f-eng']);
  assert.equal(draw(data, PICK.ENG).title, nb('Essay 2 for ENG 220 is due tomorrow.'));
  assert.equal(linkedTo({ url: LINK(4) }, classIdentity(F_ENG, CANVAS.courses, 'SCHOOL.instructure.com')), true, 'the domain in any case');
  assert.equal(linkedTo({ url: 'https://SCHOOL.instructure.com:443/courses/4/x' }, classIdentity(F_ENG, CANVAS.courses, HOST)), true);
  assert.equal(linkedTo({ url: LINK(4) }, classIdentity(F_BIO, CANVAS.courses, HOST)), false, 'another class\'s course');
  assert.equal(linkedTo({ url: LINK(44) }, classIdentity(F_ENG, CANVAS.courses, HOST)), false, 'one digit more is another course');
  assert.equal(linkedTo({ url: LINK(4) }, classIdentity(F_ENG, CANVAS.courses, '')), false, 'no connected school');
  assert.equal(linkedTo({ url: LINK(2) }, classIdentity({ id: 'f-x', name: 'Genetics notes', class_id: 'cls-bio' }, CANVAS.courses, HOST)), true, 'two folders of one class both have its course');
  // By folder id (or class id) on the item itself.
  assert.equal(linkedTo({ folder_id: 'f-eng' }, classIdentity(F_ENG, null, '')), true);
  assert.equal(linkedTo({ class_id: 'cls-eng' }, classIdentity(F_ENG, null, '')), true);
  assert.equal(linkedTo({ folder_id: 'f-bio' }, classIdentity(F_ENG, CANVAS.courses, HOST)), false);
  assert.deepEqual(Object.keys(home({ items: [{ id: 'f-1', title: 'Reading log', type: 'assignment', folder_id: 'f-eng', due_at: at(19).toISOString() }], canvas: null }).byClass), ['f-eng']);
  // An exam's guide with Learn's own test date, sitting in the class's folder, is linked by folder id.
  const dated = { ...REVIEW, id: 'g-dated', title: 'Cell cycle', flashcard_progress: { learn: { test_date: '2026-11-21' } } };
  assert.equal(home({ guides: [dated], exams: [CHM_EXAM] }).byClass['f-bio'].exam.date, '2026-11-21');
  // Status unknown (the call failed, or sent no course list): a Canvas-linked item is no class's.
  for (const canvas of [null, { connected: false, status: 'none' }, { connected: true, domain: HOST, courses: 'x' }]) {
    assert.deepEqual(home({ items: [essay], exams: [BIO_EXAM], canvas }).byClass, {}, JSON.stringify(canvas));
    assert.equal(classIdentity(F_ENG, canvas && Array.isArray(canvas.courses) ? canvas.courses : null, HOST).unknown, true);
  }
  // A calendar event linked by id (its own folder, or a Canvas course link) is still not a deadline.
  const events = [
    { id: 'e-1', title: 'Office hours', type: 'event', folder_id: 'f-eng', due_at: at(19, 15, 0).toISOString() },
    { id: 'e-2', title: 'Review session', type: 'event', url: LINK(4), due_at: at(19, 16, 0).toISOString() },
  ];
  assert.deepEqual(classDeadlines(classIdentity(F_ENG, CANVAS.courses, HOST), events, NOW), []);
  assert.equal(draw(home({ items: events }), PICK.ENG).kind, 'class');
});

test('the per-class path matches nothing by code, title, room or event text', () => {
  const source = read('lib/homeHeadline.mjs');
  const code = text => text.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  const body = name => { const start = source.indexOf(`export function ${name}(`); assert.ok(start >= 0, name); return code(source.slice(start, source.indexOf('\n}\n', start))); };
  // Which class an item is in: ids, hosts and Canvas's list, and nothing else.
  for (const name of ['classIdentity', 'linkedTo']) {
    assert.doesNotMatch(body(name), /\.course\b|\bcode|title|\.name\b|location|room|codeKey|courseCodes|classShort|reviewSetFor|toLowerCase\(\)\.(?:includes|startsWith)/i, name);
  }
  const filter = body('classDeadlines').split('\n').find(line => line.includes('.filter('));
  assert.match(filter, /item\?\.type !== 'event'/);
  assert.match(filter, /linkedTo\(item, identity\)/);
  assert.doesNotMatch(filter, /title|course|code|name/);
  // The class's exams are its linked ones first; only then main's own exam logic (with the class's guides).
  assert.match(body('classFacts'), /nearestExam\(own, \(exams \|\| \[\]\)\.filter\(item => linkedTo\(item, identity\)\), today\)/);
  assert.doesNotMatch(body('classFacts'), /reviewSetFor|\.course\b|codeKey|courseCodes|classShort/);
  // The old text matchers are gone, from every file.
  const all = source + read('lib/homeData.js') + read('lib/homeText.mjs');
  for (const gone of ['codeKey', 'courseCodes', 'courseNumbers', 'sameClass', 'ownCodes', 'weakFromGuide', 'weakIdeas', 'weakIdea', 'WEAK_DAYS', 'classNameWords', 'withoutTerms', 'wordsName']) {
    assert.doesNotMatch(all, new RegExp(`\\b${gone}\\b`), `${gone} is gone`);
  }
  // The home hands null for a failed status or one with no courses array.
  assert.match(source, /canvas && Array\.isArray\(canvas\.courses\) \? canvas\.courses : null/);
});

test('All classes is main\'s headline: its exam headline when there is an exam this week, the greeting only when there is none', () => {
  // Main's fixture: "Exam 3: review" and an "Exam 3" on Friday.
  const data = home({ exams: [BIO_EXAM] });
  const main = homeHeadline(data.exam, data.plan, data.className);
  assert.equal(main.title, 'Friday is your Introduction to Biology exam.');
  assert.ok(main.line.length > 0);
  const all = draw(data, null);
  assert.deepEqual({ title: all.title, line: all.line }, main, 'the same text as main for the same data');
  assert.equal(all.kind, 'exam');
  // The reviewer's CHM/BIO fixture: main's own headline for All classes, whatever it says.
  const both = home({ exams: [CHM_EXAM, BIO_EXAM] });
  assert.deepEqual({ title: draw(both, null).title, line: draw(both, null).line }, homeHeadline(both.exam, both.plan, both.className));
  // No exam this week (none, or eight days out): the greeting.
  for (const exams of [[], [{ ...BIO_EXAM, due_at: at(26, 10, 0).toISOString() }]]) {
    const quiet = home({ exams });
    assert.equal(homeHeadline(quiet.exam, quiet.plan, quiet.className).title, EMPTY_HEADLINE);
    const greet = draw(quiet, null);
    assert.equal(greet.kind, 'greeting');
    assert.match(greet.title, /Jane/);
  }
  // The load keeps main's top-level fields, and the page hands them over.
  const source = read('lib/homeData.js');
  assert.match(source, /\n    exam,\n    plan,\n    className,\n/);
  assert.match(read('pages/home.js'), /homeHeadlineFor\(\{ pick: picked, info: pickedInfo, home: data,/);
});

test('request counts: the home asks for what main asks for, and picking a class asks for nothing', () => {
  const source = read('lib/homeData.js');
  const fetched = [...source.matchAll(/apiFetch\(('[^']*'(?: \+ encodeURIComponent\([^)]*\))?)\)/g)].map(match => match[1]);
  assert.deepEqual(fetched, ["'/calendar/connection'", "'/guides?fields=summary&limit=500'", "'/calendar/coursework'", "'/guides/' + encodeURIComponent(exam.guideId)"], 'main\'s four, and one guide read: main\'s exam');
  assert.equal((source.match(/'\/guides\/' \+/g) || []).length, 1, 'no per-class guide read');
  assert.doesNotMatch(source, /for \(const candidate|Promise\.all\(folders\.map\(async/);
  // Canvas's status is the one the app already holds (lib/canvas.js latestCanvasStatus, read with no request
  // and no expiry touched), or one shared read per tab session when none is held (heldCanvasStatus; the
  // sequences are in web/tests/canvas-status-held.test.mjs).
  assert.match(source, /safe\(Promise\.resolve\(heldCanvasStatus\(\)\)\)/);
  assert.doesNotMatch(source, /canvasStatus\(\)|\/canvas\/status/);
  const canvas = read('lib/canvas.js');
  const peek = canvas.slice(canvas.indexOf('export function latestCanvasStatus('), canvas.indexOf('\n}\n', canvas.indexOf('export function latestCanvasStatus(')));
  assert.match(peek, /statusCache && statusCache\.token === getToken\(\) \? statusCache\.promise : null/);
  assert.doesNotMatch(peek, /apiFetch|Date\.now|STATUS_TTL_MS|statusCache =/, 'no request, no expiry, no cache change');
  // The page works it out from the loaded data.
  assert.doesNotMatch(read('pages/home.js'), /apiFetch|loadHome\([^)]*classId/);
  // The browser check (tests/qa/home-headline-check.cjs) counts the real calls against main's.
});

test('a class\'s exam reads examPlan\'s pace and classLabel\'s name, only for the guide main\'s load read', () => {
  const data = home({ exams: [BIO_EXAM] });
  const info = data.byClass['f-bio'];
  assert.equal(info.className, 'Introduction to Biology');
  assert.deepEqual(info.plan, examPlan(FULL_REVIEW, '2026-11-20', TODAY));
  assert.equal(draw(data, { ...PICK.BIO, name: 'Class' }).title, 'Friday is your Introduction to Biology exam.', 'classLabel\'s name');
  // A class exam on a guide the load did not read in full: the date line, without a pace.
  const other = { id: 'g-chm', title: 'Exam 3: review', folder_id: 'f-chm' };
  const two = home({ guides: [REVIEW, other], exams: [BIO_EXAM, { ...CHM_EXAM, due_at: at(22, 10, 0).toISOString() }] });
  assert.equal(two.exam.guideId, 'g-bio');
  assert.equal(two.byClass['f-chm'].plan, undefined);
  const chm = draw(two, PICK.CHM);
  assert.deepEqual([chm.kind, chm.title, chm.line], ['exam', 'Sunday is your General Chemistry exam.', '']);
  assert.match(read('lib/homeText.mjs'), /const cut = text => String\(text \|\| ''\)\.slice\(0, TEXT_MAX_CHARS\)/, 'main\'s feed-text length cap is kept');
  assert.match(read('lib/homeText.mjs'), /export function withoutTrailingBracket/);
});

test('a calendar event is never a deadline by its id, even typed \'assignment\' and linked to the class\'s own Canvas course', () => {
  assert.equal(CALENDAR_EVENT_ID, 'event-calendar-event');
  const talk = { id: 'event-calendar-event-8812', title: 'Lab safety talk', type: 'assignment', url: LINK(4), due_at: at(19, 14, 0).toISOString() };
  const identity = classIdentity(F_ENG, CANVAS.courses, HOST);
  assert.equal(linkedTo(talk, identity), true, 'linked to ENG\'s own course');
  assert.deepEqual(classDeadlines(identity, [talk], NOW), []);
  const data = home({ items: [talk] });
  assert.deepEqual(data.byClass, {});
  assert.match(draw(data, PICK.ENG).title, PLAIN);
  // A Canvas assignment in the feed ("event-assignment-…") still is one.
  assert.deepEqual(classDeadlines(identity, [{ ...talk, id: 'event-assignment-55', title: 'Essay 2' }], NOW).map(item => item.id), ['event-assignment-55']);
  // And with the status unknown (nothing held yet), the plain line as before.
  assert.match(draw(home({ items: [{ ...talk, id: 'event-assignment-55' }], canvas: null }), PICK.ENG).title, PLAIN);
});
