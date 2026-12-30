import { Fragment, useEffect, useRef, useState } from 'react';
import { visualLine } from '../lib/visualLine.mjs';
import { BookOpen, Trash2 } from 'lucide-react';
import NapkinVisual from './NapkinVisual';
import MermaidDiagram from './MermaidDiagram';
import TutorThinking from './TutorThinking';
import StreamingReply from './StreamingReply';
import { useCursorNoteHost, useCursorState } from '../lib/agentCursor';
import AcademicInfinityMark from './AcademicInfinityMark';
import StudyPlanActions from './StudyPlanActions';
import ToolCard from './ToolCard';
import { useDeleteDialog } from './DeleteDialog';
import { paneFromMessage, paneHref } from '../lib/toolPane.mjs';
import { inlineParts, isCrisisReply, parseTutorAnswer, sourceHref, usingParts } from '../lib/tutorFormat.mjs';
import { NOT_SENT, NOT_SENT_FULL, QUEUED_NOTE, showsStandingReply } from '../lib/tutorQueue.mjs';
import { CRISIS_TEXT } from '../lib/tutorCrisis.mjs';
import { CrisisText } from './CrisisReply';
import { AnswerActions, AnswerSelectionMenu, CopyButton, UserActions, UserEdit } from './MessageActions';

// Tutor replies may include ```mermaid blocks; render them as diagrams (strict Mermaid, the visuals'
// colors) and keep the rest as text.
export function TutorMessageText({ text, plain = false }) {
  if (plain) return <span className="cordia-tutor-text">{text}</span>;
  const parts = String(text || '').split(/```mermaid\s*\n([\s\S]*?)```/);
  return parts.map((part, index) => (index % 2 === 1
    ? <MermaidDiagram key={index} code={part} label="Diagram" className="cv-mermaid tutor-diagram" tone="visual" />
    : part.trim() && <TutorAnswer key={index} text={part} />));
}

// Each inline piece as an element or a text node (FB2-5): never HTML from the model's text. A link is only ever the
// http, https or mailto href tutorFormat checked, opened in a new tab, with its host shown when the label differs.
function TutorInline({ text }) {
  return inlineParts(text).map((part, index) => {
    if (part.code) return <code key={index} className="tutor-inline-code">{part.text}</code>;
    if (part.href) {
      return (
        <span key={index}>
          <a href={part.href} target="_blank" rel="noopener noreferrer" className="tutor-link">{part.text}</a>
          {part.host && <span className="tutor-link-host"> ({part.host})</span>}
        </span>
      );
    }
    const struck = part.strike ? <del key={`d${index}`}>{part.text}</del> : part.text;
    const shown = part.italic ? <em key={`i${index}`}>{struck}</em> : struck;
    return part.bold ? <strong key={index}>{shown}</strong> : (part.italic || part.strike ? <span key={index}>{shown}</span> : shown);
  });
}

const TUTOR_LINE_CLASS = { paragraph: '', bullet: 'tutor-bullet', note: 'tutor-note', work: 'tutor-work', numbered: 'tutor-numbered' };

function TutorLine({ block }) {
  if (block.type === 'code') {
    return (
      <div className="tutor-code-wrap">
        <pre className="tutor-code" data-lang={block.lang || undefined}><code>{block.text}</code></pre>
        <CopyButton getText={() => block.text} label="Copy code" className="msg-action tutor-code-copy" iconOnly />
      </div>
    );
  }
  if (block.type === 'rule') return <hr className="tutor-rule" />;
  if (block.type === 'heading') {
    const Heading = block.level === 1 ? 'h3' : 'h4';
    return <Heading className={`tutor-heading tutor-heading-${block.level}`}><TutorInline text={block.text} /></Heading>;
  }
  if (block.type === 'table') {
    return (
      <div className="tutor-table-wrap" role="group" aria-label="Table" tabIndex={0}>
        <table className="tutor-table">
          <thead><tr>{block.header.map((cell, at) => <th key={at} scope="col" style={{ textAlign: block.align[at] }}><TutorInline text={cell} /></th>)}</tr></thead>
          <tbody>{block.rows.map((row, index) => <tr key={index}>{row.map((cell, at) => <td key={at} style={{ textAlign: block.align[at] }}><TutorInline text={cell} /></td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  }
  const task = block.done === undefined ? '' : `tutor-task${block.done ? ' is-done' : ''}`;
  const className = [TUTOR_LINE_CLASS[block.type], task, block.depth ? `tutor-depth-${block.depth}` : ''].filter(Boolean).join(' ');
  return (
    <p className={className || undefined}>
      {task && <span className="sr-only">{block.done ? 'Done: ' : 'To do: '}</span>}
      {block.type === 'numbered' && <span className="tutor-numbered-mark">{block.number}.</span>}
      <TutorInline text={block.text} />
    </p>
  );
}

// Bold main points, headings, tables, numbered steps with the work beneath, bullets and nested lists, code, links, and notes.
function TutorAnswer({ text }) {
  return (
    <div className="cordia-tutor-answer">
      {parseTutorAnswer(text).map((block, index) => (block.type === 'step' ? (
        <div key={index} className="tutor-step">
          <span className="tutor-step-number">{block.number}</span>
          <div>
            <p className="tutor-step-title"><TutorInline text={block.title} /></p>
            {block.children.map((child, at) => <TutorLine key={at} block={child} />)}
          </div>
        </div>
      ) : <TutorLine key={index} block={block} />))}
    </div>
  );
}

// The conversation: each message with its source, visual, Listen, evidence, the place it opened
// and a delete to confirm, then "thinking" while the Tutor works and any error. Shared by the Tutor
// panel (components/AIChatWidget.js) and the chat home (pages/home.js, with `avatar`: the Tutor's
// mark beside each reply, DESIGN-SPEC 4.3). tutor: lib/useTutorChat.js. In the chat page
// (tutor.toolCards), a reply that starts a study tool shows its tool card (a link to the tool's page) instead of
// the plain link.
// Cordia's cursor's line belongs to the one reply it came with (round 5: it showed under every later reply). The
// first reply a chat shows after the line appears anchors it; any later reply, or another chat, shows no line.
// The student's own words for a visual: the question right before it, for a reply from an API that
// doesn't send them yet. Only for the newest reply: an older one keeps its cached visual (same key).
function askedBefore(messages, index) {
  for (let at = index - 1; at >= 0; at -= 1) {
    if (messages[at]?.role === 'user') return String(messages[at].text || messages[at].content || '').slice(0, 400);
  }
  return '';
}

// What is still unsent, for a page with no chat open (the home, a class's page): messages waiting or not sent, and the standing
// 988 reply. Nothing when there is none.
export const hasUnsent = tutor => showsStandingReply(tutor.queued, tutor.unsent, tutor.unscreened) || Boolean(tutor.queued?.length || tutor.unsent?.length);
export function UnsentMessages({ tutor }) {
  if (!hasUnsent(tutor)) return null;
  return <div className="tutor-unsent"><TutorMessages tutor={{ ...tutor, messages: [], busy: false, localError: '' }} cursorNote={false} /></div>;
}

const noteAnchors = new WeakMap();
function noteBelongsHere(note, messages) {
  const last = messages.at(-1);
  if (!note || last?.role === 'user') return false;
  // An empty chat (a walk started without a reply, then stopped) shows it too, until a reply comes.
  const here = `${messages.length}\u0000${String(last?.text || last?.content || '').slice(0, 200)}`;
  if (!noteAnchors.has(note)) noteAnchors.set(note, here);
  return noteAnchors.get(note) === here;
}

// "Using <material>" over a reply. The title gives way to an ellipsis on a narrow screen; " and 2 more" always stays readable.
function UsingChip({ message, openSource }) {
  const parts = usingParts(message);
  if (!parts) return null;
  const words = <><span>{parts.name}</span>{parts.more && <span className="cordia-tutor-more">{parts.more}</span>}</>;
  return sourceHref(message.source)
    ? <button type="button" className="cordia-tutor-source" onClick={() => openSource(message.source)}>{words}</button>
    : <span className="cordia-tutor-source is-plain">{words}</span>;
}

// The Tutor's button for deleting a guide, once it is known that the guide is still there (useTutorChat canDeleteGuide).
function DeleteOffer({ confirm, tutor, disabled, onPress }) {
  const there = tutor.canDeleteGuide(confirm.guide_id);
  const check = useRef(null);
  check.current = tutor.checkGuide;
  useEffect(() => { if (there === undefined) check.current(confirm.guide_id); }, [there, confirm.guide_id]);
  if (!there) return null;
  return (
    <button type="button" className="c-btn c-btn--secondary cordia-tutor-confirm is-danger" onClick={onPress} disabled={disabled}>
      <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />Delete {confirm.title}
    </button>
  );
}

export default function TutorMessages({ tutor, avatar = false, cursorNote = true }) {
  // The queue (lib/tutorQueue.mjs) hands over only what belongs in this thread: the open conversation's waiting messages, and every
  // "Didn't send" message whose chat cannot be confirmed (or is this one).
  const waiting = tutor.queued || [];
  const unsent = tutor.unsent || [];
  const { router, messages, canSpeak, speakingIndex, toggleSpeech, openSource, deleteFromTutor, busy, thinking, localError } = tutor;
  const [askDelete, deleteDialog] = useDeleteDialog();
  const cursor = useCursorState();
  const hostRef = useRef(null);
  useCursorNoteHost(hostRef);
  // Message actions (components/MessageActions.js): the thread the highlight bar reads selections in, the student
  // message open for editing, and each answer's drawn text (copied with its formatting).
  const threadRef = useRef(null);
  const answerRefs = useRef(new Map());
  const [editing, setEditing] = useState(null); // { index, text } while a message of the student's is open to edit
  // Where each message's visual is (loading | ready | fallback | limit | crisis), keyed by its place in this chat: the Tutor's "Here's a
  // visual: X." shows only once X is drawn, so a finished sentence never sits above a visual still being made.
  const [visualPhase, setVisualPhase] = useState({});
  const lastAnswer = messages.findLastIndex(message => message.role !== 'user');
  // Closing an edit puts focus back on that message's Edit button (UserActions focuses it as it comes back).
  const [refocus, setRefocus] = useState(null);
  function closeEdit(index) {
    setEditing(null);
    setRefocus(index);
  }
  // An edit that could not go (the Tutor not ready, the queue full): it opens again with the student's words in it.
  async function sendEdit(index, text) {
    setEditing(null);
    const result = await tutor.ask(text);
    if (result && result.ok === false && !result.interrupted) setEditing({ index, text, original: messages[index]?.text || messages[index]?.content || '' });
  }
  // This chat's identity (its first message): a different chat (or a new one) closes any edit and starts each answer's row afresh, so
  // nothing made or typed under one chat shows under another.
  const chatKey = String(messages[0]?.text || messages[0]?.content || '').slice(0, 120); // the thread's first message: a carried-on chat keeps it
  const [editingChat, setEditingChat] = useState(chatKey);
  if (editingChat !== chatKey) {
    setEditingChat(chatKey);
    setEditing(null);
    setRefocus(null);
  }
  return (
    <div ref={threadRef} className="tutor-thread-root">
    {/* Marks this chat as a place the cursor's note can be read (seen only while its list is on screen). */}
    {cursorNote && <span ref={hostRef} hidden />}
    {messages.map((message, index) => {
      // A crisis reply (isCrisisReply) is only its words: no "Using" chip, link, tool card, visual, plan or evidence.
      const crisis = isCrisisReply(message);
      const opens = tutor.toolCards && message.role !== 'user' ? paneFromMessage(message) : null;
      const tool = opens && paneHref(opens) ? opens : null;
      const mine = message.role === 'user';
      const words = message.text || message.content || '';
      if (mine && editing?.index === index && words === editing.original) {
        return (
          <div key={`${index}-${message.role}`} className="cordia-tutor-message user is-editing" data-msg={index}>
            <UserEdit text={editing.text ?? words} original={words} onCancel={() => closeEdit(index)} onSend={text => sendEdit(index, text)} />
          </div>
        );
      }
      return (
      <Fragment key={`${index}-${message.role}`}>
      <div data-crisis={crisis ? 'true' : undefined} data-unsaved={crisis && message.local ? 'true' : undefined} data-msg={index} className={`cordia-tutor-message ${message.role}${!crisis && message.visual?.text ? ' has-visual' : ''}${index === lastAnswer ? ' is-latest' : ''}`}>
        {avatar && message.role !== 'user' && <span className="cordia-tutor-avatar" aria-hidden="true"><AcademicInfinityMark title="" /></span>}
        <UsingChip message={message} openSource={openSource} />
        {mine ? <TutorMessageText text={message.text} plain /> : (
          <div className="cordia-tutor-body" ref={element => { if (element) answerRefs.current.set(index, element); else answerRefs.current.delete(index); }}>
            {crisis ? <CrisisText text={message.text} /> : <TutorMessageText text={visualLine(message, visualPhase[`${chatKey}:${index}:${message.visual?.text}`])} />}
          </div>
        )}
        {/* A visual the student described: the Tutor wrote its text, Claude picks how to show it, 3D included
            (cached, so reopening is free). */}
        {!crisis && message.visual?.text && (
          <div className="cordia-tutor-visual">
            <NapkinVisual key={message.visual.spec ? JSON.stringify(message.visual.spec) : message.visual.text} spec={message.visual.spec || null} text={message.visual.text} context={message.visual.title || ''} detail={message.visual.detail === 'detailed' ? 'detailed' : 'basic'} request={message.visual.request || (index === messages.length - 1 ? askedBefore(messages, index) : '')} allow3d auto onAsk={tutor.ask} onPhase={phase => setVisualPhase(current => (current[`${chatKey}:${index}:${message.visual?.text}`] === phase ? current : { ...current, [`${chatKey}:${index}:${message.visual?.text}`]: phase }))} name={(message.visual.title || 'tutor-visual').replace(/[^a-z0-9]+/gi, '-').toLowerCase()} />
          </div>
        )}
        {/* A study plan's buttons come straight after it: they are the next step. */}
        {!crisis && message.study_plan && <StudyPlanActions plan={message.study_plan} tutor={tutor} latest={index === messages.length - 1} />}
        {(crisis ? [] : message.evidence || []).map(item => (
          <button key={item.url} type="button" className="cordia-tutor-evidence" onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')}>
            {item.title || item.url}
          </button>
        ))}
        {crisis ? null : tool ? (
          <ToolCard pane={tool} guide={tool.guideId ? (tutor.guides || []).find(item => String(item.id) === tool.guideId) : null} />
        ) : message.link ? (
          <button type="button" className="cordia-tutor-guide-link" onClick={() => router.push(message.link.href)}>
            Open {message.link.label}
          </button>
        ) : message.guide?.title && (
          <button type="button" className="cordia-tutor-guide-link" onClick={() => router.push('/guide/' + message.guide.id)}>
            Open {message.guide.title}
          </button>
        )}
        {/* Copy, Listen and set chips, and the follow-ups under the latest answer (a crisis reply: Copy only). Above the unchecked line, so that line landing moves nothing. */}
        {/* Listen sits in the row too; a visual answer is shown, not read out, and a crisis reply is Copy only: no Listen. */}
        {!mine && message.text && (
          <AnswerActions key={`${chatKey}:${index}:${String(message.text).length}`} message={message} tutor={tutor} crisis={crisis} latest={index === messages.length - 1 && !busy} answerRef={{ get current() { return answerRefs.current.get(index); } }}
            listen={!crisis && canSpeak && !message.visual ? { on: speakingIndex === index, toggle: () => toggleSpeech(index, message.text) } : null} />
        )}
        {/* Last in the message, so when it lands a moment after the answer nothing above it moves. */}
        {!crisis && message.confirm?.kind === 'delete_guide' && index === messages.length - 1 && (
          <DeleteOffer confirm={message.confirm} tutor={tutor} disabled={busy} onPress={() => askDelete({ title: 'Delete this guide?', item: { icon: BookOpen, name: message.confirm.title }, message: "This can't be undone.", onConfirm: () => deleteFromTutor(message.confirm) })} />
        )}
      </div>
      {mine && words && <UserActions index={index} text={words} canEdit={Boolean(tutor.ask)} onEdit={() => { setRefocus(null); setEditing({ index, text: words, original: words }); }} focusEdit={refocus === index} />}
      </Fragment>
      );
    })}
    {deleteDialog}
    {/* Text highlighted in an answer: Copy, Explain this, Make flashcards. */}
    <AnswerSelectionMenu rootRef={threadRef} tutor={tutor} />
    {/* Cordia's cursor: its one line under the reply (the first time, or where a stopped run stopped). */}
    {cursorNote && noteBelongsHere(cursor.note, messages) && <p className="cordia-cursor-note" role="status">{cursor.note.text}</p>}
    {(busy || tutor.cut) && messages.at(-1)?.role === 'user' && (
      <StreamingReply tutor={tutor} avatar={avatar} hidden={showsStandingReply(waiting, unsent, tutor.unscreened)} draw={text => <TutorMessageText text={text} />}>
        <div className="cordia-tutor-message ai tutor-thinking">
          <TutorThinking steps={thinking?.steps} lines={thinking?.lines} avatar={avatar} />
        </div>
      </StreamingReply>
    )}
    {/* H2: messages sent while the Tutor was answering wait here, in order, and go out after it (lib/tutorQueue.mjs). The queue gives only this conversation's own. */}
    {waiting.map(item => (
      <div key={item.id} className="cordia-tutor-message user is-queued">
        <span className="cordia-tutor-text">{item.question}</span>
        <small className="c-meta cordia-tutor-queued" role="status">{QUEUED_NOTE}</small>
      </div>
    ))}
    {/* H2b 2, 3: a message that could not be sent stays here with its text until the student puts it back or lets it go. */}
    {unsent.map(item => (
      <div key={item.id} className="cordia-tutor-message user is-unsent">
        <span className="cordia-tutor-text">{item.question}</span>
        <small className="c-meta cordia-tutor-queued" role="alert">{item.reason === 'full' ? NOT_SENT_FULL : NOT_SENT}</small>
        <span className="cordia-tutor-unsent-actions">
          <button type="button" className="cordia-tutor-unsent-action" onClick={() => tutor.restoreUnsent?.(item.id)}>Put back in the box</button>
          <button type="button" className="cordia-tutor-unsent-action" onClick={() => tutor.dismissUnsent?.(item.id)}>Dismiss</button>
        </span>
      </div>
    ))}
    {localError && <div className="cordia-tutor-message error">{localError}</div>}
    {/* H2b 5: the crisis screen could not be reached for a message here (waiting, unsent, or turned away because the queue or
        the chat is full), so the standing 988 reply (the same words the server gives) is shown, once. */}
    {showsStandingReply(waiting, unsent, tutor.unscreened) && (
      <div className="cordia-tutor-message ai is-crisis" role="status">
        <CrisisText text={CRISIS_TEXT} />
      </div>
    )}
    </div>
  );
}
