import { useEffect, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';
import { getToken, getUserId } from '../lib/api';
import { storeGet, studentSet } from '../lib/browserStore.mjs';
import { countUnsent, uploadUnsent } from '../lib/lectureResume';
import { keepLabel, unsentLine, uploadedLine } from '../lib/recordingPrompt.mjs';
import { ASK_EVENT } from '../lib/signOut';

// Unsent lecture recordings (TU4a round 6, Jude). Two moments, one sheet:
//   sign-out (lib/signOut.js asks): "You have 1 recording that hasn't uploaded." Upload now / Keep it for next time I sign in
//   the owner's next sign-in:         the same line, Upload now / Later. Later asks again at the next sign-in.
// Only the account the recordings belong to is ever asked (lib/lectureUploads.js unsentRecordings).
const ASKED = 'cordiaRecordingsAsked';

export default function RecordingsPrompt() {
  const [ask, setAsk] = useState(null); // { mode: 'signout' | 'signin', count, answer?, upload? }
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const firstRef = useRef(null);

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

  useEffect(() => { if (ask && !busy) firstRef.current?.focus(); }, [ask, busy]);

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
      try { await ask.upload?.(); } catch { /* what didn't upload stays saved for this account */ }
      close('upload');
      return;
    }
    studentSet('session', ASKED, ask.owner);
    let result = { missing: 1 };
    try { result = await uploadUnsent(ask.owner); } catch { /* stays saved */ }
    setBusy(false);
    setDone(uploadedLine(result));
  }

  useEffect(() => {
    if (!ask) return undefined;
    const onKey = event => { if (event.key === 'Escape' && !busy) close('keep'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!ask) return null;
  const later = ask.mode === 'signout' ? keepLabel(ask.count) : 'Later';
  return (
    <BodyPortal>
      <div className="c-scrim">
        <div className="c-sheet rec-ask" role="alertdialog" aria-modal="true" aria-labelledby="rec-ask-title" aria-describedby="rec-ask-note" data-recordings-prompt={ask.mode}>
          <h2 id="rec-ask-title" className="c-section-title">{done || unsentLine(ask.count)}</h2>
          <p id="rec-ask-note" className="rec-ask-note" role="status">
            {busy ? 'Uploading. This can take a minute.' : done ? '' : 'It is saved on this device for your account only.'}
          </p>
          <div className="rec-ask-row">
            {done
              ? <button ref={firstRef} type="button" className="c-btn c-btn--primary" onClick={() => close('upload')}>Done</button>
              : <>
                <button ref={firstRef} type="button" className="c-btn c-btn--secondary" disabled={busy} onClick={() => close('keep')}>{later}</button>
                <button type="button" className="c-btn c-btn--primary" disabled={busy} onClick={upload}>{busy ? 'Uploading' : 'Upload now'}</button>
              </>}
          </div>
        </div>
        <style jsx>{`
          .rec-ask { width: min(440px, 100%); display: grid; gap: 12px; }
          .rec-ask-note { margin: 0; color: var(--text-secondary); }
          .rec-ask-note:empty { display: none; }
          .rec-ask-row { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
        `}</style>
      </div>
    </BodyPortal>
  );
}
