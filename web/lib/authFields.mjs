// What is wrong with each field of the sign-in / create-account form, one short sentence per field, so the form can
// mark the field itself (AuthCard). It only describes; the under-13 rule stays in AuthCard (blockAge) and on the server.
import { MIN_AGE, ageFrom } from './age.mjs';

export const PASSWORD_CHECKS = [
  { label: 'a–z', test: value => /[a-z]/.test(value) },
  { label: 'A–Z', test: value => /[A-Z]/.test(value) },
  { label: '0–9', test: value => /[0-9]/.test(value) },
  { label: 'Symbol', test: value => /[^A-Za-z0-9]/.test(value) },
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// mode: signin | signup | reset. Returns { email, password, age } with '' for a field that is fine,
// and tooYoung when the birthday is a real answer under the minimum age.
export function fieldProblems({ mode, email = '', password = '', month = '', year = '', today = new Date() }) {
  const out = { email: '', password: '', age: '', tooYoung: false };
  const address = String(email).trim();
  if (!address) out.email = 'Enter your email.';
  else if (!EMAIL.test(address)) out.email = 'Enter a valid email, like name@school.edu.';
  if (mode === 'reset') return out;
  if (!password) out.password = mode === 'signup' ? 'Choose a password.' : 'Enter your password.';
  else if (mode === 'signup') {
    if (password.length < 8) out.password = 'Use 8 or more characters.';
    else {
      const missing = PASSWORD_CHECKS.filter(check => !check.test(password)).map(check => check.label);
      if (missing.length) out.password = `Add ${missing.join(', ')}.`;
    }
  }
  if (mode === 'signup') {
    const age = ageFrom(year, month, today);
    if (age === null) out.age = 'Choose the month and year you were born.';
    else if (age < MIN_AGE) out.tooYoung = true;
  }
  return out;
}

export const hasProblem = problems => Boolean(problems.email || problems.password || problems.age || problems.tooYoung);
