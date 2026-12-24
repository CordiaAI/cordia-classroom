// The date field's days and keys (components/DateField.js). A value is 'YYYY-MM-DD' in the student's own day, '' for none.
export function parseDay(value) {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!found) return null;
  const [, year, month, day] = found.map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

export const dayValue = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export const shownDate = value => parseDay(value)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) || '';

// The same day of another month, or that month's last day (Jan 31 + 1 is Feb 28).
function addMonths(date, count) {
  const last = new Date(date.getFullYear(), date.getMonth() + count + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + count, Math.min(date.getDate(), last));
}

// Where a key moves the focused day: arrows a day or a week, Home and End the ends of its Monday-first week,
// Page Up and Page Down a month (with Shift, a year). null when the key is not one of these. Never before `min`.
export function moveDay(date, key, { shift = false, min = '' } = {}) {
  const days = count => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
  const weekday = (date.getDay() + 6) % 7;
  const next = key === 'ArrowLeft' ? days(-1) : key === 'ArrowRight' ? days(1)
    : key === 'ArrowUp' ? days(-7) : key === 'ArrowDown' ? days(7)
      : key === 'Home' ? days(-weekday) : key === 'End' ? days(6 - weekday)
        : key === 'PageUp' ? addMonths(date, shift ? -12 : -1) : key === 'PageDown' ? addMonths(date, shift ? 12 : 1) : null;
  if (!next) return null;
  const first = parseDay(min);
  return first && next < first ? first : next;
}
