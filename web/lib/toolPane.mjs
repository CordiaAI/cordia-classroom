// The tool pane (DESIGN-SPEC 4.3 and 6.3, docs/redesign/PLAN.md T6): when the Tutor starts a study tool,
// the real tool opens beside the chat. Pure, so the rules can be tested in Node (web/tests/tool-pane.test.mjs);
// components/ToolPane.js renders the pane, pages/home.js holds it, lib/toolPaneContext.js connects the tools.

// The tools a pane can hold. `icon` names a lucide icon (components/ToolPane.js maps it).
export const PANE_TOOLS = {
  learn: { label: 'Learn', icon: 'GraduationCap', guide: true },
  flashcards: { label: 'Flashcards', icon: 'Layers', guide: true },
  quiz: { label: 'Quiz', icon: 'ListChecks', guide: true },
  practice: { label: 'Practice', icon: 'PencilLine', guide: true },
  outline: { label: 'Outline', icon: 'NotebookText', guide: true },
  week: { label: 'Plan my week', icon: 'CalendarCheck', guide: false },
};

// The rail buttons that open a pane while a chat is open (DESIGN-SPEC 3.4: Library, Calendar, Plan my week
// and Progress always open their pages).
export const RAIL_PANE_TOOLS = ['learn', 'flashcards', 'quiz', 'practice'];

// The split between the chat and the pane (PLAN T6 criterion 5): the chat keeps at least 400px and the pane
// at least 520px, with the 12px gap between them (the divider). While the sidebar is folded to its icons the
// pane's least is 504px, so the split shows from exactly 1100px (1100 leaves 916px beside the folded sidebar
// and the rail: 400 + 12 + 504). Narrower windows, or a space too small for both, open the pane over the chat.
export const SPLIT = { minChat: 400, minPane: 520, minPaneFolded: 504, gap: 12, minWindow: 1100, step: 24, bigStep: 96 };

// The pane's least width: 520px, or 504px beside a folded sidebar.
export function minPane(folded = false) {
  return folded ? SPLIT.minPaneFolded : SPLIT.minPane;
}

// The pane's widest: whatever leaves the chat its 400px (never under its least).
function mostPane(available, folded) {
  return Math.max(minPane(folded), available - SPLIT.gap - SPLIT.minChat);
}

// DESIGN-SPEC 6.3.
export const PANE_MOTION = { enterMs: 240, exitMs: 180, distancePx: 16, ease: 'cubic-bezier(.32, .72, 0, 1)' };

const PARAMS = { learn: ['test', 'checkin'], quiz: ['types', 'check', 'mode'], outline: ['page', 'find', 'learn'] };

function keep(tool, params) {
  const query = {};
  for (const name of PARAMS[tool] || []) {
    const value = params.get(name);
    if (value) query[name] = value;
  }
  return query;
}

// The pane a link in the app opens, or null: the tool's own page on a guide (/learn/<id>, /quiz/<id>,
// /flashcards/study?guideId=<id>, /practice/<id>, /guide/<id> for its Outline) or /week. This is how a reply
// from the backend that is live now (a link and no pane) still opens its tool beside the chat.
export function paneFromLink(href) {
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')) return null;
  let url;
  try { url = new URL(href, 'https://cordia.local'); } catch { return null; }
  const parts = url.pathname.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
  const params = url.searchParams;
  if (parts.length === 1 && parts[0] === 'week') return { tool: 'week', guideId: '', query: {} };
  if (parts.length === 2 && parts[0] === 'flashcards' && parts[1] === 'study') {
    const guideId = params.get('guideId') || '';
    return guideId ? { tool: 'flashcards', guideId, query: {} } : null;
  }
  if (parts.length !== 2) return null;
  const tool = { learn: 'learn', quiz: 'quiz', practice: 'practice', guide: 'outline' }[parts[0]];
  return tool ? { tool, guideId: parts[1], query: keep(tool, params) } : null;
}

// The pane a Tutor reply opens, or null: the backend's `pane` (with the guide's title and class), else the
// tool its link opens. The link's query (Learn's test date and check-in) rides along either way.
export function paneFromMessage(message) {
  const link = message?.link?.href ? paneFromLink(message.link.href) : null;
  const given = message?.pane;
  if (given && PANE_TOOLS[given.tool]) {
    const guideId = given.guide_id ? String(given.guide_id) : '';
    if (PANE_TOOLS[given.tool].guide && !guideId) return null;
    return {
      tool: given.tool, guideId, title: String(given.title || ''), classId: given.class_id ? String(given.class_id) : '',
      query: link && link.tool === given.tool && link.guideId === guideId ? link.query : {},
    };
  }
  if (link) {
    const label = String(message.link.label || '');
    return { ...link, title: link.tool === 'week' ? '' : label.replace(/^Learn for /, ''), classId: '' };
  }
  // A guide the Tutor made (created_guide) and no tool named: its Outline, as a card (it doesn't open on its own).
  if (!message?.link && message?.guide?.id) {
    const { id, title, folder_id: folderId } = message.guide;
    return { tool: 'outline', guideId: String(id), title: String(title || ''), classId: folderId ? String(folderId) : '', query: {} };
  }
  return null;
}

// The same tool and set: one pane, however many cards point at it.
export function paneKey(pane) {
  return pane ? `${pane.tool}:${pane.guideId || ''}` : '';
}

// "Open full screen": the tool's own page, on the same guide and with the same state (each tool saves its
// own progress, so the page picks up where the pane was).
export function paneHref(pane) {
  if (!pane || !PANE_TOOLS[pane.tool]) return '';
  const id = encodeURIComponent(pane.guideId || '');
  const search = new URLSearchParams(Object.entries(pane.query || {}).filter(([, value]) => value)).toString();
  const withQuery = path => (search ? `${path}?${search}` : path);
  switch (pane.tool) {
    case 'learn': return id ? withQuery(`/learn/${id}`) : '';
    case 'quiz': return id ? withQuery(`/quiz/${id}`) : '';
    case 'practice': return id ? withQuery(`/practice/${id}`) : '';
    case 'flashcards': return id ? `/flashcards/study?guideId=${id}` : '';
    case 'outline': return id ? withQuery(`/guide/${id}`) : '';
    case 'week': return '/week';
    default: return '';
  }
}

// The line under the tool's name: "<set> · <class>" (Plan my week has no set).
export function paneLine(pane, classCode = '') {
  if (!pane || pane.tool === 'week') return '';
  return [pane.title, classCode].filter(Boolean).join(' · ');
}

// The tool card's title: "<Tool> · <set>". A reply that names only its guide (an Outline the Tutor edited)
// takes the set's name from the guide list.
export function cardTitle(pane, guide = null) {
  if (!pane) return '';
  const tool = PANE_TOOLS[pane.tool]?.label || '';
  const title = pane.title || guide?.title || '';
  return title && pane.tool !== 'week' ? `${tool} · ${title}` : tool;
}

// Does the space between the sidebar and the rail hold the chat and the pane side by side? `folded`: the
// sidebar is folded to its icons (for the pane, or by the student), so the pane may be 504px.
export function splitFits(available, windowWidth = Infinity, { folded = false } = {}) {
  return windowWidth >= SPLIT.minWindow && available >= SPLIT.minChat + SPLIT.gap + minPane(folded);
}

// The space the sidebar gives back when it folds: 264px open, 72px folded (--side-w in styles/system.css).
export const SIDEBAR_FOLD_GAIN = 264 - 72;

// From 1100px the split always fits: while a pane is open on a window whose space can't hold the chat and the
// pane beside the open sidebar, the sidebar folds to its icons (and opens again once the pane has gone). It
// folds exactly when splitFits says the split doesn't fit beside the open sidebar and does beside the folded
// one. `available` is the space with the sidebar open; a sidebar the student folded already needs nothing.
export function foldsSidebar({ open, available, windowWidth, collapsed = false }) {
  if (!open || collapsed) return false;
  return !splitFits(available, windowWidth) && splitFits(available + SIDEBAR_FOLD_GAIN, windowWidth, { folded: true });
}

// The pane's width in the split: the student's own width when it still fits, else the two sharing the extra
// space evenly (screens/2-chat-with-tool-pane.html), always leaving the chat its 400px.
export function paneWidth(available, wanted = null, { folded = false } = {}) {
  const least = minPane(folded);
  const even = least + Math.max(0, (available - SPLIT.gap - SPLIT.minChat - least) / 2);
  const width = Number.isFinite(wanted) && wanted > 0 ? wanted : even;
  return Math.round(Math.min(mostPane(available, folded), Math.max(least, width)));
}

// The pane's width while the divider is dragged: within the pane's least and the chat's 400px.
export function paneWidthForDrag(width, { available, folded = false }) {
  return Math.round(Math.min(mostPane(available, folded), Math.max(minPane(folded), width)));
}

// The divider's keyboard alternative: arrows move it a step (Shift: a bigger step), Home and End to the ends.
// The divider's value is the chat's width, so Left makes the chat narrower and the pane wider.
export function paneWidthForKey(key, { width, available, shift = false, folded = false }) {
  const step = shift ? SPLIT.bigStep : SPLIT.step;
  const most = mostPane(available, folded);
  const least = minPane(folded);
  if (key === 'ArrowLeft') return Math.min(most, width + step);
  if (key === 'ArrowRight') return Math.max(least, width - step);
  if (key === 'Home') return most;
  if (key === 'End') return least;
  return null;
}

// The 4px progress bar under the header: done, current, then the rest. A tool gives its own segments, or
// how many are done, which one is current and the total. More than MAX_SEGMENTS reads as one bar.
export const MAX_SEGMENTS = 40;
export function progressSegments(progress) {
  if (!progress) return null;
  if (Array.isArray(progress.segments)) return progress.segments.length && progress.segments.length <= MAX_SEGMENTS ? progress.segments : null;
  const total = Math.max(0, Math.floor(Number(progress.total) || 0));
  if (!total || total > MAX_SEGMENTS) return null;
  const done = Math.min(total, Math.max(0, Math.floor(Number(progress.done) || 0)));
  const current = Number.isInteger(progress.current) ? progress.current : done;
  return Array.from({ length: total }, (_, index) => (index < done ? 'done' : index === current ? 'current' : 'rest'));
}
