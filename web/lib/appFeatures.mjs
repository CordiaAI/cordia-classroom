// The app's own places and features, for ⌘K. A student who types "timer", "record" or "privacy" lands on the screen
// that does it. Only features that are switched on are listed: the flags come in from lib/featureFlags.js.
// A row is { key, kind: 'feature' | 'setting', title, meta, href } or, for Record lecture, { record: true }.
// Edit sidebar is { sidebar: true }: it opens its panel.
// "Make it yours" is its own row (lib/makeItYours.mjs); the Focus timer lives only in the older shell's top bar,
// so it has no row here: Progress, which charts the focus minutes, answers "timer" and "focus".

import { WEEK_HREF } from './moved.mjs';

const FEATURES = [
  { key: 'f-dashboard', title: 'Today', meta: 'What to study, what is due, class updates', href: '/dashboard', words: ['dashboard', 'home', 'overview', 'due'] },
  { key: 'f-library', title: 'Library', meta: 'Your guides, notes, lectures and classes', href: '/library', words: ['guides', 'study sets', 'notes', 'files', 'classes', 'folders'] },
  { key: 'f-calendar', title: 'Calendar', meta: 'Due dates, exams and your study plan', href: '/calendar', words: ['schedule', 'deadlines', 'assignments', 'events', 'exams', 'due dates'] },
  { key: 'f-week', title: 'Plan my week', meta: 'A study plan for the days ahead', href: WEEK_HREF, words: ['planner', 'weekly', 'schedule', 'study plan'] },
  { key: 'f-progress', title: 'Progress', meta: 'Study time, streak and focus timer minutes', href: '/progress', words: ['stats', 'streak', 'timer', 'focus', 'focus time', 'minutes', 'charts', 'grove', 'tree', 'history'] },
  { key: 'f-record', title: 'Record lecture', meta: 'Record and get notes, what to watch for and to-dos', record: true, words: ['recording', 'microphone', 'mic', 'transcribe', 'transcript', 'live', 'class audio'] },
  { key: 'f-assistant', title: 'Assistant', meta: 'Use Cordia from your other apps', href: '/assistant', words: ['connect apps', 'claude', 'phone', 'text', 'sms'] },
  { key: 'f-friends', title: 'Friends', meta: 'Requests and who you study with', href: '/friends', words: ['people', 'study buddies', 'requests', 'invite'] },
  { key: 'f-explore', title: 'Discover', meta: 'Public sets from other students', href: '/explore', words: ['explore', 'public sets', 'browse', 'community', 'shared'] },
  { key: 'f-classrooms', title: 'Classrooms', meta: 'Study groups and instructor classes', href: '/classrooms', words: ['study group', 'instructor', 'join', 'invite', 'teacher'], flag: 'classrooms' },
  { key: 's-account', kind: 'setting', title: 'Settings: Account', meta: 'Sign out, appearance, download or delete your data', href: '/settings?section=account', words: ['settings', 'sign out', 'log out', 'email', 'password', 'delete account', 'download my data', 'export'] },
  { key: 's-sidebar', kind: 'setting', title: 'Edit sidebar', meta: 'Choose what shows, and in what order', sidebar: true, flag: 'sidebar', words: ['customize', 'customise', 'navigation', 'menu', 'reorder', 'hide'] },
  { key: 's-privacy', kind: 'setting', title: 'Settings: Profile and privacy', meta: 'Username, who sees your profile, show my first name', href: '/settings/privacy', words: ['settings', 'privacy', 'profile', 'username', 'display name', 'first name', 'show my first name', 'sharing', 'anonymous'] },
  { key: 's-tutor', kind: 'setting', title: 'Settings: Tutor', meta: 'How the Tutor explains and what it remembers', href: '/settings?section=tutor', words: ['settings', 'memory', 'remembers', 'explain', 'learning style'] },
  { key: 's-plan', kind: 'setting', title: 'Settings: Plan & billing', meta: 'Your plan, upgrade and billing', href: '/settings?section=plan', words: ['settings', 'billing', 'upgrade', 'subscription', 'payment', 'pricing', 'plus', 'cancel'] },
  { key: 's-connectors', kind: 'setting', title: 'Settings: Connectors', meta: 'Canvas, Google Drive, Notion and the Chrome extension', href: '/settings?section=connectors', words: ['settings', 'canvas', 'google', 'drive', 'notion', 'extension', 'chrome', 'connect', 'integrations', 'apps'] },
];

const letters = text => String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Every query word must start a word of the title or of one synonym phrase; one letter is too little to go on.
function matches(feature, query) {
  const queryWords = letters(query).split(' ').filter(Boolean);
  if (!queryWords.length || letters(query).length < 2) return false;
  const pool = [feature.title, ...feature.words].map(letters).join(' ').split(' ');
  return queryWords.every(word => pool.some(known => known.startsWith(word)));
}

export function featureRows(query, { classrooms = false, sidebar = false } = {}) {
  const on = { classrooms, sidebar };
  return FEATURES
    .filter(feature => (!feature.flag || on[feature.flag]) && matches(feature, query))
    .map(({ words: _words, flag: _flag, ...row }) => ({ kind: 'feature', ...row }));
}
