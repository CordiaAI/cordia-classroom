import Link from 'next/link';
import { ChevronRight, Flame, Snowflake } from 'lucide-react';
import { minutesLabel } from '../../lib/studyPlans';

// This week in numbers (opens Progress): the streak, the last 7 days, last week's study time done against planned and
// what is planned ahead; then the current grades. week: GET /week, or null when it has no answer.
export default function WeekGlance({ streak, minutes, week, onOpen }) {
  const last = week?.last_week;
  const grades = week?.grades || [];
  return (
    <section className="c-section wg" aria-labelledby="wg-title">
      <h2 id="wg-title" className="c-section-title">This week</h2>
      <Link href="/progress" className="c-card wg-card" aria-label="Your progress" data-tip="insights" data-spot="insights" onClick={onOpen}>
        <span className="wg-stats">
          {streak && (
            <span className="wg-stat">
              {/* The flame flickers once today's study keeps the streak going, and grows at 7 and 30 days. */}
              <strong><span className={'today-flame' + (streak.today ? ' is-lit' : '') + (streak.days >= 30 ? ' is-blaze' : streak.days >= 7 ? ' is-big' : '')} aria-hidden="true"><Flame size={20} strokeWidth={1.75} /></span>
                {streak.days} day{streak.days === 1 ? '' : 's'}
                {streak.frozenThisWeek && <Snowflake size={16} strokeWidth={1.75} aria-label="Freeze used this week" className="today-freeze" />}</strong>
              <span className="c-meta">streak</span>
            </span>
          )}
          <span className="wg-stat"><strong>{minutesLabel(minutes)}</strong><span className="c-meta">studied in the last 7 days</span></span>
          {last && (last.planned_minutes > 0 || last.done_minutes > 0) && <span className="wg-stat"><strong>{minutesLabel(last.done_minutes)}</strong><span className="c-meta">{last.planned_minutes > 0 ? `done of ${minutesLabel(last.planned_minutes)} planned last week` : 'of steps done last week'}</span></span>}
          {week && <span className="wg-stat"><strong>{minutesLabel(week.next_week_minutes)}</strong><span className="c-meta">planned for the next 7 days</span></span>}
        </span>
        <ChevronRight size={20} strokeWidth={1.75} aria-hidden="true" />
      </Link>
      {grades.length > 0 && (
        <ul className="c-card wg-stats wg-grades" aria-label="Current grades">
          {grades.map(grade => (
            <li key={grade.course} className="wg-stat">
              <strong>{[Number.isFinite(grade.score) ? `${Math.round(grade.score)}%` : '', grade.grade].filter(Boolean).join(' ')}</strong>
              <span className="c-meta">{grade.course}</span>
            </li>
          ))}
        </ul>
      )}
      <style jsx>{`
        .wg :global(.wg-card) { display: flex; align-items: center; justify-content: space-between; gap: var(--space-4); padding: 16px 20px; color: var(--ink); text-decoration: none; }
        .wg-stats { display: flex; flex-wrap: wrap; gap: 16px 40px; min-width: 0; }
        .wg-stat { display: grid; gap: 2px; }
        .wg-stat strong { display: inline-flex; align-items: center; gap: 6px; font: 600 1.125rem/1.3 var(--font-sans); font-variant-numeric: tabular-nums; }
        .wg-stat :global(.today-freeze) { color: var(--olive-ink); }
        .wg-grades { margin: 0; padding: 16px 20px; list-style: none; }
      `}</style>
    </section>
  );
}
