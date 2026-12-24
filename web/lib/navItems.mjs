// The student's own navigation: every item the sidebar can show, once, and which of them a student keeps in it
// ("Edit sidebar…"). The sidebar (components/Sidebar.js) and the panel (components/EditSidebar.js) read this one list
// and one saved choice; whatever is not in the sidebar is in its More menu, so no item is ever lost. New chat, the
// classes, the chats, notifications and the account row are not items: they always stay. Pure, tested in
// web/tests/nav-items.test.mjs.

// In today's order. `icon` names a lucide icon (components/navIcons.js). `more`: in More until the student moves it.
// `flag` and `nursing` show an item only where it applies. No href: a button (Make guide, Search, Record lecture), or
// a page that depends on the guide that is open (NCLEX): lib/shellTools.mjs moreHref.
export const NAV_ITEMS = [
  { key: 'make', label: 'Make guide', icon: 'FilePlus', meta: 'From notes, files or a link' },
  { key: 'search', label: 'Search', icon: 'Search', meta: 'Guides, cards, notes and lectures' },
  { key: 'dashboard', label: 'Dashboard', icon: 'House', meta: 'What is due and what to study', href: '/dashboard' },
  { key: 'library', label: 'Library', icon: 'BookOpen', meta: 'Every guide and class', href: '/library' },
  { key: 'calendar', label: 'Calendar', icon: 'Calendar', meta: 'Exams and deadlines', href: '/calendar' },
  { key: 'week', label: 'Plan my week', icon: 'CalendarCheck', meta: 'Study times for what is due', href: '/week' },
  { key: 'progress', label: 'Progress', icon: 'ChartLine', meta: 'Study time and streak', href: '/progress' },
  { key: 'discover', label: 'Discover', icon: 'Compass', meta: 'Public sets from other students', href: '/explore', flag: 'discover' },
  { key: 'write', label: 'Write cards', icon: 'PenLine', meta: 'Your own cards, or import a set', href: '/create', more: true },
  { key: 'record', label: 'Record lecture', icon: 'Mic', meta: 'Notes write themselves in class', more: true },
  { key: 'nclex', label: 'NCLEX', icon: 'Stethoscope', meta: 'Nursing questions, NCLEX style', nursing: true, more: true },
  { key: 'study', label: 'Study now', icon: 'Zap', meta: 'Due cards from every guide', href: '/session', more: true },
  { key: 'assistant', label: 'Assistant', icon: 'MessageCircle', meta: 'Cordia Assistant settings', href: '/assistant', more: true },
];

// A phone has these two in its top bar on every page (New and Search), so its menu, and Edit sidebar there, leave them out.
const PHONE_BAR = ['make', 'search'];

const KEYS = NAV_ITEMS.map(item => item.key);
const known = key => KEYS.includes(key);

// Every key in the student's order. An item added since they saved it goes after the item it follows by default.
function orderOf(choice) {
  const order = [...new Set((Array.isArray(choice?.order) ? choice.order : []).filter(known))];
  if (!order.length) return KEYS;
  KEYS.forEach((key, index) => { if (!order.includes(key)) order.splice(index ? order.indexOf(KEYS[index - 1]) + 1 : 0, 0, key); });
  return order;
}

const isShown = (item, choice) => (typeof choice?.show?.[item.key] === 'boolean' ? choice.show[item.key] : !item.more);

// { all, shown, more }: the items that apply to this student, in their order; the ones in the sidebar; and the rest,
// for More. `phone`: for the phone menu. `keep`: keys shown whatever the choice (a walkthrough's own button, while it points at it).
export function navLayout(choice, { discover = false, nursing = false, phone = false, keep = [] } = {}) {
  const all = orderOf(choice).map(key => NAV_ITEMS[KEYS.indexOf(key)])
    .filter(item => (item.flag !== 'discover' || discover) && (!item.nursing || nursing) && !(phone && PHONE_BAR.includes(item.key)));
  const stays = item => keep.includes(item.key) || isShown(item, choice);
  return { all, shown: all.filter(stays), more: all.filter(item => !stays(item)) };
}

// The saved choice holds only what differs from the default, so an unchanged sidebar is null and follows the default
// if that ever changes. It is small: the whole progress state rides in the account's token (lib/progress.js).
function trim({ show = {}, order }) {
  const changed = Object.fromEntries(NAV_ITEMS.filter(item => isShown(item, { show }) === Boolean(item.more)).map(item => [item.key, Boolean(item.more)]));
  const full = orderOf({ order });
  const next = {
    ...(Object.keys(changed).length ? { show: changed } : {}),
    ...(full.some((key, index) => key !== KEYS[index]) ? { order: full } : {}),
  };
  return Object.keys(next).length ? next : null;
}

export function withShown(choice, key, on) {
  return trim({ show: { ...choice?.show, [key]: Boolean(on) }, order: choice?.order });
}

// Moves an item to place `to` in the list the student sees (`applies`: the keys that apply to them; the others keep out
// of the count).
export function withMoved(choice, key, to, applies = KEYS) {
  const order = orderOf(choice);
  const visible = order.filter(item => applies.includes(item));
  const from = visible.indexOf(key);
  const target = visible[Math.max(0, Math.min(visible.length - 1, to))];
  if (from < 0 || !target || target === key) return choice || null;
  const rest = order.filter(item => item !== key);
  rest.splice(rest.indexOf(target) + (visible.indexOf(target) > from ? 1 : 0), 0, key);
  return trim({ show: choice?.show, order: rest });
}

// Opens the Edit sidebar panel from anywhere (More, a phone's menu). components/Layout.js mounts it (components/EditSidebar.js).
export const EDIT_SIDEBAR_EVENT = 'cordia:edit-sidebar';
export function openEditSidebar() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EDIT_SIDEBAR_EVENT));
}
