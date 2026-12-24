import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import ProgressRing from './ProgressRing';
import { COVER_ICON_COMPONENTS } from './CoverArt';
import { OPEN_KEY, nestFor, parseOpen, pruneOpen, serializeOpen, setOpen, toggleName } from '../lib/classNest.mjs';
import { onStudentReset, storeGet, studentSet } from '../lib/browserStore.mjs';

// The sidebar's Classes list: every class, each with its cover icon in the class's colour (two letters when it has
// none) and a readiness ring when an exam is coming. A class that has chats gets an arrow that opens its up to five
// newest chats under it, then See all (its page's Chats tab). Which classes are open is remembered per account.
// Folded, the list is the same classes as round icon buttons, with no arrow and no chats (styles/system.css).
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
  const Icon = COVER_ICON_COMPONENTS[item.icon];
  const nested = nest.total > 0;
  const nestId = 'c-side-nest-' + item.id;
  // Opened or closed with a key, the chats are simply there: no slide (styles/system.css).
  const choose = (value, byKey) => {
    rowRef.current?.classList.toggle('is-keyed', byKey);
    onOpen(value);
  };
  const focusLink = () => rowRef.current?.querySelector('.c-side-class')?.focus({ preventScroll: true });

  // Tree keys on the row (Tab order is untouched): Right opens, and on an open class moves into its chats; Left
  // closes, and from a chat goes back to the class.
  function onKeyDown(event) {
    if (!nested || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const inNest = Boolean(event.target.closest?.('.c-side-nest'));
    if (event.key === 'ArrowRight' && !inNest) {
      event.preventDefault();
      if (!open) choose(true, true);
      else rowRef.current?.querySelector('.c-side-nest a')?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowLeft' && (open || inNest)) {
      event.preventDefault();
      choose(false, true);
      if (inNest) focusLink();
    }
  }

  return (
    <li ref={rowRef} className={'c-side-class-row' + (nested ? ' has-nest' : '')} onKeyDown={onKeyDown}>
      <Link className="c-side-item c-side-class" href={`/folder/${item.id}`} data-agent-target={'sidebar.class:' + item.id} aria-current={current === 'class:' + item.id ? 'page' : undefined}
        aria-label={[item.code === item.name ? item.name : `${item.code}, ${item.name}`, ready && `${ready.percent}% ready for the next exam`].filter(Boolean).join(', ')}
        {...tipFor('class:' + item.id)}>
        <span className="c-side-dot" style={{ '--dot': `var(--cover-ink-${item.tone})`, '--dot-wash': `var(--cover-${item.tone})` }} aria-hidden="true">
          <span className="c-side-initials">{Icon ? <Icon size={20} strokeWidth={1.75} aria-hidden="true" /> : item.initials}</span>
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
          data-agent-target={'sidebar.class.toggle:' + item.id} onClick={event => choose(!open, event.detail === 0)}>
          <ChevronRight size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
      {nested && <Nest id={nestId} open={open} item={item} nest={nest} current={current} />}
    </li>
  );
}

// The nested chats. They slide open (the grid row goes from 0 to 1fr; instant with reduced motion). Closed, they are
// inert, so Tab and the screen reader skip them. A list that arrives already open (a reload) is simply there.
function Nest({ id, open, item, nest, current }) {
  return (
    <div id={id} className={'c-side-nest' + (open ? ' is-open' : '')} inert={!open || undefined}>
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
              <Link className="c-side-item c-side-nested c-side-nested-all" href={`/folder/${item.id}?tab=chats`} aria-label={`See all chats in ${item.code}`}>
                <span className="c-side-label">See all</span>
              </Link>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
