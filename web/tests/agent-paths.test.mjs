import test from 'node:test';
import assert from 'node:assert/strict';
import { caption, destinationFromHref, destinationFromReply, resolvePath, alreadyThere, RECORD_DESTINATION, MAX_CAPTION, TURN_CAPTIONS } from '../lib/agentPaths.mjs';
import { isAgentTarget, isWaitTarget } from '../lib/agentTargets.mjs';
import { paneFromMessage } from '../lib/toolPane.mjs';

const G = 'a0000000-0000-4000-8000-000000000001';
const C = 'f0000000-0000-4000-8000-000000000001';
const OTHER_C = 'f0000000-0000-4000-8000-000000000009';
const ids = path => path.steps.map(step => step.target);

// The starting places the spec names: Home, a class page, a guide page, Learn, a folded sidebar, an open pane, the phone layout.
const HOME = { pathname: '/home', query: {}, layout: 'shell', sidebarClassIds: [C], folded: false, pane: null };
const CLASS = { ...HOME, pathname: '/folder/[id]', query: { id: C } };
const GUIDE = { ...HOME, pathname: '/guide/[id]', query: { id: G } };
const LEARN = { ...HOME, pathname: '/learn/[guideId]', query: { guideId: G }, folded: true };
const FOLDED = { ...HOME, pathname: '/progress', folded: true };
const PANE = { ...HOME, pathname: '/chat/[id]', query: { id: 'c1' }, pane: { tool: 'quiz', guideId: G } };
const PHONE = { pathname: '/dashboard', query: {}, layout: 'phone', sidebarClassIds: [], pane: null };
const LEGACY = { pathname: '/dashboard', query: {}, layout: 'legacy', sidebarClassIds: [], pane: null };
const PLACES = { HOME, CLASS, GUIDE, LEARN, FOLDED, PANE, PHONE, LEGACY };

const learn = { kind: 'tool', tool: 'learn', guideId: G, classId: C, href: `/learn/${G}` };

test('agent paths: Open Learn on my guide, from every starting place (the spec\'s own example first)', () => {
  assert.deepEqual(ids(resolvePath(learn, HOME)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, FOLDED)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn'], 'a folded sidebar keeps its class dots');
  assert.deepEqual(ids(resolvePath(learn, CLASS)), ['class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, GUIDE)), ['guide.tab.learn']);
  assert.equal(resolvePath(learn, LEARN).direct, true, 'already on Learn for this guide');
  assert.deepEqual(ids(resolvePath(learn, PANE)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, PHONE)), ['tabbar.library', `library.row:guide:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, LEGACY)), ['nav.library', `library.row:guide:${G}`, 'guide.tab.learn']);
});

test('agent paths: every study tool on a guide, from every place', () => {
  for (const tool of ['learn', 'flashcards', 'quiz', 'practice']) {
    const dest = { kind: 'tool', tool, guideId: G, classId: C };
    for (const [name, place] of Object.entries(PLACES)) {
      const path = resolvePath(dest, place);
      if (path.direct) { assert.ok(alreadyThere(dest, place), `${tool} from ${name}`); continue; }
      assert.equal(path.steps.at(-1).target, place.pathname !== '/guide/[id]' && place.layout === 'shell' && (place.query?.guideId === G) ? 'rail.' + tool : 'guide.tab.' + tool, `${tool} from ${name}`);
    }
  }
  // From Quiz on the same guide, the rail opens Learn on it (lib/shellTools.mjs toolHref).
  assert.deepEqual(ids(resolvePath(learn, { ...HOME, pathname: '/quiz/[guideId]', query: { guideId: G } })), ['rail.learn']);
  // A guide in no class, or a class past the sidebar's five: through Library.
  assert.deepEqual(ids(resolvePath({ ...learn, classId: '' }, HOME)), ['rail.library', `library.row:guide:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath({ ...learn, classId: OTHER_C }, HOME)), ['rail.library', `library.row:guide:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath({ ...learn, classId: '' }, { ...HOME, pathname: '/library' })), [`library.row:guide:${G}`, 'guide.tab.learn']);
});

test('agent paths: a pane beside the chat opens from the reply\'s own tool card', () => {
  for (const tool of ['learn', 'flashcards', 'quiz', 'practice', 'outline']) {
    const path = resolvePath({ kind: 'pane', tool, guideId: G, classId: C }, { ...PANE, pane: null });
    assert.deepEqual(ids(path), [`pane.card:${tool}:${G}`]);
  }
  assert.deepEqual(ids(resolvePath({ kind: 'pane', tool: 'week', guideId: '' }, HOME)), ['pane.card:week:']);
  // The same pane already open: nothing to walk (the open pane takes focus, as today).
  assert.equal(resolvePath({ kind: 'pane', tool: 'quiz', guideId: G }, PANE).direct, true);
  // Another pane open: the card of the one asked for.
  assert.deepEqual(ids(resolvePath({ kind: 'pane', tool: 'learn', guideId: G }, PANE)), [`pane.card:learn:${G}`]);
});

test('agent paths: a guide, a class and the pages', () => {
  const guide = { kind: 'guide', guideId: G, classId: C };
  assert.deepEqual(ids(resolvePath(guide, HOME)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`]);
  assert.deepEqual(ids(resolvePath(guide, CLASS)), ['class.tab.guides', `guide.row:${G}`]);
  assert.equal(resolvePath(guide, GUIDE).direct, true);
  assert.deepEqual(ids(resolvePath(guide, LEARN)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`]);
  assert.deepEqual(ids(resolvePath(guide, PHONE)), ['tabbar.library', `library.row:guide:${G}`]);

  const cls = { kind: 'class', classId: C };
  for (const place of [HOME, GUIDE, LEARN, FOLDED, PANE]) assert.deepEqual(ids(resolvePath(cls, place)), [`sidebar.class:${C}`]);
  assert.equal(resolvePath(cls, CLASS).direct, true);
  assert.deepEqual(ids(resolvePath({ kind: 'class', classId: OTHER_C }, HOME)), ['rail.library', `library.class:${OTHER_C}`]);
  assert.deepEqual(ids(resolvePath(cls, PHONE)), ['tabbar.library', `library.class:${C}`]);
  assert.deepEqual(ids(resolvePath(cls, LEGACY)), ['nav.library', `library.class:${C}`]);

  const page = name => ({ kind: 'page', page: name });
  assert.deepEqual(ids(resolvePath(page('library'), HOME)), ['rail.library']);
  assert.deepEqual(ids(resolvePath(page('calendar'), LEARN)), ['rail.calendar']);
  assert.deepEqual(ids(resolvePath(page('progress'), FOLDED)).length, 0, 'already on Progress');
  assert.deepEqual(ids(resolvePath(page('dashboard'), PANE)), ['rail.more', 'rail.dashboard']);
  assert.deepEqual(ids(resolvePath(page('assistant'), GUIDE)), ['rail.more', 'rail.assistant']);
  assert.deepEqual(ids(resolvePath(page('library'), PHONE)), ['tabbar.library']);
  assert.equal(resolvePath(page('dashboard'), PHONE).direct, true, 'already on the Dashboard');
  assert.deepEqual(ids(resolvePath(page('calendar'), PHONE)), ['tabbar.calendar']);
  assert.deepEqual(ids(resolvePath(page('progress'), LEGACY)), ['nav.progress']);
  // No path through the UI yet (Settings and Canvas have no registered route): opened as today, without the cursor.
  for (const place of [HOME, PHONE]) for (const name of ['settings', 'canvas']) assert.equal(resolvePath(page(name), place).direct, true);
  assert.equal(resolvePath(page('progress'), PHONE).direct, true);
});

test('agent paths: Plan my week and Record lecture', () => {
  const week = { kind: 'page', page: 'week' };
  for (const place of [HOME, CLASS, GUIDE, LEARN, FOLDED, PANE]) assert.deepEqual(ids(resolvePath(week, place)), ['rail.week']);
  assert.deepEqual(ids(resolvePath(week, PHONE)), ['tabbar.calendar', 'calendar.week']);
  assert.deepEqual(ids(resolvePath(week, LEGACY)), ['nav.calendar', 'calendar.week']);
  assert.equal(resolvePath(week, { ...HOME, pathname: '/week' }).direct, true);

  for (const place of [HOME, CLASS, GUIDE, LEARN, FOLDED, PANE]) {
    const path = resolvePath(RECORD_DESTINATION, place);
    assert.deepEqual(ids(path), ['rail.more', 'rail.record', 'record.start']);
    assert.deepEqual(path.steps.at(-1).turn, ['wait.record.consent.check', 'wait.record.consent', 'wait.record.mic', 'wait.upgrade.record'], 'consent and the microphone are the student\'s turn');
  }
  assert.deepEqual(ids(resolvePath(RECORD_DESTINATION, PHONE)), ['tabbar.new', 'newsheet.mode:record', 'record.start']);
  assert.deepEqual(ids(resolvePath(RECORD_DESTINATION, LEGACY)), ['nav.new', 'newsheet.mode:record', 'record.start']);
});

test('agent paths: every step is a registered clickable id, never a point-only one, and every turn is point-only', () => {
  const dests = [learn, { ...learn, tool: 'quiz' }, { kind: 'guide', guideId: G, classId: C }, { kind: 'class', classId: OTHER_C }, { kind: 'pane', tool: 'learn', guideId: G }, { kind: 'pane', tool: 'week', guideId: '' }, RECORD_DESTINATION,
    ...['library', 'calendar', 'progress', 'dashboard', 'assistant', 'week'].map(page => ({ kind: 'page', page }))];
  for (const dest of dests) for (const place of Object.values(PLACES)) {
    for (const step of resolvePath(dest, place).steps) {
      assert.ok(isAgentTarget(step.target), `${step.target} is registered`);
      assert.ok(!isWaitTarget(step.target), `${step.target} is not point-only`);
      assert.ok(step.caption && step.caption.length <= MAX_CAPTION, step.caption);
      assert.equal(step.caption[0], step.caption[0].toUpperCase());
      for (const id of step.turn || []) { assert.ok(isWaitTarget(id), id); assert.ok(TURN_CAPTIONS[id]); }
    }
  }
});

test('agent paths: destinations from the replies the Tutor sends today', () => {
  const pane = tool => ({ tool, guide_id: G, title: 'Bio', class_id: C });
  const reply = { action: 'navigate', link: { href: `/learn/${G}?checkin=1`, label: 'Learn for Bio' }, pane: pane('learn') };
  assert.deepEqual(destinationFromReply(reply), { kind: 'tool', tool: 'learn', guideId: G, classId: C, href: `/learn/${G}?checkin=1` });
  assert.deepEqual(destinationFromReply(reply, paneFromMessage(reply)), { kind: 'pane', tool: 'learn', guideId: G, classId: C });
  assert.equal(destinationFromHref(`/flashcards/study?guideId=${G}`).tool, 'flashcards');
  assert.equal(destinationFromHref(`/guide/${G}`, C).kind, 'guide');
  assert.deepEqual(destinationFromHref(`/folder/${C}`), { kind: 'class', classId: C, href: `/folder/${C}` });
  assert.deepEqual(destinationFromHref('/week'), { kind: 'page', page: 'week', href: '/week' });
  for (const page of ['dashboard', 'library', 'calendar', 'progress', 'settings', 'canvas', 'assistant']) assert.equal(destinationFromHref('/' + page).page, page);
  assert.equal(destinationFromHref('https://evil.example/x'), null);
  assert.equal(destinationFromHref('//evil.example'), null);
  assert.equal(destinationFromHref('/somewhere-else'), null);
});

test('agent paths: captions are sentence case, 32 characters at most, no emoji', () => {
  assert.equal(caption('opening Learn'), 'Opening Learn');
  assert.equal(caption('Making a study guide ✨'), 'Making a study guide');
  const long = caption('Opening a very long guide name that goes on and on');
  assert.ok(long.length <= 32 && long.endsWith('…'));
  for (const text of Object.values(TURN_CAPTIONS)) assert.equal(caption(text), text);
});
