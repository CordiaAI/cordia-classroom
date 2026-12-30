import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Router from 'next/router';
import { X } from 'lucide-react';
import AcademicInfinityMark from './AcademicInfinityMark';
import { CrisisText } from './CrisisReply';
import { getUserId } from '../lib/api';
import { cardDone, cardPlace, cardTab, cardWaiting, keepCard, onCard, lookAgain, replyLeaving, replyOnPage, restoreCard } from '../lib/crisisCard.mjs';
import { crisisMark } from '../lib/crisisStay.mjs';
import { FOCUSABLE } from '../lib/dialogFocus.mjs';
import { CRISIS_TEXT, CRISIS_TURNS_EVENT, NEXT_CHAT, dropTurns } from '../lib/tutorCrisis.mjs';

const LOOK_MS = 200;
const TOAST_ROOM = 100;
// What the card never covers: a message box, and voice mode's controls.
const KEEP_CLEAR = '.composer, #cordia-tutor-drawer form, #cordia-tutor-drawer textarea, .voice-bottom';
const drawn = node => node.getClientRects().length > 0 && !node.closest('[inert]');
const topWindow = () => [...document.querySelectorAll('[aria-modal="true"]')].filter(drawn).at(-1) || null;
// The browser's top layer: the card can be part of a window, for a screen reader, and still sit where it always does.
const topLayer = () => typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

// The 988 reply on whatever page the student is on, when the page that would have shown it is gone (lib/crisisCard.mjs).
// Mounted once at the app root, so it outlives every page. It stays until they close it, and makes way where the page shows the reply itself.
// It never shows their own words, takes no focus and covers only its own space.
// While a window (voice mode, New) is open, the card is drawn inside it: a screen reader reads nothing outside an open window, so a card
// beside it could not be closed. Where the browser has no top layer it stays beside the window, and Tab goes to it and back.
export default function CrisisCard() {
  const [shown, setShown] = useState(false);
  const [inside, setInside] = useState(null); // the open window the card is drawn in
  const cardRef = useRef(null);
  const overRef = useRef(null);
  const before = useRef(null); // what had focus before the card did

  useEffect(() => {
    let timer = null;
    const look = () => {
      const waiting = cardWaiting();
      setInside(waiting && topLayer() ? topWindow() : null);
      const user = getUserId();
      if (waiting && !waiting.user) waiting.user = user; // the first look runs as the verdict comes in
      if (!waiting || !user || waiting.user !== user) { clearInterval(timer); timer = null; hide(); return; }
      const next = lookAgain(replyOnPage());
      if (next === 'done') cardDone(user, { seen: true });
      else if (next === 'card') setShown(true);
      else hide();
    };
    const start = () => {
      if (cardWaiting()) { keepCard(getUserId()); timer = timer || setInterval(look, LOOK_MS); }
      look();
    };
    const off = onCard(start);
    restoreCard(getUserId());
    start();
    return () => { off(); clearInterval(timer); };
  }, []);

  // The page they asked for before the reply came opens only now: the reply on the one they are leaving follows them.
  useEffect(() => {
    let asked = crisisMark();
    const leaving = () => { asked = crisisMark(); };
    const opening = () => { if (crisisMark() !== asked) replyLeaving(); };
    Router.events.on('routeChangeStart', leaving);
    Router.events.on('beforeHistoryChange', opening);
    return () => { Router.events.off('routeChangeStart', leaving); Router.events.off('beforeHistoryChange', opening); };
  }, []);

  useLayoutEffect(() => { if (inside && overRef.current?.isConnected && !overRef.current.matches(':popover-open')) overRef.current.showPopover(); }, [inside]);

  // Focus the card had goes back where it was, or to the open window: in voice mode Space and Esc keep working.
  useEffect(() => {
    const onFocus = event => { if (!cardRef.current?.contains(event.target)) before.current = event.target; };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);
  function hide() {
    if (cardRef.current?.contains(document.activeElement)) {
      const back = before.current;
      requestAnimationFrame(() => (back?.isConnected && drawn(back) ? back : topWindow())?.focus({ preventScroll: true }));
    }
    setShown(false);
  }

  useEffect(() => {
    const card = cardRef.current;
    if (!shown || !card) return undefined;
    const root = document.documentElement;
    // It takes the first place that is clear of the message box and shows the whole reply; the numbers are never cut off (cardPlace).
    const words = card.querySelector('.crisis-card-words');
    const fit = () => {
      if (!card.isConnected) return; // its window has just closed, and the card with it: the next look draws it on the page
      if (overRef.current && !overRef.current.matches(':popover-open')) overRef.current.showPopover();
      const box = card.getBoundingClientRect();
      const links = [...words.querySelectorAll('a')].map(link => link.getBoundingClientRect().bottom);
      const screen = window.visualViewport?.scale < 1.01 ? window.visualViewport : null; // what a phone's keyboard leaves
      const start = card.parentElement.getBoundingClientRect().top;
      const { top, room } = cardPlace({
        top: Math.max(start, screen ? screen.offsetTop + 8 : 0), end: (screen ? screen.offsetTop + screen.height : document.documentElement.clientHeight) - 12,
        need: words.scrollHeight, least: Math.max(...links) - words.getBoundingClientRect().top + words.scrollTop + 12,
        // Only what is in front: a message box behind an open window is not in use.
        taken: [...(topWindow() || document).querySelectorAll(KEEP_CLEAR)].filter(drawn).map(node => node.getBoundingClientRect()).filter(other => other.left < box.right && other.right > box.left),
      });
      card.style.setProperty('--crisis-card-down', `${Math.floor(top - start)}px`);
      card.style.setProperty('--crisis-card-room', `${Math.floor(room)}px`);
      // A toast that comes up meanwhile starts below the card (styles/system.css), or keeps its own place where the card left it room.
      if (top - start < TOAST_ROOM) root.style.setProperty('--crisis-card-h', `${Math.ceil(top - start + room)}px`);
      else root.style.removeProperty('--crisis-card-h');
    };
    fit();
    const timer = setInterval(fit, LOOK_MS);
    return () => { clearInterval(timer); root.style.removeProperty('--crisis-card-h'); };
  }, [shown, inside]);

  // Escape on the card closes it, and the window under it stays open. From an open window Tab goes to the card and back, never on to the page behind. Heard before any window's own Tab rule: this is the first listener there is.
  useEffect(() => {
    const onKey = event => {
      if (event.key === 'Escape' && cardRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      }
      if (event.key !== 'Tab' || !cardRef.current) return;
      const dialog = topWindow();
      if (!dialog) return;
      const stopsIn = root => [...root.querySelectorAll(FOCUSABLE)].filter(drawn);
      const target = cardTab(stopsIn(dialog).filter(node => !cardRef.current.contains(node)), stopsIn(cardRef.current), document.activeElement, event.shiftKey);
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      target.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  function close() {
    dropTurns(window.sessionStorage, getUserId(), NEXT_CHAT); // read and closed: Home and the next chat don't show it again
    window.dispatchEvent(new CustomEvent(CRISIS_TURNS_EVENT));
    cardDone(getUserId());
  }

  const card = shown && (
    <div ref={cardRef} className="crisis-card">
      <span className="cordia-tutor-avatar" aria-hidden="true"><AcademicInfinityMark title="" /></span>
      <div className="crisis-card-words"><CrisisText text={CRISIS_TEXT} /></div>
      <button type="button" className="c-icon-btn" aria-label="Close" onClick={close}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
    </div>
  );
  // The live region is there before the card, so the reply is read out when it comes.
  return (
    <>
      <div className="crisis-card-host" role="status">{!inside && card}</div>
      {inside && createPortal(<div ref={overRef} popover="manual" className="crisis-card-host is-over" role="status">{card}</div>, inside)}
    </>
  );
}
