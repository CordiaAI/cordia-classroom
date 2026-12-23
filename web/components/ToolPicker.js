import { useMemo } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { classLabel } from '../lib/classLabel';
import { coverFor } from '../lib/coverDesign.mjs';
import { pickStatus } from '../lib/pickStatus.mjs';
import { NO_CLASS } from '../lib/guideActions';

// The Library picking a set for one tool (pages/library.js, ?for=learn|flashcards|quiz|practice).
// One flat level: the class is a quiet header with its color dot, each set is one row you click,
// and the line under the title says something about that set (mastered, due, read, added).
// Where a row opens: fixed paths only, the guide id encoded (the tool comes from the URL).
function hrefFor(tool, guideId) {
  const id = encodeURIComponent(String(guideId || ''));
  switch (tool) {
    case 'learn': return '/learn/' + id;
    case 'flashcards': return '/flashcards/study?guideId=' + id;
    case 'quiz': return '/quiz/' + id;
    case 'practice': return '/practice/' + id;
    default: return '/library';
  }
}

// classId: only that class's sets (from the class page's own tools), with the way back to all of them.
export default function ToolPicker({ tool, guides, folders, query = '', sort = 'recent', classId = '' }) {
  const tone = useMemo(() => {
    const map = {};
    folders.forEach(folder => { map[folder.id] = (coverFor(folder).color % 8) + 1; });
    return map;
  }, [folders]);
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = guides
      .filter(guide => tool !== 'flashcards' || Number(guide.flashcard_count) > 0)
      .map(guide => ({ id: guide.id, title: guide.title || 'Untitled guide', folderId: guide.folder_id, date: guide.created_at, href: hrefFor(tool, guide.id), ...pickStatus(tool, guide) }));
    if (q) list = list.filter(item => item.title.toLowerCase().includes(q));
    if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
    else list.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
    return list;
  }, [guides, tool, query, sort]);

  const known = new Set(folders.map(folder => folder.id));
  const groups = [
    ...folders.map(folder => ({ id: folder.id, name: folder.name, tone: tone[folder.id], list: items.filter(item => item.folderId === folder.id) })),
    { id: 'none', name: NO_CLASS, tone: 0, list: items.filter(item => !item.folderId || !known.has(item.folderId)) },
  ].filter(group => group.list.length && (!classId || String(group.id) === classId));
  const all = classId && <Link href={'/library?for=' + tool} className="tp-all" data-agent-target="picker.all-classes">Show every class</Link>;

  if (classId && !groups.length) return <div className="tp-empty"><p className="c-meta">{query.trim() ? '0 results in this class' : 'Nothing in this class yet.'}</p>{all}<style jsx>{`.tp-empty { display: grid; justify-items: start; gap: 8px; padding: 24px 4px; } .tp-empty p { margin: 0; }`}</style></div>;
  if (!items.length) return <p className="c-meta tp-empty">{query.trim() ? '0 results' : tool === 'flashcards' ? 'No cards yet. Make a guide and its cards come with it.' : 'Nothing here yet. Make a guide to start.'}</p>;

  const dot = t => <span className="tp-dot" style={t ? { '--dot': `var(--cover-ink-${t})` } : undefined} aria-hidden="true" />;
  const head = group => (
    <h2 className="tp-class">{dot(group.tone)}<span className="c-truncate">{classLabel(group.name).code || classLabel(group.name).title}</span>{classLabel(group.name).code && <span className="tp-class-title c-truncate">{classLabel(group.name).title}</span>}</h2>
  );
  const bar = item => item.done != null && <span className="tp-bar" aria-hidden="true"><span style={{ transform: `scaleX(${item.done})` }} /></span>;
  const row = item => (
    <li key={item.id}>
      <Link href={item.href} className="tp-row" title={item.title} data-agent-target={`picker.${tool}:${item.id}`}>
        <span className="tp-main">
          <span className="tp-title">{item.title}</span>
          <span className={'tp-line' + (item.hot ? ' is-hot' : '')}>{item.line}</span>
        </span>
        {bar(item)}
        <ChevronRight className="tp-go" size={18} strokeWidth={1.75} aria-hidden="true" />
      </Link>
    </li>
  );
  return (
    <div className="tool-picker">
      <div className="c-card tp-panel">{groups.map(group => <section key={group.id} className="tp-group" aria-label={group.name}>{head(group)}<ul>{group.list.map(row)}</ul></section>)}</div>
      {all}
      <style jsx global>{`
        .tool-picker { display: flex; flex-direction: column; gap: 16px; }
        .tool-picker ul { list-style: none; margin: 0; padding: 0; }
        .tool-picker .tp-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--dot, var(--muted)); }
        .tool-picker .tp-class { font-family: var(--font-sans); letter-spacing: 0; display: flex; align-items: center; gap: 8px; margin: 0; padding: 0 4px 6px; font-size: 0.8125rem; font-weight: 600; color: var(--muted-strong); min-width: 0; }
        .tool-picker .tp-class-title { font-weight: 500; color: var(--muted); }
        .tool-picker .tp-panel { border-radius: var(--r-card); padding: 8px; display: flex; flex-direction: column; gap: 4px; }
        .tool-picker .tp-group + .tp-group { margin-top: 12px; }
        .tool-picker .tp-class { padding: 10px 12px 4px; }
        .tool-picker .tp-row { display: flex; align-items: center; gap: 12px; height: 60px; padding: 0 12px; border-radius: 14px; color: var(--ink); text-decoration: none; transition: background-color 150ms ease; }
        @media (hover: hover) { .tool-picker .tp-row:hover { background: var(--hover-wash); } }
        .tool-picker .tp-row:active { background: var(--selected-glass); }
        .tool-picker .tp-row:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--focus-glow); }
        .tool-picker .tp-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
        .tool-picker .tp-title { font-size: 0.9375rem; font-weight: 600; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .tool-picker .tp-line { font-size: 0.8125rem; color: var(--muted-strong); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .tool-picker .tp-line.is-hot { color: var(--ink); font-weight: 600; }
        .tool-picker .tp-bar { flex: none; width: 72px; height: 4px; border-radius: 2px; background: var(--seg-track); overflow: hidden; }
        .tool-picker .tp-bar > span { display: block; height: 100%; background: var(--muted-strong); transform-origin: left; }
        .tool-picker .tp-go { flex: none; color: var(--muted); }
        .tool-picker > .tp-all { align-self: flex-start; }
        .tp-all { display: inline-flex; align-items: center; min-height: 36px; padding: 0 12px; border-radius: var(--r-pill); color: var(--olive-ink); font: 600 0.875rem/1 var(--font-sans); text-decoration: none; }
        @media (hover: hover) { .tp-all:hover { background: var(--hover-wash); text-decoration: none; } }
        .tp-empty { padding: 24px 4px; }
        @media (max-width: 767px) { .tool-picker .tp-bar { width: 44px; } .tool-picker .tp-row { height: auto; min-height: 64px; padding: 10px; } .tool-picker .tp-row .tp-title { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; } }
      `}</style>
    </div>
  );
}
