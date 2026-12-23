import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Shapes, X } from 'lucide-react';
import { CARD_PHOTO_ACCEPT, isCardImage, uploadCardImage } from '../lib/cardImages';
import { cardVisualsOn, makeCardVisual } from '../lib/cardVisual';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import BodyPortal from './BodyPortal';
import CardPicture from './CardPicture';
import CordiaLoader from './CordiaLoader';

// The picture for one side of a flashcard: a photo (phones offer the camera from the same picker; HEIC opens in every
// browser) or a visual Cordia makes from the card ("Make a visual", Claude visuals accounts only). Until one is added,
// a glass photo button and a labelled Make a visual button; then the picture with a glass remove button.
// value / dark: the picture and, for a visual, its dark-mode drawing. onChange(url, dark): '' clears both.
// side / other: this side's text and the other side's, which the visual is drawn from.
// target: the photo button's id for Cordia's cursor; removeTarget: the remove button's; visualTarget: Make a visual's.
// Removing only clears the picture from the form (the caller's state): nothing is saved or deleted until the card set
// is saved, so it is clickable.
export default function CardPhoto({ value, dark = '', onChange, label = 'Add photo', onError, target, removeTarget, visualTarget, side = '', other = '' }) {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [visualsOn, setVisualsOn] = useState(false);
  const [making, setMaking] = useState(false);
  useEffect(() => {
    let alive = true;
    cardVisualsOn().then(on => { if (alive) setVisualsOn(on); });
    return () => { alive = false; };
  }, []);
  const what = label.replace(/^Add (a )?photo( to)?/i, '').trim() || 'card';

  async function pick(file) {
    if (!file) return;
    setBusy(true);
    try {
      onChange(await uploadCardImage(file), '');
    } catch (error) {
      onError?.(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {value && isCardImage(value) ? (
        <span className="card-photo">
          <CardPicture src={value} dark={dark} size="thumb" />
          <button type="button" className="c-icon-btn card-photo-remove" onClick={() => onChange('')} data-agent-target={removeTarget} aria-label={`Remove picture (${what})`}><X size={14} strokeWidth={2} aria-hidden="true" /></button>
        </span>
      ) : (
        <span className="card-photo-tools">
          <button type="button" className="c-icon-btn card-photo-add" onClick={() => inputRef.current?.click()} disabled={busy} aria-label={label} title={label} data-agent-target={target}>
            {busy ? <CordiaLoader size={22} label="Adding photo" /> : <ImagePlus size={18} strokeWidth={1.75} aria-hidden="true" />}
          </button>
          {visualsOn && (
            <button type="button" className="c-btn c-btn--quiet card-visual-btn" onClick={() => setMaking(true)} disabled={busy} aria-label={`Make a visual (${what})`} data-agent-target={visualTarget}>
              <Shapes size={18} strokeWidth={1.75} aria-hidden="true" /><span>Make a visual</span>
            </button>
          )}
        </span>
      )}
      <input ref={inputRef} type="file" accept={CARD_PHOTO_ACCEPT} hidden onChange={event => { pick(event.target.files?.[0]); event.target.value = ''; }} />
      {making && <VisualSheet what={what} side={side} other={other} onClose={() => setMaking(false)} onUse={(url, darkUrl) => { onChange(url, darkUrl); setMaking(false); }} />}
      <style jsx>{`
        .card-photo-tools { flex: none; display: inline-flex; gap: 4px; }
        .card-photo-add { width: 40px; height: 40px; }
        .card-photo-add:disabled { cursor: progress; }
        /* Labelled, so it's found without hovering. */
        .card-visual-btn { min-height: 40px; padding: 0 12px; gap: 6px; white-space: nowrap; }
        .card-photo { position: relative; flex: none; display: inline-block; width: 64px; height: 48px; }
        .card-photo-remove { position: absolute; top: -10px; right: -10px; width: 24px; height: 24px; min-width: 24px; padding: 0; }
        @media (hover: hover) { .card-photo-remove:hover { color: var(--error); } }
        /* A finger needs more than 24px: on touch screens the remove circle is 32px. */
        @media (pointer: coarse) { .card-photo-remove { top: -14px; right: -14px; width: 32px; height: 32px; min-width: 32px; } }
      `}</style>
    </>
  );
}

// Make a visual: from this side of the card, or from what the student types. It renders in a portal but React
// events still bubble to the component's parents, so its submit stops here (the New card sheet is a form too). Shows the drawing before it goes on the
// card; Try again asks the engine for a new drawing of the same thing (up to 3).
const MAX_TRIES = 3;
function VisualSheet({ what, side, other, onClose, onUse }) {
  const [prompt, setPrompt] = useState('');
  const [state, setState] = useState({ status: 'idle' }); // idle | busy | done | error
  const [redraw, setRedraw] = useState(0);
  const asked = useRef('');
  const own = String(side || '').trim();

  // Closing is never blocked, even while it draws: a drawing that finishes after the sheet closed is dropped.
  // On the dialog stack (lib/useDialogFocus): focus starts in What to draw (data-dialog-start; an autoFocus would be
  // taken for the opener), Tab stays inside, Escape closes only this sheet, focus goes back to the button that opened it.
  const open = useRef(true);
  const dialogRef = useRef(null);
  useDialogFocus(dialogRef, onClose);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  async function make(round) {
    const key = prompt.trim();
    // A new prompt starts its tries over; Try again on the same one asks for a new drawing.
    const next = key === asked.current ? round : 0;
    asked.current = key;
    setRedraw(next);
    setState({ status: 'busy' });
    try {
      const made = await makeCardVisual({ side: own, other, prompt: key, redraw: next });
      if (open.current) setState({ status: 'done', ...made });
    } catch (error) {
      if (open.current) setState({ status: 'error', message: error.message });
    }
  }

  const canMake = own.length >= 3 || prompt.trim().length >= 3;
  return (
    <BodyPortal>
      <div className="c-scrim" onClick={() => { if (isTopDialog(dialogRef.current)) onClose(); }}>
        <form ref={dialogRef} tabIndex={-1} className="c-sheet card-visual" role="dialog" aria-modal="true" aria-labelledby="card-visual-title" onClick={event => event.stopPropagation()} onSubmit={event => { event.preventDefault(); event.stopPropagation(); if (canMake) make(0); }}>
          <header className="c-sheet-head">
            <h2 id="card-visual-title" className="c-title">Make a visual</h2>
            <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>
          <p className="c-meta card-visual-from">{own ? <>For {/\d/.test(what) ? what : `the ${what}`}: <span className="card-visual-quote">{own.length > 140 ? `${own.slice(0, 137).trimEnd()}…` : own}</span></> : `${/\d/.test(what) ? what.replace(/^./, letter => letter.toUpperCase()) : `The ${what}`} is empty, so say what to draw.`}</p>
          <div className="c-field">
            <label htmlFor="card-visual-prompt">What to draw <span className="c-meta">(optional)</span></label>
            <textarea id="card-visual-prompt" data-dialog-start className="c-input" rows={2} value={prompt} maxLength={400} onChange={event => setPrompt(event.target.value)} placeholder={own ? 'Leave empty to draw it from the card' : 'A labeled diagram of the nephron'} disabled={state.status === 'busy'}
              onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && canMake && state.status !== 'busy') { event.preventDefault(); make(0); } }} />
          </div>
          <div className="card-visual-stage" aria-live="polite">
            {state.status === 'busy' && <div className="card-visual-wait"><CordiaLoader size={40} label="Drawing your visual" /><span className="c-meta">Drawing it. This takes about 20 seconds.</span></div>}
            {state.status === 'done' && <div className="card-visual-show"><CardPicture src={state.image} dark={state.dark} alt={state.alt} size="question" className="card-visual-preview" /></div>}
            {state.status === 'error' && <p className="card-visual-error" role="alert">{state.message}</p>}
          </div>
          <div className="card-visual-foot">
            {state.status === 'done' && typeof state.left === 'number' && <span className="c-meta">{state.left === 1 ? '1 visual left this month' : `${state.left} visuals left this month`}</span>}
            <span className="card-visual-actions">
              {state.status === 'done' ? (
                <>
                  <button type="button" className="c-btn c-btn--secondary" onClick={() => make(redraw + 1)} disabled={redraw >= MAX_TRIES && asked.current === prompt.trim()}>Try again</button>
                  <button type="button" className="c-btn c-btn--primary" onClick={() => onUse(state.image, state.dark)}>Use it</button>
                </>
              ) : (
                <button type="submit" className="c-btn c-btn--primary" disabled={!canMake || state.status === 'busy'}>{state.status === 'busy' ? 'Drawing…' : state.status === 'error' ? 'Try again' : 'Make'}</button>
              )}
            </span>
          </div>
          <style jsx>{`
            .card-visual { display: grid; gap: 16px; width: min(520px, 100%); }
            .card-visual .c-sheet-head { margin-bottom: 0; }
            .card-visual-from { margin: 0; }
            .card-visual-quote { color: var(--ink); font-weight: 600; }
            .card-visual-stage { display: grid; min-height: 0; }
            .card-visual-stage:empty { display: none; }
            .card-visual-wait { display: grid; justify-items: center; align-content: center; gap: 8px; min-height: 220px; text-align: center; }
            .card-visual-show { display: grid; justify-items: center; animation: card-visual-in 200ms var(--ease) both; }
            .card-visual-show :global(.card-visual-preview) { margin: 0; }
            @keyframes card-visual-in { from { opacity: 0; transform: scale(0.98); } }
            @media (prefers-reduced-motion: reduce) { .card-visual-show { animation: none; } }
            .card-visual-error { margin: 0; color: var(--error); font-weight: 600; }
            .card-visual-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
            .card-visual-actions { display: flex; gap: 8px; margin-left: auto; }
          `}</style>
        </form>
      </div>
    </BodyPortal>
  );
}
