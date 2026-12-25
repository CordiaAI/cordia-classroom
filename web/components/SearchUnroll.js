import { useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

// A search that is one round button until it's wanted: pressed, the field unrolls from it and takes the focus. Escape
// or the × clears it and rolls it up; so does leaving it empty. Opened from the keyboard it is simply there.
// It holds the open field's room all the time, so nothing beside it moves.
export default function SearchUnroll({ value, onChange, label, placeholder = label }) {
  const [open, setOpen] = useState(Boolean(value));
  const [keyed, setKeyed] = useState(false);
  const root = useRef(null);
  const input = useRef(null);
  const button = useRef(null);

  function unroll(event) {
    setKeyed(event.detail === 0);
    setOpen(true);
    input.current.inert = false; // it can only take the focus once it isn't inert, and React turns that off a moment later
    input.current.focus({ preventScroll: true });
  }
  function roll(event) {
    setKeyed(event.type === 'keydown' || event.detail === 0);
    onChange('');
    setOpen(false);
    button.current.inert = false;
    button.current.focus({ preventScroll: true });
  }
  return (
    <div ref={root} className={'search-unroll' + (open ? ' is-open' : '') + (keyed ? ' is-keyed' : '')}
      onBlur={event => { if (open && !value && !root.current.contains(event.relatedTarget)) { setKeyed(false); setOpen(false); } }}>
      <div className="search-unroll-field">
        <input ref={input} className="c-input" type="search" inert={!open} value={value} placeholder={placeholder} aria-label={label}
          onChange={event => onChange(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); roll(event); } }} />
        <button type="button" className="search-unroll-close" inert={!open} onClick={roll} aria-label="Close search"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
      </div>
      <button ref={button} type="button" className="c-icon-btn search-unroll-button" inert={open} aria-expanded={open} aria-label={label} title={label} onClick={unroll} />
      <span className="search-unroll-icon" aria-hidden="true"><Search size={18} strokeWidth={1.75} /></span>
    </div>
  );
}
