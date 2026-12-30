import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import BodyPortal from './BodyPortal';
import useMenuMorph from '../lib/physics/useMenuMorph';

// The list floats at the end of <body>, pinned to the trigger. Inline, it was clipped by the
// Tutor header, which scrolls inside the pane, so classes past the first few were unreachable.
function placeList(trigger) {
  const rect = trigger.getBoundingClientRect();
  const gap = 6, edge = 12, height = window.innerHeight;
  const below = height - rect.bottom - gap - edge;
  const above = rect.top - gap - edge;
  const place = { left: rect.left, width: rect.width };
  if (below >= 240 || below >= above) return { ...place, top: rect.bottom + gap, maxHeight: Math.min(360, below) };
  return { ...place, bottom: height - rect.top + gap, maxHeight: Math.min(360, above) };
}

export default function TutorSelect({ label, value, options, onChange, disabled = false }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const listRef = useRef(null);
  const [place, setPlace] = useState(null);
  const listId = useId();
  const placed = Boolean(place);
  const [instant, setInstant] = useState(false); // opened or closed by a key
  const [phase, settle] = useMenuMorph({ open: open && !disabled, placed, instant, menuRef: listRef, buttonRef: triggerRef });
  const selected = options.find(option => option.value === value);
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => triggerRef.current && setPlace(placeList(triggerRef.current));
    update();
    // Scrolling the pane behind the list moves the trigger; the list follows it.
    const onScroll = event => { if (!listRef.current?.contains(event.target)) { settle(); update(); } };
    const onResize = () => { settle(); update(); };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => { window.removeEventListener('resize', onResize); window.removeEventListener('scroll', onScroll, true); };
  }, [open, settle]);
  useEffect(() => { if (phase === 'closed') setPlace(null); }, [phase]);
  useEffect(() => {
    if (!open || !placed) return;
    const root = listRef.current;
    const preferred = root.querySelector('[role="option"][aria-selected="true"]:not(:disabled)');
    (preferred || root.querySelector('[role="option"]:not(:disabled)'))?.focus({ preventScroll: true });
    const dismiss = event => { if (!root.contains(event.target) && !rootRef.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open, placed]);
  function close(byKey) { setInstant(byKey); setOpen(false); triggerRef.current?.focus(); }
  function navigate(event) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key === 'Tab') { close(true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...listRef.current.querySelectorAll('[role="option"]:not(:disabled)')];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  return (
    <div className="tutor-select" ref={rootRef}>
      <button ref={triggerRef} className="tutor-select-trigger c-picker" type="button" aria-label={selected?.label ? `${selected.label}, ${label}` : label} aria-haspopup="listbox" aria-expanded={open && !disabled} aria-controls={listId} disabled={disabled} onClick={event => { setInstant(event.detail === 0); setOpen(!open); }} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setInstant(true); setOpen(true); } }}>
        <span>{selected?.label || label}</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {phase !== 'closed' && place && <BodyPortal><div ref={listRef} id={listId} className="tutor-select-options c-picker-list is-floating" role="listbox" aria-label={label} inert={phase === 'closing' || undefined} onKeyDown={navigate} style={place}>
        {options.map((option, index) => <button type="button" className="tutor-select-option" role="option" key={option.value} aria-selected={option.value === value} disabled={option.disabled} style={{ '--option-delay': `${Math.min(index, 24) * 35}ms` }} onClick={event => { onChange(option.value); close(event.detail === 0); }}>
          {option.group && <small>{option.group}</small>}<span>{option.label}</span>{option.value === value && <Check className="c-picker-check" size={16} strokeWidth={1.75} aria-hidden="true" />}
        </button>)}
      </div></BodyPortal>}
    </div>
  );
}
