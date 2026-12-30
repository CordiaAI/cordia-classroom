import { useEffect, useRef, useState } from 'react';
import useDialogFocus from '../lib/useDialogFocus';
import { still } from '../lib/physics/engine.mjs';
import { HoldDelete } from '../lib/physics/holdDelete.mjs';
import { getUserId } from '../lib/api';
import BodyPortal from './BodyPortal';

// Asks before something is deleted, everywhere in the app: const [askDelete, deleteDialog] = useDeleteDialog();
// put {deleteDialog} on the page, and askDelete({ ... }) shows it.
//   title            the question: "Delete this guide?"
//   item             { icon, name, note? }: what goes, shown as a row
//   message          what else goes with it, or that it can't be undone; leave it out where an Undo follows
//   verb, doing      'delete', 'Deleting…' unless told otherwise. Never 'Deleted': the server has not answered yet, and
//                    onConfirm says how it went
//   onConfirm()      does the delete. Called once, after the row is gone and the dialog has closed, and only
//                    for the account that was asked.
export function useDeleteDialog() {
  const [asked, setAsked] = useState(null);
  const close = () => setAsked(null);
  const ask = question => setAsked(question && { ...question, owner: getUserId() });
  const confirm = () => { close(); if (getUserId() === asked.owner) asked.onConfirm(); };
  return [ask, asked && <DeleteDialog {...asked} onConfirm={confirm} onCancel={close} />];
}

// The red button is held to delete: the row crumples as the button fills, opens out again if it is let go early, and
// drops into the button at the end (lib/physics/holdDelete.mjs). Enter, Space and a screen reader's press do it at once:
// the dialog opens on Cancel, so that is always a second step. With reduced motion the button is simply pressed.
function DeleteDialog({ title, message = '', item, verb = 'delete', doing = 'Deleting…', onConfirm, onCancel }) {
  const [phase, setPhase] = useState('hold');
  const dialog = useRef(null);
  const cancel = useRef(null);
  const motion = useRef(null);
  const confirm = useRef(null);
  confirm.current = onConfirm;

  useEffect(() => {
    const find = name => dialog.current.querySelector(`.${name}`);
    const made = new HoldDelete({ item: find('del-item'), canvas: find('del-paper'), button: find('hold-btn'), red: find('hold-btn-red') }, { onPhase: setPhase, onDone: () => confirm.current() });
    motion.current = made;
    return () => made.destroy();
  }, []);

  const close = () => { if (!motion.current?.gone) onCancel(); }; // once it is on its way, it goes
  useDialogFocus(dialog, close);
  useEffect(() => { cancel.current.focus({ preventScroll: true }); }, []);

  // A press with no pointer behind it, or one a phone's screen reader made up: VoiceOver's touch has no size (only on
  // Apple's does that say anything: elsewhere a real finger can have none, and a pencil has none anywhere), TalkBack's is
  // a mouse pressing with no force.
  const madeUp = useRef(false);
  const pressed = event => { if (event.detail === 0 || madeUp.current) motion.current.finish(); };
  const noRepeat = event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); };

  const gone = phase === 'gone';
  const [plain] = useState(still);
  const words = gone ? doing : phase === 'keep' ? 'Keep holding' : plain ? verb[0].toUpperCase() + verb.slice(1) : `Hold to ${verb}`;
  const face = <span className="hold-btn-face"><Bin /><span className="hold-btn-words">{words}</span></span>;
  const Icon = item.icon;
  return (
    <BodyPortal>
      {/* A press here is not one on the page behind (the open Tutor closes on those). */}
      <div className="c-scrim" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) close(); }}>
        <div ref={dialog} className="c-sheet del-sheet" tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="del-title" aria-describedby={message ? 'del-name del-message' : 'del-name'} onKeyDown={noRepeat}>
          <h2 id="del-title" className="c-section-title">{title}</h2>
          <div className="del-stage">
            <div className="del-item"><Icon size={20} strokeWidth={1.75} aria-hidden="true" /><b id="del-name" data-ink="">{item.name}</b>{item.note && <small data-ink="">{item.note}</small>}</div>
            <canvas className="del-paper" aria-hidden="true" />
            {message && <p id="del-message" className="c-meta del-message">{message}</p>}
            <div className="del-row">
              <button ref={cancel} type="button" className="c-btn c-btn--secondary" onClick={close}>Cancel</button>
              <button type="button" className="hold-btn" data-agent-wait="wait.delete.confirm" aria-disabled={gone || undefined} aria-label={gone || plain ? words : `${words}, or press Enter`}
                onPointerDown={event => { madeUp.current = (event.pointerType === 'mouse' && event.pressure === 0) || (event.pointerType !== 'pen' && !event.width && !event.height && /iP|Mac/.test(navigator.platform)); }} onClick={pressed} onContextMenu={event => event.preventDefault()}>
                {face}
                <span className="hold-btn-red" aria-hidden="true">{face}</span>
              </button>
            </div>
          </div>
          <p className="sr-only" role="status">{phase === 'hold' ? '' : words}</p>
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
