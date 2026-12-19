import { useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { pageTitle } from '../../lib/pageTitle';
import { scrollToTop } from '../../lib/scrollTop.mjs';
import { prefersReducedMotion } from '../../lib/motion';
import { goBack } from '../../lib/navBack.mjs';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, Brain, X, CalendarClock, Check, GraduationCap, Layers, ListChecks, MessageCircle, NotebookPen, PenLine, Play, Repeat, Shuffle, Target, TextCursorInput, Timer } from 'lucide-react';
import { apiFetch, getUserId } from '../../lib/api';
import { saveLearnLevels } from '../../lib/progressSave';
import { useRequireAuth } from '../../lib/auth';
import useSessionTracker from '../../lib/useSessionTracker';
import { recordStudy } from '../../lib/activity';
import { rememberRetainMisses } from '../../lib/userStore';
import { conceptAnswer } from '../../lib/retainEngine.mjs';
import {
  FAMILIAR, LEARNING, LEVELS, MASTERED,
  DEFAULT_TYPES, LEARN_TYPES, advance, answer, cleanTypes, counts, createRound, currentCard, dayKey, fingerprint, formatDecision, linkedTestDate, readiness, restoreLevels, saveableLevels, testPlan,
} from '../../lib/learnEngine.mjs';
import { logAnswer, logFormatDecision, useAnswerTiming } from '../../lib/learningEvents';
import { applyTest } from '../../lib/timedTest.mjs';
import { needsStudySet } from '../../lib/studySet.mjs';
import { makeStudySet } from '../../lib/autoStudySet';
import { loadStudyGuide } from '../../lib/studyGuide';
import UpdateAvailable, { GuideUnavailable } from '../../components/UpdateAvailable';
import { clearResume, readResume, writeResume } from '../../lib/resume';
import TimedTest from '../../components/TimedTest';
import CardPicture from '../../components/CardPicture';
import { withPictures } from '../../lib/cardPictures.mjs';
import { isCardImage } from '../../lib/cardImages';
import { AgentTargetPrefix, ClozeCard, FillCard, McCard, MemoryHook, QuietLimits, RememberButton, WrittenCard } from '../../components/RetainCards';
import { LEARN_LADDER_V2 } from '../../lib/featureFlags';
import {
  LADDER_TYPES, TEST_FORMATS, TEST_FORMAT_LABELS, answerLadder, blankFor, cleanTestFormat, createLadderRound, daysUntil, finalCheckTypes, ladderDecision, ladderTypes, onlyRecognition,
} from '../../lib/learnLadder.mjs';
import CordiaLoader, { LoadingArea, Reveal, useLoadGate, useWorkingMark } from '../../components/CordiaLoader';
import Toggle from '../../components/Toggle';
import PaneLink from '../../components/PaneLink';
import { keyOutsidePane, usePaneProgress, useToolPane } from '../../lib/toolPaneContext';
import { useNewShell } from '../../lib/useNewShell';
import { latestFolders, loadFolders } from '../../lib/folders';
import { sidebarClasses } from '../../components/Sidebar';
import ProgressRing from '../../components/ProgressRing';
import { examWhen, learnAskPrompt, roundDots } from '../../lib/learnShell.mjs';
import { studentSet, deviceSet } from '../../lib/browserStore.mjs';
import { keepTutorChat } from '../../lib/tutorKept.mjs';

const ICON = { size: 20, strokeWidth: 1.75, 'aria-hidden': true };
const TYPE_NAMES = { mc: 'Choose', fill: 'Type it', written: 'Type it', cloze: 'Fill the blank', self: 'Flashcard' };
const LEVEL_CLASS = ['is-new', 'is-learning', 'is-familiar', 'is-mastered'];
const localKey = id => 'cordiaLearn:' + id;
const SURE_KEY = 'cordiaLearnAskSure';
const TYPES_KEY = 'cordiaLearnTypes';
const RECALL_NOTE_KEY = 'cordiaLearnRecallNote';
// The format ladder's tiles and card names (LEARN_LADDER_V2). Saved picks map across (ladderTypes).
const LADDER_WAYS = {
  mc: { label: 'Multiple choice', icon: ListChecks, note: 'Pick from four' },
  fill: { label: 'Fill in the blank', icon: TextCursorInput, note: 'Type the answer or its key words' },
  written: { label: 'Written answer', icon: NotebookPen, note: 'Explain it in your words' },
  self: { label: 'Flashcards', icon: Layers, note: 'Flip and be honest' },
};
const LADDER_NAMES = { mc: 'Multiple choice', fill: 'Fill in the blank', cloze: 'Fill in the blank', written: 'Written', self: 'Flashcard' };
const FALLBACK_LINE = 'Fill in the blank is a Pro tool. You used Written instead.';
const RECALL_NOTE = "To master an idea you'll type or explain it. Picking an answer can only take you to Familiar.";
// The ways to learn, like Quiz's question types.
const WAYS = {
  mc: { label: 'Choice', icon: ListChecks, note: 'Pick from four' },
  type: { label: 'Type it', icon: PenLine, note: 'Answer from memory' },
  cloze: { label: 'Fill the blank', icon: TextCursorInput, note: 'Type the missing word' },
  self: { label: 'Flashcards', icon: Layers, note: 'Flip and be honest' },
};

function readLocal(id) {
  try { return JSON.parse(localStorage.getItem(localKey(id)) || 'null'); } catch { return null; }
}

function whenLabel(plan) {
  if (!plan) return '';
  if (plan.past) return 'Your test date has passed. Set the next one.';
  if (plan.daysLeft === 0) return plan.remaining ? `Test today. ${plan.remaining} still to master: do a quick round, then a final check.` : 'Test today. Everything is mastered: run a final check.';
  const days = plan.daysLeft === 1 ? '1 day' : `${plan.daysLeft} days`;
  if (!plan.remaining) return `${days} to go and everything is mastered. Keep it fresh with a final check.`;
  return `${days} to go. Master about ${plan.perDay} a day to be ready the day before.`;
}

// Flashcards: the question on the front; flip it (tap or Space) to see the answer, then say
// honestly whether you knew it (1 / 2), which moves straight on to the next card (no Next button,
// like the Flashcards screen). Also used when a written answer can't be checked by AI.
const FLIP_NEXT_MS = 250;
function FlipCard({ card, question, guideId, onResult, onNext }) {
  const [remembering, setRemembering] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(null);
  const timing = useAnswerTiming();
  const answerText = conceptAnswer(question);
  // Moves on once the answer is saved: this runs after the render that carries it, so onNext sees
  // the updated round (calling it inside mark() would read the round from before the answer).
  const next = useRef(onNext);
  next.current = onNext;
  useEffect(() => {
    if (done === null) return undefined;
    const timer = setTimeout(() => next.current(), FLIP_NEXT_MS);
    return () => clearTimeout(timer);
  }, [done]);

  function flip() {
    if (done !== null) return;
    timing.done(); // the answer is recalled before the first flip; that's when it's timed
    setFlipped(value => !value);
  }
  function mark(credit) {
    if (!flipped || done !== null) return;
    setDone(credit);
    onResult([{ concept: card.concepts[0], credit, response: '', timing: timing.done() }]);
  }

  useEffect(() => {
    function onKey(event) {
      if (event.target.closest?.('input, textarea, [contenteditable="true"]') || event.metaKey || event.ctrlKey || keyOutsidePane(event)) return;
      if (event.key === ' ' && done === null) { event.preventDefault(); flip(); }
      else if (event.key === '1') mark(0);
      else if (event.key === '2') mark(1);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <>
      <button type="button" className={'learn-flip' + (flipped ? ' is-flipped' : '')} onClick={flip} disabled={done !== null}
        aria-label={flipped ? `Answer: ${answerText}` : `${question.question}. Flip to see the answer`}>
        <span className="learn-flip-inner">
          <span className="learn-flip-face learn-flip-front" aria-hidden={flipped}>
            <small>Question</small>
            <span className="learn-flip-text">{question.question}</span>
            <CardPicture src={question.picture?.src} dark={question.picture?.dark} size="question" />
            <span className="c-meta">Think of the answer, then flip · <kbd>Space</kbd></span>
          </span>
          <span className="learn-flip-face learn-flip-back" aria-hidden={!flipped}>
            <small>Answer</small>
            <span className="learn-flip-text">{answerText}</span>
          </span>
        </span>
      </button>
      {remembering && <MemoryHook guideId={guideId} concept={card.concepts[0]} question={question} />}
      {flipped && done === null && (
        <div className="quiz-next-row learn-flip-marks">
          <RememberButton onRemember={remembering ? null : () => setRemembering(true)} />
          <span className="c-meta">Did you know it?</span>
          <button type="button" className="c-btn c-btn--secondary" onClick={() => mark(0)}>I missed it <kbd>1</kbd></button>
          <button type="button" className="c-btn c-btn--primary" onClick={() => mark(1)}>I got it <kbd>2</kbd></button>
        </div>
      )}
    </>
  );
}

function LadderBar({ tally }) {
  const parts = [['mastered', 'Mastered'], ['familiar', 'Familiar'], ['learning', 'Learning'], ['new', 'New']];
  return (
    <div className="learn-ladder">
      <div className="learn-bar" role="img" aria-label={parts.map(([key, label]) => `${tally[key]} ${label}`).join(', ')}>
        {parts.map(([key]) => tally[key] > 0 && <span key={key} className={'learn-seg is-' + key} style={{ flexGrow: tally[key] }} />)}
      </div>
      <ul className="learn-legend">
        {parts.map(([key, label]) => (
          <li key={key}><i className={'learn-dot is-' + key} aria-hidden="true" /><strong>{tally[key]}</strong> {label}</li>
        ))}
      </ul>
    </div>
  );
}

// Also the Learn tool in the chat's tool pane (lib/toolPaneContext.js): the pane's guide and query (the
// test date and the check-in the Tutor started), its round in the pane's header, and Back to the Tutor
// closes the pane, since the Tutor is right beside it.
export default function LearnPage() {
  const router = useRouter();
  const pane = useToolPane();
  const query = pane ? pane.query : router.query;
  const guideId = pane ? pane.guideId : router.query.guideId;
  const { ready } = useRequireAuth();
  useSessionTracker('quiz', guideId);
  // In the new shell (wide screens, not the chat's pane) a round is laid out as docs/redesign
  // screens/4-learn-in-shell.html: the set and class above, the round's dots, the card, readiness under it
  // and "Ask the Tutor about this". With the shell off, on phones and in the pane it is unchanged.
  const shell = useNewShell();
  const shellRound = Boolean(shell && !pane);
  const [classId, setClassId] = useState('');
  const [classes, setClasses] = useState(() => (latestFolders() ? sidebarClasses(latestFolders()) : []));
  useEffect(() => {
    if (!shellRound) return undefined;
    let live = true;
    loadFolders().then(data => { if (live && Array.isArray(data?.folders)) setClasses(sidebarClasses(data.folders)); });
    return () => { live = false; };
  }, [shellRound]);
  const [title, setTitle] = useState('');
  const [questions, setQuestions] = useState(null);
  const [levels, setLevels] = useState({});
  // The levels the account has saved, so a save sends only the ideas that changed since.
  const savedLevels = useRef({});
  // Someone else's shared guide (Stage 4): their version and your own progress; no owner actions.
  const [viewer, setViewer] = useState(null);
  const viewerRef = useRef(null); // the same, for saves made while loading
  const [gone, setGone] = useState(null);
  const [testDate, setTestDate] = useState('');
  const [error, setError] = useState('');
  // A guide with notes but no questions yet (a Canvas import, a review set) gets them made here.
  const [making, setMaking] = useState(false);
  const [screen, setScreen] = useState('home');
  const [round, setRound] = useState(null);
  const [roundNumber, setRoundNumber] = useState(0);
  const [answered, setAnswered] = useState(false);
  const [askSure, setAskSure] = useState(true);
  const [types, setTypes] = useState(LEARN_LADDER_V2 ? ladderTypes(null) : DEFAULT_TYPES);
  // The format ladder (LEARN_LADDER_V2): what the test is like, whether this account can use Fill in the
  // blank this session, misses carried into the next round, and when each idea was last asked.
  const [testFormat, setTestFormat] = useState('unsure');
  const [fillAvailable, setFillAvailable] = useState(true);
  const [recallNote, setRecallNote] = useState(false);
  const carry = useRef([]);
  const askCount = useRef(0);
  const lastAsked = useRef({});
  const roundStart = useRef(Date.now());
  const sessionStart = useRef(Date.now());
  // Each card's logged format decision, by card id; its answer points at it.
  const decisions = useRef({});
  const today = dayKey();
  // The Tutor's check-in (?checkin=1, from a study plan): the first round starts by itself, and when it
  // ends the score goes back to the Tutor, which posts what to do next and when.
  // '' | 'pending' (start it) | 'running' | 'sending' | 'sent' | 'failed'
  const [checkin, setCheckin] = useState('');
  const checkinSeen = useRef(false);
  const checkinResult = useRef(null);
  const checkinShown = ['sending', 'sent', 'failed'].includes(checkin);
  // "Back to the Tutor" shows its working mark after 300ms, for at least 500ms (useWorkingMark).
  const backMarked = useWorkingMark(checkin === 'sending');

  useEffect(() => {
    try {
      setAskSure(localStorage.getItem(SURE_KEY) !== 'off');
      setRecallNote(localStorage.getItem(RECALL_NOTE_KEY) !== 'seen');
      const savedTypes = JSON.parse(localStorage.getItem(TYPES_KEY) || 'null');
      setTypes(LEARN_LADDER_V2 ? ladderTypes(savedTypes) : cleanTypes(savedTypes));
    } catch { /* defaults */ }
  }, []);

  // At least one way stays on.
  function toggleType(type) {
    const order = LEARN_LADDER_V2 ? LADDER_TYPES : LEARN_TYPES;
    const next = types.includes(type) ? types.filter(item => item !== type) : order.filter(item => item === type || types.includes(item));
    if (!next.length) return;
    setTypes(next);
    try { deviceSet('local', TYPES_KEY, JSON.stringify(next)); } catch { /* this visit only */ }
  }

  function changeAskSure(on) {
    setAskSure(on);
    try { deviceSet('local', SURE_KEY, on ? 'on' : 'off'); } catch { /* this visit only */ }
  }

  async function load() {
    const safe = promise => promise.catch(() => null);
    // The ladder asks for Fill in the blank only when this account has it left (a Pro "retain types"
    // feature, charged once per session); otherwise mastery uses Written. Never an upgrade dialog here.
    let ladderTypesNow = types;
    let canFill = true;
    if (LEARN_LADDER_V2) {
      try { ladderTypesNow = ladderTypes(JSON.parse(localStorage.getItem(TYPES_KEY) || 'null')); } catch { /* defaults */ }
      const billing = await safe(apiFetch('/billing/status', { quietLimit: true }));
      const left = billing?.features?.retain_types?.remaining;
      canFill = Boolean(billing?.unlimited || billing?.plan === 'classroom_plus' || (typeof left === 'number' ? left > 0 : !billing));
    }
    const wantsFill = canFill && (ladderTypesNow.includes('fill') || onlyRecognition(ladderTypesNow));
    const sessionBody = LEARN_LADDER_V2 ? { types: ['mc', 'written', ...(wantsFill ? ['fill'] : [])], learn: true } : { types: ['mc', 'written'] };
    const startSession = () => safe(apiFetch(`/quiz/${guideId}/session`, { method: 'POST', quietLimit: LEARN_LADDER_V2, body: JSON.stringify(sessionBody) }));
    setError('');
    let [guideData, session] = await Promise.all([safe(loadStudyGuide(guideId)), startSession()]);
    if (guideData?.unavailable) { setGone(guideData); setQuestions([]); return; }
    let guide = guideData?.guide;
    setTitle(guide?.title || '');
    setClassId(guide?.folder_id ? String(guide.folder_id) : '');
    setViewer(guide?.viewer || null);
    viewerRef.current = guide?.viewer || null;
    if (!guide?.viewer && needsStudySet(guide)) {
      setMaking(true);
      const made = await makeStudySet(guide);
      if (made.error) { setError(made.error); setQuestions([]); setMaking(false); return; }
      guide = made.guide;
      session = await startSession();
    }
    // A question shows the picture on the front of its flashcard (lib/cardPictures.mjs).
    const list = withPictures(Array.isArray(session?.questions) ? session.questions : [], guide?.flashcards, isCardImage);
    if (LEARN_LADDER_V2) setFillAvailable(wantsFill && session?.fill_available !== false);
    // The account's saved progress wins; this browser's copy covers a backend that hasn't got it yet.
    const saved = guide?.flashcard_progress?.learn || readLocal(guideId) || {};
    // A round left mid-way (a refresh) resumes at the same card, with the levels it had reached,
    // as long as its questions are still the same ones.
    const pending = list.length ? readResume('learn', guideId) : null;
    const resumable = Boolean(pending && currentCard(pending.round)
      && pending.round.queue.every(item => list[item.concept] && pending.fps?.[item.concept] === fingerprint(list[item.concept])));
    const restored = restoreLevels(list, (resumable ? pending.levels : saved.levels) || {});
    savedLevels.current = guide?.flashcard_progress?.learn?.levels || {};
    // An exam's "Study now" passes its date (?test=YYYY-MM-DD) so Learn paces to it.
    const linked = list.length ? linkedTestDate(query.test, saved.test_date || '', today) : '';
    setLevels(restored);
    setTestDate(linked || saved.test_date || '');
    let format = 'unsure';
    if (LEARN_LADDER_V2) {
      // A progress merge from before migration 20261111130000 can drop the format: this browser's copy puts it back.
      const local = readLocal(guideId)?.test_format;
      format = cleanTestFormat(saved.test_format || local);
      setTestFormat(format);
      if (!guide?.viewer && !saved.test_format && local && format !== 'unsure') saveTestFormat(format);
    }
    if (resumable) {
      setRound(pending.round);
      setRoundNumber(pending.roundNumber);
      setScreen('round');
      roundStart.current = Date.now();
    } else if (router.query.mode === 'timed' && list.length) {
      // The class page's exam card ("Timed practice test", ?mode=timed) opens the timed test.
      setScreen('timed');
    }
    if (linked || resumable) save(restored, linked || saved.test_date || '', list, format);
    if (query.checkin === '1' && list.length && !guide?.viewer && !checkinSeen.current) {
      checkinSeen.current = true;
      // A round resumed after a refresh is the check-in only if it started as one; an ordinary round left
      // mid-way finishes as itself, and the check-in is the next round.
      setCheckin(resumable && pending.checkin ? 'running' : 'pending');
    }
    if (!list.length) setError(session?.detail || (guide?.viewer ? 'This guide has no questions to learn from yet.' : guide && !String(guide.notes || '').trim()
      ? 'This guide has no notes or questions to learn from yet.'
      : 'Learn needs questions and answers. Open the guide and make its study set first.'));
    setQuestions(list);
    setMaking(false);
  }

  useEffect(() => {
    if (ready && guideId) load();
  }, [ready, guideId]);
  // The check-in starts by itself once: the first time the questions load, if it's waiting and the overview
  // is showing then. Back on the overview later (after a resumed round), it waits for its button.
  const checkinAuto = useRef(false);
  useEffect(() => {
    if (checkinAuto.current || !questions?.length) return;
    checkinAuto.current = true;
    if (checkin !== 'pending' || screen !== 'home') return;
    setCheckin('running');
    startRound();
  }, [checkin, questions, screen]);
  const gate = useLoadGate(questions !== null || making);
  // Only recognition tiles on: the first mastery step explains once why it asks for recall.
  const noteCard = screen === 'round' ? currentCard(round) : null;
  const recallNoteNow = Boolean(LEARN_LADDER_V2 && recallNote && noteCard?.recall && !noteCard.practice && onlyRecognition(types));
  useEffect(() => {
    if (!recallNoteNow) return;
    try { deviceSet('local', RECALL_NOTE_KEY, 'seen'); } catch { /* shows again next visit */ }
  }, [recallNoteNow]);

  // Keeps the round in progress after every answer, so a refresh resumes it; leaving it drops it.
  useEffect(() => {
    if (!guideId || questions === null) return;
    if (screen !== 'round' || !currentCard(round)) { clearResume('learn', guideId); return; }
    const resumeAt = answered ? advance(round) : round;
    if (!currentCard(resumeAt)) return; // the round's last answer: finishing it saves the levels
    const fps = Object.fromEntries(resumeAt.queue.map(item => [item.concept, fingerprint(questions[item.concept])]));
    writeResume('learn', guideId, { round: resumeAt, roundNumber, levels: saveableLevels(questions, levels), fps, checkin: checkin === 'running' });
  }, [guideId, questions, screen, round, answered, levels, roundNumber, checkin]);

  function save(nextLevels, nextDate = testDate, list = questions, nextFormat = testFormat) {
    const body = { levels: saveableLevels(list, nextLevels), test_date: nextDate || null, ...(LEARN_LADDER_V2 && nextDate ? { test_format: nextFormat } : {}) };
    try { studentSet('local', localKey(guideId), JSON.stringify(body)); } catch { /* the account copy is enough */ }
    const before = savedLevels.current;
    savedLevels.current = body.levels;
    const studier = viewerRef.current;
    saveLearnLevels(guideId, before, body, studier)
      .then(merged => { if (!studier && body.test_format && merged?.learn && merged.learn.test_format !== body.test_format) saveTestFormat(body.test_format); })
      .catch(() => {});
  }

  function saveTestFormat(value) {
    apiFetch(`/guides/${guideId}/test-format`, { method: 'PATCH', body: JSON.stringify({ test_format: value }) }).catch(() => {});
  }

  function changeDate(value) {
    setTestDate(value);
    save(levels, value);
  }

  // "What's the test like?": saved next to the test date and editable wherever the date is.
  function changeTestFormat(value) {
    const format = cleanTestFormat(value);
    setTestFormat(format);
    save(levels, testDate, questions, format);
    saveTestFormat(format);
  }

  function ladderContext() {
    return { types, today, fillAvailable, testFormat, testDate, questions };
  }

  // Logs why this card is asked in its format, before it shows (phase 1: fixed rules, no exploration).
  function decide(card, reason = null) {
    if (!card || (decisions.current[card.id] && !reason)) return;
    const question = questions[card.concept];
    const entry = levels[card.concept];
    const decision = LEARN_LADDER_V2 ? ladderDecision(question, entry, { ...ladderContext(), index: card.concept }, card.type) : formatDecision(question, entry, today, types, card.type);
    const daysToExam = testDate ? Math.round((new Date(testDate + 'T12:00:00') - new Date(today + 'T12:00:00')) / 86400000) : null;
    decisions.current[card.id] = logFormatDecision({
      guideId,
      question: question.question,
      decision,
      context: {
        level: entry.l, again: Boolean(card.again), days_to_exam: daysToExam,
        minutes_in_session: Math.round((Date.now() - sessionStart.current) / 60000), ...(reason ? { reason } : {}),
      },
    });
  }

  function startRound() {
    const next = LEARN_LADDER_V2 ? createLadderRound(questions, levels, { ...ladderContext(), carry: carry.current }) : createRound(questions, levels, today, types);
    if (!next.queue.length) return;
    if (['sent', 'failed'].includes(checkin)) setCheckin(''); // later rounds are ordinary rounds
    if (checkin === 'pending') setCheckin('running'); // after a resumed ordinary round, this one is the check-in
    carry.current = [];
    decide(currentCard(next));
    setRound(next);
    setRoundNumber(number => number + 1);
    setAnswered(false);
    roundStart.current = Date.now();
    setScreen('round');
  }

  function onResult(results) {
    const [result] = results;
    const card = currentCard(round);
    const next = LEARN_LADDER_V2
      ? answerLadder(levels, round, card, result.credit, { confidence: result.confidence || '', today, ctx: ladderContext() })
      : answer(levels, round, card, result.credit, { confidence: result.confidence || '', today });
    // The ladder's study fields for the owner (never shown to students).
    const asked = askCount.current;
    askCount.current += 1;
    const detail = LEARN_LADDER_V2 ? {
      first_try: !card.again,
      gap: lastAsked.current[card.concept] === undefined ? null : asked - lastAsked.current[card.concept] - 1,
      level_before: levels[card.concept]?.l ?? null,
      level_after: next.levels[card.concept]?.l ?? null,
      test_format: testDate ? testFormat : null,
      days_to_test: daysUntil(testDate, today),
      fallback: Boolean(card.fallback),
      practice: Boolean(card.practice),
    } : null;
    lastAsked.current[card.concept] = asked;
    results.forEach(item => logAnswer({
      guideId, question: questions[item.concept]?.question, mode: 'learn', type: card.type, credit: item.credit,
      confidence: item.confidence, timing: item.timing, answerChars: item.answerChars, decisionId: decisions.current[card.id], nOptions: item.nOptions, detail,
    }));
    setLevels(next.levels);
    setRound(next.round);
    setAnswered(true);
  }

  function onNext() {
    if (recallNoteNow) setRecallNote(false);
    const next = advance(round);
    setAnswered(false);
    if (currentCard(next)) { decide(currentCard(next)); setRound(next); return; }
    setRound(next);
    finishRound(next);
  }

  function finishRound(done) {
    save(levels);
    if (LEARN_LADDER_V2) carry.current = done.carry || [];
    const results = Object.entries(done.results);
    const missed = results.filter(([, item]) => item.missed).map(([concept]) => questions[concept]);
    const cleared = results.filter(([, item]) => !item.missed).map(([concept]) => questions[concept]?.question).filter(Boolean);
    rememberRetainMisses(guideId, missed.map(question => ({ question: question.question, answer: conceptAnswer(question) })).filter(item => item.question && item.answer), { cleared });
    recordStudy({ guideId, guideTitle: title, minutes: (Date.now() - roundStart.current) / 60000, cards: results.length, right: results.length - missed.length, total: results.length, kind: 'quiz' });
    if (checkin === 'running') {
      const after = counts(questions, levels, today);
      checkinResult.current = {
        checkin_id: `${guideId}:${roundStart.current}`, guide_id: guideId, right: results.length - missed.length, total: results.length,
        remaining: after.total - after.mastered, test_date: testDate || null, local_date: today,
      };
      sendCheckin();
    }
    setScreen('checkpoint');
  }

  // The check-in's score goes to the Tutor's conversation (POST /tutor/session/checkin, posted once per check-in).
  async function sendCheckin() {
    if (!checkinResult.current) return;
    setCheckin('sending');
    const sent = await apiFetch('/tutor/session/checkin', { method: 'POST', body: JSON.stringify(checkinResult.current) });
    setCheckin(sent?.id ? 'sent' : 'failed');
    if (sent?.id && pane) {
      // Beside the chat: the score shows in the conversation now, and full screen won't start it again.
      const { checkin: _sent, ...rest } = pane.query;
      pane.setQuery(rest);
      window.dispatchEvent(new Event('cordia:tutor-refresh'));
    } else if (sent?.id) {
      const next = { ...router.query };
      delete next.checkin; // a refresh doesn't start another check-in
      router.replace({ pathname: router.pathname, query: next }, undefined, { shallow: true });
    }
  }

  function backToTutor() {
    if (pane) { pane.close(); return; }
    keepTutorChat(getUserId());
    router.push('/tutor');
  }

  // "Ask the Tutor about this": the Tutor beside the page opens on this set with the question in its box
  // (the same cordia:tutor-prompt every study screen uses), for the student to add to or send.
  function askTutor() {
    const asked = currentCard(round);
    const item = asked && questions[asked.concept];
    if (!item) return;
    window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId, prompt: learnAskPrompt(item.question), send: false } }));
  }

  // A timed test is marked: what it missed drops back to Learning for the next rounds.
  function testDone(result) {
    const next = applyTest(levels, result.missed, today);
    setLevels(next);
    save(next);
    const missed = result.missed.map(item => questions[item.concept]);
    result.logged?.forEach(item => logAnswer({ guideId, question: questions[item.concept]?.question, mode: 'timed_test', ...item }));
    rememberRetainMisses(guideId, missed.map(question => ({ question: question.question, answer: conceptAnswer(question) })).filter(item => item.question && item.answer));
    recordStudy({ guideId, guideTitle: title, minutes: result.used / 60, cards: result.total, right: result.right, total: result.checked, kind: 'quiz' });
  }

  // A written answer that can't be checked right now becomes a self-check.
  function switchToSelf() {
    decide({ ...currentCard(round), type: 'self' }, 'grading_unavailable');
    setRound(current => ({ ...current, queue: current.queue.map((item, index) => (index === current.position ? { ...item, type: 'self' } : item)) }));
  }

  // In the pane, its header shows the round: "Round 3 · question 4 of 7".
  const paneRoundSize = round ? new Set(round.queue.map(item => item.concept)).size : 0;
  const paneRoundDone = round ? Object.keys(round.results).length : 0;
  usePaneProgress(screen === 'round' && round ? {
    label: `Round ${roundNumber} · question ${Math.min(paneRoundDone + (answered ? 0 : 1), paneRoundSize)} of ${paneRoundSize}`,
    done: paneRoundDone, total: paneRoundSize,
  } : null);

  // Back to the top on opening and on every new question (a position change), so the round header and
  // the way out are never left off screen after a card grew.
  const pageRef = useRef(null);
  const viewKey = screen === 'round' && round ? `round:${round.position}:${round.queue.length}` : screen;
  useEffect(() => {
    if (gate === 'waiting' || gate === 'loader') return;
    if (!scrollToTop(pageRef.current, prefersReducedMotion()) && typeof window !== 'undefined') window.scrollTo(0, 0);
  }, [viewKey, gate]);

  if (gate === 'waiting' || gate === 'loader') return <LoadingArea phase={gate} label="Getting Learn ready" />;
  if (gone) return <GuideUnavailable title={gone.title} reason={gone.unavailable} />;
  if (making || questions === null) return (
    <div className="c-page learn-page">
      <div className="learn-making" role="status">
        <CordiaLoader size={48} label="Making questions from your notes" />
        <p className="c-section-title">Making questions from your notes…</p>
        <p className="c-meta">This takes about a minute. Learn opens when they're ready.</p>
      </div>
      <style jsx>{`
        .learn-making { display: grid; justify-items: center; gap: 12px; min-height: calc(100vh - var(--bar-h) - 160px); align-content: center; text-align: center; }
        .learn-making p { margin: 0; }
      `}</style>
    </div>
  );

  const tally = counts(questions, levels, today);
  const ready_ = readiness(tally);
  const plan = testPlan(tally, testDate, today);
  const allMastered = tally.total > 0 && tally.mastered === tally.total;
  const card = screen === 'round' ? currentCard(round) : null;
  const inside = screen === 'round' || screen === 'timed';
  const retainCard = card && { id: card.id, type: card.type, concepts: [card.concept], reask: card.again };
  const question = card && questions[card.concept];
  const roundSize = round ? new Set(round.queue.map(item => item.concept)).size : 0;
  const wayList = LEARN_LADDER_V2 ? LADDER_TYPES : LEARN_TYPES;
  const wayInfo = LEARN_LADDER_V2 ? LADDER_WAYS : WAYS;
  // In the final days the Final check leans to the test's format too.
  const finalTypes = LEARN_LADDER_V2 ? finalCheckTypes(testFormat, testDate, today) : null;
  const finalHref = '/quiz/' + guideId + (finalTypes ? '?types=' + finalTypes.join(',') : '');
  const roundDone = round ? Object.keys(round.results).length : 0;
  const shellClass = classId ? classes.find(item => String(item.id) === classId) : null;

  return (
    <Reveal phase={gate}>
    <div className="c-page learn-page" ref={pageRef}>
      {!pane && <Head><title>{pageTitle(title ? `Learn: ${title}` : 'Learn')}</title></Head>}
      {/* In the pane its header names the tool and the set; a round keeps its way out. */}
      {(!pane || inside) && !(shellRound && screen === 'round') && (
      <header className="c-page-head">
        <div className="c-row">
          <button type="button" className="c-icon-btn" data-agent-target="learn.back" onClick={() => (inside ? setScreen('home') : goBack(router, (viewer ? '/sets/' : '/guide/') + guideId))} aria-label={screen === 'round' ? 'Stop this round' : screen === 'timed' ? 'Leave the test' : 'Back to guide'}><ArrowLeft {...ICON} /></button>
          {pane ? <span className="c-section-title">{screen === 'timed' ? 'Timed test' : 'Round'}</span> : <h1 className="c-title">Learn</h1>}
        </div>
      </header>
      )}
      {title && !pane && !(shellRound && screen === 'round') && <p className="c-section-title learn-guide">{title}</p>}
      {shellRound && screen === 'round' && card && (
        <div className="learn-shell-top">
          <Link href={(viewer ? '/sets/' : '/guide/') + guideId} className="c-btn c-btn--quiet learn-shell-back" data-agent-target="learn.set">
            <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" /><span className="c-truncate">{title || 'Back to the set'}</span>
          </Link>
          {shellClass && (
            <span className="c-meta learn-shell-class">
              <span className="learn-shell-dot" style={{ '--dot': `var(--cover-ink-${shellClass.tone})` }} aria-hidden="true" />{shellClass.code}
            </span>
          )}
          <div className="learn-shell-progress">
            <span className="c-meta learn-shell-count">Round {roundNumber} · question {Math.min(roundDone + (answered ? 0 : 1), roundSize)} of {roundSize}</span>
            <span className="learn-shell-dots" aria-hidden="true">
              {roundDots(roundSize, roundDone, answered).map((kind, index) => <span key={index} className={'learn-shell-pip is-' + kind} />)}
            </span>
            <button type="button" className="c-icon-btn" onClick={() => setScreen('home')} aria-label="End this round" data-agent-target="learn.end-round"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
          </div>
        </div>
      )}
      {viewer && screen === 'home' && <UpdateAvailable guideId={guideId} viewer={viewer} onChanged={load} />}
      {error && (
        <div className="retain-action-error" role="alert">
          {error} <Link href={(viewer ? '/sets/' : '/guide/') + guideId} data-agent-target="learn.open-guide">Open the guide</Link>
          <button type="button" className="c-btn c-btn--secondary c-btn--sm learn-retry" onClick={load} data-agent-target="learn.retry">Try again</button>
        </div>
      )}

      {screen === 'home' && tally.total > 0 && (
        <div className="learn-home">
          <section className="c-card learn-panel">
            <div className="learn-ready">
              <span className="learn-ready-num">{ready_}%</span>
              <span className="c-meta">ready</span>
            </div>
            <LadderBar tally={tally} />
            {tally.fading > 0 && <p className="c-meta learn-fade"><Repeat size={16} strokeWidth={1.75} aria-hidden="true" />{tally.fading === 1 ? '1 mastered idea is' : `${tally.fading} mastered ideas are`} fading. It comes back for a quick check.</p>}
          </section>

          <section className="c-card learn-panel learn-test">
            <label className="learn-date" htmlFor="learn-test-date">
              <span><CalendarClock {...ICON} />Test date</span>
              <input id="learn-test-date" type="date" data-agent-target="learn.test-date" className="c-input" value={testDate} min={today} onChange={event => changeDate(event.target.value)} />
            </label>
            <p className="c-meta">{plan ? whenLabel(plan) : 'Add the date and Learn paces you so everything is mastered the day before.'}</p>
            {LEARN_LADDER_V2 && testDate && (
              <label className="learn-date" htmlFor="learn-test-format">
                <span>What's the test like?</span>
                <select id="learn-test-format" data-agent-target="learn.test-format" className="c-select" value={testFormat} onChange={event => changeTestFormat(event.target.value)}>
                  {TEST_FORMATS.map(format => <option key={format} value={format}>{TEST_FORMAT_LABELS[format]}</option>)}
                </select>
              </label>
            )}
          </section>

          <section className="learn-ways" aria-labelledby="learn-ways-title">
            <h2 id="learn-ways-title" className="c-section-title">How do you want to learn?</h2>
            <div className="learn-way-grid" role="group" aria-label="Ways to learn">
              {wayList.map(type => {
                const way = wayInfo[type];
                const on = types.includes(type);
                return (
                  <button key={type} type="button" className={'learn-way' + (on ? ' is-on' : '')} aria-pressed={on} onClick={() => toggleType(type)} data-agent-target={'learn.way:' + type}>
                    <way.icon size={26} strokeWidth={1.75} aria-hidden="true" />
                    <span>{way.label}</span>
                    <small>{way.note}</small>
                  </button>
                );
              })}
            </div>
            <p className="c-meta">{LEARN_LADDER_V2
              ? (onlyRecognition(types) ? RECALL_NOTE : 'New ideas start with your first recognition pick; familiar ones are typed or explained to master them.')
              : !types.some(type => type !== 'mc')
              ? 'Only Choice: an idea is mastered by choosing it right once it\'s familiar. Add Type it or Written to master by recalling, which sticks better for a test.'
              : 'New ideas start with your first pick; familiar ones are asked from memory to master them.'}</p>
          </section>

          <section className="c-card learn-panel learn-sure">
            <Toggle checked={askSure} onChange={changeAskSure} label="Ask how sure I am" target="learn.ask-sure" />
            <p className="c-meta">After each choice: Sure, Think so or Guess. It helps a lot: ideas you already know skip ahead, lucky guesses don't count as learned, and confident misses come back first.</p>
          </section>

          <div className="learn-actions">
            {!allMastered || tally.fading > 0 ? (
              <button type="button" className="c-btn c-btn--primary c-btn--lg" data-agent-target="learn.start" onClick={startRound}>
                <Play {...ICON} />{checkin === 'pending' ? 'Start the check-in quiz' : tally.new === tally.total ? 'Start learning' : 'Next round'}
              </button>
            ) : null}
            {allMastered && (
              <PaneLink href={finalHref} tool="quiz" query={finalTypes ? { types: finalTypes.join(',') } : {}} data-agent-target="learn.final-check" className="c-btn c-btn--primary c-btn--lg"><Target {...ICON} />Final check</PaneLink>
            )}
          </div>

          <section className="learn-ways" aria-labelledby="learn-test-title">
            <h2 id="learn-test-title" className="c-section-title">Test yourself</h2>
            <div className="learn-way-grid learn-test-grid">
              <PaneLink href={'/quiz/' + guideId} tool="quiz" className="learn-way" data-agent-target="learn.quiz"><Brain size={26} strokeWidth={1.75} aria-hidden="true" /><span>Quiz</span><small>Every idea, misses repeat</small></PaneLink>
              <button type="button" className="learn-way" onClick={() => setScreen('timed')} data-agent-target="learn.timed"><Timer size={26} strokeWidth={1.75} aria-hidden="true" /><span>Timed test</span><small>A mock exam on the clock</small></button>
              <PaneLink href={'/quiz/' + guideId + '?mode=match'} tool="quiz" query={{ mode: 'match' }} className="learn-way" data-agent-target="learn.match"><Shuffle size={26} strokeWidth={1.75} aria-hidden="true" /><span>Match</span><small>Pair them up in 60 seconds</small></PaneLink>
            </div>
          </section>

          <ul className="learn-how">
            <li><GraduationCap {...ICON} /><span><strong>Rounds of {Math.min(7, tally.total)}.</strong> Recognise the answer first, then recall it from memory. Recall is what masters an idea.</span></li>
            <li><Check {...ICON} /><span><strong>Guesses don't count.</strong> {askSure ? 'A lucky guess stays in Learning, and a confident miss comes back first.' : 'Turn on "Ask how sure I am" so lucky guesses aren\'t counted as learned.'}</span></li>
            <li><Repeat {...ICON} /><span><strong>Misses come back</strong> {LEARN_LADDER_V2 ? 'a few questions later, or first in the next round,' : 'later in the same round,'} and mastered ideas return after {5} days so they stay fresh for the test.</span></li>
          </ul>
        </div>
      )}

      {screen === 'round' && card && (
        <div className={'learn-round' + (shellRound ? ' is-shell' : '')}>
        <div className="c-card quiz-question-card learn-card">
          <div className="learn-card-head">
            {/* In the chat's tool pane its header counts the round and shows the bar. */}
            {!pane && !shellRound && <span className="c-meta">Round {roundNumber} · {Math.min(roundDone + (answered ? 0 : 1), roundSize)} of {roundSize}</span>}
            <span className={'learn-chip ' + LEVEL_CLASS[levels[card.concept].l]}>{LEVELS[levels[card.concept].l]}</span>
            <span className="c-meta learn-type">{card.again ? 'Again' : (LEARN_LADDER_V2 ? LADDER_NAMES : TYPE_NAMES)[card.type]}</span>
          </div>
          {!pane && !shellRound && <div className="c-bar" role="progressbar" aria-label="Round" aria-valuemin={0} aria-valuemax={round.queue.length} aria-valuenow={round.position}><span style={{ width: Math.round((round.position / round.queue.length) * 100) + '%' }} /></div>}
          {recallNoteNow && <p className="learn-recall-note" role="status">{RECALL_NOTE}</p>}
          {checkin === 'running' && <p className="learn-recall-note">Check-in quiz: one short round to see where you stand. Your Tutor plans the rest from your score.</p>}
          <AgentTargetPrefix.Provider value="learn">
          <QuietLimits.Provider value={LEARN_LADDER_V2}>
          {card.type === 'mc' && <McCard key={card.id} askSure={askSure} card={retainCard} question={question} guideId={guideId} onResult={onResult} onNext={onNext} />}
          {card.type === 'fill' && <FillCard key={card.id} askSure={askSure} card={retainCard} question={question} guideId={guideId} onResult={onResult} onNext={onNext} />}
          {card.type === 'written' && <WrittenCard key={card.id} card={retainCard} question={question} guideId={guideId} onResult={onResult} onNext={onNext} onSwitch={switchToSelf} />}
          {card.type === 'cloze' && <ClozeCard key={card.id} askSure={askSure} card={retainCard} question={question} guideId={guideId} onResult={onResult} onNext={onNext} blank={LEARN_LADDER_V2 && !blankFor(question)?.whole ? blankFor(question) : null} />}
          {card.type === 'self' && <FlipCard key={card.id + '-self'} card={retainCard} question={question} guideId={guideId} onResult={onResult} onNext={onNext} />}
          </QuietLimits.Provider>
          </AgentTargetPrefix.Provider>
        </div>
        {shellRound && (
          <>
            <div className="learn-shell-under">
              <span className="learn-shell-ready">
                <ProgressRing value={ready_ / 100} size={20} stroke={2.5} label={false} title={`${ready_}% ready`} />
                <strong>{ready_}% ready</strong>
                <span className="c-meta">{[examWhen(testDate, today), `${tally.total - tally.mastered} ${tally.total - tally.mastered === 1 ? 'idea' : 'ideas'} left`].filter(Boolean).map(part => ' · ' + part).join('')}</span>
              </span>
              <div className="learn-shell-ways" role="group" aria-label="Ways to learn">
                <span className="c-meta">Ways to learn</span>
                {wayList.map(type => {
                  const on = types.includes(type);
                  return (
                    <button key={type} type="button" className={'c-chip learn-shell-way' + (on ? ' is-on' : '')} aria-pressed={on} onClick={() => toggleType(type)} data-agent-target={'learn.way:' + type}>
                      {on && <Check size={14} strokeWidth={1.75} aria-hidden="true" />}{wayInfo[type].label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="learn-shell-ask">
              <button type="button" className="c-btn c-btn--secondary learn-shell-ask-btn" onClick={askTutor} data-agent-target="learn.ask-tutor">
                <MessageCircle size={18} strokeWidth={1.75} aria-hidden="true" />Ask the Tutor about this
              </button>
            </div>
          </>
        )}
        </div>
      )}

      {screen === 'timed' && (
        <TimedTest guideId={guideId} questions={questions} types={types} onDone={testDone} onExit={() => setScreen('home')} onRound={startRound} />
      )}

      {screen === 'checkpoint' && round && (
        <div className="learn-home">
          <section className="c-card learn-panel">
            <h2 className="c-section-title">{checkinShown ? 'Check-in done' : `Round ${roundNumber} done`}</h2>
            <div className="learn-ready"><span className="learn-ready-num">{ready_}%</span><span className="c-meta">ready</span></div>
            <LadderBar tally={tally} />
            <ul className="learn-moves">
              {Object.entries(round.results).map(([concept, item]) => (
                <li key={concept}>
                  <span className="c-truncate">{questions[concept].question}</span>
                  <span className={'learn-chip ' + LEVEL_CLASS[item.to]}>{item.from === 0 && item.to === 1 ? 'Started' : <>{item.to > item.from ? '↑ ' : item.to < item.from ? '↓ ' : ''}{LEVELS[item.to]}</>}</span>
                </li>
              ))}
            </ul>
            {plan && !plan.past && <p className="c-meta">{whenLabel(plan)}</p>}
            {LEARN_LADDER_V2 && round.fallbackUsed && <p className="c-meta learn-fallback">{FALLBACK_LINE}</p>}
            {/* On the card, not the bare backdrop, so the line keeps its contrast. */}
            {checkinShown && (
              <p className={'c-meta learn-checkin-status' + (checkin === 'failed' ? ' is-failed' : '')} role="status">
                {checkin === 'sending' ? 'Sending your score to the Tutor…'
                  : checkin === 'sent' ? 'Your Tutor has your next steps and when to do them.'
                  : "The Tutor didn't get your score. Your progress is saved here."}
                {checkin === 'failed' && <button type="button" className="c-btn c-btn--quiet c-btn--sm learn-checkin-again" onClick={sendCheckin} data-agent-target="learn.checkin-again">Send it again</button>}
              </p>
            )}
          </section>
          <div className="learn-actions">
            {checkinShown && (
              <button type="button" className={'c-btn c-btn--primary c-btn--lg learn-back-tutor' + (checkin === 'sending' ? ' is-busy' : '') + (backMarked ? ' is-marked' : '')}
                onClick={() => { if (checkin !== 'sending') backToTutor(); }} data-agent-target="learn.back-tutor" aria-disabled={checkin === 'sending' || undefined} aria-busy={checkin === 'sending' || undefined}>
                <span className="learn-back-face"><MessageCircle {...ICON} />Back to the Tutor</span>
                {(checkin === 'sending' || backMarked) && <span className="learn-back-spinner"><CordiaLoader size={22} label="Sending your score" /></span>}
              </button>
            )}
            {allMastered && !tally.fading
              ? <PaneLink href={finalHref} tool="quiz" query={finalTypes ? { types: finalTypes.join(',') } : {}} data-agent-target="learn.final-check" className={'c-btn c-btn--lg ' + (checkinShown ? 'c-btn--secondary' : 'c-btn--primary')}><Target {...ICON} />Final check</PaneLink>
              : <button type="button" className={'c-btn c-btn--lg ' + (checkinShown ? 'c-btn--secondary' : 'c-btn--primary')} onClick={startRound} data-agent-target="learn.next-round">{checkin === 'pending' ? 'Start the check-in quiz' : 'Next round'}<ArrowRight {...ICON} /></button>}
            <button type="button" data-agent-target="learn.overview" className={'c-btn c-btn--lg ' + (checkinShown ? 'c-btn--quiet' : 'c-btn--secondary')} onClick={() => setScreen('home')}>Overview</button>
          </div>
        </div>
      )}

      {/* Global so LadderBar, a separate component, gets them too; every class here starts with learn-. */}
      <style jsx global>{`
        .learn-page { width: min(760px, 100%); margin: 0 auto; }
        .learn-guide { margin: -12px 0 0; font-family: var(--font-sans); }
        .learn-home { display: grid; gap: 16px; }
        .learn-panel { display: grid; gap: 14px; padding: 22px; }
        .learn-panel h2 { margin: 0; }
        .learn-ready { display: flex; align-items: baseline; gap: 8px; }
        .learn-ready-num { font: 600 2.75rem/1 var(--font-sans); font-variant-numeric: tabular-nums; color: var(--ink); }
        .learn-ladder { display: grid; gap: 10px; }
        .learn-bar { display: flex; gap: 2px; height: 12px; overflow: hidden; border-radius: var(--r-pill); background: var(--hairline); }
        .learn-seg { min-width: 6px; border-radius: var(--r-pill); }
        .learn-legend { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; padding: 0; list-style: none; color: var(--muted); font: 500 0.875rem/1.3 var(--font-sans); }
        .learn-legend li { display: inline-flex; align-items: center; gap: 6px; }
        .learn-legend strong { color: var(--ink); font-variant-numeric: tabular-nums; }
        .learn-dot { width: 10px; height: 10px; border-radius: var(--r-pill); }
        .is-mastered.learn-seg, .is-mastered.learn-dot { background: var(--success); }
        .is-familiar.learn-seg, .is-familiar.learn-dot { background: color-mix(in srgb, var(--olive) 45%, transparent); }
        .is-learning.learn-seg, .is-learning.learn-dot { background: var(--warning); }
        .is-new.learn-seg, .is-new.learn-dot { background: var(--border-default); }
        .learn-fade { display: flex; align-items: center; gap: 6px; margin: 0; }
        .learn-test .c-meta, .learn-sure .c-meta { margin: 0; }
        .learn-sure { gap: 8px; }
        .learn-ways { display: grid; gap: 10px; }
        .learn-ways h2, .learn-ways .c-meta { margin: 0; }
        .learn-way-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
        .learn-flip { display: block; width: 100%; margin: 4px 0 14px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: center; cursor: pointer; perspective: 1400px; }
        .learn-flip:disabled { cursor: default; }
        .learn-flip:focus-visible { outline: none; }
        .learn-flip:focus-visible .learn-flip-face { box-shadow: 0 0 0 3px var(--olive-tint); }
        .learn-flip-inner { position: relative; display: grid; min-height: 240px; transform-style: preserve-3d; transition: transform 520ms var(--ease); }
        .learn-flip.is-flipped .learn-flip-inner { transform: rotateY(180deg); }
        .learn-flip-face { grid-area: 1 / 1; display: grid; align-content: center; justify-items: center; gap: 14px; padding: 28px 24px; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--card); backface-visibility: hidden; -webkit-backface-visibility: hidden; }
        .learn-flip-back { transform: rotateY(180deg); background: linear-gradient(var(--olive-tint), var(--olive-tint)), var(--card); }
        .learn-flip-face small { color: var(--muted); font: 600 var(--fs-13)/1 var(--font-sans); }
        .learn-flip-text { max-width: 36ch; color: var(--ink); font: 500 1.375rem/1.4 var(--font-sans); }
        .learn-flip:not(:disabled):hover .learn-flip-face { border-color: var(--olive); }
        .learn-flip-marks { align-items: center; }
        .learn-flip-marks .c-meta { margin-right: auto; }
        @media (prefers-reduced-motion: reduce) { .learn-flip-inner { transition: none; } }
        .learn-way { display: grid; justify-items: center; align-content: center; gap: 6px; min-height: 112px; padding: 12px 8px; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--card); color: var(--ink); font: 600 0.9375rem/1.2 var(--font-sans); text-align: center; cursor: pointer; }
        .learn-way .lucide { color: var(--olive-ink); }
        .learn-way small { color: var(--muted); font: 500 0.75rem/1.3 var(--font-sans); }
        .learn-way.is-on { border-color: var(--state-select-edge); background: var(--state-select-fill); }
        .learn-way:focus-visible { outline: 2px solid var(--olive); outline-offset: 2px; }
        .learn-date { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; font: 600 1rem/1.3 var(--font-sans); }
        .learn-date span { display: inline-flex; align-items: center; gap: 8px; }
        .learn-date input { width: auto; min-width: 170px; }
        .learn-date select { width: auto; min-width: 170px; }
        .learn-recall-note { margin: 0; padding: 10px 14px; border-radius: var(--r-row); background: var(--olive-tint); color: var(--ink); font: 600 0.875rem/1.45 var(--font-sans); }
        .learn-fallback { margin: 0; }
        .learn-checkin-status { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) 0.625rem; margin: 0; min-height: 2.25rem; }
        .learn-checkin-status.is-failed { justify-content: space-between; padding: 0.375rem 0.375rem 0.375rem 0.875rem; border-radius: var(--r-input); background: var(--error-bg); color: var(--error); font-weight: 600; }
        @media (max-width: 767px), (pointer: coarse) { .learn-checkin-again { height: 2.75rem !important; min-height: 2.75rem !important; } }
        .learn-back-tutor { position: relative; }
        .learn-back-tutor.is-busy { cursor: progress; }
        .learn-back-face { display: inline-flex; align-items: center; gap: var(--space-2); }
        /* The label keeps its width while the mark shows, so the row doesn't move. is-marked comes from a
           300ms timer (backMarked), so the mark also shows with reduced motion, just without the fade. */
        .learn-back-tutor.is-marked .learn-back-face { visibility: hidden; }
        .learn-back-spinner { position: absolute; inset: 0; display: grid; place-items: center; opacity: 0; }
        .learn-back-tutor.is-marked .learn-back-spinner { opacity: 1; animation: learn-back-show 150ms var(--ease); }
        @keyframes learn-back-show { from { opacity: 0; } to { opacity: 1; } }
        @media (prefers-reduced-motion: reduce) { .learn-back-tutor.is-marked .learn-back-spinner { animation: none; } }
        .learn-actions { display: flex; flex-wrap: wrap; gap: 10px; }
        .learn-test-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        a.learn-way { text-decoration: none; }
        .learn-retry { margin-left: 8px; }
        .learn-how { display: grid; gap: 12px; margin: 4px 0 0; padding: 0; list-style: none; }
        .learn-how li { display: flex; gap: 12px; color: var(--muted); font: 500 0.9375rem/1.45 var(--font-sans); }
        .learn-how li .lucide { flex: none; margin-top: 2px; color: var(--olive-ink); }
        .learn-how strong { color: var(--ink); }
        .learn-card { width: min(720px, 100%); justify-self: center; }
        /* The new shell's round (DESIGN-SPEC 4.5): a 64px row, the 780px card, readiness and ways under it. */
        .learn-page:has(.learn-shell-top) { width: min(780px, 100%); }
        .learn-shell-top { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; min-height: 64px; }
        .learn-shell-back { height: 40px; min-width: 0; max-width: 100%; padding: 0 12px 0 8px; }
        .learn-shell-class { display: inline-flex; align-items: center; gap: 6px; }
        .learn-shell-dot { width: 10px; height: 10px; border-radius: var(--r-pill); background: var(--dot, var(--olive)); }
        .learn-shell-progress { display: flex; align-items: center; gap: 14px; margin-left: auto; }
        .learn-shell-count { font-variant-numeric: tabular-nums; }
        .learn-shell-dots { display: flex; gap: 6px; }
        .learn-shell-pip { width: 10px; height: 10px; border-radius: var(--r-pill); background: var(--ring-track); }
        .learn-shell-pip.is-done { background: var(--olive); }
        /* The current question is told by shape, not a ring: its pip stretches to a short accent bar (like a page control). */
        .learn-shell-pip.is-current { width: 22px; background: var(--current-mark); }
        .learn-round { display: grid; gap: 20px; }
        /* In the shell the card and its line sit in the middle of the space, and Ask the Tutor at the bottom right
           (screens/4-learn-in-shell.html). */
        .learn-round.is-shell { display: flex; flex-direction: column; min-height: calc(100dvh - 160px); }
        /* Ask the Tutor stands in for the Tutor bubble while a round shows (screens/4-learn-in-shell.html), so the
           bubble never covers it. */
        body:has(.learn-round.is-shell) .c-tutor-bubble { display: none; }
        /* The card's top is fixed by the window's height only, so it grows downward when feedback shows. */
        .learn-round.is-shell > .learn-card { margin-top: max(12px, calc((100dvh - 760px) / 2)); }
        .learn-round.is-shell > .learn-shell-ask { margin-top: auto; }
        .learn-round.is-shell .quiz-question-text { font: 600 1.375rem/1.35 var(--font-sans); text-wrap: balance; max-width: 60ch; }
        .learn-round.is-shell .learn-card { width: 100%; max-width: none; padding: 28px 28px 24px; border-radius: 28px; background: var(--glass-sheen), var(--glass-fill-strong) !important; }
        .learn-shell-under { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 0 8px; }
        .learn-shell-ready { display: inline-flex; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
        .learn-shell-ready .c-ring-track { stroke: var(--ring-track); }
        .learn-shell-ready .c-ring { display: inline-grid; }
        .learn-shell-ready strong { font: 600 0.9375rem/1.3 var(--font-sans); color: var(--ink); }
        .learn-shell-ways { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-left: auto; }
        @media (pointer: coarse) { .learn-shell-ways .c-chip { height: 44px !important; } }
        .learn-shell-ways .c-meta { margin-right: 4px; }
        .learn-shell-way { display: inline-flex; align-items: center; gap: 6px; height: 40px; padding: 0 14px; font-size: var(--fs-13); }
        .learn-shell-way.is-on .lucide { color: var(--olive-ink); }
        .learn-shell-ask { display: flex; justify-content: flex-end; }
        .learn-shell-ask-btn { height: 44px; padding: 0 18px; }
        .learn-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
        .learn-type { margin-left: auto; }
        .learn-chip { padding: 3px 10px; border-radius: var(--r-pill); font: 600 0.75rem/1.3 var(--font-sans); white-space: nowrap; }
        .learn-chip.is-new { background: var(--surface-raised); color: var(--muted); }
        .learn-chip.is-learning { background: var(--warning-bg); color: var(--warning); }
        .learn-chip.is-familiar { background: var(--olive-tint); color: var(--olive-ink); }
        .learn-chip.is-mastered { background: var(--success-bg); color: var(--success); }
        .learn-moves { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
        .learn-moves li { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; padding: 8px 0; border-top: 1px solid var(--border-subtle); font: 500 0.9375rem/1.35 var(--font-sans); }
        @media (max-width: 520px) {
          .learn-actions .c-btn { flex: 1; justify-content: center; }
          .learn-ready-num { font-size: 2.25rem; }
          .learn-way-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .learn-test-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        }
      `}</style>
    </div>
    </Reveal>
  );
}
