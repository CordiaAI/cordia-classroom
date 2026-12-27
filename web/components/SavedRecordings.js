import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import ProgressButton from './ProgressButton';
import { getUserId } from '../lib/api';
import { RECORDINGS_EVENT, deleteRecording, unsentRecordings } from '../lib/lectureUploads';
import { uploadUnsent } from '../lib/lectureResume';
import { savedLabel, savedResult } from '../lib/recordingPrompt.mjs';

// Under Record: this account's recordings that are still on this device (closed before they finished, or cut short by a
// crash or a reload). The sign-in prompt (components/RecordingsPrompt.js) asks once; this is where they can always be found.
// takeFocus: one was just put here from the screen before, whose buttons are gone.
export default function SavedRecordings({ takeFocus = false }) {
  const router = useRouter();
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState('');        // the id being uploaded
  const [asking, setAsking] = useState('');    // the id whose Delete was pressed
  const [said, setSaid] = useState({ text: '', lectureId: '' });
  const live = useRef(true);
  const heading = useRef(null);

  async function load() {
    const owner = getUserId();
    const found = await unsentRecordings(owner, { quietMs: 0 }).catch(() => []);
    if (live.current && getUserId() === owner) setItems(found);
  }
  useEffect(() => { if (takeFocus && items.length) heading.current?.focus({ preventScroll: true }); }, [takeFocus, items.length > 0]);
  useEffect(() => {
    live.current = true;
    load();
    const onAuth = () => { setItems([]); setSaid({ text: '', lectureId: '' }); setAsking(''); load(); };
    // Another tab may have uploaded one, or a tab that crashed only now let go of it.
    window.addEventListener('focus', load);
    window.addEventListener(RECORDINGS_EVENT, load);
    window.addEventListener('cordia:auth-changed', onAuth);
    return () => { live.current = false; window.removeEventListener('focus', load); window.removeEventListener(RECORDINGS_EVENT, load); window.removeEventListener('cordia:auth-changed', onAuth); };
  }, []);

  async function upload(id) {
    if (busy) return;
    setBusy(id);
    heading.current?.focus({ preventScroll: true }); // the button is off while it uploads
    setSaid({ text: 'Uploading. This can take a minute.', lectureId: '' });
    const result = await uploadUnsent(getUserId(), { only: id, quietMs: 0 }).catch(() => ({ missing: 1 }));
    if (!live.current) return;
    setBusy('');
    setSaid({ text: savedResult(result), lectureId: result.lectureId || '' });
    await load();
    heading.current?.focus({ preventScroll: true });
  }

  async function drop(id) {
    const gone = await deleteRecording(id, getUserId());
    if (!live.current) return;
    setAsking('');
    setSaid({ text: gone ? 'Deleted.' : "It couldn't be deleted. Try again.", lectureId: '' });
    await load();
    heading.current?.focus({ preventScroll: true });
  }

  if (!items.length && !said.text) return null;
  return (
    <section className="rec-saved" aria-labelledby="rec-saved-title">
      <h3 id="rec-saved-title" ref={heading} tabIndex={-1} className="c-section-title">On this device</h3>
      <div className="rec-saved-said" role="status">
        {said.text && <p className="rec-note">{said.text}</p>}
        {said.lectureId && <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={() => router.push('/lecture/' + said.lectureId)}>Open lecture</button>}
      </div>
      {items.length > 0 && (
        <ul>
          {items.map(item => {
            const { when, length } = savedLabel(item);
            const id = item.recordingId;
            return (
              <li key={id}>
                <p><span className="rec-saved-when">{when}</span><span id={`rec-saved-${id}`} className="rec-note">{asking === id ? "Delete it? It can't be recovered." : length}</span></p>
                <div className="rec-saved-act">
                  {asking === id ? <>
                    <button type="button" className="c-btn c-btn--secondary c-btn--sm" autoFocus aria-describedby={`rec-saved-${id}`} onClick={() => { setAsking(''); heading.current?.focus({ preventScroll: true }); }}>Keep</button>
                    <button type="button" className="c-btn c-btn--secondary c-btn--danger c-btn--sm" onClick={() => drop(id)} aria-label={`Delete the recording from ${when}`}>Delete</button>
                  </> : <>
                    <button type="button" className="c-btn c-btn--quiet c-btn--sm" disabled={Boolean(busy)} onClick={() => setAsking(id)} aria-label={`Delete the recording from ${when}`}>Delete</button>
                    <ProgressButton upload className="c-btn c-btn--secondary c-btn--sm" busy={busy === id} busyLabel="Uploading" disabled={Boolean(busy)} onClick={() => upload(id)} aria-label={busy === id ? undefined : `Upload the recording from ${when}`}>Upload now</ProgressButton>
                  </>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <style jsx>{`
        .rec-saved { display: grid; gap: 8px; margin-top: 16px; }
        .rec-saved h3:focus { outline: none; }
        .rec-saved-said { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
        .rec-saved-said:empty { display: none; }
        ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
        li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; min-height: 56px; }
        li p { display: grid; gap: 2px; margin: 0; min-width: 0; }
        .rec-saved-when { color: var(--ink); font: 600 var(--fs-15)/1.3 var(--font-sans); }
        .rec-saved-act { display: flex; gap: 8px; margin-left: auto; }
        .rec-saved-act .c-btn--secondary { min-width: 116px; }
        /* The small buttons are 36px high; the target is 44. */
        .rec-saved .c-btn { position: relative; }
        .rec-saved .c-btn::after { content: ''; position: absolute; inset: -5px 0; }
      `}</style>
    </section>
  );
}
