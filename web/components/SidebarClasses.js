import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import ProgressRing from './ProgressRing';
import ClassIcon from './ClassIcon';
import { OPEN_KEY, nestFor, parseOpen, pruneOpen, serializeOpen, setOpen, toggleName } from '../lib/classNest.mjs';
import { onStudentReset, storeGet, studentSet } from '../lib/browserStore.mjs';

// The sidebar's Classes list (DESIGN-SPEC 3.2): every class the student has, each with its subject icon in the
// class's colour (the two letters when nothing matches: lib/classIcon.mjs) and a readiness ring when an exam is coming.
// A class that has chats gets a disclosure arrow that opens its up to five newest chats under it (V7); the open
// classes are remembered per account. Folded, the list is the same classes as round icon buttons: no arrow, no nest
// (styles/system.css). The list is part of the sidebar's own scroll area (Sidebar's .c-side-nav); it never scrolls itself.
export default function SidebarClasses({ classes, chats, current, readiness, tipFor }) {
  const [open, setOpenState] = useState(() => new Set());
  const loaded = useRef(false);
  useEffect(() => {
    setOpenState(parseOpen(storeGet('local', OPEN_KEY)));
    loaded.current = true;
    return onStudentReset(() => setOpenState(new Set()));
  }, []);

  const classKey = classes.map(item => item.id).join(',');
  const remember = useCallback(next => { if (loaded.current) studentSet('local', OPEN_KEY, serializeOpen(next)); }, []);
  const choose = useCallback((classId, value) => {
    setOpenState(current => {
      const next = setOpen(current, classId, value);
      if (next.size !== current.size || next.has(String(classId)) !== current.has(String(classId))) remember(next);
      return next;
    });
  }, [remember]);
  // A class that is deleted is forgotten (only once the classes are known).
  useEffect(() => {
    if (!classKey) return;
    setOpenState(current => {
      const next = pruneOpen(current, classKey.split(','));
      if (next !== current) remember(next);
      return next;
    });
  }, [classKey, remember]);

  return (
    <ul className="c-side-list">
      {classes.map(item => (
        <ClassRow key={item.id} item={item} nest={nestFor(chats, item.id)} open={open.has(String(item.id))} onOpen={value => choose(item.id, value)}
          ready={readiness[item.id]} current={current} tipFor={tipFor} />
      ))}
    </ul>
  );
}

function ClassRow({ item, nest, open, onOpen, ready, current, tipFor }) {
  const rowRef = useRef(null);
  const nested = nest.total > 0;
  const nestId = 'c-side-nest-' + item.id;
  const focusLink = () => rowRef.current?.querySelector('.c-side-class')?.focus({ preventScroll: true });

  // Tree keys on the row (Tab order is untouched): Right opens, and on an open class moves into its chats; Left closes, and from a chat goes back to the class.
  function onKeyDown(event) {
    if (!nested || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const inNest = Boolean(event.target.closest?.('.c-side-nest'));
    if (event.key === 'ArrowRight' && !inNest) {
      event.preventDefault();
      if (!open) onOpen(true);
      else rowRef.current?.querySelector('.c-side-nest a')?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowLeft' && (open || inNest)) {
      event.preventDefault();
      onOpen(false);
      if (inNest) focusLink();
    }
  }

  return (
    <li ref={rowRef} className={'c-side-class-row' + (nested ? ' has-nest' : '')} onKeyDown={onKeyDown}>
      <Link className="c-side-item c-side-class" href={`/folder/${item.id}`} data-agent-target={'sidebar.class:' + item.id} aria-current={current === 'class:' + item.id ? 'page' : undefined}
        aria-label={[item.code === item.name ? item.name : `${item.code}, ${item.name}`, ready && `${ready.percent}% ready for the next exam`].filter(Boolean).join(', ')}
        {...tipFor('class:' + item.id)}>
        <span className={'c-side-dot' + (item.icon ? ' has-icon' : '')} style={{ '--dot': `var(--cover-ink-${item.tone})`, '--dot-wash': `var(--cover-${item.tone})` }} aria-hidden="true">
          {item.icon && <ClassIcon name={item.icon} size={20} />}
          <span className="c-side-initials">{item.initials}</span>
        </span>
        <span className="c-side-label">{item.code}</span>
        {ready && (
          <span className="c-side-ready" aria-hidden="true">
            <span className="c-side-label">{ready.percent}%</span>
            <ProgressRing value={ready.percent / 100} size={16} stroke={2.25} label={false} title={`${ready.percent}% ready for the next exam`} />
          </span>
        )}
      </Link>
      {nested && (
        <button type="button" className="c-side-nest-btn" aria-expanded={open} aria-controls={nestId} aria-label={toggleName(open, item.code)}
          data-agent-target={'sidebar.class.toggle:' + item.id} onClick={() => onOpen(!open)}>
          <ChevronRight size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
      {nested && <Nest id={nestId} open={open} item={item} nest={nest} current={current} />}
    </li>
  );
}

// The nested chats. They slide open by animating the grid row from 0 to 1fr (instant with reduced motion); closed, they are
// inert, so Tab and the screen reader skip them. A list that arrives already open (a reload) slides in too.
function Nest({ id, open, item, nest, current }) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const shown = open && settled;
  return (
    <div id={id} className={'c-side-nest' + (shown ? ' is-open' : '')} inert={!shown || undefined}>
      <div className="c-side-nest-clip">
        <ul className="c-side-nest-list" aria-label={`Chats in ${item.code}`}>
          {nest.rows.map(chat => (
            <li key={chat.key}>
              <Link className="c-side-item c-side-nested" href={chat.href} data-agent-target={'sidebar.class.chat:' + chat.id} aria-current={current === chat.key ? 'page' : undefined}>
                <span className="c-side-label">{chat.title}</span>
              </Link>
            </li>
          ))}
          {nest.more && (
            <li>
              <Link className="c-side-item c-side-nested c-side-nested-all" href={`/folder/${item.id}?tab=chats`}>
                <span className="c-side-label">See all {nest.total}</span>
              </Link>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
