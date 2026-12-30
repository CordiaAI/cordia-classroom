import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/router';
import { apiErrorMessage, apiFetch, authOnlyHeaders, getUserId, responseJson } from './api';
import { GUIDES_CHANGED } from './duplicates';
import { loadFolders } from './folders';
import { GUIDES_ORGANIZED, deleteGuide, guidesReorganized, request } from './guideActions';
import { lastGuide } from './userStore';
import { walkthroughEvent } from './walkthrough';
import { tutorMode } from './tutorPrefs';
import { unsupportedFileMessage, useFileDropZone } from './fileDrop';
import { loadSavedChats, reportTutorSession, tutorChatsChanged } from './tutorChats';
import useDictation from './useDictation';
import { classLabel } from './classLabel';
import { pollSteps, requestStatusLines } from './tutorStatus.mjs';
import { createLiveAnswer } from './tutorStream.mjs';
import { paneFromMessage } from './toolPane.mjs';
import { pressFields } from './tutorPress.mjs';
import { stopCursor, walkTo } from './agentCursor';
import { quizTarget } from './voiceQuiz.mjs';
import { pageForPane } from './agentPaths.mjs';
import { takeKeptTutorChat } from './tutorKept.mjs';
import { timeZone } from './studyPlans';
import { requestClass, scopedKey } from './chatScope.mjs';
import { cardAccount, crisisArrived } from './crisisCard.mjs';
import { CRISIS_TEXT, CRISIS_TURNS_EVENT, END, FULL_CHAT_MESSAGE, NEXT_CHAT, addTurn, anchorFor, continuesInNewChat, dropTurns, isUnsavedCrisisReply, loadTurns, needsScreen, saveSettled, settleTurns, takeNextTurns, turnFits, withCrisisLine, withTurns } from './tutorCrisis.mjs';
import { wordsOnTheirWay } from './crisisSignOut.mjs';
import { PASTE_TITLE, chatFailureMessage, messageProblem, pastedTextField, sendAnswered, sentPasteIds, takeLongPaste, withoutSentPastes } from './tutorLimits.mjs';
import { CONNECT_GRACE_MS, nextPollDelay, sessionPollPath, sessionUnchanged, showsConnecting } from './tutorSessionPoll.mjs';
import { isCrisisReply, sourceHref, withGuidesGone } from './tutorFormat.mjs';
import { isCrisisSpoken } from './voiceMode.mjs';
import { crisisTop, underCrisis } from './visibleHeight';
import { NEVER_LEAVE, crisisMark, crisisShown, onCrisisShown, unscreenedShown, whileScreening } from './crisisStay.mjs';
import { movedHref } from './moved.mjs';
import { QUEUE_FULL, createSendQueue, nextRefused, screenWhileBusy, showsStandingReply, withRestored, withoutSent } from './tutorQueue.mjs';
import { onStudentReset, storeGet, storeRemove, studentSet } from './browserStore.mjs';

// The Tutor client: one conversation with the server's Tutor session (GET /tutor/session,
// POST /chat), its material, attachments, modes, saved chats, voice (dictation, read aloud and voice
// mode's spoken turns, sendVoice) and limits. The side panel and
// the full Tutor page (components/AIChatWidget.js) and the chat home's composer (pages/home.js)
// all talk to the Tutor through this one hook.

// Spoken text drops diagram code so read-aloud only says the explanation.
export function speakableText(text) {
  return String(text || '').replace(/```mermaid[\s\S]*?```/g, ' ').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
}

// Skills done once (organizing into a class): afterwards Auto is Explain again.
const ONE_TIME_SKILLS = ['organize'];
export const MAX_ATTACHMENTS = 5;
const SLOW_PASTE_MS = 6000;
// The Tutor model reads this much of the selected material (context[:25000] in backend/services/llm.py).
const TUTOR_CONTEXT_CHARS = 25_000;

// Gives every attached file a fair share of what the Tutor can read, so one long
// file cannot crowd out the others. Returns the combined text and trimmed file names.
function combineAttachments(files) {
  if (files.length === 1) return { content: files[0].content, trimmed: files[0].content.length > TUTOR_CONTEXT_CHARS ? [files[0].title] : [] };
  const headers = files.map(file => `${file.title}\n\n`);
  let budget = TUTOR_CONTEXT_CHARS - headers.join('').length - 2 * (files.length - 1);
  const shares = new Array(files.length).fill(0);
  // Shortest files first: each takes what it needs up to an even split of what is left.
  const order = files.map((_, index) => index).sort((a, b) => files[a].content.length - files[b].content.length);
  order.forEach((index, position) => {
    const share = Math.max(0, Math.floor(budget / (order.length - position)));
    shares[index] = Math.min(files[index].content.length, share);
    budget -= shares[index];
  });
  return {
    content: files.map((file, index) => headers[index] + file.content.slice(0, shares[index])).join('\n\n'),
    trimmed: files.filter((file, index) => shares[index] < file.content.length).map(file => file.title),
  };
}

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
const localDay = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const MAX_MESSAGES = 30;

// freshOnMount: the full Tutor page opens on a new chat; the side panel starts one each time it opens.
// resumeChatId: the full Tutor page opens that saved chat instead (the sidebar's Recent chats).
// freshOnSend: the chat home; the sidebar's New chat empties it again.
// startWith: the chat page (pages/home.js): before the next message, start a new chat or open a saved
// one (lib/chats.js); resolves to { session } to send in, or { ok: false } to stop (the question
// goes back in the box). startMessages: what that conversation already holds, shown under the question.
// onSendFailed({ status, detail, failed, question, since }): the Tutor didn't answer (a 404 or 409 from another
// tab, a plan limit, no connection); the question is back in the box. When the student has left the page of a first message it returns
// the way back to it, used only when that message is a crisis: its 988 reply shows there, and nothing else would show it now.
// scopeClassId: the class picked in the composer ('' for all classes).
// freshOnSend also means the picker decides (S1, lib/chatScope.mjs): the composer's picker (a class, a guide or
// All classes) is the scope of every message, whatever the chat was started from. The hook holds the picker's
// guide (scopeGuideId); the page holds its class (scopeClassId). Nothing else picks material: no last-guide
// fallback, no guide kept from when the chat began.
// chatContext: { key, guideId } for a chat that was opened (not one just started here): the picker's first value
// is that chat's guide (none when it has none); after that the picker is the student's.
// dropFiles: files dropped on the page attach here (off where another Tutor takes them).
// startNewChat: the chat page's way to start a new chat for a message (same contract as startWith). A full chat that
// has just given the crisis reply sends its next message to a new chat this way (or /tutor/session/new without it).
// realChat: { id, loaded, from, started } on a page that has chats of its own (the chat page, a class page): the REAL id of the open chat ('' on the
// home before its first message, or when it is not known) and whether it has finished loading; `from` the id the same chat had before it was carried on, `started` when a message sent here
// made it (any other change of id is a different chat). The send queue (lib/tutorQueue.mjs)
// sends a stored message by itself only in the chat whose id it recorded, once that chat has loaded. The Tutor page and the panel
// pass nothing: the server's session payload carries no chat id, so a stored message shows there as "Didn't send".

// A kept crisis turn as it is stored: `for` and `convo` are in memory only.
const bare = ({ for: _key, convo: _convo, ...turn }) => turn;

export function useTutorChat({ guides: providedGuides = null, preferredGuideId = '', preferredNoteId = '', freshOnMount = false, resumeChatId = '', assignment = null, initialPrompt = '', freshOnSend = false, startWith = null, startMessages = null, onSendFailed = null, scopeClassId = '', chatContext = null, dropFiles = true, startGeneral = false, startNewChat = null, realChat = null } = {}) {
  // An assignment being worked on: its instructions and rubric go with every question until cleared.
  const [working, setWorking] = useState(assignment);
  useEffect(() => { setWorking(assignment); }, [assignment?.key]);
  const router = useRouter();
  const [loadedGuides, setLoadedGuides] = useState([]);
  const [guideThere, setGuideThere] = useState({}); // by guide id, for the Tutor's delete button: false once it is deleted
  const [guidesLoaded, setGuidesLoaded] = useState(Boolean(providedGuides));
  const [notes, setNotes] = useState([]);
  const [classes, setClasses] = useState([]);
  // startGeneral: a chat that starts with nothing selected ('none' is never replaced by a fallback guide).
  const scoped = freshOnSend;
  const [pickedKey, setPickedKey] = useState(startGeneral ? 'none' : '');
  // Scoped: the picker's guide, and a note or page a button named (cleared whenever the picker changes).
  const [scopeGuideId, setScopeGuideId] = useState('');
  const [namedKey, setNamedKey] = useState('');
  const [attachments, setAttachments] = useState([]);
  // The material the Tutor is asked about. Scoped (the chat page, a class's composer): worked out from the picker
  // every time, so nothing earlier can pin it. Otherwise (the panel and the Tutor page): the student's own pick.
  const contextKey = scoped ? scopedKey({ guideId: scopeGuideId, attached: attachments.length > 0, picked: namedKey }) : pickedKey;
  const setContextKey = scoped
    ? key => {
      const text = String(key || '');
      if (text === 'attachment') return; // attached files are the material while they are attached
      if (text.startsWith('guide:')) { setScopeGuideId(text.slice(6)); setNamedKey(''); }
      else if (!text || text === 'none') { setScopeGuideId(''); setNamedKey(''); }
      else setNamedKey(text);
    }
    : setPickedKey;
  const [browserMaterial, setBrowserMaterial] = useState(null);
  const [session, setSession] = useState(null);
  // The mode chosen in Settings › Tutor; Auto ('') picks from what the student asks.
  const [savedMode, setSavedMode] = useState('');
  const [skillOverride, setSkillOverride] = useState('');
  const [targetClassId, setTargetClassId] = useState('');
  const [input, setInput] = useState(initialPrompt || '');
  useEffect(() => { if (initialPrompt) setInput(initialPrompt); }, [initialPrompt]);
  const [retainContext, setRetainContext] = useState(null);
  const [savedDraft, setSavedDraft] = useState('');
  const [loading, setLoading] = useState(false);
  // What the Tutor shows while it works (lib/tutorStatus.mjs): the real steps the server is on and the
  // lines about the question. Both start empty with each question and stop when the answer is in.
  const [thinking, setThinking] = useState({ steps: [], lines: [] });
  const stopStatus = useRef([]);
  const endStatus = () => { stopStatus.current.forEach(stop => stop()); stopStatus.current = []; setThinking({ steps: [], lines: [] }); };
  useEffect(() => () => stopStatus.current.forEach(stop => stop()), []);
  // While a question is in flight the server copy of the session lags behind this one,
  // so background refreshes must not replace it (that erased the student's new message).
  const sendingRef = useRef(false);
  // H2: messages sent while a turn runs wait in this queue (lib/tutorQueue.mjs: crisis-screened first, kept per account and chat
  // in sessionStorage, tried again with a wait, and shown as "Didn't send" rather than dropped). `latest` is what its
  // callbacks read: always the current render's values.
  const latest = useRef({});
  const readPastes = useRef(new Set()); // pasted chips a screen has read and found clear (ids)
  const queueRef = useRef(null);
  if (!queueRef.current) {
    queueRef.current = createSendQueue({
      store: { get: key => storeGet('session', key), set: (key, value) => studentSet('session', key, value), remove: key => storeRemove('session', key) },
      userId: () => getUserId(),
      isIdle: () => Boolean(latest.current.idle) && !sendingRef.current,
      deliver: item => latest.current.deliver(item),
      screen: async text => {
        const { attachments: files, material: picked } = latest.current;
        // The full screen: once it is clear, an earlier answer may open a page before this message goes out (crisisStay.mjs).
        const attached = picked?.kind === 'attachment';
        const screened = await wordsOnTheirWay({ text: [text], pasted: pastedTextField(attached ? files : []).pasted_text, light: true }, screenWhileBusy(apiFetch, text, files, attached, { light: true }));
        if (attached && !screened.reply && !screened.failed) sentPasteIds(files).forEach(id => readPastes.current.add(id));
        return screened;
      },
    });
  }
  const queue = queueRef.current;
  const waiting = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  // H2b 5: a message was turned away (queue or chat full) while the crisis screen could not be reached: the standing 988 reply
  // shows. It also shows for a crisis that was never sent. When it goes: nextRefused.
  const [refused, setRefused] = useState('');
  const refusedSeq = useRef(0);
  const turnedAway = (question, crisis = false) => {
    const seq = (refusedSeq.current += 1);
    crisisShown(); // now, not when it is drawn: a page may be waiting for this
    setRefused(current => nextRefused(current, { type: 'turned-away', question, crisis, seq }));
  };
  const chatTurn = useRef(0); // each New chat, Back or opened chat is one more
  const unsentScreen = useRef(null); // the last check of a message that did not go out
  const [extracting, setExtracting] = useState(false);
  const [localError, setLocalError] = useState('');
  // Set when the Tutor opens: the next session load starts a new chat (the last one is saved).
  const [freshPending, setFreshPending] = useState(false);
  const [resumePending, setResumePending] = useState('');
  // The chat home: whether a message was sent from here, and whether its new chat has started.
  const [sentHere, setSentHere] = useState(false);
  const startedRef = useRef(false);
  const keepRef = useRef(null); // opened to keep the current chat (the panel's expand, Recent chats)
  const [chatsOpen, setChatsOpen] = useState(false);
  const [savedChats, setSavedChats] = useState(null);
  const [chatsError, setChatsError] = useState('');
  const [speakingIndex, setSpeakingIndex] = useState(-1);
  // Dictation (lib/dictation.mjs): the words that are final go in the box, at the caret; what is
  // still being recognized (interim) shows apart from it.
  const { Recognition, listening, interim, error: dictationError, toggle: toggleMic, abort: stopDictation } = useDictation({ text: input, setText: setInput });
  // Read after mount: the server render has no browser speech APIs, and the first client
  // render must match it.
  const [canSpeak, setCanSpeak] = useState(false);
  useEffect(() => setCanSpeak('speechSynthesis' in window), []);
  // Another chat (a saved one from the sidebar, a new one) is another box: the mic goes off with the page.
  useEffect(() => { stopDictation(); }, [router.asPath, stopDictation]);

  useEffect(() => () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  function toggleSpeech(index, text) {
    window.speechSynthesis.cancel();
    if (speakingIndex === index) { setSpeakingIndex(-1); return; }
    const utterance = new SpeechSynthesisUtterance(speakableText(text));
    utterance.rate = 0.95;
    utterance.onend = () => setSpeakingIndex(current => (current === index ? -1 : current));
    window.speechSynthesis.speak(utterance);
    setSpeakingIndex(index);
  }
  const fileRef = useRef(null);
  const rootRef = useRef(null);
  const endRef = useRef(null);
  // Files dropped on the Tutor, or anywhere on a page with no upload box of its
  // own, are attached here; a closed Tutor opens to show the attachment.
  const attachDropActive = useFileDropZone({
    priority: 1,
    enabled: dropFiles,
    getElement: () => rootRef.current,
    onFiles: (files, { direct }) => {
      if (!direct) window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: {} }));
      attachFiles(files);
    },
  });
  const appliedPreferred = useRef('');
  const pendingSend = useRef('');
  // When an "Explain" or "Ask why" press that waits for the Tutor was made: { prompt, asOf }. Its answer, sent later, still takes away
  // only a standing 988 reply that was up when it was pressed, never one that came up while it waited (nextRefused).
  const pressedAt = useRef(null);
  // A button that names a Tutor tool (a study plan's "Build the Learn set"): sent with its prompt, so it runs
  // without asking the model (backend routers/chat.py _run_tool). { prompt, tool, open, material } or null.
  const pendingTool = useRef(null);
  const pendingConfirm = useRef(null); // a named action's token (TU2 round 2), sent only with its own prompt

  // The Tutor stays mounted across pages, so guides and notes made elsewhere (Create,
  // SmartNotes, the extension) are reloaded on navigation and when the tab regains focus.
  useEffect(() => {
    let active = true;
    let lastLoad = 0;
    function loadMaterials() {
      lastLoad = Date.now();
      Promise.all([
        providedGuides ? null : apiFetch('/guides?fields=summary&limit=200'),
        apiFetch('/smart_notes'),
        loadFolders(),
      ]).then(([guideData, noteData, folderData]) => {
        if (!active) return;
        if (Array.isArray(guideData?.guides)) { setLoadedGuides(guideData.guides); setGuidesLoaded(true); }
        if (Array.isArray(noteData?.notes)) setNotes(noteData.notes);
        if (Array.isArray(folderData?.folders)) setClasses(folderData.folders);
      });
    }
    function onFocus() {
      if (!document.hidden && Date.now() - lastLoad > 15000) loadMaterials();
    }
    // A guide was moved to another class or deleted from a page (lib/guideActions.js): the Tutor's own
    // list follows at once, so it never offers a guide that is gone or sends the old class with a message.
    function onOrganized(event) {
      const { ids = [], folderId, deleted, classDeleted } = event.detail || {};
      if (!ids.length && !classDeleted) { loadMaterials(); return; }
      if (deleted) setGuideThere(current => ({ ...current, ...Object.fromEntries(ids.map(id => [id, false])) }));
      if (providedGuides) return;
      setLoadedGuides(current => current
        .filter(guide => !(deleted && ids.includes(guide.id)))
        .map(guide => {
          if (classDeleted && guide.folder_id === classDeleted) return { ...guide, folder_id: null };
          return ids.includes(guide.id) && folderId !== undefined ? { ...guide, folder_id: folderId } : guide;
        }));
    }
    // Sets were merged, or one was restored: what was gone may be back.
    function onChanged() { setGuideThere({}); loadMaterials(); }
    window.addEventListener(GUIDES_CHANGED, onChanged);
    window.addEventListener(GUIDES_ORGANIZED, onOrganized);
    loadMaterials();
    router.events.on('routeChangeComplete', loadMaterials);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      router.events.off('routeChangeComplete', loadMaterials);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(GUIDES_CHANGED, onChanged);
      window.removeEventListener(GUIDES_ORGANIZED, onOrganized);
    };
  }, [providedGuides, router.events]);

  // Poll fast only while a Tutor action is running; slow when idle; never while the tab is hidden.
  // The poll sends the version of the session on screen (lib/tutorSessionPoll.mjs): the server answers
  // "unchanged" in a few bytes and sends every message again only when something moved.
  const sessionStatusRef = useRef('idle');
  const refreshSessionRef = useRef(null);
  const sessionRef = useRef(null);
  sessionRef.current = session;
  useEffect(() => {
    let active = true;
    let timer = null;
    let inFlight = false;
    let misses = 0; // first reads that brought no session (nextPollDelay)
    async function refresh() {
      window.clearTimeout(timer);
      if (document.hidden || inFlight) return;
      // While this tab's own question is in flight the answer to a poll is never used (below): not asked for.
      if (sendingRef.current) { timer = window.setTimeout(refresh, 3000); return; }
      inFlight = true;
      const next = await apiFetch(sessionPollPath(sessionRef.current));
      inFlight = false;
      if (!active) return;
      if (next?.id && !sessionUnchanged(next) && !sendingRef.current) {
        sessionStatusRef.current = next.status || 'idle';
        setSession(next);
      }
      const loaded = Boolean(sessionRef.current?.id || next?.id);
      misses = loaded ? 0 : misses + 1;
      timer = window.setTimeout(refresh, nextPollDelay({ loaded, status: sessionStatusRef.current, misses }));
    }
    refreshSessionRef.current = refresh;
    function onVisible() {
      if (!document.hidden) refresh();
    }
    refresh();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    // Saved chats changed the conversation (lib/chats.js: a chat deleted, started or opened).
    window.addEventListener('cordia:tutor-refresh', onVisible);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('cordia:tutor-refresh', onVisible);
    };
  }, []);

  // The first session takes about a second on every load: "Connecting to the Tutor" shows only if it is still missing
  // after CONNECT_GRACE_MS (lib/tutorSessionPoll.mjs), not during that normal wait.
  const [connectSlow, setConnectSlow] = useState(false);
  const hasSession = Boolean(session);
  useEffect(() => {
    if (hasSession) { setConnectSlow(false); return undefined; }
    const timer = window.setTimeout(() => setConnectSlow(true), CONNECT_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [hasSession]);
  const connecting = showsConnecting({ session, slow: connectSlow });

  useEffect(() => {
    const status = session?.status || 'idle';
    const wasIdle = sessionStatusRef.current === 'idle';
    sessionStatusRef.current = status;
    if (wasIdle && status !== 'idle') refreshSessionRef.current?.();
  }, [session?.status]);

  useEffect(() => {
    const observation = session?.browser_observation || {};
    if (!session?.browser_content_available) {
      setBrowserMaterial(null);
      return;
    }
    if (browserMaterial?.revision === session.browser_content_revision && browserMaterial?.content) return;
    apiFetch('/tutor/session/browser-content').then(data => {
      if (!data?.content) return;
      setBrowserMaterial({
        title: data.observation?.title || 'Captured browser material',
        url: data.observation?.url || '',
        content: data.content,
        revision: data.revision,
      });
    });
  }, [session?.browser_content_available, session?.browser_content_revision, session?.browser_observation?.url, browserMaterial?.revision, browserMaterial?.content]);

  const guides = providedGuides || loadedGuides;
  // A class picked in the composer (scopeClassId): only that class's guides and notes are offered,
  // and the question goes with the class (class_id), as when a guide in that class is picked.
  const inScope = item => !scopeClassId || String(item?.folder_id || '') === String(scopeClassId);
  const combinedAttachments = combineAttachments(attachments);
  const attachedMaterial = {
    title: attachments.map(file => file.title).join(' + ').slice(0, 300),
    content: combinedAttachments.content,
  };
  const materials = [
    // The picker's own guide stays offered whatever class is picked beside it.
    ...guides.filter(item => inScope(item) || (scoped && scopeGuideId && String(item.id) === scopeGuideId)).map(item => ({ ...item, kind: 'guide', key: `guide:${item.id}` })),
    ...notes.filter(inScope).map(item => ({ ...item, kind: 'note', key: `note:${item.id}` })),
    ...(attachments.length ? [{ ...attachedMaterial, kind: 'attachment', key: 'attachment' }] : []),
    ...(session?.browser_content_available ? [{ ...(browserMaterial || {}), title: browserMaterial?.title || 'Captured browser material', kind: 'browser', key: 'browser' }] : []),
  ];

  // The material on screen always wins: each navigation re-applies it, so the chip
  // never keeps showing a guide from an earlier page. (The panel and the Tutor page; a scoped Tutor has the picker.)
  useEffect(() => { appliedPreferred.current = ''; }, [router.asPath, preferredGuideId, preferredNoteId]);
  useEffect(() => {
    if (scoped) return;
    const preferred = preferredGuideId ? `guide:${preferredGuideId}` : preferredNoteId ? `note:${preferredNoteId}` : '';
    if (preferred && preferred !== appliedPreferred.current && materials.some(item => item.key === preferred)) {
      appliedPreferred.current = preferred;
      setContextKey(preferred);
      return;
    }
    if (contextKey !== 'none' && !materials.some(item => item.key === contextKey)) {
      const last = lastGuide();
      const fallback = last && materials.some(item => item.key === `guide:${last.id}`) ? `guide:${last.id}` : materials[0]?.key || '';
      setContextKey(fallback);
    }
  }, [guides, notes, attachments.length, materials.length, contextKey, preferredGuideId, preferredNoteId, router.asPath, scopeClassId]);

  // Scoped: an opened chat (its saved scope) is the picker's first value, once per chat. After that only the picker
  // changes it, and a guide that is gone (deleted elsewhere) can't stay picked.
  const chatKey = chatContext?.key ? String(chatContext.key) : '';
  const appliedChat = useRef('');
  useEffect(() => {
    if (!scoped || !chatKey || appliedChat.current === chatKey) return;
    appliedChat.current = chatKey;
    setScopeGuideId(chatContext?.guideId ? String(chatContext.guideId) : '');
    setNamedKey('');
  }, [scoped, chatKey]);
  useEffect(() => {
    if (scoped && scopeGuideId && guidesLoaded && !guides.some(item => String(item.id) === scopeGuideId)) setScopeGuideId('');
  }, [scoped, scopeGuideId, guidesLoaded, guides]);
  // A note or page a button named stays only until the picker changes.
  useEffect(() => { setNamedKey(''); }, [scopeClassId, scopeGuideId]);

  useEffect(() => {
    const prefill = event => {
      const detail = event.detail || {};
      if (detail.refresh) refreshSessionRef.current?.();
      if (detail.guideId) setContextKey(`guide:${detail.guideId}`);
      if (detail.skill) setSkillOverride(detail.skill);
      if (detail.retainContext) setRetainContext(detail.retainContext);
      if (detail.prompt) {
        setInput(current => {
          if (detail.retainContext && current.trim() && current !== detail.prompt) setSavedDraft(current);
          return detail.prompt;
        });
        if (detail.send) { pendingSend.current = detail.prompt; pressedAt.current = { prompt: detail.prompt, asOf: refusedSeq.current }; }
        // An offer's button names the material it was offered for: that material is picked, and the tool is sent
        // only with it (send below), so a press never builds from anything else.
        if (detail.contextKey) setContextKey(detail.contextKey);
        pendingTool.current = detail.tool ? { prompt: detail.prompt, tool: detail.tool, open: detail.open || '', material: detail.material || null } : null;
        // A named action's button (TU2): its token goes with that exact prompt only.
        pendingConfirm.current = detail.confirm ? { prompt: detail.prompt, token: String(detail.confirm) } : null;
      }
    };
    window.addEventListener('cordia:tutor-prompt', prefill);
    return () => window.removeEventListener('cordia:tutor-prompt', prefill);
  }, []);

  // Crisis replies the server returned without saving them (busy chat, a chat that moved on, a failed save), kept in
  // this chat beside its saved messages (lib/tutorCrisis.mjs): the student's words and the reply, as a normal pair.
  const [crisisTurns, setCrisisTurns] = useState([]);
  const crisisConvo = useRef(0); // bumped when the student leaves a chat: turns in memory from before are never settled
  // Kept under the chat the student is looking at: on the chat page an opened chat (its own id), else the live session.
  const openedKey = typeof startWith === 'function' && chatContext?.key ? String(chatContext.key) : '';
  const turnsKey = openedKey || session?.id || '';
  // The signed-in account: kept turns are read and written under it only, and drop out of view at sign-out or when
  // another account signs in (CORDIA_AUTH_UPDATED; lib/api.js clearAuth also removes them from storage).
  const [turnsUser, setTurnsUser] = useState('');
  useEffect(() => {
    const sync = () => setTurnsUser(getUserId());
    sync();
    const onMessage = event => { if (event.source === window && event.data?.type === 'CORDIA_AUTH_UPDATED') sync(); };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  // Read from the live session's id and the opened chat's id (a chat's address and its session can differ). Read again when a crisis
  // reply was kept by a page the student has since left (CRISIS_TURNS_EVENT): it shows in the chat they are in now.
  const [turnsStamp, setTurnsStamp] = useState(0);
  useEffect(() => {
    const again = () => setTurnsStamp(count => count + 1);
    window.addEventListener(CRISIS_TURNS_EVENT, again);
    return () => window.removeEventListener(CRISIS_TURNS_EVENT, again);
  }, []);
  useEffect(() => {
    const storage = typeof window !== 'undefined' ? window.sessionStorage : null;
    const seen = new Set();
    takeNextTurns(storage, turnsUser, loadTurns(storage, turnsUser, NEXT_CHAT).filter(turn => !turnFits([], turn))); // waited too long (END_MS)
    // A chat opened by its own id reads only what was kept under that id: the shared session id is read only where there is no
    // chat id (the Tutor page and the panel), whose chat changes only through startChat or New chat (leaveCrisisTurns).
    // A reply for a page the student had left (NEXT_CHAT) shows in the chat they are in now, wherever that is.
    setCrisisTurns([...(openedKey ? [] : loadTurns(storage, turnsUser, session?.id)), ...loadTurns(storage, turnsUser, openedKey), ...loadTurns(storage, turnsUser, NEXT_CHAT)].filter(turn => {
      const id = `${turn.at}:${turn.question}`;
      return seen.has(id) ? false : seen.add(id);
    }).map(turn => ({ ...turn, for: openedKey || session?.id || '', convo: crisisConvo.current })));
  }, [turnsUser, session?.id, openedKey, turnsStamp]);
  const savedMessages = session?.messages || [];
  const shown = list => withGuidesGone(withTurns(list, crisisTurns), guideThere);
  const messages = shown(savedMessages);
  // The answer while it is written (lib/tutorStream.mjs, components/StreamingReply.js). cut: an answer that stopped coming, kept
  // under its question until the saved one takes its place, Retry is pressed or another chat opens: { question, text }.
  const live = useRef(null);
  if (!live.current) live.current = createLiveAnswer();
  const [cut, setCut] = useState(null);
  const [retry, setRetry] = useState('');
  const unanswered = messages.at(-1)?.role === 'user' ? messages.at(-1).text : null;
  const cutHere = cut && cut.question === unanswered ? cut : null;
  useEffect(() => { if (unanswered === null) setCut(null); }, [unanswered]);
  useEffect(() => onStudentReset(() => { live.current.begin(); setCut(null); setRetry(''); }), []);
  // The thread follows its newest line, and that includes a pending or unsent message and the standing 988 reply under them
  // (H2b: on a phone they were added below the fold, where the student could not see them).
  const lastLength = useRef(0);
  const lastLoading = useRef(false);
  const standingShown = showsStandingReply(waiting.queued, waiting.failed, Boolean(refused));
  const unscreenedIds = [...waiting.queued, ...waiting.failed].filter(item => item.screenFailed || item.pasteUnread).map(item => item.id).join(' ');
  useEffect(() => { if (unscreenedIds) unscreenedShown(unscreenedIds.split(' ')); }, [unscreenedIds]);
  useEffect(() => { if (refused) crisisShown(); }, [refused]);
  const readingCrisis = useRef(false); // a 988 reply was the last thing to come: later answers to earlier messages don't scroll it away
  useEffect(() => onCrisisShown(() => { readingCrisis.current = true; queue.stayHere(); setRetry(''); }), []);
  const underReply = [waiting.queued.length, waiting.failed.length, standingShown, localError].join('|'); // what shows under the newest reply
  const lastUnder = useRef(underReply);
  useEffect(() => {
    const container = endRef.current?.closest('.cordia-tutor-messages');
    const changedUnder = lastUnder.current !== underReply;
    lastUnder.current = underReply;
    if (!container) return;
    // A crisis reply is read from its first line: with messages waiting under it, the end of the thread would show only their
    // bubbles and its last words (on a phone, not the 988 line itself).
    const grew = messages.length !== lastLength.current;
    const landed = grew || lastLoading.current !== loading;
    const ended = lastLoading.current && !loading;
    lastLength.current = messages.length;
    lastLoading.current = loading;
    const shownReply = [...container.querySelectorAll('[data-crisis="true"], .is-crisis')].at(-1); // .is-crisis: the standing one
    const reply = readingCrisis.current || (grew && isCrisisReply(messages.at(-1))) ? shownReply : null;
    if (reply) {
      container.scrollTo({ top: crisisTop(container, reply), behavior: 'smooth' });
      return;
    }
    // The newest reply on the page is the 988 one, so its numbers stay on the screen: a message sent after it failed (its page may
    // say so itself, with no localError) or waits. A new count alone is the Tutor's own conversation, moved on in another tab: nothing moves.
    const under = loading ? null : underCrisis();
    if (under !== null) {
      if (ended || changedUnder) container.scrollTo({ top: under, behavior: 'smooth' });
      return;
    }
    if (landed && !localError && !standingShown && messages.at(-1)?.role !== 'user' && !live.current.following) return; // scrolled up to read while the answer was written
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  }, [messages.length, loading, chatsOpen, waiting.queued.length, waiting.failed.length, standingShown, localError]);

  const material = materials.find(item => item.key === contextKey);
  // Text pasted while a message waits goes out with it later. Should the sign-in end first, it is read then (lib/crisisSignOut.mjs).
  const somethingWaits = waiting.queued.length > 0;
  useEffect(() => {
    const pasted = somethingWaits && material?.kind === 'attachment' ? pastedTextField(attachments).pasted_text : null;
    if (!pasted) return undefined;
    let letGo;
    wordsOnTheirWay({ text: [], pasted, light: false }, new Promise(resolve => { letGo = resolve; }));
    return letGo;
  }, [somethingWaits, material?.kind, attachments]);
  // The guide the picker shows (scoped only): { id, title, folder_id }, or { id } while the guides load.
  const scopeGuide = scoped && scopeGuideId ? guides.find(item => String(item.id) === scopeGuideId) || { id: scopeGuideId } : null;
  // With no material chosen, Explain (or Auto) is a general chat answered from general knowledge.
  const general = !material && ['', 'none'].includes(contextKey);
  // Auto keeps the skill the Tutor was last using, except one-time actions (organizing into a
  // class): after one of those, Auto is Explain again, so the next question isn't asked for a class.
  const autoSkill = general || ONE_TIME_SKILLS.includes(session?.active_skill) ? 'explain' : session?.active_skill || 'explain';
  const selectedSkillId = skillOverride || savedMode || autoSkill;
  const selectedSkill = session?.skills?.find(item => item.id === selectedSkillId);
  const hasRequiredContext = (Boolean(material) && (material.kind !== 'browser' || Boolean(material.content))) || selectedSkill?.requires_context === false || (general && ['', 'explain'].includes(skillOverride));
  const needsTargetClass = selectedSkillId === 'organize';
  const canSubmit = hasRequiredContext && (!needsTargetClass || Boolean(targetClassId));
  // How many questions this chat has room for: counted on the conversation that is carried on. On the
  // chat page that is the chat being continued (a saved one's own messages, or none for a new chat),
  // not the Tutor's live conversation, which may belong to a different chat and be full.
  const counted = typeof startWith === 'function' ? startMessages || [] : savedMessages;
  const remaining = MAX_MESSAGES - counted.filter(message => message.role === 'user').length;
  // A full chat that has just given the crisis reply: the student can keep talking, in a new chat.
  const carryOn = continuesInNewChat(remaining, crisisTurns.filter(turn => turnFits(counted, turn)), counted.length);
  // A reply that came after the student left its page, where no chat is open to show it in: the standing one shows until a chat does.
  const nextWaits = typeof startWith === 'function' && !openedKey && crisisTurns.some(turn => turn.at === END && turnFits([], turn));
  // The standing reply gives way where the open chat shows the same one under the student's words, at the end of the chat.
  const inThread = Boolean(refused.crisis) && !(typeof startWith === 'function' && !openedKey)
    && crisisTurns.some(turn => turn.question === refused.question && turn.at >= counted.length - 1 && turnFits(counted, turn));
  // A turn written in an empty chat, or for a page the student had left, is tied to the chat it is shown in (settleTurns).
  // Only turns read or kept for the chat open now are settled (`for`, set in memory only), and an empty-chat turn only when this
  // same chat had no messages on the render before (it has just got its first one).
  // `convo` changes when the student leaves a chat (leaveCrisisTurns): the shared session id stays, so the key alone can't tell.
  const lastCounted = useRef({ key: '', convo: -1, length: -1 });
  useEffect(() => {
    const convo = crisisConvo.current;
    const justStarted = lastCounted.current.key === turnsKey && lastCounted.current.convo === convo && lastCounted.current.length === 0;
    lastCounted.current = { key: turnsKey, convo, length: counted.length };
    // A reply waiting for the next chat is tied to one only where the student can see it: not to Home's empty list, a closed side
    // panel, or a chat that is being replaced by a new one.
    const seen = Boolean(turnsKey) && !freshPending && !sendingRef.current && Boolean(endRef.current) && !endRef.current.closest('[inert]');
    const mine = crisisTurns.filter(turn => turn.for === turnsKey && turn.convo === convo && (turn.at !== END || seen));
    const settled = settleTurns(counted, mine, Date.now(), { justStarted });
    if (!settled.changed) return;
    const storage = typeof window !== 'undefined' ? window.sessionStorage : null;
    saveSettled(storage, getUserId(), [session?.id, openedKey], mine.map(bare), settled.turns.map(bare), turnsKey);
    takeNextTurns(storage, getUserId(), mine.filter(turn => turn.at === END).map(bare));
    if (mine.some(turn => turn.at === END)) crisisShown(); // a reply for a page the student had left is seen only now
    // A settled turn keeps which chat and conversation it was read for, so it can settle again (an END turn landing in an empty chat).
    setCrisisTurns(current => current.map(turn => (mine.includes(turn) ? { ...settled.turns[mine.indexOf(turn)], for: turn.for, convo: turn.convo } : turn)));
  }); // after every render: whether the chat can be seen (its thread is on the page, the side panel is open) is not state here
  const busy = loading || freshPending || (session?.status && session.status !== 'idle');
  const answering = busy && unanswered !== null && unanswered === live.current.question;

  // "Explain" and "Ask why" send at once so the Tutor explains without another tap.
  useEffect(() => {
    if (!pendingSend.current || input !== pendingSend.current || !canSubmit || busy || !session?.id) return;
    pendingSend.current = '';
    sendMessage();
  }, [input, canSubmit, busy, session?.id, contextKey]);

  // Stop: what is on screen becomes the answer. When the server says there is nothing to stop, the answer goes on.
  async function stopAnswer() {
    const { machine, step } = live.current;
    const length = live.current.stop();
    if (!length) return;
    const done = await apiFetch('/tutor/stop', { method: 'POST', quiet: true, body: JSON.stringify({ session_id: session?.id, length, step, machine }) });
    if (!done?.stopped) live.current.resume();
  }

  // Retry under a cut answer. The server finishes and saves an answer nobody is reading any more, so it is read first; the
  // question goes out again only when there is none and the turn is over.
  async function retryAnswer() {
    const mark = crisisMark();
    const next = await apiFetch('/tutor/session', { cache: 'no-store' });
    if (!next?.id) { setLocalError("Couldn't reach Classroom. Check your connection and try again."); return; }
    setLocalError('');
    setSession(next);
    // A 988 reply that comes up while the question waits to go again keeps it from going by itself: its answer would clear the reply.
    if (crisisMark() === mark && next.messages?.at(-1)?.role === 'user') setRetry(next.messages.at(-1).text);
  }
  useEffect(() => {
    if (!retry || busy || !canSubmit || !session?.id) return;
    setRetry('');
    if (retry === unanswered) sendScreened(retry, { button: true });
  }, [retry, busy, canSubmit, session?.id, unanswered]);

  // title / pasted: text the student pasted (pasteLongText) travels this same path as a file named `title`. `pasted: true`
  // is set ONLY here, from pasteLongText: a file the student picks or drops (even one named "Pasted text.txt") never has it.
  async function attachFiles(list, { title = '', pasted = false } = {}) {
    const picked = Array.from(list || []);
    if (!picked.length || extracting) return;
    const problems = [];
    const readable = picked.filter(file => {
      const unsupported = unsupportedFileMessage(file);
      if (unsupported) problems.push(unsupported);
      return !unsupported;
    });
    const room = MAX_ATTACHMENTS - attachments.length;
    if (readable.length > room) problems.push(`The Tutor can hold up to ${MAX_ATTACHMENTS} files at a time.`);
    const toRead = readable.slice(0, Math.max(room, 0));
    setLocalError([...new Set(problems)].join(' '));
    if (fileRef.current) fileRef.current.value = '';
    if (!toRead.length) return;
    setExtracting(true);
    const added = [];
    const user = getUserId();
    const words = pasted ? await picked[0].text() : '';
    // A paste whose upload hangs is read meanwhile: on a bad connection it may take minutes to fail.
    let read = false; // whether that check reached a verdict (a promise while it is out)
    let uploading = true;
    const slow = pasted ? setTimeout(() => { read = screenLostPaste(words, () => (uploading ? 'The pasted text is still being read.' : ''), user); }, SLOW_PASTE_MS) : 0;
    for (const file of toRead) {
      const formData = new FormData();
      formData.append('file', file);
      try {
        const upload = fetch(API + '/extract-file-text', { method: 'POST', headers: authOnlyHeaders(), body: formData });
        if (pasted) wordsOnTheirWay({ text: [], pasted: [words], light: false }, upload);
        const response = await upload;
        const data = await responseJson(response);
        if (!response.ok || !data?.text) throw new Error(apiErrorMessage(data?.detail, 'Could not read this file.'));
        added.push({ id: `${file.name}:${file.size}:${file.lastModified}`, title: title || file.name, content: data.text, file, ...(pasted ? { pasted: true } : {}) });
      } catch (error) {
        problems.push(pasted ? 'The pasted text could not be read. Try pasting it again.' : toRead.length > 1 ? 'Some files could not be read.' : 'This file could not be read.');
      }
    }
    clearTimeout(slow);
    uploading = false;
    setLocalError([...new Set(problems)].join(' '));
    if (pasted && !added.length) Promise.resolve(read).then(verdict => verdict || screenLostPaste(words, () => problems.join(' '), user));
    if (added.length) {
      setAttachments(current => {
        const seen = new Set(current.map(file => file.id));
        return [...current, ...added.filter(file => !seen.has(file.id))].slice(0, MAX_ATTACHMENTS);
      });
      setContextKey('attachment');
    }
    setExtracting(false);
  }

  function removeAttachment(id) {
    setAttachments(current => current.filter(file => file.id !== id));
  }

  // A paste that would put the message over the limit (lib/tutorLimits.mjs) becomes an attached "Pasted text" file,
  // like ChatGPT's: the text goes up as a .txt through the same upload as any file (attachFiles), is shown as a
  // chip the student can remove, and the message they type still sends with it. Called from a message box's onPaste;
  // true when it took the paste (the box gets nothing), false when the paste belongs in the box as usual.
  function pasteLongText(event) {
    return takeLongPaste({
      event, value: input, attachments, extracting, maxAttachments: MAX_ATTACHMENTS, say: setLocalError,
      attach: (file, title) => attachFiles([file], { title, pasted: true }),
      heldBack: (text, problem) => screenLostPaste(text, () => problem),
    });
  }
  // A long paste that didn't become a chip never goes out with a message, so no screen would read it: it is screened here, as a chip
  // is (word screen only). A crisis shows the 988 reply; when the screen can't be reached, the error (`problem()`, '' for none) says
  // where to call. Resolves to whether there was a verdict.
  async function screenLostPaste(text, problem, user = getUserId()) {
    if (getUserId() !== user) return true; // another account now
    return whileScreening(screenWhileBusy(apiFetch, PASTE_TITLE, [{ pasted: true, content: text }], true).then(({ reply, failed }) => {
      if (getUserId() !== user) return true;
      if (reply && goneRef.current) keepForNextPage(PASTE_TITLE, reply);
      else if (reply) turnedAway(PASTE_TITLE, true);
      else if (failed && problem()) { crisisShown(); setLocalError(withCrisisLine(problem())); }
      return !failed;
    }));
  }

  const goneRef = useRef(false); // this page has been left
  useEffect(() => { goneRef.current = false; return () => { goneRef.current = true; }; }, []);

  // The message in the box.
  function sendMessage() {
    readingCrisis.current = false;
    // Pasted text with nothing typed has no question to answer, so nothing goes out: what they pasted is still read.
    if (!input.trim() && sentPasteIds(attachments).length) {
      return screenForSheet(PASTE_TITLE).then(verdict => { if (verdict === 'failed') setLocalError(withCrisisLine()); });
    }
    return sendScreened(input.trim());
  }

  // A message from a button (the model explorer's Quiz me and the like), sent exactly as a typed one.
  // It leaves whatever the student was typing in the box alone, and says why when it can't go.
  // make: 'visual' (the explorer's Model this part): the server draws exactly this message, without asking the model.
  async function ask(text, { make = '' } = {}) {
    const ready = canSubmit && Boolean(session?.id);
    if (!ready) setLocalError("The Tutor isn't ready for that yet. Try again in a moment.");
    readingCrisis.current = false;
    const result = await sendScreened(String(text || '').trim(), { button: true, make });
    if (!result?.ok && result?.message && !result.interrupted) setLocalError(result.message);
    return result;
  }

  // Voice mode (components/VoiceMode.js): one spoken turn, sent exactly as a typed message is (the same chat,
  // material, skill, class and limits), with voice: true so the reply is written to be heard. The box keeps
  // whatever was typed in it. Resolves to { ok: true, answer } or { ok: false, status, message }.
  function sendVoice(text) {
    readingCrisis.current = false;
    return sendScreened(String(text || '').trim(), { voice: true });
  }

  // Spoken words that will not be sent at all (voice mode is closing on a limit): only screened.
  // `user`: whose words they are; nothing of them is screened or kept once another account is signed in.
  async function screenSpoken(text, user) {
    if (getUserId() !== user) return { ok: false, status: 0, message: '' };
    return screenUnsent(String(text || '').trim(), { ok: false, status: 0, message: '' }, { voice: true });
  }

  // The student has left this page: the reply shows in whichever chat of theirs is open next, and until then on the card that
  // follows them (components/CrisisCard.js).
  function keepForNextPage(question, reply) {
    keepCrisisTurn(NEXT_CHAT, END, question, reply, { show: false, list: [] });
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CRISIS_TURNS_EVENT));
  }

  // A spoken crisis the server has not saved, kept where the student is.
  function keepSpokenCrisis(question, reply, user) {
    if (getUserId() !== user) return;
    setLocalError('');
    const now = latest.current;
    if (goneRef.current) { keepForNextPage(question, reply); return; }
    // With no chat open (the home, a class page) there is no thread to keep it in: the standing reply shows there instead.
    if (now.noChat) turnedAway(question, true);
    else keepCrisisTurn([now.turnsKey, now.sessionId], now.countedLength, question, reply, { list: now.counted }); // both: a saved chat may be becoming the live one right now
  }

  // A press's words are the button's (a guide's title may be in them), so they get the word screen only, as on the server.
  const isPress = text => [pendingTool.current, pendingConfirm.current].some(named => named?.prompt === text);

  // Every message the student types or says is read by a crisis screen. One that goes out is screened by the server; one that
  // does not (the Tutor is busy with another answer, the chat can't take it, the connection failed) is screened here. A queued
  // message was screened when it joined the queue.
  // The whole of it is one hold: a new chat may have to be made first, and only then do the words reach a crisis screen. No page
  // opens meanwhile (lib/crisisStay.mjs).
  function sendScreened(question, options = {}) {
    const words = { text: [question], pasted: pastedTextField(material?.kind === 'attachment' ? attachments : []).pasted_text, light: !isPress(question) };
    return wordsOnTheirWay(words, whileScreening(sendThenScreen(question, options)));
  }
  async function sendThenScreen(question, options) {
    const user = getUserId();
    const press = isPress(question);
    const result = await send(question, options);
    if (!needsScreen(question, result) || getUserId() !== user) return result;
    unsentScreen.current = screenUnsent(question, result, { ...options, light: !press });
    return unsentScreen.current;
  }

  // A crisis is answered with the 988 reply: spoken words get it as their answer (kept in the chat too), typed words stay in the
  // box with the standing reply. When the screen can't be reached, the error says where to call.
  async function screenUnsent(question, result, { voice = false, light = true } = {}) {
    const user = getUserId();
    const { reply, clearIds, failed } = result.unreachable ? { failed: true }
      : await screenWhileBusy(apiFetch, question, attachments, material?.kind === 'attachment', { light });
    if (getUserId() !== user) return { ok: false, status: 0, message: '' };
    if (reply || failed) crisisShown(); // now, not when it is drawn: a page may be waiting for this
    if (reply && voice) {
      if (clearIds.length) setAttachments(current => withoutSentPastes(current, clearIds));
      keepSpokenCrisis(question, reply, user);
      return { ok: true, answer: reply, action: '', crisis: true };
    }
    if (reply && goneRef.current) keepForNextPage(question, reply);
    else if (reply) turnedAway(question, true);
    if (!failed) return result;
    const message = withCrisisLine(result.message);
    setLocalError(message);
    return { ...result, message };
  }

  // A message sent while the Tutor is still answering (H2). The crisis screen runs at once, before anything else is looked at: a
  // crisis shows the 988 reply right now, whatever the running turn is doing and however many messages are waiting, and is
  // never queued. Anything else is queued (up to MAX_QUEUED), the box clears, and the thread shows it as pending until it is
  // sent. Voice mode keeps its own wait.
  async function sendWhileTutorBusy(question) {
    const tooLong = messageProblem(question);
    if (tooLong) { setLocalError(tooLong); return { ok: false, status: 0, message: tooLong, screened: false }; }
    // An earlier answer that would open a page waits for this verdict, and opens nothing once a 988 reply shows (crisisStay.mjs).
    const outcome = await whileScreening(queue.submit(question, { chatFull: remaining <= 0 && !carryOn }).then(result => {
      if (result.crisis || result.screenFailed) crisisShown();
      return result;
    }));
    if (outcome.accountChanged) return { ok: false, status: 0, message: '' }; // another account now: nothing of the first one is shown or kept
    if (outcome.duplicate) return { ok: false, status: 0, message: '' }; // the same text is already being sent
    // The standing 988 reply goes when a screen succeeds; a failed screen with the message turned away keeps it (H2b M-2).
    if (outcome.screenFailed && (outcome.full || outcome.limit)) turnedAway(question);
    else if (!outcome.screenFailed) setRefused(current => nextRefused(current, { type: 'screened' }));
    if (outcome.crisis) {
      // With no chat open (New chat or Back pressed while the Tutor answers) there is no thread to keep it in: the standing reply
      // shows there, and the words stay in the box.
      if (!outcome.gone && latest.current.noChat) { setLocalError(''); turnedAway(question, true); return { ok: false, status: 0, message: '' }; }
      if (outcome.clearIds?.length) setAttachments(current => withoutSentPastes(current, outcome.clearIds));
      stopDictation();
      setInput(current => withoutSent(current, question)); // only what was sent: whatever was typed meanwhile stays (H2b M-1)
      setLocalError('');
      // Shown where the student is NOW, after what the chat holds now: a new chat may have started, or they may have moved to another
      // one, while the screen was out; and (the page they left being gone) every chat of this account, which share the one Tutor session.
      const now = latest.current;
      setRefused(current => nextRefused(current, { type: 'answered' })); // this reply takes the standing one's place
      if (outcome.gone) keepForNextPage(question, outcome.crisis);
      else keepCrisisTurn([now.turnsKey, now.sessionId], now.countedLength, question, outcome.crisis, { list: now.counted }); // both: a saved chat may be becoming the live one right now
      return { ok: true, answer: outcome.crisis, action: '', crisis: true };
    }
    if (outcome.full) return { ok: false, status: 0, message: FULL_CHAT_MESSAGE };
    if (outcome.limit) { setLocalError(QUEUE_FULL); return { ok: false, status: 0, message: QUEUE_FULL }; }
    if (outcome.held) { // moved on and never screened: it shows as "Didn't send" where the student is now, with the standing 988 reply
      stopDictation();
      setInput(current => withoutSent(current, question));
      return { ok: false, status: 0, message: '' };
    }
    if (outcome.switched) return { ok: false, status: 0, message: '' }; // moved to another chat meanwhile: the text stays in the box
    stopDictation();
    setInput(current => withoutSent(current, question));
    setLocalError('');
    return { ok: true, queued: true, answer: '', action: '' };
  }

  // A queued message goes out as the chat's next message. A message the chat could not take because it filled up meanwhile is
  // reported as full (it then shows as "Not sent"); any other failure is tried again by the queue.
  async function deliverQueued(item) {
    const asOf = refusedSeq.current;
    const user = getUserId();
    const pastes = material?.kind === 'attachment' ? sentPasteIds(attachments).filter(id => !readPastes.current.has(id)) : [];
    const words = { text: [item.question], pasted: pastedTextField(material?.kind === 'attachment' ? attachments : []).pasted_text, light: Boolean(item.screenFailed) };
    const result = await wordsOnTheirWay(words, send(item.question, { fromQueue: item }));
    // A crisis answered in the thread at a later try takes the place of the standing reply its first try brought up.
    // An answer cut off after some of it arrived (`interrupted`: the connection dropped, or a 504 mid-stream) was delivered: it is not sent again.
    if (result?.ok || result?.interrupted) { if (result.crisis) setRefused(current => nextRefused(current, { type: 'answered', asOf })); return { ok: true }; }
    // `screened` speaks for the queued words, not for what was pasted since; only a full chat's screen (send) read both.
    const unread = pastes.length > 0 && getUserId() === user && needsScreen(item.question, { ...result, screened: Boolean(result?.screened && result.full) });
    const unscreened = unread && await pastedSinceUnread(item, result);
    return { ok: false, full: Boolean(result?.full), unscreened };
  }
  // The message was screened when it joined the queue, but text pasted since then goes out with it. When that fails, the pasted text
  // is screened here: a crisis shows the 988 reply at once. True when no screen could be reached.
  async function pastedSinceUnread(item, result) {
    const user = getUserId();
    const { reply, failed } = result.unreachable ? { failed: true }
      : await whileScreening(screenWhileBusy(apiFetch, item.question, attachments, true, { light: item.screenFailed }));
    if (getUserId() !== user) return false;
    if (reply && goneRef.current) keepForNextPage(item.question, reply);
    else if (reply) turnedAway(item.question, true);
    else if (!failed) sentPasteIds(attachments).forEach(id => readPastes.current.add(id));
    return failed;
  }
  latest.current = { idle: !busy && !sendingRef.current && canSubmit && Boolean(session?.id), deliver: deliverQueued, attachments, material,
    turnsKey, sessionId: session?.id || '', countedLength: counted.length, counted, crisisTurns, noChat: typeof startWith === 'function' && !openedKey };

  // The queue is told which chat is open (lib/tutorQueue.mjs: its REAL id, from the page that opened or made it, and whether it has
  // loaded; the Tutor page and the panel have none). Waiting messages belong to the open conversation until the student starts or
  // opens another chat (startChat below, or leaving the page): never because the messages or the session changed. After a reload
  // only a message that recorded this chat's own id is sent by itself, and not before the chat has loaded. It is emptied at
  // sign-out, and sends the next waiting message each time the Tutor becomes idle.
  const realId = realChat?.id ? String(realChat.id) : '';
  const realLoaded = Boolean(session?.id) && (realChat ? Boolean(realChat.loaded) : true);
  useEffect(() => queue.connect(), []);
  useEffect(() => { queue.open({ chatId: realId, loaded: realLoaded, from: realChat?.from || '', started: Boolean(realChat?.started) }); }, [realId, realLoaded, turnsUser]);
  useEffect(() => onStudentReset(() => { queue.reset(); setRefused(''); }), []);
  useEffect(() => { setRefused(current => nextRefused(current, { type: 'box', box: input })); }, [input]);
  useEffect(() => { queue.pump(); }, [busy, canSubmit, session?.id]);

  // "Didn't send" messages: back into the box after whatever was typed since, or dismissed by the student.
  function restoreUnsent(id) {
    const text = queue.restore(id);
    if (text) setInput(current => withRestored(current, text));
  }
  const dismissUnsent = id => queue.dismiss(id);

  // A message no chat could be made for: true when the screen says crisis. The standing 988 reply also shows when the
  // screen itself fails (never a silent miss).
  async function unsentNeedsReply(question) {
    const user = getUserId();
    const { reply, failed } = await screenWhileBusy(apiFetch, question, attachments, material?.kind === 'attachment', { light: true });
    if (getUserId() !== user) return false;
    if (reply || failed) crisisShown(); // now, not when it is drawn: a page may be waiting for this
    if (reply && goneRef.current) keepForNextPage(question, reply);
    else if (reply || failed) turnedAway(question, Boolean(reply));
    return Boolean(reply);
  }

  // Typed words the composer hands to the New sheet ("make a study guide..."), so they never reach POST /chat: screened before the
  // sheet opens, with the pasted text that goes with them. Resolves to 'crisis' (the standing 988 reply shows and the words stay in
  // the box), 'clear', 'failed' (the screen could not be reached) or 'left' (another account is signed in now, or the student has
  // gone to another page or chat, or a 988 reply came up meanwhile: a sheet would open where they no longer expect it, or over the reply).
  function screenForSheet(question) {
    return whileScreening(screenBeforeSheet(question)); // no page opens until its verdict is in (lib/crisisStay.mjs)
  }
  async function screenBeforeSheet(question) {
    const user = getUserId();
    const chat = chatTurn.current;
    const mark = crisisMark();
    const { reply, failed } = await screenWhileBusy(apiFetch, question, attachments, true, { light: true });
    if (!reply) await unsentScreen.current?.catch(() => {}); // an earlier message's check is still out: its answer comes first
    if (getUserId() !== user) return 'left';
    if (!reply && (goneRef.current || chatTurn.current !== chat || crisisMark() !== mark)) return 'left';
    if (failed) return 'failed';
    if (!reply) { setRefused(current => nextRefused(current, { type: 'screened' })); return 'clear'; }
    setLocalError('');
    if (goneRef.current) keepForNextPage(question, reply);
    else turnedAway(question, true);
    return 'crisis';
  }

  // A waiting message had its crisis screen already, so no page waits for it; one whose screen failed is held like a new one
  // (lib/crisisStay.mjs). What the student sends themselves is held by sendScreened.
  function send(question, options = {}) {
    const sent = sendNow(question, options);
    return options.fromQueue?.screenFailed ? whileScreening(sent) : sent;
  }
  async function sendNow(question, { voice = false, fromQueue = null, button = false, make = '' } = {}) {
    if (!question || !canSubmit || !session?.id) return { ok: false, status: 0, message: '' };
    const since = fromQueue?.stay ? NEVER_LEAVE : crisisMark(); // a 988 reply shown from here on keeps the student on it
    if (voice) stopCursor('superseded'); // speaking again ends a walk, as a key or a tap does, before the words are screened
    // A Model this part press is never queued: the queue keeps only text, and sent later as text the model would answer it. (Its
    // words are the button's, not the student's: nothing to screen.)
    if (busy && !fromQueue && make) return { ok: false, status: 0, message: 'The Tutor is still answering. Press Model this part again when it’s done.', screened: true };
    if (busy && !fromQueue) return voice ? { ok: false, status: 0, message: '' } : { screened: true, ...(await sendWhileTutorBusy(question)) };
    // A message that did not go out goes back in the box. A queued one is the queue's to keep (it tries again, then shows it
    // as "Didn't send"): it is never put in a box that may hold something newer.
    const giveBack = () => { if (!fromQueue && !voice && !button) setInput(question); };
    if (remaining <= 0 && !carryOn) {
      // A full chat still screens the message (POST /tutor/crisis-screen: nothing is saved, no model is called): a
      // crisis gets the supportive reply as a normal Tutor message; anything else is "This chat is full".
      const user = getUserId();
      if (sendingRef.current) return { ok: false, status: 0, message: '', screened: sendingRef.current === question }; // the same words, pressed twice: already being screened
      sendingRef.current = question;
      let screened = { reply: '', clearIds: [], failed: true };
      try { screened = await screenWhileBusy(apiFetch, question, attachments, material?.kind === 'attachment', { light: !isPress(question) }); } finally { sendingRef.current = false; }
      const { reply, clearIds, failed } = screened;
      if (getUserId() !== user) return { ok: false, status: 0, message: '', screened: true }; // another account now: nothing of the first one is shown or kept
      if (!reply) { setLocalError(''); return { ok: false, status: 0, message: FULL_CHAT_MESSAGE, full: true, screened: !failed, unreachable: failed }; }
      // L1b: the pasted chips this crisis message carried clear, like the typed text, so the next message is not sent with them.
      if (clearIds.length) setAttachments(current => withoutSentPastes(current, clearIds));
      stopDictation();
      if (!voice && !button) setInput(current => withoutSent(current, question)); // only what was sent (H2b M-1)
      setLocalError('');
      setRefused(current => nextRefused(current, { type: 'answered' })); // this reply takes the standing one's place
      if (goneRef.current) keepForNextPage(question, reply);
      else keepCrisisTurn(turnsKey, counted.length, question, reply, { list: counted });
      return { ok: true, answer: reply, action: '', crisis: true };
    }
    // Over the limit: said here, before anything is sent, with the message left in the box.
    const tooLong = messageProblem(question);
    if (tooLong) { setLocalError(tooLong); return { ok: false, status: 0, message: tooLong }; }
    stopDictation();
    walkthroughEvent('ask');
    setChatsOpen(false);
    const pressed = pendingTool.current;
    // A press always goes to the server as a press; its material's hash only while that exact material is selected
    // (lib/tutorPress.mjs), and the server checks it again: without it, nothing is built and the Tutor offers again.
    const press = pressed?.prompt === question ? pressFields(pressed, material) : {};
    pendingTool.current = null;
    const named = pendingConfirm.current?.prompt === question ? { confirm: pendingConfirm.current.token } : {};
    pendingConfirm.current = null;
    const sender = getUserId();
    const waited = pressedAt.current?.prompt === question ? pressedAt.current : null;
    pressedAt.current = null;
    const asOf = waited ? Math.min(waited.asOf, refusedSeq.current) : refusedSeq.current;
    if (!voice && !fromQueue) { if (!button) setInput(''); setRefused(current => nextRefused(current, { type: 'sent' })); } // a message is sent: the line for a turned-away one goes (H2b M-2)
    setLocalError('');
    sendingRef.current = true;
    setLoading(true);
    live.current.begin(question);
    live.current.following = true;
    setCut(null);
    // The lines about the question are asked for now, beside everything else: nothing waits for them.
    endStatus();
    const classId = needsTargetClass ? targetClassId : scopeClassId || material?.folder_id;
    stopStatus.current.push(requestStatusLines({
      call: apiFetch, question, title: material?.title,
      className: classLabel(classes.find(item => item.id === classId)?.name || '').title,
      onLines: lines => setThinking(now => ({ ...now, lines })),
    }));
    setSentHere(true);
    startedRef.current = true;
    // startWith (the chat page): this message starts a new chat, or carries on a saved one, first. After a crisis
    // reply in a full chat (carryOn) it always starts a new chat, which opens with that reply so the thread reads on.
    const starter = carryOn ? startNewChat || startOwnChat : startWith;
    const starting = typeof starter === 'function';
    const asked = { role: 'user', text: question };
    const turnsBefore = crisisTurns;
    // It opens the new chat, before the message that starts it (`first`), so it is placed there and nowhere else.
    const lastCrisis = carryOn ? { ...crisisTurns.filter(turn => turn.at >= counted.length && turnFits(counted, turn)).at(-1), at: 0, first: question, after: '' } : null;
    if (lastCrisis) setCrisisTurns([lastCrisis]);
    setSession(current => ({
      ...current,
      status: 'running',
      messages: [...(carryOn ? [] : starting ? startMessages || [] : current?.messages || []), asked],
    }));
    let current = session;
    const fromNoChat = !carryOn && latest.current.noChat; // read before the new chat opens
    if (starting) {
      // No chat is open, so what is kept under the shared session id belongs to an earlier one (a first message that failed): the new
      // chat doesn't open with it. A reply that waits for the next chat (END) stays, and so does the standing one.
      if (fromNoChat) {
        dropTurns(window.sessionStorage, sender, session?.id);
        setCrisisTurns(turns => turns.filter(turn => turn.at === END));
      }
      const started = await starter({ session, material, question, since });
      if (!started?.session?.id) {
        // No chat was made, so nothing was sent: everything goes back as it was in one step (the
        // page stays what it was, the question back in the box), then the session is read again.
        sendingRef.current = false;
        startedRef.current = false;
        endStatus();
        setSentHere(false);
        setSession(session);
        if (lastCrisis) setCrisisTurns(turnsBefore);
        giveBack();
        if (started?.message) setLocalError(started.message);
        setLoading(false);
        const refreshed = await apiFetch('/tutor/session');
        if (refreshed?.id) setSession(refreshed);
        // The message never reached POST /chat, where the server screens it, so it is screened here. A crisis, or a screen
        // that can't be reached, shows the standing 988 reply; the words stay in the box. A queued one was screened already.
        if (!fromQueue && !voice && await (unsentScreen.current = unsentNeedsReply(question))) return { ok: true, answer: CRISIS_TEXT, action: '', crisis: true };
        // Spoken words are left to sendScreened, so a crisis gets the voice card.
        return { ok: false, status: 0, message: started?.message || '', screened: !voice };
      }
      current = started.session;
      // Written before the new chat becomes the open one, so it loads with the reply already in it.
      if (lastCrisis) keepCrisisTurn(current.id, 0, lastCrisis.question, lastCrisis.answer, { show: false, anchor: { first: question, after: '' } });
      // A saved chat that is carried on becomes the live conversation, read by the session's id: its crisis replies go with it.
      const carried = carryOn || fromNoChat ? [] : crisisTurns.filter(turn => turn.at !== END && turnFits(counted, turn)).map(bare);
      if (carried.length) saveSettled(window.sessionStorage, getUserId(), [], [], carried, current.id);
      setSession({ ...current, status: 'running', messages: [...(current.messages || []), asked] });
    }
    const selectedContent = material?.kind === 'guide'
      ? (material.study_guide || material.notes || '')
      : material?.kind === 'note'
        ? (material.content || '')
        : (material?.content || '');
    // The server notes each real step as it starts; they are read while /chat is open.
    stopStatus.current.push(pollSteps({ call: apiFetch, sessionId: current.id, onSteps: steps => setThinking(now => ({ ...now, steps })) }));
    const cardAt = cardAccount();
    // The pasted chips this message carries: they clear after it is answered (below), like the typed text does.
    const sentPastes = material?.kind === 'attachment' ? sentPasteIds(attachments) : [];
    const data = await apiFetch('/chat', {
      method: 'POST',
      screened: Boolean(fromQueue && !fromQueue.screenFailed), // a waiting message was screened when it was sent (lib/crisisStay.mjs)
      timeoutMs: 75000, // a little over the server's 60 s Tutor cap, so its clean 504 arrives first
      ...(voice ? {} : { live: live.current.writer() }), // spoken replies are read out whole
      withStatus: true,
      reportFailure: true, // a timeout or no connection says which (chatFailureMessage)
      body: JSON.stringify({
        question,
        content: selectedContent,
        ...(material?.kind === 'guide' ? { guide_id: material.id } : {}),
        ...(material?.kind === 'note' ? { note_id: material.id } : {}),
        ...(['attachment', 'browser'].includes(material?.kind) ? { context_title: material.title } : {}),
        ...(material?.kind === 'browser' && material.url ? { context_url: material.url } : {}),
        // L1b: what the student pasted, whole, so the server's crisis screen reads it as it reads a typed message (uploaded
        // files and readings are never in it, and course readings quote crisis lines). Only while the attachments are sent.
        ...(material?.kind === 'attachment' ? pastedTextField(attachments) : {}),
        session_id: current.id,
        conversation_version: current.conversation_version,
        skill: skillOverride || savedMode || (autoSkill !== current.active_skill ? autoSkill : null),
        retain_context: retainContext || undefined,
        class_id: requestClass({ scoped, needsTarget: needsTargetClass, targetClassId, scopeClassId, guideId: scopeGuideId, material }),
        assignment_key: working?.key || undefined,
        mode: 'short',
        rich_text: !voice,
        // The student's own day, so "tomorrow" and "Friday" in a study plan mean their days.
        local_date: localDay(),
        time_zone: timeZone(),
        ...(voice ? { voice: true } : {}),
        ...press,
        ...named,
        ...(make === 'visual' ? { make: 'visual' } : {}),
      }),
    });
    sendingRef.current = false;
    endStatus();
    // L1b (Jude): an answered send (a crisis reply included) clears its pasted chips, so the next message is not sent with
    // them and a crisis paste never makes every later message get the 988 reply. A failed send keeps them to send again.
    if (sentPastes.length && sendAnswered(data)) setAttachments(current => withoutSentPastes(current, sentPastes));
    if (sendAnswered(data) && !voice && !fromQueue) setRefused(current => nextRefused(current, { type: 'answered', asOf }));
    // Its own 988 reply too, when the screen missed and the Tutor wrote one itself: it carries no flag.
    if (isCrisisSpoken(data?.answer, data?.crisis) || isCrisisReply(data?.session?.messages?.at(-1))) crisisShown();
    // The card follows a verdict only, never the words of an answer (a nursing question about 988). A waiting message was screened
    // before, so its verdict is not heard in sendWords.
    if (data?.crisis === true || isUnsavedCrisisReply(data) || isCrisisReply(data?.session?.messages?.at(-1))) crisisArrived(cardAt);
    if (isUnsavedCrisisReply(data)) {
      // The supportive reply came back unsaved: it is a normal Tutor message in this chat, not an error. The
      // student's own message stays, nothing goes back to the box, and voice mode speaks it.
      setSession(current);
      setLocalError('');
      if (goneRef.current) keepForNextPage(question, data.answer);
      else keepCrisisTurn([current.id, openedKey], (current.messages || []).length, question, data.answer, { list: current.messages || [] });
      setLoading(false);
      const refreshed = await apiFetch('/tutor/session');
      if (refreshed?.id) setSession(refreshed);
      return { ok: true, answer: data.answer, action: '', crisis: true };
    }
    // The answer stopped part way (a lost connection, the server's cap): what arrived stays under the question, with Retry, and the
    // session is read until the saved answer takes its place. The question is not put back in the box: the server has it.
    const arrived = live.current.arrived();
    if (!data?.session?.id && arrived && (data?.failed || data?.httpStatus === 504)) {
      setCut({ question, text: arrived });
      live.current.begin();
      setLoading(false);
      return { ok: false, interrupted: true, status: 0, message: 'The connection was lost.' };
    }
    live.current.begin();
    if (data?.action === 'created_guide' && !providedGuides) {
      const refreshed = await apiFetch('/guides?fields=summary&limit=200');
      if (Array.isArray(refreshed?.guides)) {
        setLoadedGuides(refreshed.guides);
        setContextKey(`guide:${data.guide.id}`);
      }
    }
    // The Tutor filed a guide in a class (or took it out of one): the lists on the page and the chats by class follow.
    if (data?.action === 'organized_material') guidesReorganized();
    // The Tutor opened something in the app ("open my BUS 101 class"). A study tool opens on its own full page
    // (new practice problems too), never beside the chat; anything else is the page itself.
    const pane = data?.action === 'navigate' || data?.pane ? paneFromMessage(data) : null;
    // TU4a: Cordia's cursor walks there through the real app (lib/agentCursor.js); `open` is the jump it replaces.
    // Voice mode never leaves for a quiz: the spoken quiz starts there instead (lib/voiceQuiz.mjs, useVoiceMode.js).
    let trip = null;
    const spokenQuiz = voice ? quizTarget(data) : null;
    if (spokenQuiz) { /* stays in voice mode */ }
    else if (pane) trip = () => walkTo({ reply: data, pane, since, load: voice ? pageForPane(pane) : '', open: () => router.push(pageForPane(pane)) });
    else if (data?.action === 'navigate' && data.link?.href) {
      const href = movedHref(data.link.href); // a page that has moved (/canvas, /week): its new address, so the check that it loads is of the page that opens
      trip = () => walkTo({ reply: data, since, load: voice ? href : '', open: () => router.push(href) });
    }
    // Voice mode says the reply first, then goes (lib/useVoiceMode.js): the page change would cut the voice off.
    if (!voice) trip?.();
    // A renamed guide that is open refreshes like an edited outline does.
    const renamedId = data?.action === 'renamed_guide' && data.link?.href?.match(/^\/guide\/([^/?]+)/)?.[1];
    if (renamedId) window.dispatchEvent(new CustomEvent('cordia:outline-updated', { detail: { guideId: renamedId } }));
    // The Tutor changed a guide's outline: the guide page refreshes it in place.
    if (data?.action === 'outline_updated' && data.guide?.id) {
      window.dispatchEvent(new CustomEvent('cordia:outline-updated', { detail: { guideId: data.guide.id } }));
    }
    if (data?.session?.id) {
      setSkillOverride('');
      setRetainContext(null);
      if (savedDraft) {
        setInput(savedDraft);
        setSavedDraft('');
      }
      setSession(data.session);
    } else {
      // A crisis reply that came up under this message meanwhile loses its place in the chat with it: the standing one takes over, or,
      // once the student has left the page, the one that waits for wherever they are now.
      const { crisisTurns: showing, counted: shown } = latest.current;
      const lost = showing.filter(turn => turn.at !== END && turnFits(shown, turn) && !turnFits(current.messages || [], turn)).at(-1);
      if (lost && getUserId() === sender && !goneRef.current) { // (not after a failed sign-in: its kept turns are gone for good)
        turnedAway(lost.question, true);
        // And in the thread, after what the chat holds now, so a reload keeps it too (where the thread shows it, the standing one gives way).
        const at = (current.messages || []).length;
        const moved = { at, question: lost.question, answer: lost.answer, ...anchorFor(current.messages, at) };
        saveSettled(window.sessionStorage, sender, [current.id, openedKey], [bare(lost)], [moved], latest.current.turnsKey);
        setCrisisTurns(turns => turns.map(turn => (turn === lost ? { ...moved, for: turn.for, convo: turn.convo } : turn)));
      }
      else if (lost && getUserId() === sender) keepForNextPage(lost.question, lost.answer);
      // The Tutor didn't answer. The session goes back to before the question and the question to the
      // box in the same step as the page's own reply (onSendFailed: the home first message goes back
      // to the home), so no frame shows a half-way layout; the session is read again after.
      // Every failure says what happened and what to do (lib/tutorLimits.mjs chatFailureMessage): a 422 (too long), 413,
      // 429, a plan limit, a server error, a timeout or no connection each have their own words, never a generic one.
      const message = data?.answer || chatFailureMessage({ status: data?.httpStatus, detail: data?.detail, validation: data?.validation, failed: data?.failed, limit: data?.limit });
      setSession(current);
      giveBack();
      setLocalError(message);
      // A crisis reply in a chat that was still empty was tied to this message (settleTurns): with it gone, it waits for the next one.
      if (!(current.messages || []).length) {
        const loose = crisisTurns.filter(turn => turn.at === 0 && turn.first === '').map(bare);
        if (loose.length) saveSettled(window.sessionStorage, getUserId(), [current.id, openedKey], loose.map(turn => ({ ...turn, first: question })), loose);
        setCrisisTurns(turns => turns.map(turn => (turn.at === 0 && turn.first === question ? { ...turn, first: '' } : turn)));
      }
      setLoading(false);
      onSendFailed?.({ status: data?.httpStatus || 0, detail: data?.detail, failed: data?.failed, question, since });
      const refreshed = await apiFetch('/tutor/session');
      if (refreshed?.id) setSession(refreshed);
      return { ok: false, status: data?.httpStatus || 0, message };
    }
    setLoading(false);
    return {
      ok: true, answer: data.answer || '', action: data.action || '',
      crisis: data.crisis === true || isCrisisReply(data.session?.messages?.at(-1)),
      ...(spokenQuiz ? { quiz: spokenQuiz } : {}),
      ...(voice && trip ? { trip } : {}),
    };
  }

  // Keeps an unsaved crisis reply in the chat it was written in, after the messages that chat has saved.
  // `list`: the chat's saved messages the turn is placed after (its anchor: lib/tutorCrisis.mjs anchorFor), or `anchor` itself.
  function keepCrisisTurn(keys, at, question, answer, { show = true, list = [], anchor = null } = {}) {
    const storage = typeof window !== 'undefined' ? window.sessionStorage : null;
    const turn = { at, question, answer, ...(anchor || anchorFor(list, at)) };
    if (!anchor) crisisShown(); // (with its own anchor it is a reply shown before, carried into the next chat)
    const user = getUserId();
    [...new Set([].concat(keys).filter(Boolean))].forEach(key => addTurn(storage, user, key, loadTurns(storage, user, key), turn));
    // Shown now; a chat just started for this message loads its own when it becomes the open one.
    if (show) setCrisisTurns(turns => [...turns, { ...turn, for: latest.current?.turnsKey || '', convo: crisisConvo.current }]);
  }

  // The student started or opened another chat: turns kept under the shared session id belonged to the chat being left (the
  // session keeps its id for the next one), so they go. Turns kept under a chat's own id stay with that chat.
  function leaveCrisisTurns() {
    const storage = typeof window !== 'undefined' ? window.sessionStorage : null;
    const sessionId = latest.current?.sessionId || '';
    dropTurns(storage, getUserId(), sessionId);
    crisisConvo.current += 1;
    setCut(null);
    readingCrisis.current = false;
    setCrisisTurns([]); // in the same update as the chat change, so nothing of the chat being left is shown or settled
    setTurnsStamp(count => count + 1); // read again: what the open chat kept under its own id stays
  }

  // A new chat for the message after a crisis reply in a full chat, where the page has no startNewChat of its own (the
  // side panel, the full Tutor page): the same POST /tutor/session/new as Past chats' New chat.
  async function startOwnChat({ session: from, material: picked }) {
    const next = await apiFetch('/tutor/session/new', {
      method: 'POST',
      body: JSON.stringify({ session_id: from.id, guide_id: picked?.kind === 'guide' ? picked.id : null, resume_id: null }),
    });
    if (!next?.id) return { ok: false, message: apiErrorMessage(next?.detail, 'Could not start a new chat.') };
    tutorChatsChanged();
    return { session: next };
  }

  // Chats: the live conversation is saved when a new one starts, and saved chats can be reopened.
  useEffect(() => {
    if (!chatsOpen) return;
    setChatsError('');
    apiFetch('/tutor/chats').then(data => {
      if (Array.isArray(data?.chats)) setSavedChats(data.chats);
      else { setSavedChats([]); setChatsError(data?.detail || 'Saved chats could not be loaded.'); }
    });
  }, [chatsOpen]);

  useEffect(() => {
    const readMode = () => setSavedMode(tutorMode());
    readMode();
    // Read once per mount (React's development double effects mustn't read it twice).
    // Only a Tutor that would open on a new chat (the full Tutor page) takes the flag: one that keeps its chat anyway
    // (the drawer, a class page, the chat home) leaves it for the next one. With it comes the draft, when Cordia's
    // cursor closed the Tutor mid-message (components/TutorDrawer.js, M-a).
    // Only this account's, and only within the hour (lib/tutorKept.mjs): another account's is dropped unread.
    if (keepRef.current === null) {
      const kept = freshOnMount ? takeKeptTutorChat(getUserId()) : null;
      keepRef.current = Boolean(kept);
      if (kept?.draft && !initialPrompt) setInput(kept.draft);
    }
    if (!resumeChatId && freshOnMount && !keepRef.current) setFreshPending(true);
    // Reopened after Cordia's cursor closed it to show a page (detail.keep): the same chat, not a new one (M1).
    const onVisibility = event => {
      if (event.detail?.open && !event.detail?.keep) setFreshPending(true);
      if (event.detail?.open) setTurnsStamp(count => count + 1); // a crisis reply that waited for the next chat is read again, now that this one shows
    };
    // The sidebar's New chat, pressed while the full Tutor page is already open.
    const onNew = () => {
      stopDictation();
      chatTurn.current += 1;
      queue.switchConversation(); // also a class page's Back: what waits stays with the chat being left, never sent into the next one
      leaveCrisisTurns();
      if (freshOnMount) setFreshPending(true);
      // The chat home empties again; its next message starts the new chat (freshOnSend).
      if (freshOnSend && !sendingRef.current) { startedRef.current = false; setSentHere(false); setInput(''); setAttachments([]); setLocalError(''); setRefused(current => nextRefused(current, { type: 'switch' })); }
    };
    window.addEventListener('cordia:tutor-visibility', onVisibility);
    window.addEventListener('cordia:tutor-new', onNew);
    window.addEventListener('cordia:tutor-mode', readMode);
    return () => {
      window.removeEventListener('cordia:tutor-visibility', onVisibility);
      window.removeEventListener('cordia:tutor-new', onNew);
      window.removeEventListener('cordia:tutor-mode', readMode);
    };
  }, []);

  useEffect(() => { if (resumeChatId) setResumePending(resumeChatId); }, [resumeChatId]);

  // The sidebar's Recent chats: report this conversation as it changes.
  useEffect(() => { reportTutorSession(session?.messages); }, [session?.messages]);

  // Opened from Recent chats (/tutor?chat=<id>): move that saved chat back into the conversation,
  // the same as Past chats does, then drop the id from the address.
  useEffect(() => {
    if (!resumePending || !session?.id) return;
    let live = true;
    loadSavedChats().then(chats => {
      if (!live) return;
      const chat = chats.find(item => String(item.id) === resumePending);
      setResumePending('');
      const done = () => router.replace('/tutor', undefined, { shallow: true });
      if (chat) startChat({ resume: chat, opening: true }).finally(done);
      else { setLocalError('That chat is no longer saved.'); done(); }
    });
    return () => { live = false; };
  }, [resumePending, session?.id]);

  // Each time the Tutor opens it is on a new chat. The one before is saved under Past chats;
  // nothing is started while a reply is still being worked on, or when the chat is already empty.
  useEffect(() => {
    if (!freshPending || !session?.id) return;
    if (loading || (session.status && session.status !== 'idle') || !(session.messages || []).length) {
      setFreshPending(false);
      return;
    }
    const guide = contextKey.startsWith('guide:') ? contextKey.slice(6) : null;
    startChat({ guideId: guide, opening: true }).finally(() => setFreshPending(false));
  }, [freshPending, session?.id]);

  async function startChat({ guideId = null, resume = null, opening = false } = {}) {
    if (!session?.id || (busy && !opening)) return;
    stopDictation(); // words heard after this belong to nothing: the new chat starts with its own box
    // An explicit event: waiting messages cannot be told to belong to the chat that starts (they stay as "Didn't send" here, or with
    // their own chat when its real id is known).
    queue.switchConversation();
    if (!opening) chatTurn.current += 1;
    const asOf = refusedSeq.current;
    setChatsError('');
    const next = await apiFetch('/tutor/session/new', {
      method: 'POST',
      body: JSON.stringify({ session_id: session.id, guide_id: guideId, resume_id: resume?.id || null }),
    });
    if (!next?.id) { setChatsError(next?.detail || 'Could not start a new chat.'); return; }
    // Only once the other chat has started: a failed start leaves the student in this one, with its 988 reply (H2b rule A, M-2).
    leaveCrisisTurns();
    setRefused(current => nextRefused(current, { type: 'switch', asOf }));
    const guide = resume ? resume.guide_id : guideId;
    setSession(next);
    tutorChatsChanged();
    setContextKey(guide && guides.some(item => item.id === guide) ? `guide:${guide}` : 'none');
    setSkillOverride('');
    setRetainContext(null);
    setLocalError('');
    setChatsOpen(false);
  }

  // Past chats: delete one saved chat (the student's own only; the server checks).
  async function deleteSavedChat(chat) {
    const done = await apiFetch(`/tutor/chats/${encodeURIComponent(chat.id)}`, { method: 'DELETE' });
    if (Array.isArray(done?.chats)) { setSavedChats(done.chats); setChatsError(''); tutorChatsChanged(); }
    else setChatsError(done?.detail || `Could not delete “${chat.title || 'Tutor chat'}”.`);
  }

  // The delete button is offered only for a guide that is known to be there: in the list, or else asked for once
  // (after a reload the chat still holds the button of a guide deleted long ago, maybe on another device).
  const canDeleteGuide = id => guideThere[id] ?? (guides.some(guide => guide.id === id) || undefined);
  async function checkGuide(id) {
    const data = await request(`/guides/${encodeURIComponent(id)}?fields=meta`, { cache: 'no-store' });
    setGuideThere(current => ({ ...current, [id]: current[id] ?? data?.httpStatus !== 404 }));
  }

  async function deleteFromTutor(confirm) {
    const done = await deleteGuide(confirm.guide_id);
    if (!done.ok) { setLocalError(done.message || `Could not delete ${confirm.title}.`); return; }
    setLoadedGuides(current => current.filter(item => item.id !== confirm.guide_id));
    if (contextKey === `guide:${confirm.guide_id}`) setContextKey('none');
    if (router.asPath.startsWith(`/guide/${confirm.guide_id}`)) router.push('/library');
  }

  function openSource(source) {
    const href = sourceHref(source);
    if (href?.startsWith('/')) router.push(href);
    else if (href) window.open(href, '_blank', 'noopener,noreferrer');
  }

  return {
    router, rootRef, endRef, fileRef,
    working, setWorking, guides, notes, classes, materials, material, general,
    contextKey, setContextKey, attachments, setAttachments, combinedAttachments, removeAttachment, attachFiles, pasteLongText, extracting, attachDropActive,
    browserMaterial, session, connecting, messages, input, setInput, sendMessage, sendVoice, screenForSheet, screenSpoken, keepSpokenCrisis, ask, sentHere,
    scopeGuideId, scopeGuide, setScopeGuide: setScopeGuideId,
    live: live.current, readingCrisis, cut: cutHere, answering, canStop: answering && !standingShown && !nextWaits, stopAnswer, retryAnswer,
    savedMode, skillOverride, setSkillOverride, selectedSkillId, needsTargetClass, targetClassId, setTargetClassId,
    hasRequiredContext, canSubmit, remaining, continuesInNewChat: carryOn, busy, queued: waiting.queued, unsent: waiting.failed, unscreened: (Boolean(refused) && !inThread) || nextWaits, restoreUnsent, dismissUnsent, loading, thinking, localError, setLocalError,
    chatsOpen, setChatsOpen, savedChats, chatsError, deleteSavedChat, startChat,
    deleteFromTutor, openSource, withCrisis: shown, canDeleteGuide, checkGuide,
    Recognition, canSpeak, listening, interim, dictationError, toggleMic, stopDictation, speakingIndex, toggleSpeech,
  };
}
