import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_AND_PANE_IDS, pageForPane, arrivalTargets, stopNote, caption, destinationFromHref, destinationFromReply, resolvePath, alreadyThere, RECORD_DESTINATION, MAX_CAPTION, TURN_CAPTIONS } from '../lib/agentPaths.mjs';
import { AGENT_TARGETS, AGENT_TARGET_PATTERNS, isAgentTarget, isWaitTarget } from '../lib/agentTargets.mjs';
import { navLayout } from '../lib/navItems.mjs';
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
const PANE = { ...HOME, pathname: '/chat/[id]', query: { id: 'c1' } };
const PHONE = { pathname: '/dashboard', query: {}, layout: 'phone', sidebarClassIds: [], pane: null };
const LEGACY = { pathname: '/dashboard', query: {}, layout: 'legacy', sidebarClassIds: [], pane: null };
const PHONE_MENU = { ...PHONE, phoneMenu: true, guideTabs: true };
const PLACES = { HOME, CLASS, GUIDE, LEARN, FOLDED, PANE, PHONE, PHONE_MENU, LEGACY };

const learn = { kind: 'tool', tool: 'learn', guideId: G, classId: C, href: `/learn/${G}` };

test('agent paths: Open Learn on my guide, from every starting place (the spec\'s own example first)', () => {
  assert.deepEqual(ids(resolvePath(learn, HOME)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, FOLDED)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn'], 'a folded sidebar keeps its class dots');
  assert.deepEqual(ids(resolvePath(learn, CLASS)), ['class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, GUIDE)), ['guide.tab.learn']);
  assert.equal(resolvePath(learn, LEARN).direct, true, 'already on Learn for this guide');
  assert.deepEqual(ids(resolvePath(learn, PANE)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, PHONE)), ['tabbar.library', `library.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath(learn, LEGACY)), ['nav.library', `library.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
});

test('agent paths: a chat open on a class page is closed first, unless the sidebar shows beside it', () => {
  const chat = { pathname: '/folder/[id]', query: { id: C, chat: 's1' } };
  const guide = { kind: 'guide', guideId: G, classId: C };
  const calendar = { kind: 'page', page: 'calendar', href: '/calendar' };
  // The open chat hides the phone's top bar, so its menu isn't on screen until the chat closes.
  const phone = { ...PHONE_MENU, phoneMenu: false, ...chat };
  assert.deepEqual(ids(resolvePath(calendar, phone)), ['class.back', 'phone.menu', 'menu.calendar']);
  assert.deepEqual(ids(resolvePath(guide, phone)), ['class.back', 'class.tab.guides', `guide.row:${G}`]);
  assert.deepEqual(ids(resolvePath(guide, { ...HOME, ...chat })), ['class.back', 'class.tab.guides', `guide.row:${G}`]);
  assert.deepEqual(ids(resolvePath(calendar, { ...HOME, ...chat })), ['sidebar.calendar']);
  assert.equal(resolvePath({ kind: 'class', classId: C }, phone).direct, true);
});

test('agent paths: every study tool on a guide, from every place', () => {
  for (const tool of ['learn', 'flashcards', 'quiz', 'practice']) {
    const dest = { kind: 'tool', tool, guideId: G, classId: C };
    for (const [name, place] of Object.entries(PLACES)) {
      const path = resolvePath(dest, place);
      if (path.direct) { assert.ok(alreadyThere(dest, place), `${tool} from ${name}`); continue; }
      const shell = (place.layout || 'shell') === 'shell' || Boolean(place.guideTabs);
      const want = tool === 'quiz' && !shell ? 'learn.quiz' : 'guide.tab.' + tool;
      assert.equal(path.steps.at(-1).target, want, `${tool} from ${name}`);
    }
  }
  // Quiz: the guide's own tab in the shell; Learn's "Test yourself › Quiz" elsewhere, where the guide page has no Quiz
  // tab outside a walkthrough.
  const quiz = { kind: 'tool', tool: 'quiz', guideId: G, classId: C };
  assert.deepEqual(ids(resolvePath(quiz, HOME)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.quiz']);
  assert.deepEqual(ids(resolvePath(quiz, { ...HOME, pathname: '/guide/[id]', query: { id: G } })), ['guide.tab.quiz']);
  assert.deepEqual(ids(resolvePath(quiz, PHONE)), ['tabbar.library', `library.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn', 'learn.quiz']);
  assert.deepEqual(ids(resolvePath(quiz, LEGACY)), ['nav.library', `library.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn', 'learn.quiz']);
  assert.deepEqual(ids(resolvePath(quiz, { ...LEGACY, pathname: '/learn/[guideId]', query: { guideId: G } })), ['learn.quiz']);
  // A phone with the switch on has the same tabs in its bottom bar, on the guide and on every study screen of it.
  assert.deepEqual(ids(resolvePath(quiz, PHONE_MENU)), ['phone.menu', `menu.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.quiz']);
  for (const pathname of ['/learn/[guideId]', '/practice/[guideId]', '/flashcards/study']) {
    assert.deepEqual(ids(resolvePath(quiz, { ...PHONE_MENU, phoneMenu: false, pathname, query: { guideId: G } })), ['guide.tab.quiz'], pathname);
  }
  assert.deepEqual(ids(resolvePath(quiz, { ...PHONE_MENU, pathname: '/guide/[id]', query: { id: G } })), ['guide.tab.quiz']);
  // From Quiz on the same guide, the guide's strip opens Learn on it (components/GuideTabs.js).
  assert.deepEqual(ids(resolvePath(learn, { ...HOME, pathname: '/quiz/[guideId]', query: { guideId: G } })), ['guide.tab.learn']);
  // A guide in no class: Library's own row. A class the sidebar has not loaded (TU4a-fix8: it used to shortcut to Library's
  // row for the guide and skip the class and its Guides tab): Library's link to the class, then its Guides tab, the row, the tool.
  assert.deepEqual(ids(resolvePath({ ...learn, classId: '' }, HOME)), ['sidebar.library', `library.row:guide:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath({ ...learn, classId: OTHER_C }, HOME)), ['sidebar.library', `library.class:${OTHER_C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath({ ...learn, classId: OTHER_C }, { ...HOME, pathname: '/library' })), [`library.class:${OTHER_C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn']);
  assert.deepEqual(ids(resolvePath({ ...learn, classId: '' }, { ...HOME, pathname: '/library' })), [`library.row:guide:${G}`, 'guide.tab.learn']);
});

test('round 5: a reply that would open a pane is walked to the tool\'s real page, never the pane or its card', () => {
  for (const tool of ['learn', 'flashcards', 'quiz', 'practice']) {
    const pane = { tool, guideId: G, classId: C, query: {} };
    const dest = destinationFromReply({ action: 'navigate', pane: { tool, guide_id: G, class_id: C } }, pane);
    assert.equal(dest.kind, 'tool', tool);
    assert.equal(dest.href, pageForPane(pane));
    // From the chat: sidebar class -> Guides -> the guide -> the tool's tab (Quiz too).
    assert.deepEqual(ids(resolvePath(dest, PANE)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.' + tool], tool);
  }
  // Outline is the guide's own page; Plan my week is on Today.
  assert.deepEqual(destinationFromReply({}, { tool: 'outline', guideId: G, classId: C }), { kind: 'guide', guideId: G, classId: C, href: `/guide/${G}` });
  assert.deepEqual(destinationFromReply({}, { tool: 'week', guideId: '' }), { kind: 'page', page: 'week', href: '/dashboard?plan=week' });
  assert.deepEqual(ids(resolvePath({ kind: 'guide', guideId: G, classId: C }, PANE)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`]);
  assert.deepEqual(ids(resolvePath({ kind: 'page', page: 'week' }, PANE)), ['sidebar.dashboard', 'today.plan']);
  // The learn query (test date, check-in) rides along to the page.
  assert.equal(pageForPane({ tool: 'learn', guideId: G, query: { checkin: '1' } }), `/learn/${G}?checkin=1`);
  // On another tool's page of the same guide the strip's link is a real page change: it is the step.
  assert.deepEqual(ids(resolvePath(learn, { ...PANE, pathname: '/quiz/[guideId]', query: { guideId: G } })), ['guide.tab.learn']);
});

// Every starting place, every destination the Tutor can open, every layout: real navigation only.
const EVERY_DEST = [
  ...['learn', 'flashcards', 'quiz', 'practice'].flatMap(tool => [{ kind: 'tool', tool, guideId: G, classId: C }, { kind: 'tool', tool, guideId: G, classId: OTHER_C }, { kind: 'tool', tool, guideId: G, classId: '' }]),
  { kind: 'guide', guideId: G, classId: C }, { kind: 'guide', guideId: G, classId: '' },
  { kind: 'class', classId: C }, { kind: 'class', classId: OTHER_C },
  ...['library', 'calendar', 'progress', 'dashboard', 'assistant', 'week', 'settings'].map(page => ({ kind: 'page', page })),
  RECORD_DESTINATION,
  // What the panes would have held, as the replies now resolve them.
  ...['learn', 'flashcards', 'quiz', 'practice', 'outline', 'week'].map(tool => destinationFromReply({}, { tool, guideId: tool === 'week' ? '' : G, classId: C, query: {} })),
];
const EVERY_PLACE = Object.entries(PLACES).flatMap(([name, place]) => [[name, place], [name + '+tutor', { ...place, tutorOpen: true }]]);
const CARD_FILES = ['components/ToolCard.js', 'components/TutorMessages.js'];

test('round 5: every destination from every starting place resolves to real-navigation steps only', () => {
  for (const dest of EVERY_DEST) {
    assert.notEqual(dest.kind, 'pane');
    for (const [name, place] of EVERY_PLACE) {
      const path = resolvePath(dest, place);
      for (const { target } of path.steps) {
        assert.ok(isAgentTarget(target), `${name} -> ${dest.kind} ${dest.tool || dest.page || ''}: ${target} is registered`);
        assert.ok(!CHAT_AND_PANE_IDS.test(target), `${name} -> ${dest.kind}: ${target} is a chat card or pane control`);
      }
      for (const id of arrivalTargets(dest, place.layout)) assert.ok(!CHAT_AND_PANE_IDS.test(id), `${name}: the ring never lands on ${id}`);
    }
  }
});

test('round 5: the guard fails on a chat card or pane id, and nothing in the chat\'s cards or the pane is registered', () => {
  for (const id of ['pane.card:learn:g1', 'pane.close', 'pane.full', 'tool-card', 'chat.card:quiz']) assert.ok(CHAT_AND_PANE_IDS.test(id), id);
  for (const id of ['sidebar.class:c1', 'class.tab.guides', 'guide.row:g1', 'guide.tab.learn', 'today.plan', 'tabbar.library']) assert.ok(!CHAT_AND_PANE_IDS.test(id), id);
  for (const entry of [...AGENT_TARGETS, ...AGENT_TARGET_PATTERNS]) {
    const id = entry.id || entry.pattern;
    assert.ok(!CHAT_AND_PANE_IDS.test(id), `${id} may not be registered`);
    assert.ok(!CARD_FILES.includes(entry.file), `${id} lives on a chat card or the pane (${entry.file})`);
  }
});

test('agent paths: a guide, a class and the pages', () => {
  const guide = { kind: 'guide', guideId: G, classId: C };
  assert.deepEqual(ids(resolvePath(guide, HOME)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`]);
  assert.deepEqual(ids(resolvePath(guide, CLASS)), ['class.tab.guides', `guide.row:${G}`]);
  assert.equal(resolvePath(guide, GUIDE).direct, true);
  assert.deepEqual(ids(resolvePath(guide, LEARN)), [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`]);
  assert.deepEqual(ids(resolvePath(guide, PHONE)), ['tabbar.library', `library.class:${C}`, 'class.tab.guides', `guide.row:${G}`]);

  const cls = { kind: 'class', classId: C };
  for (const place of [HOME, GUIDE, LEARN, FOLDED, PANE]) assert.deepEqual(ids(resolvePath(cls, place)), [`sidebar.class:${C}`]);
  assert.equal(resolvePath(cls, CLASS).direct, true);
  assert.deepEqual(ids(resolvePath({ kind: 'class', classId: OTHER_C }, HOME)), ['sidebar.library', `library.class:${OTHER_C}`]);
  assert.deepEqual(ids(resolvePath(cls, PHONE)), ['tabbar.library', `library.class:${C}`]);
  assert.deepEqual(ids(resolvePath(cls, LEGACY)), ['nav.library', `library.class:${C}`]);

  const page = name => ({ kind: 'page', page: name });
  assert.deepEqual(ids(resolvePath(page('library'), HOME)), ['sidebar.library']);
  assert.deepEqual(ids(resolvePath(page('calendar'), LEARN)), ['sidebar.calendar']);
  assert.deepEqual(ids(resolvePath(page('progress'), FOLDED)).length, 0, 'already on Progress');
  assert.deepEqual(ids(resolvePath(page('dashboard'), PANE)), ['sidebar.dashboard']);
  assert.deepEqual(ids(resolvePath(page('assistant'), GUIDE)), ['sidebar.more', 'sidebar.assistant']);
  assert.deepEqual(ids(resolvePath(page('library'), PHONE)), ['tabbar.library']);
  assert.equal(resolvePath(page('dashboard'), PHONE).direct, true, 'already on Today');
  assert.deepEqual(ids(resolvePath(page('calendar'), PHONE)), ['tabbar.calendar']);
  assert.deepEqual(ids(resolvePath(page('progress'), LEGACY)), ['nav.progress']);
  // No path through the UI yet (Settings and Canvas have no registered route): opened as today, without the cursor.
  for (const place of [HOME, PHONE]) for (const name of ['settings']) assert.equal(resolvePath(page(name), place).direct, true);
  assert.equal(resolvePath(page('progress'), PHONE).direct, true);
});

test('agent paths: Plan my week and Record lecture', () => {
  const week = { kind: 'page', page: 'week' };
  for (const place of [HOME, CLASS, GUIDE, LEARN, FOLDED, PANE]) assert.deepEqual(ids(resolvePath(week, place)), ['sidebar.dashboard', 'today.plan']);
  for (const place of [PHONE, LEGACY]) assert.deepEqual(ids(resolvePath(week, place)), ['today.plan'], 'on Today already: only its button');
  assert.deepEqual(ids(resolvePath(week, { ...PHONE, pathname: '/library' })), ['tabbar.dashboard', 'today.plan']);
  assert.equal(resolvePath(week, { ...HOME, pathname: '/dashboard', query: { plan: 'week' } }).direct, true, 'the planner is open');

  for (const place of [HOME, CLASS, GUIDE, LEARN, FOLDED, PANE]) {
    const path = resolvePath(RECORD_DESTINATION, place);
    assert.deepEqual(ids(path), ['sidebar.more', 'sidebar.record', 'record.start']);
    assert.deepEqual(path.steps.at(-1).turn, ['wait.record.consent.check', 'wait.record.consent', 'wait.record.mic', 'wait.upgrade.record'], 'consent and the microphone are the student\'s turn');
  }
  assert.deepEqual(ids(resolvePath(RECORD_DESTINATION, PHONE)), ['tabbar.new', 'newsheet.mode:record', 'record.start']);
  assert.deepEqual(ids(resolvePath(RECORD_DESTINATION, LEGACY)), ['nav.new', 'newsheet.mode:record', 'record.start']);
});

test('agent paths: every step is a registered clickable id, never a point-only one, and every turn is point-only', () => {
  const dests = [learn, { ...learn, tool: 'quiz' }, { kind: 'guide', guideId: G, classId: C }, { kind: 'class', classId: OTHER_C }, RECORD_DESTINATION,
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
  // What the chat would have opened in its pane is the tool's own page, its query kept (round 5).
  assert.deepEqual(destinationFromReply(reply, paneFromMessage(reply)), { kind: 'tool', tool: 'learn', guideId: G, classId: C, href: `/learn/${G}?checkin=1` });
  assert.equal(destinationFromHref(`/flashcards/study?guideId=${G}`).tool, 'flashcards');
  assert.equal(destinationFromHref(`/guide/${G}`, C).kind, 'guide');
  assert.deepEqual(destinationFromHref(`/folder/${C}`), { kind: 'class', classId: C, href: `/folder/${C}` });
  assert.deepEqual(destinationFromHref('/week'), { kind: 'page', page: 'week', href: '/dashboard?plan=week' });
  for (const page of ['dashboard', 'library', 'calendar', 'progress', 'settings', 'assistant']) assert.equal(destinationFromHref('/' + page).page, page);
  // The Canvas page is gone: a reply that links it opens Canvas in Settings.
  assert.deepEqual(destinationFromHref('/canvas'), { kind: 'page', page: 'settings', href: '/settings?section=connectors&open=canvas' });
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

// ---- TU4a fix round 2 ----

test('M3: a malformed escape in a class link is no destination, never a thrown URIError (probe P9)', () => {
  assert.equal(destinationFromHref('/folder/%E0%A4%A'), null);
  assert.doesNotThrow(() => destinationFromReply({ action: 'navigate', link: { href: '/folder/%E0%A4%A' } }));
  assert.equal(destinationFromReply({ action: 'navigate', link: { href: '/folder/%E0%A4%A' } }), null);
  assert.equal(destinationFromHref('/folder/bio%20101').classId, 'bio 101');
});

test('M1: on phones with the Tutor open, the walk first closes it with its own registered Close', () => {
  const phone = { pathname: '/dashboard', layout: 'phone', tutorOpen: true };
  for (const destination of [
    { kind: 'page', page: 'library', href: '/library' },
    { kind: 'class', classId: 'c1', href: '/folder/c1' },
    { kind: 'guide', guideId: 'g1', classId: 'c1', href: '/guide/g1' },
    { kind: 'tool', tool: 'learn', guideId: 'g1', classId: 'c1', href: '/learn/g1' },
    { kind: 'record' },
  ]) {
    const steps = resolvePath(destination, phone).steps.map(item => item.target);
    assert.equal(steps[0], 'tutor.close', destination.kind);
    assert.equal(steps.filter(id => id === 'tutor.close').length, 1);
    assert.ok(isAgentTarget('tutor.close'));
    assert.deepEqual(steps.slice(1), resolvePath(destination, { ...phone, tutorOpen: false }).steps.map(item => item.target));
  }
  // Wide windows keep the drawer beside the page; already there opens nothing.
  assert.notEqual(resolvePath({ kind: 'page', page: 'library', href: '/library' }, { layout: 'shell', tutorOpen: true }).steps[0].target, 'tutor.close');
  assert.equal(resolvePath({ kind: 'page', page: 'library', href: '/library' }, { ...phone, pathname: '/library' }).direct, true);
});

test('phones with the menu open every place through it, from a page and from a full-screen chat', () => {
  const learnGuide = { kind: 'tool', tool: 'learn', guideId: 'g1', classId: 'c1', href: '/learn/g1' };
  const page = name => ({ kind: 'page', page: name, href: '/' + name });
  for (const at of [{ pathname: '/dashboard', query: {} }, { pathname: '/chat/[id]', query: { id: 'k1' } }]) {
    const phone = { ...at, layout: 'phone', phoneMenu: true };
    const steps = destination => resolvePath(destination, phone).steps.map(item => item.target);
    for (const name of ['library', 'calendar', 'progress']) assert.deepEqual(steps(page(name)), ['phone.menu', 'menu.' + name]);
    assert.deepEqual(steps(page('week')), at.pathname === '/dashboard' ? ['today.plan'] : ['phone.menu', 'menu.dashboard', 'today.plan'], 'the planner is on Today');
    assert.deepEqual(steps(page('assistant')), ['phone.menu', 'menu.more', 'menu.assistant']);
    assert.deepEqual(steps({ kind: 'class', classId: 'c1' }), ['phone.menu', 'menu.class:c1']);
    assert.deepEqual(steps(learnGuide), ['phone.menu', 'menu.class:c1', 'class.tab.guides', 'guide.row:g1', 'guide.tab.learn']);
    assert.deepEqual(steps({ kind: 'guide', guideId: 'g2', classId: '' }), ['phone.menu', 'menu.library', 'library.row:guide:g2']);
    assert.deepEqual(steps({ kind: 'record' }), ['phone.menu', 'menu.more', 'menu.record', 'record.start']);
  }
});

test('L2/M4: the ring lands on the destination\'s own registered element (a tool, a guide, a class, Settings)', () => {
  for (const layout of ['shell', 'legacy', 'phone']) {
    const tool = arrivalTargets({ kind: 'tool', tool: 'learn', guideId: 'g1' }, layout);
    assert.ok(tool.includes('learn.start'), layout);
    assert.deepEqual(arrivalTargets({ kind: 'guide', guideId: 'g1' }, layout), ['guide.title']);
    assert.equal(arrivalTargets({ kind: 'class', classId: 'c1' }, layout)[0], layout === 'shell' ? 'class.tab.chats' : 'class.tab.guides');
    assert.deepEqual(arrivalTargets({ kind: 'page', page: 'settings', href: '/settings' }, layout), ['settings.tab.account']);
    assert.deepEqual(arrivalTargets({ kind: 'page', page: 'settings', href: '/settings?section=tutor' }, layout), ['settings.tab.tutor']);
    for (const page of ['library', 'calendar', 'progress', 'dashboard', 'assistant', 'week', 'settings']) {
      for (const id of arrivalTargets({ kind: 'page', page, href: '/' + page }, layout)) assert.ok(isAgentTarget(id), `${layout} ${page}: ${id}`);
    }
  }
  assert.deepEqual(arrivalTargets({ kind: 'page', page: 'progress', href: '/progress' }, 'phone'), []);
  assert.deepEqual(arrivalTargets({ kind: 'page', page: 'progress', href: '/progress' }, 'shell'), ['sidebar.progress', 'sidebar.more'], 'in the sidebar, else in More, which is lit');
});

test('Edit sidebar: an item the student took out of the sidebar is pressed in More, and one they put in is one press', () => {
  const place = { ...HOME, sidebarItems: ['make', 'assistant', 'record', 'library'] };
  const walk = (destination, state = place) => resolvePath(destination, state).steps.map(item => item.target);
  assert.deepEqual(walk({ kind: 'page', page: 'calendar', href: '/calendar' }), ['sidebar.more', 'sidebar.calendar']);
  assert.deepEqual(walk({ kind: 'page', page: 'assistant', href: '/assistant' }), ['sidebar.assistant']);
  assert.deepEqual(walk({ kind: 'record' }), ['sidebar.record', 'record.start']);
  assert.deepEqual(walk({ kind: 'guide', guideId: 'g1', classId: '' }, { ...HOME, sidebarItems: [] }).slice(0, 2), ['sidebar.more', 'sidebar.library'], 'a guide in no class goes through the Library, wherever that is');
});

test('Edit sidebar on a phone: the walk presses the tile, or opens More in the menu for an item the student took out', () => {
  const phone = { ...PHONE_MENU, sidebarItems: ['library', 'assistant', 'record'] };
  const walk = destination => resolvePath(destination, phone).steps.map(item => item.target);
  assert.deepEqual(walk({ kind: 'page', page: 'calendar', href: '/calendar' }), ['phone.menu', 'menu.more', 'menu.calendar']);
  assert.deepEqual(walk({ kind: 'page', page: 'assistant', href: '/assistant' }), ['phone.menu', 'menu.assistant']);
  assert.deepEqual(walk({ kind: 'record' }), ['phone.menu', 'menu.record', 'record.start']);
  assert.deepEqual(walk({ kind: 'class', classId: 'c1' }), ['phone.menu', 'menu.class:c1'], 'classes are never in More');
  for (const { key } of navLayout(null, { discover: true, nursing: true, phone: true }).all) assert.ok(isAgentTarget('menu.' + key), key);
});

test('the stop note: every stop by the student; none for their own turn or a reply that took over', () => {
  assert.equal(stopNote({ status: 'stopped', reason: 'esc', done: ['Opening your class'], at: 'Opening Guides' }, { kind: 'guide' }), 'Stopped while opening Guides. Done: opened your class.');
  assert.equal(stopNote({ status: 'stopped', reason: 'click', done: [], at: '' }, { kind: 'class' }), 'Stopped while opening your class. Nothing was opened yet.');
  assert.equal(stopNote({ status: 'stopped', reason: 'turn', done: [], at: 'x' }), null);
  assert.equal(stopNote({ status: 'stopped', reason: 'superseded', done: [], at: 'x' }), null);
  assert.equal(stopNote({ status: 'done', done: [], at: 'x' }), null);
});

// TU4a-fix8 (Jude, 2026-12-11: "walks don't go through every click"): the spec's path is class -> Guides tab -> the guide's
// row -> the tool, for every guide that is in a class, from every starting place and layout, however the class is reached.
// Only a guide in no class opens from Library's own row. A shortcut that skips a step the spec names fails here.
test('fix8: a guide in a class is never opened from a shortcut: every plan walks class, Guides tab, the guide\'s row, then the tool', () => {
  const starts = Object.entries(PLACES).flatMap(([name, place]) => [[name, place], [name + ' (class past the sidebar)', { ...place, sidebarClassIds: [] }]]);
  let checked = 0;
  for (const tool of ['learn', 'flashcards', 'quiz', 'practice']) for (const classId of [C, OTHER_C]) {
    const dest = { kind: 'tool', tool, guideId: G, classId };
    for (const [name, place] of starts) {
      const plan = resolvePath(dest, place);
      if (plan.direct) continue;
      const list = ids(plan);
      const where = `${tool} (class ${classId === C ? 'in sidebar' : 'beyond it'}) from ${name}`;
      assert.ok(!list.some(id => id === `library.row:guide:${G}`), `${where}: no shortcut through Library's guide row: ${list}`);
      const row = list.indexOf(`guide.row:${G}`);
      const onGuide = place.pathname === '/guide/[id]' && place.query?.id === G;
      const sameToolFamily = list.length === 1; // the strip's tab on the guide's own pages
      if (!onGuide && !sameToolFamily) {
        assert.ok(row > 0, `${where}: the guide's row is a step: ${list}`);
        const tab = list.indexOf('class.tab.guides');
        const onClassPage = place.pathname === '/folder/[id]' && place.query?.id === classId;
        if (!onClassPage) assert.ok(tab > -1 && tab < row, `${where}: the Guides tab comes before the row: ${list}`);
        assert.ok(list.findIndex(id => id === `sidebar.class:${classId}` || id === `library.class:${classId}`) < tab || onClassPage, `${where}: the class comes first: ${list}`);
      }
      checked += 1;
    }
  }
  assert.ok(checked >= 60, `${checked} plans checked`);
  // A guide in no class: Library's row, which names the closed places it may sit in so the walk can open them.
  const unfiled = resolvePath({ kind: 'tool', tool: 'learn', guideId: G, classId: '' }, HOME).steps.find(item => item.target === `library.row:guide:${G}`);
  assert.deepEqual(unfiled.reveal, ['library.misc', 'library.class-toggle:none']);
  for (const id of unfiled.reveal) assert.ok(isAgentTarget(id), `${id} is registered`);
});
