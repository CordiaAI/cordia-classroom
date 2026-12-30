import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, AudioLines, FileText, GraduationCap, Mic, Paperclip, Plus, X } from 'lucide-react';
import ClassPicker, { classMenuItems } from './ClassPicker';
import Menu from './Menu';
import CordiaLoader from './CordiaLoader';
import DictationLine from './DictationLine';
import VoiceMode from './VoiceMode';
import { StopButton } from './StreamingReply';
import { UPLOAD_ACCEPT } from '../lib/uploadTypes.mjs';
import { MAX_ATTACHMENTS } from '../lib/useTutorChat';
import { openNewSheet } from '../lib/newSheet';
import { composerAction } from '../lib/homeText.mjs';
import { busyHint, withoutSent } from '../lib/tutorQueue.mjs';
import { CRISIS_LINE, withCrisisLine } from '../lib/tutorCrisis.mjs';
import { PASTE_TITLE, messageProblem, sentPasteIds } from '../lib/tutorLimits.mjs';

const LINE = 25.5; // 17px at 1.5
const PAD = 14; // 10px above the text, 4px below
const MAX_HEIGHT = LINE * 8 + PAD;
const CHECKING_MS = 300; // a check of the words slower than this shows on Send
const TOOLS_LEAVE_MS = 120; // the + menu's exit (styles/system.css .composer-tools), shorter than its 170ms entrance

// Hands the composer's material to the New sheet, which builds the guide exactly as its own Create
// does (same upload, limits, errors and result): files, a link or pasted notes.
export function buildGuideFrom(action, { files = [], folderId = '', notice = '' } = {}) {
  const options = { folderId: folderId || undefined, create: true, notice };
  if (action.mode === 'upload') openNewSheet('upload', { ...options, files });
  else if (action.mode === 'link') openNewSheet('link', { ...options, url: action.url });
  else if (action.mode === 'paste') openNewSheet('paste', { ...options, text: action.text });
}

// The composer (DESIGN-SPEC 4.2): the message box, then attach, voice (dictation into the box, and voice
// mode: a hands-free conversation in a full-screen view, components/VoiceMode.js), the class picker and Send.
// No tool chips: the Tutor reads intent from the message, and "make a guide" with files, a link or
// pasted notes goes to the New sheet. Talks to the Tutor through tutor (lib/useTutorChat.js).
// variant: 'home' (88px box) or 'chat' (52px box). docked: the bar sits at the bottom of a chat that has started;
// there attach, the mic, voice mode and the class picker fold into one + glass button whose menu holds them, and Send
// stays. While the mic is on, its button also shows beside +, so stopping it is one tap. A bar before the first
// message (the home's centered one, a class page's) keeps the full row.
// showError: the Tutor's last error shows here (the home before it has a chat to show it in).
// quietBusy: the page already says the Tutor is busy (a notice), so this doesn't say it again.
// voice: { open, setOpen } from a page that draws voice mode itself, because it swaps this composer for another while the
// student is talking (the class page, when its first message opens the chat). Without it the composer holds its own.
// The message box's hint (DESIGN-SPEC 4.2). A narrow chat (beside the tool pane) passes a shorter one, since a
// textarea's hint can't end in an ellipsis and would stop mid-word.
export const PLACEHOLDER = 'Ask the Tutor, or drop in slides, a PDF or a lecture';

export default function Composer({ tutor, classes = [], classId = '', onClassChange, lockClass = false, variant = 'home', docked = false, autoFocus = false, showError = false, quietBusy = false, placeholder = PLACEHOLDER, voice = null, makeClassId = classId }) {
  const id = useId();
  const boxRef = useRef(null);
  const touchedRef = useRef(false); // the student has been in the box, so its caret is theirs
  const {
    input, setInput, attachments, setAttachments, removeAttachment, attachFiles, pasteLongText, extracting, attachDropActive, fileRef, combinedAttachments, contextKey,
    sendMessage, screenForSheet, setLocalError, session, connecting, busy, canSubmit, remaining, continuesInNewChat, Recognition, listening, interim, dictationError, toggleMic, stopDictation, localError,
  } = tutor;
  // The picker is the chat's scope (S1): a guide it shows is dropped by picking a class or All classes.
  const scopeGuide = tutor.scopeGuide || null;
  const pickClass = next => { tutor.setScopeGuide?.(''); onClassChange(next); };
  // Voice mode: offered where the browser can record or recognize speech (read after mount, like the mic).
  const [ownVoice, setOwnVoice] = useState(false);
  const voiceOpen = voice ? voice.open : ownVoice;
  const setVoiceOpen = voice ? voice.setOpen : setOwnVoice;
  const [canVoice, setCanVoice] = useState(false);
  const voiceButtonRef = useRef(null);
  const plusRef = useRef(null);
  const checkingRef = useRef(''); // the words now being checked, or just sent to the sheet
  const turnRef = useRef(0); // each Send is newer than the last
  const attachedRef = useRef(attachments);
  attachedRef.current = attachments;
  const [checking, setChecking] = useState(false);
  const formRef = useRef(null); // the + menu opens above the whole bar, clear of the message box
  useEffect(() => {
    const recognizes = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
    setCanVoice(Boolean(navigator.mediaDevices?.getUserMedia) && (typeof MediaRecorder !== 'undefined' || recognizes));
  }, []);
  function openVoice() {
    if (blocked) return; // aria-disabled, not disabled: the button keeps focus (and can take it back), so it must not act
    stopDictation();
    setVoiceOpen(true);
  }
  // Focus goes back to the voice button, which stays focusable while the Tutor is busy (aria-disabled, never disabled),
  // or to the message box if it is gone: ending voice mode during Thinking never drops focus on the page.
  // In the docked bar voice mode opens from the + menu, so focus goes back to +.
  const voiceWasOpen = useRef(voiceOpen);
  useEffect(() => {
    if (voiceWasOpen.current && !voiceOpen) requestAnimationFrame(() => (voiceButtonRef.current || plusRef.current || boxRef.current)?.focus({ preventScroll: true }));
    voiceWasOpen.current = voiceOpen;
  }, [voiceOpen]);
  const minHeight = variant === 'home' ? 88 : 52;
  const hasSomething = Boolean(input.trim()) || attachments.length > 0;
  // A full chat still sends: the message is screened for a crisis first (lib/useTutorChat.js send), then says it is full.
  const blocked = extracting || busy || !session;
  // A message typed while the Tutor is answering is not blocked: it waits and goes out after (lib/tutorQueue.mjs, H2).
  const cannotSend = extracting || !session;

  // The box grows with the message up to 8 lines, then scrolls. Typing shows on the next frame.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    const needed = box.scrollHeight;
    box.style.height = `${Math.max(minHeight, Math.min(needed, MAX_HEIGHT))}px`;
    box.style.overflowY = needed > MAX_HEIGHT ? 'auto' : 'hidden';
  }, [input, minHeight]);

  useLayoutEffect(() => { if (autoFocus && !voiceOpen) boxRef.current?.focus({ preventScroll: true }); }, [autoFocus]);

  // makeGuide: the sidebar's Make guide, which builds from the files already here and leaves the typed words in the box. Text pasted
  // here is the student's own words, so both ways check it first, and whichever was pressed last is the one that counts.
  async function submit({ makeGuide = false } = {}) {
    if (!makeGuide && (!hasSomething || extracting)) return;
    const words = makeGuide ? '' : input.trim();
    // A long paste sent on its own is their words too: named by everything attached, so one more file makes it a new press.
    const toCheck = words || (sentPasteIds(attachments).length ? attachments.map(file => file.id).join(' ') : '');
    if (toCheck && checkingRef.current === toCheck) return; // pressed twice: these words are already being checked
    const turn = (turnRef.current += 1);
    const action = makeGuide ? { kind: 'guide', mode: 'upload' } : composerAction(input, attachments.length);
    if (action.kind === 'ask') { sendMessage(); return; } // screened on its way, also when it can't be sent (sendScreened)
    // A new guide or sheet waits for the Tutor, and a full chat takes only a typed question, unless a crisis reply there means the
    // next message starts a new chat.
    const held = !makeGuide && (!session || busy || (remaining <= 0 && !continuesInNewChat));
    // Words that go to the sheet never reach the Tutor, whose screen reads every message: they are screened here first, held or
    // not. A crisis opens nothing: the 988 reply shows and the words stay in the box.
    const verdict = toCheck ? await checkWords(toCheck, words || PASTE_TITLE) : 'clear';
    const newer = turn !== turnRef.current; // something else was sent during the check: nothing opens over what comes of it
    if (verdict === 'crisis' || verdict === 'left' || held || newer) {
      if (checkingRef.current === toCheck) checkingRef.current = ''; // the words are still in the box, to send again
      if (verdict === 'failed' && !newer) setLocalError(withCrisisLine());
      return;
    }
    const notice = verdict === 'failed' ? CRISIS_LINE : '';
    const files = attachments.filter(file => attachedRef.current.includes(file)); // one removed during the check stays out
    if (action.kind === 'guide' && action.mode === 'upload' && !files.length) { checkingRef.current = ''; setChecking(false); return; }
    if (action.kind === 'guide') buildGuideFrom(action, { files: files.map(file => file.file).filter(Boolean), folderId: makeGuide ? makeClassId : classId, notice });
    else openNewSheet('', { folderId: classId || undefined, notice });
    if (!words) { checkingRef.current = ''; setChecking(false); }
    // Only what went: anything typed or attached during the check stays.
    if (words) setInput(current => withoutSent(current, words));
    if (action.kind === 'guide') setAttachments(current => current.filter(file => !files.includes(file)));
  }

  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const onMake = event => {
      if (!attachedRef.current.some(file => file.file)) return;
      event.preventDefault(); // at once, or the sidebar opens an empty sheet
      submitRef.current({ makeGuide: true });
    };
    window.addEventListener('cordia:make-guide', onMake);
    return () => window.removeEventListener('cordia:make-guide', onMake);
  }, []);

  async function checkWords(words, question) {
    checkingRef.current = words;
    const slow = setTimeout(() => setChecking(checkingRef.current === words), CHECKING_MS);
    const verdict = await screenForSheet(question);
    clearTimeout(slow);
    if (checkingRef.current === words) setChecking(false);
    return verdict;
  }

  // The words being checked are in the box until it changes: edited words can be sent at once, and words that went can't go twice.
  useEffect(() => {
    if (input.trim() === checkingRef.current) return;
    checkingRef.current = '';
    setChecking(false);
  }, [input]);

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  // Pasted files attach; pasted text and links go in the box as they are, unless the text would take the message
  // over its limit: then it attaches as a "Pasted text" file (useTutorChat pasteLongText).
  function onPaste(event) {
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length) { pasteLongText(event); return; }
    event.preventDefault();
    attachFiles(files);
  }

  const full = attachments.length >= MAX_ATTACHMENTS;
  const hint = connecting ? 'Connecting to the Tutor. If this stays, refresh the page.'
    : !session ? '' // the first second of every load: Send waits quietly (lib/tutorSessionPoll.mjs CONNECT_GRACE_MS)
    : remaining <= 0 && continuesInNewChat ? 'Your next message starts a new chat.'
    : remaining <= 0 ? 'This chat is full. Start a new chat from the sidebar.'
      : messageProblem(input) && !(showError && localError) ? messageProblem(input) // (a send that was refused shows it as the error)
      : input.trim() && !canSubmit && !attachments.length ? 'This Tutor mode needs material. Attach a file or pick a class.'
        : busy && input.trim() && !quietBusy ? busyHint(composerAction(input, attachments.length).kind)
          : '';

  const caret = () => (touchedRef.current && boxRef.current ? { start: boxRef.current.selectionStart, end: boxRef.current.selectionEnd } : {});
  const micButton = (
    <button type="button" className={'composer-icon' + (listening ? ' is-on' : '')} onClick={() => toggleMic(caret())} disabled={blocked && !listening}
      aria-label={listening ? 'Stop listening' : 'Talk to the Tutor'} aria-pressed={listening}>
      <Mic size={20} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
  // The docked bar's + menu: the same tools as the full row, with words, and the class one level down.
  const classItems = classMenuItems({ classes, value: classId, onChange: pickClass, guide: scopeGuide, locked: lockClass });
  const pickedClass = classItems.find(item => item.current && item.key !== 'guide');
  const toolItems = !docked ? [] : [
    { key: 'attach', label: extracting ? 'Reading files' : 'Attach files', meta: full ? `${MAX_ATTACHMENTS} files attached` : 'Slides, a PDF or a lecture', icon: Paperclip, disabled: extracting || full, onSelect: () => fileRef.current?.click() },
    ...(Recognition ? [{ key: 'mic', label: listening ? 'Stop listening' : 'Dictate', meta: listening ? undefined : 'Speak and it types', icon: Mic, disabled: blocked && !listening, onSelect: () => toggleMic(caret()) }] : []),
    ...(canVoice ? [{ key: 'voice', label: 'Voice mode', meta: 'Talk with the Tutor out loud', icon: AudioLines, disabled: blocked, onSelect: openVoice }] : []),
    // Its back row reads "Class" (or "Scope"); the row shows what the chat is in now.
    scopeGuide
      ? { key: 'class', label: 'Scope', meta: scopeGuide.title || 'This guide', icon: FileText, items: classItems }
      : { key: 'class', label: 'Class', meta: pickedClass?.label || 'All classes', icon: GraduationCap,
        ...(lockClass ? { disabled: true, meta: `${pickedClass?.label || 'All classes'}, this chat stays in it` } : { items: classItems }) },
  ];

  return (
    <form ref={formRef} className={`composer is-${variant}${attachDropActive ? ' is-drop' : ''}`} onSubmit={event => { event.preventDefault(); submit(); }}>
      <input ref={fileRef} type="file" accept={UPLOAD_ACCEPT} multiple hidden onChange={event => attachFiles(event.target.files)} />
      {attachments.length > 0 && (
        <ul className="composer-files" aria-label="Attached files">
          {attachments.map(file => (
            <li key={file.id}>
              <FileText size={18} strokeWidth={1.75} aria-hidden="true" />
              <span className="c-truncate">{file.title}</span>
              <button type="button" className="composer-file-remove" onClick={() => removeAttachment(file.id)} aria-label={`Remove ${file.title}`}><X size={16} strokeWidth={1.75} aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
      <label className="sr-only" htmlFor={id}>Message the Tutor</label>
      <textarea
        id={id}
        ref={boxRef}
        className="composer-box"
        data-agent-target="composer.input"
        value={input}
        onChange={event => setInput(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onFocus={() => { touchedRef.current = true; }}
        placeholder={placeholder}
        rows={1}
        style={{ height: minHeight }}
      />
      <div className="composer-row">
        {docked ? (
          <>
            <Menu label="More: attach, voice, class" align="left" items={toolItems} triggerRef={plusRef} menuClassName="composer-tools" leaveMs={TOOLS_LEAVE_MS} anchorRef={formRef} pointerFocus="menu"
              triggerClassName="composer-icon composer-plus" trigger={extracting ? <CordiaLoader size={20} label="Reading files" /> : <Plus size={20} strokeWidth={1.75} aria-hidden="true" />} />
            {listening && micButton}
          </>
        ) : (
          <>
            <button type="button" className="composer-icon" onClick={() => fileRef.current?.click()} disabled={extracting || full}
              aria-label={extracting ? 'Reading files' : full ? `${MAX_ATTACHMENTS} files attached` : 'Attach files'}>
              {extracting ? <CordiaLoader size={20} label="Reading files" /> : <Paperclip size={20} strokeWidth={1.75} aria-hidden="true" />}
            </button>
            {Recognition && micButton}
            {canVoice && (
              <button type="button" ref={voiceButtonRef} className="composer-icon" onClick={openVoice} aria-disabled={blocked || undefined}
                aria-label="Start voice mode" aria-haspopup="dialog" title="Talk with the Tutor out loud">
                <AudioLines size={20} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
            <ClassPicker classes={classes} value={classId} onChange={pickClass} size="sm" guide={scopeGuide} locked={lockClass} />
          </>
        )}
        <span className="composer-spacer" />
        <StopButton tutor={tutor} className="composer-send is-ready" />
        <button type="submit" className={'composer-send' + (hasSomething && !cannotSend ? ' is-ready' : '')} aria-label="Send" aria-disabled={!hasSomething || cannotSend || checking}>
          {checking ? <CordiaLoader size={18} label="Checking your message" /> : <ArrowUp size={18} strokeWidth={1.75} aria-hidden="true" />}
        </button>
      </div>
      <DictationLine available={Boolean(Recognition)} listening={listening} interim={interim} error={dictationError} />
      {contextKey === 'attachment' && combinedAttachments.trimmed.length > 0 && (
        <p className="composer-note" role="status">Too long to read whole, so the Tutor reads part of: {combinedAttachments.trimmed.join(', ')}</p>
      )}
      {showError && localError && <p className="composer-note is-error" role="alert">{localError}</p>}
      {hint && <p className="composer-note" role="status">{hint}</p>}
      {ownVoice && <VoiceMode tutor={tutor} onClose={() => setVoiceOpen(false)} />}
    </form>
  );
}
