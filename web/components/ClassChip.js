import { useEffect, useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { canvasStatus } from '../lib/canvas';
import ShareSheet from './ShareSheet';
import { toasts } from '../lib/toasts';

// One class suggestion for a finished guide: "Add to MGT 300?". At high confidence with one
// plausible class the guide is filed automatically, with a named Undo in the app's toast host (lib/toasts.js),
// which also says "Held for review" and "Shared with …". title: the guide's, for the Undo's name.
export default function ClassChip({ guideId, title, onFiled }) {
  const [suggestion, setSuggestion] = useState(null);
  const [share, setShare] = useState(null);

  useEffect(() => {
    let active = true;
    if (!guideId) return undefined;
    canvasStatus().then(available => {
      if (!available) return;
      apiFetch('/classes/suggest/' + guideId).then(data => {
        const item = data?.suggestion;
        if (!active || !item) return;
        if (item.auto) {
          afterFile(item, true);
        } else setSuggestion(item);
      });
    });
    return () => { active = false; };
  }, [guideId]);

  function afterFile(result, auto) {
    setSuggestion(null);
    onFiled?.(result);
    if (auto) toasts.undo({ title: title || 'This guide', verb: `added to ${result.code}`, onUndo: () => undo(result) });
    if (result.ask_share) setShare(result);
    else if (result.held) toasts.say('Held for review');
  }

  async function accept() {
    const item = suggestion;
    setSuggestion(null);
    const data = await apiFetch('/classes/file', { method: 'POST', body: JSON.stringify({ guide_id: guideId, class_id: item.class_id }) });
    if (data?.class_id) afterFile({ ...item, ...data }, false);
  }

  // The host's Undo (it may be pressed after this page is gone: everything it needs is in `result`).
  async function undo(result) {
    setShare(null);
    await apiFetch('/classes/unfile', { method: 'POST', body: JSON.stringify({ guide_id: guideId, folder_id: result?.previous_folder_id || null }) });
    onFiled?.(null);
  }

  return (
    <>
      {suggestion && (
        <button type="button" className="c-chip class-chip" onClick={accept} data-spot="class-chip">
          <GraduationCap size={16} strokeWidth={1.75} aria-hidden="true" />Add to {suggestion.code}?
        </button>
      )}
      {share && (
        <ShareSheet classId={share.class_id} code={share.code} guideId={guideId} onDone={result => {
          setShare(null);
          if (result.status === 'held') toasts.say('Held for review');
          else if (result.share) toasts.say(`Shared with ${share.code}`);
        }} />
      )}
      <style jsx>{`
        .class-chip { justify-self: start; align-self: start; }
      `}</style>
    </>
  );
}
