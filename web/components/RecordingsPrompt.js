import { useEffect, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';
import { getToken, getUserId } from '../lib/api';
import { storeGet, studentSet } from '../lib/browserStore.mjs';
import { countUnsent, uploadUnsent } from '../lib/lectureResume';
import { keepLabel, keptLine, unsentLine, uploadedLine } from '../lib/recordingPrompt.mjs';
import { ASK_EVENT } from '../lib/signOut';
import useDialogFocus from '../lib/useDialogFocus';
import { isTopDialog } from '../lib/dialogFocus.mjs';

// Unsent lecture recordings (TU4a round 6, Jude). Two moments, one sheet:
//   sign-out (lib/signOut.js asks): "You have 1 recording that hasn't uploaded." Upload now / Keep it for next time I sign in
//   the owner's next sign-in:         the same line, Upload now / Later. Later asks again at the next sign-in.
// Only the account the recordings belong to is ever asked (lib/lectureUploads.js unsentRecordings).
const ASKED = 'cordiaRecordingsAsked';

export default function RecordingsPrompt() {
  const [ask, setAsk] = useState(null); // { mode: 'signout' | 'signin', count, answer?, upload? }
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const dialogRef = useRef(null);
  const titleRef = useRef(null);
  const firstRef = useRef(null);
  const doneRef = useRef(null);

  useEffect(() => {
    window.__cordiaRecordingsPromptMounted = true;
    const onAsk = event => { setDone(''); setBusy(false); setAsk({ mode: 'signout', ...event.detail }); };
    let checking = false;
    let later = null;
    const check = async () => {
      const owner = getToken() ? getUserId() : '';
      if (!owner || checking || storeGet('session', ASKED) === owner) return;
      checking = true;
      try {
        const count = await countUnsent(owner);
        // Still the same account when the count came back, and not asked meanwhile.
        if (count > 0 && getUserId() === owner && storeGet('session', ASKED) !== owner) setAsk(current => current || { mode: 'signin', count, owner });
        // One recorded in the last 30 s (it may still be recording in another tab): look again once it has gone quiet.
        else if (!count && !later && (await countUnsent(owner, { quietMs: 0 })) > 0) later = setTimeout(() => { later = null; check(); }, 31000);
      } catch { /* IndexedDB blocked: nothing to ask */ }
      checking = false;
    };
    const onAuth = () => {
      // Another account now: a sign-in sheet meant for the last one goes.
      setAsk(current => (current?.mode === 'signin' && current.owner !== getUserId() ? null : current));
      check();
    };
    window.addEventListener(ASK_EVENT, onAsk);
    window.addEventListener('cordia:auth-changed', onAuth);
    check();
    return () => {
      window.__cordiaRecordingsPromptMounted = false;
      clearTimeout(later);
      window.removeEventListener(ASK_EVENT, onAsk);
      window.removeEventListener('cordia:auth-changed', onAuth);
    };
  }, []);

  // The sheet takes focus when it opens (its first button: Later / Keep, so Enter and Space are one key away), Tab stays
  // inside it, Esc is Later / Keep, and focus goes back to where it was (lib/useDialogFocus.js). Round 7, review 6 M-1:
  // at sign-in focus stayed on the composer behind the sheet and Tab walked the page. Uploading moves focus to the
  // sheet's heading (the buttons are disabled; the status is read), and the answer moves it to Done.
  useDialogFocus(dialogRef, () => { if (!busy) close('keep'); }, Boolean(ask));
  // The page behind is not part of the conversation (aria-modal): something that takes focus there while the sheet is the
  // top dialog (the home composer mounting just after a sign-in did exactly that) is sent straight back.
  useEffect(() => {
    if (!ask) return undefined;
    const hold = event => {
      const dialog = dialogRef.current;
      if (!dialog || dialog.contains(event.target) || !isTopDialog(dialog)) return;
      (firstRef.current && !firstRef.current.disabled ? firstRef.current : titleRef.current || dialog).focus({ preventScroll: true });
    };
    document.addEventListener('focusin', hold, true);
    return () => document.removeEventListener('focusin', hold, true);
  }, [ask]);
  // The hook above puts focus on the heading (data-dialog-start) and remembers where it came from; then on to the first button.
  useEffect(() => { if (ask) firstRef.current?.focus({ preventScroll: true }); }, [Boolean(ask)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ask && busy) titleRef.current?.focus({ preventScroll: true }); }, [ask, busy]);
  useEffect(() => { if (ask && done) doneRef.current?.focus({ preventScroll: true }); }, [ask, done]);
  // A sign-out held for the note goes on by itself after a few seconds (Done goes on at once).
  useEffect(() => {
    if (!ask || ask.mode !== 'signout' || !done) return undefined;
    const timer = setTimeout(() => close('upload'), 4000);
    return () => clearTimeout(timer);
  });

  function close(choice) {
    const current = ask;
    setAsk(null);
    setBusy(false);
    setDone('');
    if (current?.mode === 'signin') studentSet('session', ASKED, current.owner);
    current?.answer?.(choice);
  }

  async function upload() {
    if (!ask || busy) return;
    setBusy(true);
    if (ask.mode === 'signout') {
      // What didn't upload stays saved for this account. Say so (round 7, L-6) before the sign-out goes on.
      let failed = false;
      try { failed = Boolean((await ask.upload?.())?.missing); } catch { failed = true; }
      if (failed) { setBusy(false); setDone(keptLine()); return; }
      close('upload');
      return;
    }
    studentSet('session', ASKED, ask.owner);
    let result = { missing: 1 };
    try { result = await uploadUnsent(ask.owner); } catch { /* stays saved */ }
    setBusy(false);
    setDone(uploadedLine(result));
  }

  if (!ask) return null;
  const later = ask.mode === 'signout' ? keepLabel(ask.count) : 'Later';
  return (
    <BodyPortal>
      <div className="c-scrim">
        <div ref={dialogRef} tabIndex={-1} className="c-sheet rec-ask" role="alertdialog" aria-modal="true" aria-labelledby="rec-ask-title" aria-describedby="rec-ask-note" data-recordings-prompt={ask.mode}>
          <h2 ref={titleRef} tabIndex={-1} data-dialog-start id="rec-ask-title" className="c-section-title">{done || unsentLine(ask.count)}</h2>
          <p id="rec-ask-note" className="rec-ask-note" role="status">
            {busy ? 'Uploading. This can take a minute.' : done ? '' : 'It is saved on this device for your account only.'}
          </p>
          <div className="rec-ask-row">
            {done
              ? <button ref={doneRef} type="button" className="c-btn c-btn--primary" onClick={() => close('upload')}>Done</button>
              : <>
                <button ref={firstRef} type="button" className="c-btn c-btn--secondary" disabled={busy} onClick={() => close('keep')}>{later}</button>
                <button type="button" className="c-btn c-btn--primary" disabled={busy} onClick={upload}>{busy ? 'Uploading' : 'Upload now'}</button>
              </>}
          </div>
        </div>
        <style jsx>{`
          .rec-ask { width: min(440px, 100%); display: grid; gap: 12px; }
          .rec-ask:focus, .rec-ask h2:focus { outline: none; }
          .rec-ask-note { margin: 0; color: var(--text-secondary); }
          .rec-ask-note:empty { display: none; }
          .rec-ask-row { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
        `}</style>
      </div>
    </BodyPortal>
  );
}
