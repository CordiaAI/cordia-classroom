import { ArrowLeft, ArrowRight } from 'lucide-react';
import { monthGrid, sameDay } from '../../lib/calendarViews.mjs';
import { dayKey } from '../../lib/learnEngine.mjs';
import { SMALL_ICON } from './parts';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// One month, Monday first: the title with its arrows and the grid of days. The Calendar's mini month and the date
// field (components/DateField.js) both draw it. `dayProps(day)` is the button's own props (click, label, state);
// `mark(day)` adds something under the number; `weekClass(week)` marks a row.
export default function MonthGrid({ month, onMonth, now, dayProps, mark, weekClass }) {
  const cells = monthGrid(month);
  const label = month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const step = count => () => onMonth(new Date(month.getFullYear(), month.getMonth() + count, 1));
  return (
    <>
      <header className="mm-head">
        <h2 className="mm-title" aria-live="polite">{label}</h2>
        <span className="mm-nav">
          <button type="button" className="c-icon-btn" onClick={step(-1)} aria-label="Previous month"><ArrowLeft {...SMALL_ICON} /></button>
          <button type="button" className="c-icon-btn" onClick={step(1)} aria-label="Next month"><ArrowRight {...SMALL_ICON} /></button>
        </span>
      </header>
      <div className="mm-grid" role="grid" aria-label={label}>
        <div className="mm-row" role="row">
          {WEEKDAYS.map(name => <span key={name} className="mm-dow" role="columnheader" aria-label={name}>{name[0]}</span>)}
        </div>
        {Array.from({ length: cells.length / 7 }, (_, row) => {
          const week = cells.slice(row * 7, row * 7 + 7);
          return (
            <div key={row} className={'mm-row ' + (weekClass?.(week) || '')} role="row">
              {week.map(day => {
                const { className = '', ...props } = day.getMonth() === month.getMonth() ? dayProps(day) : {};
                return (
                  <span key={dayKey(day)} role="gridcell" className="mm-cell">
                    {day.getMonth() === month.getMonth() && (
                      <button type="button" className={`mm-day${sameDay(day, now) ? ' is-today' : ''} ${className}`} aria-current={sameDay(day, now) ? 'date' : undefined} data-day={dayKey(day)} {...props}>
                        <span>{day.getDate()}</span>
                        {mark?.(day)}
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
      <style jsx global>{`
        .mm-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
        .mm-head .mm-title { margin: 0; color: var(--ink); font: 600 1.1875rem/1.3 var(--font-sans); }
        .mm-nav { display: flex; gap: 0.125rem; }
        .mm-nav .c-icon-btn { color: var(--ink); }
        .mm-grid { display: grid; gap: 0.25rem; }
        .mm-row { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 0.25rem; border-radius: var(--r-input); }
        .mm-row.is-week { background: var(--glass-inner); box-shadow: inset 0 0 0 0.0625rem var(--hairline); }
        .mm-dow { display: grid; place-items: center; height: 1.75rem; color: var(--muted); font: 600 0.8125rem/1 var(--font-sans); }
        .mm-cell { display: grid; min-width: 0; }
        .mm-grid .mm-day { display: grid; justify-items: center; align-content: center; gap: 0.125rem; width: 100%; min-height: 2.75rem; padding: 0; border: 0; border-radius: var(--r-input); background: transparent; color: var(--ink); font: 600 0.9375rem/1 var(--font-sans); font-variant-numeric: tabular-nums; cursor: pointer; transition: transform 180ms var(--ease), background-color 180ms var(--ease); }
        @media (hover: hover) { .mm-grid .mm-day:not(:disabled):not(.is-selected):not(.is-today):hover { background: var(--glass-inner); } }
        .mm-grid .mm-day:not(:disabled):active { transform: scale(0.97); }
        .mm-grid .mm-day:disabled { color: var(--muted); opacity: 0.45; cursor: default; }
        .mm-dots { display: flex; gap: 0.1875rem; height: 0.3125rem; }
        .mm-dots i { width: 0.3125rem; height: 0.3125rem; border-radius: 50%; background: var(--tone-ink, var(--muted)); }
        @media (prefers-reduced-motion: reduce) { .mm-grid .mm-day { transition: none; } }
      `}</style>
    </>
  );
}
