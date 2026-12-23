import { useEffect, useRef, useState } from 'react';
import { Check, Copy, CornerDownRight, Square, Volume2, Layers, ListChecks, MessageCircleQuestion, NotebookText, Pencil, PencilLine } from 'lucide-react';
import CordiaLoader from './CordiaLoader';
import HighlightMenu, { useTextSelection } from './HighlightMenu';
import { startGuideJob } from '../lib/guideJobs';
import { generateAndSave, newRequestId, titleFor } from '../lib/guideCreate';
import { FOLLOW_UPS, MADE_LABEL, MADE_TOOL, MAKING_LABEL, copyText, followUp, madeHref, makeOptions, selectionCanMakeCards } from '../lib/messageActions.mjs';

// Message actions in a Tutor chat (components/TutorMessages.js): Copy, Listen and set chips under each answer, Copy and Edit on the
// student's own messages, a glass bar on text highlighted in an answer, and Copy on code blocks. Crisis replies get
// Copy only (no chips, no follow-ups, no highlight bar). Sets are built from the answer's own text with the New sheet's builder
// (lib/guideCreate.js generateAndSave, a background job the top-right notice follows), then open in the chat's tool
// pane, or on their page where there is no pane.

const COPIED_MS = 1600;
const MAKE_ICON = { guide: NotebookText, flashcards: Layers, quiz: ListChecks, practice: PencilLine };

// Plain text always; the answer's formatting too (a paste into Docs or Notes keeps bold and lists), from the answer as
// it is drawn on the page (our own elements, never the model's HTML).
async function writeClipboard(text, html = '') {
  try {
    if (html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
      return true;
    }
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or a page without clipboard access: the hidden-textarea copy.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(area);
    area.select();
    let done = false;
    try { done = document.execCommand('copy'); } catch { done = false; }
    area.remove();
    return done;
  }
}

// One Copy button: "Copy", then "Copied" with a check for a moment (said to screen readers too).
export function CopyButton({ getText, getHtml, label = 'Copy', className = 'msg-action', iconOnly = false }) {
  const [state, setState] = useState('idle'); // idle | copied | failed
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    const ok = await writeClipboard(getText(), getHtml ? getHtml() : '');
    setState(ok ? 'copied' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), COPIED_MS);
  }
  const shown = state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : label;
  return (
    <>
      <button type="button" className={className + (iconOnly ? ' is-icon' : '') + (state === 'copied' ? ' is-done' : '')} onClick={copy} aria-label={iconOnly ? shown : undefined} title={iconOnly ? label : undefined}>
        {state === 'copied' ? <Check size={16} strokeWidth={2} aria-hidden="true" /> : <Copy size={16} strokeWidth={1.75} aria-hidden="true" />}
        {!iconOnly && <span className="msg-action-label">{shown}</span>}
        {/* Icon only: the confirmation floats over the button, so nothing in the row moves. */}
        {iconOnly && state !== 'idle' && <span className="msg-copied" aria-hidden="true">{shown}</span>}
      </button>
      <span className="sr-only" role="status" aria-live="polite">{state === 'idle' ? '' : shown}</span>
    </>
  );
}

// Builds a set from text and opens it: the guide job runs in the background (the top-right notice shows it), and this
// row says what is being made, then offers to open it.
function useMakeSet(tutor) {
  const [made, setMade] = useState(null); // { kind, status: 'making' | 'ready' | 'error', guideId?, error? }
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  function make(kind, source) {
    const requestId = newRequestId();
    const folderId = tutor.session?.class_id || '';
    setMade({ kind, status: 'making' });
    let title = '';
    startGuideJob({
      title: MAKING_LABEL[kind],
      run: async () => {
        try {
          title = (await titleFor(source)).slice(0, 120);
          const guide = await generateAndSave({
            source, requestId, title, sourceTitle: title, sourceType: 'pasted_text', sourceUrl: '',
            externalSourceId: '', folderId, notes: true, flashcards: true,
          });
          if (alive.current) setMade({ kind, status: 'ready', guideId: String(guide.id), title: guide.title || title });
          return guide;
        } catch (error) {
          // The notice says what went wrong (and Upgrade, at a plan limit); the chip goes back to its name.
          if (alive.current) setMade(null);
          throw error;
        }
      },
    });
  }
  function open() {
    if (made?.status !== 'ready') return;
    const tool = MADE_TOOL[made.kind];
    if (tutor.pane) tutor.pane.open({ tool, guideId: made.guideId, title: made.title || '', classId: '', query: {} });
    else tutor.router.push(madeHref(made.kind, made.guideId));
  }
  return { made, make, open, setMade };
}

// Under a Tutor answer: Copy and Listen, then a glass chip for each set this answer can become (only what it can
// support). A chip runs in place: "Making…", then "Open flashcards". Under the latest answer only, two follow-ups the
// student can send with one tap (Go deeper on this, Explain it more simply).
export function AnswerActions({ message, tutor, answerRef, crisis = false, listen = null, latest = false }) {
  const text = String(message.text || '');
  const options = crisis ? [] : makeOptions(text);
  const sets = options.filter(option => !FOLLOW_UPS.includes(option.kind));
  const follows = latest && tutor.ask ? options.filter(option => FOLLOW_UPS.includes(option.kind)) : [];
  const { made, make, open } = useMakeSet(tutor);
  const making = made?.status === 'making';
  return (
    <>
      <div className="msg-actions" data-pinned={made || listen?.on ? 'true' : undefined}>
        <CopyButton getText={() => copyText(text)} getHtml={() => answerRef.current?.innerHTML || ''} iconOnly />
        {listen && (
          <button type="button" className={'msg-action is-icon cordia-tutor-speak' + (listen.on ? ' is-on' : '')} onClick={listen.toggle} aria-pressed={listen.on} aria-label={listen.on ? 'Stop reading' : 'Listen'} title={listen.on ? 'Stop reading' : 'Listen'}>
            {listen.on ? <Square size={14} strokeWidth={2} aria-hidden="true" /> : <Volume2 size={16} strokeWidth={1.75} aria-hidden="true" />}
            {listen.on && <span className="msg-action-label">Stop</span>}
          </button>
        )}
        {sets.length > 0 && (
          <div className="msg-chips" role="group" aria-label="Make from this answer">
            {sets.map(option => {
              const Icon = MAKE_ICON[option.kind];
              const mine = made?.kind === option.kind;
              if (mine && made.status === 'ready') {
                return (
                  <button key={option.kind} type="button" className="msg-chip is-made" onClick={open}>
                    <Icon size={16} strokeWidth={1.75} aria-hidden="true" /><span>{MADE_LABEL[option.kind]}</span>
                  </button>
                );
              }
              if (mine && making) {
                // Stays a button, so focus does not drop to the page; the status line below says it to screen readers.
                return (
                  <button key={option.kind} type="button" className="msg-chip is-making" aria-disabled="true" aria-busy="true">
                    <CordiaLoader size={16} silent /><span>{MAKING_LABEL[option.kind]}…</span>
                  </button>
                );
              }
              return (
                <button key={option.kind} type="button" className="msg-chip" disabled={making} onClick={() => make(option.kind, copyText(text))}>
                  <Icon size={16} strokeWidth={1.75} aria-hidden="true" /><span>{option.label}</span>
                </button>
              );
            })}
          </div>
        )}
        <span className="sr-only" role="status" aria-live="polite">{making ? `${MAKING_LABEL[made.kind]}…` : made?.status === 'ready' ? `Ready: ${MADE_LABEL[made.kind]}` : ''}</span>
      </div>
      {follows.length > 0 && (
        <div className="msg-follow">
          {follows.map(option => (
            <button key={option.kind} type="button" className="msg-suggest" onClick={() => tutor.ask(followUp(option.kind))}>
              <CornerDownRight size={16} strokeWidth={1.75} aria-hidden="true" /><span>{option.label}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// On the student's own message: Copy, and Edit, which opens the words in place and sends the edited message.
export function UserActions({ onEdit, text, canEdit, index, focusEdit = false }) {
  const editRef = useRef(null);
  useEffect(() => { if (focusEdit) editRef.current?.focus({ preventScroll: true }); }, [focusEdit]);
  return (
    <div className="msg-actions is-user" data-msg-actions={index}>
      <CopyButton getText={() => String(text || '')} iconOnly />
      {canEdit && (
        <button ref={editRef} type="button" className="msg-action is-icon" onClick={onEdit} aria-label="Edit" title="Edit">
          <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

// The student's message open for editing, in its own bubble: Enter (or Send) sends it as a new message; Escape or
// Cancel closes it and puts focus back on Edit.
export function UserEdit({ text, original = text, onSend, onCancel }) {
  const [value, setValue] = useState(String(text || ''));
  const box = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [value]);
  const ready = value.trim().length > 0 && value.trim() !== String(original || '').trim();
  return (
    <div className="msg-edit">
      <textarea ref={box} className="msg-edit-box" aria-label="Edit your message" value={value} rows={1}
        onChange={event => setValue(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); }
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (ready) onSend(value.trim()); }
        }} />
      <div className="msg-edit-row">
        <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={onCancel}>Cancel</button>
        <button type="button" className="c-btn c-btn--primary c-btn--sm" onClick={() => onSend(value.trim())} disabled={!ready}>Send</button>
      </div>
    </div>
  );
}

const SELECTION_ITEMS = [
  { kind: 'copy', label: 'Copy', Icon: Copy, target: 'chat.highlight.copy' },
  { kind: 'explain', label: 'Explain this', Icon: MessageCircleQuestion, target: 'chat.highlight.explain' },
  { kind: 'cards', label: 'Make flashcards', Icon: Layers, target: 'chat.highlight.cards' },
];

// Text highlighted in a Tutor answer (not the student's own words, not a crisis reply): Copy, Explain this (asks the
// Tutor about just those words) and Make flashcards (from just those words, when there are enough of them).
export function AnswerSelectionMenu({ rootRef, tutor }) {
  const [selection, setSelection, dismiss] = useTextSelection(rootRef, { minLength: 2 });
  const { make } = useMakeSet(tutor);
  // Both ends of the highlight must sit in one answer that is not a crisis reply (a drag in either direction).
  const answerOf = node => node && (node.nodeType === 1 ? node : node.parentElement)?.closest?.('.cordia-tutor-answer');
  const start = answerOf(selection?.range?.startContainer);
  const end = answerOf(selection?.range?.endContainer);
  const shown = start && start === end && start.closest('.cordia-tutor-message.ai:not([data-crisis])') ? selection : null;
  const raw = shown ? window.getSelection()?.toString() || shown.text : '';
  const items = SELECTION_ITEMS.filter(item => (item.kind !== 'cards' || selectionCanMakeCards(shown?.text)) && (item.kind !== 'explain' || tutor.ask));
  async function act(kind) {
    const text = raw.trim();
    if (kind === 'copy') await writeClipboard(text);
    if (kind === 'explain') tutor.ask(followUp('explain', shown.text));
    if (kind === 'cards') make('flashcards', text);
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  }
  if (!shown) return null;
  return <HighlightMenu selection={shown} items={items} lead="explain" onAction={act} onDismiss={dismiss} columnRef={rootRef} />;
}
