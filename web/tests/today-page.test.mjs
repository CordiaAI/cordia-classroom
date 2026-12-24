// The Today page: what the study list holds and in which order, the class updates, and where the pages it replaced go.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { announcementOf, classUpdates, studyNowHref, tasksLine, todayTasks } from '../lib/todayTasks.mjs';
import { CANVAS_HREF, WEEK_HREF, movedHref } from '../lib/moved.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const NOW = new Date(2026, 11, 23, 12, 0);
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute);
const block = (id, start, end, extra = {}) => ({ key: 'block-' + id, start, end, done: false, fullTitle: 'Block ' + id, cls: null, deadline: null, ...extra });
const EXAM = { guideId: 'g1', title: 'Midterm', date: '2026-12-26', daysLeft: 3 };

test('the study list: the exam, today’s study time still ahead, due cards, then the guide to go on with', () => {
  const tasks = todayTasks({
    exam: EXAM, percent: 42, cardsDue: 24, guide: { id: 'g2', title: 'Cells', read_progress: 0.6 }, now: NOW,
    blocks: [block(1, at(23, 9), at(23, 10)), block(2, at(23, 11, 30), at(23, 12, 15), { cls: { code: 'BIO 101' } }), block(3, at(23, 16), at(23, 17), { done: true }), block(4, at(24, 9), at(24, 10))],
  });
  assert.deepEqual(tasks.map(task => task.key), ['exam', 'block-2', 'cards', 'guide'], 'past, done and later blocks are not listed');
  assert.equal(tasks[0].meta, 'Exam in 3 days, Dec 26 · 42% ready');
  assert.match(tasks[1].meta, / · BIO 101$/);
  assert.equal(tasks[2].title, '24 flashcards due');
  assert.equal(tasks[3].meta, '60% read');
  assert.equal(tasksLine(tasks), '4 things to study · 45 min planned');
  assert.equal(studyNowHref(tasks), '/learn/g1?test=2026-12-26');
});

test('the exam’s own guide is not listed twice but its row keeps the guide and how much is read, readiness waits until it is known, and nothing to study is an empty list', () => {
  const tasks = todayTasks({ exam: { ...EXAM, daysLeft: 0 }, guide: { id: 'g1', title: 'Midterm review' }, now: NOW });
  assert.deepEqual(tasks.map(task => [task.key, task.meta]), [['exam', 'Exam today']]);
  const [row] = todayTasks({ exam: EXAM, percent: 42, examGuide: { id: 'g1', read_progress: 0.6 }, guide: { id: 'g1' }, now: NOW });
  assert.deepEqual([row.meta, row.guideId], ['Exam in 3 days, Dec 26 · 42% ready · 60% read', 'g1']);
  assert.deepEqual(todayTasks({ now: NOW }), []);
  assert.equal(studyNowHref([]), '');
  const later = todayTasks({ blocks: [block(1, at(23, 16), at(23, 17))], now: NOW });
  assert.equal(studyNowHref(later), '', 'study time planned for later is not something to start now');
  assert.equal(tasksLine(later), '1 thing to study · 1 h planned');
});

test('class updates: alerts first, then announcements that no alert already shows', () => {
  const rows = classUpdates([{ id: 'announcement:5', kind: 'deadline' }, { id: 'canvas:1', kind: 'grade_drop' }], [{ canvas_announcement_id: 5 }, { canvas_announcement_id: 6 }]);
  assert.deepEqual(rows.map(row => row.key), ['announcement:5', 'canvas:1', 'news:6']);
  assert.deepEqual(classUpdates(), []);
});

test('an announcement that was answered or dismissed stays gone, and one with a date change shows once', () => {
  const news = [{ canvas_announcement_id: 5, changes: 'deadline', read_at: '2026-12-23T10:00:00Z' }, { canvas_announcement_id: 6, changes: 'none', read_at: '2026-12-23T10:00:00Z' }, { canvas_announcement_id: 7, changes: 'deadline', read_at: null }];
  assert.deepEqual(classUpdates([], news).map(row => row.key), ['news:6', 'news:7']);
  const change = { id: 'change:x1', kind: 'date_change', source: 'canvas_announcement', source_id: '7' };
  assert.deepEqual(classUpdates([change], news).map(row => row.key), ['change:x1', 'news:6']);
  assert.equal(announcementOf(change), '7');
  assert.equal(announcementOf({ id: 'change:x2', source: 'gmail', source_id: '7' }), '');
});

test('Your week and the Canvas page are gone: their addresses open Today’s planner and Canvas in Settings', () => {
  assert.equal(movedHref('/week'), WEEK_HREF);
  assert.equal(movedHref('/canvas?tab=files'), CANVAS_HREF);
  assert.equal(movedHref('/canvas-study-tool'), '/canvas-study-tool');
  assert.match(read('pages/week.js'), /router\.replace\(WEEK_HREF\)/);
  assert.match(read('pages/canvas.js'), /router\.query\.tab === 'calendar' \? '\/calendar' : CANVAS_HREF/);
  assert.match(read('pages/dashboard.js'), /const weekOpen = router\.query\.plan === 'week'/);
  assert.match(read('components/ConnectorsSettings.js'), /if \(want === 'canvas'/);
});
