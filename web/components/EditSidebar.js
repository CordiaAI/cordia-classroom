import { useEffect, useRef, useState } from 'react';
import { GripVertical, X } from 'lucide-react';
import BodyPortal from './BodyPortal';
import Toggle from './Toggle';
import { NAV_ICONS } from './navIcons';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import { EDIT_SIDEBAR_EVENT, navLayout, withMoved, withShown } from '../lib/navItems.mjs';
import { WIDE_QUERY } from '../lib/newShell.mjs';
import { Reorder } from '../lib/physics/reorder.mjs';
import useMover, { useIsoLayoutEffect } from '../lib/physics/useMover';
import { updateProgress, useProgress } from '../lib/progress';
import { useWhatsNew } from '../lib/whatsNew';

const DISCOVER = process.env.NEXT_PUBLIC_DISCOVER === '1';
const EXIT_MS = 150; // system.css es-out
const save = change => updateProgress(current => ({ nav: change(current.nav) }));

// "Edit sidebar…" (the sidebar's More menu, Search, a phone's menu: lib/navItems.mjs openEditSidebar). Mounted once by
// components/Layout.js, so it opens at every width.
export default function EditSidebarHost() {
  const [phase, setPhase] = useState('closed'); // open | leaving | closed
  useEffect(() => {
    const show = () => setPhase('open');
    window.addEventListener(EDIT_SIDEBAR_EVENT, show);
    return () => window.removeEventListener(EDIT_SIDEBAR_EVENT, show);
  }, []);
  useEffect(() => {
    if (phase !== 'leaving') return undefined;
    const timer = setTimeout(() => setPhase('closed'), EXIT_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return phase === 'closed' ? null : <Panel leaving={phase === 'leaving'} onClose={() => setPhase('leaving')} />;
}

// Every item with a switch, in the student's order. A change shows in the sidebar at once and is saved to the account,
// the way Make it yours saves its look; what is switched off is in More. An item moves by dragging its handle, or with
// the arrow keys on it.
function Panel({ leaving, onClose }) {
  const progress = useProgress();
  const whatsNew = useWhatsNew();
  const { all, shown } = navLayout(progress.nav, { discover: DISCOVER, nursing: Boolean(whatsNew.user?.nursing), phone: !window.matchMedia(WIDE_QUERY).matches });
  const keys = all.map(item => item.key);
  const dialogRef = useRef(null);
  const listRef = useRef(null);
  useDialogFocus(dialogRef, onClose, !leaving);

  const [said, setSaid] = useState('');
  function move(key, to) {
    const place = Math.max(0, Math.min(keys.length - 1, to));
    save(nav => withMoved(nav, key, place, keys));
    setSaid(`${all.find(item => item.key === key).label}, ${place + 1} of ${keys.length}`);
  }

  function reset() {
    dialogRef.current.querySelector('#es-title').focus(); // the button turns off, which would drop the focus
    save(() => null);
    setSaid('Sidebar reset');
  }

  const rowOf = key => listRef.current?.querySelector(`[data-key="${key}"]`);
  // Arrow keys move the item; its handle keeps the focus wherever the row lands.
  const refocus = useRef('');
  useEffect(() => {
    if (!refocus.current) return;
    const row = rowOf(refocus.current);
    row?.querySelector('.es-grip').focus();
    row?.scrollIntoView({ block: 'nearest' }); // the handle had the focus already, so focus() alone doesn't scroll
    refocus.current = '';
  });
  function onGripKey(event, key) {
    const index = keys.indexOf(key);
    const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: keys.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (to < 0 || to >= keys.length || to === index) return;
    refocus.current = key;
    move(key, to);
  }

  // While a handle is held, its row follows the pointer and the rows it passes step aside; past the list's end the pane
  // gives (lib/physics/reorder.mjs). The order is saved on release: nothing moves in the page until then, so the handle
  // keeps the pointer.
  const [held, setHeld] = useState('');
  const pointer = useRef(0);
  const motion = useMover(() => new Reorder({ list: listRef.current, pane: dialogRef.current }));
  function onGripDown(event, key) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = event.clientY;
    motion().start(event.currentTarget.closest('li'), event.clientY);
    setHeld(key);
  }
  function onGripMove(event) {
    if (!held) return;
    pointer.current = event.clientY;
    motion().move(event.clientY);
  }
  function onGripUp(keep) {
    if (!held) return;
    const to = motion().drop(keep);
    if (to !== keys.indexOf(held)) move(held, to);
    setHeld('');
  }
  useIsoLayoutEffect(() => { if (!held) motion().settle(); }, [held, motion]); // the new order is on the page by now
  // Held near the top or bottom of a list that scrolls, it keeps scrolling, whether or not the pointer moves.
  useEffect(() => {
    if (!held) return undefined;
    let frame = requestAnimationFrame(function tick() {
      const list = listRef.current;
      const box = list.getBoundingClientRect();
      const before = list.scrollTop;
      if (pointer.current > box.bottom - 24) list.scrollTop += 6;
      else if (pointer.current < box.top + 24) list.scrollTop -= 6;
      if (list.scrollTop !== before) motion().move(pointer.current);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [held, motion]);

  return (
    <BodyPortal>
      <div className={'c-scrim es-scrim' + (leaving ? ' is-leaving' : '')} inert={leaving ? true : undefined} onClick={event => { if (event.target === event.currentTarget && isTopDialog(dialogRef.current)) onClose(); }}>
        <section ref={dialogRef} tabIndex={-1} className="c-sheet es-panel" role="dialog" aria-modal="true" aria-labelledby="es-title" aria-describedby="es-note">
          <header className="es-head">
            <h2 id="es-title" className="c-title" tabIndex={-1} data-dialog-start>Edit sidebar</h2>
            <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>
          <p id="es-note" className="c-meta es-note">What you switch off stays in More.</p>
          <ul ref={listRef} className="es-list">
            {all.map(item => {
              const Icon = NAV_ICONS[item.icon];
              return (
                <li key={item.key} data-key={item.key} className="es-row">
                  <button type="button" className="es-grip" aria-label={`Move ${item.label}`} aria-describedby="es-how" onKeyDown={event => onGripKey(event, item.key)}
                    onPointerDown={event => onGripDown(event, item.key)} onPointerMove={onGripMove} onPointerUp={() => onGripUp(true)} onPointerCancel={() => onGripUp(false)}>
                    <GripVertical size={18} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  <Toggle label={<span className="es-label"><Icon size={20} strokeWidth={1.75} aria-hidden="true" />{item.label}</span>}
                    checked={shown.includes(item)} onChange={on => save(nav => withShown(nav, item.key, on))} />
                </li>
              );
            })}
          </ul>
          <p id="es-how" hidden>Drag, or press the up and down arrow keys.</p>
          <p className="sr-only" role="status">{said}</p>
          <footer className="es-foot">
            <button type="button" className="c-btn c-btn--secondary" disabled={!progress.nav} onClick={reset}>Reset</button>
          </footer>
        </section>
      </div>
    </BodyPortal>
  );
}
