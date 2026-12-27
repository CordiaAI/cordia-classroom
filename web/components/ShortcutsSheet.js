import { useRef } from 'react';
import { X } from 'lucide-react';
import BodyPortal from './BodyPortal';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';

const GROUPS = [
  { title: 'Anywhere', keys: [['⌘K / Ctrl K', 'Search'], ['⌘/ / Ctrl /', 'Ask the Tutor'], ['?', 'This list'], ['Esc', 'Close a panel or window']] },
  { title: 'Flashcards and review', keys: [['Space or Enter', 'Flip'], ['1', 'Still learning'], ['2', 'Got it'], ['←', 'Back one card']] },
  { title: 'Learn and quizzes', keys: [['1 – 4', 'Pick a choice'], ['1 – 3', 'How sure you are']] },
  { title: 'Tutor prompt', keys: [['← →', 'Resize (on the handle)'], ['Shift + ← →', 'Resize faster']] },
  { title: 'Notes', keys: [['Tab / Shift Tab', 'Indent / outdent'], ['Typing shortcuts', 'Listed in the editor']] },
];

// Every keyboard shortcut in one place. Opened with "?" or from Help.
export default function ShortcutsSheet({ onClose }) {
  // On the dialog stack (lib/useDialogFocus): focus moves to the title on open (an autoFocus would be taken for the
  // opener, so focus could not go back to it), and Escape, Tab and outside clicks act only while it is the topmost dialog.
  const dialogRef = useRef(null);
  useDialogFocus(dialogRef, onClose);

  return (
    <BodyPortal>
      <div className="c-scrim" onClick={() => { if (isTopDialog(dialogRef.current)) onClose(); }}>
        <section ref={dialogRef} tabIndex={-1} className="c-sheet keys-sheet" role="dialog" aria-modal="true" aria-labelledby="keys-title" onClick={event => event.stopPropagation()}>
          <header className="c-sheet-head">
            <h2 id="keys-title" className="c-title" tabIndex={-1} data-dialog-start>Keyboard shortcuts</h2>
            <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>
          {GROUPS.map(group => (
            <section key={group.title} className="keys-group" aria-label={group.title}>
              <h3 className="c-section-title">{group.title}</h3>
              <dl>
                {group.keys.map(([key, label]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{label}</dd></div>)}
              </dl>
            </section>
          ))}
        </section>
      </div>
      <style jsx>{`
        .keys-sheet { width: min(560px, 100%); }
        .keys-group { margin-top: 16px; }
        dl { margin: 8px 0 0; display: grid; gap: 6px; }
        dl div { display: flex; align-items: center; gap: 12px; }
        dt { flex: 0 0 150px; }
        dd { margin: 0; }
        kbd { font: 600 0.8125rem/1 var(--font-sans); background: var(--olive-tint); border-radius: var(--r-pill); padding: 5px 8px; }
      `}</style>
    </BodyPortal>
  );
}
