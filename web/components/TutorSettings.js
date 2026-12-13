import { useEffect, useRef, useState } from 'react';
import ExplanationPreference from './ExplanationPreference';
import { DEFAULT_TUTOR_VOICE, TUTOR_MODES, TUTOR_VOICES, setTutorMode, setTutorVoice, tutorMode, tutorVoice } from '../lib/tutorPrefs';
import { apiFetch, authorizedFetch } from '../lib/api';
import { PRIVACY_NOTE } from '../lib/voiceMode.mjs';
import SegmentedControl from './SegmentedControl';
import Toggle from './Toggle';
import { CURSOR_SPEEDS, cleanCursorSettings, saveCursorSettings } from '../lib/agentCursor';
import { useProgress } from '../lib/progress';

const SAMPLE_FAILED = "Couldn't play this voice right now. Try again later.";

// Settings › Tutor: how the Tutor works in every chat, and the voice it speaks with in voice mode.
export default function TutorSettings() {
  const [mode, setMode] = useState('');
  const [voice, setVoice] = useState(DEFAULT_TUTOR_VOICE);
  const [status, setStatus] = useState(null);
  const [sample, setSample] = useState({ state: 'idle', message: '' }); // idle | loading | playing | failed
  const audioRef = useRef(null);
  useEffect(() => { setMode(tutorMode()); setVoice(tutorVoice()); }, []);
  useEffect(() => {
    let live = true;
    apiFetch('/billing/status').then(data => { if (live && data && typeof data === 'object') setStatus(data); });
    return () => { live = false; audioRef.current?.pause(); };
  }, []);

  function pick(id) {
    setMode(id);
    setTutorMode(id);
  }

  function pickVoice(id) {
    if (previewOnly) return; // aria-disabled: Free speaks with the browser's own voice, so the choice would change nothing
    setVoice(id);
    setTutorVoice(id);
    audioRef.current?.pause();
    setSample({ state: 'idle', message: '' });
  }

  // "Hear Matilda": the voice saying a fixed sentence (POST /tutor/speak with sample: true), nothing of the student's.
  async function hear() {
    if (sample.state === 'loading') return;
    if (sample.state === 'playing') { audioRef.current?.pause(); return; }
    setSample({ state: 'loading', message: '' });
    let response = null;
    try {
      response = await authorizedFetch('/tutor/speak', {
        method: 'POST', quietLimit: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sample: true, voice }),
      });
    } catch { response = null; }
    if (!response?.ok) {
      setSample({ state: 'failed', message: response?.status === 402 ? "You've used this month's Tutor voice." : SAMPLE_FAILED });
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    const audio = audioRef.current || new Audio();
    audioRef.current = audio;
    const done = () => { URL.revokeObjectURL(url); setSample(current => (current.state === 'playing' ? { state: 'idle', message: '' } : current)); };
    audio.onended = done;
    audio.onpause = done;
    audio.src = url;
    setSample({ state: 'playing', message: '' });
    audio.play().catch(() => { URL.revokeObjectURL(url); setSample({ state: 'failed', message: SAMPLE_FAILED }); });
  }

  const chosen = TUTOR_VOICES.find(item => item.id === voice) || TUTOR_VOICES[0];
  const allowance = status?.features?.voice_characters;
  const paid = Boolean(status?.unlimited) || Number(allowance?.limit) > 0;
  // On Free these voices come with Pro and the trial: the picker is shown, not usable, and the note above says why.
  const previewOnly = Boolean(status) && !paid;
  const left = Number(allowance?.remaining);
  const limit = Number(allowance?.limit);

  return (
    <>
      <div className="c-card settings-card">
        <h2 className="c-section-title">Tutor mode</h2>
        <p className="c-meta settings-note">Used in every chat. The Tutor opens on a new chat each time; earlier ones are under Past chats.</p>
        <SegmentedControl kind="radio" label="Tutor mode" className="tutor-mode-picker">
          {TUTOR_MODES.map(item => (
            <button key={item.id || 'auto'} type="button" role="radio" aria-checked={mode === item.id} onClick={() => pick(item.id)} title={item.detail} data-agent-target={'settings.tutor.mode:' + (item.id || 'auto')}>
              {item.label}
            </button>
          ))}
        </SegmentedControl>
        <p className="c-meta settings-note">{TUTOR_MODES.find(item => item.id === mode)?.detail}</p>
      </div>
      <div className="c-card settings-card">
        <h2 className="c-section-title" id="tutor-voice-title">Voice</h2>
        <p className="c-meta settings-note" id="tutor-voice-note">
          {previewOnly
            ? "How the Tutor sounds in voice mode. On Free it speaks with your browser's own voice; these voices come with Pro and the free trial."
            : 'How the Tutor sounds in voice mode. Start voice mode from the sound wave button in the message box.'}
        </p>
        <SegmentedControl kind="radio" labelledBy="tutor-voice-title" className={`tutor-voice-picker${previewOnly ? ' is-preview' : ''}`} aria-describedby={previewOnly ? 'tutor-voice-note' : undefined}>
          {TUTOR_VOICES.map(item => (
            <button key={item.id} type="button" role="radio" aria-checked={voice === item.id} aria-disabled={previewOnly || undefined} onClick={() => pickVoice(item.id)} title={item.detail} data-agent-target={'settings.tutor.voice:' + item.id}>
              {item.label}
            </button>
          ))}
        </SegmentedControl>
        <p className="c-meta settings-note">{chosen.detail}</p>
        {paid && (
          <div className="tutor-voice-row">
            <button type="button" className="c-btn c-btn--secondary" onClick={hear} data-agent-target="settings.tutor.hear" aria-busy={sample.state === 'loading' || undefined}>
              {sample.state === 'playing' ? 'Stop' : `Hear ${chosen.label}`}
            </button>
            {Number.isFinite(left) && limit > 0 && !status?.unlimited && (
              <span className="c-meta tutor-voice-left">{left.toLocaleString('en-US')} of {limit.toLocaleString('en-US')} voice characters left this month</span>
            )}
          </div>
        )}
        {sample.message && <p className="c-meta settings-note tutor-voice-error" role="alert">{sample.message}</p>}
        <p className="c-meta settings-note">{PRIVACY_NOTE}</p>
      </div>
      <div className="c-card settings-card"><ExplanationPreference /></div>
      <CursorSettings />
      <style jsx>{`
        .settings-note { margin: 0; }
        :global(.tutor-mode-picker) { justify-self: start; flex-wrap: wrap; }
        :global(.tutor-voice-picker) { justify-self: start; flex-wrap: wrap; }
        /* Free: the voices are there to see, not to choose. The buttons stay focusable so a screen reader finds them and the note. */
        :global(.tutor-voice-picker.is-preview) { opacity: .6; }
        :global(.tutor-voice-picker.is-preview > button) { cursor: default; }
        /* At phone width the four voices make two rows of two (never three and one on its own). */
        @media (max-width: 520px) {
          :global(.c-seg.tutor-voice-picker) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); justify-self: stretch; border-radius: var(--r-card); }
          :global(.c-seg.tutor-voice-picker > button) { padding: 0 12px; }
        }
        .tutor-voice-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; }
        .tutor-voice-left { font-variant-numeric: tabular-nums; }
        .tutor-voice-error { color: var(--error); }
      `}</style>
    </>
  );
}

// Settings › Tutor › Cordia's cursor (docs/redesign/AGENT-CURSOR.md, "The student stays in charge", item 4): saved on
// the account with the study settings (lib/agentCursor.js). Off is the same as Instant: no cursor, the place opens.
const SPEED_NOTES = {
  normal: 'Cordia clicks through the app to get there, one step at a time.',
  fast: 'Half the time, with no trail.',
  instant: 'No cursor: each place opens at once, and most get a short highlight.',
};
function CursorSettings() {
  const progress = useProgress();
  const settings = cleanCursorSettings(progress?.prefs?.cursor);
  const change = next => saveCursorSettings({ ...settings, ...next });
  return (
    <div className="c-card settings-card cursor-settings">
      <h2 className="c-section-title" id="cursor-settings-title">Cordia's cursor</h2>
      <p className="c-meta settings-note">When the Tutor opens something, you watch Cordia's own cursor click there. Your own mouse and keys stay yours: any click, key or Esc stops it.</p>
      <Toggle checked={settings.show} onChange={show => change({ show })} label="Show the cursor" description="Off opens each place straight away, like Instant." />
      <div className="cursor-speed">
        <span className="c-toggle-label" id="cursor-speed-title">Speed</span>
        <SegmentedControl kind="radio" labelledBy="cursor-speed-title" className="cursor-speed-picker">
          {CURSOR_SPEEDS.map(item => (
            <button key={item.id} type="button" role="radio" aria-checked={settings.speed === item.id} aria-disabled={!settings.show || undefined} onClick={() => settings.show && change({ speed: item.id })}>
              {item.label}
            </button>
          ))}
        </SegmentedControl>
        <p className="c-meta settings-note">{settings.show ? SPEED_NOTES[settings.speed] : SPEED_NOTES.instant}</p>
      </div>
      <Toggle checked={settings.sound} onChange={sound => change({ sound })} label="Click sound" description="A soft click each time it clicks." disabled={!settings.show || settings.speed === 'instant'} />
      <Toggle checked={settings.captions} onChange={captions => change({ captions })} label="Captions" description="What it's doing, beside the cursor." disabled={!settings.show || settings.speed === 'instant'} />
      <style jsx>{`
        .cursor-settings :global(.settings-note) { margin: 0; }
        .cursor-speed { display: grid; gap: 8px; justify-items: start; }
      `}</style>
    </div>
  );
}
