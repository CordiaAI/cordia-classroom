import { useEffect, useState } from 'react';
import { MessageCircle, Smartphone, X, Brain } from 'lucide-react';
import { apiErrorMessage, apiFetch } from '../lib/api';
import { useDeleteDialog } from './DeleteDialog';

// Settings › Tutor: "What Cordia remembers". One memory shared by the Tutor and the Assistant
// (public.student_memory): things a student shared about themselves that help explain things to them,
// used by Help me remember. Each can be forgotten, or all at once; an Assistant memory is forgotten there too.
const FROM = { tutor: { label: 'From the Tutor', icon: MessageCircle }, assistant: { label: 'From your Assistant', icon: Smartphone } };

export default function MemorySettings() {
  const [memories, setMemories] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [askDelete, deleteDialog] = useDeleteDialog();

  useEffect(() => {
    apiFetch('/memories').then(data => setMemories(Array.isArray(data?.memories) ? data.memories : []));
  }, []);

  async function forget(memory) {
    setBusy(memory.id);
    setError('');
    const data = await apiFetch(`/memories/${memory.id}`, { method: 'DELETE' });
    setBusy('');
    if (Array.isArray(data?.memories)) setMemories(data.memories);
    else setError(apiErrorMessage(data?.detail, 'That wasn’t forgotten. Try again.'));
  }

  async function forgetAll() {
    setBusy('all');
    setError('');
    const data = await apiFetch('/memories', { method: 'DELETE' });
    setBusy('');
    if (Array.isArray(data?.memories)) setMemories(data.memories);
    else setError(apiErrorMessage(data?.detail, 'Your memories weren’t cleared. Try again.'));
  }

  if (memories === null) return null;
  const askForgetAll = () => askDelete({
    title: 'Clear everything Cordia remembers?',
    item: { icon: Brain, name: memories.length === 1 ? '1 memory' : `${memories.length} memories` },
    message: `${memories.some(memory => memory.source === 'assistant') ? 'This includes what your Assistant remembers. ' : ''}This can't be undone.`,
    verb: 'clear', doing: 'Clearing…', onConfirm: forgetAll,
  });
  return (
    <div className="c-card settings-card mem">
      <div className="settings-head">
        <h2 className="c-section-title">What Cordia remembers</h2>
        {memories.length > 0 && (
          <button type="button" className="c-btn c-btn--quiet c-btn--danger mem-clear" disabled={Boolean(busy)} onClick={askForgetAll}>Clear all</button>
        )}
      </div>
      <p className="c-meta mem-note">Things you’ve told the Tutor or your Assistant about yourself, like your goals and interests. Help me remember uses them to make tricks that stick. Cordia is told not to keep health, contact details or other private things.</p>
      {memories.length ? (
        <ul className="mem-list">
          {memories.map(memory => {
            const from = FROM[memory.source] || FROM.tutor;
            return (
              <li key={memory.id} className="mem-row">
                <span className="mem-icon" aria-hidden="true"><from.icon size={20} strokeWidth={1.75} /></span>
                <span className="mem-text">{memory.value}<span className="c-meta mem-from">{from.label}</span></span>
                <button type="button" className="c-icon-btn mem-forget" disabled={busy === memory.id} onClick={() => askDelete({ title: 'Forget this?', item: { icon: Brain, name: memory.value }, message: "This can't be undone.", verb: 'forget', doing: 'Forgetting…', onConfirm: () => forget(memory) })} aria-label={`Forget: ${memory.value}`}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
              </li>
            );
          })}
        </ul>
      ) : <p className="c-meta mem-note">Nothing yet. Tell the Tutor what you’re studying for or what you’re into, and it’ll remember.</p>}
      {error && <p className="retain-action-error" role="alert">{error}</p>}
      {deleteDialog}
      <style jsx>{`
        .mem-note { margin: 0; }
        .mem-list { list-style: none; margin: 0; padding: 0; display: grid; }
        /* Icon, text and Forget share one centre line; every row is the same height at least. */
        .mem-row { display: grid; grid-template-columns: 2.25rem minmax(0, 1fr) 2.75rem; align-items: center; column-gap: 0.75rem; min-height: 3.5rem; padding: 0.375rem 0; }
        .mem-icon { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border-radius: 50%; background: var(--glass-inner); color: var(--olive-ink); }
        .mem-text { display: grid; gap: 0.125rem; min-width: 0; overflow-wrap: anywhere; }
        .mem-from { font-size: 0.8125rem; }
        /* A touch target of 44 px (2.75rem) at the default text size, growing with it. */
        .mem :global(.mem-forget) { justify-self: end; width: 2.75rem; height: 2.75rem; }
      `}</style>
    </div>
  );
}
