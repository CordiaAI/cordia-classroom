import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { setSheetScopeClass } from '../lib/sheetClass.mjs';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { flushSync } from 'react-dom';
import { CalendarCheck, FileText, FolderInput, GraduationCap, Layers, PenLine, Trash2 } from 'lucide-react';
import { useRequireAuth } from '../lib/auth';
import { useCachedPage } from '../lib/pageCache';
import { loadHome } from '../lib/homeData';
import { homeSuggestions } from '../lib/homeText.mjs';
import { contextLine } from '../lib/homeContext.mjs';
import { firstName, homeHeadlineFor, nextHeadlineChange } from '../lib/homeHeadline.mjs';
import { getUserId, getUserName } from '../lib/api';
import { useTutorChat } from '../lib/useTutorChat';
import { effectiveClassId, scopeFromChat, scopeLabel } from '../lib/chatScope.mjs';
import { refreshShell, shellActive, shellFlag, useNewShell } from '../lib/useNewShell';
import { invalidateFolders, latestFolders, loadFolders, onFoldersChanged } from '../lib/folders';
import { useProgress } from '../lib/progress';
import { loadOnboarding, saveOnboardingStep } from '../lib/onboarding';
import { dayOneFinished, startWalkthrough } from '../lib/walkthrough';
import { chatTitle } from '../lib/shellTools.mjs';
import { HOME_ROUTE } from '../lib/newShell.mjs';
import { pageTitle } from '../lib/pageTitle';
import { MESSAGES, outcome, sameConversation } from '../lib/chatStore.mjs';
import {
  chatHref, deleteChat, getChat, keepOpenChat, loadChats, moveChat, openChat, renameChat, showChatMessage, startChat, tutorPageFor, useChats,
} from '../lib/chats';
import { sidebarClasses } from '../components/Sidebar';
import { SCOPE_EVENT } from '../lib/scopeNote.mjs';
import { LoadGate } from '../components/CordiaLoader';
import Composer, { buildGuideFrom } from '../components/Composer';
import ClassPicker from '../components/ClassPicker';
import HomeHero from '../components/HomeHero';
import Menu from '../components/Menu';
import TutorMessages from '../components/TutorMessages';
import AssignmentSheet from '../components/AssignmentSheet';
import ToolPaneSlot from '../components/ToolPane';
import { SIDEBAR_FOLD_GAIN, foldsSidebar, paneKey, paneWidth, splitFits } from '../lib/toolPane.mjs';
import { keepSideOpen, setOpenPaneTool, setPaneFold, setPaneHost, useSideKeptOpen } from '../lib/toolPaneContext';
import { useStickToBottom } from '../lib/stickToBottom';
import { deviceSet } from '../lib/browserStore.mjs';
import { keepTutorChat } from '../lib/tutorKept.mjs';

const PILL_ICONS = { learn: GraduationCap, cards: Layers, plan: CalendarCheck };
// Home to chat: the composer moves in place to the bottom (an on-screen move: ease-in-out). The
// same move runs back when the first message can't be sent (a plan limit), so nothing snaps.
const MOVE = { duration: 280, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' };
const CHAT_ROUTE = '/chat/[id]';
// Answers that mean another tab changed things (lib/chatStore.mjs outcome).
const STALE = ['gone', 'moved', 'busy', 'missing'];
const safe = promise => promise.catch(() => null);
const one = value => (Array.isArray(value) ? value[0] : value);

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// The width the student dragged the tool pane to, kept on this device.
const PANE_WIDTH_KEY = 'cordiaPaneWidth';
function savedPaneWidth() {
  try { return Number(localStorage.getItem(PANE_WIDTH_KEY)) || null; } catch { return null; }
}

// Where an element sits in the page's layout, ignoring any transform still running on it.
function layoutTop(element) {
  let top = 0;
  for (let node = element; node; node = node.offsetParent) top += node.offsetTop;
  return top;
}

// The chat home (DESIGN-SPEC 4.1) and a chat (4.3, the chat column): one page at /home and at
// /chat/[id] (pages/chat/[id].js), shown with the new shell on (lib/newShell.mjs). The home is an
// empty chat: the headline, the composer and up to three suggestions. The first message turns it
// into its chat in place (the headline and suggestions go, the composer moves to the bottom) and the
// address becomes /chat/<id>, without reloading. A chat has a 52px header (its title, its class and
// a ⋯ menu: Rename, Move to class, Delete), the conversation, and the composer. Chats are read and
// changed through lib/chats.js, which the sidebar's Recent chats share.
export default function ChatHome() {
  const router = useRouter();
  const { ready } = useRequireAuth();
  const progress = useProgress();
  const onChat = router.pathname === CHAT_ROUTE;
  const routeId = onChat ? String(one(router.query.id) || '') : '';
  const [allowed, setAllowed] = useState(null);

  // Without the new shell showing, a chat opens on the Tutor page (the live one as it is, a saved
  // one through its resume), or the Dashboard when it can't be found.
  const leave = useCallback(() => {
    if (!onChat) { router.replace('/dashboard'); return; }
    tutorPageFor(routeId).then(({ href, keep }) => {
      if (keep) keepTutorChat(getUserId());
      router.replace(href);
    });
  }, [onChat, routeId]);

  // With the switch off, students land on the Dashboard as before.
  // With no answer on this device yet, the server is asked first (lib/useNewShell.js).
  useEffect(() => {
    if (!ready || !router.isReady) return;
    let live = true;
    const decide = on => {
      if (!live) return;
      // A chat also needs the window at least 768px wide (phones keep the Tutor page).
      const shown = Boolean(on) && (!onChat || shellActive());
      setAllowed(shown);
      if (!shown) leave();
    };
    if (shellFlag()) decide(true);
    else refreshShell().then(decide);
    return () => { live = false; };
  }, [ready, router.isReady, onChat]);

  // Narrowed below 768px while a chat is open: it moves to the Tutor page.
  const shell = useNewShell();
  useEffect(() => { if (onChat && allowed && shell === false) { setAllowed(false); leave(); } }, [shell, onChat, allowed]);

  // The page stays mounted from /home to /chat/<id> (components/Layout.js), so the move is one move.
  // It remounts its screen when a different chat opens; not when it changes its own address.
  const handoff = useRef(null);
  const [screen, setScreen] = useState({ key: 1, id: routeId });
  if (router.isReady && screen.id !== routeId) {
    const own = handoff.current === routeId;
    handoff.current = null;
    setScreen({ key: own ? screen.key : screen.key + 1, id: routeId });
  }
  const goTo = useCallback(id => {
    // Phones keep the chat on the home, as before: they have no chat address (the Tutor page is theirs).
    if (id && !shellActive()) return;
    handoff.current = id || '';
    router.replace(id ? chatHref(id) : HOME_ROUTE, undefined, { scroll: false });
  }, [router]);

  if (!ready || !allowed || !router.isReady) return null;
  return <ChatScreen key={screen.key} routeId={screen.id} goTo={goTo} progress={progress} />;
}

function ChatScreen({ routeId, goTo, progress }) {
  const router = useRouter();
  const store = useChats();
  const [classId, setClassId] = useState('');
  // The open chat: its summary and the messages it had when it was loaded (a saved chat shows these
  // until it is continued). null on the home until the first message makes one.
  const [chat, setChat] = useState(null);
  const [phase, setPhase] = useState(routeId ? 'loading' : 'ready'); // loading | ready | failed | gone
  // Something another tab did: { reason: 'gone' | 'moved' | 'network', text }.
  const [notice, setNotice] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const [planning, setPlanning] = useState(null);
  // A chat that was opened (not one made here): the scope it was left on is the picker's first value
  // (lib/useTutorChat.js, lib/chatScope.mjs); the picker is the student's from then on.
  const [chatContext, setChatContext] = useState(null);
  // The first message made a chat and then couldn't be sent (a plan limit, no connection): the page is
  // the home again at once, without waiting for the address to follow.
  const [returned, setReturned] = useState(false);
  // "Reload the chat" on the page for a chat that is gone: '' | 'loading' | 'still gone'.
  const [retry, setRetry] = useState('');
  const chatRef = useRef(null);
  chatRef.current = chat;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // The live conversation as this chat last showed it (see `trusted` below).
  const seen = useRef(null);
  const menuButton = useRef(null);
  const createdHere = useRef(false);

  // Something another tab did (a 404 or 409): one plain line above the composer with the way
  // forward, and the list looked at again. The typed text stays where it is. When the conversation
  // moved on, the chat is read again first, so carrying on opens it properly (lib/chats.js openChat).
  const reload = useRef(null);
  const report = useCallback(result => {
    const reason = result.reason;
    if (!STALE.includes(reason)) { if (reason !== 'limit') showChatMessage(result.message); return; }
    const show = () => { if (alive.current) setNotice({ reason, text: result.message || MESSAGES[reason] }); };
    if (reason === 'missing') invalidateFolders();
    loadChats({ fresh: true });
    if (reason === 'moved' && chatRef.current?.id) reload.current(chatRef.current.id, { again: true }).then(done => { if (done === 'ok') show(); });
    else show();
  }, []);

  // A new chat for the first message (from the home, or after this chat was deleted elsewhere).
  async function startNew({ session, material, question }) {
    // The scope the picker shows: a guide goes alone (the server files the chat in its class), else the class. "All classes" (no
    // class and no guide in the picker) files the chat under no class, whatever guide was last opened (H1/H1b): `unfiled`.
    const result = await startChat({ session, guideId: material?.kind === 'guide' ? material.id : null, classId: tutor.scopeGuideId ? null : classId || null, unfiled: !classId && !tutor.scopeGuideId });
    if (!alive.current) return { ok: false };
    if (!result.ok) {
      const stale = STALE.includes(result.reason);
      if (stale) report(result);
      return { ok: false, message: stale || result.reason === 'limit' ? '' : result.message };
    }
    createdHere.current = true;
    setReturned(false);
    // Filed once, as the server filed it (the class of this first message, else its guide's); the picker moves only the scope.
    const next = { ...result.chat, class_id: result.chat.class_id || null };
    setChat(next);
    setNotice(null);
    keepOpenChat({ ...next, title: chatTitle([{ role: 'user', text: question }]) });
    goTo(next.id);
    return { session: result.session };
  }

  // A saved chat carries on: it becomes the Tutor's conversation first (lib/chats.js openChat).
  async function openSaved({ session }) {
    const result = await openChat(chatRef.current.id, { session });
    if (!alive.current) return { ok: false };
    if (!result.ok) {
      report(result);
      return { ok: false, message: [...STALE, 'limit'].includes(result.reason) ? '' : result.message };
    }
    setChat(result.chat);
    setNotice(null);
    if (result.chat.id !== chatRef.current?.id) goTo(result.chat.id);
    return { session: result.session };
  }

  const onSendFailed = useCallback(({ status, detail }) => {
    const reason = outcome({ httpStatus: status, detail });
    if (STALE.includes(reason)) { report({ reason, message: MESSAGES[reason] }); return; }
    // The first message from the home didn't go through (a plan limit, or no connection): the page
    // goes back to the home it was, the same move in reverse, with the question still in the box.
    if (createdHere.current) {
      createdHere.current = false;
      setReturned(true);
      setChat(null);
      keepOpenChat(null);
      goTo('');
    }
  }, [goTo, report]);

  // The tool pane (DESIGN-SPEC 4.3, components/ToolPane.js): the study tool a reply or a rail button opens,
  // beside the chat. Only with the new shell showing (768px and up); phones keep opening the tool's page.
  const shell = useNewShell();
  const [pane, setPane] = useState(null);
  const paneNow = useRef(null);
  paneNow.current = pane;
  // Where focus goes back to when the pane closes: the card or rail button that opened it.
  const paneOpener = useRef(null);
  const closingKey = useRef('');
  const openPane = useCallback((next, from = null) => {
    if (!next) return;
    paneOpener.current = from;
    // Already open: focus moves to it rather than opening it again.
    if (paneKey(paneNow.current) === paneKey(next)) { document.getElementById('tool-pane-title')?.focus({ preventScroll: true }); return; }
    setPane({ ...next });
  }, []);
  const closePane = useCallback(() => {
    closingKey.current = paneKey(paneNow.current);
    setPane(null);
  }, []);
  // Shown: from opening until the pane has finished leaving (the sidebar stays folded for it until then).
  const [paneShown, setPaneShown] = useState(false);
  useEffect(() => { if (pane) setPaneShown(true); }, [pane]);
  const paneClosed = useCallback(() => {
    setPaneShown(false);
    // A sidebar the student opened while the pane was open: back to the normal layout now it has gone.
    keepSideOpen(false);
    const opener = paneOpener.current;
    paneOpener.current = null;
    const cards = closingKey.current ? [...document.querySelectorAll(`[data-pane-card="${closingKey.current}"]`)] : [];
    const target = opener?.isConnected ? opener : cards.at(-1) || document.querySelector('.chat-home .composer-box');
    target?.focus({ preventScroll: true });
  }, []);

  const starting = !chat || notice?.reason === 'gone' ? startNew : !chat.live ? openSaved : null;
  const tutor = useTutorChat({
    freshOnSend: true,
    scopeClassId: classId,
    chatContext,
    startWith: starting,
    startMessages: starting === openSaved ? chat?.messages || [] : [],
    onSendFailed,
    // After a crisis reply in a full chat, the next message starts a new chat here (lib/useTutorChat.js carryOn).
    startNewChat: startNew,
    // A reply that starts a tool opens it in the pane the first time, instead of leaving the chat.
    openTool: shell ? openPane : null,
  });
  // The picker's scope (S1): a guide, else the picked class, else All classes. The page works in the guide's own
  // class while a guide is shown (guide builder, home headline); the header chip says what the picker says.
  const scopeClass = effectiveClassId({ guideId: tutor.scopeGuideId, guide: tutor.scopeGuide, classId });
  const scopeClassRef = useRef(scopeClass);
  scopeClassRef.current = scopeClass;
  const pickClass = next => { tutor.setScopeGuide(''); setClassId(next); };
  // TB1: "Using Music 101 · change" in a reply (components/TutorMessages.js) makes the picker's own change.
  useEffect(() => {
    const on = event => pickClass(String(event.detail?.classId || ''));
    window.addEventListener(SCOPE_EVENT, on);
    return () => window.removeEventListener(SCOPE_EVENT, on);
  });

  // A chat at /chat/<id>: load it. Only Tutor calls on this backend: a saved chat opens by moving
  // back into the Tutor (its address becomes the live conversation's).
  // One load at a time per chat (development runs effects twice; opening a saved chat on the first
  // backend moves it into the Tutor, so it must not run twice).
  const loadingChat = useRef('');
  const loadChat = useCallback(async (id, { again = false } = {}) => {
    if (loadingChat.current === id) return 'pending';
    loadingChat.current = id;
    try {
      const result = await getChat(id);
      if (!alive.current) return 'left';
      if (result.ok && result.mustOpen) {
        const opened = await openChat(id, {});
        if (!alive.current) return 'left';
        if (opened.ok) {
          setChat(opened.chat);
          setChatContext({ key: opened.chat.id, guideId: scopeFromChat(opened.chat).guideId });
          setClassId(scopeFromChat(opened.chat).classId);
          setNotice(null);
          setPhase('ready');
          if (opened.chat.id !== id) goTo(opened.chat.id);
          return 'ok';
        }
        Object.assign(result, opened);
      }
      if (!result.ok) {
        const reason = result.reason === 'network' || result.reason === 'error' ? 'network' : 'gone';
        if (!chatRef.current) setPhase(reason === 'gone' ? 'gone' : 'failed');
        else setNotice({ reason, text: reason === 'gone' ? MESSAGES.gone : result.message });
        if (reason === 'gone') loadChats({ fresh: true });
        return reason;
      }
      seen.current = null;
      setChat(result.chat);
      if (!again) { setChatContext({ key: result.chat.id, guideId: scopeFromChat(result.chat).guideId }); setClassId(scopeFromChat(result.chat).classId); }
      setNotice(null);
      setPhase('ready');
      return 'ok';
    } finally { loadingChat.current = ''; }
  }, [goTo]);
  reload.current = loadChat;
  useEffect(() => { if (routeId) loadChat(routeId); }, []);

  // While this chat is live its messages are the Tutor's conversation. If another tab moves the
  // Tutor to a different conversation, this chat is checked again and shown as it was saved.
  const sessionMessages = tutor.messages;
  const trusted = Boolean(chat?.live) && (tutor.loading || sameConversation(seen.current || chat.messages, sessionMessages));
  useEffect(() => { if (trusted && sessionMessages.length) seen.current = sessionMessages; }, [trusted, sessionMessages]);
  const checked = useRef(null);
  const version = tutor.session?.conversation_version;
  useEffect(() => {
    if (!chat?.live || trusted || tutor.loading || checked.current === version) return;
    checked.current = version;
    getChat(chat.id).then(result => {
      if (!alive.current || chatRef.current?.id !== chat.id) return;
      if (!result.ok) { report(result.reason === 'moved' ? result : { ...result, reason: result.reason === 'network' ? 'network' : 'gone' }); return; }
      seen.current = null;
      setChat(result.chat);
      setNotice({ reason: 'moved', text: MESSAGES.moved });
      loadChats({ fresh: true });
    });
  }, [chat?.id, chat?.live, trusted, version, tutor.loading]);

  // Once the Tutor has answered, the chat is a chat: a later failure no longer sends the page home.
  useEffect(() => { if (createdHere.current && tutor.messages.some(message => message.role !== 'user')) createdHere.current = false; }, [tutor.messages]);

  const messages = !chat ? tutor.messages
    : chat.live ? (trusted ? sessionMessages : seen.current || chat.messages || [])
      : tutor.loading ? sessionMessages : tutor.withCrisis(chat.messages || []);

  // Everything the empty home shows loads together; returning shows the saved copy at once. New
  // students start the day-one walkthrough here, as they did on the Dashboard.
  const { data, ready: loaded } = useCachedPage('home', async () => {
    const [home, onboarding] = await Promise.all([loadHome(), safe(loadOnboarding())]);
    if (onboarding && !onboarding.completed && !home.guideCount && !progress.wt && !dayOneFinished()) startWalkthrough('day1');
    else if (onboarding && !onboarding.completed && home.guideCount) saveOnboardingStep('done');
    return home;
  }, { enabled: !routeId });

  // The classes for the pickers, again whenever one is added, renamed or deleted.
  const [classes, setClasses] = useState(() => (latestFolders() ? sidebarClasses(latestFolders()) : []));
  useEffect(() => {
    let live = true;
    const load = () => loadFolders().then(result => {
      if (!live || !Array.isArray(result?.folders)) return;
      const next = sidebarClasses(result.folders);
      setClasses(next);
      // A class deleted in another tab can't stay picked.
      setClassId(picked => (picked && !next.some(item => String(item.id) === picked) ? '' : picked));
    });
    load();
    const off = onFoldersChanged(load);
    return () => { live = false; off(); };
  }, []);

  // /home?class=<id> opens with that class picked (a class's own page links here with it).
  useEffect(() => {
    const wanted = typeof router.query.class === 'string' ? router.query.class : '';
    if (wanted && classes.some(item => String(item.id) === wanted)) setClassId(wanted);
  }, [router.query.class, classes.length]);

  // The rail's Make guide builds from the files already in the composer, through the New sheet.
  useEffect(() => {
    const onMake = event => {
      const files = tutor.attachments.map(file => file.file).filter(Boolean);
      if (!files.length) return;
      event.preventDefault();
      buildGuideFrom({ mode: 'upload' }, { files, folderId: scopeClass });
      tutor.setAttachments([]);
    };
    window.addEventListener('cordia:make-guide', onMake);
    return () => window.removeEventListener('cordia:make-guide', onMake);
  }, [tutor.attachments, scopeClass]);

  const chatting = !returned && (Boolean(chat) || Boolean(routeId) || (tutor.sentHere && tutor.messages.length > 0));
  const paneOn = Boolean(shell) && chatting;
  useEffect(() => { if (!paneOn && paneNow.current) setPane(null); }, [paneOn]);

  // The split (PLAN T6 criterion 5): from 1100px up, when the space holds the chat's 400px and the pane's
  // 520px, they sit side by side with a divider; otherwise the pane opens over the chat with a back button.
  // The split's element is a state, not a ref: it first appears once the page's loader lets the chat in.
  // From 1100px the split always fits: when the space beside the open sidebar is too small, the sidebar folds
  // to its icons while the pane is there (lib/toolPane.mjs foldsSidebar). `space` is measured with the sidebar
  // as it was then; `open` is the space it would have with the sidebar open. A new size is laid out before the
  // frame paints (flushSync), so the split and the sidebar never show a frame out of step.
  // A sidebar the student opens while a pane is open stays open (lib/toolPaneContext.js keepSideOpen): no fold,
  // and the pane covers the chat if the split doesn't fit beside it, until the pane closes.
  const [splitElement, setSplitElement] = useState(null);
  const [space, setSpace] = useState({ available: 0, window: 0, folded: false, collapsed: false });
  const readSpace = useRef(null);
  useLayoutEffect(() => {
    if (!splitElement || !paneOn) return undefined;
    const read = () => {
      const root = document.documentElement;
      return { available: splitElement.clientWidth, window: window.innerWidth, folded: 'paneFold' in root.dataset, collapsed: root.dataset.side === 'collapsed' };
    };
    readSpace.current = read;
    setSpace(read());
    const observer = new ResizeObserver(() => flushSync(() => setSpace(read())));
    observer.observe(splitElement);
    return () => { observer.disconnect(); readSpace.current = null; };
  }, [splitElement, paneOn]);
  const sideKept = useSideKeptOpen();
  useEffect(() => () => keepSideOpen(false), []);
  // The sidebar opened by the student: measured again in the same frame as its click, so the pane covers the
  // chat as the sidebar opens, with no frame of a squeezed split between.
  useLayoutEffect(() => { if (sideKept && readSpace.current) setSpace(readSpace.current()); }, [sideKept]);
  const openSpace = space.available - (space.folded ? SIDEBAR_FOLD_GAIN : 0);
  const foldSide = paneOn && !sideKept && foldsSidebar({ open: Boolean(pane) || paneShown, available: openSpace, windowWidth: space.window, collapsed: space.collapsed });
  const splitSpace = openSpace + (foldSide ? SIDEBAR_FOLD_GAIN : 0);
  // Beside a folded sidebar (for the pane, or by the student) the pane may be 504px (lib/toolPane.mjs minPane).
  const sideFolded = foldSide || space.collapsed;
  useLayoutEffect(() => { setPaneFold(foldSide); }, [foldSide]);
  useEffect(() => () => setPaneFold(false), []);
  const [wantedWidth, setWantedWidth] = useState(savedPaneWidth);
  // The thread keeps its newest reply in view while the pane narrows it (lib/stickToBottom.js).
  const [threadElement, setThreadElement] = useState(null);
  useStickToBottom(threadElement, `${messages.length}:${tutor.loading ? 1 : 0}`);
  const paneMode = splitFits(splitSpace, space.window, { folded: sideFolded }) ? 'split' : 'over';
  const resizePane = useCallback(width => {
    setWantedWidth(width);
    try { deviceSet('local', PANE_WIDTH_KEY, String(Math.round(width))); } catch { /* kept for this visit */ }
  }, []);

  // The rail shows the open pane's tool as current, and while a chat is open its Learn, Flashcards, Quiz and
  // Practice open here (components/ToolRail.js), on the chat's guide or one picked in the pane, for the
  // chat's class when it has one.
  useEffect(() => { setOpenPaneTool(pane?.tool || ''); }, [pane?.tool]);
  useEffect(() => () => setOpenPaneTool(''), []);
  const railContext = useRef(null);
  useEffect(() => {
    if (!paneOn) return undefined;
    setPaneHost((tool, from) => {
      const { material, classId: chatClass } = railContext.current;
      const guide = material?.kind === 'guide' && (!chatClass || String(material.folder_id || '') === String(chatClass)) ? material : null;
      openPane(guide
        ? { tool, guideId: String(guide.id), title: guide.title || '', classId: guide.folder_id ? String(guide.folder_id) : '', query: {} }
        : { tool, guideId: '', title: '', classId: chatClass ? String(chatClass) : '', query: {} }, from);
    });
    return () => setPaneHost(null);
  }, [paneOn, openPane]);
  const row = chat ? (store.chats || []).find(item => item.id === chat.id) : null;
  const title = row?.title || chat?.title || chatTitle(messages);
  // The class the chat is filed in (the ⋯ menu's Move to class, the rail's tools); the header's chip is the picker's scope.
  const chipId = chat ? (row && store.editable ? row.class_id : chat.class_id) : scopeClass;
  const scopeChip = scopeLabel({
    guideId: tutor.scopeGuideId, guide: tutor.scopeGuide,
    classRow: classes.find(item => String(item.id) === String(classId)) || null,
  });
  railContext.current = { material: tutor.material, classId: chipId || '' };
  // The New sheet (rail Make guide, More tools, New) starts on this chat's class.
  useEffect(() => { setSheetScopeClass(chipId || ''); return () => setSheetScopeClass(''); }, [chipId]);

  // Filing and scope are separate. The chat is filed once (the class of its first message) or by Move to class; the picker
  // sets the scope of the next messages and never refiles it. A Move made in another menu (this chat's ⋯ below, or its row's
  // in Recent chats, or another tab) is also the scope of the next question, so the picker follows it. Only a move of THIS
  // chat counts: opening another chat shows that chat's own last scope (loadChat), not the class it is filed in.
  const rowClass = row && store.editable ? row.class_id || '' : undefined;
  const lastRow = useRef({ id: chat?.id, cls: rowClass });
  useEffect(() => {
    const before = lastRow.current;
    lastRow.current = { id: chat?.id, cls: rowClass };
    if (before.id !== chat?.id || before.cls === undefined || rowClass === undefined || before.cls === rowClass) return;
    setChat(current => (current && (current.class_id || '') !== rowClass ? { ...current, class_id: rowClass || null } : current));
    if (rowClass === scopeClassRef.current) return; // this chat's own Move already set the picker
    tutor.setScopeGuide('');
    setClassId(rowClass);
  }, [chat?.id, rowClass]);

  // The open chat stays in Recent chats, marked current, while it is open.
  const gone = notice?.reason === 'gone';
  useEffect(() => { keepOpenChat(chat && !gone ? { ...chat, title: chat.title || chatTitle(messages) } : null); }, [chat?.id, chat?.title, chat?.class_id, chat?.live, messages[0]?.text, gone]);
  useEffect(() => () => keepOpenChat(null), []);

  // Home to chat, and back: the composer slides from where it was to where it is now; the
  // conversation fades in. Reduced motion: it is simply there.
  const composerRef = useRef(null);
  const lastTop = useRef(null);
  const wasChatting = useRef(chatting);
  const moving = useRef(null);
  useLayoutEffect(() => {
    const element = composerRef.current;
    if (!element) return;
    const top = layoutTop(element);
    if (wasChatting.current !== chatting && lastTop.current !== null && !reducedMotion()) {
      // Reversing a move that is still running starts from where the composer is now, not from
      // where the first move was heading.
      const running = moving.current?.playState === 'running';
      const shift = running ? new DOMMatrixReadOnly(getComputedStyle(element).transform).m42 : 0;
      moving.current?.cancel();
      const delta = lastTop.current + shift - top;
      moving.current = Math.abs(delta) > 1 ? element.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], MOVE) : null;
    }
    wasChatting.current = chatting;
    lastTop.current = top;
  });

  // Rename in place: Enter saves, Escape cancels, an empty title keeps the old one.
  const renameDone = useRef(false);
  function beginRename() {
    renameDone.current = false;
    setRenaming(true);
  }
  async function finishRename(value, save = true) {
    if (renameDone.current) return;
    renameDone.current = true;
    setRenaming(false);
    requestAnimationFrame(() => menuButton.current?.focus({ preventScroll: true }));
    const next = String(value || '').split(/\s+/).filter(Boolean).join(' ');
    if (!save || !next || next === title || !chat) return;
    const before = chat.title;
    setChat(current => ({ ...current, title: next }));
    const result = await renameChat(chat.id, next);
    if (!alive.current) return;
    if (!result.ok) {
      setChat(current => (current ? { ...current, title: before } : current));
      report(result);
    }
  }

  // A chat's class is also the class its next question is asked about (POST /chat class_id).
  async function moveTo(target) {
    const before = chat.class_id;
    const pickedBefore = classId;
    setChat(current => ({ ...current, class_id: target }));
    tutor.setScopeGuide('');
    setClassId(target || '');
    const result = await moveChat(chat.id, target);
    if (!alive.current) return;
    if (!result.ok) {
      setChat(current => (current ? { ...current, class_id: before } : current));
      setClassId(pickedBefore);
      report(result);
    }
  }

  // Delete: the chat leaves the list at once with Undo in a toast (components/ChatToast.js); this
  // page goes to the home, whose composer takes focus.
  async function removeChat() {
    const result = await deleteChat(chat.id);
    if (!alive.current) return;
    if (result.ok) { keepOpenChat(null); router.replace(HOME_ROUTE); }
    else report(result);
  }

  const editable = store.editable;
  const dot = tone => function ClassDot() {
    return <span className={'c-class-dot' + (tone ? '' : ' is-none')} style={tone ? { '--dot': `var(--cover-ink-${tone})` } : undefined} aria-hidden="true" />;
  };
  const menuItems = [
    { key: 'rename', label: 'Rename', icon: PenLine, onSelect: beginRename },
    {
      key: 'move', label: 'Move to class', icon: FolderInput,
      items: [
        { key: 'none', label: 'No class', icon: dot(0), current: !chipId, onSelect: () => moveTo(null) },
        ...classes.map(item => ({ key: String(item.id), label: item.code, meta: item.name !== item.code ? item.name : undefined, icon: dot(item.tone), current: String(chipId || '') === String(item.id), onSelect: () => moveTo(String(item.id)) })),
      ],
    },
    { key: 'delete', label: 'Delete', icon: Trash2, danger: true, onSelect: removeChat },
  ];

  // "Reload the chat" on the page for a chat that is gone: the button says it is working, and says so
  // if the chat is still gone (it may have come back, or been opened in another tab).
  async function reloadGone() {
    if (retry === 'loading') return;
    setRetry('loading');
    const reason = await loadChat(routeId);
    if (!alive.current) return;
    setRetry(reason === 'gone' ? 'still gone' : '');
  }

  // After a notice's button goes away, focus goes back to the message box.
  const focusComposer = () => requestAnimationFrame(() => tutor.rootRef.current?.querySelector('.composer-box')?.focus({ preventScroll: true }));

  // The headline follows the class picker (lib/homeHeadline.mjs): for All classes main's exam headline,
  // or a greeting when there is no exam this week; for a class its exam, deadline or a plain line, only
  // from items linked to it by id. Worked out from the data already loaded,
  // so a pick asks for nothing; the same for a student, class and day.
  const picked = classes.find(item => String(item.id) === String(scopeClass)) || null;
  const pickedInfo = picked ? data?.byClass?.[String(picked.id)] : null;
  // ...and it follows the clock with the page open: worked out again at the next 5:00, noon, 5 PM, 11 PM,
  // midnight or deadline hour, and when the tab comes back (timers sleep in a background tab). A change
  // the clock makes swaps the words at once, with no fade (components/HomeHero.js).
  const [clock, setClock] = useState(0);
  useEffect(() => {
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { setClock(count => count + 1); arm(); }, nextHeadlineChange(new Date(), pickedInfo));
    };
    const recheck = () => { if (document.visibilityState === 'visible') { setClock(count => count + 1); arm(); } };
    arm();
    document.addEventListener('visibilitychange', recheck);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', recheck); };
  }, [pickedInfo]);
  const headline = useMemo(
    () => homeHeadlineFor({ pick: picked, info: pickedInfo, home: data, now: new Date(), name: firstName(getUserName()), studentKey: getUserId() }),
    [picked, data, clock],
  );
  const pills = homeSuggestions({
    learn: data?.exam ? { title: data.exam.title, guideId: data.exam.guideId, date: data.exam.date } : null,
    due: data?.due || 0,
    deadline: data?.deadline || null,
  });
  // Top right: the day, and the nearest exam when one is within a week (VISUAL-POLISH V1.4).
  const today = contextLine(data?.nextExam);
  // Tool cards in replies open the pane (components/TutorMessages.js); without the pane they stay links.
  const paneCards = paneOn ? { open: openPane, openKey: paneKey(pane), guides: tutor.guides } : null;
  const shown = { ...tutor, messages, localError: notice ? '' : tutor.localError, pane: paneCards };
  const over = Boolean(pane) && paneMode === 'over';
  const pageReady = routeId ? phase !== 'loading' : loaded;

  return (
    <div className="chat-home-gate">
    <LoadGate ready={pageReady} label={routeId ? 'Loading this chat' : 'Loading your home'}>
      {chat && <Head><title>{pageTitle(title)}</title></Head>}
      <div ref={setSplitElement} className={'chat-split' + (pane ? ' has-pane' : '')}>
      {/* Under a pane that covers it (narrow windows), the chat can't take focus or clicks. */}
      <div ref={tutor.rootRef} className={'chat-home' + (chatting ? ' is-chat' : '') + (tutor.attachDropActive ? ' is-drop' : '') + (over ? ' is-covered' : '')}
        inert={over || undefined} aria-hidden={over || undefined}>
        <header className="chat-home-top">
          {chatting ? (
            <>
              {renaming ? (
                <input className="chat-home-rename" defaultValue={title} aria-label="Chat title" maxLength={120} autoFocus
                  onFocus={event => event.currentTarget.select()}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); finishRename(event.currentTarget.value); }
                    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishRename('', false); }
                  }}
                  onBlur={event => finishRename(event.currentTarget.value)} />
              ) : <h1 className="chat-home-title c-truncate">{phase === 'ready' ? title : 'Chat'}</h1>}
              {/* The scope the picker shows right now (S1), not the one the chat started with: a guide, a class, or All classes. */}
              {!renaming && (
                <span className="chat-home-chip" data-scope={scopeChip.kind}>
                  {scopeChip.kind === 'guide' && <FileText size={14} strokeWidth={1.75} aria-hidden="true" />}
                  {scopeChip.kind === 'class' && <span className="c-class-dot" style={{ '--dot': `var(--cover-ink-${scopeChip.tone})` }} aria-hidden="true" />}
                  <span className="c-chip-text">{scopeChip.text}</span>
                </span>
              )}
              {/* Chats can be renamed, moved and deleted once the backend can (nothing greyed out before). */}
              {chat && phase === 'ready' && editable && (
                <span className="chat-home-menu">
                  <Menu label="Chat options" items={menuItems} triggerRef={menuButton} />
                </span>
              )}
            </>
          ) : (
            <>
              <ClassPicker classes={classes} value={classId} onChange={pickClass} guide={tutor.scopeGuide} />
              <span className="chat-home-date">{today}</span>
            </>
          )}
        </header>

        {phase === 'gone' || phase === 'failed' ? (
          <div className="chat-home-stage">
            <div className="chat-home-hero chat-home-missing" role="alert">
              <p className="chat-home-line">{phase === 'gone' ? MESSAGES.gone : "Couldn't load this chat. Check your connection and try again."}</p>
              {retry === 'still gone' && <p className="chat-home-line">It's still gone, so there is nothing to reload. Go to the home to start a new chat.</p>}
              <div className="chat-notice-actions">
                {phase === 'failed' && <button type="button" className="c-btn c-btn--secondary" onClick={() => { setPhase('loading'); loadChat(routeId); }}>Try again</button>}
                <Link href={HOME_ROUTE} className="c-btn c-btn--secondary">Go to the home</Link>
                {phase === 'gone' && <button type="button" className="c-btn c-btn--quiet" aria-disabled={retry === 'loading' || undefined} onClick={reloadGone}>{retry === 'loading' ? 'Reloading…' : 'Reload the chat'}</button>}
              </div>
            </div>
          </div>
        ) : (
          <div className="chat-home-stage">
            {chatting ? (
              <div key="thread" ref={setThreadElement} className="cordia-tutor-messages chat-home-thread" aria-live="polite">
                <div className="chat-home-column">
                  <TutorMessages tutor={shown} avatar />
                  <div ref={tutor.endRef} />
                </div>
              </div>
            ) : (
              <HomeHero key="hero" title={headline.title} line={headline.line} clock={clock} />
            )}

            {notice && (
              <div className="chat-notice" role="status">
                <span className="chat-notice-text">{notice.text}</span>
                <span className="chat-notice-actions">
                  {['gone', 'moved'].includes(notice.reason) && (chat || routeId) && (
                    <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={() => { loadChat(chat?.id || routeId, { again: true }); focusComposer(); }}>Reload the chat</button>
                  )}
                  {notice.reason === 'network' && (
                    <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={() => { loadChat(chat?.id || routeId, { again: true }); focusComposer(); }}>Try again</button>
                  )}
                  {['gone', 'moved'].includes(notice.reason) && (chat || routeId)
                    ? <Link href={HOME_ROUTE} className="c-btn c-btn--quiet c-btn--sm">Go to the home</Link>
                    : <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={() => { setNotice(null); focusComposer(); }}>Dismiss</button>}
                </span>
              </div>
            )}

            <div ref={composerRef} className="chat-home-composer">
              <Composer tutor={tutor} classes={classes} classId={classId} onClassChange={setClassId} variant={chatting ? 'chat' : 'home'} showError={!chatting} quietBusy={notice?.reason === 'busy'} autoFocus
                placeholder={pane ? 'Ask the Tutor' : undefined} />
            </div>

            {!chatting && pills.length > 0 && (
              <div className="chat-home-pills" role="group" aria-label="Suggestions">
                {pills.map(pill => {
                  const Icon = PILL_ICONS[pill.icon];
                  const body = <><Icon size={18} strokeWidth={1.75} aria-hidden="true" />{pill.label}</>;
                  return pill.href
                    ? <Link key={pill.key} href={pill.href} className="chat-home-pill">{body}</Link>
                    : <button key={pill.key} type="button" className="chat-home-pill" onClick={() => setPlanning(data.deadline)}>{body}</button>;
                })}
              </div>
            )}
          </div>
        )}

        <p className="chat-home-note">The Tutor answers from your class material. Check anything that matters before you rely on it.</p>
        {planning && <AssignmentSheet item={planning} onClose={() => setPlanning(null)} />}
      </div>
      {paneOn && (
        <ToolPaneSlot pane={pane} mode={paneMode} width={paneWidth(splitSpace, wantedWidth, { folded: sideFolded })} available={splitSpace}
          folded={sideFolded} fromWidth={foldSide ? SIDEBAR_FOLD_GAIN : 0}
          classes={classes} guides={tutor.guides} onClose={closePane} onClosed={paneClosed} onChange={setPane} onResize={resizePane} />
      )}
      </div>
    </LoadGate>
    </div>
  );
}
