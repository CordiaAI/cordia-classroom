import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { ArrowLeft, CalendarCheck, GraduationCap, Layers, ListChecks, Maximize2, NotebookText, PencilLine, X } from 'lucide-react';
import { LoadingArea } from './CordiaLoader';
import { PANE_MOTION, PANE_TOOLS, SPLIT, cardTitle, minPane, paneHref, paneKey, paneLine, paneWidthForDrag, paneWidthForKey, progressSegments } from '../lib/toolPane.mjs';
import { ToolPaneContext, setPaneRoot } from '../lib/toolPaneContext';

// The tool pane (DESIGN-SPEC 4.3 and 6.3): the real study tool beside the chat, as its own pane of glass.
// The tools are their own pages' components (pages/learn/[guideId].js and the rest), loaded when first
// opened; lib/toolPaneContext.js tells them they are in the pane. pages/home.js holds which pane is open.

const ICONS = { GraduationCap, Layers, ListChecks, PencilLine, NotebookText, CalendarCheck };
export const PANE_ID = 'tool-pane';

const loading = label => function PaneLoading() { return <LoadingArea label={label} />; };
const TOOLS = {
  learn: dynamic(() => import('../pages/learn/[guideId]'), { ssr: false, loading: loading('Getting Learn ready') }),
  flashcards: dynamic(() => import('../pages/flashcards/study'), { ssr: false, loading: loading('Loading cards') }),
  quiz: dynamic(() => import('../pages/quiz/[guideId]'), { ssr: false, loading: loading('Loading quiz') }),
  practice: dynamic(() => import('./PracticeWorkspace'), { ssr: false, loading: loading('Loading practice') }),
  outline: dynamic(() => import('../pages/guide/[id]'), { ssr: false, loading: loading('Loading the outline') }),
  week: dynamic(() => import('../pages/week'), { ssr: false, loading: loading('Loading your week') }),
};

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function ToolIcon({ tool, size = 20 }) {
  const Icon = ICONS[PANE_TOOLS[tool]?.icon] || NotebookText;
  return <Icon size={size} strokeWidth={1.75} aria-hidden="true" />;
}

// The counts on a tool card, where the guide list the Tutor already has knows them: a practice set is
// always 10 problems, and Flashcards has the guide's card count. Learn and Quiz count ideas from the guide's
// text, which the list doesn't carry, so their cards show no count rather than a guess.
function cardCounts(pane, guide) {
  if (pane.tool === 'practice') return '10 problems';
  const cards = Number(guide?.flashcard_count) || 0;
  if (pane.tool === 'flashcards' && cards) return `${cards} ${cards === 1 ? 'card' : 'cards'}`;
  return '';
}

// A Tutor reply's tool card (DESIGN-SPEC 4.3): "<Tool> · <set>", its counts and "open beside this chat",
// with an olive ring while its pane is open. It opens the pane, or moves focus to it when it is open. It is the
// student's own control: it carries no data-agent-target, so Cordia's cursor can never click it (round 5).
export function ToolCard({ pane, open, guide, onOpen }) {
  const meta = [cardCounts(pane, guide), open ? 'open beside this chat' : 'opens beside this chat'].filter(Boolean).join(' · ');
  return (
    <button type="button" className={'tool-card' + (open ? ' is-open' : '')} data-pane-card={paneKey(pane)}
      aria-expanded={open} aria-controls={open ? PANE_ID : undefined} onClick={event => onOpen(pane, event.currentTarget)}>
      <span className="tool-card-tile"><ToolIcon tool={pane.tool} /></span>
      <span className="tool-card-text">
        <span className="tool-card-title c-truncate">{cardTitle(pane, guide)}</span>
        <span className="tool-card-meta">{meta.charAt(0).toUpperCase() + meta.slice(1)}</span>
      </span>
    </button>
  );
}

// A rail tool opened with no set: the guides to open it on, the chat's class first (or only).
function PanePicker({ tool, guides, classId, className, onPick }) {
  const inClass = classId ? guides.filter(guide => String(guide.folder_id || '') === String(classId)) : guides;
  const list = (inClass.length ? inClass : guides).slice(0, 60);
  const label = PANE_TOOLS[tool]?.label || 'this tool';
  return (
    <div className="tool-pane-picker">
      <p className="tool-pane-picker-line">
        {list.length ? `Pick a guide to open ${label} on.` : 'No guides yet. Make one with Make guide in the rail, then open it here.'}
        {classId && !inClass.length && list.length ? ` Nothing is in ${className || 'this class'} yet, so here are all your guides.` : ''}
      </p>
      {list.length > 0 && (
        <ul className="tool-pane-picker-list">
          {list.map(guide => (
            <li key={guide.id}>
              <button type="button" className="tool-pane-picker-row" onClick={() => onPick(guide)}>
                <span className="c-truncate">{guide.title || 'Untitled guide'}</span>
                {Number(guide.flashcard_count) > 0 && <span className="tool-pane-picker-meta">{guide.flashcard_count} {Number(guide.flashcard_count) === 1 ? 'card' : 'cards'}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The pane and the divider before it. `pane` is null when it is closed; the last one stays on screen while
// it leaves (180ms), and reopening mid-way reverses from where it is (DESIGN-SPEC 6.3).
// mode: 'split' (beside the chat, the divider resizes it) or 'over' (over the chat, with a back button).
// folded: the sidebar is folded to its icons, so the pane's least is 504px (lib/toolPane.mjs minPane).
// fromWidth: the room the sidebar gave by folding for this pane. The slot starts (and ends) at that width
// instead of 0, so the chat keeps its width as the sidebar folds and narrows once as the pane comes in; on
// closing it widens once, and the sidebar opens again as the slot goes, with the chat where it was.
export default function ToolPaneSlot({ pane, mode, width, available, folded = false, fromWidth = 0, classes, guides, onClose, onClosed, onChange, onResize }) {
  const [shown, setShown] = useState(pane);
  const [phase, setPhase] = useState('closed'); // closed | enter | open | exit
  // The tool's progress, kept with the pane it belongs to, so a new tool or set starts with none.
  const [progressFor, setProgressFor] = useState({ key: '', value: null });
  const [dragging, setDragging] = useState(false);
  const slotRef = useRef(null);
  const paneRef = useRef(null);
  const headingRef = useRef(null);
  const timer = useRef(0);
  const frame = useRef(0);
  const instantFrame = useRef(0);
  const closedRef = useRef(onClosed);
  closedRef.current = onClosed;
  // What the tool inside does as "Open full screen" is clicked (Practice hands its place to the page).
  const fullScreenRef = useRef(null);

  // The pane is gone once its move has finished: in the split, the slot's width (so the chat is at its width
  // when the sidebar opens again, pages/home.js); over the chat, the pane's fade. The timer is a backstop.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const stopExit = useRef(() => {});
  useLayoutEffect(() => {
    window.clearTimeout(timer.current);
    window.cancelAnimationFrame(frame.current);
    stopExit.current();
    if (pane) {
      setShown(pane);
      if (reducedMotion()) { setPhase('open'); return; }
      // From closed it starts 16px right and clear, then settles; mid-exit it simply turns back.
      setPhase(current => (current === 'closed' ? 'enter' : 'open'));
      frame.current = window.requestAnimationFrame(() => { frame.current = window.requestAnimationFrame(() => setPhase('open')); });
      return;
    }
    if (!shown) return;
    const done = () => { setShown(null); setPhase('closed'); closedRef.current?.(); };
    if (reducedMotion()) { done(); return; }
    setPhase('exit');
    const slot = slotRef.current;
    const ended = event => {
      const last = modeRef.current === 'split' ? event.target === slot && event.propertyName === 'width' : event.target === paneRef.current && event.propertyName === 'opacity';
      if (last) finish();
    };
    const finish = () => { stopExit.current(); done(); };
    slot?.addEventListener('transitionend', ended);
    stopExit.current = () => { slot?.removeEventListener('transitionend', ended); window.clearTimeout(timer.current); stopExit.current = () => {}; };
    timer.current = window.setTimeout(finish, PANE_MOTION.exitMs + 120);
  }, [pane]);
  useEffect(() => () => { stopExit.current(); window.clearTimeout(timer.current); window.cancelAnimationFrame(frame.current); window.cancelAnimationFrame(instantFrame.current); }, []);

  // Focus moves to the pane's heading when it opens, and when it changes to another tool or set.
  const key = paneKey(shown);
  const opened = Boolean(pane) && paneKey(pane) === key;
  useEffect(() => {
    if (opened) headingRef.current?.focus({ preventScroll: true });
  }, [key, opened]);
  const progress = progressFor.key === key ? progressFor.value : null;

  // Keyboard shortcuts of the tool inside answer only to keys pressed in the pane (lib/toolPaneContext.js).
  useEffect(() => {
    if (!shown) return undefined;
    setPaneRoot(paneRef.current);
    return () => setPaneRoot(null);
  }, [Boolean(shown)]);

  const close = useCallback(() => onClose(), [onClose]);
  const context = useMemo(() => (shown ? {
    tool: shown.tool, guideId: shown.guideId || '', query: shown.query || {}, title: shown.title || '',
    close,
    open: next => onChange({ ...shown, query: {}, ...next, guideId: next.guideId ?? shown.guideId, title: next.title ?? shown.title }),
    setQuery: query => onChange({ ...shown, query: query || {} }),
    setProgress: value => setProgressFor({ key: paneKey(shown), value }),
    onFullScreen: handler => { fullScreenRef.current = handler || null; },
  } : null), [shown, close, onChange]);

  if (!shown) return null;
  const tool = PANE_TOOLS[shown.tool];
  const Tool = TOOLS[shown.tool];
  const guide = shown.guideId ? guides.find(item => String(item.id) === String(shown.guideId)) : null;
  const classId = shown.classId || guide?.folder_id || '';
  const klass = classId ? classes.find(item => String(item.id) === String(classId)) : null;
  const title = shown.title || guide?.title || '';
  const line = paneLine({ ...shown, title }, klass?.code || '');
  const segments = progressSegments(progress);
  const href = paneHref(shown);
  const needsGuide = tool.guide && !shown.guideId;

  function onKeyDown(event) {
    // Escape in the pane or on its divider closes it, unless something inside (a menu, a dialog, a picker,
    // a field being renamed) takes it first.
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (event.target.closest?.('[role="dialog"], [role="menu"], [role="listbox"], [aria-expanded="true"], input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
    close();
  }

  // The divider: drag it, or focus it and use the arrows (Shift for bigger steps), Home and End.
  function onDividerKey(event) {
    const next = paneWidthForKey(event.key, { width, available, shift: event.shiftKey, folded });
    if (next === null) return;
    event.preventDefault();
    // A key's change shows on the next frame, with no transition (DESIGN-SPEC 6.1).
    const slot = slotRef.current;
    if (slot) {
      slot.dataset.instant = '';
      window.cancelAnimationFrame(instantFrame.current);
      instantFrame.current = window.requestAnimationFrame(() => { instantFrame.current = window.requestAnimationFrame(() => { delete slot.dataset.instant; }); });
    }
    onResize(next);
  }
  function onDividerDown(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    let last = width;
    setDragging(true);
    // While dragging only the pane's width variable changes; the new width is kept when it is let go.
    const move = moveEvent => {
      last = paneWidthForDrag(startWidth + startX - moveEvent.clientX, { available, folded });
      slotRef.current?.style.setProperty('--pane-w', `${last}px`);
    };
    const up = () => {
      setDragging(false);
      onResize(last);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  const chatShare = Math.round(((available - SPLIT.gap - width) / Math.max(1, available - SPLIT.gap)) * 100);
  return (
    <div ref={slotRef} className={`tool-pane-slot is-${mode}`} data-phase={phase} data-dragging={dragging || undefined} style={{ '--pane-w': `${width}px`, '--pane-from': `${fromWidth}px` }} onKeyDown={onKeyDown}>
      {mode === 'split' && (
        <div className="tool-pane-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-controls={PANE_ID}
          aria-label="Resize the tool pane" aria-valuemin={SPLIT.minChat} aria-valuemax={Math.max(SPLIT.minChat, available - SPLIT.gap - minPane(folded))}
          aria-valuenow={Math.round(available - SPLIT.gap - width)} aria-valuetext={`Chat ${chatShare}% of the space, ${tool.label} ${100 - chatShare}%`}
          onKeyDown={onDividerKey} onPointerDown={onDividerDown} />
      )}
      <section ref={paneRef} id={PANE_ID} className="tool-pane c-glass" aria-labelledby="tool-pane-title" inert={phase === 'exit' || undefined}>
        <header className="tool-pane-head">
          {mode === 'over' && (
            <button type="button" className="c-icon-btn tool-pane-btn" onClick={close} aria-label="Back to the chat">
              <ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          <span className="tool-pane-tile"><ToolIcon tool={shown.tool} /></span>
          <div className="tool-pane-names">
            <h2 id="tool-pane-title" ref={headingRef} tabIndex={-1} className="tool-pane-title">{tool.label}</h2>
            {line && <span className="tool-pane-line c-truncate">{line}</span>}
          </div>
          {progress?.label && <span className="tool-pane-progress" aria-live="polite">{progress.label}</span>}
          {href && !needsGuide && (
            <Link href={href} className="c-icon-btn tool-pane-btn" aria-label="Open full screen" title="Open full screen" onClick={() => fullScreenRef.current?.()}>
              <Maximize2 size={20} strokeWidth={1.75} aria-hidden="true" />
            </Link>
          )}
          {mode === 'split' && (
            <button type="button" className="c-icon-btn tool-pane-btn" onClick={close} aria-label={`Close ${tool.label}`}>
              <X size={20} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </header>
        {segments && (
          <div className="tool-pane-bar" aria-hidden="true">
            {segments.map((segment, index) => <span key={index} className={`is-${segment}`} />)}
          </div>
        )}
        <div className="tool-pane-body">
          {needsGuide ? (
            <PanePicker tool={shown.tool} guides={guides} classId={classId} className={klass?.code}
              onPick={picked => onChange({ ...shown, guideId: String(picked.id), title: picked.title || '', classId: picked.folder_id ? String(picked.folder_id) : '' })} />
          ) : (
            <ToolPaneContext.Provider value={context}>
              <Tool key={key} />
            </ToolPaneContext.Provider>
          )}
        </div>
      </section>
    </div>
  );
}
