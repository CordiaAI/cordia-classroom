import test from 'node:test';
import assert from 'node:assert/strict';
import { examWhen, learnAskPrompt, roundDots } from '../lib/learnShell.mjs';

test('Learn in the shell: the exam in plain words', () => {
  assert.equal(examWhen('', '2026-11-16'), '');
  assert.equal(examWhen('2026-11-10', '2026-11-16'), '');
  assert.equal(examWhen('2026-11-16', '2026-11-16'), 'exam today');
  assert.equal(examWhen('2026-11-17', '2026-11-16'), 'exam tomorrow');
  assert.equal(examWhen('2026-11-19', '2026-11-16'), 'exam Thursday');
  assert.equal(examWhen('2026-11-30', '2026-11-16'), 'exam Mon, Nov 30');
});

test('Learn in the shell: one dot per idea, done, current and the rest', () => {
  assert.deepEqual(roundDots(7, 3, false), ['done', 'done', 'done', 'current', 'rest', 'rest', 'rest']);
  assert.deepEqual(roundDots(3, 1, true), ['done', 'rest', 'rest']);
  assert.deepEqual(roundDots(2, 5, false), ['done', 'done']);
  assert.deepEqual(roundDots(0, 0, false), []);
});

test('Learn in the shell: Ask the Tutor carries the question', () => {
  assert.equal(learnAskPrompt('  Why do cells\nneed ATP? '), 'Help me understand this question from Learn: "Why do cells need ATP?"');
  assert.equal(learnAskPrompt(''), 'Help me understand this question from Learn.');
});
