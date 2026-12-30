// Cordia's cursor (docs/redesign/AGENT-CURSOR.md, "It really clicks through the app", item 4): the path
// resolver. It turns a destination the Tutor's reply already decided (a study tool on a guide, a guide, a class,
// a page, Record lecture, Plan my week) into the clicks a person would make from where the student is now.
//
// THE RULE (Jude, round 5): the cursor always walks the app's real navigation to the real page (sidebar class ->
// Guides tab -> the guide -> the tool's tab), never a chat message's tool card and never the tool pane. A reply
// that would have opened a pane opens the tool's own page instead (destinationFromReply); the pane is only for a
// student's own click on a tool card. No destination here is a pane, and no step is a chat card or a pane control
// (CHAT_AND_PANE_IDS, checked by web/tests/agent-paths.test.mjs). A plain table per destination, never a model call. Pure, so web/tests/agent-paths.test.mjs
// can check every path from every starting place.
//
// Every step names a registered id (lib/agentTargets.mjs); the cursor never finds anything by CSS selector or
// text. It is keyed on the DESTINATION the reply carries (tool + guide id, class id, page, pane), never on the
// backend tool's name, so TU2's renamed tools (open_tool, open_guide, open_class, open_page, open_record_lecture,
// open_plan_my_week) resolve through the same table.
//
// Layouts: 'shell' is the new shell (the sidebar and a guide's tabs, 768px and up with the switch on); 'legacy' is today's
// navigation on a wide window (components/LegacySidebar.js's side nav); 'phone' is under 768px (LegacySidebar's
// bottom tab bar). T9 redoes the phone layout and updates the phone rows here.

import { navLayout } from './navItems.mjs';
import { movedHref } from './moved.mjs';
import { paneFromLink, paneHref, PANE_TOOLS } from './toolPane.mjs';

// Ids the cursor may never step on: a chat message's tool card and the pane's own controls. The rule above in code.
export const CHAT_AND_PANE_IDS = /^(pane\.|tool-card|chat\.card|toolpane\.)/;

const GUIDE_TOOLS = ['learn', 'flashcards', 'quiz', 'practice'];
const TOOL_NAMES = { learn: 'Learn', flashcards: 'Flashcards', quiz: 'Quiz', practice: 'Practice', outline: 'Outline', week: 'Plan my week' };
const PAGE_NAMES = { library: 'Library', calendar: 'Calendar', progress: 'Progress', dashboard: 'Today', assistant: 'Assistant', settings: 'Settings', week: 'Plan my week' };
// The pages the Tutor opens by name (backend/routers/chat.py PAGES) (/canvas opens its place in
// Settings now, lib/moved.mjs). Plan my week is on Today: paneFromLink reads its link.
const PAGE_PATHS = { '/library': 'library', '/calendar': 'calendar', '/progress': 'progress', '/dashboard': 'dashboard', '/assistant': 'assistant', '/settings': 'settings' };

export const MAX_CAPTION = 32;

// A caption as the pill shows it: sentence case, no emoji, at most 32 characters (an ellipsis when cut).
export function caption(text) {
  const plain = String(text || '').replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  const sentence = plain.charAt(0).toUpperCase() + plain.slice(1);
  return sentence.length > MAX_CAPTION ? sentence.slice(0, MAX_CAPTION - 1).trimEnd() + '…' : sentence;
}

// The student's turn on a point-only control (item 8): what the caption says while the cursor waits there.
export const TURN_CAPTIONS = {
  'wait.record.mic': 'Your turn: press Allow',
  'wait.record.consent.check': 'Your turn: tick the box',
  'wait.record.consent': 'Your turn: press Continue',
  'wait.upgrade.record': 'Your turn: choose a plan',
};

// ---- Destinations ----

// The destination a Tutor reply carries, or null: { kind: 'tool', tool, guideId, classId, href } for a study
// tool's page, { kind: 'guide', guideId, classId, href }, { kind: 'class', classId, href }, { kind: 'page', page,
// href }. `pane` is what the chat would have opened beside itself (lib/toolPane.mjs paneFromMessage): the cursor
// goes to that tool's own page instead (paneHref keeps its set and query), never to the pane.
export function destinationFromReply(reply, pane = null) {
  const classOf = String(reply?.pane?.class_id || reply?.guide?.folder_id || pane?.classId || '');
  if (pane && PANE_TOOLS[pane.tool]) return destinationFromHref(paneHref(pane), classOf);
  return destinationFromHref(reply?.link?.href, classOf);
}

// Where a reply that would have opened a pane goes instead: the tool's own page (the same set and query).
export const pageForPane = pane => paneHref(pane);

export function destinationFromHref(href, classId = '') {
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')) return null;
  href = movedHref(href);
  const tool = paneFromLink(href);
  if (tool && tool.tool === 'week') return { kind: 'page', page: 'week', href };
  if (tool && tool.tool === 'outline') return { kind: 'guide', guideId: tool.guideId, classId: String(classId || ''), href };
  if (tool) return { kind: 'tool', tool: tool.tool, guideId: tool.guideId, classId: String(classId || ''), href };
  const path = href.split(/[?#]/)[0];
  const folder = path.match(/^\/folder\/([^/]+)$/);
  if (folder) {
    // A malformed escape (/folder/%E0%A4%A) is no destination, never a thrown URIError (M3).
    try { return { kind: 'class', classId: decodeURIComponent(folder[1]), href }; } catch { return null; }
  }
  if (PAGE_PATHS[path]) return { kind: 'page', page: PAGE_PATHS[path], href };
  return null;
}

// Record lecture (TU2's open_record_lecture) has no link: it is the recorder itself.
export const RECORD_DESTINATION = { kind: 'record' };

// What the destination is called, for the log and the "Stopped" line.
export function destinationLabel(destination) {
  if (!destination) return '';
  if (destination.kind === 'tool') return TOOL_NAMES[destination.tool] || 'the tool';
  if (destination.kind === 'guide') return 'your guide';
  if (destination.kind === 'class') return 'your class';
  if (destination.kind === 'record') return 'Record lecture';
  return PAGE_NAMES[destination.page] || 'the page';
}

// The chat's line when the student stopped a walk (any stop by them, their turn included), or null: none when they
// did their turn (reason 'turn') or a new reply took over ('superseded').
const past = text => String(text || '').replace(/^Opening /, 'opened ').replace(/^Starting /, 'started ').replace(/^Closing /, 'closed ');
export function stopNote(result, destination) {
  if (!result || result.status !== 'stopped' || ['turn', 'superseded'].includes(result.reason)) return null;
  const done = result.done?.length ? ' Done: ' + result.done.map(past).join(', ') + '.' : ' Nothing was opened yet.';
  return `Stopped while ${result.at ? result.at.charAt(0).toLowerCase() + result.at.slice(1) : 'opening ' + destinationLabel(destination)}.${done}`;
}

// ---- Where the student is ----

const one = value => (Array.isArray(value) ? value[0] : value);

// The guide the current page is about (the same rule as lib/shellTools.mjs pageGuideId).
function pageGuide(state) {
  const query = state.query || {};
  if (state.pathname === '/guide/[id]') return String(one(query.id) || '');
  if (['/learn/[guideId]', '/quiz/[guideId]', '/nclex/[guideId]', '/practice/[guideId]', '/flashcards/study'].includes(state.pathname)) return String(one(query.guideId) || '');
  return '';
}

const TOOL_ROUTES = { learn: '/learn/[guideId]', quiz: '/quiz/[guideId]', practice: '/practice/[guideId]', flashcards: '/flashcards/study' };

// Already there: the page is the destination (an open pane never counts: the destination is the page).
export function alreadyThere(destination, state) {
  if (!destination) return false;
  const guide = pageGuide(state);
  switch (destination.kind) {
    case 'tool': return state.pathname === TOOL_ROUTES[destination.tool] && guide === destination.guideId;
    case 'guide': return state.pathname === '/guide/[id]' && guide === destination.guideId;
    case 'class': return state.pathname === '/folder/[id]' && String(one(state.query?.id) || '') === destination.classId;
    case 'page': return destination.page === 'week' ? state.pathname === '/dashboard' && one(state.query?.plan) === 'week' : state.pathname === '/' + destination.page;
    default: return false;
  }
}

// ---- The table ----

const step = (target, text, extra = {}) => ({ target, caption: caption(text), ...extra });

// The new shell's sidebar holds what the student keeps in it (Edit sidebar…, lib/navItems.mjs); the rest is in More, so
// the walk opens More first and presses the item there.
const SHELL_PAGES = ['dashboard', 'library', 'calendar', 'progress', 'assistant'];
const DEFAULT_SHOWN = navLayout(null).shown.map(item => item.key);
function sidebarSteps(key, text, shown = DEFAULT_SHOWN) {
  return [...(shown.includes(key) ? [] : [step('sidebar.more', 'Opening More')]), step('sidebar.' + key, text)];
}
// The phone menu follows the same choice: a tile, or under its own More.
function menuSteps(key, text, shown = DEFAULT_SHOWN) {
  return [step('phone.menu', 'Opening the menu'), ...(shown.includes(key) ? [] : [step('menu.more', 'Opening More')]), step('menu.' + key, text)];
}

// Where the shell, legacy navigation and phone open their top-level places.
function placeSteps(page, state) {
  const { layout, sidebarItems } = state;
  const text = 'Opening ' + PAGE_NAMES[page];
  if (layout === 'shell') return SHELL_PAGES.includes(page) ? sidebarSteps(page, text, sidebarItems) : null;
  if (layout === 'phone' && state.phoneMenu) return SHELL_PAGES.includes(page) ? menuSteps(page, text, sidebarItems) : null;
  const bar = layout === 'phone' ? 'tabbar.' : 'nav.';
  // Phones have Today, Library, Calendar and Assistant in the tab bar; the wide legacy nav has Progress too.
  const there = layout === 'phone' ? ['dashboard', 'library', 'calendar', 'assistant'] : ['dashboard', 'library', 'calendar', 'progress', 'assistant'];
  if (there.includes(page)) return [step(bar + page, 'Opening ' + PAGE_NAMES[page])];
  return null;
}

// To a class page: the sidebar's own link when the class is listed there (it lists every class, once they have loaded), else Library's link to it
// (Library lists every class, in its rows and in its cards).
function classSteps(classId, state) {
  const layout = state.layout;
  if (layout === 'shell' && (state.sidebarClassIds || []).includes(classId)) return [step('sidebar.class:' + classId, 'Opening your class')];
  // The phone menu lists every class.
  if (layout === 'phone' && state.phoneMenu) return [step('phone.menu', 'Opening the menu'), step('menu.class:' + classId, 'Opening your class')];
  const library = placeSteps('library', state) || [];
  return [...(state.pathname === '/library' ? [] : library), step('library.class:' + classId, 'Opening your class')];
}

// To a guide's page (its Outline). TU4a-fix8 (Jude, 2026-12-11): every click is walked, no shortcut. A guide in a class
// goes class -> Guides tab -> the guide's row, whichever way the class is reached (the sidebar, or Library for the
// classes the sidebar does not list, and on phones and today's navigation, which have no sidebar list). Only a guide
// in no class opens from Library's own row, which may sit in a collapsed group (Miscellaneous): `reveal` lists the
// closed controls that hold it, opened with a real click when the page has drawn and the row is not there.
function guideSteps(destination, state) {
  const { guideId, classId } = destination;
  const onClass = classId && state.pathname === '/folder/[id]' && String(one(state.query?.id) || '') === classId;
  if (classId) {
    return [
      ...(onClass ? [] : classSteps(classId, state)),
      step('class.tab.guides', 'Opening Guides'),
      step('guide.row:' + guideId, 'Opening your guide'),
    ];
  }
  const library = placeSteps('library', state) || [];
  return [
    ...(state.pathname === '/library' ? [] : library),
    step(`library.row:guide:${guideId}`, 'Opening your guide', { reveal: LIBRARY_UNFILED_WAYS, revealCaption: caption('Opening Miscellaneous') }),
  ];
}
// The controls that hold Library's guides that are in no class when closed: the Miscellaneous card (cards view) and its
// group's fold (rows view).
export const LIBRARY_UNFILED_WAYS = ['library.misc', 'library.class-toggle:none'];

// resolvePath(destination, state) -> { steps: [{ target, caption, turn? }], direct: bool, reason }
// state: { pathname, query, layout: 'shell' | 'legacy' | 'phone', sidebarClassIds, sidebarItems, folded, tutorOpen, phoneMenu, guideTabs }
// (sidebarItems: the keys of lib/navItems.mjs that are in the sidebar, or on the phone menu's tiles, now; without it,
// today's layout; guideTabs: a phone with the new shell's switch on, where a guide's tools are a bar at the bottom)
// `direct` (no steps): open it without the cursor (already there, or no path through the UI yet).
// A folded sidebar keeps its places and class icons (styles/system.css), so a fold changes no row here. An open
// pane changes nothing either: the walk leaves the chat for the real page whatever the pane shows.
export function resolvePath(destination, state = {}) {
  // A chat open on a class's page covers the class (its tabs, and on a phone the top bar with the menu): its own ← comes
  // first, unless the walk starts in the sidebar, which shows beside it.
  const classChat = state.pathname === '/folder/[id]' && Boolean(one(state.query?.chat));
  const plan = resolveSteps(destination, classChat && state.guideTabs ? { ...state, phoneMenu: true } : state);
  if (classChat && !plan.direct && !/^(sidebar|nav)\./.test(plan.steps[0]?.target || '')) plan.steps = [step('class.back', 'Closing the chat'), ...plan.steps];
  // Phones: the full-screen Tutor covers the tab bar and the page, so the walk first closes it with its own Close
  // (a real click on a registered target), then walks in the open (M1).
  if (!plan.direct && state.tutorOpen && (state.layout || 'shell') === 'phone') {
    return { ...plan, steps: [step('tutor.close', 'Closing the Tutor'), ...plan.steps] };
  }
  return plan;
}

// Where the ring lands when a place opens without the cursor (Instant, cursor off, and the places with no path
// yet): the destination's own registered element once its page has drawn, the first of these that shows (L2).
// Canvas has none yet, and Progress has none on phones.
export function arrivalTargets(destination, layout = 'shell') {
  if (!destination) return [];
  // The place's own button in the navigation, where it has one (the sidebar, the wide nav, the phone tab bar).
  const navs = { shell: ['dashboard', 'library', 'calendar', 'progress'], legacy: ['dashboard', 'library', 'calendar', 'progress', 'assistant'], phone: ['dashboard', 'library', 'calendar', 'assistant'] };
  // In the shell a page the student took out of the sidebar is in More: that is what lights, so the ring lands there.
  const nav = page => ((navs[layout] || []).includes(page) ? [(layout === 'shell' ? 'sidebar.' : layout === 'phone' ? 'tabbar.' : 'nav.') + page, ...(layout === 'shell' ? ['sidebar.more'] : [])] : []);
  switch (destination.kind) {
    case 'tool': {
      const own = { learn: ['learn.start', 'learn.set', 'learn.overview'], quiz: ['quiz.start', 'quiz.mode.quiz'], practice: ['practice.answer', 'practice.generate', 'practice.upload'] }[destination.tool] || [];
      return [...own, ...(layout === 'shell' ? ['guide.tab.' + destination.tool] : [])];
    }
    case 'guide': return ['guide.title'];
    case 'class': return [layout === 'shell' ? 'class.tab.chats' : 'class.tab.guides', ...(layout === 'shell' ? ['sidebar.class:' + destination.classId] : [])];
    case 'record': return ['record.start'];
    case 'page': {
      // Settings rings the tab it opens on (?section=tutor), else Account.
      const section = String(destination.href || '').match(/[?&]section=([a-z]+)/)?.[1] || 'account';
      const own = { library: ['library.search'], calendar: ['calendar.week'], week: ['week.plan', 'today.plan'], settings: ['settings.tab.' + section] }[destination.page] || [];
      return [...own, ...nav(destination.page)];
    }
    default: return [];
  }
}

function resolveSteps(destination, state = {}) {
  const none = reason => ({ steps: [], direct: true, reason });
  if (!destination) return none('no destination');
  if (destination.kind !== 'record' && alreadyThere(destination, state)) return none('already there');
  const layout = state.layout || 'shell';
  const ctx = { ...state, layout };
  switch (destination.kind) {
    case 'tool': {
      if (!GUIDE_TOOLS.includes(destination.tool) || !destination.guideId) return none('unknown tool');
      const name = 'Opening ' + TOOL_NAMES[destination.tool];
      const guide = pageGuide(ctx);
      const tab = step('guide.tab.' + destination.tool, name);
      // With the new shell's switch on, a guide and every study screen of it carry the guide's tabs, Quiz included
      // (components/GuideTabs.js: across the top, or a phone's bar at the bottom).
      const tabs = layout === 'shell' || (layout === 'phone' && Boolean(ctx.guideTabs));
      if (tabs && guide === destination.guideId) return { steps: [tab], direct: false };
      // Elsewhere the guide's page has a tab for Learn, Flashcards and Practice, and none for Quiz (round 5: it only
      // shows in a walkthrough, so the walk missed it): Quiz is Learn's "Test yourself › Quiz".
      const finish = destination.tool !== 'quiz' || tabs ? [tab]
          : ctx.pathname === '/learn/[guideId]' && guide === destination.guideId ? [step('learn.quiz', name)]
            : [step('guide.tab.learn', 'Opening Learn'), step('learn.quiz', name)];
      if (destination.tool === 'quiz' && !tabs && ctx.pathname === '/learn/[guideId]' && guide === destination.guideId) return { steps: finish, direct: false };
      if (ctx.pathname === '/guide/[id]' && guide === destination.guideId) return { steps: finish, direct: false };
      return { steps: [...guideSteps(destination, ctx), ...finish], direct: false };
    }
    case 'guide':
      return destination.guideId ? { steps: guideSteps(destination, ctx), direct: false } : none('no guide');
    case 'class': {
      return { steps: classSteps(destination.classId, ctx), direct: false };
    }
    case 'page': {
      // Plan my week is a button on Today.
      if (destination.page === 'week') return { steps: [...(ctx.pathname === '/dashboard' ? [] : placeSteps('dashboard', ctx)), step('today.plan', 'Opening Plan my week')], direct: false };
      const steps = placeSteps(destination.page, ctx);
      return steps ? { steps, direct: false } : none('no path to ' + destination.page);
    }
    case 'record': {
      const start = step('record.start', 'Starting the recording', { turn: ['wait.record.consent.check', 'wait.record.consent', 'wait.record.mic', 'wait.upgrade.record'] });
      if (layout === 'shell') return { steps: [...sidebarSteps('record', 'Opening Record lecture', ctx.sidebarItems), start], direct: false };
      if (layout === 'phone' && ctx.phoneMenu) return { steps: [...menuSteps('record', 'Opening Record lecture', ctx.sidebarItems), start], direct: false };
      const open = layout === 'phone' ? 'tabbar.new' : 'nav.new';
      return { steps: [step(open, 'Opening New'), step('newsheet.mode:record', 'Opening Record lecture'), start], direct: false };
    }
    default:
      return none('unknown destination');
  }
}

// Has the walk arrived? The same test as alreadyThere.
export const arrived = alreadyThere;
