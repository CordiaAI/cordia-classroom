// The tool a Tutor reply points at (a link or a `pane` the backend sends), and the tool's own full page.
// Nothing opens beside or over the chat: a tool card is a link (components/ToolCard.js). Pure, so the rules
// can be tested in Node (web/tests/tool-pane.test.mjs).

import { WEEK_HREF } from './moved.mjs';

// The tools a reply can point at. `icon` names a lucide icon (components/ToolCard.js maps it).
export const PANE_TOOLS = {
  learn: { label: 'Learn', icon: 'GraduationCap', guide: true },
  flashcards: { label: 'Flashcards', icon: 'Layers', guide: true },
  quiz: { label: 'Quiz', icon: 'ListChecks', guide: true },
  practice: { label: 'Practice', icon: 'PencilLine', guide: true },
  outline: { label: 'Outline', icon: 'NotebookText', guide: true },
  week: { label: 'Plan my week', icon: 'CalendarCheck', guide: false },
};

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
// /flashcards/study?guideId=<id>, /practice/<id>, /guide/<id> for its Outline) or the week's
// planner on Today (/dashboard?plan=week, once /week). This is how a reply
// from the backend that is live now (a link and no pane) still gets its tool card.
export function paneFromLink(href) {
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')) return null;
  let url;
  try { url = new URL(href, 'https://cordia.local'); } catch { return null; }
  const parts = url.pathname.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
  const params = url.searchParams;
  if (parts.length === 1 && (parts[0] === 'week' || (parts[0] === 'dashboard' && params.get('plan') === 'week'))) return { tool: 'week', guideId: '', query: {} };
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

// The same tool and set.
export function paneKey(pane) {
  return pane ? `${pane.tool}:${pane.guideId || ''}` : '';
}

// The tool's own page, on the same guide and with the same state (each tool saves its own progress).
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
    case 'week': return WEEK_HREF;
    default: return '';
  }
}

// The tool card's title: "<Tool> · <set>". A reply that names only its guide (an Outline the Tutor edited)
// takes the set's name from the guide list.
export function cardTitle(pane, guide = null) {
  if (!pane) return '';
  const tool = PANE_TOOLS[pane.tool]?.label || '';
  const title = pane.title || guide?.title || '';
  return title && pane.tool !== 'week' ? `${tool} · ${title}` : tool;
}
