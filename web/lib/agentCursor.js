import Router from 'next/router';
import { liveChatHref } from './chats';
import { useEffect, useSyncExternalStore } from 'react';
import { createExecutor, openOnFailure } from './cursorEngine.mjs';
import { crisisMark, mayLeave, onCrisisShown, screeningNow } from './crisisStay.mjs';
import { arrivalTargets, destinationFromReply, destinationLabel, resolvePath, alreadyThere, stopNote } from './agentPaths.mjs';
import { TIMING, aimPoint } from './cursorMotion.mjs';
import { reportCursorMiss } from './errorReport';
import { getPref, getProgress, loadProgress, markUsed, progressRead, setPref } from './progress';
import { getUserId } from './api';
import { deviceGet, deviceSet, onStudentReset } from './browserStore.mjs';
import { FIRST_RUN_FEATURE, firstRunDue as decideFirstRun, idHash } from './firstRun.mjs';
import { navLayout } from './navItems.mjs';
import { shellFlag } from './useNewShell';
import { openNewSheet } from './newSheet';

// Cordia's cursor in the browser (docs/redesign/AGENT-CURSOR.md): the settings, the run, the student's stop, the
// chat lines. components/AgentCursor.js (mounted once at the app root, so it survives route changes) draws it and
// registers its view here; lib/useTutorChat.js hands each open the Tutor already decided to walkTo().

// ---- Settings › Tutor › Cordia's cursor: saved on the account (progress prefs, Supabase user metadata "cordia"),
// beside the study settings; no migration. ----
export const CURSOR_DEFAULTS = { show: true, speed: 'normal', sound: true, captions: true };
export const CURSOR_SPEEDS = [
  { id: 'normal', label: 'Normal' },
  { id: 'fast', label: 'Fast' },
  { id: 'instant', label: 'Instant' },
];
export function cleanCursorSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    show: value.show !== false,
    speed: CURSOR_SPEEDS.some(item => item.id === value.speed) ? value.speed : 'normal',
    sound: value.sound !== false,
    captions: value.captions !== false,
  };
}
export function cursorSettings() {
  return cleanCursorSettings(getPref('cursor', null));
}
export function saveCursorSettings(next) {
  const clean = cleanCursorSettings({ ...cursorSettings(), ...next });
  setPref('cursor', clean);
  return clean;
}

// ?cursor=demo keeps demo mode for this tab's session (Jude's recordings; not linked anywhere).
const DEMO_KEY = 'cordiaCursorDemo';
export function readDemoFlag() {
  if (typeof window === 'undefined') return false;
  try {
    const asked = new URLSearchParams(window.location.search).get('cursor');
    if (asked === 'demo') deviceSet('session', DEMO_KEY, '1');
    if (asked === 'off') sessionStorage.removeItem(DEMO_KEY);
    return sessionStorage.getItem(DEMO_KEY) === '1';
  } catch { return false; }
}

const reducedMotion = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
const touchLayout = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 767px)').matches);

// ---- What the overlay shows (React reads it with useCursorState) ----
let snapshot = { running: false, turn: false, note: null, hosts: 0 };
const listeners = new Set();
function publish(change) {
  const noteChanged = 'note' in change && change.note !== snapshot.note;
  snapshot = { ...snapshot, ...change };
  listeners.forEach(listener => listener());
  if (noteChanged) recheckHostsSoon();
}
export function useCursorState() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => snapshot, () => snapshot);
}
// The line the chat shows under the reply (first run, or where a stopped run stopped).
// The student's turn (a point-only step): the top pill steps aside while the cursor waits on them.
export function setCursorTurn(on) { if (snapshot.turn !== on) publish({ turn: on }); }
export function clearCursorNote() { if (snapshot.note) publish({ note: null }); }
// A chat that can show the note under its reply (components/TutorMessages.js). It counts only while the student can
// see it (H1): not inside the closed phone Tutor (inert / aria-hidden) and on screen. With none seen (a class page, the
// Tutor closed), components/AgentCursor.js floats the same line. Rechecked when hosts come and go, when the note
// changes, and when the Tutor opens or closes (after its slide).
const noteHosts = new Set();
let hostTimers = [];
function recheckHosts() {
  if (typeof window === 'undefined') return;
  let shown = false;
  noteHosts.forEach(ref => { if (!shown && seen(ref.current?.parentElement)) shown = true; });
  if (snapshot.hosts !== (shown ? 1 : 0)) publish({ hosts: shown ? 1 : 0 });
}
function recheckHostsSoon() {
  hostTimers.forEach(clearTimeout);
  recheckHosts();
  hostTimers = [0, 60, 200, 450].map(wait => setTimeout(recheckHosts, wait));
}
if (typeof window !== 'undefined') {
  window.addEventListener('cordia:tutor-visibility', recheckHostsSoon);
  window.addEventListener('resize', recheckHostsSoon);
}
export function useCursorNoteHost(ref) {
  useEffect(() => {
    noteHosts.add(ref);
    recheckHostsSoon();
    return () => { noteHosts.delete(ref); recheckHostsSoon(); };
  }, [ref]);
}

// Whether Cordia's cursor is mid-walk (components/TutorDrawer.js: its click on Close Tutor is not the student closing it).
export function cursorRunning() { return Boolean(executor?.running); }

// ---- The engine and its view ----
let view = null;
let executor = null;
export function registerCursorView(next) {
  view = next;
  executor = next ? createExecutor(environment()) : null;
  return () => { if (view === next) { view = null; executor = null; } };
}

// The registered element for an id that is on screen now (lib/agentTargets.mjs ids only; never a selector of its own).
function findRegistered(id) {
  const value = String(id).replace(/["\\]/g, '\\$&');
  const found = [...document.querySelectorAll(`[data-agent-target="${value}"], [data-agent-wait="${value}"]`)].filter(element => {
    if (element.closest('[inert], [aria-hidden="true"]')) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  });
  const inView = found.find(element => { const rect = element.getBoundingClientRect(); return rect.bottom > 0 && rect.top < window.innerHeight; });
  return inView || found[0] || null;
}

function readState() {
  const sidebarClassIds = [...document.querySelectorAll('[data-agent-target^="sidebar.class:"]')].map(element => element.getAttribute('data-agent-target').slice('sidebar.class:'.length));
  const shell = document.documentElement.getAttribute('data-shell') === 'new' && Boolean(document.querySelector('[data-agent-target="sidebar.more"]'));
  return {
    pathname: Router.pathname, query: Router.query || {},
    layout: touchLayout() ? 'phone' : shell ? 'shell' : 'legacy',
    sidebarClassIds,
    // What a walk can press at once: the sidebar's own items, and More's while it is open. A phone's menu is closed, and
    // draws the same saved choice as tiles.
    sidebarItems: touchLayout() ? navLayout(getProgress().nav, { phone: true }).shown.map(item => item.key) : [...document.querySelectorAll('.c-side [data-nav-item], .c-shell-menu.is-open [data-agent-target^="sidebar."]')]
      .map(element => element.getAttribute('data-nav-item') || element.getAttribute('data-agent-target').slice('sidebar.'.length)),
    folded: document.documentElement.dataset.side === 'collapsed',
    // The Tutor drawer is open when its own registered Close shows (findRegistered skips an inert, hidden drawer).
    tutorOpen: Boolean(findRegistered('tutor.close')),
    // Phones with the new shell's switch on open their places from a menu; the others keep the tab bar. Shown counts
    // even while the full-screen Tutor covers it.
    phoneMenu: [...document.querySelectorAll('[data-agent-target="phone.menu"]')].some(element => element.getClientRects().length > 0),
    // The same switch gives a phone's guide and study screens the guide's tabs (components/GuideTabs.js).
    guideTabs: shellFlag(),
  };
}

// Focus as a pointer gives it, never with a keyboard ring (L4): focusVisible false, and for a browser that ignores
// that option, data-cursor-focus on the root (styles/cursor.css draws no ring) until the student's next key press.
let quietUntilKey = false;
export function focusQuietly(element) {
  if (!element) return;
  const root = document.documentElement;
  root.setAttribute('data-cursor-focus', '');
  if (!quietUntilKey) {
    quietUntilKey = true;
    const end = event => {
      if (!event.isTrusted) return;
      root.removeAttribute('data-cursor-focus');
      quietUntilKey = false;
      window.removeEventListener('keydown', end, true);
    };
    window.addEventListener('keydown', end, true);
  }
  try { element.focus({ preventScroll: true, focusVisible: false }); } catch { /* not focusable */ }
}

// The student's last input (L-a): a key, or a pointer or touch. A walk started from the keyboard ends with a visible
// focus, as their own Tab or Enter would give; one started by a pointer or touch ends with a pointer's focus (no ring).
// A phone's soft keyboard sends trusted keydowns too (its Return): a key counts as the keyboard only when the last
// pointer was not a touch (round 5, L-1), so a tap-and-Return on a phone ends with no ring.
// A touch laptop (round 6, L-3): after a tap, a key from a real keyboard counts again. A real key is one a device with
// a fine pointer (a trackpad or mouse, so not a phone) sends with a real key value (a soft keyboard's composing keys
// come as 'Unidentified' / 229); it also ends the touch, so the keys after it count too.
let lastInputKey = false;
let lastPointerType = '';
export const keyMeansKeyboard = (pointerType, event = {}, finePointer = false) => pointerType !== 'touch'
  || (finePointer && Boolean(event.key) && event.key !== 'Unidentified' && event.keyCode !== 229 && !event.isComposing);
const hasFinePointer = () => { try { return window.matchMedia('(any-pointer: fine)').matches; } catch { return false; } };
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', event => {
    if (!event.isTrusted) return;
    lastInputKey = keyMeansKeyboard(lastPointerType, event, hasFinePointer());
    if (lastInputKey) lastPointerType = '';
  }, true);
  window.addEventListener('pointerdown', event => { if (event.isTrusted) { lastInputKey = false; lastPointerType = event.pointerType || ''; } }, true);
}
function focusVisibly(element) {
  document.documentElement.removeAttribute('data-cursor-focus');
  try { element.focus({ preventScroll: true, focusVisible: true }); } catch { /* not focusable */ }
}

// ---- The first-run line (spec "The student stays in charge" 7): once per account, ever (lib/firstRun.mjs). ----
export const FIRST_RUN_LINE = "That's me. Press Esc anytime to stop me.";
const SEEN_KEY = 'cordiaCursorSeen';
function seenOnDevice(id) { try { return (JSON.parse(deviceGet('local', SEEN_KEY) || '[]') || []).includes(idHash(id)); } catch { return false; } }
function markSeenOnDevice(id) {
  try {
    const list = JSON.parse(deviceGet('local', SEEN_KEY) || '[]') || [];
    if (!list.includes(idHash(id))) deviceSet('local', SEEN_KEY, JSON.stringify([...list, idHash(id)].slice(-20)));
  } catch { /* storage blocked: the account flag still holds */ }
}
const firstRunDue = (stopped = () => false) => decideFirstRun({
  userId: getUserId, seenOnDevice, markSeenOnDevice, load: loadProgress, read: progressRead, stopped,
  used: () => getProgress().used, markUsed: () => markUsed(FIRST_RUN_FEATURE),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), now: () => Date.now(),
});

let missLog = [];
// Sign-out or another account: the cursor stops, its line and its misses go (lib/browserStore.mjs).
onStudentReset(() => { stopCursor('signed-out'); missLog = []; publish({ note: null, turn: false }); });
export function cursorMisses() { return missLog.slice(); }

function environment() {
  const waitFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return {
    win: window,
    find: findRegistered,
    rect: element => element.getBoundingClientRect(),
    // What is under the aim point: the element itself or something inside it, never a layer over it (M1). The
    // cursor's own layer takes no pointer events, so it is never the hit.
    hitTest: (element, point) => {
      const hit = document.elementFromPoint(point.x, point.y);
      return Boolean(hit) && (hit === element || element.contains(hit));
    },
    ready: element => pageReady(element.closest('a[href^="/"]')?.getAttribute('href')),
    viewport: () => ({ width: window.innerWidth, height: window.innerHeight }),
    // Inside the window, but scrolled out of its own list (a class far down the sidebar): its middle is outside an
    // ancestor that scrolls. Or under the phone's tab bar, which floats over the page's last rows.
    clipped: element => {
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (parent.scrollHeight <= parent.clientHeight && parent.scrollWidth <= parent.clientWidth) continue;
        const { overflowX, overflowY } = getComputedStyle(parent);
        if (!/auto|scroll/.test(overflowX + overflowY)) continue;
        const view = parent.getBoundingClientRect();
        if (y <= view.top || y >= view.bottom || x <= view.left || x >= view.right) return true;
      }
      const bar = document.elementFromPoint(x, y)?.closest('.c-tabbar, .guide-dock');
      return Boolean(bar) && !bar.contains(element);
    },
    async scrollIntoView(element) {
      // Smooth-scrolled into view, the pointer riding the scroll, then still for a few frames before the aim.
      let last = element.getBoundingClientRect().top;
      element.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
      let still = 0;
      const until = performance.now() + 1200;
      while (still < 3 && performance.now() < until) {
        await waitFrames();
        const top = element.getBoundingClientRect().top;
        view?.ride(top - last);
        still = Math.abs(top - last) < 0.5 ? still + 1 : 0;
        last = top;
      }
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    // Focus for the click (lib/cursorEngine.mjs): yes, unless the student holds a field and the target isn't one.
    focus: focusQuietly,
    mayFocus: element => {
      const field = node => Boolean(node && (node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)));
      return field(element) || !field(document.activeElement);
    },
    // Three frames in a row under 20ms (the new page has drawn), or 600ms at most, then an idle moment.
    settle: () => new Promise(resolve => {
      const end = performance.now() + 600;
      let last = performance.now();
      let calm = 0;
      const tick = now => {
        calm = now - last < 20 ? calm + 1 : 0;
        last = now;
        if (calm >= 3 || now > end) {
          // Then a moment the main thread is free (the reply's own render, a route's data), at most 300ms more.
          if (window.requestIdleCallback) window.requestIdleCallback(() => resolve(), { timeout: 300 }); else resolve();
        } else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }),
    now: () => performance.now(),
    start() {
      const box = findRegistered('composer.input');
      if (box) { const rect = box.getBoundingClientRect(); return { x: rect.left + Math.min(56, rect.width / 3), y: rect.top + Math.min(28, rect.height / 2) }; }
      return { x: window.innerWidth / 2, y: window.innerHeight - 96 };
    },
    page: () => Router.asPath?.split(/[?#]/)[0] || window.location.pathname,
    announce: text => view?.announce(text),
    sound: () => view?.sound(),
    logMiss(info) {
      missLog = [...missLog.slice(-49), { ...info, at: new Date().toISOString() }];
      // So the registry can be fixed: the miss, with its target id, page and tool.
      console.info('[cordia-cursor] missed target', info);
      window.dispatchEvent(new CustomEvent('cordia:cursor-miss', { detail: info }));
      // And to the server's log (Vercel runtime logs, shipped to Axiom), so a miss in production is seen and the
      // registry or the path can be fixed: target (ids stripped), route pattern, tool, reason. No personal data.
      reportCursorMiss({ ...info, page: Router.pathname || info.page, layout: readState().layout });
    },
    get view() { return view; },
  };
}

// ---- The student stays in charge: any click, key press or Esc stops it (only the student's own events:
// the cursor's are untrusted). Esc only stops the cursor while it runs. ----
let listening = false;
// The moment before a walk starts (the account's first-run flag is read): a stop then opens nothing, like any other.
let preWalk = null;
let inputs = 0; // the student's own keys and taps so far, once it listens
function onStudent(event) {
  if (!event.isTrusted) return;
  if (event.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(event.key)) return;
  inputs += 1;
  if (preWalk && !executor?.running) { preWalk.stop(event.type === 'keydown' ? (event.key === 'Escape' ? 'esc' : 'key') : 'click'); return; }
  if (!executor?.running) return;
  // Their turn: pressing the control they were asked to press (or another point-only control of the same step, the
  // consent's tick box) is the turn itself, with no note. Esc, another key or a click anywhere else stops it like any
  // other moment, with the stop note (L1).
  const asked = executor.turnElement;
  const own = event.target instanceof Element && (asked?.contains(event.target) || Boolean(event.target.closest('[data-agent-wait]')));
  if (executor.studentsTurn && event.type === 'pointerdown' && own) { executor.stop('turn'); view?.halt(); return; }
  if (event.type === 'keydown' && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); }
  executor.stop(event.type === 'keydown' ? (event.key === 'Escape' ? 'esc' : 'key') : 'click');
  view?.halt();
}
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('pointerdown', onStudent, true);
  window.addEventListener('keydown', onStudent, true);
}
export function stopCursor(reason = 'stop') {
  if (preWalk && !executor?.running) { preWalk.stop(reason); return; }
  if (executor?.stop(reason)) view?.halt();
}

// Talking in voice mode ends a walk, and an open still waiting to start, as a key or a tap does.
export function heardStudent() {
  inputs += 1;
  stopCursor('superseded');
}

// Loads a page's files without opening it: true once opening it takes only a moment. Next gives up on a page after 3.8s, keeps
// that answer, and then opens it with a full page load that nothing can stop; the same when its files are gone (a new version
// is out). Both are false here.
const PAGE_WAIT_MS = 4500;
export async function pageReady(href) {
  if (!href) return true;
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(() => resolve(false), PAGE_WAIT_MS); });
  try {
    return await Promise.race([late, Router.prefetch(href, undefined, { priority: true }).then(() => true, () => false)]);
  } finally { clearTimeout(timer); }
}

// ---- The one entry point (lib/useTutorChat.js) ----
// walkTo({ reply, pane, open }): `open` goes to the real page the Tutor decided on (router.push of the reply's link,
// or of the page for the tool it would have opened in the pane: never the pane itself). The cursor only changes HOW
// that open happens: it walks there with real clicks, or, when it is off, set to Instant, already there or has no
// path, calls open() and rings the place it opened.
// `since`: crisisMark() when the student asked. Once a 988 reply has shown after that, nothing opens: not the walk, not the
// jump it replaces, and a walk already moving stops with no note (lib/crisisStay.mjs).
// `load`: the page's address, in voice mode. The microphone is on until the page takes its place, so words said between a press
// and a slow page would be lost, or a 988 reply taken away by it. There, nothing is opened or pressed until its page has loaded;
// one that doesn't load is not opened (reason 'slow').
export async function walkTo({ reply, pane = null, open, since = crisisMark(), load = '' }) {
  if (screeningNow() || load) listen();
  const before = inputs;
  if (load && !(await pageReady(load))) return { status: 'stayed', reason: inputs === before ? 'slow' : '' };
  if (!(await mayLeave(since))) return { status: 'stayed' };
  if (inputs !== before) return { status: 'stayed' }; // a key or a tap while it waited stops it, as it stops a walk
  let destination = null;
  try { destination = destinationFromReply(reply, pane); } catch { destination = null; }
  return walkDestination(destination, () => { if (crisisMark() === since) open(); }, () => crisisMark() !== since, Boolean(load));
}
onCrisisShown(() => { stopCursor('superseded'); ringToken++; clearCursorNote(); });

// The ring when a place opens without the cursor (L2): on the destination's own registered element once the page
// has arrived and drawn, waiting up to 3s; the student's own click or key, or the next reply, ends the wait.
let ringToken = 0;
// The destination's own registered element once its page has arrived and drawn (on screen, and still on two reads in
// a row), waiting up to 3s; null if the student acts first (their click or key), `gone()` says so, or nothing shows.
// onScreen false (focus, not the ring): an element laid out below the fold counts too, so focus settles as the page draws.
async function arrivalElement(destination, gone = () => false, { onScreen = true, wait = 3000 } = {}) {
  const ids = arrivalTargets(destination, readState().layout);
  if (!ids.length) return null;
  let cancelled = false;
  const cancel = event => { if (event.isTrusted) cancelled = true; };
  window.addEventListener('pointerdown', cancel, true);
  window.addEventListener('keydown', cancel, true);
  try {
    const until = performance.now() + wait;
    let last = '';
    while (performance.now() < until && !cancelled && !gone()) {
      const state = readState();
      const arrived = destination.kind === 'record' || alreadyThere(destination, state);
      if (arrived) {
        const found = ids.map(id => [id, findRegistered(id)]).find(([, element]) => { const rect = element?.getBoundingClientRect(); if (!rect) return false; if (!onScreen) return element.getClientRects().length > 0 && !element.closest('[inert], [aria-hidden="true"]'); return rect.bottom > 0 && rect.top < window.innerHeight; });
        if (found) {
          const rect = found[1].getBoundingClientRect();
          const spot = `${found[0]} ${Math.round(rect.left)} ${Math.round(rect.top)} ${Math.round(rect.width)} ${Math.round(rect.height)}`;
          if (spot === last && found[1].isConnected) return { id: found[0], element: found[1] };
          last = spot;
        } else last = '';
      }
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    return null;
  } finally {
    window.removeEventListener('pointerdown', cancel, true);
    window.removeEventListener('keydown', cancel, true);
  }
}
async function ringOnArrival(destination) {
  const token = ++ringToken;
  const found = await arrivalElement(destination, () => token !== ringToken);
  if (!found) return null;
  view?.ring(found.element, 600);
  return found.id;
}

// Shown to the student: connected, not inside an inert or hidden layer, laid out, and on screen.
function seen(element) {
  if (!element || element === document.body || element === document.documentElement || !element.isConnected) return false;
  if (element.closest('[inert], [aria-hidden="true"]')) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1 || rect.bottom <= 0 || rect.top >= window.innerHeight) return false;
  if (rect.right <= 0 || rect.left >= window.innerWidth) return false;
  const style = getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

// After a walk (L1): the arrival is announced ("Cordia: opened Learn"). Focus stays where the student has it (the
// field they held, or where the clicks left it) while that is still shown; if it is gone, hidden or inert (the
// closed phone Tutor, a page that went away: Safari and phones end on BODY), it moves to the destination's own element
// as a pointer's focus (no ring).
let lastArrival = null; // what the last arrival did with focus (the test hook reads it)
async function settleArrival(destination, held, gone, { byKey = false } = {}) {
  lastArrival = null;
  view?.announce('Cordia: opened ' + destinationLabel(destination));
  // Decided once the place has drawn (the link that was clicked may still be on screen until then).
  // The destination's own element as soon as the place has drawn; a place that has arrived without one (a phone's
  // class page) takes its heading after a short wait instead of the ring's full 3s. Never the old page's heading.
  const until = performance.now() + 3000;
  let found = null;
  for (;;) {
    found = await arrivalElement(destination, gone, { onScreen: false, wait: 400 });
    if (found || gone() || performance.now() > until) break;
    const now = readState();
    if (destination.kind === 'record' || alreadyThere(destination, now)) break;
  }
  if (gone()) { lastArrival = { focused: null }; return; }
  // The field the student holds keeps focus. Wherever the cursor's own clicks left it (a sidebar link, a tab) does
  // not count as theirs: the arrival moves on to the place's heading (L-c).
  if (seen(held)) { lastArrival = { focused: 'kept' }; return; }
  // The page's own heading first (L-c: it says where the student is), on phones and desktops alike; the destination's
  // own element (a tab, a button) only when there is no heading for it.
  // The page renders its heading a moment after its tab or row (L-2): wait for it (up to 600ms) before settling on
  // the destination's own element.
  let heading = pageHeading();
  for (const end = performance.now() + 600; !heading && !gone() && performance.now() < end;) {
    await new Promise(resolve => setTimeout(resolve, 50));
    heading = pageHeading();
  }
  if (gone()) { lastArrival = { focused: null }; return; }
  const target = heading || found || arrivalFallback(destination);
  if (!target) { lastArrival = { focused: null }; return; }
  if (byKey) focusVisibly(target.element); else focusQuietly(target.element);
  lastArrival = { focused: target.id, byKey, held: held ? { tag: held.tagName, connected: held.isConnected, seen: seen(held) } : null };
}
const usableTarget = element => element && element.isConnected && element.getClientRects().length > 0 && !element.closest('[inert], [aria-hidden="true"]');
function pageHeading() {
  const heading = [...document.querySelectorAll('main h1, h1')].find(usableTarget);
  if (!heading) return null;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  return { id: 'heading', element: heading };
}
function arrivalFallback(destination) {
  for (const id of arrivalTargets(destination, readState().layout)) {
    const element = findRegistered(id);
    if (usableTarget(element)) return { id, element };
  }
  return pageHeading();
}
export const lastRing = { id: null };

let active = null; // the walk running now (a promise), so the next reply can end it first (M2)
export function walkDestination(destination, open, stays = () => false, loadFirst = false) {
  const previous = active;
  const mine = runDestination(destination, open, previous, stays, loadFirst).finally(() => { if (active === mine) active = null; });
  active = mine;
  return mine;
}

// The chat is kept (round 5, Jude: "one click or Back returns to it"). A walk from a chat goes through a class and a
// guide before the tool, so the browser's Back would step back through them. After a walk that started in a chat
// (the chat home, /chat/<id>, the full Tutor), the student's first Back from the place it arrived at goes straight to
// that chat. Anything else the student does first (a link, another walk) ends this; it is used once.
const CHAT_PAGES = /^\/(home|chat\/[^/]+|tutor)$/;
let backToChat = null; // { chat, at }
function armBackToChat(chat) {
  backToChat = { chat, at: window.location.pathname };
  Router.beforePopState(() => {
    const armed = backToChat;
    backToChat = null;
    Router.beforePopState(() => true);
    if (!armed || window.location.pathname === armed.chat.split('?')[0]) return true;
    Router.replace(armed.chat);
    return false;
  });
}
if (typeof window !== 'undefined') {
  Router.events?.on?.('routeChangeStart', url => {
    if (backToChat && String(url).split('?')[0] !== backToChat.at && String(url) !== backToChat.chat) { backToChat = null; Router.beforePopState(() => true); }
  });
}

async function runDestination(destination, open, previous, stays, loadFirst) {
  if (typeof window === 'undefined' || !view || !executor || !destination) { open(); return { status: 'direct' }; }
  if (backToChat) { backToChat = null; Router.beforePopState(() => true); }
  ringToken++; // a ring still waiting for an earlier place gives way
  // A new reply during a walk: that walk ends first, opening nothing and writing no note, then this one runs (M2).
  if (executor.running || preWalk) {
    preWalk?.stop('superseded');
    if (executor.running) executor.stop('superseded');
    view?.halt();
    await previous?.catch(() => {});
  }
  if (stays()) return { status: 'stayed' };
  let started = false;
  const run = {}; // this walk's run: was it stopped? (then nothing opens, whatever throws: L2)
  try {
    // open() runs at most once, and still runs if anything below fails (not a stop: walk returns those) (M3).
    const outcome = await openOnFailure(async openOnce => {
      const direct = extra => {
        openOnce();
        ringOnArrival(destination).then(id => { lastRing.id = id; }).catch(() => {});
        return { status: 'direct', ...extra };
      };
      const settings = cursorSettings();
      const plan = resolvePath(destination, readState());
      // The places with no path yet (Settings, Canvas, Progress on phones) and "already there": opened as before,
      // with the ring on arrival so it is never a silent jump (M4).
      if (plan.direct || executor.running || document.hidden) return direct({ reason: plan.reason });
      if (!settings.show || settings.speed === 'instant') return direct({ status: 'instant' });
      listen();
      clearCursorNote();
      // The field the student is in when the walk starts (the Tutor's box): focus stays there if it is still shown.
      const active = document.activeElement;
      const held = active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) ? active : null;
      const byKey = lastInputKey; // how the student asked (Enter in the box, or a tap or click on Send)
      const before = { reason: '' };
      before.stop = reason => { if (!before.reason) before.reason = reason; };
      preWalk = before;
      let first = false;
      try { first = await firstRunDue(() => Boolean(before.reason)); } finally { if (preWalk === before) preWalk = null; }
      if (before.reason) {
        run.run = { stopped: true };
        const stopped = { status: 'stopped', reason: before.reason, done: [], at: '' };
        const text = stopNote(stopped, destination);
        if (text) publish({ note: { kind: 'stopped', text } });
        return stopped;
      }
      started = true;
      const chat = CHAT_PAGES.test(window.location.pathname) ? window.location.pathname + window.location.search : '';
      publish({ running: true, turn: false, note: first ? { kind: 'first', text: FIRST_RUN_LINE } : null });
      view.configure({ settings, demo: readDemoFlag(), reduced: reducedMotion(), touch: touchLayout() });
      // Arrived? Ends at once when the run is stopped, and never carries the query over after a stop (H1).
      // A slow page is waited for as long as a slow step is (TIMING.waitForTarget), with "Loading…" after a moment: a
      // destination that is still loading is not a miss (TU4a-fix8). Only one that never comes is.
      const arrive = async ({ stopped, loading }) => {
        const began = performance.now();
        const until = began + TIMING.waitForTarget;
        for (;;) {
          if (stopped()) return false;
          const now = readState();
          const there = destination.kind === 'record' ? true : alreadyThere(destination, now);
          if (there) {
            // The same page with the reply's own query (Learn's test date or check-in): carried over in place.
            if (destination.href && destination.href.includes('?') && Router.asPath !== destination.href && !stopped()) Router.replace(destination.href, undefined, { shallow: false, scroll: false });
            return true;
          }
          if (performance.now() > until) return false;
          if (performance.now() - began > TIMING.loadingAfter) loading?.();
          await new Promise(resolve => setTimeout(resolve, 80));
        }
      };
      const result = await executor.walk({
        steps: plan.steps, open: openOnce, tool: destination.tool || destination.page || destination.kind, arrive, token: run,
        settings: { speed: settings.speed, captions: settings.captions, demo: readDemoFlag(), reduced: reducedMotion(), touch: touchLayout() }, loadFirst,
      });
      // The note for every stop by the student, their turn included (L1); none when they did their turn or a new
      // reply took over.
      const text = stopNote(result, destination);
      if (text) publish({ note: { kind: 'stopped', text } });
      if (result.status === 'done' || result.status === 'missed') {
        // The chat home holds its chat at /home: Back goes to the chat's own page, which reopens it.
        if (chat && !CHAT_PAGES.test(window.location.pathname)) armBackToChat(chat.startsWith('/home') ? liveChatHref() || chat : chat);
        const ringAt = ringToken;
        settleArrival(destination, held, () => ringAt !== ringToken || executor?.running, { byKey }).catch(() => {});
      }
      return result;
    }, open, { stopped: () => Boolean(run.run?.stopped) });
    if (outcome.status === 'error') console.error('[cordia-cursor] walk failed; opened directly', outcome.error);
    return outcome;
  } finally {
    if (started) publish({ running: false });
  }
}

// Waiting on a build (item 7): park beside the button that started it, breathing, until release().
export function parkBeside(element, text) {
  if (!view || !executor || !element || executor.running || !cursorSettings().show || cursorSettings().speed === 'instant') return () => {};
  view.configure({ settings: cursorSettings(), demo: readDemoFlag(), reduced: reducedMotion(), touch: touchLayout() });
  publish({ running: true });
  executor.park(element, text).then(() => publish({ running: false }));
  return () => executor?.release();
}

export const cursorAim = element => aimPoint(element.getBoundingClientRect());

// ?cursor=test (kept for the tab's session; not linked anywhere): window.cordiaCursor, for tests/qa/cursor-check.cjs
// to walk a destination with the real executor (Record lecture has no Tutor reply until TU2), point it at a
// point-only control, and pose it for the screenshots. It can only do what the cursor itself does.
export function installCursorTestHook() {
  if (typeof window === 'undefined') return;
  try {
    if (new URLSearchParams(window.location.search).get('cursor') === 'test') deviceSet('session', 'cordiaCursorTest', '1');
    if (sessionStorage.getItem('cordiaCursorTest') !== '1') return;
  } catch { return; }
  window.cordiaCursor = {
    walk: (destination, href) => walkDestination(destination, () => (destination.kind === 'record' ? openNewSheet('record') : href ? Router.push(href) : undefined)),
    // The click path the resolver gives for a destination from where the page is now (what the walk will click).
    plan: destination => resolvePath(destination, readState()).steps.map(step => step.target),
    steps: steps => {
      if (!executor) return Promise.resolve(null);
      listen();
      view.configure({ settings: cursorSettings(), demo: readDemoFlag(), reduced: reducedMotion(), touch: touchLayout() });
      publish({ running: true });
      return executor.walk({ steps, open: () => {}, settings: { ...cursorSettings(), reduced: reducedMotion(), touch: touchLayout() } }).finally(() => publish({ running: false }));
    },
    pose({ x, y, caption = '', waiting = false, touch = false, top = false, settings = {} }) {
      view.configure({ settings: { ...CURSOR_DEFAULTS, ...settings }, demo: false, reduced: false, touch });
      view.appear({ x, y });
      view.caption(caption, { waiting });
      view.turn(waiting);
      publish({ running: top, turn: false });
    },
    move: (from, to, duration) => view.move({ from, to, measure: () => to, duration, overshoot: true, arcJitter: false }),
    ripple: point => view.ripple(point),
    hide: () => { view.hide(); publish({ running: false }); },
    stop: () => stopCursor('test'),
    misses: cursorMisses,
    lastRing: () => lastRing.id,
    lastArrival: () => lastArrival,
    // The real entry point with the test's own open() (the second-reply and failure checks).
    walkOpen: (destination, open) => walkDestination(destination, open),
    state: () => snapshot,
  };
}
