import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import BodyPortal from './BodyPortal';
import ClassIcon from './ClassIcon';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import { saveClassIcon } from '../lib/classCover';
import { CLASS_ICONS, LETTERS } from '../lib/classIcon.mjs';

// Change a class's icon (class page ⋯ › Change icon): the curated set (lib/classIcon.mjs), the class's two letters, or
// Automatic (picked from its code and name). One radio group, one choice: it saves as you pick (cover.icon, without touching
// the cover's colour or icons) and the sheet closes. Keyboard: Tab to the group, arrow keys move between the choices,
// Enter or Space picks; Escape closes.
export default function ClassIconSheet({ folder, titles = [], initials, tone, current, onClose, onSaved }) {
  const dialogRef = useRef(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useDialogFocus(dialogRef, onClose);
  // What is chosen now: an icon key, 'letters', or '' for Automatic.
  const chosen = current || '';
  const options = [
    { value: '', label: 'Automatic', hint: 'Picked from the course code and name' },
    { value: LETTERS, label: 'Letters', hint: initials },
    ...CLASS_ICONS.map(item => ({ value: item.key, label: item.label })),
  ];

  async function pick(value) {
    if (busy) return;
    setBusy(value || 'auto');
    setError('');
    const result = await saveClassIcon(folder, value, titles);
    setBusy('');
    if (result.folder) onSaved(result.folder);
    else setError(typeof result.error === 'string' ? result.error : 'Icon not saved');
  }

  // Arrow keys move focus along the choices (one tab stop for the whole group).
  function onKeyDown(event) {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(event.key in keys) && event.key !== 'Home' && event.key !== 'End') return;
    const radios = [...event.currentTarget.querySelectorAll('[role="radio"]')];
    const at = radios.indexOf(document.activeElement);
    if (at < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? radios.length - 1 : (at + keys[event.key] + radios.length) % radios.length;
    radios[next].focus();
  }

  return (
    <BodyPortal>
      <div className="c-scrim" onClick={() => { if (isTopDialog(dialogRef.current)) onClose(); }}>
        <section ref={dialogRef} tabIndex={-1} className="c-sheet icon-sheet" role="dialog" aria-modal="true" aria-labelledby="icon-title" onClick={event => event.stopPropagation()}>
          <header className="c-sheet-head">
            <h2 id="icon-title" className="c-title" tabIndex={-1} data-dialog-start>Icon for {folder.title || folder.name}</h2>
            <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>
          <div className="icon-grid" role="radiogroup" aria-label="Icon" onKeyDown={onKeyDown} style={{ '--ic': `var(--cover-ink-${tone})`, '--ic-wash': `var(--cover-${tone})` }}>
            {options.map(option => {
              const on = chosen === option.value;
              return (
                <button key={option.value || 'auto'} type="button" role="radio" aria-checked={on} tabIndex={on || (!chosen && !option.value) ? 0 : -1}
                  className={'icon-opt' + (on ? ' is-on' : '')} aria-label={option.label} title={option.hint ? `${option.label}: ${option.hint}` : option.label}
                  disabled={Boolean(busy)} onClick={() => pick(option.value)}>
                  {option.value === '' ? <span className="icon-opt-word">Auto</span>
                    : option.value === LETTERS ? <span className="icon-opt-word">{initials}</span>
                      : <ClassIcon name={option.value} size={22} />}
                </button>
              );
            })}
          </div>
          <p className="c-meta icon-note" role="status">{busy ? 'Saving…' : 'Your choice shows in the sidebar and on the class page.'}</p>
          {error && <p className="icon-error" role="alert">{error}</p>}
        </section>
      </div>
      <style jsx global>{`
        .icon-sheet { width: min(480px, 100%); display: grid; gap: 14px; }
        .icon-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(52px, 1fr)); gap: 6px; max-height: 300px; overflow-y: auto; padding: 4px; }
        .icon-opt { position: relative; display: grid; place-items: center; height: 52px; padding: 0; border: 1px solid transparent; border-radius: var(--r-input); background: transparent; color: var(--ic); cursor: pointer;
          transition: background-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
        .icon-opt-word { font: 700 0.8125rem/1 var(--font-sans); letter-spacing: 0.02em; }
        @media (hover: hover) { .icon-opt:not(:disabled):hover { background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); } }
        .icon-opt.is-on { background: var(--ic-wash); border-color: var(--ic); }
        .icon-opt:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
        .icon-opt:disabled { opacity: .6; cursor: default; }
        .icon-note { margin: 0; }
        .icon-error { margin: 0; color: var(--error); font: 600 0.875rem/1.4 var(--font-sans); }
        @media (prefers-reduced-motion: reduce) { .icon-opt { transition: none; } }
      `}</style>
    </BodyPortal>
  );
}
