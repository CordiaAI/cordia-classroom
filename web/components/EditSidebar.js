import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GripVertical, X } from 'lucide-react';
import BodyPortal from './BodyPortal';
import Toggle from './Toggle';
import { NAV_ICONS } from './navIcons';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import { EDIT_SIDEBAR_EVENT, navLayout, withMoved, withShown } from '../lib/navItems.mjs';
import { createTilt } from '../lib/dragTilt';
import { WIDE_QUERY } from '../lib/newShell.mjs';
import { prefersReducedMotion } from '../lib/motion';
import { rubberBand } from '../lib/motionMath.mjs';
import { updateProgress, useProgress } from '../lib/progress';
import { useWhatsNew } from '../lib/whatsNew';

const DISCOVER = process.env.NEXT_PUBLIC_DISCOVER === '1';
const EXIT_MS = 150; // system.css es-out
const SETTLE = { duration: 160, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }; // a dropped row, into its place (--ease)
const TILT_MOST = 2.5; // degrees: the rows are wide, so a little goes a long way
const PULL_MOST = 14; // px the list gives when a row is pulled past its first or last place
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

  // While a handle is held, its row follows the pointer, leaning with its speed (lib/dragTilt.js), and the rows it passes step aside; the order is saved on
  // release. Nothing moves in the page until then, so the handle keeps the pointer.
  const [drag, setDrag] = useState(null); // { key, from, to, y, row, pull }
  const tilt = useRef(null);
  useEffect(() => () => tilt.current?.stop(), []);
  function onGripDown(event, key) {
    if (event.button !== 0) return;
    const row = event.currentTarget.closest('li').getBoundingClientRect().height;
    event.currentTarget.setPointerCapture(event.pointerId);
    const from = keys.indexOf(key);
    pointer.current = event.clientY;
    tilt.current?.stop();
    const held = event.currentTarget.closest('li');
    tilt.current = createTilt(degrees => held.style.setProperty('--tilt', `${-degrees}deg`), TILT_MOST);
    setDrag({ key, from, to: from, y: 0, pull: 0, row, start: event.clientY, scroll: listRef.current.scrollTop });
  }
  const pointer = useRef(0);
  function onGripMove(event) {
    pointer.current = event.clientY;
    if (!drag) return;
    tilt.current?.moved(event.clientY);
    follow();
  }
  const follow = () => setDrag(held => {
    if (!held) return held;
    const travel = pointer.current - held.start + listRef.current.scrollTop - held.scroll;
    const y = Math.max(-held.from * held.row, Math.min((keys.length - 1 - held.from) * held.row, travel));
    const pull = prefersReducedMotion() ? 0 : rubberBand(travel - y, PULL_MOST);
    return { ...held, y, pull, to: held.from + Math.round(y / held.row) };
  });
  // Held near the top or bottom of a list that scrolls, it keeps scrolling, whether or not the pointer moves.
  const dragging = Boolean(drag);
  useEffect(() => {
    if (!dragging) return undefined;
    let frame = requestAnimationFrame(function tick() {
      const list = listRef.current;
      const box = list.getBoundingClientRect();
      const before = list.scrollTop;
      if (pointer.current > box.bottom - 24) list.scrollTop += 6;
      else if (pointer.current < box.top + 24) list.scrollTop -= 6;
      if (list.scrollTop !== before) follow();
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragging]); // eslint-disable-line react-hooks/exhaustive-deps
  function onGripUp() {
    if (!drag) return;
    tilt.current?.drop();
    if (drag.to !== drag.from) move(drag.key, drag.to);
    dropped.current = { key: drag.key, gap: drag.y - (drag.to - drag.from) * drag.row };
    setDrag(null);
  }
  // The new order is on the page by now: the dropped row slides the last few pixels from where it was let go.
  const dropped = useRef(null);
  useLayoutEffect(() => {
    const drop = dropped.current;
    dropped.current = null;
    if (!drop || !Math.round(drop.gap) || prefersReducedMotion()) return;
    rowOf(drop.key)?.animate([{ translate: `0 ${drop.gap}px` }, { translate: '0 0' }], SETTLE);
  });
  function shift(index) {
    if (!drag) return undefined;
    if (index === drag.from) return { translate: `0 ${drag.y}px` };
    if (index > drag.from && index <= drag.to) return { translate: `0 ${-drag.row}px` };
    if (index < drag.from && index >= drag.to) return { translate: `0 ${drag.row}px` };
    return undefined;
  }

  return (
    <BodyPortal>
      <div className={'c-scrim es-scrim' + (leaving ? ' is-leaving' : '')} inert={leaving ? true : undefined} onClick={event => { if (event.target === event.currentTarget && isTopDialog(dialogRef.current)) onClose(); }}>
        <section ref={dialogRef} tabIndex={-1} className="c-sheet es-panel" role="dialog" aria-modal="true" aria-labelledby="es-title" aria-describedby="es-note">
          <header className="es-head">
            <h2 id="es-title" className="c-title" tabIndex={-1} data-dialog-start>Edit sidebar</h2>
            <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>
          <p id="es-note" className="c-meta es-note">What you switch off stays in More.</p>
          <ul ref={listRef} className={'es-list' + (drag ? ' is-sorting' : '')} style={drag?.pull ? { transform: `translateY(${drag.pull}px)` } : undefined}>
            {all.map((item, index) => {
              const Icon = NAV_ICONS[item.icon];
              return (
                <li key={item.key} data-key={item.key} className={'es-row' + (drag?.key === item.key ? ' is-held' : '')} style={shift(index)}>
                  <button type="button" className="es-grip" aria-label={`Move ${item.label}`} aria-describedby="es-how" onKeyDown={event => onGripKey(event, item.key)}
                    onPointerDown={event => onGripDown(event, item.key)} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={() => { tilt.current?.drop(); setDrag(null); }}>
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
