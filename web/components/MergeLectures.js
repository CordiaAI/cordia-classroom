import { useEffect, useRef, useState } from 'react';
import { Check, Merge } from 'lucide-react';
import BodyPortal from './BodyPortal';
import { crisisMark } from '../lib/crisisStay.mjs';
import { listLectures, mergeLectures } from '../lib/lectures';
import { guard, still } from '../lib/physics/engine.mjs';
import { MergeMotion } from '../lib/physics/merge.mjs';
import useMover from '../lib/physics/useMover';

function dateLabel(value) {
  return value ? new Date(`${value}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
}

// Picks the other parts of a lecture that was recorded in pieces, then joins them into one
// (POST /api/lectures/merge). Meanwhile the parts are drops of one liquid over the list, which flow together once the
// server has joined them (lib/physics/merge.mjs). Lectures from the same class and the closest dates come first.
export default function MergeLectures({ lecture, folders = [], onMerged, onCancel }) {
  const [others, setOthers] = useState(null);
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancelRef = useRef(null);
  const listRef = useRef(null);
  const canvasRef = useRef(null);
  const drops = useMover(() => new MergeMotion(canvasRef.current));
  const [poured, setPoured] = useState(false); // the drops stand in for the list
  // Left while it was merging: the merged lecture is in the Library, and nothing takes the student there any more.
  const gone = useRef(false);
  const letGo = useRef(null);
  useEffect(() => { gone.current = false; return () => { gone.current = true; letGo.current?.(); }; }, []);
  const folderName = id => folders.find(folder => folder.id === id)?.name || '';

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = event => { if (event.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, busy]);

  useEffect(() => {
    const day = value => new Date(`${value || '1970-01-01'}T12:00:00`).getTime();
    listLectures().then(data => {
      const list = (data?.lectures || []).filter(item => item.id !== lecture.id);
      list.sort((a, b) => (Number(b.folder_id === lecture.folder_id) - Number(a.folder_id === lecture.folder_id))
        || (Math.abs(day(a.lecture_date) - day(lecture.lecture_date)) - Math.abs(day(b.lecture_date) - day(lecture.lecture_date))));
      setOthers(list.slice(0, 30));
    });
  }, [lecture.id]);

  const toggle = id => setPicked(current => (current.includes(id) ? current.filter(item => item !== id) : current.length < 7 ? [...current, id] : current));

  const minutes = item => (item.duration_ms > 60000 ? Math.round(item.duration_ms / 60000) : 0);

  // Every part where it is now, in the order the server joins them (lib/server/lectureLibrary.mjs merge). The lecture
  // this was opened from isn't in the list, so it comes in from above.
  function pour() {
    const list = listRef.current;
    const box = list.getBoundingClientRect();
    const place = item => {
      const row = list.querySelector(`[data-lecture="${CSS.escape(String(item.id))}"]`)?.getBoundingClientRect();
      return row ? { top: Math.max(-row.height, Math.min(box.height, row.top - box.top)), height: row.height } : { top: -70, height: 56 };
    };
    const parts = [lecture, ...others.filter(item => picked.includes(item.id))]
      .sort((a, b) => String(a.lecture_date).localeCompare(String(b.lecture_date)) || String(a.created_at).localeCompare(String(b.created_at)))
      .map(item => ({ title: item.title, sub: [folderName(item.folder_id), dateLabel(item.lecture_date)].filter(Boolean).join(' · '), minutes: minutes(item), ...place(item) }));
    drops().gather(parts, box.width, Math.max(box.height, 150));
    setPoured(true);
  }

  async function merge() {
    const since = crisisMark();
    const moving = !still() && Boolean(guard(() => { pour(); return true; }));
    setBusy(true);
    setError('');
    const result = await mergeLectures([lecture.id, ...picked]);
    if (gone.current) return;
    if (!result?.lecture?.id) {
      setBusy(false);
      if (moving) guard(() => drops().part(() => setPoured(false)), () => setPoured(false));
      setError(result?.detail || "These lectures weren't merged. Try again.");
      return;
    }
    if (!moving) { onMerged(result.lecture, since); return; }
    // It is saved. A click or a key goes straight to it.
    let left = false;
    const leave = () => { if (left) return; left = true; letGo.current(); onMerged(result.lecture, since); };
    letGo.current = () => { window.removeEventListener('pointerdown', leave, true); window.removeEventListener('keydown', leave, true); };
    window.addEventListener('pointerdown', leave, true);
    window.addEventListener('keydown', leave, true);
    guard(() => drops().merge(result.lecture.title || lecture.title, minutes(result.lecture), leave), leave);
  }

  return (
    <BodyPortal>
    <div className="c-scrim" onClick={() => { if (!busy) onCancel(); }}>
      <div className="c-sheet merge-sheet" role="dialog" aria-modal="true" aria-labelledby="merge-title" onClick={event => event.stopPropagation()}>
        <h2 id="merge-title" className="c-section-title">Merge with another part</h2>
        <p className="c-meta merge-note">Pick the other parts of this lecture. They're joined in order into one lecture with new notes, and the separate parts are removed.</p>
        {others === null ? (
          <p className="c-meta" role="status">Loading your lectures…</p>
        ) : !others.length ? (
          <p className="c-meta">There are no other lectures to merge with yet.</p>
        ) : (
          <div className={'merge-stage' + (poured ? ' is-poured' : '')}>
          <ul ref={listRef} className="merge-list">
            {others.map(item => {
              const on = picked.includes(item.id);
              return (
                <li key={item.id} data-lecture={item.id}>
                  <button type="button" className={'merge-row' + (on ? ' is-on' : '')} aria-pressed={on} onClick={() => toggle(item.id)} disabled={busy}>
                    <span className="merge-check" aria-hidden="true">{on && <Check size={14} strokeWidth={2.5} />}</span>
                    <span className="merge-main">
                      <span className="merge-title">{item.title}</span>
                      <span className="c-meta">{[folderName(item.folder_id), dateLabel(item.lecture_date), minutes(item) ? `${minutes(item)} min` : ''].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <canvas ref={canvasRef} className="merge-drops" aria-hidden="true" />
          </div>
        )}
        {error && <p className="merge-error" role="alert">{error}</p>}
        <div className="merge-actions">
          <button ref={cancelRef} type="button" className="c-btn c-btn--secondary" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className="c-btn c-btn--primary" onClick={merge} disabled={busy || !picked.length}>
            <Merge size={18} strokeWidth={1.75} aria-hidden="true" />{busy ? 'Merging and writing notes…' : picked.length ? `Merge ${picked.length + 1} parts` : 'Merge'}
          </button>
        </div>
      </div>
      <style jsx>{`
        .merge-sheet { width: min(520px, 100%); display: grid; gap: 14px; max-height: min(640px, 90vh); }
        .merge-note { margin: 0; }
        .merge-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; overflow: auto; min-height: 0; }
        .merge-stage { position: relative; display: grid; min-height: 0; }
        .merge-list { transition: opacity 180ms var(--ease); }
        .merge-stage.is-poured { min-height: 150px; }
        .is-poured .merge-list { opacity: 0; }
        .merge-drops { position: absolute; top: -24px; left: -24px; pointer-events: none; }
        .merge-row { width: 100%; display: flex; align-items: center; gap: 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-input); background: transparent; color: var(--ink); text-align: left; cursor: pointer; }
        .merge-row.is-on { border-color: var(--olive); background: var(--olive-tint); }
        .merge-check { flex: none; width: 20px; height: 20px; display: grid; place-items: center; border: 1.5px solid var(--toggle-edge); border-radius: 6px; color: var(--on-olive); }
        .is-on .merge-check { background: var(--olive); border-color: var(--olive); }
        .merge-main { display: grid; gap: 2px; min-width: 0; }
        .merge-title { font: 600 0.9375rem/1.3 var(--font-sans); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .merge-error { margin: 0; color: var(--error); font-weight: 600; }
        .merge-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
      `}</style>
    </div>
    </BodyPortal>
  );
}
