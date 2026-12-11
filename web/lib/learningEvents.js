import { useEffect, useRef } from 'react';
import { getToken, getUserId, tryRefreshToken } from './api';
import { readUserValue, writeUserValue } from './userStore';
import { onStudentReset, storeGet, studentSet } from './browserStore.mjs';
import { answerTimer, confidenceFor, createOwnedQueue, flushWithin, formatFor, itemFingerprint, optionCount, outcomeFor } from './learningEvents.mjs';

// Sends what students answer to POST /learning-events (see lib/learningEvents.mjs). Every call
// here is fire-and-forget: nothing on a study screen waits for it or shows its errors.

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
const SEND_DELAY_MS = 4000;
const SEND_TIMEOUT_MS = 10000;
const QUEUE_KEY = 'cordiaLearningQueue';
const VIEWS_KEY = 'cordiaLearningViews';
const VIEW_TTL_MS = 14 * 86400000;

// randomUUID needs a secure context; getRandomValues works everywhere else.
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// One id per page load, so a Learn sitting's decisions group together.
const SESSION_ID = typeof window === 'undefined' ? null : uuid();
let queue = null;
let timer = null;

async function send(body, keepalive = false) {
  const token = getToken();
  if (!token) return { status: 0 };
  // A send that hangs would hold the queue; give up and retry later instead.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(API + '/learning-events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
      keepalive,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  if (response.status === 401) {
    // An expired sign-in: refresh it and try again on the next send.
    tryRefreshToken().catch(() => {});
    return { status: 0 };
  }
  let data = null;
  try { data = await response.json(); } catch { /* no body */ }
  return { status: response.status, data };
}

// The queue belongs to the account signed in when it was made (createOwnedQueue): it sends and saves only while that
// account is signed in, under that account's key. Sign-out (a click) sends it first for 2 s at most
// (flushLearningEvents); any sign-out, an expired token, another tab's sign-out or an account change then drops it
// (onStudentReset), so nothing of A's is ever sent with B's token.
function getQueue() {
  if (typeof window === 'undefined') return null;
  const owner = getUserId() || '';
  if (queue && queue.owner !== owner) dropQueue();
  if (!queue && owner) {
    let keepalive = false;
    const key = `${QUEUE_KEY}:${owner}`;
    const made = createOwnedQueue({
      owner,
      currentUser: () => getUserId() || '',
      send: body => send(body, keepalive),
      load: () => { try { return JSON.parse(storeGet('local', key) || '[]'); } catch { return []; } },
      save: items => studentSet('local', key, JSON.stringify(items)),
      tzOffset: () => -new Date().getTimezoneOffset(),
    });
    const flushNow = () => { if (made.isDropped()) return; keepalive = true; made.flush().finally(() => { keepalive = false; }); };
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushNow(); });
    window.addEventListener('pagehide', flushNow);
    queue = made;
    if (queue.pending()) schedule();
  }
  return queue;
}

function dropQueue() {
  queue?.drop();
  queue = null;
  if (timer) { clearTimeout(timer); timer = null; }
}
if (typeof window !== 'undefined') onStudentReset(dropQueue);

// A click sign-out (lib/signOut.js): send what is queued with this account's token, 2 s at most, before the token goes.
export async function flushLearningEvents(ms = 2000) {
  const current = typeof window === 'undefined' ? null : getQueue();
  if (!current) return { sent: 0, left: 0 };
  if (timer) { clearTimeout(timer); timer = null; }
  return flushWithin(current, ms);
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const current = getQueue();
    if (!current) return;
    current.flush().finally(() => { if (current === queue && current.pending() && !current.isOff()) schedule(); });
  }, SEND_DELAY_MS);
}

function quietly(fn) {
  try { return fn(); } catch { return null; }
}

// Explain views a student opened for a question, waiting for its next answer: a view counts for
// the answer that follows it.
function takeView(item) {
  const views = readUserValue(VIEWS_KEY, {}) || {};
  const entry = views[item];
  if (!entry) return null;
  delete views[item];
  writeUserValue(VIEWS_KEY, views);
  return Date.now() - entry.at < VIEW_TTL_MS ? entry.view : null;
}

export function noteView(guideId, questionText, view) {
  quietly(() => {
    const print = itemFingerprint(questionText);
    if (!guideId || !print || !view) return;
    const views = readUserValue(VIEWS_KEY, {}) || {};
    views[`${guideId}:${print}`] = { view: String(view).slice(0, 40), at: Date.now() };
    const kept = Object.entries(views).sort((a, b) => b[1].at - a[1].at).slice(0, 100);
    writeUserValue(VIEWS_KEY, Object.fromEntries(kept));
  });
}

// One answer. type: the card type (mc, fill, written, self, matching, flashcard, practice).
// credit: 1, 0.5 or 0. timing: from useAnswerTiming().done(). nOptions: how many choices were
// shown (multiple choice and matching only).
// detail: the format ladder's owner-only study fields (LEARN_LADDER_V2), never shown to students:
// { first_try, gap, level_before, level_after, test_format, days_to_test, fallback, practice }.
export function logAnswer({ guideId, question, mode, type, credit, confidence = '', timing = null, answerChars = null, decisionId = null, nOptions = null, detail = null }) {
  quietly(() => {
    const format = formatFor(type);
    const print = itemFingerprint(question);
    if (!guideId || !format || !print) return;
    getQueue()?.event({
      guide_id: guideId,
      fingerprint: print,
      decision_id: decisionId,
      mode,
      format,
      outcome: outcomeFor(credit, format),
      confidence: confidenceFor(confidence),
      first_key_ms: timing?.first_key_ms ?? null,
      submit_ms: timing?.submit_ms ?? null,
      hidden_ms: timing?.hidden_ms || 0,
      answer_chars: Number.isFinite(answerChars) ? answerChars : null,
      n_options: optionCount(format, nOptions),
      view_shown: takeView(`${guideId}:${print}`),
      occurred_at: new Date().toISOString(),
      ...(detail ? { detail } : {}),
    });
    schedule();
  });
}

function device() {
  return quietly(() => (window.matchMedia('(pointer: coarse)').matches ? 'touch' : 'pointer')) || 'unknown';
}

// Learn's choice of format for one question, logged before the question shows.
// decision: from learnEngine.formatDecision. Returns the decision's id, for the answer to point at.
export function logFormatDecision({ guideId, question, decision, context = {} }) {
  return quietly(() => {
    const print = itemFingerprint(question);
    const chosen = formatFor(decision.chosen);
    if (!guideId || !print || !chosen) return null;
    const map = list => list.map(formatFor).filter(Boolean);
    const id = uuid();
    getQueue()?.decision({
      id,
      session_id: SESSION_ID,
      guide_id: guideId,
      fingerprint: print,
      decision_type: 'format',
      policy_version_id: 'format-rules-v0',
      source: decision.source,
      candidates: map(decision.candidates),
      mask_reasons: Object.fromEntries(Object.entries(decision.mask).map(([type, reason]) => [formatFor(type), reason])),
      eligible: map(decision.eligible),
      // From the policy that made the choice (rules: probability 1, no seed), never assumed here.
      probs: Object.fromEntries(Object.entries(decision.probs || { [decision.chosen]: 1 }).map(([type, p]) => [formatFor(type), p]).filter(([type]) => type)),
      chosen,
      propensity: decision.propensity ?? 1,
      seed: decision.seed ?? 0,
      context: { ...context, recall: decision.recall, local_hour: new Date().getHours(), device: device() },
    });
    schedule();
    return id;
  });
}

// Times one answer on a card, from when it shows: to the first keypress and to the answer, with
// the time the tab was hidden meanwhile. Call key() from the answer field's keydown and done()
// when the student answers.
export function useAnswerTiming() {
  const ref = useRef(null);
  if (ref.current === null && typeof window !== 'undefined') {
    ref.current = answerTimer(() => performance.now(), document.hidden);
  }
  useEffect(() => {
    const onVisibility = () => ref.current?.visibility(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  return {
    key: () => ref.current?.key(),
    done: () => ref.current?.done() || null,
  };
}
