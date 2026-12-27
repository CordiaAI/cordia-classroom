import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import BodyPortal from './BodyPortal';
import MonthGrid from './calendar/MonthGrid';
import useDialogFocus from '../lib/useDialogFocus';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import { dayValue, moveDay, parseDay, shownDate } from '../lib/dateField.mjs';

const GAP = 6;
const EDGE = 8;

// The one date field: a button that reads the date and opens the Calendar's month on glass. Callers keep what a
// native date input gave them: `value` and `onChange(value)` are 'YYYY-MM-DD', '' for none; `min` greys out
// earlier days. `label` names it ("Test date"), and is read with the date. Arrows, Home, End and Page Up/Down
// move through days; Enter picks; Escape closes and puts focus back on the field.
export default function DateField({ id, label, value = '', onChange, min = '', className = 'c-input', ...rest }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const shown = shownDate(value);

  function close() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }
  function pick(next) {
    close();
    if (next !== value) onChange?.(next);
  }

  return (
    <>
      <button ref={button} id={id} type="button" className={className + ' date-field'} aria-haspopup="dialog" aria-expanded={open}
        aria-label={`${label}: ${shown || 'no date'}`} onClick={() => setOpen(true)} {...rest}>
        <span className={shown ? '' : 'date-field-empty'}>{shown || 'Pick a date'}</span>
        <CalendarDays size={18} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && <DatePopover anchor={button} label={label} value={value} min={min} onPick={pick} onClose={close} />}
      <style jsx global>{`
        button.date-field { display: inline-flex; align-items: center; justify-content: space-between; gap: var(--space-3); text-align: left; cursor: pointer; font-variant-numeric: tabular-nums; }
        button.date-field .date-field-empty { color: var(--muted); }
        button.date-field .lucide { flex: none; color: var(--muted); }
        /* A wide control answers a hover and a press with a wash, not a scale. */
        @media (hover: hover) { button.date-field:hover { background-image: linear-gradient(var(--wash), var(--wash)); } }
        button.date-field:active { background-image: linear-gradient(var(--wash), var(--wash)); }
      `}</style>
    </>
  );
}

function DatePopover({ anchor, label, value, min, onPick, onClose }) {
  const panel = useRef(null);
  const now = new Date();
  const today = dayValue(now);
  const start = parseDay(value) || parseDay(min && min > today ? min : today);
  const [active, setActive] = useState(start);
  const [month, setMonth] = useState(new Date(start.getFullYear(), start.getMonth(), 1));
  const [place, setPlace] = useState(null);
  const wantsFocus = useRef(true); // set by a key that moved the day: focus follows it, not an arrow button's month
  useDialogFocus(panel, onClose);

  // Under its field, above it when there is no room below, and always inside the window.
  useLayoutEffect(() => {
    const put = () => {
      const box = anchor.current?.getBoundingClientRect();
      const element = panel.current;
      if (!box || !element) return;
      const { offsetWidth: width, offsetHeight: height } = element;
      const below = box.bottom + GAP;
      const above = box.top - GAP - height;
      const fits = below + height <= window.innerHeight - EDGE;
      const top = fits || above < EDGE ? Math.max(EDGE, Math.min(below, window.innerHeight - height - EDGE)) : above;
      const left = Math.max(EDGE, Math.min(box.left, window.innerWidth - width - EDGE));
      // It grows out of the field, wherever the window pushed it sideways.
      setPlace({ top, left, origin: `${box.left + box.width / 2 - left}px ${top < box.top ? '100%' : '0'}` });
    };
    put();
    window.addEventListener('resize', put);
    window.addEventListener('scroll', put, true);
    return () => { window.removeEventListener('resize', put); window.removeEventListener('scroll', put, true); };
  }, [anchor, month]);

  // Hidden until placed, so focus waits for the place.
  useEffect(() => {
    if (!place || !wantsFocus.current) return;
    const day = panel.current?.querySelector(`[data-day="${dayValue(active)}"]`);
    if (day) { day.focus({ preventScroll: true }); wantsFocus.current = false; }
  }, [place, active, month]);

  function onKeyDown(event) {
    if (!event.target.classList.contains('mm-day')) return;
    // Move from the day that has focus: after Previous or Next month, Tab can land on a day that is not `active`.
    const from = parseDay(event.target.dataset.day) || active;
    const next = moveDay(from, event.key, { shift: event.shiftKey, min });
    if (!next) return;
    event.preventDefault();
    wantsFocus.current = true;
    setActive(next);
    setMonth(new Date(next.getFullYear(), next.getMonth(), 1));
  }
  // One Tab stop in the grid: the active day, or the shown month's first open day when the arrows moved away.
  const inMonth = active.getMonth() === month.getMonth() && active.getFullYear() === month.getFullYear();
  const firstOpen = dayValue(month) < min ? min : dayValue(month);
  const stop = inMonth ? dayValue(active) : firstOpen;

  return (
    <BodyPortal>
      {/* A click stays here: it would otherwise reach the sheet the field sits in, through React, and close it. */}
      <div className="date-layer" onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget && isTopDialog(panel.current)) onClose(); }}
        onPointerDown={event => event.stopPropagation()}>
        <div ref={panel} className="date-pop" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
          style={place ? { top: place.top, left: place.left, transformOrigin: place.origin } : { top: 0, left: 0, visibility: 'hidden' }} onKeyDown={onKeyDown}>
          <MonthGrid month={month} onMonth={setMonth} now={now}
            dayProps={day => {
              const key = dayValue(day);
              return {
                className: key === value ? 'is-selected' : '',
                disabled: Boolean(min) && key < min,
                tabIndex: key === stop ? 0 : -1,
                onClick: () => onPick(key),
                'aria-pressed': key === value,
                'aria-label': day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
              };
            }} />
          <div className="date-foot">
            <button type="button" className="c-btn c-btn--quiet c-btn--sm" disabled={Boolean(min) && today < min} onClick={() => onPick(today)}>Today</button>
            {value && <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={() => onPick('')}>Clear</button>}
          </div>
        </div>
      </div>
      <style jsx global>{`
        .date-layer { position: fixed; inset: 0; z-index: calc(var(--z-toast, 2200) + 10); }
        .date-pop { position: fixed; display: grid; gap: var(--space-2); box-sizing: border-box; width: min(348px, calc(100vw - 16px)); max-height: calc(100vh - 16px); overflow-y: auto; padding: var(--space-3); border-radius: var(--r-card); }
        .date-pop .mm-day.is-selected { background: var(--olive); color: var(--on-olive); }
        .date-pop .mm-day.is-today:not(.is-selected) { box-shadow: inset 0 0 0 1px var(--hairline); background: var(--glass-inner); }
        .date-pop .mm-day:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
        .date-foot { display: flex; justify-content: space-between; }
        @media (prefers-reduced-motion: no-preference) {
          .date-pop:not([style*='hidden']) { animation: glass-menu-in 160ms cubic-bezier(0.32, 0.72, 0, 1) both; }
        }
      `}</style>
    </BodyPortal>
  );
}
