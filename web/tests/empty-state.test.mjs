// One empty state (components/EmptyState.js): the pages that have one use it, and Friends offers a way to find people.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = name => readFileSync(join(web, name), 'utf8');

const USERS = ['pages/friends.js', 'pages/canvas.js', 'components/ActivityFeed.js', 'components/ClassroomList.js', 'components/LibrarySections.js',
  'components/LectureList.js', 'components/ClassSets.js', 'components/ClassPageLegacy.js', 'components/CanvasClasses.js', 'components/calendar/AgendaView.js'];

test('each main page draws its empty state with the shared component', () => {
  for (const file of USERS) {
    assert.match(read(file), /<EmptyState\b/, file);
    assert.doesNotMatch(read(file), /className="c-empty">/, file);
  }
});

test('it is an icon, a title, a line of help and a button, on glass when carded', () => {
  const source = read('components/EmptyState.js');
  for (const part of ['<Icon', 'c-section-title', 'c-meta', '<EmptyAction', 'c-card', 'c-btn--secondary']) assert.ok(source.includes(part), part);
});

test('an empty Friends list offers a way to find people', () => {
  assert.match(read('pages/friends.js'), /href: '\/explore\?tab=people'/);
});
