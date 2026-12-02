// The home headline by class picker (FEEDBACK-BATCH-1 H1): the greeting for All classes, and for a
// picked class the exam, the deadline, the weak idea or a plain line, in that order; the same line
// for a student, class and day; the motion and the words' rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEADLINE_DAYS, WEAK_DAYS, canvasCourse, classDeadlines, classIdentity, classWords, codeKey, courseCode, dayDiff, dayPart, firstName, greeting, headlineSeed, homeHeadlineFor,
  assignmentName, nextHeadlineChange, sameClass, seedOf, shortenName, topicName, weakFromGuide, weakIdea,
} from '../lib/homeHeadline.mjs';
import { courseCodes, planTitle } from '../lib/homeText.mjs';
import { examPlan, examReadiness } from '../lib/examCountdown.mjs';
import { classLabel } from '../lib/classLabel.js';
import { fingerprint, testPlan } from '../lib/learnEngine.mjs';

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
  // The exam wins over a deadline and a weak idea.
  const busy = { ...info, deadlines: [{ title: 'Lab report', due_at: at(19).toISOString() }], weak: { title: 'Cell membranes', percent: 40, at: '2026-11-17' } };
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

// A guide whose Learn questions are `quizN` real questions; levels are { index: level } with a saved fingerprint.
const quizOf = count => Array.from({ length: count }, (_, index) => ({ question: `What is idea number ${index} in the reading`, options: [`answer ${index}`, 'b', 'c', 'd'], correct_index: 0 }));
function guideWith({ quiz, cards, levelsAt, stale = 0, title = 'Cardiac Pharmacology: review', day = '2026-11-17' }) {
  const questions = quizOf(quiz);
  const levels = {};
  levelsAt.forEach((level, index) => { levels[index] = { l: level, at: day, q: fingerprint(questions[index]) }; });
  for (let n = 0; n < stale; n += 1) levels[100 + n] = { l: 3, at: day, q: 'a question since edited out ' + n };
  return { id: 'g-cardiac', title, folder_id: 'f-nur', flashcard_count: cards, quiz_questions: questions, flashcard_progress: { learn: { levels } } };
}

test('a weak idea from Learn: the guide\'s topic name, never a raw question', () => {
  const levels = {
    0: { l: 1, at: '2026-11-17', q: 'what is the role of the cell membrane' },
    1: { l: 3, at: '2026-11-16', q: 'what organelle makes atp' },
    2: { l: 2, at: '2026-11-12', q: 'what is osmosis' },
    3: { l: 1, at: '2026-11-16', q: 'what does the nucleus store' },
  };
  const guide = { id: 'g-cells', title: 'Cell Structure and Transport: review', folder_id: 'f-bio', flashcard_count: 10, flashcard_progress: { learn: { levels } } };
  const found = weakIdea([guide], '2026-11-18');
  assert.deepEqual(found, { guideId: 'g-cells', title: 'Cell Structure and Transport', at: '2026-11-17' }, 'the list summary names the guide; its readiness is read from the guide itself');
  const result = homeHeadlineFor({ pick: BIO, info: { weak: { ...found, percent: 18 } }, now: NOW });
  assert.deepEqual(result, { title: 'Want another look at Cell Structure and Transport?', line: nb('18% ready in BIO 101'), kind: 'weak' });
  assert.ok(!Object.values(levels).some(entry => result.title.includes(entry.q)), 'no raw question');
  // No readiness (the guide could not be read): the headline stands without a number.
  assert.deepEqual(homeHeadlineFor({ pick: BIO, info: { weak: found }, now: NOW }), { title: 'Want another look at Cell Structure and Transport?', line: '', kind: 'weak' });
});

test('the weak idea\'s "% ready" is Learn\'s own number: only ideas that are current questions count', () => {
  const today = '2026-11-18';
  // The reviewer's four cases: the same counts, fewer questions than cards, more questions than cards, and
  // saved levels for questions since edited out. The home must say what Learn says.
  const cases = [
    guideWith({ quiz: 20, cards: 20, levelsAt: [1, 1, 3, 3, 3, 3, 2, 2] }),
    guideWith({ quiz: 12, cards: 20, levelsAt: [1, 1, 3, 3, 3, 3, 2, 2] }),
    guideWith({ quiz: 20, cards: 12, levelsAt: [1, 1, 3, 3, 3, 3, 2, 2, 3, 3, 3, 3, 3] }),
    guideWith({ quiz: 20, cards: 20, levelsAt: [1, 1, 2, 2], stale: 6 }),
  ];
  for (const guide of cases) {
    const learn = examReadiness(guide.quiz_questions, guide.flashcard_progress.learn, today);
    assert.equal(weakFromGuide(guide, today).percent, learn, `${guide.quiz_questions.length} questions, ${guide.flashcard_count} cards`);
  }
  assert.deepEqual(cases.map(guide => weakFromGuide(guide, today).percent), [27, 44, 52, 7], 'Learn\'s numbers, not the card count\'s');
  // The recent miss must be a current question: a stale entry at Learning is not a weak idea.
  const stale = guideWith({ quiz: 6, cards: 6, levelsAt: [3, 3], stale: 0 });
  stale.flashcard_progress.learn.levels[50] = { l: 1, at: '2026-11-17', q: 'edited out' };
  assert.equal(weakFromGuide(stale, today), null);
  assert.equal(weakFromGuide({ title: 'No questions', flashcard_progress: { learn: { levels: {} } } }, today), null);
  assert.equal(weakFromGuide(null, today), null);
  // A mastered idea left five days or more fades back to Familiar, as in Learn.
  const fading = guideWith({ quiz: 10, cards: 10, levelsAt: [1, 3, 2, 1] });
  fading.flashcard_progress.learn.levels[1].at = '2026-11-10';
  assert.equal(weakFromGuide(fading, today).percent, examReadiness(fading.quiz_questions, fading.flashcard_progress.learn, today));
  assert.equal(weakFromGuide(fading, today).at, '2026-11-17');
  // The home reads the weak guide in its own load, as it does the exam's; Learn's questions and numbers decide.
  const data = read('lib/homeData.js');
  assert.match(data, /weakFromGuide\(/);
  assert.match(data, /apiFetch\('\/guides\/' \+ encodeURIComponent\(candidate\.guideId\)\)/);
});

test('a weak idea needs a recent miss: older than a week, or nothing at Learning, is not one', () => {
  const guide = levels => ({ id: 'g', title: 'Photosynthesis', flashcard_count: 8, flashcard_progress: { learn: { levels } } });
  assert.equal(weakIdea([guide({ 0: { l: 1, at: '2026-11-10', q: 'a' } })], '2026-11-18'), null, 'eight days ago');
  assert.ok(weakIdea([guide({ 0: { l: 1, at: '2026-11-11', q: 'a' } })], '2026-11-18'), 'seven days ago');
  assert.equal(weakIdea([guide({ 0: { l: 3, at: '2026-11-17', q: 'a' }, 1: { l: 2, at: '2026-11-17', q: 'b' } })], '2026-11-18'), null, 'nothing at Learning');
  assert.equal(weakIdea([{ id: 'g', title: 'No Learn yet', flashcard_count: 5, flashcard_progress: { known: [0] } }], '2026-11-18'), null);
  assert.equal(weakIdea([], '2026-11-18'), null);
  assert.equal(WEAK_DAYS, 7);
  // Of two guides, the one missed most recently.
  const older = { ...guide({ 0: { l: 1, at: '2026-11-14', q: 'a' } }), id: 'older', title: 'Older topic' };
  const newer = { ...guide({ 0: { l: 1, at: '2026-11-17', q: 'a' } }), id: 'newer', title: 'Newer topic' };
  assert.equal(weakIdea([older, newer], '2026-11-18').guideId, 'newer');
  // A saved copy from yesterday is checked again when drawn: a miss from nine days ago is not shown.
  assert.notEqual(homeHeadlineFor({ pick: BIO, info: { weak: { title: 'Old', percent: 10, at: '2026-11-09' } }, now: NOW }).kind, 'weak');
});

test('deadline beats weak idea; with neither (or an exam out of range) one of four class lines, no line under it', () => {
  const info = { deadlines: [{ title: 'Lab report', due_at: at(19).toISOString() }], weak: { title: 'Cell membranes', percent: 40, at: '2026-11-17' } };
  assert.equal(homeHeadlineFor({ pick: BIO, info, now: NOW }).kind, 'deadline');
  assert.equal(homeHeadlineFor({ pick: BIO, info: { weak: info.weak }, now: NOW }).kind, 'weak');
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
    all.push(homeHeadlineFor({ pick: BIO, info: { weak: { title: 'Cell structure', percent: 31, at: '2026-11-17' } }, now: NOW, studentKey: key }));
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
  assert.equal(topicName('Midterm: Review'), 'Midterm');
  assert.equal(dayDiff('2026-11-18', '2026-11-21'), 3);
  assert.equal(dayDiff('2026-03-07', '2026-03-09'), 2, 'across the clocks changing');
});

// A Canvas item is a class's by its Canvas course id or its exact course code, and by nothing else
// (Jude's decision: a wrong class in the headline is worse than none).
const ITEM_LINK = 'https://school.instructure.com/courses/4411/assignments/9';
const MUSIC = classIdentity({ name: 'MUL 101 MUL-101-102: Introduction to Music', class_id: 'c-mus' },
  [{ id: 4411, code: 'MUL-101-102', class_id: 'c-mus' }, { id: 5522, code: 'BUS-210-004', class_id: 'c-bus' }], 'school.instructure.com');

test('a class is told from a Canvas item by the Canvas course id or the exact course code, nothing else', () => {
  // Canvas course id: the course imported into the class, through the link on the item.
  assert.equal(sameClass({ url: ITEM_LINK, course: 'something else' }, MUSIC), true);
  assert.equal(sameClass({ url: 'https://school.instructure.com/courses/5522/assignments/9' }, MUSIC), false, 'another course of the same school');
  assert.equal(sameClass({ url: 'https://other.instructure.com/courses/4411/assignments/9' }, MUSIC), false, 'the same number at another Canvas');
  assert.equal(sameClass({ url: 'https://school.instructure.com/courses/44110/assignments/9' }, MUSIC), false, 'one digit more is another course');
  assert.equal(sameClass({ url: 'https://school.instructure.com/calendar?event=4411' }, MUSIC), false);
  assert.equal(sameClass({ url: ITEM_LINK }, classIdentity({ name: 'Music', class_id: 'c-other' }, [{ id: 4411, class_id: 'c-mus' }])), false, 'a class with no Canvas course is not that course');
  assert.equal(sameClass({ url: ITEM_LINK }, classIdentity({ name: 'Music' }, [{ id: 4411, class_id: null }])), false);
  // Exact course code: only case, spaces and hyphens are set aside.
  const NUR = classIdentity({ name: 'NUR 220: Adult Health' });
  for (const course of ['NUR 220', 'nur-220', 'NUR220', 'Nur  220', ' NUR-220 ']) assert.equal(sameClass({ course }, NUR), true, `${course} is NUR 220`);
  for (const course of ['NUR 2200', 'NUR 22', 'NUR 220L', 'NUR-220-01', 'NUR 210', 'NU 220', 'NUR 220 Adult Health', 'Adult Health', '', undefined]) assert.equal(sameClass({ course }, NUR), false, `${course} is not NUR 220`);
  // A class with Canvas courses has their codes and never its name's; a class without them has the codes its name starts with.
  assert.deepEqual(MUSIC.codes, ['mul 101 102']);
  assert.equal(sameClass({ course: 'MUL-101-102' }, MUSIC), true);
  assert.equal(sameClass({ course: 'mul 101' }, MUSIC), false, 'the name\'s code does not count once Canvas courses are in the class');
  assert.deepEqual(classIdentity({ name: 'MUL 101 MUL-101-102: Introduction to Music' }).codes, ['mul 101', 'mul 101 102']);
  assert.equal(sameClass({ course: 'mul 101' }, classIdentity({ name: 'MUL 101 MUL-101-102: Introduction to Music' })), true);
  assert.equal(sameClass({ course: 'MUL-101-104' }, MUSIC), false, 'another section is another code');
  assert.equal(sameClass({ course: 'BUS 210' }, classIdentity({ name: 'Business Ethics', class_id: 'c-bus' }, [{ id: 5522, code: 'BUS 210', class_id: 'c-bus' }])), true, 'the code on Canvas\'s course');
  assert.deepEqual(classIdentity({ name: 'Fall 2026 Biology: Week 5 Lab 101' }).codes, [], 'a term, a week or a lab number is not a code');
  assert.equal(sameClass({ course: 'BIO-101-002' }, classIdentity({ name: 'BIO 1010' })), false, 'one number off is another class');
  assert.equal(sameClass({ course: 'BIO-101-002' }, classIdentity({ name: 'Biology' })), false);
  assert.equal(sameClass({ course: 'BUS-210-004' }, classIdentity({ name: 'BUS 210' })), false, 'a section code is not its department and level');
  assert.equal(sameClass(undefined, undefined), false);
  assert.equal(sameClass({}, classIdentity({})), false);
  // The words are never compared: every pair that used to match by name, and every look-alike, is no match.
  const PAIRS = [
    ['Calculus I', 'Calculus II'], ['Calculus II', 'Calculus I'], ['Adult Health I', 'Adult Health II'], ['Spanish I', 'Spanish II'],
    ['History', 'Art History'], ['Chemistry', 'Organic Chemistry'], ['Ethics', 'Business Ethics'], ['Nursing Pharmacology', 'Nursing'], ['Biology Lab', 'Biology'],
    ['Biology - Lab', 'Biology - Lecture'], ['Biology (Lab)', 'Biology (Lecture)'], ['Art History: Renaissance', 'Art History: Modern'], ['Nursing - Pharmacology', 'Nursing - Fundamentals'],
    ['Business Law - Contracts', 'Business Law - Torts'], ['Spanish - 1', 'Spanish - 2'], ['Biology Lab 101', 'Biology Lab 102'], ['Biology - 2035', 'Biology - 2036'],
    // Once the same class, by its words (a term or a section the other leaves out), now not matched.
    ['Calculus II: Section 2', 'Calculus II'], ['Business Ethics (Section 02)', 'Business Ethics'], ['SP25 Adult Health II', 'Adult Health II'],
    ['Adult Health II - Fall 2026', 'Adult Health II'], ['Biology 2026FA', 'Biology'], ['Art History: Fall 2026, Section 2', 'Art History'],
    ['Calculus I', 'MATH 101 Calculus I'], ['Calculus I', 'MATH 102 Calculus II'], ['Introduction to Music', 'MUL 101 MUL-101-102: Introduction to Music'],
    ['Calculus I', 'Calculus I'], ['calculus i', 'Calculus I'], ['Introduction to Music', 'Introduction to Music'],
  ];
  assert.ok(PAIRS.length >= 25);
  for (const [course, name] of PAIRS) {
    assert.equal(sameClass({ course }, classIdentity({ name })), false, `${course} / ${name} is no match`);
    assert.equal(sameClass({ course: name }, classIdentity({ name: course })), false, `${name} / ${course} is no match`);
  }
  assert.equal(sameClass({ course: 'MUL-101-102' }, classIdentity({ name: 'MUL 101 MUL-101-102: Introduction to Music' })), true, 'the code written in the name');
  assert.equal(sameClass({ course: 'BUS 210' }, classIdentity({ name: 'BUS 210' })), true);
  assert.equal(canvasCourse('https://School.Instructure.com/courses/77/assignments/3')?.id, '77');
  assert.equal(canvasCourse('javascript:alert(1)//courses/77/'), null);
  assert.equal(codeKey('NUR 220'), codeKey('nur-220'));
  assert.equal(codeKey('NUR220'), codeKey('NUR 220'));
  assert.notEqual(codeKey('CS-101-1'), codeKey('CS 1011'));
});

test('a class\'s deadlines are the Canvas items in it, soonest first, and never another class\'s', () => {
  const items = [
    { id: 'a', title: 'Essay', course: 'BUS-210-004', due_at: at(20).toISOString() },
    { id: 'b', title: 'Lab', course: 'BIO-101-002', due_at: at(19).toISOString() },
    { id: 'c', title: 'Quiz', course: 'BUS 210', due_at: at(19).toISOString(), all_day: true },
    { id: 'd', title: 'Old', course: 'BUS-210', due_at: at(10).toISOString() },
    { id: 'e', title: 'Read', course: 'Business Ethics', due_at: at(19).toISOString(), url: 'https://school.instructure.com/courses/5522/assignments/1' },
    { id: 'f', title: 'Report', course: 'Introduction to Music', due_at: at(19).toISOString(), url: 'https://school.instructure.com/courses/4411/assignments/2' },
  ];
  const bus = classIdentity({ name: 'BUS 210 Business Ethics', class_id: 'c-bus' }, [{ id: 5522, code: 'BUS-210-004', class_id: 'c-bus' }], 'school.instructure.com');
  assert.deepEqual(classDeadlines(bus, items, NOW).map(item => item.id), ['e', 'a'], 'by Canvas id or its Canvas course\'s code, soonest first, past ones left out');
  const byName = classIdentity({ name: 'BUS 210 Business Ethics' });
  assert.deepEqual(classDeadlines(byName, items, NOW).map(item => item.id), ['c'], 'without Canvas courses, the code the name starts with');
  assert.equal(classDeadlines(byName, items, NOW)[0].all_day, true);
  assert.deepEqual(classDeadlines(classIdentity({ name: 'Chemistry' }), items, NOW), [], 'a class that matches nothing has no deadlines');
  assert.deepEqual(classDeadlines(classIdentity({ name: 'Business Ethics' }), items, NOW), [], 'its name alone matches nothing');
  // Nothing matches: the headline is the plain class line, never another class's deadline.
  const none = homeHeadlineFor({ pick: BUS, info: { deadlines: classDeadlines(classIdentity({ name: 'Business Ethics' }), items, NOW) }, now: NOW });
  assert.equal(none.kind, 'class');
  assert.doesNotMatch(none.title + none.line, /due/i);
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
  const weak = homeHeadlineFor({ pick: BIO, info: { weak: { title: 'Cells', percent: 20, at: '2026-11-17' } }, now: NOW });
  assert.equal(weak.line, `20% ready in BIO${nbsp}101`);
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

test('final round: the home matches Canvas items by id or exact code only, and still carries V1\'s context line', () => {
  const data = read('lib/homeData.js');
  assert.match(data, /safe\(canvasStatus\(\)\)/, 'which Canvas courses are in which class');
  assert.match(data, /classDeadlines\(classIdentity\(folder, canvas && Array\.isArray\(canvas\.courses\) \? canvas\.courses : null, canvas\?\.domain, folders\), items\)/, 'every class, so a shared code names none');
  assert.doesNotMatch(data, /classDeadlines\(folder\.name/, 'a class name is never what matches');
  assert.match(data, /soonestExam\(/, 'V1\'s context line still has its nearest exam');
  assert.match(data, /\n    nextExam,\n/);
  assert.match(read('pages/home.js'), /contextLine\(data\?\.nextExam\)/);
  const headline = read('lib/homeHeadline.mjs');
  const text = read('lib/homeText.mjs');
  for (const gone of ['classNameWords', 'withoutTerms', 'wordsName']) {
    assert.doesNotMatch(headline + text, new RegExp(gone), `${gone} is gone`);
  }
});

// Round 3 (the final review's probes, cards/rook-h1final/probe.mjs): when in doubt, no match.
const HOST = 'school.instructure.com';
const matches = (folder, courses, item, classes = []) => sameClass(item, classIdentity(folder, courses, HOST, classes));

test('round 3: a link to a course Canvas knows decides by that id alone, and a code two classes share names neither', () => {
  const lecture = { id: 'f-a', name: 'CHEM 101 Lecture', class_id: 'A' };
  const lab = { id: 'f-b', name: 'CHEM 101 Lab', class_id: 'B' };
  const courses = [{ id: 11, code: 'CHEM 101', class_id: 'A' }, { id: 22, code: 'CHEM 101', class_id: 'B' }];
  const labItem = { course: 'CHEM 101', url: `https://${HOST}/courses/22/assignments/5` };
  assert.equal(matches(lecture, courses, labItem), false, 'the lab course\'s link is not the lecture\'s, whatever its code');
  assert.equal(matches(lab, courses, labItem), true);
  assert.equal(matches(lecture, courses, { course: 'CHEM 101' }), false, 'a code two classes hold, without a link, names neither');
  assert.equal(matches(lab, courses, { course: 'CHEM 101' }), false);
  assert.equal(matches({ name: 'NUR 220 Adult Health', class_id: 'A' }, [{ id: 7, code: 'NUR 220', class_id: 'B' }], { course: 'NUR 220', url: `https://${HOST}/courses/7/assignments/1` }), false, 'the link names another class\'s course');
  assert.equal(matches({ name: 'NUR 220 Adult Health', class_id: 'A' }, [{ id: 7, code: 'NUR 220', class_id: null }], { course: 'NUR 220', url: `https://${HOST}/courses/7/assignments/1` }), false, 'a course in no class is no class\'s');
  // Shared by the names of two classes with no Canvas courses (two folders, both "BIO 101 ...").
  const one = { id: 'f-1', name: 'BIO 101 Lecture' }, two = { id: 'f-2', name: 'BIO 101 Lab' };
  assert.equal(matches(one, [], { course: 'BIO 101' }, [one, two]), false);
  assert.equal(matches(two, [], { course: 'BIO 101' }, [one, two]), false);
  assert.equal(matches(one, [], { course: 'BIO 101' }, [one, { id: 'f-3', name: 'BIO 102' }]), true, 'a code only this class holds');
  assert.equal(matches(one, [], { course: 'BIO 101' }, [{ ...one }, { id: 'f-3', name: 'BIO 102' }]), true, 'the same folder as a copy is not another class');
  // Shared between one class's name and another's Canvas course.
  assert.equal(matches({ id: 'f-1', name: 'HIST 210 Modern Europe' }, [{ id: 8, code: 'HIST 210', class_id: 'B' }], { course: 'HIST 210' }), false);
  // A link elsewhere, or to a course Canvas does not list, falls back to the code.
  assert.equal(matches({ name: 'Biology', class_id: 'A' }, [{ id: 5, code: 'BIO 101', class_id: 'A' }], { course: '', url: 'https://other.instructure.com/courses/5/assignments/1' }), false);
  assert.equal(matches({ name: 'Biology', class_id: 'A' }, [{ id: 5, code: 'BIO 101', class_id: 'A' }], { course: 'BIO 101', url: 'https://other.instructure.com/courses/5/assignments/1' }), true);
  assert.equal(matches({ name: 'Biology', class_id: 'A' }, [{ id: 5, code: 'BIO 101', class_id: 'A' }], { course: 'X', url: `https://${HOST}@evil.com/courses/5` }), false, 'the host the browser would open');
  assert.equal(matches({ name: 'X' }, [{ id: 9, code: 'X 100', class_id: null }], { course: 'X 100', url: `https://${HOST}/courses/9` }), false);
  assert.equal(matches({ name: 'X', class_id: 3 }, [{ id: 9, code: 'ZZ 100', class_id: '3' }], { course: '', url: `https://${HOST}/courses/9/x` }), true, 'a class id as a number or a string');
  assert.equal(matches({ name: 'X', class_id: 'A' }, [{ id: 12, code: 'Q', class_id: 'A' }], { course: '', url: `https://${HOST}/courses/123` }), false);
  // The end to end: the lab's deadline never reaches the lecture's headline.
  const items = [{ id: 'x', title: 'Lab report 3', course: 'CHEM 101', url: `https://${HOST}/courses/22/assignments/5`, due_at: at(19).toISOString() }];
  const folders = [lecture, lab];
  assert.deepEqual(classDeadlines(classIdentity(lecture, courses, HOST, folders), items, NOW), []);
  assert.deepEqual(classDeadlines(classIdentity(lab, courses, HOST, folders), items, NOW).map(item => item.id), ['x']);
  const head = homeHeadlineFor({ pick: { id: 'f-a', name: 'CHEM 101 Lecture', code: 'CHEM 101' }, info: { deadlines: classDeadlines(classIdentity(lecture, courses, HOST, folders), items, NOW) }, now: NOW });
  assert.equal(head.kind, 'class');
});

test('round 3: a class\'s codes come only from the start of its name, or only from its Canvas courses', () => {
  assert.equal(matches({ name: 'BIO 201 Genetics (prereq BIO 101)' }, [], { course: 'BIO 101' }), false);
  assert.equal(matches({ name: 'BIO 201 Genetics (prereq BIO 101)' }, [], { course: 'BIO 201' }), true);
  assert.equal(matches({ name: 'NUR 310 Pharmacology (was NUR 210)' }, [], { course: 'NUR 210' }), false);
  assert.equal(matches({ name: 'HIST 210 / WGS 210 Gender History' }, [], { course: 'WGS 210' }), true, 'cross-listed codes at the start');
  assert.equal(matches({ name: 'MATH 1010 and MATH 1020 combined' }, [], { course: 'MATH 1020' }), false);
  assert.equal(matches({ name: 'SP26 BIO-101-02 Intro' }, [], { course: 'BIO-101-02' }), false, 'not at the start');
  assert.equal(matches({ name: 'Intro to CS 101' }, [], { course: 'CS 101' }), false);
  assert.equal(matches({ name: 'Intro to CS 101' }, [], { course: 'TO CS 101' }), false);
  assert.equal(matches({ name: 'ART HIST 210' }, [], { course: 'ART 210' }), false);
  assert.equal(matches({ name: 'NUR 220 Adult Health', class_id: 'A' }, [{ id: 3, code: 'NUR-220-01', class_id: 'A' }], { course: 'NUR 220' }), false, 'with Canvas courses, never the name');
  assert.equal(matches({ name: 'NUR 220 Adult Health', class_id: 'A' }, [{ id: 3, code: 'NUR-220-01', class_id: 'A' }], { course: 'nur-220-01' }), true);
  assert.deepEqual(courseCodes('MUL 101 MUL-101-102: Introduction to Music'), ['MUL 101', 'MUL-101-102']);
  assert.deepEqual(courseCodes('BIO 201 Genetics (prereq BIO 101)'), ['BIO 201']);
  assert.deepEqual(courseCodes('NUR 220 Adult Health 2025'), ['NUR 220']);
  for (const name of ['SP26 BIO-101-02 Intro', 'Intro to CS 101', 'Chem 2 after Chem 101', 'Fall 2026 Biology', '']) assert.deepEqual(courseCodes(name), [], name);
  // Words never match, a name's own code inside other text never matches.
  assert.equal(matches({ name: 'Calculus I' }, [], { course: 'Calculus II' }), false);
  assert.equal(matches({ name: 'Calculus I' }, [], { course: 'Calculus I' }), false);
  assert.equal(matches({ name: 'NUR 220' }, [], { course: 'NUR 220 Adult Health' }), false);
  assert.equal(matches({ name: 'ENG 101 Comp' }, [], { course: 'ENG-101-004' }), false);
  assert.equal(matches({ name: 'ENG 101 Comp' }, [], { course: 'eng-101' }), true);
  assert.equal(matches({ name: 'ENG 101' }, [], { course: '' }), false);
});

test('round 3: a code is compared by its parts, so a level and a section never run together', () => {
  for (const [a, b] of [['NUR 220', 'nur-220'], ['NUR 220', 'NUR220'], ['NUR 220', ' Nur  -  220 '], ['MUL-101-102', 'mul 101 102']]) assert.equal(codeKey(a), codeKey(b), `${a} = ${b}`);
  for (const [a, b] of [['CS-101-1', 'CS 1011'], ['MATH-1010-04', 'MATH-101-004'], ['BIO 101L', 'BIO 101'], ['NUR_220', 'NUR 220'], ['NUR.220', 'NUR 220'], ['NUR–220', 'NUR 220'], ['NUR 2201', 'NUR 220 1']]) assert.notEqual(codeKey(a), codeKey(b), `${a} != ${b}`);
  assert.equal(matches({ name: 'CS 1011 Data Structures' }, [], { course: 'CS-101-1' }), false);
  assert.equal(matches({ name: 'MATH-1010-04 College Algebra' }, [], { course: 'MATH-101-004' }), false);
  assert.equal(matches({ name: 'BUS 210 Ethics' }, [], { course: 'BUS-210-004' }), false);
  assert.equal(matches({ name: 'BUS-210-004 Ethics' }, [], { course: 'BUS 210' }), false);
  assert.equal(matches({ name: 'BIO 101 Lecture' }, [], { course: 'BIO 101L' }), false);
  assert.equal(matches({ name: 'NUR_220 Adult' }, [], { course: 'NUR 220' }), false);
  assert.equal(matches({ name: 'NUR 220' }, [], { course: 'NUR.220' }), false);
  assert.equal(matches({ name: 'NUR 220' }, [], { course: 'NUR–220' }), false);
});

// Round 4 (Jude's decision (a)): an item is a class's only by its Canvas course id, or by an exact course code
// only that class holds. When Canvas's status is unknown (null: the call failed or timed out), an item with a
// Canvas /courses/ link is no class's, and its code is not tried.
// The exact rule: codeKey (lib/homeHeadline.mjs): case ignored, any run of spaces or hyphens one separator,
// letters written straight onto digits split there ("NUR220" = "NUR 220"). Nothing else is set aside.
const LINK = id => `https://${HOST}/courses/${id}/assignments/9`;
const BIOLOGY = { id: 'f-bio', name: 'Biology', class_id: 'A' };
const BIO_COURSES = [{ id: 5, code: 'BIO 101', class_id: 'A' }, { id: 6, code: 'CHM 110', class_id: 'B' }];

test('round 4: by Canvas course id, or by an exact code, and nothing else', () => {
  assert.equal(matches(BIOLOGY, BIO_COURSES, { course: 'whatever', url: LINK(5) }), true, 'the id of a course imported into this class');
  assert.equal(matches(BIOLOGY, BIO_COURSES, { course: 'BIO 101', url: LINK(6) }), false, 'the id of another class\'s course, whatever the code');
  assert.equal(matches(BIOLOGY, BIO_COURSES, { course: 'bio-101' }), true, 'an exact code, no link');
  assert.equal(matches(BIOLOGY, BIO_COURSES, { course: 'Biology' }), false, 'a name is not a code');
});

test('round 4: Canvas status unknown and a /courses/ link: no class, and no fallback to the code', () => {
  for (const unknown of [null, undefined]) {
    const id = classIdentity({ id: 'f-nur', name: 'NUR 220 Adult Health', class_id: 'A' }, unknown, HOST);
    assert.equal(sameClass({ course: 'NUR 220', url: LINK(5) }, id), false, 'the code matches, the link says Canvas: still no');
    assert.equal(sameClass({ course: 'NUR 220', url: `https://${HOST}/courses/5` }, id), false);
    assert.equal(sameClass({ course: 'NUR 220', url: 'https://other.instructure.com/courses/5/assignments/1' }, id), false, 'any host');
    // Without a link, only an exact code.
    assert.equal(sameClass({ course: 'NUR 220' }, id), true);
    assert.equal(sameClass({ course: 'nur-220', url: `https://${HOST}/calendar?event=1` }, id), true, 'a link that names no course is no Canvas course');
    assert.equal(sameClass({ course: 'NUR 2200' }, id), false);
    assert.equal(sameClass({ course: 'Adult Health' }, id), false);
  }
  // End to end: the headline is the plain class line, with no deadline from any class.
  const items = [{ id: 'x', title: 'Case study', course: 'NUR 220', url: LINK(5), due_at: at(19).toISOString() }];
  const folder = { id: 'f-nur', name: 'NUR 220 Adult Health', class_id: 'A' };
  const deadlines = classDeadlines(classIdentity(folder, null, HOST, [folder]), items, NOW);
  assert.deepEqual(deadlines, []);
  assert.equal(homeHeadlineFor({ pick: { id: 'f-nur', name: 'Adult Health', code: 'NUR 220' }, info: { deadlines }, now: NOW }).kind, 'class');
  // The same item once the status is known and the course is imported into the class.
  const known = classDeadlines(classIdentity(folder, [{ id: 5, code: 'NUR-220-01', class_id: 'A' }], HOST, [folder]), items, NOW);
  assert.deepEqual(known.map(item => item.id), ['x']);
  // An empty list from a good status is a known status, not an unknown one.
  assert.equal(classIdentity(folder, [], HOST).unknown, false);
  assert.equal(classIdentity(folder, null, HOST).unknown, true);
  // The home hands null for a failed status or one with no courses array.
  assert.match(read('lib/homeData.js'), /canvas && Array\.isArray\(canvas\.courses\) \? canvas\.courses : null/);
});

test('round 4: a code two classes hold matches neither, with or without a link', () => {
  const lecture = { id: 'f-a', name: 'CHEM 101 Lecture', class_id: 'A' }, lab = { id: 'f-b', name: 'CHEM 101 Lab', class_id: 'B' };
  const courses = [{ id: 11, code: 'CHEM 101', class_id: 'A' }, { id: 22, code: 'CHEM 101', class_id: 'B' }];
  for (const folder of [lecture, lab]) assert.equal(matches(folder, courses, { course: 'chem-101' }, [lecture, lab]), false);
  // Without Canvas courses, held by two names.
  const a = { id: 'f-1', name: 'BIO 101 Lecture' }, b = { id: 'f-2', name: 'BIO 101 Lab' };
  for (const folder of [a, b]) assert.equal(matches(folder, [], { course: 'BIO 101' }, [a, b]), false);
  // Status unknown: two names still share the code.
  for (const folder of [a, b]) assert.equal(sameClass({ course: 'BIO 101' }, classIdentity(folder, null, HOST, [a, b])), false);
});

test('round 4: near-miss codes are different codes; only case, spaces and hyphens are set aside', () => {
  const same = (name, course) => sameClass({ course }, classIdentity({ name }));
  for (const [name, course] of [['MA 125', 'ma 125'], ['MA 125', 'MA-125'], ['MA 125', 'MA125'], ['MA 125', ' MA   125 '], ['BIO 201', 'bio--201'], ['MA 125', 'Ma 125']]) assert.equal(same(name, course), true, `${name} = ${course}`);
  for (const [name, course] of [['MA 125', 'MA 1250'], ['MA 1250', 'MA 125'], ['BIO 201', 'BIO 201L'], ['BIO 201L', 'BIO 201'], ['BIO 201', 'BIO 201 L'], ['BIO 201', 'BIO-201-01'],
    ['MA 125', 'MA 12'], ['MA 125', 'MTH 125'], ['MA 125', 'MA_125'], ['MA 125', 'MA.125'], ['BIO 201', 'BIO 20'], ['MATH 101', 'MATH 101 Calculus']]) assert.equal(same(name, course), false, `${name} != ${course}`);
});

test('round 4: a class with no code has none to match, and no name, word, number or numeral is compared', () => {
  const words = classIdentity({ id: 'f-c', name: 'Calculus I' }, [], HOST);
  assert.deepEqual(words.codes, []);
  for (const course of ['Calculus I', 'Calculus II', 'I', 'MATH 101', '', undefined]) assert.equal(sameClass({ course }, words), false, String(course));
  assert.equal(sameClass({ course: 'Calculus I', url: LINK(5) }, words), false);
  // No name, title word, number in a name or roman numeral anywhere in the matching code.
  const source = read('lib/homeHeadline.mjs').split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(source, /roman|numeral|classNameWords|nameWords|withoutTerms|wordsName/i);
  assert.doesNotMatch(read('lib/homeData.js'), /folder\.name\.(?:includes|toLowerCase|split)|\.name\)\.(?:includes|toLowerCase)/);
});

test('round 4: the merged headline reads examPlan\'s pace and classLabel\'s name', () => {
  const questions = Array.from({ length: 12 }, (_, index) => ({ question: `What does x^${index + 2} do?`, options: [`${index + 2}`], correct_index: 0 }));
  const guide = { quiz_questions: questions, flashcard_progress: { learn: { levels: {} } } };
  const plan = examPlan(guide, '2026-11-20', '2026-11-18');
  const label = classLabel('MUL 101 MUL-101-102: Introduction to Music');
  assert.equal(label.title, 'Introduction to Music');
  const info = { exam: { title: 'Exam 3', date: '2026-11-20', guideId: 'g1' }, plan, className: label.title || label.code };
  const head = homeHeadlineFor({ pick: { id: 'f-mus', name: 'Introduction to Music', code: 'MUL 101' }, info, now: NOW });
  assert.equal(head.kind, 'exam');
  assert.equal(head.title, nb('Friday is your Introduction to Music exam.'));
  assert.equal(head.line, `${plan.remaining} ideas left to master. ${plan.perDay} today keeps you on pace.`);
  assert.ok(plan.remaining > 0);
  // The name is classLabel's even when the picker's own is a long one.
  assert.equal(homeHeadlineFor({ pick: { id: 'f-mus', name: 'Class', code: 'MUL 101' }, info, now: NOW }).title, nb('Friday is your Introduction to Music exam.'));
  // The load builds it that way.
  const data = read('lib/homeData.js');
  assert.match(data, /facts\.plan = examPlan\(full\.guide, classExam\.date, today\)/);
  assert.match(data, /className: label\.title \|\| label\.code \|\| folder\.name/);
  assert.match(data, /const label = classLabel\(folder\.name\)/);
  assert.match(data, /byClass/);
  assert.match(read('lib/homeText.mjs'), /const cut = text => String\(text \|\| ''\)\.slice\(0, TEXT_MAX_CHARS\)/, 'main\'s feed-text length cap is kept');
});
