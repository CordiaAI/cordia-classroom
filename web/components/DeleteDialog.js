import { useEffect, useRef, useState } from 'react';
import { UNDO_MS } from '../lib/toasts';
import useDialogFocus from '../lib/useDialogFocus';
import { HoldDelete } from '../lib/physics/holdDelete.mjs';
import BodyPortal from './BodyPortal';

const WORDS = { hold: verb => `Hold to ${verb}`, ask: verb => `Press again to ${verb}`, gone: (verb, done) => done, undo: (verb, done) => done };

// Asks before something is deleted. What is going is shown as a row, and the red button is held to delete it: the row
// crumples as the button fills, springs back if it is let go early, and drops into the button at the end
// (lib/physics/holdDelete.mjs). Undo then puts it back. Nothing is sent until the Undo is over: when its time is up, or
// at once when the student closes the dialog, leaves the page or closes the tab.
// item: { icon, name, note? }. onConfirm({ left }) does the delete, and is called once; left: the student has already gone
// to another page, so nothing should take them anywhere.
export default function DeleteDialog({ title, message = '', item, verb = 'delete', done = 'Deleted', onConfirm, onCancel }) {
  const [phase, setPhase] = useState('hold');
  const gone = phase === 'gone' || phase === 'undo';
  const dialog = useRef(null);
  const undo = useRef(null);
  const cancel = useRef(null);
  const [motion, setMotion] = useState(null);
  const sent = useRef(false);
  const live = useRef({});
  live.current = { onConfirm, onCancel };

  useEffect(() => {
    const find = name => dialog.current.querySelector(`.${name}`);
    const made = new HoldDelete({ item: find('del-item'), canvas: find('del-paper'), button: find('hold-btn'), red: find('hold-btn-red') }, setPhase);
    setMotion(made);
    const commit = () => { if (made.gone && !sent.current) { sent.current = true; live.current.onConfirm({ left: true }); } };
    window.addEventListener('pagehide', commit);
    return () => { window.removeEventListener('pagehide', commit); commit(); made.destroy(); };
  }, []);

  function close() {
    if (!motion?.gone) { onCancel(); return; }
    if (sent.current) return;
    sent.current = true;
    onConfirm({ left: false });
  }
  useDialogFocus(dialog, close);
  useEffect(() => { cancel.current.focus({ preventScroll: true }); }, []);
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    if (phase !== 'undo') return undefined;
    undo.current.focus({ preventScroll: true });
    const timer = setTimeout(() => closing.current(), UNDO_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  function putBack() {
    motion.restore();
    cancel.current.focus({ preventScroll: true });
  }
  // Enter, Space or a screen reader's press: a click with no pointer behind it. A held key's repeats are not presses.
  const pressed = event => { if (event.detail === 0) motion.finish(); };
  const noRepeat = event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); };

  const words = WORDS[phase](verb, done);
  const face = <span className="hold-btn-face"><Bin /><span className="hold-btn-words">{words}</span></span>;
  const Icon = item.icon;
  return (
    <BodyPortal>
      <div className="c-scrim" onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <div ref={dialog} className="c-sheet del-sheet" tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="del-title" aria-describedby="del-message" onKeyDown={noRepeat}>
          <h2 id="del-title" className="c-section-title">{title}</h2>
          <div className="del-stage">
            <div className="del-place">
              <div className="del-item"><Icon size={20} strokeWidth={1.75} aria-hidden="true" /><b data-ink="">{item.name}</b>{item.note && <small data-ink="">{item.note}</small>}</div>
              <button ref={undo} type="button" className={'c-btn c-btn--secondary del-undo' + (phase === 'undo' ? ' is-on' : '')} disabled={phase !== 'undo'} onClick={putBack}>Undo</button>
            </div>
            <canvas className="del-paper" aria-hidden="true" />
            <p id="del-message" className="c-meta del-message">{message ? `${message} ` : ''}You can undo it for a few seconds.</p>
            <div className="del-row">
              <button ref={cancel} type="button" className="c-btn c-btn--secondary" onClick={close}>{gone ? 'Done' : 'Cancel'}</button>
              <button type="button" className="hold-btn" data-agent-wait="wait.delete.confirm" aria-disabled={gone || undefined} aria-label={gone ? done : `${words}, or press Enter`} onClick={pressed} onContextMenu={event => event.preventDefault()}>
                {face}
                <span className="hold-btn-red" aria-hidden="true">{face}</span>
              </button>
            </div>
          </div>
          <p className="sr-only" role="status">{phase === 'ask' ? words : gone ? `${done}. Undo is available.` : ''}</p>
        </div>
      </div>
    </BodyPortal>
  );
}

// Lucide's Trash2 with a lid that opens.
function Bin() {
  return (
    <svg className="hold-btn-bin" viewBox="0 0 24 24" aria-hidden="true">
      <g data-lid=""><path d="M3 6h18" /><path d="M8 6V4a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 1 16 4v2" /></g>
      <path d="M19 6l-1 14a2 2 0 0 1-2 1.8H8A2 2 0 0 1 6 20L5 6" /><path d="M10 11v6" /><path d="M14 11v6" />
    </svg>
  );
}
