import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ListChecks } from 'lucide-react';
import { SectionLoader } from '../CordiaLoader';
import { acceptWeek, minutesLabel, scheduleNotice } from '../../lib/studyPlans';
import { deadlineCourse, deadlineTitle } from '../../lib/formatters';
import { walkthroughEvent } from '../../lib/walkthrough';

function dueLabel(value) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Plan my week, open on Today in place of the course work: what is due in the next 7 days, a check on each one that
// has no study time yet, and one button that breaks the checked ones into steps and fits them into free time.
// week: GET /week; undefined while it loads, null when it failed. onSteps opens one item's steps.
export default function WeekPlan({ slides = false, week, onReload, onSteps }) {
  const [picked, setPicked] = useState({}); // what the student changed; the rest follow "no study time yet"
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const heading = useRef(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    // Opened low on a short screen: bring it up far enough to read the list, not only its heading.
    if (heading.current?.getBoundingClientRect().top > window.innerHeight - 320) heading.current.scrollIntoView({ block: 'start' });
  }, []);

  const due = week?.due || [];
  const isPicked = item => picked[item.id] ?? !item.scheduled_minutes;
  const keys = due.filter(isPicked).map(item => item.id);

  async function plan() {
    setBusy(true); setError(''); setNotice('');
    const result = await acceptWeek(keys);
    setBusy(false);
    if (typeof result?.added !== 'number') { setError(result?.detail || "That didn't plan. Try again."); return; }
    walkthroughEvent('week-planned');
    setNotice(scheduleNotice(result, { where: 'to your calendar', covered: 'Everything picked already has study time.' }));
    setPicked({});
    onReload();
  }

  return (
    <section className={'c-section' + (slides ? ' wp-slides' : '')} aria-labelledby="wp-title">
      <h2 id="wp-title" ref={heading} tabIndex={-1} className="c-section-title wp-title">Plan my week</h2>
      {week === undefined ? <SectionLoader height={3 * 61} label="Loading your week" /> : week === null ? (
        <div className="wp-actions" role="alert">
          <span className="today-line">Your week didn’t load.</span>
          <button type="button" className="c-btn c-btn--secondary" onClick={onReload}>Retry</button>
        </div>
      ) : due.length ? (
        <>
          <div className="c-card c-list">
            <p className="c-meta wp-note">Due in the next 7 days. Each checked item is broken into steps and fitted into your free time.</p>
            {due.map(item => (
              <div key={item.id} className="c-list-row wp-row">
                <label className="wp-pick">
                  <input type="checkbox" checked={isPicked(item)} aria-label={`Plan ${item.title}`} data-agent-target={`week.pick:${item.id}`}
                    onChange={event => setPicked(current => ({ ...current, [item.id]: event.target.checked }))} />
                  <span className="c-grow">
                    <span className="wp-name">{deadlineTitle(item)}</span>
                    <span className="c-meta">{[deadlineCourse(item), dueLabel(item.due_at), item.effort_minutes && `about ${minutesLabel(item.effort_minutes)}`,
                      item.scheduled_minutes ? `${minutesLabel(item.scheduled_minutes)} scheduled` : 'no study time yet'].filter(Boolean).join(' · ')}</span>
                  </span>
                </label>
                <button type="button" className="c-icon-btn" aria-label={`Steps for ${item.title}`} title="Steps and study time" onClick={() => onSteps(item)} data-agent-target={`week.steps:${item.id}`}><ListChecks size={18} strokeWidth={1.75} aria-hidden="true" /></button>
              </div>
            ))}
          </div>
          <div className="wp-actions">
            <button type="button" className="c-btn c-btn--primary" onClick={plan} data-agent-target="week.plan" disabled={busy || !keys.length}>{busy ? 'Planning…' : keys.length ? `Find time for ${keys.length} item${keys.length === 1 ? '' : 's'}` : 'Find time'}</button>
          </div>
        </>
      ) : <p className="c-meta today-line wp-none">Nothing due in the next 7 days.</p>}
      {notice && <p className="cn-notice today-line" role="status">{notice} <Link href="/calendar" data-agent-target="week.calendar">Open calendar</Link></p>}
      {error && <p className="cn-error today-line" role="alert">{error}</p>}
      <style jsx>{`
        .wp-slides { animation: wp-in 200ms cubic-bezier(0.32, 0.72, 0, 1); }
        @keyframes wp-in { from { opacity: 0; transform: translateY(8px); } }
        @media (prefers-reduced-motion: reduce) { .wp-slides { animation: none; } }
        .wp-title { scroll-margin-top: 88px; }
        .wp-title:focus { outline: none; }
        .wp-row { gap: 14px; }
        .wp-pick { display: flex; flex: 1; align-items: center; gap: 14px; min-width: 0; cursor: pointer; }
        .wp-pick input { flex: none; width: 20px; height: 20px; accent-color: var(--olive); }
        .wp-pick .c-grow { display: grid; gap: 2px; min-width: 0; }
        .wp-name { color: var(--ink); font: 600 var(--fs-15)/1.4 var(--font-sans); }
        .wp-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); margin-top: 12px; }
        .wp-none { margin: 0; }
        .wp-note { margin: 0; padding: 12px 14px 8px; }
      `}</style>
    </section>
  );
}
