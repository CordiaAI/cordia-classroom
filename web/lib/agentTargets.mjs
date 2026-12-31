// Every `data-agent-target` id in the app, listed once (docs/redesign/AGENT-CURSOR.md, "It really clicks
// through the app", items 3 and 8). Cordia's cursor (TU4a) clicks only these: the real buttons, tabs, rows
// and links a student would click, never something it finds by CSS selector or text. Pure, so
// web/tests/agent-targets.test.mjs can check that every id is unique and really is in the source.
//
// NEVER registered (item 8; the student's turn, the cursor only points and waits): the browser's permission
// prompts, the recording consent, a delete confirm, a public share confirm, payment or upgrade, sign out,
// account deletion. FORBIDDEN_WORDS below keeps such ids out of this list.
//
// Also never registered: Settings › Connectors' Connect buttons and "Get extension", which start an OAuth consent
// or leave for the Chrome Web Store (components/ConnectorsSettings.js, the connectors panel of pages/settings.js);
// web/tests/agent-targets.test.mjs asserts they carry no id.

import { NAV_ITEMS, navLayout } from './navItems.mjs';

// Ids written in the source (as data-agent-target="…" or a component's target="…"): { id, file, what }. file is
// relative to web/.
export const AGENT_TARGETS = [
  { id: 'picker.all-classes', file: 'components/ToolPicker.js', what: 'Tool picker on one class: show every class' },
  { id: 'sidebar.more', file: 'components/Sidebar.js', what: 'More (opens the menu)' },
  { id: 'sidebar.edit', file: 'components/Sidebar.js', what: "More: Edit sidebar… (opens the panel with each item's switch)" },
  { id: 'sidebar.toggle', file: 'components/Sidebar.js', what: 'Fold or bring back the sidebar (also on study screens)' },
  { id: 'guide.back', file: 'pages/guide/[id].js', what: 'Back' },
  { id: 'guide.title', file: 'pages/guide/[id].js', what: 'The title (click to rename)' },
  { id: 'guide.rename', file: 'pages/guide/[id].js', what: 'Rename guide' },
  { id: 'guide.star', file: 'pages/guide/[id].js', what: 'Star / Unstar' },
  { id: 'guide.actions', file: 'pages/guide/[id].js', what: 'Guide actions menu (its Delete and share items carry no id)' },
  { id: 'guide.visibility', file: 'components/VisibilityChip.js', what: 'Who can see this (opens the menu; its public and shared choices are point-only)' },
  { id: 'guide.study-now', file: 'pages/guide/[id].js', what: 'Study now' },
  { id: 'guide.edit-outline', file: 'components/OutlineEditor.js', what: 'Outline: Edit' },
  { id: 'guide.source', file: 'pages/guide/[id].js', what: 'Outline: Source, the text of the pages or slides the guide was made from (shows only when it was kept)' },
  { id: 'guide.highlight.visualize', file: 'components/OutlineVisuals.js', what: 'Highlight menu on the Outline: Visualize (shows only while text is highlighted)' },
  { id: 'guide.highlight.card', file: 'components/OutlineVisuals.js', what: 'Outline highlight menu: Make card, opens the new-card sheet' },
  { id: 'guide.highlight.ask', file: 'components/OutlineVisuals.js', what: 'Outline highlight menu: Ask, opens the Tutor with "Explain …" filled in' },
  { id: 'learn.back', file: 'pages/learn/[guideId].js', what: 'Back (to the guide, or out of a round)' },
  { id: 'learn.start', file: 'pages/learn/[guideId].js', what: 'Start learning / Next round on the overview' },
  { id: 'learn.next-round', file: 'pages/learn/[guideId].js', what: 'Next round after a round' },
  { id: 'learn.overview', file: 'pages/learn/[guideId].js', what: 'Overview after a round' },
  { id: 'learn.quiz', file: 'pages/learn/[guideId].js', what: 'Test yourself › Quiz' },
  { id: 'learn.timed', file: 'pages/learn/[guideId].js', what: 'Test yourself › Timed test' },
  { id: 'learn.match', file: 'pages/learn/[guideId].js', what: 'Test yourself › Match' },
  { id: 'learn.final-check', file: 'pages/learn/[guideId].js', what: 'Final check' },
  { id: 'learn.test-date', file: 'pages/learn/[guideId].js', what: 'Test date' },
  { id: 'learn.test-format', file: 'pages/learn/[guideId].js', what: "What's the test like?" },
  { id: 'learn.ask-sure', file: 'pages/learn/[guideId].js', what: 'Ask how sure I am (switch)' },
  { id: 'learn.set', file: 'pages/learn/[guideId].js', what: 'In the shell: back to the set' },
  { id: 'learn.end-round', file: 'pages/learn/[guideId].js', what: 'In the shell: end this round' },
  { id: 'learn.ask-tutor', file: 'pages/learn/[guideId].js', what: 'In the shell: Ask the Tutor about this' },
  { id: 'learn.back-tutor', file: 'pages/learn/[guideId].js', what: 'Check-in: Back to the Tutor' },
  { id: 'learn.checkin-again', file: 'pages/learn/[guideId].js', what: 'Check-in: Send it again' },
  { id: 'learn.retry', file: 'pages/learn/[guideId].js', what: 'Try again after an error' },
  { id: 'learn.open-guide', file: 'pages/learn/[guideId].js', what: 'Open the guide after an error' },
  { id: 'practice.back', file: 'components/PracticeWorkspace.js', what: 'Back' },
  { id: 'practice.upload', file: 'components/PracticeWorkspace.js', what: 'Upload' },
  { id: 'practice.generate', file: 'components/PracticeWorkspace.js', what: 'Generate / Regenerate' },
  { id: 'practice.prev', file: 'components/PracticeWorkspace.js', what: 'Previous problem' },
  { id: 'practice.next', file: 'components/PracticeWorkspace.js', what: 'Next problem' },
  { id: 'practice.tool.draw', file: 'components/PracticeWorkspace.js', what: 'Draw' },
  { id: 'practice.tool.erase', file: 'components/PracticeWorkspace.js', what: 'Erase' },
  { id: 'practice.tool.type', file: 'components/PracticeWorkspace.js', what: 'Type' },
  { id: 'practice.symbol:exp', file: 'components/PracticeWorkspace.js', what: 'Add exponent' },
  { id: 'practice.symbol:text', file: 'components/PracticeWorkspace.js', what: 'Add text tile' },
  { id: 'practice.clear', file: 'components/PracticeWorkspace.js', what: "Clear this problem's work (no confirm)" },
  { id: 'practice.undo', file: 'components/PracticeWorkspace.js', what: 'Undo' },
  { id: 'toast.undo', file: 'components/ToastHost.js', what: "The toast host's Undo (the one live Undo in the app: a delete, a move that made a guide private, Mark done, a chat)" },
  { id: 'practice.more', file: 'components/PracticeWorkspace.js', what: 'Floating bar: symbols, colours and size' },
  { id: 'practice.size', file: 'components/PracticeWorkspace.js', what: 'Brush size' },
  { id: 'practice.save', file: 'components/PracticeWorkspace.js', what: 'Save drawing as PNG' },
  { id: 'practice.tidy', file: 'components/PracticeWorkspace.js', what: 'Tidy' },
  { id: 'practice.answer', file: 'components/PracticeWorkspace.js', what: 'Your answer' },
  { id: 'practice.check', file: 'components/PracticeWorkspace.js', what: 'Check answer' },
  { id: 'practice.ask', file: 'components/PracticeWorkspace.js', what: 'Ask the Tutor after a miss' },
  { id: 'practice.report', file: 'components/PracticeWorkspace.js', what: 'Report a grade' },
  { id: 'practice.reveal', file: 'components/PracticeWorkspace.js', what: 'Source: hide every shown answer (each answer shows on its own click)' },
  { id: 'quiz.back', file: 'pages/quiz/[guideId].js', what: 'Back to guide' },
  { id: 'quiz.skip', file: 'pages/quiz/[guideId].js', what: 'Skip to reading' },
  { id: 'quiz.regenerate', file: 'pages/quiz/[guideId].js', what: 'Regenerate' },
  { id: 'quiz.mode.quiz', file: 'pages/quiz/[guideId].js', what: 'Quiz mode' },
  { id: 'quiz.mode.match', file: 'pages/quiz/[guideId].js', what: 'Match mode' },
  { id: 'quiz.count.fewer', file: 'pages/quiz/[guideId].js', what: 'Fewer questions' },
  { id: 'quiz.count', file: 'pages/quiz/[guideId].js', what: 'Number of questions' },
  { id: 'quiz.count.more', file: 'pages/quiz/[guideId].js', what: 'More questions' },
  { id: 'quiz.count.recommended', file: 'pages/quiz/[guideId].js', what: 'Use recommended' },
  { id: 'quiz.start', file: 'pages/quiz/[guideId].js', what: 'Start' },
  { id: 'today.study', file: 'components/today/TodayTasks.js', what: 'Today: Study now' },
  { id: 'today.plan', file: 'pages/dashboard.js', what: 'Today: Plan my week (opens and closes the planner)' },
  { id: 'week.plan', file: 'components/today/WeekPlan.js', what: 'Plan my week' },
  { id: 'week.calendar', file: 'components/today/WeekPlan.js', what: 'Open calendar after planning' },
  { id: 'create.back', file: 'pages/create.js', what: 'Back' },
  { id: 'create.save', file: 'pages/create.js', what: 'Save the set' },
  { id: 'create.import', file: 'pages/create.js', what: 'Import from Quizlet' },
  { id: 'create.from-file', file: 'pages/create.js', what: 'Make from a file' },
  { id: 'create.slots', file: 'pages/create.js', what: 'Card slots' },
  { id: 'create.add-card', file: 'pages/create.js', what: 'Add card' },
  { id: 'create.title', file: 'pages/create.js', what: 'Title' },
  { id: 'create.class', file: 'pages/create.js', what: 'Class' },
  { id: 'library.new', file: 'pages/library.js', what: 'New' },
  { id: 'library.add-class', file: 'pages/library.js', what: 'Add a class' },
  { id: 'library.add-class-phone', file: 'pages/library.js', what: 'Add a class (phones)' },
  { id: 'library.search', file: 'pages/library.js', what: 'Search' },
  { id: 'library.search-clear', file: 'pages/library.js', what: 'Clear search' },
  { id: 'library.sort', file: 'pages/library.js', what: 'Sort menu' },
  { id: 'library.retry', file: 'pages/library.js', what: 'Retry after an error' },
  { id: 'library.misc', file: 'pages/library.js', what: 'Library cards: the Miscellaneous card (opens the guides in no class in place)' },
  { id: 'nclex.back', file: 'pages/nclex/[guideId].js', what: 'Back to guide' },
  { id: 'nclex.retry', file: 'pages/nclex/[guideId].js', what: 'Retry' },
  { id: 'nclex.submit', file: 'components/NCLEXQuizMode.js', what: 'Submit a select-all answer' },
  { id: 'nclex.next', file: 'components/NCLEXQuizMode.js', what: 'Next question' },
  { id: 'nclex.retake', file: 'components/NCLEXQuizMode.js', what: 'Retake' },
  { id: 'nclex.save-guide', file: 'components/NCLEXQuizMode.js', what: 'Save as study guide' },
  { id: 'nclex.save-title', file: 'components/NCLEXQuizMode.js', what: 'Save: title' },
  { id: 'nclex.save-class', file: 'components/NCLEXQuizMode.js', what: 'Save: class' },
  { id: 'nclex.save-confirm', file: 'components/NCLEXQuizMode.js', what: 'Save: save' },
  { id: 'nclex.save-cancel', file: 'components/NCLEXQuizMode.js', what: 'Save: cancel' },
  { id: 'nclex.back-to-guide', file: 'components/NCLEXQuizMode.js', what: 'Back to guide after the score' },
  { id: 'settings.tutor.hear', file: 'components/TutorSettings.js', what: 'Settings › Tutor: hear the chosen voice' },
  { id: 'settings.explain-style', file: 'components/ExplanationPreference.js', what: 'Settings › Tutor: How should I explain things?' },
  { id: 'settings.explain-style.save', file: 'components/ExplanationPreference.js', what: 'Settings › Tutor: save the explanation style' },
  { id: 'settings.make-it-yours', file: 'pages/settings.js', what: 'Make it yours' },
  { id: 'settings.privacy', file: 'pages/settings.js', what: 'Privacy settings: Open' },
  { id: 'settings.download-data', file: 'pages/settings.js', what: 'Download my data' },
  { id: 'settings.link.privacy', file: 'pages/settings.js', what: 'Privacy' },
  { id: 'settings.link.terms', file: 'pages/settings.js', what: 'Terms' },
  { id: 'settings.link.honor-code', file: 'pages/settings.js', what: 'Honor code' },
  { id: 'settings.phone', file: 'components/PhoneSettings.js', what: 'Add or change phone' },
  // TU4a: the shell's own places, so the cursor can walk to the opens the Tutor does today (lib/agentPaths.mjs).
  { id: 'composer.input', file: 'components/Composer.js', what: 'The message box (where the cursor starts and ends)' },
  { id: 'class.back', file: 'components/ClassProject.js', what: "Class page: close the chat open there, back to the class" },
  { id: 'phone.menu', file: 'components/PhoneMenu.js', what: 'Phones: open the menu (the top bar, and a chat\'s own header)' },
  { id: 'phone.new', file: 'components/LegacySidebar.js', what: 'Phone top bar: New' },
  { id: 'menu.more', file: 'components/PhoneMenu.js', what: 'Phone menu: More (shows its other tools)' },
  { id: 'menu.edit', file: 'components/PhoneMenu.js', what: "Phone menu, More: Edit sidebar… (opens the panel with each item's switch)" },
  { id: 'tutor.close', file: 'components/TutorDrawer.js', what: "The Tutor drawer's own Close (phones: the cursor closes the full-screen Tutor before it walks)" },
  { id: 'nav.new', file: 'components/LegacySidebar.js', what: "Today's navigation, wide windows: New" },
  { id: 'tabbar.new', file: 'components/LegacySidebar.js', what: 'Phone tab bar: New' },
  { id: 'calendar.week', file: 'components/calendar/CalendarViews.js', what: 'Calendar: Plan my week' },
];

// Ids made from a key or a record id: { pattern, file, source (the expression in the file), keys? }.
// keys lists every value when they are fixed; '<id>' patterns take a guide, set, class or record id.
export const AGENT_TARGET_PATTERNS = [
  { pattern: 'sidebar.<item>', file: 'components/Sidebar.js', source: "'sidebar.' + item.key", keys: NAV_ITEMS.map(item => item.key), what: 'An item of the sidebar, in it or in its More menu, wherever the student keeps it (lib/navItems.mjs; sidebar.record is Record lecture, sidebar.nclex shows with nursing material)' },
  { pattern: 'guide.tab.<tool>', file: 'pages/guide/[id].js', source: "'guide.tab.' + tab.key", keys: ['learn', 'flashcards', 'quiz', 'practice', 'nclex'], what: 'A guide page study tab in today\'s navigation; the new shell\'s tabs, a phone\'s included, use the same ids' },
  { pattern: 'class.tool.<tool>', file: 'components/ClassProject.js', source: "'class.tool.' + tool.key", keys: ['learn', 'flashcards', 'quiz', 'practice'], what: 'Class page: a study tool on this class\'s sets' },
  { pattern: 'guide.tab.<tab>', file: 'components/GuideTabs.js', source: "'guide.tab.' + tab.key", keys: ['outline'], what: 'The new shell: a tab on a guide, on its page and on every study screen of it (the study tabs are guide.tab.<tool>)' },
  { pattern: 'learn.way:<type>', file: 'pages/learn/[guideId].js', source: "'learn.way:' + type", keys: ['mc', 'fill', 'written', 'self', 'type', 'cloze'], what: 'Learn: a way to learn (overview tile, or chip in a shell round)' },
  { pattern: 'learn.choice:<n>', file: 'components/RetainCards.js', source: '`${prefix}.choice:${index}`', keys: ['0', '1', '2', '3'], what: 'Learn round: an answer choice (the cards name their controls by AgentTargetPrefix)' },
  { pattern: 'learn.sure:<level>', file: 'components/RetainCards.js', source: '`${prefix}.sure:${level.key}`', keys: ['sure', 'think', 'guess'], what: 'Learn round: how sure (Sure, Think so, Guess)' },
  { pattern: 'learn.next', file: 'components/RetainCards.js', source: "prefix + '.next'", keys: [''], what: 'Learn round: Next' },
  { pattern: 'quiz.choice:<n>', file: 'components/QuizMode.js', source: '<AgentTargetPrefix.Provider value="quiz">', keys: ['0', '1', '2', '3'], what: 'Quiz in progress: an answer choice (RetainCards, named by the quiz prefix)' },
  { pattern: 'quiz.sure:<level>', file: 'components/RetainCards.js', source: '`${prefix}.sure:${level.key}`', keys: ['sure', 'think', 'guess'], what: 'Quiz in progress: how sure' },
  { pattern: 'quiz.next', file: 'components/RetainCards.js', source: "prefix + '.next'", keys: [''], what: 'Quiz in progress: Next' },
  { pattern: 'settings.tutor.mode:<mode>', file: 'components/TutorSettings.js', source: "'settings.tutor.mode:' + (item.id || 'auto')", keys: ['auto', 'explain', 'practice', 'retain', 'plan'], what: 'Settings › Tutor: a Tutor mode' },
  { pattern: 'settings.tutor.voice:<voice>', file: 'components/TutorSettings.js', source: "'settings.tutor.voice:' + item.id", keys: ['matilda', 'eric', 'alice', 'george'], what: 'Settings › Tutor: a voice' },
  { pattern: 'practice.symbol:<n>', file: 'components/PracticeWorkspace.js', source: "'practice.symbol:' + index", keys: ['0', '1', '2', '3', '4', '5', '6', '7', '8'], what: 'Practice: add a symbol (+ − × ÷ = √ π Σ →)' },
  { pattern: 'practice.colour:<token>', file: 'components/PracticeWorkspace.js', source: "'practice.colour:' + color.token.replace(/^--/, '')", what: 'Practice: a pen colour (draw-ink, draw-olive, …)' },
  { pattern: 'quiz.type:<type>', file: 'pages/quiz/[guideId].js', source: "'quiz.type:' + type", what: 'Quiz: a question type (no id while a Pro type is locked: that opens the upgrade)' },
  { pattern: 'quiz.feedback:<when>', file: 'components/FeedbackChoice.js', source: '`${target}:${key}`', keys: ['each', 'submit'], what: 'Quiz: when answers show' },
  { pattern: 'nclex.choice:<n>', file: 'components/NCLEXQuizMode.js', source: '`nclex.choice:${i}`', keys: ['0', '1', '2', '3'], what: 'NCLEX: an answer choice (button or select-all box)' },
  { pattern: 'library.tab.<section>', file: 'components/LibrarySections.js', source: "'library.tab.' + item.key", keys: ['mine', 'saved', 'classrooms', 'class'], what: 'Library: Mine, Saved, Classrooms, Class sets' },
  { pattern: 'library.filter.<filter>', file: 'pages/library.js', source: "'library.filter.' + item.key", keys: ['all', 'guides', 'learn', 'lectures', 'flashcards', 'practice', 'starred'], what: 'Library: a filter' },
  { pattern: 'library.view.<view>', file: 'components/ViewToggle.js', source: "target + '.rows'", keys: ['rows', 'cards'], what: 'Library: Rows or Cards' },
  { pattern: 'library.row:<kind>:<id>', file: 'pages/library.js', source: 'library.row:${item.kind}:${item.id}', what: 'Library: open a row (guide, note, lecture, cards, practice, learn)' },
  { pattern: 'library.study:<id>', file: 'pages/library.js', source: 'library.study:${item.id}', what: 'Library: Study a card set' },
  { pattern: 'library.practice:<id>', file: 'pages/library.js', source: 'library.practice:${item.id}', what: 'Library: Practice a guide' },
  { pattern: 'library.learn:<id>', file: 'pages/library.js', source: 'library.learn:${item.id}', what: 'Library: Learn a guide' },
  { pattern: 'library.star:<id>', file: 'pages/library.js', source: 'library.star:${item.id}', what: 'Library: Star / Unstar a guide' },
  { pattern: 'library.more:<id>', file: 'pages/library.js', source: 'library.more:${item.id}', what: "Library: a row's ⋯ menu (its Delete and share items carry no id)" },
  { pattern: 'library.class:<id>', file: 'pages/library.js', source: 'library.class:${folder.id}', what: 'Library: open a class' },
  { pattern: 'library.class-toggle:<id>', file: 'pages/library.js', source: 'library.class-toggle:${id}', what: 'Library: fold or open a class group' },
  { pattern: 'library.class-more:<id>', file: 'pages/library.js', source: 'library.class-more:${folder.id}', what: "Library: a class's ⋯ menu (its Delete and share items carry no id)" },
  { pattern: 'week.pick:<id>', file: 'components/today/WeekPlan.js', source: 'week.pick:${item.id}', what: 'Plan my week: pick a due item' },
  { pattern: 'week.steps:<id>', file: 'components/today/WeekPlan.js', source: 'week.steps:${item.id}', what: "Plan my week: an item's steps" },
  { pattern: 'create.term-photo.clear:<n>', file: 'pages/create.js', source: 'create.term-photo.clear:${index}', what: "Write cards: remove a term's photo (form only; nothing saved or deleted until Save)" },
  { pattern: 'create.definition-photo.clear:<n>', file: 'pages/create.js', source: 'create.definition-photo.clear:${index}', what: "Write cards: remove a definition's photo (form only)" },
  { pattern: 'create.term:<n>', file: 'pages/create.js', source: 'create.term:${index}', what: 'Write cards: a term' },
  { pattern: 'create.definition:<n>', file: 'pages/create.js', source: 'create.definition:${index}', what: 'Write cards: a definition' },
  { pattern: 'create.term-photo:<n>', file: 'pages/create.js', source: 'create.term-photo:${index}', what: 'Write cards: add a photo to a term' },
  { pattern: 'create.definition-photo:<n>', file: 'pages/create.js', source: 'create.definition-photo:${index}', what: 'Write cards: add a photo to a definition' },
  { pattern: 'create.term-visual:<n>', file: 'pages/create.js', source: 'create.term-visual:${index}', what: 'Write cards: make a visual for a term (opens Make a visual)' },
  { pattern: 'create.definition-visual:<n>', file: 'pages/create.js', source: 'create.definition-visual:${index}', what: 'Write cards: make a visual for a definition (opens Make a visual)' },
  { pattern: 'settings.connector:<connector>', file: 'components/ConnectorsSettings.js', source: "'settings.connector:' + connector.id", what: 'Settings › Connectors: open a connector (its Connect button inside is point-only: wait.connect:<connector>)' },
  { pattern: 'settings.tab.<section>', file: 'pages/settings.js', source: "'settings.tab.' + section.key", keys: ['account', 'tutor', 'plan', 'connectors'], what: 'Settings: a tab. settings.tab.plan only opens the tab (read-only); nothing inside it that pays or changes the plan has an id' },
  // TU4a (lib/agentPaths.mjs).
  { pattern: 'sidebar.class:<id>', file: 'components/SidebarClasses.js', source: "'sidebar.class:' + item.id", what: 'Sidebar: open a class (also its dot in the folded sidebar)' },
  { pattern: 'sidebar.class.toggle:<id>', file: 'components/SidebarClasses.js', source: "'sidebar.class.toggle:' + item.id", what: "Sidebar: open or close a class's chats (open sidebar only)" },
  { pattern: 'sidebar.class.chat:<id>', file: 'components/SidebarClasses.js', source: "'sidebar.class.chat:' + chat.id", what: 'Sidebar: open a chat under its class' },
  { pattern: 'class.tab.<tab>', file: 'components/ClassProject.js', source: "'class.tab.' + item.key", keys: ['chats', 'guides', 'files', 'deadlines', 'grades'], what: "Class page: a tab (Files and Grades with Canvas). Today's navigation: 'guides' is Your material (components/ClassPageLegacy.js)" },
  { pattern: 'guide.row:<id>', file: 'components/ClassProject.js', source: "'guide.row:' + guide.id", what: "Class page › Guides: open a guide's row" },
  { pattern: 'nav.<place>', file: 'components/LegacySidebar.js', source: "'nav.' + item.key", keys: ['dashboard', 'library', 'calendar', 'progress', 'assistant'], what: "Today's navigation, wide windows: a place" },
  { pattern: 'tabbar.<place>', file: 'components/LegacySidebar.js', source: "'tabbar.' + item.key", keys: ['dashboard', 'library', 'calendar', 'assistant'], what: 'Phone tab bar: a place' },
  { pattern: 'menu.<item>', file: 'components/PhoneMenu.js', source: "'menu.' + item.key", keys: navLayout(null, { discover: true, nursing: true, phone: true }).all.map(item => item.key), what: 'Phone menu: an item, on a tile or under its More, wherever the student keeps it (lib/navItems.mjs)' },
  { pattern: 'menu.class:<id>', file: 'components/PhoneMenu.js', source: "'menu.class:' + item.id", what: 'Phone menu: open a class' },
  { pattern: 'newsheet.mode:<mode>', file: 'components/NewSheet.js', source: "'newsheet.mode:' + option.mode", keys: ['upload', 'paste', 'link', 'record'], what: 'The New sheet: Upload, Paste, Link or Record' },
  { pattern: 'record.start', file: 'components/LectureRecorder.js', source: "'record.start'", keys: [''], what: 'Record lecture: Record (no id while it would open the upgrade, or while it reads "Allow the microphone"; never the consent or the browser prompt)' },
];

// POINT-ONLY targets (AGENT-CURSOR.md item 8): the never-click controls carry data-agent-wait="<id>" instead, so the
// cursor can FIND one, park beside it and wait ("Your turn: press Connect"), but never click it. An element never
// carries both attributes (web/tests/agent-targets.test.mjs). Fixed ids, then patterns: { id | pattern, file, source?, what }.
export const WAIT_TARGETS = [
  { id: 'wait.signout', file: 'components/Sidebar.js', what: 'Sign out (account menu; also LegacySidebar.js and Settings › Account)' },
  { id: 'wait.account.delete', file: 'pages/settings.js', what: 'Settings › Account: Delete account (opens the dialog)' },
  { id: 'wait.account.delete.type', file: 'pages/settings.js', what: 'Delete account dialog: Type DELETE to confirm' },
  { id: 'wait.account.delete.confirm', file: 'pages/settings.js', what: 'Delete account dialog: Delete account' },
  { id: 'wait.extension', file: 'pages/settings.js', what: 'Settings › Connectors: Get extension (leaves for the Chrome Web Store)' },
  { id: 'wait.plan.manage', file: 'pages/settings.js', what: 'Plan: Manage (the billing portal)' },
  { id: 'wait.trial', file: 'pages/settings.js', what: 'Plan and the upgrade modal: Start free trial' },
  { id: 'wait.upgrade', file: 'components/UpgradeModal.js', what: 'Upgrade modal: checkout' },
  { id: 'wait.plan.switch', file: 'components/UpgradeModal.js', what: 'Upgrade modal: switch plan' },
  { id: 'wait.upgrade.record', file: 'components/LectureRecorder.js', what: 'Record lecture out of minutes: Record opens the upgrade' },
  { id: 'wait.record.mic', file: 'components/LectureRecorder.js', what: 'Record lecture: "Allow the microphone" while the browser asks' },
  { id: 'wait.record.consent', file: 'components/LectureRecorder.js', what: 'Recording consent: Continue' },
  { id: 'wait.record.consent.check', file: 'components/LectureRecorder.js', what: 'Recording consent: I have permission to record this lecture' },
  { id: 'wait.delete', file: 'pages/library.js', what: 'Delete in a guide, note or class menu (Library; the guide page)' },
  { id: 'wait.delete.confirm', file: 'components/ConfirmDialog.js', what: "A dialog's confirm button (Disconnect, …; Hold to delete in components/DeleteDialog.js)" },
  { id: 'wait.connect:canvas', file: 'components/CanvasConnectSheet.js', what: "Canvas connect sheet: the final Connect (also Settings › Connectors' Canvas Connect and Reconnect)" },
  { id: 'wait.share.publish', file: 'components/PublishSheet.js', what: 'Agree and publish / Agree and share' },
  { id: 'wait.share.suggest', file: 'components/ShareSuggestion.js', what: 'Share with your class, on a new guide: Share by link' },
];
export const WAIT_TARGET_PATTERNS = [
  { pattern: 'wait.connect:<connector>', file: 'components/ConnectorsSettings.js', source: "'wait.connect:' + connector.id", what: 'Settings › Connectors: Connect or Subscribe (starts an OAuth consent); wait.connect:canvas for Canvas' },
  { pattern: 'wait.upgrade.tier:<tier>', file: 'components/UpgradeModal.js', source: "'wait.upgrade.tier:' + key", keys: ['pro', 'weapon'], what: 'Upgrade modal: pick a plan (Pro, Academic Weapon), pointed at when a limit hits' },
  { pattern: 'wait.upgrade:<tier>', file: 'pages/settings.js', source: "'wait.upgrade:' + key", what: 'Plan: Choose <tier> (also /pricing: Get <tier>)' },
  { pattern: 'wait.plan.switch:<tier>', file: 'pages/settings.js', source: "'wait.plan.switch:' + key", what: 'Plan: Switch to <tier>' },
  { pattern: 'wait.upgrade.locked:<type>', file: 'pages/quiz/[guideId].js', source: "'wait.upgrade.locked:' + type", what: 'Quiz: a locked Pro question type (opens the upgrade)' },
  { pattern: 'wait.delete.card:<n>', file: 'pages/create.js', source: 'wait.delete.card:${index}', what: 'Write cards: Remove card N' },
  { pattern: 'wait.share.confirm:<visibility>', file: 'components/VisibilityChip.js', source: "'wait.share.confirm:public'", keys: ['public', 'link', 'classroom'], what: "Who can see this: a choice that makes the guide public or shared" },
];

// data-agent-builds (no value) marks a registered control that would BUILD something when pressed (a guide page's
// study tab before the guide has cards: it makes them first). TU4a's executor never clicks one: the cursor only
// carries out opens the Tutor already decided, and the Tutor never builds from an open (backend guide_opens).

// The only ids the cursor may type into (lib/cursorEngine.mjs typeable(): and only while the field is editable).
export const INPUT_TARGETS = ['composer.input'];

// What Cordia's cursor may do with an element (the rule TU4a's executor must use): 'click' only for an element with
// data-agent-target and no data-agent-wait; 'point' for any element with data-agent-wait (with both, it is never
// clickable); null for anything else. Works on DOM elements and on plain { getAttribute } stand-ins.
export function agentAction(element) {
  if (!element || typeof element.getAttribute !== 'function') return null;
  if (element.getAttribute('data-agent-wait')) return 'point';
  if (element.getAttribute('data-agent-target')) return 'click';
  return null;
}
export const canClick = element => agentAction(element) === 'click';

// The props for a control that is clickable in one state and point-only in another (Record, a locked Pro type):
// exactly one of the two attributes, or none. Spread it: <button {...agentAttrs(click, wait)}>.
export function agentAttrs(click, wait) {
  if (wait) return { 'data-agent-wait': wait };
  if (click) return { 'data-agent-target': click };
  return {};
}

// Every point-only id with fixed keys.
export function allWaitIds() {
  const ids = WAIT_TARGETS.map(item => item.id);
  for (const item of WAIT_TARGET_PATTERNS) for (const key of item.keys || []) ids.push(item.pattern.replace(/<[^>]+>$/, '') + key);
  return ids;
}
export function isWaitTarget(id) {
  const value = String(id || '');
  if (allWaitIds().includes(value)) return true;
  return WAIT_TARGET_PATTERNS.some(item => { const stem = item.pattern.split('<')[0]; return value.startsWith(stem) && value.length > stem.length; });
}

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
