// What's new (lib/featureReleases.js): who sees which feature, the Dashboard card's order, the
// Notifications panel's list and the bell's count, the pointer tip's page, and visits that count as use.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const source = readFileSync(join(web, 'lib/featureReleases.js'), 'utf8');
const lib = await import('data:text/javascript,' + encodeURIComponent(source));
const { FEATURE_RELEASES, available, bellCount, eligible, isRecent, matchesAudience, nextAnnouncement, usedOnPage, whatsNewList } = lib;

const TODAY = '2026-11-20';
const release = (id, releasedAt, extra = {}) => ({ id, title: id, description: '', releasedAt, where: { route: '/x', anchor: '#x' }, audience: 'all', flag: null, ...extra });
const RELEASES = [
  release('b', '2026-11-05'),
  release('a', '2026-10-28'),
  release('pro-only', '2026-10-30', { audience: 'pro' }),
  release('flagged', '2026-10-29', { flag: 'DISCOVER' }),
  release('future', '2026-12-01'),
];
const OLD = { createdAt: '2026-09-01T00:00:00Z', plan: 'free', canvas: false, nursing: false };
const NONE = { announced: [], opened: [], dismissed: [] };

test('only students who joined before the release are announced to', () => {
  assert.equal(eligible(RELEASES[1], OLD, NONE, {}, TODAY), true);
  assert.equal(eligible(RELEASES[1], { ...OLD, createdAt: '2026-10-28T12:00:00Z' }, NONE, {}, TODAY), false, 'joined on release day');
  assert.equal(eligible(RELEASES[1], { ...OLD, createdAt: '2026-11-01T00:00:00Z' }, NONE, {}, TODAY), false, 'joined after');
  assert.equal(eligible(RELEASES[1], { ...OLD, createdAt: null }, NONE, {}, TODAY), false, 'unknown join date');
  assert.equal(eligible(RELEASES[4], OLD, NONE, {}, TODAY), false, 'not released yet');
});

test('audience: all, Canvas-connected, nursing, Pro and free', () => {
  const r = audience => release('r', '2026-10-01', { audience });
  assert.equal(matchesAudience(r('all'), OLD), true);
  assert.equal(matchesAudience(r('canvas-connected'), OLD), false);
  assert.equal(matchesAudience(r('canvas-connected'), { ...OLD, canvas: true }), true);
  assert.equal(matchesAudience(r('nursing'), { ...OLD, nursing: true }), true);
  assert.equal(matchesAudience(r('pro'), OLD), false);
  assert.equal(matchesAudience(r('pro'), { ...OLD, plan: 'pro' }), true);
  assert.equal(matchesAudience(r('free'), { ...OLD, plan: 'pro' }), false);
  assert.equal(matchesAudience(r('free'), OLD), true);
  assert.equal(matchesAudience(r('someone-else'), OLD), false);
});

test('a feature behind a flag waits for it', () => {
  assert.equal(eligible(RELEASES[3], OLD, NONE, {}, TODAY), false);
  assert.equal(eligible(RELEASES[3], OLD, NONE, { DISCOVER: true }, TODAY), true);
  assert.equal(available(RELEASES[3], OLD, { DISCOVER: false }, TODAY), false);
});

test('dismissed or used features are never announced again', () => {
  assert.equal(eligible(RELEASES[1], OLD, { ...NONE, dismissed: ['a'] }, {}, TODAY), false);
  assert.equal(eligible(RELEASES[1], OLD, { ...NONE, opened: ['a'] }, {}, TODAY), false);
  assert.equal(eligible(RELEASES[1], OLD, { ...NONE, announced: ['a'] }, {}, TODAY), true, 'shown but not acted on: still eligible');
});

test('the Dashboard card goes oldest first and moves on as features are dismissed or used', () => {
  const flags = { DISCOVER: true };
  assert.equal(nextAnnouncement(RELEASES, OLD, NONE, flags, TODAY).id, 'a');
  assert.equal(nextAnnouncement(RELEASES, OLD, { ...NONE, dismissed: ['a'] }, flags, TODAY).id, 'flagged');
  assert.equal(nextAnnouncement(RELEASES, OLD, { ...NONE, dismissed: ['a'], opened: ['flagged'] }, flags, TODAY).id, 'b');
  assert.equal(nextAnnouncement(RELEASES, { ...OLD, plan: 'pro' }, { ...NONE, dismissed: ['a', 'flagged'] }, flags, TODAY).id, 'pro-only');
  assert.equal(nextAnnouncement(RELEASES, OLD, { ...NONE, dismissed: ['a', 'flagged', 'b'] }, flags, TODAY), null);
});

test('Notifications lists everything available, newest first; new ones are counted until shown', () => {
  const list = whatsNewList(RELEASES, OLD, { ...NONE, opened: ['b'] }, {}, TODAY);
  assert.deepEqual(list.map(item => item.id), ['b', 'a']);
  assert.deepEqual(list.map(item => item.isNew), [false, true]);
  assert.equal(bellCount(RELEASES, OLD, { ...NONE, opened: ['b'] }, {}, TODAY), 1);
  // Once shown (opening the panel, the card or a tip marks it announced), the bell stops counting it.
  assert.equal(bellCount(RELEASES, OLD, { ...NONE, opened: ['b'], announced: ['a'] }, {}, TODAY), 0);
  assert.equal(bellCount(RELEASES, OLD, NONE, {}, TODAY), 2);
  assert.equal(bellCount(RELEASES, OLD, { ...NONE, dismissed: ['a', 'b'] }, {}, TODAY), 0);
  // Someone who joined after everything still sees the list, with nothing counted.
  const newcomer = whatsNewList(RELEASES, { ...OLD, createdAt: '2026-11-15T00:00:00Z' }, NONE, {}, TODAY);
  assert.deepEqual(newcomer.map(item => [item.id, item.isNew]), [['b', false], ['a', false]]);
});

test('visits count as use', () => {
  const guideRelease = release('g', '2026-10-01', { where: { route: 'guide', anchor: '[data-spot="learn-pill"]' }, usedOn: ['/learn/[guideId]'] });
  assert.deepEqual(usedOnPage([guideRelease, release('x', '2026-10-01')], '/learn/[guideId]'), ['g']);
  assert.deepEqual(usedOnPage([release('x', '2026-10-01')], '/x'), ['x'], 'usedOn defaults to where.route');
});

test('a feature is new for 30 days, then stays in the list with no dot and no count', () => {
  const older = release('older', '2026-10-20');
  assert.equal(isRecent(older, '2026-11-19'), true, 'day 30');
  assert.equal(isRecent(older, '2026-11-20'), false, 'day 31');
  assert.equal(eligible(older, OLD, NONE, {}, '2026-11-20'), false);
  const list = whatsNewList([older], OLD, NONE, {}, '2026-11-20');
  assert.deepEqual(list.map(item => [item.id, item.isNew]), [['older', false]]);
  assert.equal(bellCount([older], OLD, NONE, {}, '2026-11-20'), 0);
  assert.equal(nextAnnouncement([older], OLD, NONE, {}, '2026-11-20'), null);
});

test('announcements are never popped over a working page', async () => {
  const read = file => import('node:fs').then(fs => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  assert.doesNotMatch(await read('components/Layout.js'), /FeatureOnboarding/);
  assert.doesNotMatch(await read('components/WhatsNew.js'), /requestTip|registerTip/);
  assert.equal(lib.tipForPage, undefined);
});

test('the seeded registry is well formed', () => {
  const ids = new Set();
  for (const item of FEATURE_RELEASES) {
    assert.match(item.id, /^[a-z0-9][a-z0-9-]{0,39}$/);
    assert.ok(!ids.has(item.id), 'unique id ' + item.id);
    ids.add(item.id);
    assert.ok(item.title.split(/\s+/).length <= 5, 'title is 5 words or fewer: ' + item.title);
    assert.match(item.releasedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(['all', 'canvas-connected', 'nursing', 'pro', 'free'].includes(item.audience));
    assert.ok(item.description && item.description.length <= 120);
    assert.ok(item.where?.route);
  }
});
