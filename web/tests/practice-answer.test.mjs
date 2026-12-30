import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ANSWER_MAX, gradeRequest, savedAnswers, typedAnswer } from '../lib/practiceAnswer.mjs';

const problem = { prompt: 'How fast?', answer: '2 cm', worked_solution: 'Divide.' };

test('what is typed on the pad is the answer that gets graded', () => {
  const answers = { 0: '  2 cm per second\n' };
  assert.equal(typedAnswer(answers, 0), '2 cm per second');
  assert.equal(typedAnswer(answers, 1), '', 'nothing typed: nothing to check');
  assert.deepEqual(gradeRequest(problem, typedAnswer(answers, 0)), {
    prompt: 'How fast?', reference: '2 cm', worked_solution: 'Divide.', student_answer: '2 cm per second', work: '',
  });
});

test('a long answer reaches the grader whole', () => {
  const long = 'x'.repeat(3000) + ' so 2 cm';
  assert.equal(gradeRequest(problem, long).work, ' so 2 cm');
  assert.equal(gradeRequest(problem, long).student_answer, long);
});

test('progress saved with two boxes opens in the one box', () => {
  assert.deepEqual(savedAnswers({ 0: '2 cm', 1: 'B' }, { 0: 'v = d / t', 2: 'notes' }), { 0: 'v = d / t\n2 cm', 1: 'B', 2: 'notes' });
});

test('Practice has one answer box, the pad, and Check reads it', () => {
  const source = readFileSync(new URL('../components/PracticeWorkspace.js', import.meta.url), 'utf8');
  assert.equal(source.match(/<textarea/g).length, 1);
  assert.match(source, /<textarea\s+id="practice-answer-input"[^]*?value=\{answers\[problemIndex\] \|\| ''\}[^]*?\/>\s*<canvas/);
  assert.match(source, /disabled=\{!current \|\| grading \|\| !typedAnswer\(answers, problemIndex\) \|\| tooLong\}/);
  assert.match(source, /JSON\.stringify\(gradeRequest\(current, studentAnswer\)\)/);
});

test('reaching the box by keyboard switches to Type, and an untouched board saves no drawing', () => {
  const source = readFileSync(new URL('../components/PracticeWorkspace.js', import.meta.url), 'utf8');
  assert.match(source, /onFocus=\{\(\) => setTool\('type'\)\}/);
  assert.match(source, /'Choose Type to type your answer'/);
  const change = source.match(/function changeProblem[^]*?\n  \}/)[0];
  assert.match(change, /if \(strokes\.current\.length\) saveSnapshot\(\);/);
  assert.doesNotMatch(change, /toDataURL/);
});

test('the answer limit is the one the grading endpoint enforces', () => {
  const schema = readFileSync(new URL('../../backend/schemas.py', import.meta.url), 'utf8');
  assert.ok(schema.includes(`student_answer: str = Field(..., min_length=1, max_length=${ANSWER_MAX})`));
});
