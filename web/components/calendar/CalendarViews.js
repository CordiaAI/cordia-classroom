import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ArrowLeft, ArrowRight, CalendarCheck } from 'lucide-react';
import SegmentedControl from '../SegmentedControl';
import AssignmentSheet from '../AssignmentSheet';
import Toggle from '../Toggle';
import { addDays, monthLabel, PHONE_MAX, pickView, sameDay, span, startOfWeek, VIEW_LABELS, VIEWS, visibleEntries, weekRangeLabel } from '../../lib/calendarViews.mjs';
import { WEEK_HREF } from '../../lib/moved.mjs';
import { addBlock, findTime, moveBlock } from '../../lib/calendarData';
import { scheduleNotice } from '../../lib/studyPlans';
import { ICON, SharedStyles } from './parts';
import WeekView from './WeekView';
import BoardView from './BoardView';
import MonthView from './MonthView';
import AgendaView from './AgendaView';
import { dayKey } from '../../lib/learnEngine.mjs';
import { still } from '../../lib/physics/engine.mjs';
import { MonthWeek } from '../../lib/physics/month.mjs';
import useMover, { useIsoLayoutEffect } from '../../lib/physics/useMover';
import { toasts } from '../../lib/toasts';
import { deviceSet } from '../../lib/browserStore.mjs';

const VIEW_KEY = 'cordiaCalendarView';
const DONE_KEY = 'cordiaCalendarShowDone';
const UNDO_MS = 6000;

// Undo puts focus back on the block it moved (the toast's button goes away with the toast).
function focusBlock(id) {
  const find = () => document.querySelector(`[data-block="${CSS.escape(String(id))}"]`);
  requestAnimationFrame(() => find()?.focus({ preventScroll: true }));
}

function savedView() {
  try { return localStorage.getItem(VIEW_KEY); } catch { return null; }
}
function saveView(view) {
  try { deviceSet('local', VIEW_KEY, view); } catch { /* private window: the default next time */ }
}

function savedShowDone() {
  try { return localStorage.getItem(DONE_KEY) !== '0'; } catch { return true; }
}

// Wide (768px and up) shows the four views; a phone shows Agenda only.
function useWide() {
  const [wide, setWide] = useState(() => (typeof window === 'undefined' ? true : window.matchMedia(`(min-width: ${PHONE_MAX + 1}px)`).matches));
  useEffect(() => {
    const query = window.matchMedia(`(min-width: ${PHONE_MAX + 1}px)`);
    const change = () => setWide(query.matches);
    change();
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return wide;
}

// The clock the views draw "now" from, moved on every minute.
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// The Calendar: one header (title, range, back / Today / next, the view switch, Plan my week) over
// Week, Board, Month or Agenda. The views share the model (lib/calendarViews.mjs) and the writes
// here: moving and adding study time (with Undo or a clear error) and Find time.
// loading: what shows under the title until the data is in (the title itself never moves).
export default function CalendarViews({ deadlines: allDeadlines = [], blocks: allBlocks = [], needs = [], readiness = {}, readinessIn = true, setRawBlocks, reloadBlocks, tools, below, loading = null }) {
  const wide = useWide();
  const now = useNow();
  const router = useRouter();
  const [chosen, setChosen] = useState(() => (typeof window === 'undefined' ? null : savedView()));
  const view = pickView(chosen, wide);
  // Finished work shows struck through by default; turning "Show done" off hides it (the choice stays on this device).
  const [showDone, setShowDone] = useState(true);
  useEffect(() => { setShowDone(savedShowDone()); }, []);
  const chooseDone = on => { setShowDone(on); try { deviceSet('local', DONE_KEY, on ? '1' : '0'); } catch { /* private window */ } };
  const { deadlines, blocks } = visibleEntries(allDeadlines, allBlocks, showDone);
  const [anchor, setAnchor] = useState(() => new Date());
  const weekStart = startOfWeek(anchor);
  const doneThisWeek = allDeadlines.filter(entry => entry.done && addDays(weekStart, 7) > entry.at && entry.at >= weekStart).length;
  const [saving, setSaving] = useState(() => new Set());
  const [finding, setFinding] = useState(false);
  const [sheet, setSheet] = useState(null);

  // Month and Week turn into each other (lib/physics/month.mjs): the one that is left stays, out of reach, until the
  // other has opened. The week that opens is the picked day's.
  const root = useRef(null);
  const turn = useMover(() => new MonthWeek(() => root.current));
  const [leaving, setLeaving] = useState(null);
  const pickedDay = useRef(null);
  const [todays, setTodays] = useState(0); // Today was pressed: the month picks today again
  const choose = next => {
    if (next === view) return;
    if (next === 'week' && view === 'month' && pickedDay.current) setAnchor(pickedDay.current);
    pickedDay.current = null;
    setLeaving(!still() && [view, next].every(name => name === 'month' || name === 'week') ? view : null);
    setChosen(next);
    saveView(next);
  };
  useIsoLayoutEffect(() => {
    if (leaving) turn().go(view, dayKey(weekStart), () => setLeaving(null));
    else turn().stop();
  }, [view, leaving]);
  // Toasts go through the app's one host (lib/toasts.js). A refusal or error while a move's Undo is still up stacks
  // above that Undo and never takes it, so saying why one move stopped never takes back the chance to undo the last.
  // undo: { title, verb, run } names what it undoes ("Essay draft moved to Tue, 2–3 PM").
  const say = useCallback((text, { undo = null, error = false } = {}) => {
    if (undo) toasts.undo({ title: undo.title, verb: undo.verb, ms: UNDO_MS, onUndo: undo.run });
    else if (error) toasts.problem(text, { ms: 8000 });
    else toasts.say(text, { ms: UNDO_MS });
  }, []);

  const busy = (id, on) => setSaving(current => { const next = new Set(current); if (on) next.add(id); else next.delete(id); return next; });

  // Optimistic: the block moves at once; a failed save puts it back and says why.
  const move = useCallback(async (block, next, { quiet = false } = {}) => {
    const before = { start: block.start, end: block.end };
    const place = ({ start, end }) => setRawBlocks(list => list.map(row => (row.id === block.id ? { ...row, starts_at: start.toISOString(), ends_at: end.toISOString() } : row)));
    place(next);
    busy(block.id, true);
    const { block: saved, error } = await moveBlock(block.id, next.start, next.end);
    busy(block.id, false);
    if (error) {
      place(before);
      say(error, { error: true });
      return false;
    }
    setRawBlocks(list => list.map(row => (row.id === block.id ? { ...row, ...saved } : row)));
    if (!quiet) {
      const day = next.start.toLocaleDateString('en-US', { weekday: 'short' });
      say('', {
        undo: { title: block.title, verb: `moved to ${day}, ${span(next.start, next.end)}`, run: () => { focusBlock(block.id); return move({ ...block, ...next }, before, { quiet: true }).then(() => focusBlock(block.id)); } },
      });
    }
    return true;
  }, [say, setRawBlocks]);

  const add = useCallback(async (deadline, day) => {
    busy(deadline.id, true);
    const { block, error } = await addBlock(deadline.id, { day });
    busy(deadline.id, false);
    if (error) { say(error, { error: true }); return; }
    setRawBlocks(list => [...list, block]);
    const start = new Date(block.starts_at);
    say(`Study time for ${deadline.title}: ${start.toLocaleDateString('en-US', { weekday: 'short' })}, ${span(start, new Date(block.ends_at))}`);
  }, [say, setRawBlocks]);

  const find = useCallback(async items => {
    const keys = items.filter(item => !item.internal).map(item => item.id);
    if (!keys.length) return;
    setFinding(true);
    const { result, error } = await findTime(keys);
    setFinding(false);
    if (error) { say(error, { error: true }); return; }
    say(scheduleNotice(result, { where: 'to your calendar', covered: 'These already have study time.' }));
    reloadBlocks();
  }, [reloadBlocks, say]);

  // Start (study time), Review now (an exam): Learn on the review set when there is one, else the
  // assignment's plan (steps, rubric, the Tutor, Make a review set).
  const open = useCallback(entry => {
    const deadline = entry.kind === 'study' ? entry.deadline : entry;
    const ready = deadline && readiness[deadline.id];
    if ((entry.kind === 'study' ? entry.review : entry.exam) && ready?.guideId) { router.push(`/learn/${ready.guideId}`); return; }
    if (deadline?.internal && deadline.url) { router.push(deadline.url); return; }
    if (deadline) { setSheet(deadline.source); return; }
    router.push(WEEK_HREF);
  }, [readiness, router]);

  const step = view === 'month' ? null : 7;
  const go = direction => { setLeaving(null); pickedDay.current = null; setAnchor(current => {
    if (step) return addDays(current, direction * step);
    return new Date(current.getFullYear(), current.getMonth() + direction, 1);
  }); };
  const isNow = view === 'month' ? anchor.getMonth() === now.getMonth() && anchor.getFullYear() === now.getFullYear() : sameDay(weekStart, startOfWeek(now));
  const range = view === 'month' ? monthLabel(anchor) : weekRangeLabel(weekStart);

  const shared = { deadlines, blocks, doneThisWeek, needs, readiness, readinessIn, now, weekStart, saving, onOpen: open, onFind: find, finding };
  return (
    <div className="cal">
      <header className="cal-head">
        <div className="cal-head-main">
          <h1 className="c-title cal-title">Calendar</h1>
          {!loading && <p className="cal-range" aria-live="polite">{range}</p>}
          {!loading && <div className="cal-nav">
            <button type="button" className="c-icon-btn" onClick={() => go(-1)} aria-label={view === 'month' ? 'Previous month' : 'Previous week'}><ArrowLeft {...ICON} /></button>
            <button type="button" className="c-btn c-btn--quiet cal-today" onClick={() => { setLeaving(null); pickedDay.current = null; setAnchor(new Date()); setTodays(count => count + 1); }} aria-pressed={isNow}>Today</button>
            <button type="button" className="c-icon-btn" onClick={() => go(1)} aria-label={view === 'month' ? 'Next month' : 'Next week'}><ArrowRight {...ICON} /></button>
          </div>}
        </div>
        {!loading && <div className="cal-head-actions">
          <Toggle checked={showDone} onChange={chooseDone} label="Show done" />
          {wide && (
            <SegmentedControl kind="tabs" label="Calendar view" className="cal-switch">
              {VIEWS.map(name => (
                <button key={name} type="button" role="tab" aria-selected={view === name} aria-controls="cal-view" id={`cal-tab-${name}`} onClick={() => choose(name)}>{VIEW_LABELS[name]}</button>
              ))}
            </SegmentedControl>
          )}
          <Link href={WEEK_HREF} className="c-btn c-btn--primary cal-plan" data-agent-target="calendar.week"><CalendarCheck {...ICON} />Plan my week</Link>
        </div>}
      </header>

      {loading || <div id="cal-view" ref={root} role={wide ? 'tabpanel' : undefined} aria-labelledby={wide ? `cal-tab-${view}` : undefined} className={`cal-view cal-view--${view}`}>
        {[view, leaving].includes('week') && <div key="week" className={leaving === 'week' ? 'cal-leaving' : 'cal-layer'} inert={leaving === 'week'}><WeekView {...shared} onMove={move} onRefuse={text => say(text, { error: true })} /></div>}
        {view === 'board' && <BoardView {...shared} onAdd={add} />}
        {[view, leaving].includes('month') && <div key="month" className={leaving === 'month' ? 'cal-leaving' : 'cal-layer'} inert={leaving === 'month'}><MonthView {...shared} anchor={anchor} todays={todays} onPickMonth={setAnchor} onPickDay={day => { pickedDay.current = day; }} /></div>}
        {view === 'agenda' && <AgendaView {...shared} wide={wide} onJump={day => setAnchor(day)} />}
      </div>}

      {tools}
      {below}

      {sheet && <AssignmentSheet item={sheet} onClose={() => { setSheet(null); reloadBlocks(); }} />}

      <SharedStyles />
      <style jsx>{`
        .cal { display: grid; gap: 1rem; min-width: 0; }
        .cal-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1rem; }
        .cal-head-main { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.875rem; min-width: 0; }
        .cal-title { font-size: 2.25rem; line-height: 1.1; }
        .cal-range { margin: 0; color: var(--muted); font: 600 1.0625rem/1.3 var(--font-sans); font-variant-numeric: tabular-nums; white-space: nowrap; }
        .cal-nav { display: flex; align-items: center; gap: 0.125rem; }
        .cal-nav :global(.cal-today) { padding: 0 0.75rem; color: var(--ink); font-weight: 600; }
        .cal-nav :global(.c-icon-btn) { color: var(--ink); }
        .cal-head-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }
        .cal-head-actions :global(.cal-switch) { flex: 0 0 auto; }
        .cal-head-actions :global(.c-toggle) { white-space: nowrap; }
        .cal-head-actions :global(.cal-plan) { white-space: nowrap; }
        .cal-view { position: relative; min-width: 0; }
        .cal-layer { position: relative; min-width: 0; }
        .cal-leaving { position: absolute; inset: 0 0 auto; min-width: 0; pointer-events: none; }
        @media (max-width: 767px) {
          .cal-title { font-size: 1.75rem; }
          .cal-head { align-items: flex-start; }
          .cal-head-actions { width: 100%; }
          .cal-head-actions :global(.cal-plan) { flex: 1; justify-content: center; min-height: 2.75rem; }
          .cal-nav :global(.c-icon-btn) { width: 2.75rem; height: 2.75rem; }
        }
      `}</style>
    </div>
  );
}
