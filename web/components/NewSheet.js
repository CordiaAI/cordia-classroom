import { useEffect, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';
import { useRouter } from 'next/router';
import {
  ArrowLeft, Brain, Check, ClipboardPaste, FileImage, FileText, FolderPlus, Layers, Link as LinkIcon, Mic, Minimize2, NotebookPen, PencilRuler, Presentation, Sparkles, Upload, X,
} from 'lucide-react';
import { apiErrorMessage, apiFetch, getUserId } from '../lib/api';
import { crisisMark, mayLeave } from '../lib/crisisStay.mjs';
import { sayKept } from '../lib/toasts';
import { loadFolders } from '../lib/folders';
import { classLoadResult } from '../lib/sheetClass.mjs';
import { unsupportedFileMessage, useFileDropZone } from '../lib/fileDrop';
import { UPLOAD_ACCEPT } from '../lib/uploadTypes.mjs';
import { dismissGuideJob, startGuideJob, useGuideJobs } from '../lib/guideJobs';
import { newGuideHref } from '../lib/checkYourself';
import { MAX_SOURCE_CHARS, baseName, combinedPages, combinedSource, extractFileText, fileKey, generateAndSave, newRequestId, titleFor } from '../lib/guideCreate';
import { END_SHEET_EVENT, NEW_SHEET_EVENT } from '../lib/newSheet';
import { SAMPLE_GUIDE, SAMPLE_HEADINGS } from '../lib/sampleGuide';
import { walkthroughEvent } from '../lib/walkthrough';
import { onStudentReset } from '../lib/browserStore.mjs';
import { lastGuide } from '../lib/userStore';
import LectureRecorder from './LectureRecorder';
import CordiaLoader from './CordiaLoader';
import StepLine from './StepLine';
import { sensibleTitle } from '../lib/noteMeta.mjs';
import { forgetRecording, holdRecording } from '../lib/lectureUploads';
import { localDate, saveLecture, saveTranscriptNote } from '../lib/lectures';
import { askExtension, extensionCan, extensionReady, isYoutubeUrl, transcriptParagraphs } from '../lib/extensionBridge';
import { isQuizletUrl } from '../lib/quizletImport';
import { classNameDisplay } from '../lib/classLabel';

const MAX_FILES = 5;
// What the build card shows while a guide is written: the real stages, not fragments of the source.
const BUILD_STEPS = ['Reading your material', 'Finding the key ideas', 'Writing questions and answers', 'Making flashcards'];
const STEP_MS = 7000;

// Said under the field when Create is pressed too early.
const NEEDS = {
  paste: 'Add a sentence or two to build from.',
  link: 'Paste a full link, starting with https://',
  upload: 'Choose a file to build from.',
};

const AUDIO_FILE = /\.(mp3|m4a|wav|webm|ogg|aac)$/i;

export const NEW_OPTIONS = [
  { mode: 'upload', label: 'Upload', icon: Upload },
  { mode: 'paste', label: 'Paste', icon: ClipboardPaste },
  { mode: 'link', label: 'Link', icon: LinkIcon },
  { mode: 'record', label: 'Record', icon: Mic },
];

const FORMATS = [
  { label: 'PDF', icon: FileText },
  { label: 'DOCX', icon: FileText },
  { label: 'PPTX', icon: Presentation },
  { label: 'Image', icon: FileImage },
];

// Study tools made from what's already in Classroom: a quiz on the last guide, cards, practice, a note; and a class.
// A note is a guide with no material yet: the student's own notes, opened straight away.
function MakeOptions({ onGo, onNote, busy }) {
  const guide = lastGuide();
  const items = [
    { label: 'Quiz', icon: Brain, href: guide ? `/quiz/${encodeURIComponent(guide.id)}` : '/library' },
    { label: 'Flashcards', icon: Layers, href: '/create' },
    { label: 'Practice', icon: PencilRuler, href: '/library?tab=practice' },
    { label: 'Note', icon: NotebookPen, note: true, event: 'note-created', spot: 'new-note' },
    { label: 'Class', icon: FolderPlus, href: '/library?add=class' },
  ];
  return (
    <section className="new-make" aria-labelledby="new-make-title">
      <h3 id="new-make-title" className="c-meta new-make-title">Or make a new</h3>
      <div className="new-make-row">
        {items.map(item => (
          <button key={item.label} type="button" className="new-make-btn" data-spot={item.spot} disabled={busy} onClick={() => { if (item.event) walkthroughEvent(item.event); if (item.note) onNote(); else onGo(item.href); }}>
            <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />{item.label}
          </button>
        ))}
      </div>
      <style jsx>{`
        .new-make { display: grid; gap: 8px; margin-top: 16px; }
        .new-make-title { margin: 0; font-weight: 600; }
        .new-make-row { display: grid; grid-template-columns: repeat(5, minmax(0, auto)); gap: 8px; }
        .new-make-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 48px; padding: 0 10px; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--card); color: var(--ink); font: 600 0.875rem/1 var(--font-sans); cursor: pointer; transition: border-color var(--dur); }
        .new-make-btn:hover { border-color: var(--olive); }
        .new-make-btn:disabled { opacity: .6; cursor: default; }
        .new-make-btn :global(.lucide) { color: var(--olive-ink); }
        @media (max-width: 520px) { .new-make-row { grid-template-columns: repeat(2, minmax(0, 1fr)); } .new-make-btn:last-child { grid-column: 1 / -1; } }
      `}</style>
    </section>
  );
}

// The four big ways in. Used by the sheet and by the first-run screen.
export function NewOptions({ onPick, onSample }) {
  return (
    <div className="new-options" data-spot="new-options">
      {NEW_OPTIONS.map(option => (
        <button key={option.mode} type="button" className="new-option" data-agent-target={'newsheet.mode:' + option.mode} onClick={() => onPick(option.mode)}>
          <option.icon size={28} strokeWidth={1.75} aria-hidden="true" />
          <span>{option.label}</span>
        </button>
      ))}
      {onSample && (
        <button type="button" className="new-sample" onClick={onSample}>
          <Sparkles size={20} strokeWidth={1.75} aria-hidden="true" />Try a sample
        </button>
      )}
      <style jsx>{`
        .new-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        .new-option { display: grid; justify-items: center; align-content: center; gap: 10px; min-height: 128px; padding: 16px; border: 1px solid var(--line); border-radius:var(--r-card); background: var(--card); color: var(--ink); font:600 1.0625rem/1 var(--font-sans); cursor: pointer; transition: border-color var(--dur), transform var(--dur); }
        .new-option:hover { border-color: var(--olive); }
        .new-option:active { transform: scale(.98); }
        .new-option :global(.lucide) { color: var(--olive-ink); }
        .new-sample { grid-column: 1 / -1; display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 52px; border: 1px dashed var(--olive); border-radius:var(--r-card); background: var(--olive-tint); color: var(--ink); font:600 0.9375rem/1 var(--font-sans); cursor: pointer; }
      `}</style>
    </div>
  );
}

async function readLink(url) {
  const response = await fetch(url, { mode: 'cors' });
  if (!response.ok) throw new Error('unreadable');
  const type = response.headers.get('content-type') || '';
  if (/pdf|officedocument|msword|presentation/.test(type)) {
    const blob = await response.blob();
    const name = decodeURIComponent(url.split('/').pop()?.split('?')[0] || 'Linked file');
    return { title: baseName(name), name, ...(await extractFileText(new File([blob], name, { type }))) };
  }
  const body = await response.text();
  if (/html/.test(type)) {
    const doc = new DOMParser().parseFromString(body, 'text/html');
    doc.querySelectorAll('script, style, noscript, nav, footer, header, aside, form').forEach(node => node.remove());
    const main = doc.querySelector('main, article') || doc.body;
    const text = (main?.innerText || main?.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    return { title: doc.title || new URL(url).hostname, text };
  }
  return { title: new URL(url).hostname, text: body };
}

function recClock(ms) {
  const total = Math.floor((Number(ms) || 0) / 1000);
  const hours = Math.floor(total / 3600);
  const pad = value => String(value).padStart(2, '0');
  return hours ? `${hours}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}` : `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

// inApp: false on a public page, where the sheet stays only for a recording in progress (pages/_app.js).
export default function NewSheet({ inApp = true }) {
  const router = useRouter();
  const jobs = useGuideJobs();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('');
  const [files, setFiles] = useState([]);
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [folders, setFolders] = useState([]);
  const [classState, setClassState] = useState('loading'); // loading | ready | failed (see lib/sheetClass.mjs)
  const [folderId, setFolderId] = useState('');
  const [status, setStatus] = useState('idle'); // idle | reading | building | note
  const [error, setError] = useState('');
  // Set when Create is pressed before there is anything to build from: says what is missing, in the sheet.
  const [needs, setNeeds] = useState(false);
  const [buildTitle, setBuildTitle] = useState('');
  const [step, setStep] = useState(0);
  const [jobId, setJobId] = useState(null);
  const [recording, setRecording] = useState(false);
  // While recording, the sheet can shrink to a pill under the header so notes can be taken anywhere.
  const [minimized, setMinimized] = useState(false);
  const [recStatus, setRecStatus] = useState({ phase: '', elapsed: 0 });
  const folderIdRef = useRef('');
  folderIdRef.current = folderId;
  const fileInput = useRef(null);
  const dropRef = useRef(null);
  const sheetRef = useRef(null);
  const openerRef = useRef(null);
  const recordingRef = useRef(false);
  recordingRef.current = recording;
  const statusRef = useRef('idle');
  statusRef.current = status;
  // Escape's listener outlives many renders, so it calls the latest close(): an old one thinks nothing is recording.
  const closeRef = useRef(close);
  closeRef.current = close;
  // Reading, saving and note-making take a while, and the sheet can be closed and used again meanwhile (to record, say).
  // Each takes a turn; once the sheet has moved on, its result must not change what the sheet shows now.
  const turn = useRef(0);
  // What was asked for before its turn starts: Create pressed elsewhere (the class list loads first), or a recording's Finish.
  const askedAt = useRef(null);
  function takeTurn() {
    const mine = turn.current += 1;
    const left = () => turn.current !== mine;
    left.since = askedAt.current ?? crisisMark(); // a 988 reply from here on keeps the student where they are (lib/crisisStay.mjs)
    askedAt.current = null;
    return left;
  }
  function recorderStatus(next) {
    if (next.phase === 'finishing') askedAt.current ??= crisisMark(); // Finish was pressed: writing the last part down takes a while
    else askedAt.current = null;
    setRecStatus(next);
  }
  // Whose sheet this is. What was begun under one account is never saved under another; the same one signing in again is fine.
  const owner = useRef('');
  const someoneElse = who => { const now = getUserId(); return Boolean(now) && now !== who; };
  // Opens what was just made. A recording started meanwhile stays put, and keeps the student on this page.
  async function openMade(href, left) {
    if (recordingRef.current) { if (!left()) setStatus('idle'); return; }
    if (!left()) { reset(); setOpen(false); }
    if (!await mayLeave(left.since)) sayKept();
    else if (!recordingRef.current) router.push(href);
  }
  // The name an opened-with text comes with (an imported Doc), used instead of a made-up one.
  const pasteTitleRef = useRef('');
  const [notice, setNotice] = useState(''); // said in the sheet; above the pasted text, outside its label, in Paste (an import that came in only in part)
  // Opened to build straight away (the composer's "make a guide"): Create runs once the files,
  // link or text are in, through the same steps as pressing it.
  const [autoCreate, setAutoCreate] = useState(false);

  useEffect(() => {
    function onOpen(event) {
      openerRef.current = document.activeElement;
      setOpen(true);
      // Mid-recording, New (or Record, or a dropped file) just brings the recorder back: switching
      // mode would unmount it and end the recording.
      if (recordingRef.current) { setMinimized(false); return; }
      // A build card on show stays, and so does the work behind it.
      if (statusRef.current !== 'building') { turn.current += 1; setStatus('idle'); }
      owner.current = getUserId() || owner.current;
      setMode(event.detail?.mode || '');
      setError('');
      setNotice(event.detail?.notice || '');
      if (event.detail?.files?.length) addFiles(event.detail.files);
      if (event.detail?.text) { setText(event.detail.text); pasteTitleRef.current = event.detail.title || ''; }
      if (event.detail?.url) setUrl(event.detail.url);
      setFolderId(event.detail?.folderId ? String(event.detail.folderId) : '');
      setAutoCreate(Boolean(event.detail?.create));
      askedAt.current = event.detail?.create ? crisisMark() : null;
      walkthroughEvent('new-opened');
    }
    window.addEventListener(NEW_SHEET_EVENT, onOpen);
    return () => window.removeEventListener(NEW_SHEET_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!autoCreate || !open || status !== 'idle' || classState === 'loading') return; // held until the class is checked
    setAutoCreate(false);
    if (mode === 'upload' ? files.length > 0 : mode === 'link' ? /^https?:\/\/\S+\.\S+/.test(url.trim()) : text.trim().length >= 10) create();
    else askedAt.current = null;
  }, [autoCreate, open, status, mode, files, url, text, classState]);

  useEffect(() => { setNeeds(false); }, [mode]);

  // Signed out, or another account signed in: the sheet goes with everything else of the student's. A recording goes on when
  // only the sign-in is gone (it expired: the recorder asks them to sign in again). It ends for another account, and for a
  // sign-out on purpose (endNewSheet).
  useEffect(() => {
    owner.current = getUserId();
    const end = () => { turn.current += 1; setRecording(false); reset(); setOpen(false); };
    const offReset = onStudentReset(() => {
      if (!recordingRef.current || someoneElse(owner.current)) end();
      owner.current = getUserId() || owner.current;
    });
    window.addEventListener(END_SHEET_EVENT, end);
    return () => { offReset(); window.removeEventListener(END_SHEET_EVENT, end); };
  }, []);

  useEffect(() => { if (!inApp && open && !recordingRef.current) closeRef.current(); }, [inApp]);

  // The sheet closes when a recording ends (it becomes a lecture), so the pill never outlives it.
  useEffect(() => { if (!open) setMinimized(false); }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setClassState('loading');
    const settle = data => {
      if (!live) return;
      // Never start on a class the student doesn't own; if the list can't load, the server decides.
      const result = classLoadResult(folderIdRef.current, data);
      setFolders(result.folders);
      setFolderId(result.folderId);
      setClassState(result.state);
    };
    loadFolders().then(settle, () => settle(null));
    const onKey = event => { if (event.key === 'Escape') closeRef.current(); };
    window.addEventListener('keydown', onKey);
    sheetRef.current?.querySelector('button, input, textarea')?.focus();
    return () => { live = false; window.removeEventListener('keydown', onKey); };
  }, [open, mode]);

  // The steps move on while the guide is written; the last one stays until it is saved.
  useEffect(() => {
    if (status !== 'building') return undefined;
    const timer = setInterval(() => setStep(current => Math.min(BUILD_STEPS.length - 1, current + 1)), mode === 'sample' ? 1500 : STEP_MS);
    return () => clearInterval(timer);
  }, [status, mode]);

  // Land on the new guide when it is ready, if the sheet is still open.
  useEffect(() => {
    if (!jobId) return;
    const job = jobs.find(item => item.id === jobId);
    if (!job || job.status === 'running') return;
    if (job.status === 'done') {
      dismissGuideJob(job.id);
      reset();
      setOpen(false);
      walkthroughEvent('guide-ready');
      // A 988 reply showed while it was building: the guide waits in the Library (lib/crisisStay.mjs).
      mayLeave(job.since).then(may => { if (may) router.push(newGuideHref(job.guideId)); else sayKept(); });
    } else {
      setStatus('idle');
      setError(job.error || 'This guide could not be built.');
      setJobId(null);
      dismissGuideJob(job.id);
    }
  }, [jobs, jobId]);

  const dropActive = useFileDropZone({
    enabled: open && status === 'idle' && !recording,
    priority: 5,
    getElement: () => dropRef.current || sheetRef.current,
    onFiles: picked => { setMode('upload'); addFiles(picked); },
  });

  function reset() {
    pasteTitleRef.current = '';
    setMode(''); setFiles([]); setText(''); setUrl(''); setStatus('idle'); setError(''); setNeeds(false); setNotice(''); setBuildTitle(''); setStep(0); setJobId(null);
  }

  function close() {
    // A recording in progress is never thrown away by a stray click or Escape: the sheet minimizes.
    if (recording) { setMinimized(true); return; }
    turn.current += 1;
    setOpen(false);
    // A guide still building keeps going in the background (top-right indicator).
    if (status !== 'building') reset();
    else { setStatus('idle'); setJobId(null); setBuildTitle(''); setStep(0); setMode(''); }
    openerRef.current?.focus?.();
  }

  function addFiles(list) {
    const problems = [];
    const readable = Array.from(list || []).filter(file => {
      if (AUDIO_FILE.test(file.name) || /^audio\//.test(file.type)) { problems.push('For audio, use Record, then Upload recording.'); return false; }
      const unsupported = unsupportedFileMessage(file);
      if (unsupported) problems.push(unsupported);
      return !unsupported;
    });
    setFiles(current => {
      const seen = new Set(current.map(fileKey));
      const merged = [...current, ...readable.filter(file => !seen.has(fileKey(file)))];
      if (merged.length > MAX_FILES) problems.push(`Up to ${MAX_FILES} files.`);
      return merged.slice(0, MAX_FILES);
    });
    setError([...new Set(problems)].join(' '));
  }

  // Create stays pressable while there is nothing to build from, so a press explains why and keeps focus in
  // the sheet (a disabled button would drop it to the page).
  function needMore() {
    setNeeds(true);
    sheetRef.current?.querySelector(mode === 'upload' ? '.new-drop' : 'textarea, input[type="url"]')?.focus();
  }

  async function create() {
    if (classState === 'loading') return; // every path waits for the class list, not just the button
    setError('');
    setNeeds(false);
    setStatus('reading');
    const left = takeTurn();
    const who = owner.current;
    try {
      let source = '';
      let title = '';
      let sourceTitle = '';
      let sourceType = 'pasted_text';
      let sourceUrl = '';
      let sourcePages = [];
      if (mode === 'upload') {
        const items = [];
        for (const file of files) items.push({ key: fileKey(file), name: file.name, ...(file.readText === undefined ? await extractFileText(file) : { text: file.readText, pages: file.readPages }) });
        source = combinedSource(items);
        sourcePages = combinedPages(items);
        title = items.map(item => baseName(item.name)).join(' + ').slice(0, 120);
        sourceTitle = items.map(item => item.name).join(', ').slice(0, 300);
        sourceType = 'file';
      } else if (mode === 'link') {
        const href = url.trim();
        // A Quizlet set becomes cards, not a guide: open it in the card editor's importer.
        if (isQuizletUrl(href)) {
          const may = await mayLeave(left.since);
          if (left()) return; // closed or reopened meanwhile, perhaps to record
          if (!may) { setStatus('idle'); return; } // the link stays in the sheet
          setOpen(false);
          reset();
          router.push(`/create?import=quizlet&url=${encodeURIComponent(href)}`);
          return;
        }
        let read;
        if (isYoutubeUrl(href)) {
          // YouTube turns servers away, so the extension reads the transcript in the student's browser.
          if (!extensionCan('youtube')) {
            throw new Error(extensionReady()
              ? 'Update the Cordia Chrome extension to read YouTube videos, then try again.'
              : 'YouTube videos are read through the Cordia Chrome extension. Add it, then try again.');
          }
          read = await askExtension('importYoutube', href, 75000);
          read.text = `Video: ${read.title}${read.channel ? ` (${read.channel})` : ''}\n\n${transcriptParagraphs(read.text)}`;
          sourceType = 'video';
        } else {
          try { read = await readLink(href); } catch { throw new Error("Can't read this link. Try Upload or Paste."); }
          sourceType = 'webpage';
        }
        source = read.text;
        if (read.pages) sourcePages = combinedPages([read]);
        title = read.title.slice(0, 120);
        sourceTitle = read.title.slice(0, 300);
        sourceUrl = href;
      } else {
        source = text.trim();
        title = pasteTitleRef.current.slice(0, 120) || (source.length >= 10 ? await titleFor(source) : '') || 'Pasted notes';
        sourceTitle = title;
      }
      if (someoneElse(who)) return;
      startBuild({ source, title, sourceTitle, sourceType, sourceUrl, folderId, sourcePages, since: left.since }, left());
    } catch (caught) {
      if (left()) return;
      setStatus('idle');
      setError(caught.message || 'Something went wrong.');
    }
  }

  // Same build card for every source: the guide's name and the steps as it is written.
  // `quiet`: the sheet has moved on, so the guide builds at the top right only.
  function startBuild({ source, title, sourceTitle, sourceType, sourceUrl = '', folderId: classId = '', sourcePages = [], onSettled, since }, quiet = false) {
    if (source.trim().length < 10) throw new Error('Not enough text to build a guide.');
    if (source.length > MAX_SOURCE_CHARS) throw new Error(`Too long: ${source.length.toLocaleString()} of ${MAX_SOURCE_CHARS.toLocaleString()} characters.`);
    const requestId = newRequestId();
    if (!quiet) { setBuildTitle(title); setStep(0); setStatus('building'); }
    const id = startGuideJob({
      title, since,
      run: async () => {
        let guide = null;
        try {
          guide = await generateAndSave({
            source, requestId, title, sourceTitle, sourceType, sourceUrl, sourcePages,
            externalSourceId: '', folderId: classId, notes: true, flashcards: true,
          });
          return guide;
        } finally { onSettled?.(Boolean(guide)); }
      },
    });
    if (!quiet) setJobId(id);
    walkthroughEvent('guide-building');
  }

  // A finished recording is saved as a lecture (summary, what to watch for, to-dos, transcript)
  // and opens its page. Until Lectures storage is set up, it becomes a study guide instead.
  async function buildFromRecording({ title, transcript, folderId: classId, segments = [], durationMs = 0, source = 'recording', myNotes = '', recordingId = '', partial = false }) {
    const name = sensibleTitle(title, transcript) || `Lecture ${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
    const left = takeTurn();
    const who = owner.current;
    setRecording(false);
    setError('');
    if (classId) setFolderId(classId);
    setBuildTitle(name);
    setStep(0);
    setStatus('building');
    if (someoneElse(who)) return;
    // Its words stay on this device, held by this tab, until a lecture, a note or a guide has them (lib/lectureUploads.js).
    // Made from the parts that were ready: they stay with the audio still here, for the whole recording later.
    const letGo = holdRecording(recordingId, { saving: true });
    const settled = done => { if (done && !partial) forgetRecording(recordingId); letGo(); };
    const saved = await saveLecture({ title: name, transcript, segments, duration_ms: durationMs, source, my_notes: myNotes, ...(recordingId ? { recording_id: recordingId } : {}), folder_id: classId || folderId || '', lecture_date: localDate(), classes: folders.map(folder => ({ id: folder.id, name: folder.name })) });
    if (someoneElse(who)) { letGo(); return; }
    if (saved?.lecture?.id) {
      settled(true);
      openMade('/lecture/' + saved.lecture.id, left);
      return;
    }
    // Lectures aren't available: keep the recording as a note (it can become a guide from there).
    const noteId = await saveTranscriptNote({ title: name, transcript: myNotes.trim() ? `My notes:\n${myNotes.trim()}\n\nTranscript:\n${transcript}` : transcript, folderId: classId || folderId });
    if (someoneElse(who)) { letGo(); return; }
    if (noteId) {
      settled(true);
      openMade('/smartnotes?id=' + noteId, left);
      return;
    }
    try {
      startBuild({ source: transcript, title: name.slice(0, 120), sourceTitle: name.slice(0, 300), sourceType: 'lecture', folderId: classId || folderId, onSettled: settled, since: left.since }, left());
    } catch (caught) {
      settled(false);
      if (left()) return;
      setStatus('idle');
      setError(caught.message || 'Something went wrong.');
    }
  }

  // New › Note: an empty guide that is just the student's notes, opened to type in.
  async function newNote() {
    if (classState === 'loading') return; // every path waits for the class list, not just the button
    setError('');
    setStatus('note');
    const left = takeTurn();
    const who = owner.current;
    const saved = await apiFetch('/guides', { method: 'POST', body: JSON.stringify({ title: 'Untitled notes', keep_title: true, notes: '', source_type: 'notes', ...(folderId ? { folder_id: folderId } : {}) }) });
    if (someoneElse(who)) return;
    if (!saved?.guide) {
      if (left()) return;
      setStatus('idle');
      setError(apiErrorMessage(saved?.detail, 'A new page could not be made. Try again.'));
      return;
    }
    openMade(`/guide/${saved.guide.id}`, left);
  }

  // The sample needs no AI: the steps play through, then it is saved as a real guide.
  function trySample() {
    if (classState === 'loading') return; // every path waits for the class list, not just the button
    setError('');
    setMode('sample');
    setBuildTitle(SAMPLE_GUIDE.title);
    setStep(0);
    setStatus('building');
    walkthroughEvent('guide-building');
    const id = startGuideJob({
      title: SAMPLE_GUIDE.title,
      run: async () => {
        await new Promise(resolve => setTimeout(resolve, SAMPLE_HEADINGS.length * 900));
        const saved = await apiFetch('/guides', { method: 'POST', body: JSON.stringify({ ...SAMPLE_GUIDE, ...(folderId ? { folder_id: folderId } : {}) }) });
        if (!saved?.guide) throw new Error('The sample could not be saved.');
        return saved.guide;
      },
    });
    setJobId(id);
  }

  if (!open) return null;
  const ready = mode === 'upload' ? files.length > 0
    : mode === 'link' ? /^https?:\/\/\S+\.\S+/.test(url.trim())
      : text.trim().length >= 10;
  const option = NEW_OPTIONS.find(item => item.mode === mode);

  return (
    <BodyPortal>
    {minimized && recording && (
      <button type="button" className="rec-pill" onClick={() => setMinimized(false)} aria-label={`${recStatus.phase === 'paused' ? 'Paused' : 'Recording'} ${recClock(recStatus.elapsed)}. Open the recorder`}>
        <span className={'rec-pill-dot' + (recStatus.phase === 'paused' ? ' is-paused' : '')} aria-hidden="true" />
        <span className="rec-pill-time">{recClock(recStatus.elapsed)}</span>
        <span className="rec-pill-label">{recStatus.phase === 'paused' ? 'Paused' : 'Recording'}</span>
      </button>
    )}
    <div className={'c-scrim' + (minimized && recording ? ' is-minimized' : '')} onClick={close}>
      <section ref={sheetRef} className="c-sheet new-sheet" role="dialog" aria-modal="true" aria-labelledby="new-sheet-title" onClick={event => event.stopPropagation()}>
        <header className="c-sheet-head">
          <div className="c-row">
            {mode && status === 'idle' && !recording && <button type="button" className="c-icon-btn" onClick={() => { setMode(''); setError(''); }} aria-label="Back"><ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" /></button>}
            <h2 id="new-sheet-title" className="c-title">{status === 'building' ? 'Building' : mode === 'record' ? 'Record lecture' : mode ? 'New guide' : 'New'}</h2>
          </div>
          {recording
            ? <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={() => setMinimized(true)} title="Keeps recording while you take notes anywhere in Cordia"><Minimize2 size={16} strokeWidth={1.75} aria-hidden="true" />Minimize</button>
            : <button type="button" className="c-icon-btn" onClick={close} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>}
        </header>

        {notice && !recording && (mode !== 'paste' || status === 'building') && <p className="cn-warning" role="status">{notice}</p>}
        {status === 'building' ? (
          <div className="new-build" data-spot="new-headings">
            {buildTitle && <p className="new-build-title">{buildTitle}</p>}
            <ol className="new-steps" aria-live="polite">
              {BUILD_STEPS.map((label, index) => (
                <li key={label} className={index < step ? 'is-done' : index === step ? 'is-current' : ''} aria-current={index === step ? 'step' : undefined}>
                  <span className="new-step-mark" aria-hidden="true">
                    {index < step ? <Check size={20} strokeWidth={1.75} /> : index === step ? <CordiaLoader size={20} label="In progress" /> : <span className="new-step-dot" />}
                  </span>
                  <span>{label}</span>
                </li>
              ))}
            </ol>
            <StepLine text="Still working. Long material takes longer." />
            <p className="c-meta">You can close this. It keeps building and shows at the top right.</p>
          </div>
        ) : !mode ? (
          <>
            <NewOptions onPick={setMode} onSample={trySample} />
            <MakeOptions busy={status === 'note'} onNote={newNote} onGo={href => { close(); router.push(href); }} />
          </>
        ) : (
          <div className="new-panel">
            {mode === 'upload' && (
              <>
                <button ref={dropRef} type="button" className={'new-drop' + (dropActive ? ' is-over' : '')} onClick={() => fileInput.current?.click()} disabled={status !== 'idle'}>
                  <Upload size={32} strokeWidth={1.75} aria-hidden="true" />
                  <strong>{dropActive ? 'Drop' : 'Choose files'}</strong>
                  <span className="new-formats" aria-label="PDF, DOCX, PPTX, images">
                    {FORMATS.map(format => <span key={format.label}><format.icon size={20} strokeWidth={1.75} aria-hidden="true" />{format.label}</span>)}
                  </span>
                </button>
                <input ref={fileInput} type="file" multiple accept={UPLOAD_ACCEPT} hidden onChange={event => { addFiles(event.target.files); event.target.value = ''; }} />
                {files.length > 0 && (
                  <ul className="new-files">
                    {files.map(file => (
                      <li key={fileKey(file)}>
                        <FileText size={20} strokeWidth={1.75} aria-hidden="true" />
                        <span className="c-truncate">{file.name}</span>
                        <button type="button" className="c-icon-btn" onClick={() => setFiles(current => current.filter(item => fileKey(item) !== fileKey(file)))} aria-label={`Remove ${file.name}`}><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {mode === 'paste' && (
              <>
                {notice && <p id="new-paste-notice" className="cn-warning" role="status">{notice}</p>}
                <label className="c-field">
                  <span className="sr-only">Text</span>
                  <textarea className="c-input new-text" value={text} onChange={event => { setText(event.target.value); setNeeds(false); }} placeholder="Paste notes" aria-describedby={[notice && 'new-paste-notice', needs && 'new-needs'].filter(Boolean).join(' ') || undefined} autoFocus />
                </label>
              </>
            )}
            {mode === 'link' && (
              <label className="c-field">
                <span className="sr-only">Link</span>
                <input className="c-input" type="url" inputMode="url" value={url} onChange={event => { setUrl(event.target.value); setNeeds(false); }} aria-describedby={needs ? 'new-needs' : undefined} placeholder="A page, PDF, YouTube video or Quizlet set" autoFocus onKeyDown={event => { if (event.key === 'Enter' && ready) create(); }} />
              </label>
            )}
            {mode === 'record' && (
              <LectureRecorder owner={owner.current} folders={folders} folderId={folderId} onFolder={setFolderId} onActiveChange={setRecording} onStatus={recorderStatus} onDone={buildFromRecording} />
            )}
            {mode !== 'record' && (classState === 'loading' || folders.length > 0 || (classState === 'failed' && folderId)) && (
              <label className="c-field new-class">
                <span>Class</span>
                <select className="c-select" value={classState === 'loading' ? '' : folderId} disabled={classState === 'loading'} onChange={event => setFolderId(event.target.value)}>
                  {classState === 'loading' ? <option value="">Loading classes…</option> : <option value="">None</option>}
                  {classState === 'failed' && folderId && <option value={folderId}>This class</option>}
                  {folders.map(folder => <option key={folder.id} value={folder.id}>{classNameDisplay(folder.name)}</option>)}
                </select>
                {classState === 'failed' && <span className="c-meta" role="status">Couldn&rsquo;t load your classes.</span>}
              </label>
            )}
          </div>
        )}

        {needs && !ready && !error && <p id="new-needs" className="new-needs" role="status">{NEEDS[mode]}</p>}
        {error && <p className="new-error" role="alert">{error}{/Chrome extension/.test(error) && <> <a href="/install-extension">Get the extension</a></>}</p>}

        {mode && mode !== 'sample' && mode !== 'record' && status !== 'building' && (
          <div className="new-foot">
            <span className="new-reading"><StepLine active={status === 'reading'} text={mode === 'upload' ? 'Still reading your files.' : mode === 'link' ? 'Still reading the page at that link.' : 'Still reading your text.'} /></span>
            <button type="button" className="c-btn c-btn--quiet" onClick={() => { close(); router.push('/create'); }}>Write cards</button>
            <button type="button" className={'c-btn c-btn--primary' + (ready ? '' : ' is-needs')} onClick={ready ? create : needMore} aria-disabled={!ready || undefined} disabled={status !== 'idle' || classState === 'loading'}>
              {option && <option.icon size={20} strokeWidth={1.75} aria-hidden="true" />}
              {status === 'reading' ? 'Reading…' : 'Make guide'}
            </button>
          </div>
        )}
      </section>
      <style jsx>{`
        .new-sheet { width: min(560px, 100%); }
        .new-panel { display: grid; gap: 16px; }
        .new-drop { display: grid; justify-items: center; gap: 12px; width: 100%; padding: 32px 16px; border: 2px dashed var(--line); border-radius:var(--r-card); background: var(--card); color: var(--ink); cursor: pointer; font:600 1.0625rem/1.15 var(--font-sans); }
        .new-drop.is-over { border-color: var(--olive); background: var(--olive-tint); }
        .new-drop:hover { box-shadow: var(--lift-shadow); transform: var(--lift); }
        .new-drop :global(.lucide) { color: var(--olive-ink); }
        .new-formats { display: flex; flex-wrap: wrap; justify-content: center; gap: 16px; font:600 0.8125rem/1 var(--font-sans); color: var(--muted); }
        .new-formats > span { display: inline-flex; align-items: center; gap: 6px; }
        .new-formats :global(.lucide) { color: var(--muted); }
        .new-files { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
        .new-files li { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 4px 4px 4px 12px; border: 1px solid var(--line); border-radius:var(--r-input); background: var(--card); }
        .new-files li :global(.c-icon-btn) { flex: none; width: 36px; height: 36px; min-width: 0; min-height: 0; }
        .new-files li span { flex: 1; min-width: 0; }
        .new-text { min-height: 200px; }
        .new-class { max-width: 280px; }
        .new-foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-top: 12px; }
        /* Its own row above the buttons, sized from the start, so a wrapped line never covers the field above. */
        .new-reading { flex: 1 0 100%; display: flex; justify-content: center; }
        .new-needs { margin: 12px 0 0; animation: new-note 150ms var(--ease) both; color: var(--ink); font: 600 0.9375rem/1.5 var(--font-sans); }
        @keyframes new-note { from { opacity: 0; } to { opacity: 1; } }
        @media (prefers-reduced-motion: reduce) { .new-needs { animation: none; } }
        .new-foot :global(.c-btn.is-needs) { opacity: .6; }
        .new-error { margin: 16px 0 0; color: var(--error); font:600 0.9375rem/1.5 var(--font-sans); }
        .new-build { display: grid; gap: 16px; }
        .new-build :global(.step-line) { justify-self: center; }
        .new-build-title { margin: 0; font: 600 var(--fs-20)/var(--lh-title) var(--font-sans); letter-spacing: var(--track-title); color: var(--ink); text-wrap: balance; }
        .new-steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
        .new-steps li { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 0 12px; border-radius: var(--r-input); font: 500 var(--fs-15)/var(--lh-body) var(--font-sans); color: var(--muted); transition: background var(--dur) var(--ease), color var(--dur) var(--ease); }
        .new-steps li.is-current { background: var(--olive-tint); color: var(--ink); font-weight: 600; }
        .new-steps li.is-done { color: var(--ink); }
        .new-step-mark { display: inline-grid; place-items: center; width: 20px; height: 20px; flex: 0 0 20px; }
        .new-steps li.is-done .new-step-mark :global(.lucide) { color: var(--olive-ink); }
        .new-step-dot { width: 8px; height: 8px; border-radius: var(--r-pill); background: var(--hairline); box-shadow: inset 0 0 0 1px var(--muted); opacity: .6; }
      `}</style>
    </div>
    </BodyPortal>
  );
}
