import { useEffect, useState } from 'react';
import { apiErrorMessage, apiFetch } from '../lib/api';
import ProgressButton from './ProgressButton';
import { EXPLAIN_FORMATS, explainFormat } from '../lib/explainFormats.mjs';
import { useLearningStyle } from '../lib/learningStyle';

// The format half of the setting: one choice, saved as soon as it is picked.
function ExplainFormats() {
  const { learningStyle, saveStyle } = useLearningStyle();
  const [pending, setPending] = useState(undefined); // the choice being saved
  const [error, setError] = useState('');
  if (learningStyle && !learningStyle.enabled) return null; // formats are turned off
  // While loading the chips hold their place with none pressed, so nothing jumps or flips when the answer lands.
  const chosen = learningStyle ? explainFormat(pending === undefined ? learningStyle.style : pending) : null;

  async function choose(id) {
    if (!chosen || pending !== undefined || id === chosen.id) return;
    setPending(id);
    setError('');
    const data = await saveStyle(id);
    setPending(undefined);
    if (!data?.enabled) setError(apiErrorMessage(data?.detail, 'Could not save. Please try again.'));
  }

  return (
    <div className="explain-formats">
      <div className="c-chips" role="group" aria-label="Format">
        {EXPLAIN_FORMATS.map(format => (
          <button key={format.label} type="button" className="c-chip" aria-pressed={chosen?.id === format.id} aria-disabled={!chosen} onClick={() => choose(format.id)}>{format.label}</button>
        ))}
      </div>
      <p className="c-meta" role="status">{chosen ? chosen.hint : '\u00a0'}</p>
      {error && <p className="c-meta" role="alert">{error}</p>}
    </div>
  );
}

// "How should I explain things?": a format (full view only) and the student's own words.
export default function ExplanationPreference({ compact = false, onSaved }) {
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [status, setStatus] = useState('loading');

  useEffect(() => {
    let active = true;
    apiFetch('/explanation-preference').then(data => {
      if (!active) return;
      const value = typeof data?.text === 'string' ? data.text : '';
      setText(value);
      setSaved(value);
      setStatus('ready');
    });
    return () => { active = false; };
  }, []);

  async function save(event) {
    event.preventDefault();
    setStatus('saving');
    const data = await apiFetch('/explanation-preference', { method: 'PUT', body: JSON.stringify({ text }) });
    if (typeof data?.text === 'string') {
      setText(data.text);
      setSaved(data.text);
      setStatus('saved');
      onSaved?.();
    } else {
      setStatus(apiErrorMessage(data?.detail, 'Could not save. Please try again.'));
    }
  }

  const changed = text.trim() !== saved.trim();
  return (
    <form className={`explain-preference${compact ? ' compact' : ''}`} onSubmit={save}>
      {compact
        ? <label htmlFor="explain-preference-tutor">How should I explain things?</label>
        : <><h2 className="c-section-title">How should I explain things?</h2><ExplainFormats /></>}
      <textarea
        id={compact ? 'explain-preference-tutor' : 'explain-preference'}
        value={text}
        onChange={event => { setText(event.target.value); if (status === 'saved') setStatus('ready'); }}
        aria-label={compact ? undefined : 'How should I explain things? In your own words'}
        placeholder="In your own words, such as: simple words, one step at a time"
        data-agent-target="settings.explain-style"
        maxLength={500}
        rows={compact ? 3 : 4}
        disabled={status === 'loading'}
      />
      <div className="explain-preference-actions">
        <small className="c-meta" role={status === 'saved' || !['ready', 'loading', 'saving'].includes(status) ? 'status' : undefined}>{status === 'saved' ? 'Saved' : !['ready', 'loading', 'saving'].includes(status) ? status : `${text.length}/500`}</small>
        <ProgressButton type="submit" data-agent-target="settings.explain-style.save" busy={status === 'saving'} busyLabel="Saving" done={status === 'saved'} doneLabel="Saved" disabled={status === 'loading' || !changed}>Save</ProgressButton>
      </div>
    </form>
  );
}
