// Every `data-agent-target` id in the app, listed once (docs/redesign/AGENT-CURSOR.md, "It really clicks
// through the app", items 3 and 8). Cordia's cursor (TU4a) clicks only these: the real buttons, tabs, rows
// and links a student would click, never something it finds by CSS selector or text. Pure, so
// web/tests/agent-targets.test.mjs can check that every id is unique and really is in the source.
//
// NEVER registered (item 8; the student's turn, the cursor only points and waits): the browser's permission
// prompts, the recording consent, a delete confirm, a public share confirm, payment or upgrade, sign out,
// account deletion. FORBIDDEN_WORDS below keeps such ids out of this list.

import { MORE_TOOLS, RAIL_TOOLS } from './shellTools.mjs';

// Ids written literally in the source: { id, file, what }. file is relative to web/.
export const AGENT_TARGETS = [
  { id: 'rail.more', file: 'components/ToolRail.js', what: 'More tools (opens the menu)' },
  { id: 'sidebar.toggle', file: 'components/Sidebar.js', what: 'Fold or bring back the sidebar (also on study screens)' },
  { id: 'guide.view.outline', file: 'pages/guide/[id].js', what: 'Guide page: Outline view' },
  { id: 'guide.view.pages', file: 'pages/guide/[id].js', what: 'Guide page: By page view' },
  { id: 'learn.back', file: 'pages/learn/[guideId].js', what: 'Learn: back (to the guide, or out of a round)' },
  { id: 'learn.start', file: 'pages/learn/[guideId].js', what: 'Learn: Start learning / Next round on the overview' },
  { id: 'learn.next-round', file: 'pages/learn/[guideId].js', what: 'Learn: Next round after a round' },
  { id: 'learn.quiz', file: 'pages/learn/[guideId].js', what: 'Learn: Test yourself › Quiz' },
  { id: 'learn.timed', file: 'pages/learn/[guideId].js', what: 'Learn: Test yourself › Timed test' },
  { id: 'learn.set', file: 'pages/learn/[guideId].js', what: 'Learn in the shell: back to the set' },
  { id: 'learn.end-round', file: 'pages/learn/[guideId].js', what: 'Learn in the shell: end this round' },
  { id: 'learn.ask-tutor', file: 'pages/learn/[guideId].js', what: 'Learn in the shell: Ask the Tutor about this' },
  { id: 'practice.generate', file: 'components/PracticeWorkspace.js', what: 'Practice: Generate / Regenerate' },
  { id: 'practice.prev', file: 'components/PracticeWorkspace.js', what: 'Practice: previous problem' },
  { id: 'practice.next', file: 'components/PracticeWorkspace.js', what: 'Practice: next problem' },
  { id: 'practice.tool.draw', file: 'components/PracticeWorkspace.js', what: 'Practice board: Draw' },
  { id: 'practice.tool.erase', file: 'components/PracticeWorkspace.js', what: 'Practice board: Erase' },
  { id: 'practice.tool.type', file: 'components/PracticeWorkspace.js', what: 'Practice board: Type' },
  { id: 'practice.clear', file: 'components/PracticeWorkspace.js', what: 'Practice board: clear this problem\'s work (no confirm)' },
  { id: 'practice.tidy', file: 'components/PracticeWorkspace.js', what: 'Practice board: Tidy' },
  { id: 'practice.check', file: 'components/PracticeWorkspace.js', what: 'Practice: Check answer' },
  { id: 'quiz.mode.quiz', file: 'pages/quiz/[guideId].js', what: 'Quiz: Quiz mode' },
  { id: 'quiz.mode.match', file: 'pages/quiz/[guideId].js', what: 'Quiz: Match mode' },
  { id: 'quiz.start', file: 'pages/quiz/[guideId].js', what: 'Quiz: Start' },
  { id: 'week.plan', file: 'pages/week.js', what: 'Plan my week: Plan my week' },
  { id: 'create.save', file: 'pages/create.js', what: 'Write cards: save the set' },
  { id: 'create.import', file: 'pages/create.js', what: 'Write cards: Import from Quizlet' },
];

// Ids made from a key or a record id: { pattern, file, source (the expression in the file), keys? }.
// keys lists every value when they are fixed; '<id>' patterns take a guide, set or note id.
export const AGENT_TARGET_PATTERNS = [
  { pattern: 'rail.<tool>', file: 'components/ToolRail.js', source: "'rail.' + tool.key", keys: RAIL_TOOLS.map(tool => tool.key), what: 'A rail button' },
  { pattern: 'rail.<more tool>', file: 'components/ToolRail.js', source: "'rail.' + item.key", keys: MORE_TOOLS.map(item => item.key), what: 'A More tools menu item (rail.record is Record lecture)' },
  { pattern: 'guide.tab.<tool>', file: 'pages/guide/[id].js', source: "'guide.tab.' + tab.key", keys: ['learn', 'flashcards', 'quiz', 'practice', 'nclex'], what: 'A guide page study tab' },
  { pattern: 'learn.way:<type>', file: 'pages/learn/[guideId].js', source: "'learn.way:' + type", keys: ['mc', 'fill', 'written', 'self', 'type', 'cloze'], what: 'Learn in the shell: a way to learn' },
  { pattern: 'library.tab.<section>', file: 'components/LibrarySections.js', source: "'library.tab.' + item.key", keys: ['mine', 'saved', 'classrooms', 'class'], what: 'Library: Mine, Saved, Classrooms, Class sets' },
  { pattern: 'library.filter.<filter>', file: 'pages/library.js', source: "'library.filter.' + item.key", keys: ['all', 'guides', 'learn', 'lectures', 'flashcards', 'practice', 'starred'], what: 'Library: a filter' },
  { pattern: 'library.row:<kind>:<id>', file: 'pages/library.js', source: 'library.row:${item.kind}:${item.id}', what: 'Library: open a row (guide, note, lecture, cards, practice, learn)' },
  { pattern: 'library.study:<id>', file: 'pages/library.js', source: 'library.study:${item.id}', what: 'Library: Study a card set' },
  { pattern: 'library.practice:<id>', file: 'pages/library.js', source: 'library.practice:${item.id}', what: 'Library: Practice a guide' },
  { pattern: 'library.learn:<id>', file: 'pages/library.js', source: 'library.learn:${item.id}', what: 'Library: Learn a guide' },
  { pattern: 'settings.tab.<section>', file: 'pages/settings.js', source: "'settings.tab.' + section.key", keys: ['account', 'tutor', 'plan', 'connectors'], what: 'Settings: a tab (the tab only; never an upgrade or delete button)' },
  { pattern: 'record.start', file: 'components/LectureRecorder.js', source: "'record.start'", keys: [''], what: 'Record lecture: Record (left off when it would open the upgrade; never the consent or the browser prompt)' },
];

// Words that mark a control the cursor must never click (AGENT-CURSOR.md item 8).
export const FORBIDDEN_WORDS = ['consent', 'allow', 'permission', 'delete', 'remove', 'share', 'publish', 'pay', 'upgrade', 'billing', 'checkout', 'trial', 'signout', 'sign-out', 'logout'];

// Every id with fixed keys, expanded: the literal ids and each pattern's keys.
export function allTargetIds() {
  const ids = AGENT_TARGETS.map(item => item.id);
  for (const item of AGENT_TARGET_PATTERNS) {
    if (!item.keys) continue;
    const stem = item.pattern.replace(/<[^>]+>$/, '');
    for (const key of item.keys) ids.push(key ? stem + key : item.pattern);
  }
  return ids;
}

// Is this id one the registry knows? Literal ids, expanded keys, and '<id>' patterns by their stem.
export function isAgentTarget(id) {
  const value = String(id || '');
  if (allTargetIds().includes(value)) return true;
  return AGENT_TARGET_PATTERNS.some(item => !item.keys && value.startsWith(item.pattern.split('<')[0]) && value.length > item.pattern.split('<')[0].length);
}
