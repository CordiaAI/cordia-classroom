import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Bookmark, CalendarCheck, Check, Flag, Layers, Undo2 } from 'lucide-react';
import { apiFetch, apiErrorMessage } from '../lib/api';
import { crisisMark, mayLeave } from '../lib/crisisStay.mjs';
import { setDeadlineDone } from '../lib/canvas';
import DoneCheck from './DoneCheck';
import { SectionLoader } from './CordiaLoader';
import Menu from './Menu';
import { reasonsFor } from '../lib/reportReasons.mjs';

const ICON = { size: 20, strokeWidth: 1.75, 'aria-hidden': true };
const REASONS = reasonsFor('guide').map(reason => [reason.key, reason.label]);

function dueLabel(iso) {
  return new Date(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

function SetRow({ entry, onSaved, onReported }) {
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const item = entry.versions?.[index] || entry;
  const versions = entry.versions || [entry];

  async function save() {
    if (item.saved) return;
    setBusy(true);
    const since = crisisMark();
    const data = await apiFetch(`/sharing/sets/${item.id}/save`, { method: 'POST' });
    setBusy(false);
    if (data?.guide_id) { onSaved(item.id); if (await mayLeave(since)) router.push('/guide/' + data.guide_id); }
  }

  async function report(reason) {
    const data = await apiFetch(`/sharing/sets/${item.id}/report`, { method: 'POST', body: JSON.stringify({ reason }) });
    onReported(data?.ok ? 'Reported' : apiErrorMessage(data?.detail, 'Could not report'));
  }

  return (
    <li className="cp-row">
      <span className="cp-main">
        <span className="cp-title c-truncate">{item.title}</span>
        <span className="cp-meta c-meta">
          <span>{item.card_count} cards</span>
          {item.studied_by > 0 && <span>Studied by {item.studied_by}</span>}
          {item.owner_name && <span>{item.owner_name}</span>}
        </span>
      </span>
      {versions.length > 1 && (
        <Menu
          label={`${versions.length} versions`}
          trigger={<span className="cp-versions">{versions.length} versions</span>}
          items={versions.map((version, i) => ({ label: `${version.title} · ${version.card_count} cards`, current: i === index, onSelect: () => setIndex(i) }))}
        />
      )}
      {item.mine ? <span className="cp-chip">Yours</span> : (
        <button type="button" className="c-btn c-btn--secondary" onClick={save} disabled={busy || item.saved}>
          {item.saved ? <><Check {...ICON} />Saved</> : <><Bookmark {...ICON} />Save</>}
        </button>
      )}
      {!item.mine && (
        <Menu
          label={`More for ${item.title}`}
          triggerClassName="c-icon-btn cls-more"
          items={[{ label: 'Report', icon: Flag, items: REASONS.map(([key, label]) => ({ label, onSelect: () => report(key) })) }]}
        />
      )}
    </li>
  );
}

// Sets classmates shared with this class: versions, "Studied by N", Save a copy, Report.
// `initial` is the /classes/{id} answer when the page already has it, so nothing loads twice.
export function ClassSets({ classId, onToast, initial }) {
  const [data, setData] = useState(initial?.class ? initial : null);
  useEffect(() => {
    if (!classId || (initial?.class && initial.class.id === classId)) return;
    apiFetch('/classes/' + classId).then(result => setData(result?.class ? result : { error: apiErrorMessage(result?.detail, 'Class not found') }));
  }, [classId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <SectionLoader height={120} label="Loading class sets" />;
  if (data.error) return <p className="cp-line" role="alert">{data.error}</p>;
  if (data.class.sharing_blocked) return <p className="cp-line">Sharing is off for this class</p>;
  if (!data.sets.length) return <div className="c-empty"><Layers size={32} strokeWidth={1.75} aria-hidden="true" /><span className="c-section-title">No shared sets yet</span></div>;
  return (
    <ul className="c-card cp-list">
      {data.sets.map(entry => (
        <SetRow
          key={entry.id}
          entry={entry}
          onSaved={setId => setData(current => ({ ...current, sets: current.sets.map(s => ({ ...s, versions: (s.versions || []).map(v => v.id === setId ? { ...v, saved: true } : v), saved: s.id === setId ? true : s.saved })) }))}
          onReported={onToast}
        />
      ))}
      <ClassStyles />
    </ul>
  );
}

// Your own Canvas deadlines for this class. onOpen (the class page in the new shell): each title
// opens that deadline's assignment sheet. when: how a due date reads (the class page passes the one
// its Due soon uses, so the page reads one way).
export function ClassDeadlines({ classId, deadlines, onOpen, when = dueLabel }) {
  if (!classId) return null;
  if (!deadlines) return <SectionLoader height={120} label="Loading deadlines" />;
  if (!deadlines.length) return <p className="cp-line">No deadlines</p>;
  return (
    <ul className="c-card cp-list">
      {deadlines.map((item, index) => (
        <DeadlineRow key={item.id || index} item={item} onOpen={onOpen} when={when} />
      ))}
      <ClassStyles />
    </ul>
  );
}

function DeadlineRow({ item, onOpen, when = dueLabel }) {
  const [done, setDone] = useState(Boolean(item.done));
  // The ⋯ (the class page in the new shell): plan it, or mark it done or not done like the box does.
  async function toggle() {
    const next = !done;
    setDone(next);
    if (!(await setDeadlineDone(item.id, next))) setDone(!next);
  }
  const late = !done && new Date(item.due_at) < new Date();
  const main = (
    <>
      <span className="cp-title c-truncate">{item.title}</span>
      {(item.submitted || late) && <span className="c-meta">{item.submitted ? 'Turned in on Canvas' : 'Past due'}</span>}
    </>
  );
  return (
    <li className={'cp-row cp-deadline' + (done ? ' is-done' : '')}>
      {item.id && <DoneCheck id={item.id} title={item.title} done={done} onChange={setDone} />}
      {onOpen && item.id
        ? <button type="button" className="cp-main cp-open" onClick={() => onOpen({ ...item, done })}>{main}</button>
        : <span className="cp-main">{main}</span>}
      <span className="c-meta cp-due">{when(item.due_at)}</span>
      {onOpen && item.id && (
        <Menu label={`More for ${item.title}`} triggerClassName="c-icon-btn cls-more" items={[
          { key: 'plan', label: 'Plan it', icon: CalendarCheck, onSelect: () => onOpen({ ...item, done }) },
          { key: 'done', label: done ? 'Mark not done' : 'Mark done', icon: done ? Undo2 : Check, onSelect: toggle },
        ]} />
      )}
    </li>
  );
}

function ClassStyles() {
  return (
    <style jsx global>{`
        .cp-line { margin: 0; font: 600 1.0625rem/1.4 var(--font-sans); }
        .cp-list { list-style: none; margin: 0; padding: 8px 8px 8px 24px; display: grid; }
        .cp-row { display: flex; align-items: center; gap: 12px; min-height: 72px; border-bottom: 1px solid var(--line); }
        .cp-row:last-child { border-bottom: 0; }
        .cp-main { flex: 1; display: grid; gap: 4px; min-width: 0; }
        .cp-title { font: 500 1.0625rem/1.3 var(--font-sans); }
        .cp-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-variant-numeric: tabular-nums; }
        .cp-versions { font: 600 0.8125rem/1 var(--font-sans); white-space: nowrap; }
        /* Your own shared set: a quiet chip, padded and centred on the row. */
        .cp-chip { flex: none; display: inline-flex; align-items: center; align-self: center; height: 28px; padding: 0 12px; border-radius: var(--r-pill); background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); color: var(--muted); font: 600 0.8125rem/1 var(--font-sans); white-space: nowrap; }
        .cp-row:has(.cp-chip) { padding-right: 16px; }
        .cp-row .c-menu-wrap:has(.cp-versions) > .c-icon-btn { width: auto; padding: 0 12px; border-radius: 999px; }
        .cp-deadline { gap: 14px; }
        .cp-deadline.is-done .cp-title { color: var(--muted); text-decoration: line-through; }
        .cp-open { align-self: stretch; align-content: center; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
        .cp-due { font-variant-numeric: tabular-nums; padding-right: 16px; white-space: nowrap; }
        .cp-deadline:has(.cls-more) .cp-due { padding-right: 0; }
        .cp-deadline .c-menu-wrap { flex: none; margin-right: 8px; }
        @media (max-width: 767px) { .cp-list { padding-left: 16px; } .cp-row { flex-wrap: wrap; padding: 12px 0; } .cp-main { flex-basis: 100%; } .cp-deadline { flex-wrap: nowrap; } .cp-deadline .cp-main { flex-basis: auto; } }
    `}</style>
  );
}
