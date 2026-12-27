import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { track } from '../lib/physics/engine.mjs';
import { Unroll } from '../lib/physics/unroll.mjs';
import useMover from '../lib/physics/useMover';

const SECOND_TAP_MS = 300; // the × ends up under the finger that opened the field; the same double tap can't close it

// A search that is one round button until it's wanted: pressed, it rolls to the left and lays the field out behind it
// (lib/physics/unroll.mjs), and the field takes the focus. Escape or the × clears it and rolls it up; so does leaving
// it empty. Opened from the keyboard it is simply there. It holds the open field's room all the time, so nothing beside
// it moves.
export default function SearchUnroll({ value, onChange, label, placeholder = label }) {
  const [open, setOpen] = useState(Boolean(value));
  const root = useRef(null);
  const input = useRef(null);
  const button = useRef(null);
  const openedAt = useRef(0);
  const motion = useMover(() => {
    const find = name => root.current.querySelector(`.search-unroll-${name}`);
    return new Unroll({ root: root.current, paper: find('paper'), words: find('words'), button: find('button'), glyph: find('icon'), close: find('close') }, open);
  });
  useEffect(() => track(button.current, { onDown: () => motion().press(), onUp: () => motion().let() }), [motion]);

  function unroll(event) {
    openedAt.current = performance.now();
    if (event.detail) motion().toggle(true); else { motion().stop(); motion().open = true; motion().rest(); }
    setOpen(true);
    input.current.inert = false; // it can only take the focus once it isn't inert, and React turns that off a moment later
    input.current.focus({ preventScroll: true });
  }
  function roll(event) {
    if (event.detail && performance.now() - openedAt.current < SECOND_TAP_MS) return;
    onChange('');
    if (event.detail) motion().toggle(false); else shut();
    setOpen(false);
    button.current.inert = false;
    button.current.focus({ preventScroll: true });
  }
  function shut() { motion().stop(); motion().open = false; motion().rest(); }
  return (
    <div ref={root} className={'search-unroll' + (open ? ' is-open' : '') + (value ? ' has-words' : '')}
      onBlur={event => { if (open && !value && !root.current.contains(event.relatedTarget)) { motion().toggle(false); setOpen(false); } }}>
      <span className="c-input search-unroll-paper" aria-hidden="true" />
      <span className="search-unroll-words" aria-hidden="true">{[...placeholder].map((letter, index) => <i key={index}>{letter === ' ' ? '\u00a0' : letter}</i>)}</span>
      <input ref={input} className="c-input search-unroll-input" type="search" inert={!open} value={value} placeholder={placeholder} aria-label={label}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); roll(event); } }} />
      <button type="button" className="search-unroll-close" inert={!open} onClick={roll} aria-label="Close search"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
      <button ref={button} type="button" className="c-icon-btn search-unroll-button" inert={open} aria-expanded={open} aria-label={label} title={label} onClick={unroll} />
      <span className="search-unroll-icon" aria-hidden="true"><Search size={18} strokeWidth={1.75} /></span>
    </div>
  );
}
