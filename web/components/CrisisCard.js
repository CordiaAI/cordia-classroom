import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import AcademicInfinityMark from './AcademicInfinityMark';
import { CrisisText } from './CrisisReply';
import { getUserId } from '../lib/api';
import { cardDone, cardTab, cardWaiting, keepCard, onCard, lookAgain, replyOnPage, restoreCard } from '../lib/crisisCard.mjs';
import { FOCUSABLE } from '../lib/dialogFocus.mjs';
import { CRISIS_TEXT, CRISIS_TURNS_EVENT, NEXT_CHAT, dropTurns } from '../lib/tutorCrisis.mjs';

const LOOK_MS = 200;

// The 988 reply on whatever page the student is on, when the page that would have shown it is gone (lib/crisisCard.mjs).
// Mounted once at the app root, so it outlives every page. It stays until they close it, and makes way where the page shows the reply itself.
// It never shows their own words, takes no focus and covers only its own space.
export default function CrisisCard() {
  const [shown, setShown] = useState(false);
  const cardRef = useRef(null);

  useEffect(() => {
    let timer = null;
    const look = () => {
      const waiting = cardWaiting();
      const user = getUserId();
      if (waiting && !waiting.user) waiting.user = user; // the first look runs as the verdict comes in
      if (!waiting || !user || waiting.user !== user) { clearInterval(timer); timer = null; setShown(false); return; }
      const next = lookAgain(replyOnPage());
      if (next === 'done') cardDone(user);
      else setShown(next === 'card');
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

  // A toast that comes up meanwhile starts below the card (styles/system.css).
  useEffect(() => {
    const card = cardRef.current;
    if (!shown || !card) return undefined;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--crisis-card-h', `${Math.ceil(card.getBoundingClientRect().height)}px`));
    observer.observe(card);
    return () => { observer.disconnect(); root.style.removeProperty('--crisis-card-h'); };
  }, [shown]);

  // Over an open window, Tab reaches the card too. Heard before any window's own Tab rule: this is the first listener there is.
  useEffect(() => {
    const drawn = node => node.getClientRects().length > 0 && !node.closest('[inert]');
    const onTab = event => {
      if (event.key !== 'Tab' || !cardRef.current) return;
      const dialog = [...document.querySelectorAll('[aria-modal="true"]')].filter(drawn).at(-1);
      if (!dialog) return;
      const stopsIn = root => [...root.querySelectorAll(FOCUSABLE)].filter(drawn);
      const target = cardTab(stopsIn(dialog), stopsIn(cardRef.current), document.activeElement, event.shiftKey);
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      target.focus();
    };
    window.addEventListener('keydown', onTab, true);
    return () => window.removeEventListener('keydown', onTab, true);
  }, []);

  function close() {
    dropTurns(window.sessionStorage, getUserId(), NEXT_CHAT); // read and closed: Home and the next chat don't show it again
    window.dispatchEvent(new CustomEvent(CRISIS_TURNS_EVENT));
    cardDone(getUserId());
  }

  // The live region is always there, so the reply is read out when it comes.
  return (
    <div className="crisis-card-host" role="status">
      {shown && (
        <div ref={cardRef} className="crisis-card">
          <span className="cordia-tutor-avatar" aria-hidden="true"><AcademicInfinityMark title="" /></span>
          <CrisisText text={CRISIS_TEXT} />
          <button type="button" className="c-icon-btn" aria-label="Close" onClick={close}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        </div>
      )}
    </div>
  );
}
