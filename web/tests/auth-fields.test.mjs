import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldProblems, hasProblem } from '../lib/authFields.mjs';

const today = new Date('2026-12-18T12:00:00Z');
const base = { mode: 'signup', email: 'ana@school.edu', password: 'Abcdef1!', month: '5', year: '2005', today };

test('a complete sign-up has no problems', () => {
  assert.equal(hasProblem(fieldProblems(base)), false);
});

test('each empty field is named on its own', () => {
  const p = fieldProblems({ mode: 'signup', today });
  assert.match(p.email, /email/i);
  assert.match(p.password, /password/i);
  assert.match(p.age, /born/i);
});

test('only the field that is wrong is flagged', () => {
  const p = fieldProblems({ ...base, password: 'abc' });
  assert.equal(p.email, '');
  assert.equal(p.age, '');
  assert.equal(p.password, 'Use 8 or more characters.');
  assert.equal(fieldProblems({ ...base, password: 'abcdefgh' }).password, 'Add A–Z, 0–9, Symbol.');
  assert.match(fieldProblems({ ...base, email: 'ana@school' }).email, /valid email/);
});

test('sign in needs an email and a password, not a birthday', () => {
  const p = fieldProblems({ mode: 'signin', email: '', password: '', today });
  assert.ok(p.email && p.password);
  assert.equal(p.age, '');
  assert.equal(hasProblem(fieldProblems({ mode: 'signin', email: 'a@b.co', password: 'x', today })), false);
});

test('reset only needs an email', () => {
  assert.equal(hasProblem(fieldProblems({ mode: 'reset', email: 'a@b.co', today })), false);
  assert.ok(fieldProblems({ mode: 'reset', email: '', today }).email);
});

test('under 13 is still a block, whatever else is filled in', () => {
  assert.equal(fieldProblems({ ...base, year: '2018', month: '1' }).tooYoung, true);
  assert.equal(fieldProblems({ ...base, year: '2018', month: '1', email: '', password: '' }).tooYoung, true);
  assert.equal(fieldProblems({ ...base, year: '2014', month: '1' }).tooYoung, true);
  assert.equal(fieldProblems({ ...base, year: '2013', month: '12' }).tooYoung, false);
});
