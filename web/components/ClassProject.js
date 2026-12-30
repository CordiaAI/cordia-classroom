import { useCallback, useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ArrowLeft, ArrowUpRight, AudioLines, BookOpen, CalendarCheck, Check, ChevronDown, FileText, FolderInput, GraduationCap, Hash, Image as ImageIcon, Layers, ListChecks, Lock, MessageCircle, NotebookPen, PenLine, Pencil, PencilLine, Play, Plus, RefreshCw, Star, Trash2, UserRound, Users } from 'lucide-react';
import { apiErrorMessage, apiFetch } from '../lib/api';
import { useRequireAuth } from '../lib/auth';
import { pageTitle } from '../lib/pageTitle';
import { classLabel } from '../lib/classLabel';
import { coverFor } from '../lib/coverDesign.mjs';
import { invalidateFolders } from '../lib/folders';
import { openNewSheet } from '../lib/newSheet';
import { setDeadlineDone, settleCanvasSync, syncCanvas } from '../lib/canvas';
import { deleteLecture, updateLecture } from '../lib/lectures';
import { CLASSROOMS_ON } from '../lib/featureFlags';
import { useUndoDelete } from '../lib/undoDelete';
import { fromKeyboard, toasts } from '../lib/toasts';
import { GUIDES_ORGANIZED, NO_CLASS, carryNotice, createLocalChanges, moveAndReport, moveGuide, offerMoveUndo, removeClass, undoLine } from '../lib/guideActions';
import { useListView } from '../lib/listView';
import useScrollerTabs from '../lib/useScrollerTabs';
import { useTutorChat } from '../lib/useTutorChat';
import { usePhoneShell } from '../lib/useNewShell';
import { keepCrisisInView, useVisibleHeight } from '../lib/visibleHeight';
import { scopeFromChat } from '../lib/chatScope.mjs';
import { replyLeaving } from '../lib/crisisCard.mjs';
import { crisisMark, onCrisisShown } from '../lib/crisisStay.mjs';
import { showsStandingReply } from '../lib/tutorQueue.mjs';
import { chatHref, classChats, deleteChat, getChat, keepOpenChat, moveChat, onChatsChanged, openChat, renameChat, showChatMessage, startChat, useChats } from '../lib/chats';
import { GUIDE_TABS, chatTitle, classToolHref } from '../lib/shellTools.mjs';
import { loadClassPage } from '../lib/classPageData';
import { saveShareDefault } from '../lib/classShare';
import { DEFAULT_TAB, classTabs, dueSoon, dueWhen, gradeEstimate, guideMeta, isReviewSet, masteredLine, masteryParts, orderGuides, pickTab, shortDay, visibleChats, syncAgo, syncLine } from '../lib/classPage.mjs';
import { deadlineTitle } from '../lib/formatters';
import { LoadingArea, Reveal, useLoadGate } from './CordiaLoader';
import { COVER_ICON_COMPONENTS } from './CoverArt';
import { sidebarClasses } from './Sidebar';
import Composer, { buildGuideFrom } from './Composer';
import VoiceMode from './VoiceMode';
import TutorMessages, { UnsentMessages, hasUnsent } from './TutorMessages';
import SegmentedControl from './SegmentedControl';
import ViewToggle from './ViewToggle';
import Menu from './Menu';
import ProgressRing from './ProgressRing';
import ConfirmDialog from './ConfirmDialog';
import AddClass from './AddClass';
import AddToClassroom from './AddToClassroom';
import ClassCoverSheet from './ClassCoverSheet';
import AssignmentSheet from './AssignmentSheet';
import { lastInputWasKey } from '../lib/lastInput';
import { CANVAS_HREF } from '../lib/moved.mjs';
import ClassGrades from './ClassGrades';
import CourseClassrooms from './CourseClassrooms';
import { ClassDeadlines, ClassSets } from './ClassSets';
import { CourseFiles } from './CourseFiles';
import ClassExamCard from './ClassExamCard';

const ICON = { size: 20, strokeWidth: 1.75, 'aria-hidden': true };
const CLASS_TOOL_ICONS = { learn: GraduationCap, flashcards: Layers, quiz: ListChecks, practice: PencilLine };
const SMALL = { size: 18, strokeWidth: 1.75, 'aria-hidden': true };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Every row's ⋯ (F3): at the row's right end, shown on hover and keyboard focus, always on touch.
const MORE = 'c-icon-btn cls-more';

const dot = tone => function ClassDot() {
  return <span className={'c-class-dot' + (tone ? '' : ' is-none')} style={tone ? { '--dot': `var(--cover-ink-${tone})` } : undefined} aria-hidden="true" />;
};

// Whether opening a class puts the cursor in its composer: with a mouse (on a touch screen it would raise the
// keyboard), not while the student is typing somewhere, moving by keyboard or has a dialog or
// a menu open, and not when the address asks for something else.
function canFocusComposer(query) {
  if (typeof window === 'undefined' || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return false;
  if (query.rename || query.chat || query.tab || lastInputWasKey()) return false;
  const active = document.activeElement;
  if (active && active !== document.body && active.matches('input, textarea, select, [contenteditable="true"], [role="dialog"] *')) return false;
  return !document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]');
}

// Focus after the row that had it leaves or changes (F3): run once React has drawn the change.
function focusSoon(find) {
  requestAnimationFrame(() => requestAnimationFrame(() => find()?.focus({ preventScroll: true })));
}
const rowEl = key => (key ? document.querySelector(`[data-row="${CSS.escape(key)}"]`) : null);
// A row's own way in: its ⋯, else its main link or button.
const rowTarget = row => row?.querySelector('.cls-more') || row?.querySelector('.cls-row-main, .cls-due-row') || null;
// The row that takes focus when this one goes: the next one, else the one before it.
function neighbourOf(key) {
  const row = rowEl(key);
  const next = [row?.nextElementSibling, row?.previousElementSibling].find(item => item?.dataset?.row);
  return next?.dataset.row || '';
}
// Focus a row by its key, else the list it was in, else the page's panel.
function focusRow(key, fallback = '#cls-panel') {
  focusSoon(() => rowTarget(rowEl(key)) || document.querySelector(fallback));
}

// The class page in the new shell (docs/redesign/PLAN.md T7, DESIGN-SPEC 4.4): a class works like a
// project. The header (cover, name, code and Canvas sync, sharing, ⋯), a composer scoped to the class,
// then the tabs and list beside the exam card and Due soon (they stack on narrow windows). Everything
// today's class page does (components/ClassPageLegacy.js) is reachable from here.
// A message sent from the class composer starts a saved chat in this class (lib/chats.js startChat,
// as the home does) and the conversation opens here, in place, at ?chat=<id>: the class stays the
// context, browser Back returns to it, and a reload opens the conversation again. The chat is then in
// Recent chats and this class's Chats tab, and opens at /chat/<id>.
// Moving and deleting guides go through lib/guideActions.js, as Library and a guide's page do.
export default function ClassProject() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const routeChat = typeof router.query.chat === 'string' ? router.query.chat : '';
  const { ready } = useRequireAuth();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // Moves and deletes made here while the class was loading are newer than that load's answer.
  const local = useRef(createLocalChanges());
  const loadSeq = useRef(0);
  // How many reads of the class are out: the page says aria-busy meanwhile (assistive tech and the browser checks
  // wait on it rather than on a fixed time). A read behind the page keeps the rows, so an open ⋯ menu stays.
  const [reading, setReading] = useState(0);
  const load = useCallback(async () => {
    setReading(count => count + 1);
    try { await readClass(); } finally { if (alive.current) setReading(count => count - 1); }
  }, [id]);
  async function readClass() {
    setLoadError('');
    const mine = ++loadSeq.current;
    local.current.begin();
    const result = await loadClassPage(id);
    if (!alive.current || mine !== loadSeq.current) return;
    if (result.error) { setLoadError(result.error); return; }
    setData({ ...result, guides: local.current.apply(result.guides), notes: local.current.apply(result.notes) });
  }
  useEffect(() => { if (ready && id) load(); }, [ready, id, load]);
  const update = change => setData(current => (current ? { ...current, ...change(current) } : current));

  // A guide moved or deleted from the Tutor or another page: read the class again behind the page.
  // What this page does itself (source 'class') is already on it.
  useEffect(() => {
    const reload = event => { if (event.detail?.source !== 'class') load(); };
    window.addEventListener(GUIDES_ORGANIZED, reload);
    return () => window.removeEventListener(GUIDES_ORGANIZED, reload);
  }, [load]);

  // The composer: the Tutor, scoped to this class until the student picks another (T4 criterion 3).
  const [classId, setClassId] = useState(id);
  useEffect(() => { setClassId(id); }, [id]);
  // The chat open here: one the composer started, or the one at ?chat=<id> (a reload, Forward).
  // { ...summary, messages } as lib/chats.js gives it; null on the class view.
  const [chat, setChat] = useState(null);
  const allChats = useChats(); // the server's titles (savedChat below)
  const chatRef = useRef(null);
  chatRef.current = chat;
  const [chatContext, setChatContext] = useState(null);
  const [restore, setRestore] = useState(routeChat ? 'loading' : ''); // '' | 'loading' | 'failed'
  // Whether this page pushed ?chat=<id> (then ← is browser Back, and Back is the class again).
  const pushedChat = useRef(false);
  const routeChatRef = useRef(routeChat);
  routeChatRef.current = routeChat;
  const firstSend = useRef(false);
  const restoring = useRef(''); // the ?chat= being read, '' once it is open or given up

  function showChatRoute(chatId) {
    if (routeChatRef.current === chatId) return;
    const query = { id, chat: chatId };
    if (routeChatRef.current) router.replace({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false });
    else { pushedChat.current = true; router.push({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false }); }
  }
  function leaveChatRoute() {
    if (!routeChatRef.current) return;
    if (pushedChat.current) { pushedChat.current = false; router.back(); return; }
    router.replace({ pathname: router.pathname, query: { id } }, undefined, { shallow: true, scroll: false });
  }
  // The student spoke or wrote while another chat was still loading: this conversation is the one they are in, so the late chat
  // never takes its place (the answer, or a 988 reply, would go with it). Returns the chat it gave up.
  function stayHere() {
    const late = restoring.current;
    if (!late || !alive.current) return ''; // (another page by now: it is never taken back here)
    restoring.current = '';
    setRestore('');
    if (chatRef.current) { pushedChat.current = false; showChatRoute(chatRef.current.id); }
    return late;
  }
  // No chat came of it (nothing was sent, or none could be made): the address is the class's again, not that of the chat given up.
  function forget(late) {
    if (late && alive.current && !chatRef.current && !restoring.current && routeChatRef.current === late) leaveChatRoute();
  }

  async function startNew({ session, material, question }) {
    // The scope the composer's picker shows (S1): a guide goes alone, else the class.
    const result = await startChat({ session, guideId: material?.kind === 'guide' ? material.id : null, classId: tutor.scopeGuideId ? null : classId || null });
    if (!alive.current) return { ok: false };
    if (!result.ok) return { ok: false, message: result.reason === 'limit' ? '' : result.message };
    firstSend.current = true;
    // Filed once, as the server filed it (the class of this first message); the picker moves only the scope after it.
    const next = { ...result.chat, class_id: result.chat.class_id || null, here: true, started: true };
    setChat(next);
    keepOpenChat({ ...next, title: chatTitle([{ role: 'user', text: question }]) });
    showChatRoute(next.id);
    return { session: result.session };
  }
  // A saved chat opened here carries on: it becomes the Tutor's conversation first (lib/chats.js openChat).
  async function openSaved({ session }) {
    const from = chatRef.current.id;
    const result = await openChat(from, { session });
    if (!alive.current) return { ok: false };
    if (!result.ok) { if (result.reason !== 'limit') showChatMessage(result.message); return { ok: false, message: '' }; }
    setChat({ ...result.chat, from });
    showChatRoute(result.chat.id);
    return { session: result.session };
  }
  // The first message didn't go through (a plan limit, no connection): the class page is back as it
  // was, with the question in the box.
  const onSendFailed = useCallback(() => {
    if (!firstSend.current) return;
    firstSend.current = false;
    // The student is on another page now, maybe reading a 988 reply: they stay there.
    if (!alive.current) return;
    setChat(null);
    keepOpenChat(null);
    leaveChatRoute();
  }, [id]);
  const starting = !chat ? startNew : !chat.live && !chat.here ? openSaved : null;
  const conversation = useTutorChat({
    freshOnSend: true, scopeClassId: classId, chatContext, startWith: starting,
    realChat: { id: chat?.id || '', loaded: restore !== 'loading', from: chat?.from || '', started: Boolean(chat?.started) },
    startMessages: starting === openSaved ? chat?.messages || [] : [], onSendFailed,
    // After a crisis reply in a full chat, the next message starts a new chat in this class (lib/useTutorChat.js carryOn).
    startNewChat: startNew,
  });
  const sends = send => async (...args) => {
    const late = stayHere();
    const result = await send(...args);
    forget(late);
    return result;
  };
  // Spoken words that were only screened, because voice mode closed on them: a 988 reply to them (or the line that says where to
  // call, when the screen can't be reached) stays too.
  const screenSpoken = async (...args) => {
    const result = await conversation.screenSpoken(...args);
    if (result?.crisis || result?.message) forget(stayHere());
    return result;
  };
  const keepSpokenCrisis = (...args) => { conversation.keepSpokenCrisis(...args); forget(stayHere()); };
  const tutor = {
    ...conversation, sendMessage: sends(conversation.sendMessage), sendVoice: sends(conversation.sendVoice), ask: sends(conversation.ask),
    screenSpoken, keepSpokenCrisis,
  };
  useEffect(() => { if (tutor.messages.some(message => message.role !== 'user')) firstSend.current = false; }, [tutor.messages]);

  // Voice mode is drawn here, not in a composer: the first spoken message swaps the class's composer for the chat's, and
  // voice mode has to keep listening through that (what the student says next may need the 988 reply).
  const [voiceOpen, setVoiceOpen] = useState(false);
  const voice = { open: voiceOpen, setOpen: setVoiceOpen };
  useEffect(() => { setVoiceOpen(false); }, [id]); // another class

  // The chat view was closed (Back): it stays closed until a message is sent or a chat is opened again.
  const [closed, setClosed] = useState(false);
  // ?chat=<id> on arrival (a reload): open that chat here, as the chat page does (pages/home.js loadChat).
  useEffect(() => {
    if (restoring.current && restoring.current !== routeChat) { restoring.current = ''; setRestore(''); } // Back, or another chat
    if (!ready || !routeChat || chatRef.current?.id === routeChat || restoring.current === routeChat) return;
    restoring.current = routeChat;
    setVoiceOpen(false); // a different chat (Forward, a link): voice mode never carries into it
    setRestore('loading');
    const asked = crisisMark();
    (async () => {
      const current = () => alive.current && restoring.current === routeChat;
      let result = await getChat(routeChat);
      if (!current()) return;
      if (result.ok && result.mustOpen) result = await openChat(routeChat, {});
      if (!current()) return;
      restoring.current = '';
      if (crisisMark() !== asked) replyLeaving(); // a 988 reply came up in the chat before it meanwhile, which goes now, also when this one failed
      if (!result.ok) {
        setRestore('failed');
        showChatMessage(result.reason === 'gone' ? 'That chat was deleted, so the class shows instead.' : result.message || "That chat didn't open. Try again from the Chats tab.");
        router.replace({ pathname: router.pathname, query: { id } }, undefined, { shallow: true, scroll: false });
        return;
      }
      setClosed(false);
      setChat({ ...result.chat, from: routeChat });
      setChatContext({ key: result.chat.id, guideId: scopeFromChat(result.chat).guideId });
      // The class page keeps the Tutor in its class (CLASS-SCOPE), whatever class the chat was filed in.
      setClassId(id);
      setRestore('');
      if (result.chat.id !== routeChat) router.replace({ pathname: router.pathname, query: { id, chat: result.chat.id } }, undefined, { shallow: true, scroll: false });
    })();
  }, [ready, routeChat]);

  // Back (the browser's, or ←) took ?chat away: the class shows again, and the next message from the
  // class composer starts a new chat; this one is saved (lib/useTutorChat.js).
  useEffect(() => { if (tutor.loading) setClosed(false); }, [tutor.loading]);
  useEffect(() => {
    if (routeChat || !chatRef.current) return;
    setClosed(true);
    setVoiceOpen(false); // the conversation it belongs to is closed
    setChat(null);
    setChatContext(null);
    tutor.setScopeGuide('');
    setClassId(id);
    keepOpenChat(null);
    window.dispatchEvent(new Event('cordia:tutor-new'));
  }, [routeChat]);

  // What the conversation shows: the Tutor's while this chat is its live conversation, else the chat's
  // own saved messages until it is carried on.
  const live = !chat || chat.here || chat.live;
  const messages = live || tutor.loading ? tutor.messages : tutor.withCrisis(chat.messages || []);
  const chatting = !closed && (Boolean(chat) || (tutor.sentHere && tutor.messages.length > 0));
  // On a phone the open chat fills the window and follows the keyboard, as the chat page does (pages/home.js).
  const phone = usePhoneShell();
  useVisibleHeight(Boolean(phone) && chatting);
  // A 988 reply above the class's own box comes into view from its first line, each time one comes, also under a message that
  // was already waiting: on a small phone with the keyboard up and a long class name, its numbers could be under the keyboard.
  const standing = Boolean(phone) && showsStandingReply(tutor.queued, tutor.unsent, tutor.unscreened);
  const [verdicts, setVerdicts] = useState(0);
  useEffect(() => onCrisisShown(() => setVerdicts(count => count + 1)), []);
  useEffect(() => {
    if (standing && !chatting) document.querySelector('.cls-composer .tutor-unsent .is-crisis')?.scrollIntoView({ block: 'start' });
  }, [standing, chatting, verdicts, tutor.queued?.length, tutor.unsent?.length]);
  // Rows or cards, the choice Library keeps; a phone's class page has had it, a wide one shows rows.
  const [listView, chooseListView] = useListView();
  // While the chat shows here, Recent chats keeps it as the open one.
  useEffect(() => { keepOpenChat(chat && chatting ? { ...chat, title: chat.title || chatTitle(messages) } : null); }, [chat?.id, chat?.title, chatting, messages[0]?.text]);
  useEffect(() => () => keepOpenChat(null), []);
  const gate = useLoadGate((Boolean(data) || Boolean(loadError)) && restore !== 'loading');
  // An older chat that opens under it (Forward, a link, a reload) starts at its first line: the reply at its end comes into view, once the page is drawn (gate).
  const opened = Boolean(phone) && chatting && messages.length > 0;
  useEffect(() => { if (opened) keepCrisisInView(); }, [opened, chat?.id, gate]);

  // Toasts go through the app's one host (lib/toasts.js): messages, failures and every Undo (a delete, Mark done,
  // a move that made a guide private). One live Undo app-wide: a newer one makes the older final and the host's
  // became-final line names it. This page keeps no toast state.
  const [confirm, setConfirm] = useState(null);
  const [renaming, setRenaming] = useState(null); // the class name being edited
  const [renamingRow, setRenamingRow] = useState(null); // { kind: 'guide' | 'chat', id, value }
  const [renamingChat, setRenamingChat] = useState(false); // the open chat's title, in its header
  const [addingCode, setAddingCode] = useState(false);
  const [coverOpen, setCoverOpen] = useState(false);
  const [classroomOpen, setClassroomOpen] = useState(false);
  const [planning, setPlanning] = useState(null); // a deadline whose assignment sheet is open
  const [setsOpen, setSetsOpen] = useState(router.query.tab === 'sets');
  const [syncing, setSyncing] = useState(false);
  const [everyChat, setEveryChat] = useState(false); // the Chats tab shows them all (See all)
  const classMenuButton = useRef(null);
  const chatMenuButton = useRef(null);
  const renameChatDone = useRef(false); // the open chat's rename ends once (Enter, then the box's blur)
  // Delete with Undo (lib/undoDelete.js): hidden while it waits and while the server answers; then
  // gone from the page for good, or back (the host says why).
  const { hidden, remove } = useUndoDelete({
    source: 'class',
    onDeleted: item => {
      const ids = [item.id, ...(item.also || []).map(path => path.split('/').pop())];
      local.current.removed(ids);
      update(current => ({ guides: current.guides.filter(guide => !ids.includes(guide.id)), notes: current.notes.filter(note => !ids.includes(note.id)) }));
    },
    // It did not go through (or only part did): read the class again so it shows what is there.
    onFailed: () => { if (alive.current) load(); },
  });

  // The Chats tab follows the saved chats: a chat started, renamed, moved or deleted anywhere shows here.
  const folderId = data?.folder?.id || '';
  useEffect(() => {
    if (!folderId) return undefined;
    let timer = null;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => classChats(folderId).then(result => {
        if (alive.current && !result.failed) update(() => ({ chats: result.chats, chatsEditable: result.editable, chatsFailed: false }));
      }), 300);
    };
    const off = onChatsChanged(refresh);
    return () => { clearTimeout(timer); off(); };
  }, [folderId]);

  // On a phone the tabs can be wider than the page: the open one stays in view, and the edge with more fades.
  const tabsRef = useScrollerTabs(pickTab(router.query.tab, Boolean(data?.course)));

  // Library's "Rename class" lands here with ?rename=1.
  useEffect(() => {
    if (!data?.folder || !router.query.rename) return;
    setRenaming(classLabel(data.folder.name).title || data.folder.name);
    router.replace({ pathname: router.pathname, query: { id } }, undefined, { shallow: true });
  }, [data?.folder?.id, router.query.rename]);

  // Chat first: the composer takes focus once per visit to a class, when the class has drawn.
  const drawn = gate !== 'waiting' && gate !== 'loader' ? folderId : '';
  useEffect(() => {
    if (!drawn) return;
    setEveryChat(false);
    if (canFocusComposer(router.query)) document.querySelector('.cls-composer textarea')?.focus({ preventScroll: true });
  }, [drawn]);

  // The sidebar's Make guide builds from the files already in the composer, through the New sheet.
  useEffect(() => {
    const onMake = event => {
      const files = tutor.attachments.map(file => file.file).filter(Boolean);
      if (!files.length) return;
      event.preventDefault();
      buildGuideFrom({ mode: 'upload' }, { files, folderId: classId });
      tutor.setAttachments([]);
    };
    window.addEventListener('cordia:make-guide', onMake);
    return () => window.removeEventListener('cordia:make-guide', onMake);
  }, [tutor.attachments, classId]);

  if (loadError && !data) return (
    <div className="c-empty" role="alert">
      <h1 className="c-title">Class unavailable</h1>
      <p>{loadError}</p>
      <div className="c-row">
        <button type="button" className="c-btn c-btn--primary" onClick={load}>Retry</button>
        <button type="button" className="c-btn c-btn--secondary" onClick={() => router.push('/library')}>Library</button>
      </div>
    </div>
  );
  if (!data || gate === 'waiting' || gate === 'loader') return <LoadingArea phase={gate === 'waiting' ? 'waiting' : 'loader'} label="Loading class" />;

  const { folder, folders, cls, course, classData, deadlines, exam, tallies, chats, chatsEditable, chatsFailed } = data;
  const label = classLabel(folder.name);
  const name = label.title || folder.name;
  const code = cls?.code || label.code || '';
  const cover = coverFor(folder, data.guides.map(guide => guide.title));
  const tone = (cover.color % 8) + 1;
  const CoverIcon = COVER_ICON_COMPONENTS[cover.icons[0]] || BookOpen;
  const classes = sidebarClasses(folders);
  const picked = classes.find(item => String(item.id) === String(classId));
  const meta = course ? syncLine(code, syncAgo(data.lastSynced)) : [code && code !== name ? code : '', cls?.school].filter(Boolean).join(' · ');
  const tab = pickTab(router.query.tab, Boolean(course));
  const guides = orderGuides(data.guides.filter(guide => !hidden.has(guide.id)), exam?.guideId && isReviewSet(data.guides.find(guide => guide.id === exam.guideId)) ? exam.guideId : '');
  const notes = data.notes.filter(note => !hidden.has(note.id)).map(note => ({ kind: 'note', id: note.id, title: note.title || 'Untitled Notes', date: note.updated_at, href: '/smartnotes?id=' + note.id }));
  const lectures = data.lectures.map(lecture => ({ kind: 'lecture', id: lecture.id, title: lecture.title || 'Lecture', date: lecture.lecture_date ? `${lecture.lecture_date}T12:00:00` : lecture.created_at, href: '/lecture/' + lecture.id }));
  const others = [...notes, ...lectures].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  // The exam on the card isn't repeated under Due soon.
  const soon = deadlines ? dueSoon(deadlines.filter(item => String(item.id) !== String(exam?.itemId || ''))) : [];
  const grade = gradeEstimate(data.grades);
  const showDue = Boolean(folder.class_id) && (soon.length > 0 || Boolean(grade) || Boolean(course));
  const showExam = Boolean(exam) || data.guides.length > 0;
  const otherClasses = folders.filter(item => item.id !== folder.id);
  const className = item => classLabel(item.name).title || item.name;

  function setTab(key) {
    router.replace({ pathname: router.pathname, query: { id, ...(key === DEFAULT_TAB ? {} : { tab: key }) } }, undefined, { shallow: true, scroll: false });
  }

  // ---- The class ----
  async function saveName(event) {
    event?.preventDefault();
    const typed = (renaming || '').trim();
    setRenaming(null);
    if (!typed || typed === name) return;
    // A Canvas name keeps its code in front ("MA 125 MA-125-001: Calculus I"), as Library shows it.
    const next = label.code ? folder.name.replace(/: .*$/, ': ' + typed) : typed;
    const previous = folder.name;
    update(current => ({ folder: { ...current.folder, name: next } }));
    const result = await apiFetch('/folders/' + folder.id, { method: 'PATCH', body: JSON.stringify({ name: next }) });
    if (result?.folder) { invalidateFolders(); toasts.say('Renamed'); }
    else { update(current => ({ folder: { ...current.folder, name: previous } })); toasts.problem(apiErrorMessage(result?.detail, 'Could not rename this class.')); }
  }

  function deleteClass() {
    setConfirm({
      title: `Delete ${name}?`,
      onConfirm: async () => {
        // Deleting the class also leaves its shared class, so it doesn't come back as a link (lib/guideActions.js).
        const result = await removeClass({ ...folder, name }, { source: 'class' });
        setConfirm(null);
        // Partly done (the class is gone, leaving its shared class failed): this page is for something that
        // no longer exists, so Library shows what is left, with the reason.
        if (result.partial) { carryNotice(result.message); router.push('/library'); return; }
        if (!result.ok) { toasts.problem(result.message); return; }
        router.push('/library');
      },
    });
  }

  async function toggleShowName() {
    const next = !data.showName;
    update(() => ({ showName: next }));
    const result = await apiFetch('/sharing/settings', { method: 'PUT', body: JSON.stringify({ show_first_name: next }) });
    if (typeof result?.show_first_name === 'boolean') update(() => ({ showName: result.show_first_name }));
    toasts.say(next ? 'Your first name shows on sets you share' : 'Your sets are shared without your name');
  }

  async function chooseShare(share) {
    if (Boolean(data.shareDefault) === share) return;
    const before = data.shareDefault;
    update(() => ({ shareDefault: share }));
    const saved = await saveShareDefault(folder.class_id, share);
    if (saved === null) { update(() => ({ shareDefault: before })); toasts.problem('Sharing was not changed. Try again.'); return; }
    update(() => ({ shareDefault: saved }));
    toasts.say(saved ? `New guides here are shared with ${code}` : 'New guides here stay private');
  }

  async function syncNow() {
    setSyncing(true);
    const status = await settleCanvasSync(await syncCanvas());
    setSyncing(false);
    if (status?.last_synced_at) update(() => ({ lastSynced: status.last_synced_at }));
    if (status?.error) toasts.problem(apiErrorMessage(status.error, 'Canvas could not sync.'));
    else toasts.say('Synced with Canvas');
  }

  // ---- Guides, notes and lectures (the same calls Library makes) ----
  const placeName = target => { const found = folders.find(item => item.id === target); return found ? className(found) : NO_CLASS; };

  // Moving a guide goes through lib/guideActions.js (named moveGuideTo: a local moveGuide would shadow
  // the import and call itself, feedback F3). It leaves this class's list; focus goes to the next row.
  async function moveGuideTo(guide, target) {
    const next = neighbourOf('guide:' + guide.id);
    const result = await moveAndReport((guideId, folderId) => moveGuide(guideId, folderId, { source: 'class' }), { id: guide.id, folderId: target, className: placeName(target) });
    if (!alive.current) return;
    if (!result.ok) {
      toasts.problem(result.message);
      // Gone, or into a class that is gone: what this page lists is out of date.
      if (result.reload) load();
      return;
    }
    local.current.removed([guide.id]);
    update(current => ({ guides: current.guides.filter(item => item.id !== guide.id) }));
    // A shared guide that left its class went private: the named Undo puts back the class and the same share.
    if (result.unsharedFrom) {
      offerMoveUndo({ id: guide.id, title: guide.title || 'Untitled guide', from: folder.id, className: placeName(target), unsharedFrom: result.unsharedFrom,
        onBack: back => { if (back.ok && alive.current) load(); },
        focusAfter: why => (why === 'undone' ? rowTarget(rowEl('guide:' + guide.id)) : rowTarget(rowEl(next))) || document.querySelector('#cls-panel') });
    } else toasts.say(result.message);
    // From the keyboard the Undo takes focus (offerMoveUndo); otherwise the next row does.
    if (!(result.unsharedFrom && fromKeyboard())) focusRow(next);
  }

  async function moveNote(note, target) {
    const next = neighbourOf('note:' + note.id);
    const result = await apiFetch('/smart_notes/' + note.id, { method: 'PUT', body: JSON.stringify({ folder_id: target || '' }) });
    if (!result?.updated) { toasts.problem(apiErrorMessage(result?.detail, 'Note not moved.')); return; }
    local.current.removed([note.id]);
    update(current => ({ notes: current.notes.filter(item => item.id !== note.id) }));
    toasts.say('Moved to ' + placeName(target));
    focusRow(next);
  }

  async function moveLecture(lecture, target) {
    const next = neighbourOf('lecture:' + lecture.id);
    const result = await updateLecture({ id: lecture.id, folder_id: target });
    if (result?.detail) { toasts.problem(apiErrorMessage(result.detail, 'Lecture not moved.')); return; }
    update(current => ({ lectures: current.lectures.filter(item => item.id !== lecture.id) }));
    toasts.say('Moved to ' + placeName(target));
    focusRow(next);
  }

  function removeLecture(lecture) {
    const key = 'lecture:' + lecture.id;
    const next = neighbourOf(key);
    setConfirm({
      title: `Delete ${lecture.title}?`,
      onConfirm: async () => {
        setConfirm(null);
        const result = await deleteLecture(lecture.id);
        if (result?.detail) { toasts.problem(apiErrorMessage(result.detail, 'Lecture not deleted.')); focusRow(key); return; }
        update(current => ({ lectures: current.lectures.filter(item => item.id !== lecture.id) }));
        toasts.say('Deleted');
        focusRow(next);
      },
    });
  }

  // Delete with Undo: the row goes at once and focus goes to the host's Undo. The delete takes the one Undo slot:
  // Mark done (already saved) or an earlier delete (sent now) become final, and the host's line names them.
  // When the Undo leaves with focus on it: back to the row that came back, else to the row after the one that left.
  function removeWithUndo(item) {
    const next = neighbourOf(item.row);
    remove({ ...item, next }, { focusAfter: why => (why === 'undone' ? rowTarget(rowEl(item.row)) : rowTarget(rowEl(next))) || document.querySelector('#cls-panel') });
  }

  // Rename in the row: Enter saves and Escape cancels, and focus goes back to the row's ⋯; leaving the
  // box (a click elsewhere) saves and lets focus go where it went.
  async function saveRowName(event, refocus = false) {
    event?.preventDefault();
    const editing = renamingRow;
    if (!editing) return;
    setRenamingRow(null);
    if (refocus) focusRow(editing.kind + ':' + editing.id);
    const title = editing.value.trim();
    if (!title) return;
    if (editing.kind === 'chat') {
      const result = await renameChat(editing.id, title);
      if (!result.ok) showChatMessage(result.message);
      return;
    }
    const result = await apiFetch('/guides/' + editing.id + '/rename', { method: 'PATCH', body: JSON.stringify({ title }) });
    if (result?.title) update(current => ({ guides: current.guides.map(item => (item.id === editing.id ? { ...item, title: result.title } : item)) }));
    else toasts.problem(apiErrorMessage(result?.detail, 'Guide not renamed.'));
  }
  function cancelRowName() {
    const editing = renamingRow;
    setRenamingRow(null);
    if (editing) focusRow(editing.kind + ':' + editing.id);
  }

  async function toggleStar(guide) {
    update(current => ({ guides: current.guides.map(item => (item.id === guide.id ? { ...item, is_bookmarked: !item.is_bookmarked } : item)) }));
    const result = await apiFetch('/guides/' + guide.id + '/bookmark', { method: 'PATCH' });
    if (typeof result?.is_bookmarked === 'boolean') update(current => ({ guides: current.guides.map(item => (item.id === guide.id ? { ...item, is_bookmarked: result.is_bookmarked } : item)) }));
  }

  function deleteGuide(guide) {
    // A guide moved in from an old note takes that note with it (pages/smartnotes.js).
    const note = String(guide.source_type || '').startsWith('note:') ? ['/smart_notes/' + guide.source_type.slice(5)] : [];
    removeWithUndo({ id: guide.id, title: guide.title, also: note, row: 'guide:' + guide.id });
  }

  // Move to class: Miscellaneous, then the student's other classes (as Library lists them). Its key
  // brings Escape from the list of classes back to this item.
  const moveTo = onMove => ({
    key: 'move', label: 'Move to class', icon: FolderInput, items: [
      { key: 'none', label: NO_CLASS, onSelect: () => onMove(null) },
      ...otherClasses.map(item => ({ key: item.id, label: className(item), meta: classLabel(item.name).code || undefined, onSelect: () => onMove(item.id) })),
    ],
  });

  function guideMenu(guide) {
    return [
      { key: 'open', label: 'Open guide', icon: ArrowUpRight, onSelect: () => router.push('/guide/' + guide.id) },
      { key: 'rename', label: 'Rename', icon: Pencil, onSelect: () => setRenamingRow({ kind: 'guide', id: guide.id, value: guide.title || '' }) },
      moveTo(target => moveGuideTo(guide, target)),
      { key: 'star', label: guide.is_bookmarked ? 'Unstar' : 'Star', icon: Star, onSelect: () => toggleStar(guide) },
      { key: 'delete', label: 'Delete', icon: Trash2, danger: true, onSelect: () => deleteGuide(guide) },
    ];
  }

  function otherMenu(item) {
    const source = item.kind === 'note' ? data.notes.find(note => note.id === item.id) : data.lectures.find(lecture => lecture.id === item.id);
    if (item.kind === 'note') return [
      { key: 'open', label: 'Open note', icon: ArrowUpRight, onSelect: () => router.push(item.href) },
      moveTo(target => moveNote(source, target)),
      { key: 'delete', label: 'Delete note', icon: Trash2, danger: true, onSelect: () => removeWithUndo({ id: item.id, title: item.title, path: '/smart_notes/' + item.id, row: 'note:' + item.id }) },
    ];
    return [
      { key: 'open', label: 'Open lecture', icon: ArrowUpRight, onSelect: () => router.push(item.href) },
      moveTo(target => moveLecture(source, target)),
      { key: 'delete', label: 'Delete lecture', icon: Trash2, danger: true, onSelect: () => removeLecture(source) },
    ];
  }

  // ---- Chats ----
  // ← in the chat: back to the class (browser Back does the same).
  function backToClass() {
    if (routeChat) { leaveChatRoute(); return; }
    // Before the chat had its address (the first answer still coming): close it here.
    setClosed(true);
    setVoiceOpen(false);
    setChat(null);
    keepOpenChat(null);
    window.dispatchEvent(new Event('cordia:tutor-new'));
  }

  // A chat leaves this class's list (deleted, or moved to another class): focus goes to the chat
  // toast's Undo when it has one, else to the next row.
  function chatGone(next, gone = '') {
    // The chat toast is drawn by the chat store a moment after the answer, and its Undo chip takes focus only once
    // it is fully shown (components/ToastHost.js): wait for that (up to ~900ms) before falling back to the next
    // row, so focus doesn't land on the row while Undo is coming.
    const started = performance.now();
    const attempt = () => {
      const undoButton = document.querySelector('.c-toast-host [data-toast="undo"].c-chat-toast[data-ready] button');
      if (undoButton) { undoButton.focus({ preventScroll: true }); watchChatUndo(undoButton, next, gone); return; }
      if (performance.now() - started < 900) { requestAnimationFrame(attempt); return; }
      (rowTarget(rowEl(next)) || document.querySelector('#cls-panel'))?.focus({ preventScroll: true });
    };
    requestAnimationFrame(attempt);
  }
  // The chat toast (components/ChatToast.js) is the sidebar's; when it goes with focus on its Undo, focus
  // comes back to this list: the chat itself when Undo brought it back, else the row after it.
  function watchChatUndo(button, next, gone) {
    const timer = setInterval(() => {
      if (button.isConnected) return;
      clearInterval(timer);
      const active = document.activeElement;
      if (alive.current && (!active || active === document.body)) focusSoon(() => rowTarget(rowEl(gone)) || rowTarget(rowEl(next)) || document.querySelector('#cls-panel'));
    }, 100);
    setTimeout(() => clearInterval(timer), 30000);
  }
  function moveChatRow(row, target) {
    const next = neighbourOf('chat:' + row.id);
    moveChat(row.id, target).then(result => {
      if (!result.ok) { showChatMessage(result.message); return; }
      if (String(target || '') !== String(folder.id)) focusRow(next);
    });
  }
  function deleteChatRow(row) {
    const next = neighbourOf('chat:' + row.id);
    deleteChat(row.id).then(result => {
      if (!result.ok) { showChatMessage(result.message); return; }
      chatGone(next, 'chat:' + row.id);
    });
  }

  // A chat's ⋯: the chat's own actions (Rename, Move to class, Delete with Undo, as in Recent
  // chats), once saved chats can be changed on this backend.
  const chatMoveItems = (current, onMove) => [
    { key: 'none', label: 'No class', icon: dot(0), current: current !== undefined && !current, onSelect: () => onMove(null) },
    ...classes.filter(item => current !== undefined || String(item.id) !== String(folder.id)).map(item => ({ key: String(item.id), label: item.code, meta: item.name !== item.code ? item.name : undefined, icon: dot(item.tone), current: current !== undefined && String(current || '') === String(item.id), onSelect: () => onMove(String(item.id)) })),
  ];
  function chatMenu(row) {
    return [
      { key: 'open', label: 'Open chat', icon: ArrowUpRight, onSelect: () => router.push(chatHref(row.id)) },
      ...(chatsEditable ? [
        { key: 'rename', label: 'Rename', icon: PenLine, onSelect: () => setRenamingRow({ kind: 'chat', id: row.id, value: row.title || '' }) },
        { key: 'move', label: 'Move to class', icon: FolderInput, items: chatMoveItems(undefined, target => moveChatRow(row, target)) },
        { key: 'delete', label: 'Delete', icon: Trash2, danger: true, onSelect: () => deleteChatRow(row) },
      ] : []),
    ];
  }

  // The open chat's ⋯ in its header (as the chat page has it, pages/home.js): Rename in place, Move to
  // class (the composer's class follows), Delete with Undo (the class shows again).
  function beginChatRename() { renameChatDone.current = false; setRenamingChat(true); }
  async function renameOpenChat(value, save = true) {
    if (renameChatDone.current) return;
    renameChatDone.current = true;
    setRenamingChat(false);
    focusSoon(() => chatMenuButton.current);
    const next = String(value || '').split(/\s+/).filter(Boolean).join(' ');
    if (!save || !next || !chat || next === chatName) return;
    const before = chat.title;
    setChat(current => (current ? { ...current, title: next, renamed: true } : current));
    const result = await renameChat(chat.id, next);
    if (!result.ok && alive.current) { setChat(current => (current ? { ...current, title: before } : current)); showChatMessage(result.message); }
  }
  async function moveOpenChat(target) {
    const before = chat.class_id;
    // Moving files the chat elsewhere; on this page the Tutor stays in this class (CLASS-SCOPE).
    setChat(current => ({ ...current, class_id: target }));
    const result = await moveChat(chat.id, target);
    if (!result.ok && alive.current) {
      setChat(current => (current ? { ...current, class_id: before } : current));
      showChatMessage(result.message);
    }
  }
  async function deleteOpenChat() {
    const result = await deleteChat(chat.id);
    if (!alive.current) return;
    if (!result.ok) { showChatMessage(result.message); return; }
    backToClass();
    chatGone('');
  }

  // ---- Deadlines ----
  // Done leaves Due soon at once; Undo in the toast puts it back (the Deadlines tab's box does too).
  // Focus goes to the toast's Undo, and back to the row when it is undone.
  async function markDone(item, done = true) {
    const key = 'due:' + item.id;
    const next = done ? neighbourOf(key) : '';
    const mark = value => update(current => ({ deadlines: (current.deadlines || []).map(row => (row.id === item.id ? { ...row, done: value } : row)) }));
    mark(done);
    if (await setDeadlineDone(item.id, done)) {
      if (done) {
        // This Undo takes the one slot (lib/toasts.js): a delete still waiting is sent now (as a second delete does),
        // an earlier Mark done stays done, and the host's line names what became final.
        const title = deadlineTitle(item);
        toasts.undo({
          title, verb: 'marked done', text: undoLine(title, 'marked done'), focus: true,
          onUndo: () => markDone(item, false),
          focusAfter: why => (why === 'undone' ? rowTarget(rowEl(key)) : rowTarget(rowEl(next))) || document.querySelector('.cls-due'),
        });
      } else focusRow(key, '.cls-due');
      return;
    }
    mark(!done);
    toasts.problem('That didn’t save. Try again.');
    focusRow(key, '.cls-due');
  }

  // ---- Menus ----
  const classMenu = [
    { key: 'new', label: 'New in this class', icon: Plus, onSelect: () => openNewSheet('', { folderId: folder.id }) },
    ...(data.guides.length && UUID.test(folder.id) ? [{ key: 'mix', label: 'Study a mix from this class', icon: Play, onSelect: () => router.push('/session?scope=folder&id=' + folder.id) }] : []),
    { key: 'rename', label: 'Rename class', icon: Pencil, onSelect: () => setRenaming(name) },
    { key: 'cover', label: 'Change cover and colour', icon: ImageIcon, onSelect: () => setCoverOpen(true) },
    ...(folder.class_id ? [] : [{ key: 'code', label: 'Add course code', icon: Hash, onSelect: () => { setTab('deadlines'); setAddingCode(true); } }]),
    { key: 'delete', label: 'Delete class', icon: Trash2, danger: true, onSelect: deleteClass },
  ];
  const shared = Boolean(folder.class_id) && data.shareDefault === true && !cls?.sharing_blocked;
  const shareItems = [
    ...(folder.class_id && !cls?.sharing_blocked ? [
      { key: 'private', label: 'Private', meta: 'New guides here stay yours', icon: Lock, current: !shared, onSelect: () => chooseShare(false) },
      { key: 'share', label: `Share with ${code}`, meta: 'New guides here go to classmates', icon: Users, current: shared, onSelect: () => chooseShare(true) },
    ] : []),
    ...(cls?.sharing_blocked ? [{ key: 'blocked', label: 'Sharing is off for this class', icon: Lock, disabled: true }] : []),
    ...(!folder.class_id ? [{ key: 'code', label: 'Add course code to share', meta: 'Classmates see sets shared with the code', icon: Hash, onSelect: () => { setTab('deadlines'); setAddingCode(true); } }] : []),
    ...(folder.class_id && data.showName !== null ? [{ key: 'name', label: data.showName ? 'Hide my first name on shared sets' : 'Show my first name on shared sets', icon: UserRound, onSelect: toggleShowName }] : []),
    ...(CLASSROOMS_ON ? [{ key: 'room', label: 'Add to classroom', icon: Plus, onSelect: () => setClassroomOpen(true) }] : []),
  ];

  const needsCode = (
    <div className="cls-pane cls-needs-code">
      <p className="cls-line">Add this class’s course code to see sets classmates share and your Canvas deadlines.</p>
      {addingCode
        ? <AddClass folderId={folder.id} onCancel={() => setAddingCode(false)} onAdded={() => { setAddingCode(false); invalidateFolders(); load(); }} />
        : <button type="button" className="c-btn c-btn--secondary" onClick={() => setAddingCode(true)}><Hash {...ICON} />Add course code</button>}
    </div>
  );

  // ---- Rows ----
  const renameField = ariaLabel => (
    <form className="cls-row-main" onSubmit={event => saveRowName(event, true)}>
      <input className="c-input" value={renamingRow.value} maxLength={200} onChange={event => setRenamingRow({ ...renamingRow, value: event.target.value })} onBlur={() => saveRowName()} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancelRowName(); } }} aria-label={ariaLabel} autoFocus />
    </form>
  );

  function guideRow(guide) {
    const tally = tallies[guide.id];
    const lead = exam?.guideId === guide.id && Number.isFinite(exam.percent);
    const parts = masteryParts(tally);
    const learnHref = `/learn/${encodeURIComponent(guide.id)}${lead ? `?test=${exam.date}` : ''}`;
    return (
      <li key={guide.id} data-row={'guide:' + guide.id} className={'cls-row' + (lead ? ' is-lead' : '')}>
        {lead
          ? <span className="cls-row-ring"><ProgressRing value={exam.percent / 100} size={36} stroke={3.5} label={false} title={`${exam.percent}% ready for the next exam`} /></span>
          : <span className="cls-tile"><FileText {...ICON} /></span>}
        {renamingRow?.kind === 'guide' && renamingRow.id === guide.id ? renameField('Guide title') : (
          <Link href={'/guide/' + guide.id} className="cls-row-main" data-agent-target={'guide.row:' + guide.id}>
            <span className="cls-row-title">{guide.title || 'Untitled guide'}</span>
            <span className="c-meta c-truncate">{guideMeta(guide, tally)}</span>
          </Link>
        )}
        {tally?.total > 0 && (
          <span className="cls-mastery">
            {!lead && (
              <span className="cls-bar" aria-hidden="true">
                {parts.map(part => <span key={part.key} className={'is-' + part.key} style={{ flexGrow: part.count }} />)}
              </span>
            )}
            <span className="c-meta">{masteredLine(tally)}</span>
          </span>
        )}
        <Link href={learnHref} className="c-btn c-btn--secondary cls-learn" aria-label={`Learn ${guide.title || 'this guide'}`}>Learn</Link>
        <Menu label={`More for ${guide.title || 'this guide'}`} items={guideMenu(guide)} triggerClassName={MORE} />
      </li>
    );
  }

  function otherRow(item) {
    const Icon = item.kind === 'note' ? NotebookPen : AudioLines;
    return (
      <li key={item.kind + item.id} data-row={item.kind + ':' + item.id} className="cls-row">
        <span className="cls-tile"><Icon {...ICON} /></span>
        <Link href={item.href} className="cls-row-main">
          <span className="cls-row-title">{item.title}</span>
          <span className="c-meta">{[item.kind === 'note' ? 'Note' : 'Lecture', shortDay(item.date)].filter(Boolean).join(' · ')}</span>
        </Link>
        <Menu label={`More for ${item.title}`} items={otherMenu(item)} triggerClassName={MORE} />
      </li>
    );
  }

  function chatRow(row) {
    const title = row.title || 'Tutor chat';
    return (
      <li key={row.id} data-row={'chat:' + row.id} className="cls-row">
        <span className="cls-tile"><MessageCircle {...ICON} /></span>
        {renamingRow?.kind === 'chat' && renamingRow.id === row.id ? renameField('Chat title') : (
          <Link href={chatHref(row.id)} className="cls-row-main">
            <span className="cls-row-title">{title}</span>
            <span className="c-meta">{shortDay(row.updated_at || row.created_at)}</span>
          </Link>
        )}
        <Menu label={`More for ${title}`} items={chatMenu(row)} triggerClassName={MORE} />
      </li>
    );
  }

  const setCount = classData?.sets?.length || 0;
  const shownChats = visibleChats(chats, everyChat);
  const panels = {
    chats: chats.length ? (
      <>
        <ul id="cls-chats" className="cls-pane cls-rows">{shownChats.rows.map(chatRow)}</ul>
        {shownChats.more && <button type="button" className="c-btn c-btn--quiet cls-chats-all" aria-expanded={everyChat} aria-controls="cls-chats" onClick={() => setEveryChat(all => !all)}>{everyChat ? 'Show fewer' : `See all ${shownChats.total}`}</button>}
      </>
    ) : chatsFailed ? (
      <div className="cls-pane cls-empty" role="alert">
        <MessageCircle size={24} strokeWidth={1.75} aria-hidden="true" />
        <p className="cls-line">This class’s chats didn’t load</p>
        <button type="button" className="c-btn c-btn--secondary" onClick={load}>Retry</button>
      </div>
    ) : (
      <div className="cls-pane cls-empty">
        <MessageCircle size={24} strokeWidth={1.75} aria-hidden="true" />
        <p className="cls-line">No chats in this class yet</p>
        <p className="c-meta">Ask about this class above to start a chat.</p>
      </div>
    ),
    guides: (
      <>
        {guides.length + others.length > 0 ? (
          <>
            {phone && <div className="cls-view"><ViewToggle view={listView} onChange={chooseListView} /></div>}
            <ul className={'cls-pane cls-rows' + (phone && listView === 'cards' ? ' is-cards' : '')}>
              {guides.map(guideRow)}
              {others.map(otherRow)}
            </ul>
          </>
        ) : (
          <div className="cls-pane cls-empty">
            <BookOpen size={24} strokeWidth={1.75} aria-hidden="true" />
            <p className="cls-line">No guides in this class yet</p>
            <p className="c-meta">Attach slides, a PDF or a lecture above and ask for a guide, or start one from New.</p>
            <button type="button" className="c-btn c-btn--secondary" onClick={() => openNewSheet('', { folderId: folder.id })}><Plus {...ICON} />New in this class</button>
          </div>
        )}
        {folder.class_id ? (
          <section className="cls-sets">
            <button type="button" className="cls-sets-toggle" aria-expanded={setsOpen} aria-controls="cls-sets-body" onClick={() => setSetsOpen(open => !open)}>
              <Users {...ICON} />
              <span className="cls-sets-label">Class sets</span>
              <span className="c-meta">{cls?.sharing_blocked ? 'Sharing is off' : setCount ? `${setCount} shared by classmates` : 'None shared yet'}</span>
              <ChevronDown {...SMALL} className={'cls-sets-chevron' + (setsOpen ? ' is-open' : '')} />
            </button>
            {setsOpen && (
              <div id="cls-sets-body" className="cls-sets-body">
                {CLASSROOMS_ON && <CourseClassrooms classId={folder.class_id} onToast={toasts.say} />}
                <ClassSets classId={folder.class_id} onToast={toasts.say} initial={classData} />
              </div>
            )}
          </section>
        ) : !guides.length ? null : (
          <p className="c-meta cls-sets-hint">Add this class’s course code (⋯ › Add course code) to see sets classmates share.</p>
        )}
      </>
    ),
    files: course ? (
      <div className="cls-files">
        <div className="cls-files-head">
          <span className="c-meta">{data.lastSynced ? `Synced from Canvas ${syncAgo(data.lastSynced)}` : 'From Canvas'}</span>
          <span className="cls-files-actions">
            <Link href={CANVAS_HREF} className="c-btn c-btn--quiet cls-small-btn">Canvas settings</Link>
            <button type="button" className="c-btn c-btn--secondary cls-small-btn" onClick={syncNow} disabled={syncing}><RefreshCw {...SMALL} />{syncing ? 'Syncing…' : 'Sync now'}</button>
          </span>
        </div>
        <div className="cls-pane cls-files-body"><CourseFiles course={course} /></div>
      </div>
    ) : null,
    deadlines: !folder.class_id ? needsCode : <ClassDeadlines classId={folder.class_id} deadlines={deadlines} onOpen={setPlanning} when={dueWhen} />,
    grades: course ? <ClassGrades courseId={course.id} guides={data.guides} onMakeGuide={() => setTab('files')} /> : null,
  };

  const overlays = (
    <>
      {confirm && <ConfirmDialog title={confirm.title} confirmLabel="Delete" onConfirm={confirm.onConfirm} onCancel={() => setConfirm(null)} />}
      {coverOpen && (
        <ClassCoverSheet folder={folder} titles={data.guides.map(guide => guide.title)} onClose={() => setCoverOpen(false)}
          onSaved={saved => { update(current => ({ folder: { ...current.folder, ...saved }, folders: current.folders.map(item => (item.id === saved.id ? { ...item, ...saved } : item)) })); setCoverOpen(false); invalidateFolders(); toasts.say('Cover saved'); }} />
      )}
      {classroomOpen && (
        <AddToClassroom item={{ type: 'folder', id: folder.id, title: folder.name, mine: true }}
          onClose={() => setClassroomOpen(false)} onAdded={room => { setClassroomOpen(false); toasts.say(`Shared with ${room?.name || 'the classroom'}`); }} />
      )}
      {planning && <AssignmentSheet item={planning} onClose={() => setPlanning(null)} />}
    </>
  );

  // ---- A chat started or opened here (DESIGN-SPEC 4.3): the conversation scrolls, the composer sits under it ----
  // A chat started here is named by its first question until it is renamed (a new chat's own title is a placeholder).
  // The server's title (the model's, else its cleaned-up fallback) once the list has it; never the raw first message.
  const savedChat = chat ? (allChats.chats || []).find(item => item.id === chat.id) : null;
  const chatName = chat && chat.renamed && chat.title ? chat.title : savedChat?.title || (chat && !chat.here && chat.title) || chatTitle(messages);
  const voiceMode = voiceOpen && <VoiceMode key="voice" tutor={tutor} onClose={() => setVoiceOpen(false)} />;
  const shownTutor = messages === tutor.messages ? tutor : { ...tutor, messages };
  if (chatting) {
    return (
      <>
      <div ref={tutor.rootRef} className={'chat-home is-chat cls-chat' + (tutor.attachDropActive ? ' is-drop' : '')}>
        <Head><title>{pageTitle(name)}</title></Head>
        <header className="chat-home-top">
          <button type="button" className="c-icon-btn chat-home-back" data-agent-target="class.back" onClick={backToClass} aria-label={`Back to ${name}`}><ArrowLeft {...ICON} /></button>
          {renamingChat ? (
            <input className="chat-home-rename" defaultValue={chatName} aria-label="Chat title" maxLength={120} autoFocus
              onFocus={event => event.currentTarget.select()}
              onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); renameOpenChat(event.currentTarget.value); }
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); renameOpenChat('', false); }
              }}
              onBlur={event => renameOpenChat(event.currentTarget.value)} />
          ) : <h1 className="chat-home-title c-truncate">{chatName}</h1>}
          {picked && !renamingChat && <span className="chat-home-chip"><span className="c-class-dot" style={{ '--dot': `var(--cover-ink-${picked.tone})` }} aria-hidden="true" />{picked.code}</span>}
          {/* The chat's ⋯, as on the chat page (pages/home.js): once the chat exists and chats can be changed here. */}
          {chat && chatsEditable && (
            <span className="chat-home-menu">
              <Menu label="Chat options" triggerRef={chatMenuButton} items={[
                { key: 'rename', label: 'Rename', icon: PenLine, onSelect: beginChatRename },
                { key: 'move', label: 'Move to class', icon: FolderInput, items: chatMoveItems(chat.class_id || '', moveOpenChat) },
                { key: 'delete', label: 'Delete', icon: Trash2, danger: true, onSelect: deleteOpenChat },
              ]} />
            </span>
          )}
        </header>
        <div className="chat-home-stage">
          <div className="cordia-tutor-messages chat-home-thread" aria-live="polite">
            <div className="chat-home-column">
              <TutorMessages tutor={shownTutor} avatar />
              <div ref={tutor.endRef} />
            </div>
          </div>
          <div className="chat-home-composer">
            <Composer tutor={tutor} classes={classes} classId={classId} onClassChange={setClassId} lockClass voice={voice} variant="chat" docked autoFocus />
          </div>
        </div>
        <p className="chat-home-note">The Tutor answers from your class material. Check anything that matters before you rely on it.</p>
        {overlays}
      </div>
      {voiceMode}
      </>
    );
  }

  return (
    <>
    <Reveal phase={gate}>
      <div ref={tutor.rootRef} className={'cls-v2' + (tutor.attachDropActive ? ' is-drop' : '')} aria-busy={reading > 0 ? 'true' : undefined}>
        <Head><title>{pageTitle(name)}</title></Head>
        <header className="cls-head">
          <button type="button" className="cls-cover" style={{ '--cv': `var(--cover-${tone})`, '--cv-ink': `var(--cover-ink-${tone})` }} onClick={() => setCoverOpen(true)} aria-label={`Change cover for ${name}`}>
            <CoverIcon size={28} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <div className="cls-head-text">
            {renaming !== null ? (
              <form onSubmit={saveName}>
                <input className="c-input cls-name-input" value={renaming} maxLength={100} onChange={event => setRenaming(event.target.value)} onBlur={saveName} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setRenaming(null); focusSoon(() => classMenuButton.current); } }} aria-label="Class name" autoFocus />
              </form>
            ) : <h1 className="cls-name">{name}</h1>}
            {meta && <span className="c-meta cls-head-meta">{meta}</span>}
          </div>
          <div className="cls-head-actions">
            <Menu
              label={`Sharing: ${shared ? `shared with ${code}` : 'private'}`}
              items={shareItems}
              triggerClassName="c-btn c-btn--secondary cls-share"
              trigger={<>{shared ? <Users {...SMALL} /> : <Lock {...SMALL} />}<span>{shared ? `Shared with ${code}` : 'Private'}</span></>}
            />
            <Menu label="Class options" items={classMenu} triggerRef={classMenuButton} />
          </div>
        </header>

        <div className="cls-composer">
          <UnsentMessages tutor={tutor} />
          <Composer tutor={tutor} classes={classes} classId={classId} onClassChange={setClassId} lockClass voice={voice} variant="chat" showError />
          {/* The class's own study tools: each opens on this class's sets. */}
          {guides.length > 0 && (
            <nav className="cls-tools" aria-label="Study this class">
              {GUIDE_TABS.filter(tool => CLASS_TOOL_ICONS[tool.key]).map(tool => {
                const Icon = CLASS_TOOL_ICONS[tool.key];
                return <Link key={tool.key} className="c-btn c-btn--secondary c-btn--sm" href={classToolHref(tool.key, classId)} data-agent-target={'class.tool.' + tool.key}><Icon {...SMALL} />{(phone && tool.short) || tool.label}</Link>;
              })}
            </nav>
          )}
        </div>

        <div className="cls-cols">
          <section className="cls-main" aria-label="Class material">
            <SegmentedControl kind="tabs" label="Class sections" className="cls-tabs" scroller innerRef={tabsRef}>
              {classTabs(Boolean(course)).map(item => (
                <button key={item.key} id={'cls-tab-' + item.key} type="button" role="tab" aria-selected={tab === item.key} aria-controls="cls-panel" className={tab === item.key ? 'is-active' : ''} data-agent-target={'class.tab.' + item.key} onClick={() => setTab(item.key)}>
                  {item.label}{item.key === 'guides' && <span className="cls-count">{guides.length + others.length}</span>}
                </button>
              ))}
            </SegmentedControl>
            <div id="cls-panel" role="tabpanel" aria-labelledby={'cls-tab-' + tab} className="cls-panel" tabIndex={-1}>
              {panels[tab]}
            </div>
          </section>

          {(showExam || showDue) && (
            <aside className="cls-aside" aria-label="Exam and deadlines">
              {showExam && <ClassExamCard exam={exam} folderId={folder.id} className={name} hasGuides={data.guides.length > 0} onPlan={setPlanning} openLearn={guides[0] ? `/learn/${encodeURIComponent(guides[0].id)}` : undefined} />}
              {showDue && (
                <section className="cls-pane cls-due" aria-labelledby="cls-due-title" tabIndex={-1}>
                  <h2 id="cls-due-title" className="cls-due-title">Due soon</h2>
                  {soon.length ? (
                    <ul className="cls-due-list">
                      {soon.map(item => (
                        <li key={item.id} data-row={'due:' + item.id} className="cls-due-item">
                          <button type="button" className="cls-due-row" onClick={() => setPlanning(item)}>
                            <span className="cls-due-main">
                              <span className="cls-due-name c-truncate">{deadlineTitle(item)}</span>
                              <span className="c-meta">{dueWhen(item.due_at)}</span>
                            </span>
                          </button>
                          <Menu label={`More for ${deadlineTitle(item)}`} triggerClassName={MORE} items={[
                            { key: 'plan', label: 'Plan it', icon: CalendarCheck, onSelect: () => setPlanning(item) },
                            { key: 'done', label: 'Mark done', icon: Check, onSelect: () => markDone(item) },
                          ]} />
                        </li>
                      ))}
                    </ul>
                  ) : <p className="c-meta cls-due-none">Nothing due in this class</p>}
                  {grade && (
                    <button type="button" className="cls-due-row is-grade" onClick={() => setTab('grades')}>
                      <span className="cls-due-main">
                        <span className="cls-due-name">Grade estimate</span>
                        <span className="c-meta">From your scores in Canvas</span>
                      </span>
                      <span className="cls-grade">{[grade.percent, grade.letter].filter(Boolean).join(' · ')}</span>
                    </button>
                  )}
                </section>
              )}
            </aside>
          )}
        </div>
        {overlays}
      </div>
      <ClassProjectStyles />
    </Reveal>
    {voiceMode}
    </>
  );
}

function ClassProjectStyles() {
  return (
    <style jsx global>{`
      /* The page fills the space right of the sidebar, 12px in (DESIGN-SPEC 3.1). */
      @media (min-width: 768px) {
        :root[data-shell='new'] .app-shell:has(.cls-v2) .main-content { padding: 0 var(--side-gap) !important; }
        :root[data-shell='new'] .app-shell:has(:is(.cls-v2, .cls-chat)) .workspace-route { max-width: none; }
      }
      .cls-v2 { box-sizing: border-box; display: flex; flex-direction: column; gap: 20px; min-width: 0; padding: var(--side-gap) 0; }
      .cls-v2.is-drop .composer { outline: 2px dashed var(--focus-ring); outline-offset: 2px; }

      /* Header: the 56px cover tile, the name in Newsreader 40, code and sync, sharing and ⋯. */
      .cls-head { display: flex; flex-wrap: wrap; align-items: center; gap: 16px; min-width: 0; padding: 0 4px; }
      .cls-cover {
        flex: none; display: grid; place-items: center; width: 56px; height: 56px; padding: 0; border: 0; border-radius: 16px; cursor: pointer;
        background: var(--cv); color: var(--cv-ink); box-shadow: var(--glass-inner-shadow);
        transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
      }
      @media (hover: hover) { .cls-cover:hover { transform: var(--lift); box-shadow: var(--glass-inner-shadow), var(--lift-shadow); } }
      .cls-cover:active { transform: var(--press); }
      .cls-head-text { flex: 1 1 280px; display: grid; gap: 4px; min-width: 0; }
      .cls-head h1.cls-name { margin: 0; color: var(--ink); font: 600 2.5rem/1.12 var(--font-display) !important; letter-spacing: -0.015em !important; text-wrap: balance; overflow-wrap: anywhere; }
      .cls-head .cls-name-input { height: 52px; width: min(640px, 100%); font: 600 1.75rem/1.15 var(--font-display); }
      .cls-head-meta { font-variant-numeric: tabular-nums; }
      .cls-head-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
      .cls-head-actions .cls-share { height: 40px; min-height: 40px; padding: 0 16px; gap: 8px; }
      .cls-head-actions .cls-share .lucide { color: var(--muted); }

      .cls-composer { display: grid; gap: 12px; min-width: 0; }
      .cls-chats-all { align-self: flex-start; }
      .cls-tools { display: flex; flex-wrap: wrap; gap: 8px; }

      /* Two columns: the tabs and list (flex 2, at least 520px) and the exam aside (flex 1, at least
         300px). With less room than both need (below 900px), the aside goes below. */
      .cls-cols { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 16px; min-width: 0; }
      .cls-main { flex: 2 1 520px; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
      .cls-aside { flex: 1 1 300px; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
      .cls-main .cls-tabs { align-self: flex-start; max-width: 100%; overflow-x: auto; scrollbar-width: none; }
      .cls-main .cls-tabs::-webkit-scrollbar { display: none; }
      .cls-main .cls-tabs button { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
      .cls-count { color: var(--muted); font-variant-numeric: tabular-nums; }
      .cls-panel { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
      .cls-panel:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 4px; border-radius: 20px; }

      /* A resting pane of glass (DESIGN-SPEC 2.3): 20px corners, 8px inside. */
      .cls-pane {
        position: relative; isolation: isolate; box-sizing: border-box; margin: 0; padding: 8px; list-style: none; border-radius: 20px;
        background: var(--glass-sheen), var(--glass-fill); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-shadow-rest);
      }
      .cls-pane::before { content: ''; position: absolute; inset: 0; z-index: -1; border-radius: inherit; pointer-events: none; background: var(--glass-grain) repeat; background-size: 180px 180px; opacity: var(--glass-grain-opacity); }
      .cls-pane::after { content: ''; position: absolute; inset: 0; border-radius: inherit; padding: 1px; pointer-events: none; background: var(--glass-rim); -webkit-mask: var(--glass-rim-mask-webkit); -webkit-mask-composite: xor; mask: var(--glass-rim-mask); }
      /* One frost per spot: nothing on the pane blurs again. */
      .cls-pane :not(.c-menu) { -webkit-backdrop-filter: none; backdrop-filter: none; }
      .cls-rows { display: flex; flex-direction: column; }
      .cls-line { margin: 0; color: var(--ink); font: 600 1.0625rem/1.4 var(--font-sans); }

      /* Rows (DESIGN-SPEC 4.4): a 40px tile, the title and its meta, the mastery bar, Learn and ⋯. */
      .cls-row { display: flex; align-items: center; gap: 16px; min-height: 68px; padding: 12px 12px 12px 20px; border-radius: 16px; transition: background-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
      @media (hover: hover) { .cls-row:hover { background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); } }
      .cls-row.is-lead { background: var(--selected-glass); box-shadow: var(--selected-glass-shadow); }
      .cls-tile { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); color: var(--muted); }
      .cls-row-ring { flex: none; display: grid; place-items: center; width: 40px; height: 40px; }
      .cls-row-ring .c-ring-track { stroke: var(--ring-track); }
      .cls-v2 .cls-row-main { flex: 1 1 auto; display: grid; gap: 2px; min-width: 0; color: var(--ink); text-decoration: none; }
      /* The row's own hover says it opens; the title is not underlined on top of it. */
      .cls-v2 a.cls-row-main:hover { text-decoration: none; }
      .cls-row-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; font: 600 1.0625rem/1.3 var(--font-sans); }
      .cls-row-main .c-input { height: 40px; }
      .cls-mastery { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .cls-bar { display: flex; gap: 2px; width: 120px; height: 6px; }
      .cls-bar > span { flex-basis: 0; min-width: 2px; border-radius: var(--r-pill); }
      .cls-bar > .is-mastered { background: var(--mastery-mastered); }
      .cls-bar > .is-familiar { background: var(--mastery-familiar); }
      .cls-bar > .is-learning { background: var(--mastery-learning); }
      .cls-bar > .is-new { background: var(--mastery-new); }
      .cls-v2 .cls-learn { flex: none; height: 36px; min-height: 36px; padding: 0 14px; }
      /* A narrow list (the sidebar folded, a small window): the mastery bar moves under the title, so
         the title keeps the room to be read. */
      .cls-main { container: cls-main / inline-size; }
      @container cls-main (max-width: 600px) {
        .cls-row:has(.cls-mastery) {
          display: grid; grid-template-columns: 40px minmax(0, 1fr) auto auto; grid-template-areas: 'tile main learn more' 'tile bar learn more';
          column-gap: 16px; row-gap: 8px;
        }
        .cls-row:has(.cls-mastery) > :is(.cls-tile, .cls-row-ring) { grid-area: tile; }
        .cls-row:has(.cls-mastery) > .cls-row-main { grid-area: main; }
        .cls-row:has(.cls-mastery) > .cls-mastery { grid-area: bar; flex-direction: row; align-items: center; justify-content: flex-start; gap: 10px; }
        .cls-row:has(.cls-mastery) > .cls-learn { grid-area: learn; }
        .cls-row:has(.cls-mastery) > .c-menu-wrap { grid-area: more; }
      }

      /* Every row's ⋯ (F3) sits at its right end: shown on hover, on keyboard focus anywhere in the row
         and while its menu is open; always on touch screens. It keeps its room, so nothing shifts. */
      .cls-v2 .cls-more { flex: none; opacity: 0; transition: opacity var(--dur) var(--ease), background-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
      .cls-v2 :is(.cls-row, .cp-row, .cls-due-item, .cls-exam):focus-within .cls-more, .cls-v2 .cls-more[aria-expanded='true'] { opacity: 1; }
      .cls-v2 .cls-more[aria-expanded='true'] { background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); }
      @media (hover: hover) { .cls-v2 :is(.cls-row, .cp-row, .cls-due-item, .cls-exam):hover .cls-more { opacity: 1; } }
      @media (hover: none) {
        .cls-v2 .cls-more { position: relative; opacity: 1; }
        .cls-v2 .cls-more::after { content: ''; position: absolute; inset: -3px; }
      }

      .cls-empty { display: grid; justify-items: center; gap: 6px; padding: 32px 24px; text-align: center; color: var(--muted); }
      .cls-empty .cls-line { margin-top: 4px; }
      .cls-empty .c-meta { margin: 0 0 6px; max-width: 46ch; }
      .cls-needs-code { display: grid; gap: 12px; padding: 20px; justify-items: start; }
      .cls-needs-code .cls-add { width: 100%; box-shadow: none; padding: 16px; background: none; border: 0; }

      /* Class sets, under the guides. */
      .cls-sets { display: grid; gap: 12px; }
      .cls-sets-toggle {
        display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; padding: 0 16px; border: 0; border-radius: 16px;
        background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); color: var(--ink); font: 600 0.9375rem/1 var(--font-sans); text-align: left; cursor: pointer;
        transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
      }
      .cls-sets-toggle .lucide { color: var(--muted); }
      @media (hover: hover) { .cls-sets-toggle:hover { transform: var(--lift); box-shadow: var(--glass-inner-shadow), var(--lift-shadow); } }
      .cls-sets-toggle:active { transform: var(--press); }
      .cls-sets-label { flex: none; }
      .cls-sets-toggle .c-meta { flex: 1 1 auto; min-width: 0; }
      .cls-sets-chevron { transition: transform var(--dur) var(--ease); }
      .cls-sets-chevron.is-open { transform: rotate(180deg); }
      .cls-sets-body { display: grid; gap: 12px; }
      .cls-sets-hint { margin: 0; padding: 0 8px; }

      .cls-files { display: grid; gap: 12px; }
      .cls-files-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 0 4px; }
      .cls-files-actions { display: flex; gap: 6px; }
      .cls-v2 .cls-small-btn { height: 36px; min-height: 36px; padding: 0 14px; font-size: 0.875rem; }
      .cls-files-body { padding: 8px; }

      /* Due soon: a resting pane, deadlines that open their assignment sheet, the grade estimate. */
      .cls-due { padding: 16px 8px 8px; display: grid; gap: 2px; }
      .cls-aside h2.cls-due-title { margin: 0; padding: 0 12px 6px; color: var(--ink); font: 600 1.0625rem/1.3 var(--font-sans) !important; letter-spacing: 0 !important; }
      .cls-due-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 2px; }
      .cls-due-item { display: flex; align-items: center; gap: 4px; border-radius: 14px; transition: background-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
      @media (hover: hover) { .cls-due-item:hover { background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); } }
      .cls-due-item .c-menu-wrap { flex: none; margin-right: 4px; }
      .cls-due-row {
        display: flex; align-items: center; gap: 12px; width: 100%; min-width: 0; min-height: 52px; padding: 6px 12px; border: 0; border-radius: 14px;
        background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer;
        transition: background-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
      }
      .cls-due-main { flex: 1 1 auto; display: grid; gap: 2px; min-width: 0; }
      .cls-due-name { font: 600 0.9375rem/1.35 var(--font-sans); }
      .cls-due-none { margin: 0; padding: 4px 12px 10px; }
      .cls-due-row.is-grade { margin-top: 4px; box-shadow: 0 -1px 0 var(--hairline); border-radius: 0 0 14px 14px; }
      @media (hover: hover) { .cls-due-row.is-grade:hover { background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); border-radius: 14px; } }
      .cls-grade { flex: none; font: 600 0.9375rem/1 var(--font-sans); font-variant-numeric: tabular-nums; }

      .cls-v2 :is(.cls-due-row, .cls-sets-toggle, .cls-cover):focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
      .cls-v2 .cp-open:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 10px; }
      .cls-chat .chat-home-top .c-icon-btn { flex: none; }

      @media (prefers-reduced-motion: reduce) {
        .cls-cover, .cls-sets-toggle, .cls-sets-chevron, .cls-v2 .cls-more { transition: none; }
        .cls-cover:hover, .cls-cover:active, .cls-sets-toggle:hover, .cls-sets-toggle:active { transform: none; }
      }
      @media (prefers-reduced-transparency: reduce) {
        .cls-pane { background: var(--surface-raised); -webkit-backdrop-filter: none; backdrop-filter: none; }
      }
    `}</style>
  );
}
