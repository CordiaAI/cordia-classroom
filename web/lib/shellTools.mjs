// The app shell: what the sidebar lists besides classes and chats, where each place goes, which item is the
// current place, and the tabs on a guide. Pure, so the rules can be tested in Node (web/tests/app-shell.test.mjs);
// components/Sidebar.js and components/GuideTabs.js render it. To reorder or rename the navigation, change these
// lists: nothing else holds an order.

// The sidebar's places, top to bottom. `icon` names a lucide icon (Sidebar maps it). `flag` shows a place only
// where that site switch is on.
export const SIDEBAR_PLACES = [
  { key: 'dashboard', label: 'Dashboard', icon: 'House', href: '/dashboard' },
  { key: 'library', label: 'Library', icon: 'BookOpen', href: '/library' },
  { key: 'calendar', label: 'Calendar', icon: 'Calendar', href: '/calendar' },
  { key: 'week', label: 'Plan my week', icon: 'CalendarCheck', href: '/week' },
  { key: 'progress', label: 'Progress', icon: 'ChartLine', href: '/progress' },
  { key: 'discover', label: 'Discover', icon: 'Compass', href: '/explore', flag: 'discover' },
];

export function sidebarPlaces({ discover = false } = {}) {
  return SIDEBAR_PLACES.filter(item => item.flag !== 'discover' || discover);
}

// The sidebar's More menu: every other tool in the feature map (docs/redesign/PLAN.md). NCLEX shows only when the
// student has nursing material.
export const MORE_TOOLS = [
  { key: 'write', label: 'Write cards', icon: 'PenLine', meta: 'Your own cards, or import a set', href: '/create' },
  { key: 'record', label: 'Record lecture', icon: 'Mic', meta: 'Notes write themselves in class' },
  { key: 'nclex', label: 'NCLEX', icon: 'Stethoscope', meta: 'Nursing questions, NCLEX style', nursing: true },
  { key: 'study', label: 'Study now', icon: 'Zap', meta: 'Due cards from every guide', href: '/session' },
  { key: 'assistant', label: 'Assistant', icon: 'MessageCircle', meta: 'Cordia Assistant settings', href: '/assistant' },
];

// The tabs on a guide, in order: the outline and each way to study it. The guide page and every study screen show
// the same strip in the same place (components/GuideTabs.js), so the tools are inside the guide.
export const GUIDE_TABS = [
  { key: 'outline', label: 'Guide', icon: 'NotebookText' },
  { key: 'learn', label: 'Learn', icon: 'GraduationCap' },
  { key: 'flashcards', label: 'Flashcards', icon: 'Layers' },
  { key: 'quiz', label: 'Quiz', icon: 'ListChecks' },
  { key: 'practice', label: 'Practice', icon: 'PencilLine' },
  { key: 'nclex', label: 'NCLEX', icon: 'Stethoscope', nursing: true },
];

export function guideTabs({ nursing = false } = {}) {
  return GUIDE_TABS.filter(tab => !tab.nursing || nursing);
}

export function moreTools({ nursing = false } = {}) {
  return MORE_TOOLS.filter(item => !item.nursing || nursing);
}

const one = value => (Array.isArray(value) ? value[0] : value);

// The guide the page is about, so a tool opens on the same material.
export function pageGuideId(pathname, query = {}) {
  if (pathname === '/guide/[id]') return String(one(query.id) || '');
  if (['/learn/[guideId]', '/quiz/[guideId]', '/nclex/[guideId]', '/practice/[guideId]', '/flashcards/study'].includes(pathname)) return String(one(query.guideId) || '');
  return '';
}

// With no guide open, Learn, Flashcards, Quiz and Practice open the Library as a picker for that
// tool (/library?for=<tool>), on one class with &class=<id> (the class page's own tools).
export const LIBRARY_PICKS = {
  learn: { filter: 'learn', title: 'Choose a set to learn' },
  flashcards: { filter: 'flashcards', title: 'Choose a set to flip' },
  quiz: { filter: 'quiz', title: 'Choose a guide to quiz' },
  practice: { filter: 'practice', title: 'Choose a set to practice' },
};

// The tool the Library is picking a set for, or ''.
export function libraryPick(query = {}) {
  const key = String(one(query.for) || '');
  return Object.prototype.hasOwnProperty.call(LIBRARY_PICKS, key) ? key : '';
}

// Where a guide's tab goes.
export function guideTabHref(key, guideId) {
  const guide = encodeURIComponent(guideId);
  switch (key) {
    case 'learn': return `/learn/${guide}`;
    case 'flashcards': return `/flashcards/study?guideId=${guide}`;
    case 'quiz': return `/quiz/${guide}`;
    case 'practice': return `/practice/${guide}`;
    case 'nclex': return `/nclex/${guide}`;
    default: return `/guide/${guide}`;
  }
}

// The tab a page is, or '' (a page with no guide has no strip).
const TAB_ROUTES = { '/guide/[id]': 'outline', '/learn/[guideId]': 'learn', '/flashcards/study': 'flashcards', '/quiz/[guideId]': 'quiz', '/practice/[guideId]': 'practice', '/nclex/[guideId]': 'nclex' };
export function guideTabCurrent(pathname, query = {}) {
  return pageGuideId(pathname, query) ? TAB_ROUTES[pathname] || '' : '';
}

// A class's own tools: the Library picker for that tool, on that class's sets.
export function classToolHref(key, classId) {
  return `/library?for=${key}&class=${encodeURIComponent(classId)}`;
}

// Where a More item goes. Record opens the New sheet (null). NCLEX opens on the page's guide when there is one.
export function moreHref(key, pathname = '', query = {}) {
  const guide = pageGuideId(pathname, query);
  if (key === 'nclex') return guide ? guideTabHref('nclex', guide) : '/library?filter=guides';
  return MORE_TOOLS.find(item => item.key === key)?.href || null;
}

// The place in the sidebar this page is under, or ''. A guide and its study screens are in the Library.
const LIBRARY_PAGES = ['/library', '/smartnotes', '/lecture/[id]', '/practice', ...Object.keys(TAB_ROUTES)];
const MORE_PAGES = ['/assistant', '/session', '/create'];
export function placeCurrent(pathname) {
  if (LIBRARY_PAGES.includes(pathname)) return 'library';
  if (pathname === '/calendar' || pathname.startsWith('/calendar/')) return 'calendar';
  if (pathname === '/explore') return 'discover';
  if (MORE_PAGES.includes(pathname)) return 'more';
  return ['/dashboard', '/week', '/progress'].includes(pathname) ? pathname.slice(1) : '';
}

// The one sidebar item for this page, or '': 'new' (the chat home, or a new Tutor chat), 'chat:<id>' (the
// open chat: /chat/<id>, or the Tutor page's live conversation, liveChatId), 'class:<id>' (a class
// listed in the sidebar), 'account' (Settings, Billing), 'place:<key>' (Dashboard, Library and so on, or More).
export function sidebarCurrent(pathname, query = {}, { classIds = [], liveChatId = '' } = {}) {
  if (pathname === '/home') return 'new';
  if (pathname === '/chat/[id]') return one(query.id) ? 'chat:' + one(query.id) : 'new';
  if (pathname === '/tutor') return liveChatId ? 'chat:' + liveChatId : 'new';
  if (pathname === '/folder/[id]' && classIds.includes(String(one(query.id) || ''))) return 'class:' + one(query.id);
  if (pathname === '/settings' || pathname.startsWith('/settings/') || pathname === '/billing') return 'account';
  const place = placeCurrent(pathname);
  return place ? 'place:' + place : '';
}

// What a chat is called before the server has named it (V8d). The server writes the title: the model's, else a
// cleaned-up version of the first message (backend services/chat_title_fallback.py). The web does no cleaning of its own and
// never shows the raw text, so until the list answers with the server's title this is a plain placeholder.
export const NEW_CHAT_TITLE = 'New chat';
export function chatTitle() {
  return NEW_CHAT_TITLE;
}

// Recent chats, as the saved-chats store gives them (lib/chats.js: newest first, the live
// conversation included). Every chat opens at /chat/<id>.
export function recentChats(chats, limit = 30) {
  return (Array.isArray(chats) ? chats : []).filter(chat => chat?.id).slice(0, limit).map(chat => ({
    key: 'chat:' + chat.id, id: String(chat.id), title: String(chat.title || '').trim() || 'Tutor chat',
    href: '/chat/' + encodeURIComponent(chat.id), live: Boolean(chat.live), classId: chat.class_id || null,
  }));
}
