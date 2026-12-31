import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cssVar } from '../lib/cssVar';
import { useRouter } from 'next/router';
import { goBack } from '../lib/navBack.mjs';
import { apiErrorMessage, apiFetch } from '../lib/api';
import { readPracticeFile, takeUpload } from '../lib/practiceUpload';
import { UPLOAD_ACCEPT } from '../lib/uploadTypes.mjs';
import { useRequireAuth } from '../lib/auth';
import useSessionTracker from '../lib/useSessionTracker';
import { LoadingArea } from './CordiaLoader';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Eraser, EyeOff, Flag, Hand, MessageCircle, PenLine, RefreshCw, SlidersHorizontal, Sparkles, Trash2, Type, Undo2, Upload, Video, VideoOff, Wand2 } from 'lucide-react';
import { walkthroughEvent } from '../lib/walkthrough';
import { logAnswer } from '../lib/learningEvents';
import { answerTimer } from '../lib/learningEvents.mjs';
import { readableText, sourceItems } from '../lib/guideText.mjs';
import { drawLatestSegment, drawStroke, farEnough, finishStroke } from '../lib/airDraw.mjs';
import AirDraw from './AirDraw';
import SegmentedControl from './SegmentedControl';
import CrisisReply from './CrisisReply';
import { crisisLineIf, screenMarked, screenTyped } from '../lib/tutorCrisis.mjs';
import { useNewShell, usePhoneShell } from '../lib/useNewShell';
import { clearOfBar, showLine } from '../lib/clearOfBar';
import { ANSWER_MAX, gradeRequest, savedAnswers, typedAnswer } from '../lib/practiceAnswer.mjs';
import { studentSet } from '../lib/browserStore.mjs';
import { noteGuide } from '../lib/guideInfo';

// Drawing in the air with the webcam is off on the live site until it tracks well enough.
const WEBCAM_DRAWING = false;

const SYMBOLS = ['+', '−', '×', '÷', '=', '√', 'π', 'Σ', '→'];
const drawingsKey = guideId => `practiceDrawings:${guideId}`;

// Pen colours (tokens in styles/tokens.css, light and dark versions).
const PEN_COLORS = [
  { token: '--draw-ink', label: 'Ink' },
  { token: '--draw-olive', label: 'Olive' },
  { token: '--draw-blue', label: 'Blue' },
  { token: '--draw-red', label: 'Red' },
  { token: '--draw-orange', label: 'Orange' },
  { token: '--draw-purple', label: 'Purple' },
  { token: '--draw-teal', label: 'Teal' },
  { token: '--draw-graphite', label: 'Graphite' },
];

// The last row of a saved drawing that has ink, as a share of its height (1 when it can't be read).
function inkBottom(image) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(200, image.naturalWidth);
    canvas.height = Math.min(400, image.naturalHeight);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let at = data.length - 1; at > 0; at -= 4) {
      if (data[at]) return Math.min(1, (Math.floor(at / 4 / canvas.width) + 2) / canvas.height);
    }
    return 0;
  } catch { return 1; }
}

// Practice: /practice/{guideId} works from a guide. /practice works from a file picked in
// Library › Practice (handed over in sessionStorage); without one it goes back to that filter.
export default function PracticeWorkspace() {
  const router = useRouter();
  const guideId = router.query.guideId || null;
  const { ready } = useRequireAuth();
  // Practice is retrieval, so its active time is logged with quizzes (the Progress charts' kinds).
  useSessionTracker('quiz', typeof guideId === 'string' ? guideId : null);
  const canvasRef = useRef(null);
  const boardRef = useRef(null);
  // The floating toolbar (new shell): one row under the board while it fits the board's width, and always on phones;
  // when it doesn't (a narrow pane or window), today's toolbar above the board. barNeed is the row's own width,
  // measured while it shows, so the choice can switch back once there is room again.
  const shellWide = useNewShell() === true;
  const phone = usePhoneShell() === true;
  const [fits, setFits] = useState(true);
  const floating = phone || (shellWide && fits);
  const stageRef = useRef(null);
  const barRef = useRef(null);
  const barNeed = useRef(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef(null);
  const popRef = useRef(null);
  const closeMore = useCallback(refocus => {
    setMoreOpen(false);
    if (refocus) moreRef.current?.focus({ preventScroll: true });
  }, []);
  const drawing = useRef(false);
  const drawings = useRef({});
  const drag = useRef(null);
  const fileRef = useRef(null);
  const [guide, setGuide] = useState(null);
  const [upload, setUpload] = useState(null);
  const [problems, setProblems] = useState([]);
  const [practiceInfo, setPracticeInfo] = useState(null);
  const [problemIndex, setProblemIndex] = useState(0);
  const [tool, setTool] = useState('pen');
  const [tokens, setTokens] = useState({});
  const [answers, setAnswers] = useState({});
  const [revealed, setRevealed] = useState({});
  const [evaluations, setEvaluations] = useState({});
  // The supportive reply to an answer that was a crisis message (not saved with the progress; not a grade). While it
  // shows, the problem's earlier grade and its answer are hidden and can't be reported.
  const [support, setSupport] = useState({});
  // What to say about an answer nobody graded (a limit, an error, no connection), with the 988 line when the crisis screen
  // could not be reached either. Not a grade: never saved, reported or counted, and an earlier real grade stays as it was.
  const [ungraded, setUngraded] = useState({});
  // The same line for an answer to another problem, shown on the one the student had moved to.
  const [late, setLate] = useState({});
  // The answer each grade was given for: Report sends that, never what has been typed in the box since.
  const gradedAnswers = useRef({});
  const [grading, setGrading] = useState(false);
  const [shownBlocks, setShownBlocks] = useState({});
  const [reported, setReported] = useState({});
  const [tidying, setTidying] = useState(false);
  const restoring = useRef(false);
  const [loading, setLoading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState('');
  // Drawing: every stroke (mouse, touch or hand) is kept per problem so Undo goes stroke by stroke.
  // Per-frame data lives in refs; only the toolbar uses state.
  const strokes = useRef([]);
  const live = useRef(null);
  const baseImage = useRef(null);
  const baseInk = useRef(null); // phones: how far down the saved drawing has ink, 0 to 1
  const [penColor, setPenColor] = useState('--draw-ink');
  const [penSize, setPenSize] = useState(4);
  const pen = useRef({ color: penColor, size: penSize });
  pen.current = { color: penColor, size: penSize };
  const [canUndo, setCanUndo] = useState(false);
  const [handOn, setHandOn] = useState(false);
  const [handReady, setHandReady] = useState(false);
  const [showCamera, setShowCamera] = useState(true);
  const [handError, setHandError] = useState('');
  const hasMaterial = Boolean(guide || upload);

  useEffect(() => {
    if (!ready || !router.isReady || guideId) return;
    const handed = takeUpload();
    if (handed) setUpload(handed);
    else router.replace('/library?for=practice');
  }, [ready, router.isReady, guideId]);

  useEffect(() => {
    if (!ready || !guideId) return;
    apiFetch('/guides/' + guideId).then(data => {
      if (data?.guide) { setGuide(data.guide); noteGuide(data.guide); }
      else setError(apiErrorMessage(data?.detail, 'This study guide could not be loaded.'));
    });
  }, [ready, guideId]);

  useEffect(() => {
    if (!ready || !guideId) return;
    apiFetch('/practice/' + guideId + '/state').then(data => {
      const saved = data?.practice;
      if (!Array.isArray(saved?.problems) || saved.problems.length !== 10) return;
      const progress = saved.progress || {};
      // Each visit starts fresh: only problems already answered right keep their work.
      // Unsolved problems open blank, without the last answer or its "Not quite" result.
      const solved = Object.keys(progress.evaluations || {}).filter(index => progress.evaluations[index]?.status === 'correct');
      const keep = (map = {}) => Object.fromEntries(Object.entries(map).filter(([index]) => solved.includes(index)));
      const firstOpen = saved.problems.findIndex((_, index) => !solved.includes(String(index)));
      restoring.current = true;
      setProblems(saved.problems);
      setPracticeInfo({ subjectArea: saved.subject_area, domain: saved.domain, truthNote: saved.truth_note });
      setProblemIndex(firstOpen === -1 ? 0 : firstOpen);
      setAnswers(savedAnswers(keep(progress.answers), keep(progress.workText)));
      setEvaluations(keep(progress.evaluations));
      setRevealed(keep(progress.revealed));
      setTokens(keep(progress.tokens));
      setReported(progress.reported || {});
      try { drawings.current = keep(JSON.parse(localStorage.getItem(drawingsKey(guideId)) || '{}')); } catch { drawings.current = {}; }
    });
  }, [ready, guideId]);

  // Save progress for guide-based sets (uploads are temporary) a moment after each change.
  const pendingSave = useRef(null);
  const sendSave = ({ guideId: id, progress }) => apiFetch('/practice/' + id + '/state', { method: 'PUT', body: JSON.stringify({ progress }) });
  const saveable = !upload && Boolean(guideId) && problems.length === 10;
  const progressNow = { problemIndex, answers, evaluations, revealed, tokens, reported };
  useEffect(() => {
    if (!saveable) return;
    if (restoring.current) {
      restoring.current = false;
      return;
    }
    const save = { guideId, progress: progressNow };
    pendingSave.current = save;
    const timer = window.setTimeout(() => {
      pendingSave.current = null;
      sendSave(save);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [problemIndex, answers, evaluations, revealed, tokens, reported, problems, upload, guideId]);
  // Leaving the page sends a change still waiting for its moment.
  useEffect(() => () => {
    if (pendingSave.current) sendSave(pendingSave.current);
    pendingSave.current = null;
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    const board = boardRef.current;
    if (!canvas || !board) return;
    // Each problem opens with its saved drawing as the base and an empty stroke list.
    strokes.current = [];
    live.current = null;
    baseImage.current = null;
    setCanUndo(false);
    const snapshot = drawings.current[problemIndex] || '';
    if (snapshot) {
      const image = new Image();
      image.onload = () => { if (drawings.current[problemIndex]) { baseImage.current = image; baseInk.current = phone ? inkBottom(image) : null; redraw(); } }; // not one that Tidy has read since
      image.src = snapshot;
    }
    const resize = () => {
      const rect = board.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(rect.width * ratio));
      canvas.height = Math.max(1, Math.round(rect.height * ratio));
      canvas.style.width = rect.width + 'px';
      canvas.style.height = rect.height + 'px';
      canvas.getContext('2d').setTransform(ratio, 0, 0, ratio, 0, 0);
      redraw();
    };
    // Follow the board itself (not just the window): it grows when the problem text loads.
    const observer = new ResizeObserver(resize);
    observer.observe(board);
    return () => observer.disconnect();
    // hasMaterial: the board only exists once the guide or upload has loaded.
  }, [problemIndex, problems.length, hasMaterial]);

  // Floating or not: compare the row (and Tidy) with the room the board leaves, on every resize.
  useLayoutEffect(() => {
    if (!shellWide) return undefined;
    const host = boardRef.current;
    if (!host) return undefined;
    const measure = () => {
      const room = host.clientWidth - 24;
      const bar = barRef.current;
      if (bar) {
        const tidy = bar.parentElement.querySelector('.practice-tidy');
        barNeed.current = bar.scrollWidth + (tidy ? tidy.offsetWidth : 0) + 12;
      }
      if (barNeed.current) setFits(barNeed.current <= room);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [shellWide, floating, hasMaterial]);
  // The popover closes on a click outside it and when the bar goes away.
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = event => {
      if (popRef.current?.contains(event.target) || moreRef.current?.contains(event.target)) return;
      closeMore(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [moreOpen, closeMore]);
  useEffect(() => { if (!floating) setMoreOpen(false); }, [floating]);
  // On a phone the board comes fully into view with the tray or for typing, so a new symbol or line shows.
  useEffect(() => { if (phone && (moreOpen || tool === 'type')) stageRef.current?.scrollIntoView({ block: 'nearest' }); }, [phone, moreOpen, tool]);

  const sourceTitle = upload?.title || guide?.title || 'Study material';
  const sourceText = readableText(upload?.content || guide?.study_guide || guide?.notes);
  const current = problems[problemIndex];
  // What is on screen now, for an answer from the server that comes back after the student has moved on.
  const showing = useRef({});
  showing.current = { problems, problemIndex };
  // Each answer is timed from when the problem shows (or from the last check of it).
  const answerClock = useRef(null);
  useEffect(() => { answerClock.current = answerTimer(() => performance.now(), document.hidden); }, [problemIndex, problems]);
  useEffect(() => {
    const onVisibility = () => answerClock.current?.visibility(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  const currentTokens = tokens[problemIndex] || [];
  // Ink on this problem's board.
  const drawn = Boolean(drawings.current[problemIndex]);
  // Tidy and progress saved with two boxes can fill the box past what the grader accepts.
  const tooLong = typedAnswer(answers, problemIndex).length > ANSWER_MAX;
  // Each question stays in view; each answer is hidden until it is clicked, and a second click hides it again.
  const sources = sourceItems(sourceText);
  const anyShown = Object.values(shownBlocks).some(Boolean);
  // Other material: every answer starts hidden again.
  useEffect(() => { setShownBlocks({}); }, [sourceText]);

  async function generateProblems() {
    if (!guide && !upload) return;
    setLoading(true);
    setError('');
    const data = await apiFetch('/practice', {
      method: 'POST',
      timeoutMs: 120000,
      body: JSON.stringify(upload
        ? { content: upload.content, title: upload.title }
        : { guide_id: guide.id }),
    });
    if (Array.isArray(data?.problems) && data.problems.length === 10) {
      setProblems(data.problems);
      setPracticeInfo({ subjectArea: data.subject_area, domain: data.domain, truthNote: data.truth_note });
      setProblemIndex(0);
      setAnswers({});
      setRevealed({});
      setEvaluations({});
      setSupport({});
      setUngraded({});
      setLate({});
      gradedAnswers.current = {};
      setTokens({});
      setReported({});
      drawings.current = {};
      try { localStorage.removeItem(drawingsKey(guideId)); } catch { /* storage blocked: nothing was saved */ }
      // An empty board, with nothing of the old set for Undo to bring back.
      live.current = null;
      strokes.current = [];
      baseImage.current = null;
      setCanUndo(false);
      redraw();
    } else {
      setError(apiErrorMessage(data?.detail, 'Cordia could not create the practice set.'));
    }
    setLoading(false);
  }

  async function useUploadedFile(file) {
    if (!file) return;
    setExtracting(true);
    setError('');
    try {
      setUpload(await readPracticeFile(file));
      setProblems([]);
      setPracticeInfo(null);
      setProblemIndex(0);
      drawings.current = {};
    } catch (uploadError) {
      setError(uploadError.message || 'This file could not be read.');
    } finally {
      setExtracting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function point(event) {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  const colorOf = token => cssVar(token, cssVar('--paper-ink', 'black'));

  // Strokes after the last "clear"; the saved base drawing counts only if nothing cleared it.
  function visibleStrokes() {
    const lastClear = strokes.current.map(item => item.tool).lastIndexOf('clear');
    return { showBase: lastClear === -1 && Boolean(baseImage.current), list: strokes.current.slice(lastClear + 1) };
  }

  function redraw() {
    const canvas = canvasRef.current;
    const board = boardRef.current;
    if (!canvas || !board) return;
    const rect = board.getBoundingClientRect();
    const context = canvas.getContext('2d');
    context.globalCompositeOperation = 'source-over';
    context.clearRect(0, 0, rect.width, rect.height);
    const { showBase, list } = visibleStrokes();
    if (showBase) {
      // On a phone, a drawing saved on a board of about this shape keeps its own, when only blank paper runs past
      // this one. One from a wide screen fills the board, so going back there gives it its shape again.
      const image = baseImage.current;
      const tall = image.naturalHeight * rect.width / image.naturalWidth;
      context.drawImage(image, 0, 0, rect.width, baseInk.current !== null && tall > rect.height * 0.8 && tall * baseInk.current <= rect.height ? tall : rect.height);
    }
    [...list, ...(live.current ? [live.current] : [])].forEach(item => drawStroke(context, item, colorOf(item.color)));
  }

  function saveDrawings() {
    try { if (!studentSet('local', drawingsKey(guideId), JSON.stringify(drawings.current))) throw new Error('not saved'); } catch { /* storage blocked or full: drawings stay for this visit */ }
  }

  function saveSnapshot() {
    const { showBase, list } = visibleStrokes();
    if (canvasRef.current && (showBase || list.length)) drawings.current[problemIndex] = canvasRef.current.toDataURL();
    else delete drawings.current[problemIndex];
    saveDrawings();
  }

  // One stroke API for mouse, touch and hand: start, move, end.
  function startStroke(kind, p) {
    if (!canvasRef.current || live.current) return;
    walkthroughEvent('practice-drew');
    const stroke = { tool: kind, color: pen.current.color, size: pen.current.size, points: [p] };
    live.current = stroke;
    drawLatestSegment(canvasRef.current.getContext('2d'), stroke, colorOf(stroke.color));
  }

  function extendStroke(p) {
    const stroke = live.current;
    if (!stroke || !canvasRef.current || !farEnough(stroke.points[stroke.points.length - 1], p)) return;
    stroke.points.push(p);
    drawLatestSegment(canvasRef.current.getContext('2d'), stroke, colorOf(stroke.color));
  }

  function endStroke() {
    const stroke = live.current;
    if (!stroke) return;
    live.current = null;
    if (canvasRef.current) finishStroke(canvasRef.current.getContext('2d'), stroke, colorOf(stroke.color));
    strokes.current.push(stroke);
    setCanUndo(true);
    saveSnapshot();
  }

  // Clearing is a step too, so Undo brings the drawing back, and with it whatever else was cleared (typed: clearWork).
  function clearDrawing(typed = null) {
    endStroke();
    if (!typed && !visibleStrokes().showBase && !visibleStrokes().list.length) return;
    strokes.current.push({ tool: 'clear', typed });
    redraw();
    setCanUndo(true);
    saveSnapshot();
  }

  function undo() {
    if (live.current || !strokes.current.length) return;
    const { typed } = strokes.current.pop();
    if (typed) { // what was written since stays, after it
      setAnswers(all => ({ ...all, [problemIndex]: [typed.answer, all[problemIndex]].filter(Boolean).join('\n') }));
      setTokens(all => ({ ...all, [problemIndex]: [...typed.tokens, ...(all[problemIndex] || [])] }));
    }
    redraw();
    setCanUndo(strokes.current.length > 0);
    saveSnapshot();
  }

  function savePng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const flat = document.createElement('canvas');
    flat.width = canvas.width;
    flat.height = canvas.height;
    const context = flat.getContext('2d');
    context.fillStyle = cssVar('--draw-paper', 'white');
    context.fillRect(0, 0, flat.width, flat.height);
    context.drawImage(canvas, 0, 0);
    flat.toBlob(blob => {
      if (!blob) return;
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `practice-${problemIndex + 1}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    }, 'image/png');
  }

  function toggleHand() {
    if (handOn) { setHandOn(false); setHandReady(false); return; }
    setHandError('');
    setHandReady(false);
    setHandOn(true);
    if (tool === 'type') setTool('pen');
  }

  function beginDraw(event) {
    if (tool !== 'pen' && tool !== 'eraser') return;
    if (live.current) return;
    if (phone && moreOpen) return; // this tap closes the tray
    drawing.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    startStroke(tool === 'eraser' ? 'eraser' : 'pen', point(event));
  }

  function moveDraw(event) {
    if (!drawing.current) return;
    // Coalesced events keep fast strokes smooth on high-rate pens and mice.
    const events = event.nativeEvent.getCoalescedEvents?.() || [];
    (events.length ? events : [event]).forEach(item => extendStroke(point(item)));
  }

  function endDraw() {
    if (!drawing.current) return;
    drawing.current = false;
    endStroke();
  }

  function changeProblem(nextIndex) {
    // Finish a stroke still in the air; an untouched board saves nothing, so it never counts as handwriting.
    endStroke();
    if (strokes.current.length) saveSnapshot();
    setProblemIndex(Math.max(0, Math.min(problems.length - 1, nextIndex)));
  }

  function addSymbol(symbol, kind = 'symbol') {
    const count = currentTokens.length;
    // On a phone the open tray covers the board's lower part, so tiles line up along its top.
    const perRow = Math.max(1, Math.floor(((canvasRef.current?.clientWidth || 300) - 16) / 46));
    const place = phone ? { x: 16 + (count % perRow) * 46, y: 8 + Math.floor(count / perRow) * 46 } : { x: 48 + count * 12, y: 54 + count * 10 };
    const next = { id: Date.now() + Math.random(), kind, value: symbol, ...place };
    setTokens(all => ({ ...all, [problemIndex]: [...(all[problemIndex] || []), next] }));
  }

  function updateToken(token, value) {
    setTokens(all => ({ ...all, [problemIndex]: (all[problemIndex] || []).map(item => item.id === token.id ? { ...item, value } : item) }));
  }

  function removeToken(token) {
    setTokens(all => ({ ...all, [problemIndex]: (all[problemIndex] || []).filter(item => item.id !== token.id) }));
  }

  // Turn the handwriting on this problem's canvas into typed text (vision model).
  async function tidyHandwriting() {
    const canvas = canvasRef.current;
    if (!canvas || !drawings.current[problemIndex]) return;
    const index = problemIndex;
    endStroke();
    // What the picture holds. Lines drawn from here on are not in it, and stay.
    const lines = strokes.current;
    const read = new Set(lines);
    const drawing = drawings.current[index];
    setTidying(true);
    setError('');
    const flat = document.createElement('canvas');
    flat.width = canvas.width;
    flat.height = canvas.height;
    const context = flat.getContext('2d');
    context.fillStyle = cssVar('--draw-paper', 'white');
    context.fillRect(0, 0, flat.width, flat.height);
    context.drawImage(canvas, 0, 0);
    const data = await apiFetch('/practice/recognize', {
      method: 'POST',
      timeoutMs: 60000,
      body: JSON.stringify({ image: flat.toDataURL('image/png') }),
    });
    setTidying(false);
    if (showing.current.problems !== problems) return; // a new set came meanwhile
    if (typeof data?.text !== 'string') {
      setError(apiErrorMessage(data?.detail, 'Cordia could not read this drawing.'));
      return;
    }
    if (!data.text) return;
    setAnswers(all => ({ ...all, [index]: [all[index], data.text].filter(Boolean).join('\n') }));
    if (strokes.current !== lines) { // they have left the problem since: the board on screen is left alone
      if (drawings.current[index] !== drawing) return; // with lines added before they left: the drawing stays whole
      delete drawings.current[index];
      saveDrawings();
      if (showing.current.problemIndex === index) { baseImage.current = null; redraw(); } // and are back on it
      return;
    }
    strokes.current = lines.filter(line => !read.has(line));
    baseImage.current = null;
    setCanUndo(strokes.current.length > 0);
    redraw();
    saveSnapshot();
    if (!strokes.current.length && !live.current) setTool('type');
  }

  function beginTokenDrag(event, token) {
    if (event.target.tagName === 'INPUT') return;
    const rect = boardRef.current.getBoundingClientRect();
    drag.current = { id: token.id, offsetX: event.clientX - rect.left - token.x, offsetY: event.clientY - rect.top - token.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveToken(event, token) {
    if (drag.current?.id !== token.id) return;
    const rect = boardRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width - 48, event.clientX - rect.left - drag.current.offsetX));
    const y = Math.max(0, Math.min(rect.height - 40, event.clientY - rect.top - drag.current.offsetY));
    setTokens(all => ({
      ...all,
      [problemIndex]: (all[problemIndex] || []).map(item => item.id === token.id ? { ...item, x, y } : item),
    }));
  }

  function clearWork() {
    const answer = answers[problemIndex] || '';
    clearDrawing(answer || currentTokens.length ? { answer, tokens: currentTokens } : null);
    setAnswers(all => ({ ...all, [problemIndex]: '' }));
    setTokens(all => ({ ...all, [problemIndex]: [] }));
  }

  // A grade that has just come in shows above the guide's bar on a phone. One saved earlier leaves the page where it is.
  const gradeRef = useRef(null);
  const justGraded = useRef(null); // the problem it is for: the student may have moved on
  useEffect(() => { if (justGraded.current === problemIndex) clearOfBar(gradeRef.current); justGraded.current = null; }, [evaluations]);

  async function checkAnswer(event) {
    event.preventDefault();
    const studentAnswer = typedAnswer(answers, problemIndex);
    if (!current || !studentAnswer) return;
    const index = problemIndex;
    const timing = answerClock.current?.done() || null;
    answerClock.current = answerTimer(() => performance.now(), document.hidden);
    setGrading(true);
    setSupport(all => ({ ...all, [index]: '' }));
    setUngraded(all => ({ ...all, [index]: '' }));
    setLate(all => ({ ...all, [index]: '' }));
    const data = await apiFetch('/practice/grade', {
      method: 'POST',
      body: JSON.stringify(gradeRequest(current, studentAnswer)),
    });
    const { reply, failed } = await screenMarked(apiFetch, data, [studentAnswer]);
    setGrading(false);
    if (reply) {
      // The Tutor's supportive reply, as a normal message: no grade, no "Not quite", nothing logged as an answer.
      setSupport(all => ({ ...all, [index]: reply }));
      return;
    }
    const renewed = showing.current.problems !== problems; // a new set came meanwhile: this grade is not for it
    if (typeof data?.correct !== 'boolean') {
      const line = crisisLineIf(failed, apiErrorMessage(data?.detail, 'Cordia could not check this answer. Please try again.'));
      if (!renewed) setUngraded(all => ({ ...all, [index]: line }));
      // The 988 line also goes where the student is looking now: another problem, or a new set.
      const place = showing.current.problemIndex;
      if (failed && (renewed || place !== index)) setLate(all => ({ ...all, [place]: line }));
      return;
    }
    if (guideId && !upload) logAnswer({ guideId, question: current.prompt, mode: 'practice', type: 'practice', credit: data.correct ? 1 : 0, timing, answerChars: studentAnswer.length });
    if (renewed) return;
    gradedAnswers.current[index] = studentAnswer;
    justGraded.current = index;
    setEvaluations(all => ({ ...all, [index]: { status: data.correct ? 'correct' : 'retry', message: data.explanation } }));
    setRevealed(all => ({ ...all, [index]: true }));
    // The Tutor posts its reply to a missed answer; open it so the student sees it.
    if (!data.correct) window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId, refresh: true } }));
  }

  async function reportGrade() {
    const evaluation = evaluations[problemIndex];
    if (!current || !evaluation || reported[problemIndex] || ungraded[problemIndex] || support[problemIndex]) return;
    const index = problemIndex;
    // The answer that was graded. A grade restored from saved progress has none here, so the box is screened first
    // (POST /tutor/crisis-screen): a report never carries a crisis message.
    let studentAnswer = gradedAnswers.current[index];
    if (studentAnswer === undefined) {
      studentAnswer = String(answers[index] || '');
      const reply = studentAnswer.trim() ? await screenTyped(apiFetch, studentAnswer) : '';
      if (reply) { setSupport(all => ({ ...all, [index]: reply })); return; }
    }
    const message = [
      'Practice grading reported as incorrect.',
      `Task: ${current.prompt}`,
      `Student answer: ${studentAnswer}`,
      `Reference answer: ${current.answer}`,
      `Cordia said: ${evaluation.status === 'correct' ? 'Right' : 'Not quite'}${evaluation.message ? ` — ${evaluation.message}` : ''}`,
    ].join('\n').slice(0, 2000);
    const data = await apiFetch('/feedback', {
      method: 'POST',
      body: JSON.stringify({
        message,
        category: 'incorrect_content',
        page_path: '/practice/' + guideId,
        app_version: process.env.NEXT_PUBLIC_APP_VERSION || null,
        context: { guide_id: guideId, question_id: `practice-${index + 1}` },
        client_request_id: crypto.randomUUID(),
      }),
    });
    if (data?.submitted) setReported(all => ({ ...all, [index]: true }));
    else setError(apiErrorMessage(data?.detail, 'Your report could not be sent. Please try again.'));
  }

  if (guideId && !guide && !error) {
    return <LoadingArea label="Loading practice" />;
  }

  const ICON = { size: 20, strokeWidth: 1.75, 'aria-hidden': true };

  // The toolbar's parts, shared by today's toolbar and the floating one (same order as before for the keyboard).
  const symbolButtons = (
    <div className="practice-symbols">
      {SYMBOLS.map((symbol, index) => <button type="button" className="c-icon-btn" key={symbol} onClick={() => addSymbol(symbol)} aria-label={`Add ${symbol}`} data-agent-target={'practice.symbol:' + index}>{symbol}</button>)}
      <button type="button" className="c-icon-btn" onClick={() => addSymbol('', 'exp')} aria-label="Add exponent" data-agent-target="practice.symbol:exp">xⁿ</button>
      <button type="button" className="c-icon-btn" onClick={() => addSymbol('', 'text')} aria-label="Add text tile" data-agent-target="practice.symbol:text">Aa</button>
    </div>
  );
  const tidyButton = <button type="button" className="c-btn c-btn--quiet practice-tidy" onClick={tidyHandwriting} disabled={tidying || !current} data-agent-target="practice.tidy"><Wand2 {...ICON} />{tidying ? 'Reading…' : 'Tidy'}</button>;
  const clearButton = <button type="button" className="c-icon-btn" onClick={clearWork} aria-label="Clear work" data-agent-target="practice.clear"><Trash2 {...ICON} /></button>;
  const undoButton = <button type="button" className="c-icon-btn" onClick={undo} disabled={!canUndo} aria-label="Undo" data-agent-target="practice.undo"><Undo2 {...ICON} /></button>;
  // Today's drawbar: webcam, pen colour, size, undo and save. Floating, undo sits on the bar itself.
  const drawExtras = (
    <>
      {WEBCAM_DRAWING && (
      <button type="button" className={'c-btn c-btn--sm practice-webcam ' + (handOn ? 'c-btn--primary' : 'c-btn--secondary')} aria-pressed={handOn} onClick={toggleHand}>
        <Hand {...ICON} />{handOn ? 'Stop webcam drawing' : 'Draw with webcam'}
      </button>
      )}
      {handOn && (
        <button type="button" className="c-icon-btn" aria-pressed={showCamera} onClick={() => setShowCamera(value => !value)} aria-label={showCamera ? 'Hide camera preview' : 'Show camera preview'}>
          {showCamera ? <Video {...ICON} /> : <VideoOff {...ICON} />}
        </button>
      )}
      <div className="practice-swatches" role="group" aria-label="Pen colour">
        {PEN_COLORS.map(color => (
          <button key={color.token} type="button" className={'practice-swatch' + (penColor === color.token ? ' is-active' : '')} style={{ '--swatch': `var(${color.token})` }} aria-pressed={penColor === color.token} aria-label={color.label} title={color.label} onClick={() => setPenColor(color.token)} data-agent-target={'practice.colour:' + color.token.replace(/^--/, '')} />
        ))}
      </div>
      <label className="practice-size">
        <span className="c-meta">Size</span>
        <input type="range" min="1" max="24" step="1" value={penSize} onChange={event => setPenSize(Number(event.target.value))} aria-label="Brush size" data-agent-target="practice.size" />
      </label>
      {!floating && undoButton}
      <button type="button" className="c-icon-btn" onClick={savePng} aria-label="Save drawing as PNG" data-agent-target="practice.save"><Download {...ICON} /></button>
      {handOn && <span className="c-meta" role="status">{handReady ? 'Pinch to draw' : 'Starting camera…'}</span>}
    </>
  );

  // Guides are picked in Library › Practice; this page only opens with material.
  if (!guideId && !upload) return <LoadingArea label="Opening Practice" />;

  return (
    <div className="practice-page">
      <header className={'c-page-head practice-head' + (problems.length ? ' has-set' : '')}>
        <div className="c-row practice-title-row">
          <button type="button" className="c-icon-btn" onClick={() => goBack(router, guideId ? '/guide/' + guideId : '/library?for=practice')} aria-label="Back" data-agent-target="practice.back"><ArrowLeft {...ICON} /></button>
          <h1 className="c-title">Practice</h1>
          <span className="c-section-title c-truncate practice-source-name">{sourceTitle}</span>
        </div>
        <div className="c-row">
          <input ref={fileRef} type="file" hidden accept={UPLOAD_ACCEPT} onChange={event => useUploadedFile(event.target.files?.[0])} />
          <button type="button" className="c-btn c-btn--quiet" onClick={() => fileRef.current?.click()} disabled={extracting} data-agent-target="practice.upload"><Upload {...ICON} />{extracting ? 'Reading…' : <span className="practice-head-label">Upload</span>}</button>
          <button type="button" className={'c-btn ' + (problems.length ? 'c-btn--secondary' : 'c-btn--primary')} onClick={generateProblems} disabled={loading || !sourceText} data-agent-target="practice.generate">
            {problems.length ? <RefreshCw {...ICON} /> : <Sparkles {...ICON} />}
            {loading ? 'Creating…' : <span className="practice-head-label">{problems.length ? 'Regenerate' : 'Generate'}</span>}
          </button>
        </div>
      </header>

      {error && <div className="retain-action-error" role="alert">{error}</div>}

      <section className="practice-layout">
        <article className="c-card practice-problem-panel">
          <div className="practice-problem-heading">
            <div>
              <div className="c-row">
                <span className="c-meta">{problems.length ? problemIndex + 1 : 0} / {problems.length || 10}</span>
                {current?.practice_type && <span className="c-meta practice-kind">{current.practice_type.replace('_', ' ')}</span>}
              </div>
              <h2 className="practice-prompt">{current?.prompt || (loading ? 'Creating…' : 'Generate')}</h2>
              {current?.starter_code && <pre className="practice-code"><code>{current.starter_code}</code></pre>}
              {current?.test_cases?.length > 0 && (
                <div className="practice-tests">
                  <strong>Tests</strong>
                  <ul>{current.test_cases.map((test, index) => <li key={index}><code>{test}</code></li>)}</ul>
                </div>
              )}
            </div>
            {problems.length > 0 && (
              <div className="c-row">
                <button type="button" className="c-icon-btn" onClick={() => changeProblem(problemIndex - 1)} disabled={problemIndex === 0} aria-label="Previous problem" data-agent-target="practice.prev"><ChevronLeft {...ICON} /></button>
                <button type="button" className="c-icon-btn" onClick={() => changeProblem(problemIndex + 1)} disabled={problemIndex === problems.length - 1} aria-label="Next problem" data-agent-target="practice.next"><ChevronRight {...ICON} /></button>
              </div>
            )}
          </div>

          {/* The board and its tools. In the new shell, wide enough, the tools float in one glass row under the
              board's drawing area, with Tidy at the right and the rest of the tools (symbols, colours, size, save)
              in a popover (DESIGN-SPEC 4.3); otherwise, and with the shell off, today's toolbar sits above the board. */}
          <div ref={stageRef} className={'practice-stage' + (floating ? ' is-floating' : '')}>
          {!floating && (
          <>
          <div className="practice-toolbar" role="toolbar" aria-label="Workspace tools">
            <SegmentedControl kind="group" label="Tool">
              <button type="button" className={tool === 'pen' ? 'is-active' : ''} aria-pressed={tool === 'pen'} onClick={() => setTool('pen')} data-agent-target="practice.tool.draw"><PenLine {...ICON} /> Draw</button>
              <button type="button" className={tool === 'eraser' ? 'is-active' : ''} aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')} data-agent-target="practice.tool.erase"><Eraser {...ICON} /> Erase</button>
              <button type="button" className={tool === 'type' ? 'is-active' : ''} aria-pressed={tool === 'type'} onClick={() => setTool('type')} data-agent-target="practice.tool.type"><Type {...ICON} /> Type</button>
            </SegmentedControl>
            {symbolButtons}
            {tidyButton}
            {clearButton}
            <div className="practice-drawbar" role="group" aria-label="Drawing">
            {drawExtras}
            </div>
          </div>
          {handError && <div className="retain-action-error" role="alert">{handError}</div>}
          </>
          )}
          <div ref={boardRef} className="practice-board" data-tool={tool} data-spot="practice-canvas">
            <textarea
              id="practice-answer-input"
              maxLength={ANSWER_MAX}
              aria-label="Your answer"
              data-agent-target="practice.answer"
              value={answers[problemIndex] || ''}
              onChange={event => setAnswers(all => ({ ...all, [problemIndex]: event.target.value }))}
              onKeyDown={() => answerClock.current?.key()}
              onFocus={() => setTool('type')}
              placeholder={tool === 'type' ? current?.answer_format || 'Type your answer' : ''}
              readOnly={tool !== 'type'}
            />
            <canvas
              ref={canvasRef}
              aria-label="Drawing workspace"
              onPointerDown={beginDraw}
              onPointerMove={moveDraw}
              onPointerUp={endDraw}
              onPointerCancel={endDraw}
            />
            {handOn && (
              <AirDraw
                boardRef={boardRef}
                pen={pen}
                stroke={{ start: startStroke, move: extendStroke, end: endStroke, clear: () => clearDrawing() }}
                showPreview={showCamera}
                onStarted={() => setHandReady(true)}
                onError={message => { setHandError(message); setHandOn(false); setHandReady(false); }}
              />
            )}
            {currentTokens.map(token => (
              <div
                key={token.id}
                className={`practice-token practice-token-${token.kind || 'symbol'}`}
                style={{ left: token.x, top: phone ? `min(${token.y}px, calc(100% - 44px))` : token.y }}
                onPointerDown={event => beginTokenDrag(event, token)}
                onPointerMove={event => moveToken(event, token)}
                onPointerUp={() => { drag.current = null; }}
                onDoubleClick={() => removeToken(token)}
              >
                {token.kind === 'exp' || token.kind === 'text' ? (
                  <input
                    value={token.value}
                    onChange={event => updateToken(token, event.target.value)}
                    placeholder={token.kind === 'exp' ? 'n' : 'type'}
                    size={Math.max(1, token.value.length || 1)}
                    aria-label={token.kind === 'exp' ? 'Exponent' : 'Text tile'}
                    autoFocus
                  />
                ) : token.value}
              </div>
            ))}
          </div>
          {floating && (
              <div className="practice-toolbar is-floating" role="toolbar" aria-label="Workspace tools">
              <div ref={barRef} className="practice-tools">
                <SegmentedControl kind="group" label="Tool">
                  <button type="button" className={tool === 'pen' ? 'is-active' : ''} aria-pressed={tool === 'pen'} onClick={() => setTool('pen')} aria-label="Draw" title="Draw" data-agent-target="practice.tool.draw"><PenLine {...ICON} /></button>
                  <button type="button" className={tool === 'eraser' ? 'is-active' : ''} aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')} aria-label="Erase" title="Erase" data-agent-target="practice.tool.erase"><Eraser {...ICON} /></button>
                  <button type="button" className={tool === 'type' ? 'is-active' : ''} aria-pressed={tool === 'type'} onClick={() => setTool('type')} aria-label="Type" title="Type" data-agent-target="practice.tool.type"><Type {...ICON} /></button>
                </SegmentedControl>
                {undoButton}
                {clearButton}
                <span className="practice-more-wrap">
                  <button ref={moreRef} type="button" className="c-icon-btn practice-more" aria-label="More board tools" title="Symbols, colours and size" aria-haspopup="true" aria-expanded={moreOpen} aria-controls="practice-more-pop"
                    onClick={() => setMoreOpen(open => !open)} onKeyDown={event => { if (event.key === 'Escape' && moreOpen) { event.stopPropagation(); closeMore(true); } }} data-agent-target="practice.more"><SlidersHorizontal {...ICON} /></button>
                  {moreOpen && (
                    <div ref={popRef} id="practice-more-pop" className="practice-more-pop" role="group" aria-label="More board tools"
                      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closeMore(true); } }}>
                      {symbolButtons}
                      {drawExtras}
                    </div>
                  )}
                </span>
              </div>
              {tidyButton}
            </div>
          )}
          </div>
          {floating && handError && <div className="retain-action-error" role="alert">{handError}</div>}

          <form className="practice-answer practice-answer-inline" onSubmit={checkAnswer}>
            <button type="submit" className="c-btn c-btn--primary" data-agent-target="practice.check" disabled={!current || grading || !typedAnswer(answers, problemIndex) || tooLong}>
              {grading ? 'Checking…' : 'Check answer'}
            </button>
            {/* Kept in the layout, so the first keystroke never moves what is below. */}
            {current && <p className="c-meta practice-answer-hint" style={{ visibility: typedAnswer(answers, problemIndex) && !tooLong ? 'hidden' : 'visible' }}>{tooLong ? `Shorten your answer to ${ANSWER_MAX.toLocaleString('en-US')} characters to check it` : drawn ? 'Tidy your handwriting to check it' : tool !== 'type' ? 'Choose Type to type your answer' : 'Type your answer on the board'}</p>}
            <CrisisReply text={support[problemIndex]} />
            {ungraded[problemIndex] && !support[problemIndex] && <p ref={showLine} className="practice-evaluation ungraded" role="alert">{ungraded[problemIndex]}</p>}
            {late[problemIndex] && !support[problemIndex] && late[problemIndex] !== ungraded[problemIndex] && <p key={`late-${problemIndex}`} ref={showLine} className="practice-evaluation ungraded" role="alert">{late[problemIndex]}</p>}
            {evaluations[problemIndex] && !support[problemIndex] && !ungraded[problemIndex] && (
              <div ref={gradeRef} className={`practice-evaluation ${evaluations[problemIndex].status}`} role="status">
                <strong>{evaluations[problemIndex].status === 'correct' ? 'Right' : 'Not quite'}</strong>
                {evaluations[problemIndex].status === 'correct' && evaluations[problemIndex].message && <span>{evaluations[problemIndex].message}</span>}
                {evaluations[problemIndex].status !== 'correct' && (
                  <button type="button" className="c-btn c-btn--quiet" onClick={() => window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId, refresh: true } }))} data-agent-target="practice.ask"><MessageCircle {...ICON} />Ask</button>
                )}
                <button type="button" className="c-btn c-btn--quiet practice-report" data-agent-target="practice.report" onClick={reportGrade} disabled={reported[problemIndex]}>
                  <Flag {...ICON} />{reported[problemIndex] ? 'Reported' : 'Report'}
                </button>
              </div>
            )}
            {revealed[problemIndex] && !support[problemIndex] && (
              <div className="practice-solution">
                <strong>Answer</strong>
                <p>{current.answer}</p>
                {current.worked_solution && <p className="practice-worked"><strong>Why</strong> {current.worked_solution}</p>}
              </div>
            )}
          </form>
        </article>

        <aside className="c-card practice-source-panel" aria-label="Source material">
          <header className="c-row">
            <h2 className="c-section-title">Source</h2>
            <span className="c-spacer" />
            {/* Kept in the row while nothing is shown, so the header never changes height. */}
            <button type="button" className="c-btn c-btn--quiet" data-agent-target="practice.reveal" onClick={() => setShownBlocks({})} disabled={!anyShown} aria-hidden={!anyShown || undefined} style={{ visibility: anyShown ? 'visible' : 'hidden' }}><EyeOff {...ICON} />Hide answers</button>
          </header>
          <div className="practice-source-copy">
            {sources.length ? sources.map((item, index) => (
              <div key={index} className="practice-source-item">
                {item.question && <p className="practice-source-question">{item.question}</p>}
                {item.answer && (
                  <button
                    type="button"
                    className={'practice-source-answer' + (shownBlocks[index] ? '' : ' is-blurred')}
                    onClick={() => setShownBlocks(all => ({ ...all, [index]: !all[index] }))}
                    title={shownBlocks[index] ? 'Click to hide' : 'Click to reveal'}
                  >
                    {shownBlocks[index] ? item.answer : <><span className="sr-only">{item.question ? 'Reveal the answer' : 'Reveal this part'}</span><span aria-hidden="true">{item.answer}</span></>}
                  </button>
                )}
              </div>
            )) : <p className="c-meta">0 sections</p>}
          </div>
        </aside>
      </section>
      <style jsx>{`
        .practice-page { display: grid; gap: 20px; }
        .practice-title-row { min-width: 0; flex: 1; }
        @media (max-width: 767px) {
          .practice-head { flex-wrap: wrap; }
          .practice-page { grid-template-columns: minmax(0, 1fr); }
          .practice-head { min-width: 0; max-width: 100%; }
          .practice-title-row { flex-basis: 100%; flex-wrap: wrap; min-width: 0; max-width: 100%; }
          /* Phones: the guide's name sits on one line under "Practice", not squeezed beside it. */
          .practice-source-name { flex: 1 1 100%; min-width: 0; max-width: 100%; white-space: nowrap !important; overflow: hidden; text-overflow: ellipsis; font-size: var(--fs-15) !important; color: var(--muted); }
        }
        .practice-source-name { font-family: var(--font-sans); min-width: 0; }
        .practice-prompt { margin: 8px 0 0; font:600 1.25rem/1.15 var(--font-sans); }
        .practice-kind { text-transform: capitalize; }
        .practice-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .practice-toolbar :global(.c-seg) button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
        /* Draw / Erase / Type shrink to the toolbar's width on a phone, so "Type" is never cut and the toolbar never scrolls sideways. */
        .practice-toolbar :global(.c-seg) { min-width: 0; max-width: 100%; }
        @media (max-width: 480px) {
          .practice-toolbar :global(.c-seg) button { flex: 1 1 auto; min-width: 0; padding: 0 8px; gap: 4px; }
        }
        /* The stage only groups the board and its tools; with the shell off it steps aside. */
        .practice-stage:not(.is-floating) { display: contents; }
        /* Phones in the new shell: Draw, Erase and Type are 44px tall (DESIGN-SPEC 4.7 tap targets), with 5px of room
           around them. With the shell off, phones keep today's toolbar. */
        @media (max-width: 767px) {
          :global(:root[data-shell='new']) .practice-toolbar :global(.c-seg) { padding: 5px; }
          :global(:root[data-shell='new']) .practice-toolbar :global(.c-seg) button { min-height: 44px; }
        }
        /* The toolbar's parts are shared JSX (symbolButtons, drawExtras), so their rules reach them by :global. */
        .practice-page :global(.practice-symbols) { display: flex; flex-wrap: wrap; gap: 2px; }
        .practice-page :global(.practice-symbols .c-icon-btn) { font:600 0.9375rem/1 var(--font-sans); }
        .practice-drawbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex-basis: 100%; }
        .practice-page :global(.practice-swatches) { display: flex; flex-wrap: wrap; gap: 4px; }
        /* The swatches' glass, the chosen ring and the size slider live in styles/system.css (DRAW-GLASS). */
        .practice-page :global(.practice-swatch) { width: 28px; height: 28px; padding: 0; border-radius: var(--r-pill); cursor: pointer; }
        .practice-page :global(.practice-size) { display: inline-flex; align-items: center; gap: 8px; }
        .practice-page :global(.practice-size input) { width: 112px; }
        .practice-evaluation { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .practice-answer-inline button[type='submit'] { justify-self: end; min-width: 160px; }
        .practice-answer-hint { justify-self: end; margin: 0; }
      `}</style>
    </div>
  );
}
