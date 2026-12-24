import { useEffect, useRef, useState } from 'react';
import { GripVertical, X } from 'lucide-react';
import BodyPortal from './BodyPortal';
import Toggle from './Toggle';
import { NAV_ICONS } from './navIcons';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import { EDIT_SIDEBAR_EVENT, navLayout, withMoved, withShown } from '../lib/navItems.mjs';
import { updateProgress, useProgress } from '../lib/progress';
import { useWhatsNew } from '../lib/whatsNew';

const DISCOVER = process.env.NEXT_PUBLIC_DISCOVER === '1';
const save = change => updateProgress(current => ({ nav: change(current.nav) }));

// "Edit sidebar…" (the sidebar's More menu, Search, a phone's menu: lib/navItems.mjs openEditSidebar). Mounted once by
// components/Layout.js, so it opens at every width.
export default function EditSidebarHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(EDIT_SIDEBAR_EVENT, show);
    return () => window.removeEventListener(EDIT_SIDEBAR_EVENT, show);
  }, []);
  return open ? <Panel onClose={() => setOpen(false)} /> : null;
}

// Every item with a switch, in the student's order. A change shows in the sidebar at once and is saved to the account,
// the way Make it yours saves its look; what is switched off is in More. An item moves by dragging its handle, or with
// the arrow keys on it.
function Panel({ onClose }) {
  const progress = useProgress();
  const whatsNew = useWhatsNew();
  const { all, shown } = navLayout(progress.nav, { discover: DISCOVER, nursing: Boolean(whatsNew.user?.nursing) });
  const keys = all.map(item => item.key);
  const dialogRef = useRef(null);
  const listRef = useRef(null);
  useDialogFocus(dialogRef, onClose);

  const [said, setSaid] = useState('');
  function move(key, to) {
    const place = Math.max(0, Math.min(keys.length - 1, to));
    save(nav => withMoved(nav, key, place, keys));
    setSaid(`${all.find(item => item.key === key).label}, ${place + 1} of ${keys.length}`);
  }

  // Arrow keys move the item; its handle keeps the focus wherever the row lands.
  const refocus = useRef('');
  useEffect(() => {
    if (!refocus.current) return;
    listRef.current?.querySelector(`[data-key="${refocus.current}"] .es-grip`)?.focus();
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

  // While a handle is held, its row follows the pointer and the rows it passes step aside; the order is saved on
  // release. Nothing moves in the page until then, so the handle keeps the pointer.
  const [drag, setDrag] = useState(null); // { key, from, to, y, row }
  function onGripDown(event, key) {
    if (event.button !== 0) return;
    const row = event.currentTarget.closest('li').getBoundingClientRect().height;
    event.currentTarget.setPointerCapture(event.pointerId);
    const from = keys.indexOf(key);
    setDrag({ key, from, to: from, y: 0, row, start: event.clientY, scroll: dialogRef.current.scrollTop });
  }
  function onGripMove(event) {
    if (!drag) return;
    const box = dialogRef.current.getBoundingClientRect();
    if (event.clientY > box.bottom - 40) dialogRef.current.scrollTop += 8;
    if (event.clientY < box.top + 40) dialogRef.current.scrollTop -= 8;
    const travel = event.clientY - drag.start + dialogRef.current.scrollTop - drag.scroll;
    const y = Math.max(-drag.from * drag.row, Math.min((keys.length - 1 - drag.from) * drag.row, travel));
    setDrag({ ...drag, y, to: drag.from + Math.round(y / drag.row) });
  }
  function onGripUp() {
    if (drag && drag.to !== drag.from) move(drag.key, drag.to);
    setDrag(null);
  }
  function shift(index) {
    if (!drag) return undefined;
    if (index === drag.from) return { transform: `translateY(${drag.y}px)` };
    if (index > drag.from && index <= drag.to) return { transform: `translateY(${-drag.row}px)` };
    if (index < drag.from && index >= drag.to) return { transform: `translateY(${drag.row}px)` };
    return undefined;
  }

  return (
    <BodyPortal>
      <div className="c-scrim es-scrim" onClick={event => { if (event.target === event.currentTarget && isTopDialog(dialogRef.current)) onClose(); }}>
        <section ref={dialogRef} tabIndex={-1} className="c-sheet es-panel" role="dialog" aria-modal="true" aria-labelledby="es-title" aria-describedby="es-note">
          <header className="es-head">
            <h2 id="es-title" className="c-title" tabIndex={-1} data-dialog-start>Edit sidebar</h2>
            <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>
          <p id="es-note" className="c-meta es-note">What you switch off stays in More.</p>
          <ul ref={listRef} className={'es-list' + (drag ? ' is-sorting' : '')}>
            {all.map((item, index) => {
              const Icon = NAV_ICONS[item.icon];
              return (
                <li key={item.key} data-key={item.key} className={'es-row' + (drag?.key === item.key ? ' is-held' : '')} style={shift(index)}>
                  <button type="button" className="es-grip" aria-label={`Move ${item.label}`} aria-describedby="es-how" onKeyDown={event => onGripKey(event, item.key)}
                    onPointerDown={event => onGripDown(event, item.key)} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={() => setDrag(null)}>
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
            <button type="button" className="c-btn c-btn--secondary" disabled={!progress.nav} onClick={() => { save(() => null); setSaid('Sidebar reset'); }}>Reset</button>
          </footer>
        </section>
      </div>
    </BodyPortal>
  );
}
