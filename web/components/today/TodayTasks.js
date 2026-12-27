import Link from 'next/link';
import { CalendarClock, GraduationCap, Layers, NotebookText } from 'lucide-react';
import { studyNowHref, tasksLine } from '../../lib/todayTasks.mjs';

const ICON = { size: 20, strokeWidth: 1.75, 'aria-hidden': true };
const KIND_ICONS = { exam: GraduationCap, study: CalendarClock, cards: Layers, guide: NotebookText };

// A narrow row breaks between the facts, never inside one ("7% / read").
const whole = meta => meta.split(' · ').map(part => part.replace(/ /g, '\u00a0')).join(' · ');

// What to study today, in one card: each row opens its own screen, and Study now opens the first that is ready.
// A study block opens its assignment's plan (onPlan) when the deadline it is for is known, else the Calendar.
// quiet: the planner is open under it, and its button is the main one.
export default function TodayTasks({ tasks, onPlan, quiet = false }) {
  if (!tasks.length) return null;
  const now = studyNowHref(tasks);
  return (
    <section className="c-card tt" aria-labelledby="tt-title">
      <div className="tt-head">
        <h2 id="tt-title" className="tt-title">{tasksLine(tasks)}</h2>
        {now && <Link href={now} className={'c-btn ' + (quiet ? 'c-btn--secondary' : 'c-btn--primary')} data-agent-target="today.study">Study now</Link>}
      </div>
      <ul className="tt-rows">
        {tasks.map(task => {
          const Icon = KIND_ICONS[task.kind];
          const source = task.block?.deadline && !task.block.deadline.internal ? task.block.deadline.source : null;
          const body = (
            <>
              <span className="tt-icon"><Icon {...ICON} /></span>
              <span className="tt-text"><span className="tt-name">{task.title}</span><span className="c-meta tt-meta">{whole(task.meta)}</span></span>
            </>
          );
          return (
            <li key={task.key} className="tt-row">
              {source ? <button type="button" className="tt-main" onClick={() => onPlan(source)}>{body}</button> : <Link href={task.href} className="tt-main">{body}</Link>}
              {task.guideId && (
                <span className="tt-tools">
                  {/* The exam's row opens Learn itself, so it offers the guide instead. */}
                  {task.kind === 'exam'
                    ? <Link href={'/guide/' + encodeURIComponent(task.guideId)} className="c-btn c-btn--quiet c-btn--sm">Guide</Link>
                    : <Link href={'/learn/' + encodeURIComponent(task.guideId)} className="c-btn c-btn--quiet c-btn--sm">Learn</Link>}
                  <Link href={'/flashcards/study?guideId=' + encodeURIComponent(task.guideId)} className="c-btn c-btn--quiet c-btn--sm">Flashcards</Link>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <style jsx>{`
        .tt { display: grid; gap: var(--space-2); padding: var(--space-4) var(--space-3) var(--space-3); }
        .tt-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2) var(--space-4); padding: 0 var(--space-1) 0 var(--space-3); }
        .tt-title { margin: 0; color: var(--ink); font: 600 var(--fs-17)/1.3 var(--font-sans); font-variant-numeric: tabular-nums; }
        .tt-rows { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
        .tt-row { display: flex; flex-wrap: wrap; align-items: center; min-width: 0; border-radius: var(--r-input); transition: background-color 150ms var(--ease); }
        .tt-row :global(.tt-main) { display: flex; flex: 1 1 14rem; align-items: center; gap: 14px; min-width: 0; min-height: 60px; padding: var(--space-2) var(--space-3); border: 0; border-radius: inherit; background: none; color: var(--ink); text-align: left; text-decoration: none; cursor: pointer; }
        .tt-icon { display: grid; flex: none; place-items: center; width: 40px; height: 40px; border-radius: var(--r-input); background: var(--olive-tint); color: var(--olive-ink); }
        .tt-text { display: grid; gap: 2px; min-width: 0; }
        .tt-name { overflow: hidden; font: 600 var(--fs-15)/1.35 var(--font-sans); text-overflow: ellipsis; white-space: nowrap; }
        .tt-meta { font-variant-numeric: tabular-nums; }
        .tt-tools { display: flex; gap: var(--space-1); padding-right: var(--space-2); }
        .tt-row:has(> :global(.tt-main):active) { background: var(--lift-pane); }
        @media (hover: hover) { .tt-row:hover { background: var(--lift-pane); } }
        @media (prefers-reduced-motion: reduce) { .tt-row { transition: none; } }
        @media (max-width: 767px) { .tt-tools { padding: 0 8px 8px 50px; } }
      `}</style>
    </section>
  );
}
