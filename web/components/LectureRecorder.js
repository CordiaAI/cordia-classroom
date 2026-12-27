import { useEffect, useMemo, useRef, useState } from 'react';
import { agentAttrs } from '../lib/agentTargets.mjs';
import { Mic, Pause, Play, RefreshCw, Square, Upload } from 'lucide-react';
import { walkthroughEvent } from '../lib/walkthrough';
import { minutesLeftLabel } from '../lib/minutesLeft.mjs';
import { apiFetch, authHeaders, authOnlyHeaders, getUserId, openUpgrade } from '../lib/api';
import { ChunkedRecorder, keepAwake, levelMeter, micPermission, openMicrophone, pickMimeType, recordingSupported, roomVoice } from '../lib/lectureRecorder';
import { ChunkUploader, forgetRecording, holdRecording, isSaving, keepText, unsentRecordings } from '../lib/lectureUploads';
import { dropDraft, readDraft, writeDraft } from '../lib/notesDraft';
import { audioDuration, fileKind, splitAudioFile } from '../lib/lectureFile';
import { fallbackTitle, mergedSegments, transcriptText } from '../lib/lectureText.mjs';
import CordiaLoader from './CordiaLoader';
import StepLine from './StepLine';
import { STOP_RECORDING_EVENT } from '../lib/newSheet';
import MicHelp from './MicHelp';
import SavedRecordings from './SavedRecordings';
import { onStudentReset, storeRemove, studentSet } from '../lib/browserStore.mjs';
import { dropSharedConsent, hasConsent as hasStoredConsent, saveConsent as saveStoredConsent } from '../lib/recordConsent.mjs';
import { classNameDisplay } from '../lib/classLabel';

const NOTES_EVERY_MS = 3 * 60 * 1000;
const AUDIO_ACCEPT = '.mp3,.m4a,.wav,.webm,.ogg,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/webm,audio/ogg';

const UPLOAD_PROBLEMS = {
  unavailable: "Transcription isn't set up on this site yet. Your audio is saved on this device.",
  auth: 'Sign in again to transcribe. Your audio is saved on this device.',
  retrying: 'Connection trouble. Retrying; your audio is saved on this device.',
  limit: "You've used your recording minutes. Still recording and saving here; upgrade and press Stop to transcribe the rest.",
  paused: "You've hit this month's AI limit. Still recording and saving here; it can be transcribed once the limit resets.",
};
const MIC_RETRY_MS = 2000;

// When server transcription isn't set up, the browser's own speech recognition is used instead
// (Apple's in Safari, Google's in Chrome). Free and live, a little less accurate; no audio leaves
// the page through Cordia. It stops on long pauses, so it restarts itself while recording.
function speechRecognition() {
  return typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition || null : null;
}

function clock(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function newRecordingId() {
  const random = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : String(Math.random()).slice(2);
  return `rec_${random.slice(0, 24)}`;
}

// Consent is kept per signed-in account (lib/recordConsent.mjs); with no account id it is never read or saved.
function hasConsent() { try { return hasStoredConsent(localStorage, getUserId()); } catch { return false; } }
function saveConsent() { saveStoredConsent((key, value) => studentSet('local', key, value), getUserId()); }

async function postJson(path, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body), signal: controller.signal });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Lecture recording, start to finish. When the transcript is ready, onDone({ title, transcript, folderId })
// hands it to the New sheet, which builds the guide like any other upload.
// onStatus({ phase, elapsed }) lets the New sheet show a small recording pill while it's minimized.
// owner: the account the sheet belongs to; it stays the recording's even while its sign-in has expired.
export default function LectureRecorder({ owner = '', folders = [], folderId, onFolder, onDone, onActiveChange, onStatus }) {
  const [phase, setPhase] = useState('start'); // start | consent | asking | denied | recording | paused | finishing | stuck | unsupported
  const [consentChecked, setConsentChecked] = useState(false);
  const [usage, setUsage] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [segments, setSegments] = useState([]);
  const [notes, setNotes] = useState([]);
  const [suggested, setSuggested] = useState('');
  const [upload, setUpload] = useState({ waiting: 0, uploading: 0, offline: false, error: null });
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  const recorder = useRef(null);
  const uploader = useRef(null);
  const cleanup = useRef([]);
  const segmentsRef = useRef([]);
  const termsRef = useRef('');
  const notesAt = useRef(NOTES_EVERY_MS);
  const notedUpTo = useRef(0);
  const fileInput = useRef(null);
  const transcriptEnd = useRef(null);
  const speech = useRef(null);       // browser speech recognition, when used
  const speechSeq = useRef(0);
  const speechPending = useRef('');  // words heard but not yet final
  const speechEnded = useRef(null);  // resolves when recognition has stopped
  const source = useRef('recording');
  const [interim, setInterim] = useState('');
  // Guardrails: the microphone is reopened if it drops, so only Stop ends a recording.
  const [micNote, setMicNote] = useState('');
  const [myNotes, setMyNotes] = useState('');
  const myNotesRef = useRef('');
  // The box is never pre-ticked: it is cleared on mount, whenever the consent screen is left or opened, and when the account
  // changes or signs out (this screen can outlive a sign-in); the old shared 'anon' answer is removed.
  useEffect(() => {
    try { dropSharedConsent(localStorage); } catch { /* storage blocked */ }
    return onStudentReset(() => setConsentChecked(false));
  }, []);
  useEffect(() => { if (phase === 'consent') setConsentChecked(false); }, [phase]);
  useEffect(() => {
    const draft = readDraft();
    myNotesRef.current = draft;
    setMyNotes(draft);
    // Notes that belong to a recording still on this device stay with it (with the last words typed), not with the next one.
    if (draft) unsentRecordings(getUserId(), { quietMs: 0 }).then(found => {
      const theirs = found.map(item => item.text).filter(text => text?.notes && draft.startsWith(text.notes)).sort((a, b) => b.notes.length - a.notes.length)[0];
      if (kept.current.id || myNotesRef.current !== draft || !theirs) return;
      if (theirs.notes !== draft) keepText({ ...theirs, notes: draft });
      dropDraft(draft);
      myNotesRef.current = '';
      setMyNotes('');
    }, () => {});
  }, []);
  // This recording, as it is kept on the device while it goes (lib/lectureUploads.js keepText).
  const kept = useRef({ id: '', owner: '', startedAt: 0 });
  const letGo = useRef(null);        // lets go of a recording that has no uploader
  const notesTimer = useRef(0);
  const [closeProblem, setCloseProblem] = useState('');
  const [expired, setExpired] = useState(false); // all transcribed, but the sign-in it is saved under is gone
  const [closing, setClosing] = useState(false);
  const [closed, setClosed] = useState('');       // said on the start screen after "Close, keep …"
  const folderRef = useRef('');
  folderRef.current = folderId || '';
  function newRecording() {
    letGo.current?.();
    letGo.current = null;
    kept.current = { id: newRecordingId(), owner: owner || getUserId() || '', startedAt: Date.now() };
    setClosed('');
    setCloseProblem('');
    storeRemove('session', 'cordiaRecordingsAsked'); // "Later" was about older ones: if this one is cut short, ask again
    return kept.current.id;
  }
  function keep(more = false) {
    const { id, owner: whose, startedAt } = kept.current;
    return keepText({
      recordingId: id, owner: whose, startedAt, segments: segmentsRef.current, notes: myNotesRef.current, folderId: folderRef.current,
      source: source.current, durationMs: Math.round(recorder.current?.elapsed() || segmentsRef.current.at(-1)?.start_ms || 0), more,
    });
  }
  function typeNotes(text) {
    myNotesRef.current = text; setMyNotes(text); writeDraft(text);
    clearTimeout(notesTimer.current);
    notesTimer.current = setTimeout(() => keep(), 300);
  }
  const mic = useRef(null);          // the raw microphone stream
  const voiceRef = useRef(null);     // { stream, context, release } from roomVoice
  const meterOff = useRef(null);
  const reconnecting = useRef(false);
  const attempt = useRef(0);         // the latest press of Record; closing the recorder ends it too
  const gone = useRef(false);        // the recorder was closed: nothing still in progress may build or save
  const active = ['recording', 'paused', 'finishing', 'stuck'].includes(phase);
  const shown = useMemo(() => mergedSegments(segments), [segments]);

  useEffect(() => { onActiveChange?.(active); }, [active, onActiveChange]);
  useEffect(() => { if (active) keep(); }, [folderId]);
  useEffect(() => { onStatus?.({ phase, elapsed }); }, [phase, elapsed]);

  useEffect(() => {
    if (!recordingSupported() || !pickMimeType()) setPhase('unsupported');
    fetch('/api/lectures/usage', { headers: authOnlyHeaders() })
      .then(response => (response.ok ? response.json() : null))
      .then(data => { if (data && typeof data.minutes_left === 'number') setUsage(data); })
      .catch(() => {});
    gone.current = false;
    return () => { gone.current = true; attempt.current += 1; stopEverything(); };
  }, []);

  // A sign-out is about to upload what is here: stop, and hand all of it over (lib/newSheet.js stopRecording).
  const handOver = useRef(null);
  handOver.current = async () => {
    if (!active || (phase === 'finishing' && !recorder.current)) return; // already on its way to a lecture
    setPhase('finishing');
    setStep('Uploading');
    keep();
    const current = recorder.current;
    recorder.current = null;
    await Promise.all([current?.stop(), stopSpeech()]);
    cleanup.current.forEach(fn => fn());
    cleanup.current = [];
    uploader.current?.dispose(); // the upload sends the rest
    await Promise.all([uploader.current?.saved, keep()]);
  };
  useEffect(() => {
    const onStop = event => event.detail.waits.push(handOver.current());
    window.addEventListener(STOP_RECORDING_EVENT, onStop);
    return () => window.removeEventListener(STOP_RECORDING_EVENT, onStop);
  }, []);

  // Class name and its guide titles help the speech model with names and jargon.
  useEffect(() => {
    termsRef.current = '';
    if (!folderId) return;
    const folder = folders.find(item => item.id === folderId);
    apiFetch('/guides?fields=summary&limit=500').then(data => {
      const titles = (data?.guides || []).filter(guide => guide.folder_id === folderId).map(guide => guide.title).filter(Boolean).slice(0, 15);
      termsRef.current = [folder?.name, ...titles].filter(Boolean).join(', ').slice(0, 400);
    });
  }, [folderId]);

  // Warn before leaving the page mid-recording.
  useEffect(() => {
    if (!active) return undefined;
    const warn = event => { event.preventDefault(); event.returnValue = ''; return ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  useEffect(() => { transcriptEnd.current?.scrollIntoView({ block: 'nearest' }); }, [shown.length]);

  // Browser speech: each final phrase becomes a timed segment. Words still pending when
  // recognition ends (Stop, Pause, or Chrome's own restart) are kept too, not dropped.
  function keepPending() {
    const text = speechPending.current.trim();
    speechPending.current = '';
    setInterim('');
    if (!text) return;
    const seq = speechSeq.current++;
    segmentsRef.current = [...segmentsRef.current, { seq, start_ms: Math.round(recorder.current?.elapsed() || segmentsRef.current.at(-1)?.start_ms || 0), text }];
    setSegments(segmentsRef.current);
    keep();
  }

  function startSpeech() {
    const Recognition = speechRecognition();
    const rec = new Recognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';
    rec.onresult = event => {
      let pending = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const text = event.results[i][0].transcript.trim();
        if (!text) continue;
        if (event.results[i].isFinal) {
          const seq = speechSeq.current++;
          segmentsRef.current = [...segmentsRef.current, { seq, start_ms: Math.round(recorder.current?.elapsed() || 0), text }];
          setSegments(segmentsRef.current);
          keep();
        } else pending += `${text} `;
      }
      speechPending.current = pending.trim();
      setInterim(pending.trim());
    };
    rec.onend = () => {
      keepPending();
      speechEnded.current?.();
      if (speech.current === rec && recorder.current && !recorder.current.paused) { try { rec.start(); } catch { /* already running */ } }
    };
    rec.onerror = event => { if (event.error === 'not-allowed') setError('Speech recognition was blocked.'); };
    speech.current = rec;
    try { rec.start(); } catch { /* already running */ }
  }

  // Stops recognition and waits (up to 3 s) for its last words, which arrive as it ends.
  function stopSpeech() {
    const rec = speech.current;
    speech.current = null;
    if (!rec) return Promise.resolve();
    const ended = new Promise(resolve => { speechEnded.current = resolve; setTimeout(resolve, 3000); });
    try { rec.stop(); } catch { /* not running */ }
    return ended.then(() => { speechEnded.current = null; keepPending(); });
  }

  function stopEverything() {
    stopSpeech();
    cleanup.current.forEach(fn => fn());
    cleanup.current = [];
    recorder.current?.stop().catch(() => {});
    uploader.current?.dispose();
    clearTimeout(notesTimer.current);
    keep(); // the last words typed; nothing once it is saved
    letGo.current?.();
    letGo.current = null;
  }

  // Speech-model prompt for a chunk: class terms plus the last ~200 characters said before it.
  function promptFor(seq) {
    const before = mergedSegments(segmentsRef.current.filter(item => item.seq < seq)).map(item => item.text).join(' ').slice(-200);
    return [termsRef.current && `Terms: ${termsRef.current}`, before].filter(Boolean).join('\n');
  }

  function makeUploader(recordingId) {
    return new ChunkUploader({
      recordingId,
      owner: kept.current.owner,
      keepAudio: false, // transcript only: audio is never kept
      getPrompt: promptFor,
      onText: ({ seq, startMs, text }) => {
        if (!text) return undefined;
        segmentsRef.current = [...segmentsRef.current.filter(item => item.seq !== seq), { seq, start_ms: Math.round(startMs), text }];
        setSegments(segmentsRef.current);
        return keep();
      },
      onState: setUpload,
      // Out of minutes: keep recording (audio stays saved here); the banner says what to do.
      onLimit: () => {},
    });
  }

  // `ticked`: the box was just ticked on the consent screen (it counts for this recording even when it can't be kept).
  // Only a real `true` counts: anything else a caller passes, such as a click event, still needs the saved answer.
  async function begin(ticked = false) {
    setError('');
    if (ticked !== true && !hasConsent()) { setConsentChecked(false); setPhase('consent'); return; }
    // The student can close the recorder (or press Record twice) while the browser asks: only the latest press that is
    // still on screen may record, and a microphone that opens for any other is let go.
    const mine = attempt.current += 1;
    const over = () => attempt.current !== mine;
    const permission = await micPermission();
    if (over()) return;
    if (permission === 'denied') { setPhase('denied'); return; }
    setPhase('asking');
    let stream;
    try {
      stream = await openMicrophone();
      if (over()) { stream.getTracks().forEach(track => track.stop()); return; }
    } catch (caught) {
      if (over()) return;
      const blocked = caught?.name === 'NotAllowedError' || caught?.name === 'SecurityError';
      setPhase(blocked ? 'denied' : 'start');
      if (!blocked) setError('No microphone was found.');
      return;
    }
    segmentsRef.current = [];
    setSegments([]);
    setNotes([]);
    notesAt.current = NOTES_EVERY_MS;
    notedUpTo.current = 0;
    source.current = 'recording';
    const useBrowser = usage?.ready === false && Boolean(speechRecognition());
    const recordingId = newRecording();
    uploader.current = useBrowser ? null : makeUploader(recordingId);
    if (useBrowser) letGo.current = holdRecording(recordingId);
    // The teacher's voice, lifted for a room, is what's recorded and what the meter shows.
    const voice = await roomVoice(stream);
    if (over()) { voice.release(); return; }
    watchMic(stream, voice);
    recorder.current = new ChunkedRecorder(voice.stream, { onChunk: chunk => uploader.current?.add(chunk), release: voice.release, onProblem });
    recorder.current.start();
    if (useBrowser) startSpeech();
    cleanup.current.push(() => meterOff.current?.(), keepAwake());
    // A suspended audio graph records silence: if it won't wake, record the microphone directly.
    let suspendedChecks = 0;
    const graphTimer = setInterval(() => {
      const context = voiceRef.current?.context;
      if (!context || !recorder.current || recorder.current.paused) { suspendedChecks = 0; return; }
      if (context.state === 'running') { suspendedChecks = 0; return; }
      context.resume().catch(() => {});
      suspendedChecks += 1;
      if (suspendedChecks >= 3 && mic.current) {
        suspendedChecks = 0;
        const raw = mic.current.clone();
        voiceRef.current = { stream: raw, context: null, release: () => raw.getTracks().forEach(track => track.stop()) };
        recorder.current.replaceStream(raw, voiceRef.current.release);
        meterOff.current?.(); meterOff.current = levelMeter(raw, setLevel);
      }
    }, 3000);
    cleanup.current.push(() => clearInterval(graphTimer));
    const onDevices = () => { if (!mic.current?.getAudioTracks().some(track => track.readyState === 'live')) reconnectMic(); };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevices);
    cleanup.current.push(() => navigator.mediaDevices?.removeEventListener?.('devicechange', onDevices));
    const clockTimer = setInterval(() => {
      const ms = recorder.current?.elapsed() || 0;
      setElapsed(ms);
      if (ms >= notesAt.current) { notesAt.current += NOTES_EVERY_MS; refreshNotes(); }
    }, 250);
    cleanup.current.push(() => clearInterval(clockTimer));
    setPhase('recording');
    walkthroughEvent('recording-started');
  }

  // The microphone in use: its stream, the processed voice and the level meter. A track that
  // ends (unplugged, headset switched, the system took the mic) reopens the microphone.
  function watchMic(stream, voice) {
    mic.current = stream;
    voiceRef.current = voice;
    stream.getAudioTracks().forEach(track => { track.onended = () => { if (mic.current === stream) reconnectMic(); }; });
    meterOff.current?.();
    meterOff.current = levelMeter(voice.stream, setLevel);
  }

  function onProblem(reason) {
    if (reason === 'stream') reconnectMic();
  }

  // Reopens the microphone until it works (every 2 s) while a recording is on. The clock and the
  // chunks carry on; the student sees what's happening instead of a recording that went quiet.
  async function reconnectMic() {
    if (reconnecting.current || !recorder.current) return;
    reconnecting.current = true;
    setMicNote('Microphone disconnected. Reconnecting…');
    while (recorder.current && !recorder.current.stopped) {
      try {
        const stream = await openMicrophone();
        const voice = await roomVoice(stream);
        if (!recorder.current || recorder.current.stopped) { voice.release(); break; }
        watchMic(stream, voice);
        recorder.current.replaceStream(voice.stream, voice.release);
        setMicNote('Microphone reconnected. Still recording.');
        setTimeout(() => setMicNote(note => (note.startsWith('Microphone reconnected') ? '' : note)), 6000);
        break;
      } catch (caught) {
        if (caught?.name === 'NotAllowedError') { setMicNote('The microphone was blocked. Allow it in the browser to keep recording.'); }
        await new Promise(resolve => setTimeout(resolve, MIC_RETRY_MS));
      }
    }
    reconnecting.current = false;
  }

  // Notes for what was said since the last update (plus a little before it for context).
  async function refreshNotes() {
    const recent = mergedSegments(segmentsRef.current).filter(item => item.start_ms >= notedUpTo.current - 30000);
    if (!recent.length) return;
    notedUpTo.current = recent[recent.length - 1].start_ms + 1;
    const data = await postJson('/api/lectures/notes', { segments: recent.map(({ start_ms, text }) => ({ start_ms, text })), classes: folders.map(folder => ({ id: folder.id, name: folder.name })) }, 30000);
    if (Array.isArray(data?.notes) && data.notes.length) {
      setNotes(current => {
        const seen = new Set(current.map(note => note.text.toLowerCase()));
        return [...current, ...data.notes.filter(note => !seen.has(note.text.toLowerCase()))];
      });
    }
    if (data?.class_id) setSuggested(data.class_id);
  }

  function pause() { recorder.current?.pause(); if (speech.current) { const rec = speech.current; try { rec.stop(); } catch { /* not running */ } } setElapsed(recorder.current?.elapsed() || 0); setPhase('paused'); }
  function resume() { recorder.current?.resume(); if (speech.current) { try { speech.current.start(); } catch { /* already running */ } } setPhase('recording'); }

  async function finish() {
    setPhase('finishing');
    setStep('Transcribing the last part');
    keep(); // with how long it ran
    const current = recorder.current;
    const browser = Boolean(speech.current);
    const spoken = stopSpeech();
    if (browser) {
      // Browser speech has no uploads to wait for: wait for its last words, then build.
      await spoken;
      recorder.current = null;
      await current?.stop();
      cleanup.current.forEach(fn => fn());
      cleanup.current = [];
      setLevel(0);
      await build();
      return;
    }
    recorder.current = null;
    await current?.stop();
    cleanup.current.forEach(fn => fn());
    cleanup.current = [];
    setLevel(0);
    await settle();
  }

  // Wait for the last uploads (never forever), then build. If parts are still missing,
  // let the student retry or go ahead with what is transcribed.
  async function settle(timeoutMs = 25000) {
    setExpired(false);
    setCloseProblem('');
    setPhase('finishing');
    setStep('Transcribing the last part');
    const result = await uploader.current?.drained({ timeoutMs });
    if (gone.current) return;
    if (result && !result.ok) { setPhase('stuck'); return; }
    await build();
  }

  async function build() {
    if (gone.current) return;
    const { id: recordingId, owner: whose } = kept.current;
    const transcript = transcriptText(segmentsRef.current);
    if (transcript.length >= 40 && whose && getUserId() !== whose) {
      // The sign-in expired: nothing can be saved to the account now. It is all on this device; Try again saves it.
      setExpired(true);
      setPhase('stuck');
      return;
    }
    if (isSaving(recordingId)) { setPhase('stuck'); return; } // a sign-out's upload is saving it
    setPhase('finishing');
    const partial = Boolean(uploader.current?.pending().length); // "Make guide from what's done"
    const hold = holdRecording(recordingId, { saving: true }); // until the New sheet has it
    if (partial) keep(true);
    uploader.current?.dispose();
    letGo.current?.();
    letGo.current = hold;
    if (transcript.length < 40) {
      if (!partial) forgetRecording(recordingId);
      hold();
      setClosed('');
      setPhase('start');
      setError(segmentsRef.current.length ? 'The recording is too short to make a guide.' : 'Nothing was transcribed. Check the microphone and try again.');
      return;
    }
    setStep('Naming your lecture');
    const named = await postJson('/api/lectures/title', { text: transcript.slice(0, 6000) }, 10000);
    if (gone.current) return;
    const timed = mergedSegments(segmentsRef.current);
    onDone?.({
      title: named?.title || fallbackTitle(),
      transcript,
      folderId: folderId || suggested || '',
      segments: timed.map(({ start_ms, text }) => ({ start_ms, text })),
      durationMs: Math.max(elapsed, timed.length ? timed[timed.length - 1].start_ms + 20000 : 0),
      source: source.current,
      myNotes: myNotesRef.current,
      partial,
      recordingId,
    });
    writeDraft('');
  }

  // Stuck: put it away. The audio, words and notes stay on this device for this account, listed under Record.
  async function closeAndKeep() {
    const { id, owner: whose } = kept.current;
    setCloseProblem('');
    setClosing(true);
    const words = await keep();
    const find = options => unsentRecordings(whose, { quietMs: 0, ...options }).then(found => found.find(item => item.recordingId === id), () => null);
    const here = await find({ includeLive: true });
    const left = uploader.current?.pending() || [];
    if (gone.current) return;
    // Every part of it has to be here before this screen lets go of it.
    if (!here || ((segmentsRef.current.length || myNotesRef.current.trim()) && !words) || !left.every(seq => here.chunks.some(chunk => chunk.seq === seq))) { setClosing(false); setCloseProblem("It couldn't be kept on this device. Leave this open and try again."); return; }
    uploader.current?.dispose();
    uploader.current = null;
    letGo.current?.();
    letGo.current = null;
    kept.current = { id: '', owner: '', startedAt: 0 };
    // The browser lets go of the recording a moment later; only then is it listed.
    for (let i = 0; i < 20 && !(await find()); i += 1) await new Promise(resolve => setTimeout(resolve, 50));
    if (gone.current) return;
    segmentsRef.current = [];
    setSegments([]);
    typeNotes('');
    setExpired(false);
    setClosing(false);
    setClosed(getUserId() === whose ? 'Your recording is kept. Upload it whenever you are ready.' : 'Kept on this device. Sign in again to find it here.');
    setElapsed(0);
    setUpload({ waiting: 0, uploading: 0, offline: false, error: null });
    setPhase('start');
  }

  // Upload recording: split the file, transcribe the pieces in parallel, then the same final steps.
  async function uploadRecording(file) {
    if (!file) return;
    setError('');
    if (!fileKind(file)) { setError('Use an mp3, m4a, wav or webm recording.'); return; }
    attempt.current += 1; // a microphone prompt still up no longer counts
    setPhase('finishing');
    setStep('Reading the recording');
    let pieces;
    try {
      pieces = await splitAudioFile(file, await audioDuration(file));
    } catch {
      setPhase('start');
      setError("This file couldn't be read here. Try an mp3 or wav.");
      return;
    }
    if (gone.current) return;
    segmentsRef.current = [];
    setSegments([]);
    source.current = 'upload';
    uploader.current?.dispose();
    uploader.current = makeUploader(newRecording());
    setStep(pieces.length > 1 ? `Transcribing ${pieces.length} parts` : 'Transcribing');
    pieces.forEach((piece, seq) => uploader.current.add({ seq, ...piece }));
    await settle(Math.max(60000, pieces.length * 15000));
  }

  const minutesLeft = usage?.minutes_left;
  const outOfMinutes = typeof minutesLeft === 'number' && minutesLeft <= 0;
  const suggestion = suggested && suggested !== folderId ? folders.find(folder => folder.id === suggested) : null;
  const problem = upload.error ? UPLOAD_PROBLEMS[upload.error] : upload.offline ? 'Offline. Saving here and uploading when you are back.' : '';

  if (phase === 'unsupported') {
    return <p className="rec-note" role="status">This browser can't record audio. Use Chrome, Edge, Safari or Firefox, or upload a recording.</p>;
  }

  if (phase === 'consent') {
    return (
      <div className="rec">
        <h3 className="c-section-title">Before you record</h3>
        <p className="rec-note">Many schools require the instructor's permission to record a class.</p>
        <label className="rec-check">
          <input type="checkbox" data-agent-wait="wait.record.consent.check" checked={consentChecked} onChange={event => setConsentChecked(event.target.checked)} />
          <span>I have permission to record this lecture</span>
        </label>
        <div className="rec-row">
          <button type="button" className="c-btn c-btn--secondary" onClick={() => { setConsentChecked(false); setPhase('start'); }}>Back</button>
          <button type="button" className="c-btn c-btn--primary" data-agent-wait="wait.record.consent" disabled={!consentChecked} onClick={() => { if (!consentChecked) return; saveConsent(); begin(true); }}><Mic aria-hidden="true" />Continue</button>
        </div>
        <RecorderStyle />
      </div>
    );
  }

  if (phase === 'denied') {
    return (
      <div className="rec">
        <h3 className="c-section-title">Turn the microphone on</h3>
        <MicHelp />
        <p className="rec-note">Click the icon left of the address, then set Microphone to Allow.</p>
        <div className="rec-row">
          <button type="button" className="c-btn c-btn--secondary" onClick={() => setPhase('start')}>Back</button>
          <button type="button" className="c-btn c-btn--primary" onClick={() => begin()}>Try again</button>
        </div>
        <RecorderStyle />
      </div>
    );
  }

  if (phase === 'finishing') {
    const left = upload.waiting + upload.uploading;
    return (
      <div className="rec rec-finishing">
        <CordiaLoader label={step || 'Finishing'} />
        <p className="rec-note" role="status">{problem || (left > 1 && step.startsWith('Transcrib') ? `${step} · ${left} left` : step)}</p>
        {!problem && <StepLine text="Still working. Long recordings take longer." />}
        <RecorderStyle />
      </div>
    );
  }

  if (phase === 'stuck') {
    // The line above it already says that the audio is saved when it names a problem.
    const ready = shown.length ? `${shown.length} part${shown.length === 1 ? ' is' : 's are'} ready.` : '';
    const stuckNote = expired ? 'It is transcribed and saved on this device.' : problem ? ready : `${ready || 'Nothing is transcribed yet.'} The ${ready ? 'rest' : 'audio'} is saved on this device.`;
    return (
      <div className="rec rec-finishing">
        <p className="rec-error" role="alert">{expired ? 'Sign in again to save your lecture.' : problem || "Some of the recording hasn't been transcribed yet."}</p>
        {stuckNote && <p className="rec-note">{stuckNote}</p>}
        <div className="rec-row">
          <button type="button" className="c-btn c-btn--secondary" onClick={() => settle()} disabled={closing}><RefreshCw aria-hidden="true" />Try again</button>
          {shown.length > 0 && !expired && <button type="button" className="c-btn c-btn--primary" onClick={build} disabled={closing}>Make guide from what's done</button>}
        </div>
        <button type="button" className="c-btn c-btn--quiet rec-center" onClick={closeAndKeep} disabled={closing}>{expired ? 'Close, keep it on this device' : 'Close, keep the audio on this device'}</button>
        {closeProblem && <p className="rec-error" role="alert">{closeProblem}</p>}
        <RecorderStyle />
      </div>
    );
  }

  if (phase === 'recording' || phase === 'paused') {
    return (
      <div className="rec">
        <div className="rec-stage c-card">
          <div className="rec-timer" role="timer" aria-live="off">{clock(elapsed)}</div>
          <div className="rec-level" aria-hidden="true"><span style={{ transform: `scaleX(${phase === 'paused' ? 0 : Math.max(0.02, level)})` }} /></div>
          <p className="rec-note" role="status">{phase === 'paused' ? 'Paused' : 'Recording'}</p>
          {problem && <p className="rec-error" role="alert">{problem}</p>}
          {micNote && <p className={micNote.startsWith('Microphone reconnected') ? 'rec-note' : 'rec-error'} role="alert">{micNote}</p>}
          <div className="rec-row">
            {phase === 'paused'
              ? <button type="button" className="c-btn c-btn--secondary" onClick={resume}><Play aria-hidden="true" />Resume</button>
              : <button type="button" className="c-btn c-btn--secondary" onClick={pause}><Pause aria-hidden="true" />Pause</button>}
            <button type="button" className="c-btn c-btn--primary" onClick={finish}><Square aria-hidden="true" />Stop</button>
          </div>
        </div>
        {folders.length > 0 && (
          <div className="rec-class">
            <label className="c-field">
              <span>Class</span>
              <select className="c-select" value={folderId} onChange={event => onFolder?.(event.target.value)}>
                <option value="">None</option>
                {folders.map(folder => <option key={folder.id} value={folder.id}>{classNameDisplay(folder.name)}</option>)}
              </select>
            </label>
            {suggestion && <button type="button" className="c-chip" onClick={() => onFolder?.(suggestion.id)}>Suggested: {suggestion.name}</button>}
          </div>
        )}
        <label className="rec-mine">
          <span>Your notes</span>
          <textarea className="c-input" rows={5} value={myNotes} onChange={event => typeNotes(event.target.value)}
            placeholder="Jot down anything: what the professor stressed, questions, page numbers. They're saved with the lecture." />
        </label>
        <section className="rec-transcript" aria-label="Live transcript" aria-live="polite">
          {shown.length || interim ? shown.map(segment => <p key={segment.seq} id={`rec-at-${segment.start_ms}`}>{segment.text}</p>) : <p className="rec-note">The transcript appears here a few seconds behind.</p>}
          {interim && <p className="rec-interim">{interim}</p>}
          <span ref={transcriptEnd} />
        </section>
        {notes.length > 0 && (
          <section className="rec-notes" aria-label="Notes so far">
            <h3 className="c-section-title">Notes so far</h3>
            <ul>
              {notes.map((note, index) => (
                <li key={index} className={`rec-note-item is-${note.kind}`}>
                  <a href={`#rec-at-${note.at_ms}`} className="c-meta">{clock(note.at_ms)}</a>
                  <span>{note.kind === 'exam' ? 'On the exam: ' : ''}{note.text}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <RecorderStyle />
      </div>
    );
  }

  // Start (and "asking" while the browser shows its microphone prompt)
  return (
    <div className="rec">
      <button type="button" className="rec-start" data-spot="rec-start" {...agentAttrs('record.start', outOfMinutes ? 'wait.upgrade.record' : phase === 'asking' ? 'wait.record.mic' : '')} onClick={outOfMinutes ? () => openUpgrade({ feature: 'lecture_minute' }) : () => begin()} disabled={phase === 'asking'}>
        <Mic aria-hidden="true" />
        <span>{phase === 'asking' ? 'Allow the microphone' : 'Record'}</span>
      </button>
      {typeof minutesLeft === 'number' && <p className="rec-note rec-center">{outOfMinutes ? 'No recording minutes left this month' : minutesLeftLabel(minutesLeft)}</p>}
      {usage && usage.ready === false && (speechRecognition()
        ? <p className="rec-note rec-center">Transcribed by your browser's speech recognition.</p>
        : <p className="rec-error">Transcription isn't set up on this site yet.</p>)}
      <div className="rec-row rec-center">
        <button type="button" className="c-btn c-btn--secondary" onClick={() => fileInput.current?.click()} disabled={outOfMinutes || usage?.ready === false}><Upload aria-hidden="true" />Upload recording</button>
        <input ref={fileInput} type="file" accept={AUDIO_ACCEPT} hidden onChange={event => { uploadRecording(event.target.files?.[0]); event.target.value = ''; }} />
      </div>
      {error && <p className="rec-error" role="alert">{error}</p>}
      {closed && <p className="rec-note rec-center" role="status">{closed}</p>}
      <SavedRecordings takeFocus={Boolean(closed)} />
      <RecorderStyle />
    </div>
  );
}

function RecorderStyle() {
  return (
    <style jsx global>{`
      .rec { display: grid; gap: 16px; }
      .rec-center { justify-self: center; text-align: center; }
      .rec-row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
      .rec-note { margin: 0; font-variant-numeric: tabular-nums; color: var(--muted); font: 500 var(--fs-15)/var(--lh-body) var(--font-sans); }
      .rec-error { margin: 0; color: var(--error); font: 600 var(--fs-15)/var(--lh-body) var(--font-sans); text-align: center; }
      .rec-check { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; color: var(--ink); font: 500 var(--fs-15)/1.5 var(--font-sans); cursor: pointer; }
      .rec-check input { width: 20px; height: 20px; accent-color: var(--olive); }
      .rec-start { display: grid; justify-items: center; align-content: center; gap: 8px; justify-self: center; width: 128px; height: 128px; border: 0; border-radius: 50%; background: var(--olive); color: var(--on-olive); font: 600 var(--fs-15)/1 var(--font-sans); cursor: pointer; box-shadow: var(--shadow-card); transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
      .rec-start svg.lucide { color: var(--on-olive); width: 28px; height: 28px; }
      .rec-start:disabled { opacity: 1; cursor: default; }
      @media (hover: hover) { .rec-start:not(:disabled):hover { box-shadow: var(--primary-glow); } }
      .rec-start:active { transform: scale(.98); }
      .rec-stage { display: grid; justify-items: center; gap: 16px; padding: 20px; }
      .rec-timer { font: 600 var(--fs-40)/1 var(--font-display); font-variant-numeric: tabular-nums; letter-spacing: var(--track-title); color: var(--ink); }
      .rec-level { width: min(280px, 100%); height: 8px; border-radius: var(--r-pill); background: var(--hairline); overflow: hidden; }
      .rec-level span { display: block; height: 100%; background: var(--olive-ink); transform-origin: left center; transition: transform 80ms linear; }
      .rec-class { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; }
      .rec-class .c-field { flex: 1 1 200px; }
      .rec-mine { display: grid; gap: 6px; }
      .rec-mine span { font: 600 var(--fs-15)/1.3 var(--font-sans); color: var(--ink); }
      .rec-mine textarea { min-height: 120px; resize: vertical; }
      .rec-transcript { max-height: 220px; overflow: auto; padding: 16px 20px; border: 1px solid var(--hairline); border-radius: var(--r-row); background: var(--surface-card); }
      .rec-transcript p { margin: 0 0 8px; color: var(--ink); font: 500 var(--fs-15)/var(--lh-body) var(--font-sans); }
      .rec-transcript p.rec-interim { color: var(--muted); }
      .rec-notes ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 8px; }
      .rec-note-item { display: flex; gap: 8px; align-items: baseline; color: var(--ink); font: 500 var(--fs-15)/var(--lh-body) var(--font-sans); }
      .rec-note-item.is-heading span { font-weight: 600; }
      .rec-note-item a { flex: 0 0 auto; text-decoration: none; }
      .rec-finishing { justify-items: center; padding: 32px 0; }
      .rec-finishing p, .rec-center { text-align: center; text-wrap: balance; }
      @media (prefers-reduced-motion: reduce) { .rec-level span { transition: none; } .rec-start { transition: none; } }
    `}</style>
  );
}
