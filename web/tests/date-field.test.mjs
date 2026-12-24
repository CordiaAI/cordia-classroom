// The one date field (components/DateField.js): no native date input is left, and callers still get YYYY-MM-DD.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dayValue, moveDay, parseDay, shownDate } from '../lib/dateField.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');

test('no screen draws a native date input', () => {
  for (const folder of ['components', 'pages']) {
    for (const name of readdirSync(join(web, folder), { recursive: true })) {
      if (!name.endsWith('.js')) continue;
      assert.doesNotMatch(readFileSync(join(web, folder, name), 'utf8'), /type=["']date["']/, name);
    }
  }
});

test('a value goes in and comes out as the same day', () => {
  for (const value of ['2026-01-01', '2026-03-08', '2026-12-31', '2028-02-29']) assert.equal(dayValue(parseDay(value)), value);
  for (const value of ['', null, '2026-02-30', '12/24/2026', '2026-1-1']) assert.equal(parseDay(value), null);
  assert.equal(shownDate('2026-12-24'), 'Dec 24, 2026');
  assert.equal(shownDate(''), '');
});

test('the keys move by day, week, month and year, never before the first open day', () => {
  const from = parseDay('2026-01-31'); // a Saturday
  const to = (key, options) => dayValue(moveDay(from, key, options));
  assert.equal(to('ArrowLeft'), '2026-01-30');
  assert.equal(to('ArrowRight'), '2026-02-01');
  assert.equal(to('ArrowUp'), '2026-01-24');
  assert.equal(to('ArrowDown'), '2026-02-07');
  assert.equal(to('Home'), '2026-01-26');
  assert.equal(to('End'), '2026-02-01');
  assert.equal(to('PageDown'), '2026-02-28');
  assert.equal(to('PageUp'), '2025-12-31');
  assert.equal(to('PageDown', { shift: true }), '2027-01-31');
  assert.equal(to('ArrowUp', { min: '2026-01-28' }), '2026-01-28');
  assert.equal(moveDay(from, 'a'), null);
});
