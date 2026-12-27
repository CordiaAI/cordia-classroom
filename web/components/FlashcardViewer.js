import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, MessageCircle, Pencil, Shuffle } from 'lucide-react';
import { walkthroughEvent } from '../lib/walkthrough';
import { requestTip } from '../lib/tips';
import SessionFinish from './SessionFinish';
import CardPicture from './CardPicture';
import LiquidIcon from './LiquidIcon';
import { useActiveClock } from '../lib/activeClock';
import { logAnswer } from '../lib/learningEvents';
import { answerTimer } from '../lib/learningEvents.mjs';
import { againStep, gotItStep, roundResults, roundToSave, savedRound } from '../lib/flashcardRound.mjs';
import { clearResume, readResume, writeResume } from '../lib/resume';
import { deviceSet } from '../lib/browserStore.mjs';
import { still, swallowClick, track } from '../lib/physics/engine.mjs';
import { Card } from '../lib/physics/deck.mjs';
import { useIsoLayoutEffect } from '../lib/physics/useMover';

const SHUFFLE_KEY = 'cordiaShuffle';
// Swipe: past this many pixels the card is answered (right = Got it, left = Still learning).
const SWIPE_PX = 110;

function shuffledOrder(length) {
  const order = Array.from({ length }, (_, index) => index);
  for (let index = order.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [order[index], order[swap]] = [order[swap], order[index]];
  }
  return order;
}

export function askAboutCard(card, guideId) {
  window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', {
    detail: { guideId: card.guideId || guideId, prompt: `Explain this question: ${card.front}`, send: true },
  }));
}

// One flashcard session. Missed cards go to the back of the queue until known.
// cards: [{ front, back, image?, guideId? }]. onFinish({ known: [i], missed: [i], seconds }): every
// card ends the round known; missed lists the ones missed at least once, which are in known too.
// logMode: how each Got it / Still learning is logged ('flashcards', 'study_now'); none logs nothing.
// resumeId: the guide whose round is kept in this browser after every answer (lib/resume.js), so a refresh,
// or "Open full screen" from the chat's tool pane, carries on at the same card with the same tallies.
export default function FlashcardViewer({
  flashcards, guideId, title, onBack, onFinish, onExit, starred, onToggleStar, onEdit, finishExtra, logMode = '', resumeId = '',
}) {
  const total = flashcards.length;
  // Shuffle is a setting, not a one-off: on, cards come in random order (and stay that way
  // next session); off, they go back to the guide's order.
  const [shuffleOn, setShuffleOn] = useState(() => {
    try { return localStorage.getItem(SHUFFLE_KEY) === 'on'; } catch { return false; }
  });
  const [resumed] = useState(() => (resumeId ? savedRound(readResume('cards', resumeId), flashcards) : null));
  const [queue, setQueue] = useState(() => {
    if (resumed) return resumed.queue;
    const order = flashcards.map((_, index) => index);
    return shuffleOn ? shuffledOrder(order.length).map(index => order[index]) : order;
  });
  const [flipped, setFlipped] = useState(false);
  const [known, setKnown] = useState(() => resumed?.known || []);
  const [missed, setMissed] = useState(() => resumed?.missed || new Set());
  const [history, setHistory] = useState([]);
  const [done, setDone] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const clock = useActiveClock(); // active time only: a card left open in a hidden tab doesn't count
  const cardRef = useRef(null);
  // The cards' movement (lib/physics/deck.mjs): the one in front, held or thrown by its box, and the ones under it.
  const deckRef = useRef(null);
  const motion = useRef({ cards: [], flying: new Set() });
  // Bumps the matching counter when a card is answered.
  const [bump, setBump] = useState({ know: 0, learning: 0 });

  const current = queue[0];
  // Each card is timed from when it shows to Got it / Still learning.
  const cardTimer = useRef(null);
  useEffect(() => { cardTimer.current = answerTimer(() => performance.now(), document.hidden); }, [queue]);
  useEffect(() => {
    const onVisibility = () => cardTimer.current?.visibility(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  function logCard(credit) {
    if (!logMode || !card) return;
    logAnswer({ guideId: card.guideId || guideId, question: card.front, mode: logMode, type: 'flashcard', credit, timing: cardTimer.current?.done() });
  }
  useEffect(() => { if (flipped) walkthroughEvent('card-flipped'); }, [flipped]);
  // First flashcard session on a keyboard computer: point out Space, 1 and 2.
  useEffect(() => { if (window.matchMedia('(pointer: fine)').matches) requestTip('keys'); }, []);
  const card = flashcards[current];

  const finish = useCallback(round => {
    const elapsed = clock.current?.seconds() || 0;
    setSeconds(elapsed);
    setDone(true);
    onFinish?.({ ...roundResults(round), seconds: elapsed });
  }, [onFinish]);

  function snapshot() {
    return { queue: [...queue], known: [...known], missed: new Set(missed) };
  }

  function gotIt(swiped = false) {
    if ((!flipped && !swiped) || card === undefined) return;
    logCard(1);
    setBump(value => ({ ...value, know: value.know + 1 }));
    const next = gotItStep({ queue, known, missed });
    setHistory(list => [...list, snapshot()]);
    setKnown(next.known);
    setQueue(next.queue);
    setFlipped(false);
    if (!next.queue.length) finish(next);
  }

  function again(swiped = false) {
    if ((!flipped && !swiped) || card === undefined) return;
    logCard(0);
    setBump(value => ({ ...value, learning: value.learning + 1 }));
    const next = againStep({ queue, known, missed });
    setHistory(list => [...list, snapshot()]);
    setMissed(next.missed);
    setQueue(next.queue);
    setFlipped(false);
  }

  // Got it or Still learning, from a button, a key or a throw (at): the card flies off, and counts, at once.
  function answer(known, at = null) {
    if (card === undefined || (!flipped && !at)) return;
    if (!still()) fly(known ? 1 : -1, at);
    if (known) gotIt(Boolean(at)); else again(Boolean(at));
  }
  // What flies is a copy of the card in front; the real one becomes the next card.
  function fly(way, at) {
    const front = motion.current.cards[0];
    const copy = front.node.cloneNode(true);
    for (const node of [copy, ...copy.querySelectorAll('[id], [role], [tabindex], [aria-describedby], [data-spot]')]) for (const name of ['id', 'role', 'tabindex', 'aria-describedby', 'data-spot']) node.removeAttribute(name);
    copy.removeAttribute('data-rank'); // no longer one of the deck
    copy.setAttribute('aria-hidden', 'true');
    copy.inert = true;
    copy.style.zIndex = 3;
    deckRef.current.append(copy);
    const flying = new Card(copy);
    for (const spring of ['x', 'y', 'flip']) Object.assign(flying[spring], { x: front[spring].x, v: front[spring].v, t: front[spring].t });
    for (const spring of ['z', 'rx', 'ry', 'up']) Object.assign(flying.hang[spring], { x: front.hang[spring].x, v: front.hang[spring].v });
    flying.pivot = front.pivot;
    flying.draw();
    motion.current.flying.add(flying);
    flying.leave(way, { back: way < 0, speed: at?.vx, vy: at?.vy, done: () => motion.current.flying.delete(flying) });
  }
  useEffect(() => {
    const { flying } = motion.current;
    return () => { for (const each of flying) { each.stop(); each.node.remove(); } };
  }, []);

  // Every card in the deck is one place nearer after an answer, so each starts from the place it had.
  // Counting the answers too, a last card sent back is a fresh card, though nothing else about the deck changed.
  const place = `${current}-${queue.length}-${known.length}-${history.length}`;
  const placed = useRef('');
  useIsoLayoutEffect(() => {
    if (done || !deckRef.current) return undefined;
    const risen = Boolean(placed.current) && placed.current !== place;
    placed.current = place;
    const nodes = [...deckRef.current.querySelectorAll('[data-rank]')].reverse(); // the one in front comes last on the page
    const cards = nodes.map(node => { const rank = Number(node.dataset.rank); return new Card(node, rank, rank + (risen ? 1 : 0)); });
    motion.current.cards = cards;
    // The next card's words stay covered until the one on it moves aside.
    cards[0].onDraw = far => deckRef.current?.style.setProperty('--peek', Math.min(1, far / 70));
    for (const each of cards) { each.draw(); if (risen) each.wake(); else each.rest(); }
    let from = null;
    const release = track(nodes[0].querySelector('.fc-card'), {
      onDown: at => { from = null; cards[0].grab(at); },
      onMove: at => {
        if (!from && Math.hypot(at.dx, at.dy) < 6) return;
        from ||= at;
        cards[0].pull({ ...at, dx: at.dx - from.dx, dy: at.dy - from.dy });
      },
      onUp: at => {
        if (from) swallowClick();
        const way = from ? cards[0].thrown(at, SWIPE_PX) : 0;
        if (way) answering.current(way > 0, at); else cards[0].let(from ? at : null);
      },
    });
    return () => { release(); for (const each of cards) each.stop(); };
  }, [place, done]);
  const answering = useRef(answer);
  answering.current = answer;
  const turned = useRef(flipped);
  useIsoLayoutEffect(() => {
    if (turned.current === flipped) return;
    turned.current = flipped;
    const front = motion.current.cards[0];
    if (front && front.flip.t !== (flipped ? 180 : 0)) front.turn(flipped);
  });

  function back() {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory(list => list.slice(0, -1));
    setQueue(previous.queue);
    setKnown(previous.known);
    setMissed(previous.missed);
    setFlipped(false);
    setDone(false);
  }

  function toggleShuffle() {
    const next = !shuffleOn;
    setShuffleOn(next);
    try { deviceSet('local', SHUFFLE_KEY, next ? 'on' : 'off'); } catch {}
    setQueue(current => {
      if (!next) return [...current].sort((a, b) => a - b);
      const mixed = shuffledOrder(current.length).map(index => current[index]);
      // Turning shuffle on always changes the card in front, so the tap visibly does something.
      if (mixed.length > 1 && mixed[0] === current[0]) mixed.push(mixed.shift());
      return mixed;
    });
    setFlipped(false);
  }

  function restart() {
    const order = flashcards.map((_, index) => index);
    setQueue(shuffleOn ? shuffledOrder(order.length).map(index => order[index]) : order);
    setKnown([]);
    setMissed(new Set());
    setHistory([]);
    setFlipped(false);
    setDone(false);
    clock.current?.reset();
  }

  useEffect(() => {
    function onKey(event) {
      if (event.target.closest?.('input, textarea, select, [contenteditable="true"], .tutor-drawer')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (done) return;
      if (event.key === ' ' || event.key === 'Enter') {
        if (event.target.closest?.('button') && event.target !== cardRef.current) return;
        event.preventDefault();
        setFlipped(value => !value);
      } else if (event.key === '1') answer(false);
      else if (event.key === '2') answer(true);
      else if (event.key === 'ArrowLeft') back();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // The round so far, after every answer; a finished round, or one back at its start, keeps nothing.
  useEffect(() => {
    if (!resumeId) return;
    if (done || !queue.length || (!known.length && !missed.size)) clearResume('cards', resumeId);
    else writeResume('cards', resumeId, roundToSave({ queue, known, missed }, flashcards));
  }, [resumeId, done, queue, known, missed, flashcards]);

  const position = Math.min(total, known.length + 1);
  // Quizlet-style tallies: cards missed and not yet known, and cards known.
  const learning = [...missed].filter(index => !known.includes(index)).length;
  const gotRight = known.filter(index => !missed.has(index));
  // The set's tools (SetTools below): in the glass bar with Back and the title.
  const tools = { shuffleOn, done, starred, onToggleStar, onEdit, onShuffle: toggleShuffle, onAsk: () => card && askAboutCard(card, guideId) };

  return (
    <div className="fc">
      <div className="c-glass fc-bar" role="toolbar" aria-label="Flashcards">
        <button type="button" className="c-icon-btn" onClick={onBack} aria-label="Back"><ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        <span className="fc-name c-truncate">{title}</span>
        <SetTools {...tools} />
      </div>

      {done ? (
        <SessionFinish
          guideId={guideId || flashcards[0]?.guideId}
          guideTitle={title}
          cards={total}
          accuracy={((total - missed.size) / Math.max(1, total)) * 100}
          minutes={seconds / 60}
          kind="cards"
          onRestart={restart}
          onDone={onExit || onBack}
        >
          <div className="fc-results">
            <ResultList tone="learning" label="Missed" cards={[...missed].map(index => flashcards[index])} />
            <ResultList tone="know" label="Got right" cards={gotRight.map(index => flashcards[index])} />
          </div>
          {finishExtra}
        </SessionFinish>
      ) : (
        <>
          <div className="fc-progress">
            <span className="fc-count is-learning" title="Still learning"><span className="fc-count-label">Still learning</span><strong key={'l' + bump.learning} className={bump.learning ? 'is-bumped' : ''} aria-label={`Still learning: ${learning}`}>{learning}</strong></span>
            <div className="c-bar" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={known.length}><span style={{ width: `${(known.length / total) * 100}%` }} /></div>
            <span className="c-meta">{position} / {total}</span>
            <span className="fc-count is-know" title="Got it"><strong key={'k' + bump.know} className={bump.know ? 'is-bumped' : ''} aria-label={`Got it: ${known.length}`}>{known.length}</strong><span className="fc-count-label">Got it</span></span>
          </div>
          <div ref={deckRef} className="fc-deck">
            {[2, 1].map(rank => queue.length > rank && (
              <div key={`under-${rank}-${place}`} data-rank={rank} className="fc-top fc-under" aria-hidden="true">
                <div className="fc-card"><div className="fc-face"><p>{flashcards[queue[rank]]?.front}</p></div></div>
              </div>
            ))}
            {/* A new key per card, so a swiped card's position never carries over to the next. */}
            <div key={place} data-rank={0} className="fc-top">
              <div
                ref={cardRef}
                data-spot="flashcard"
                className={'fc-card' + (flipped ? ' is-flipped' : '')}
                role="button"
                tabIndex={0}
                aria-roledescription="flashcard"
                aria-pressed={flipped}
                aria-describedby="fc-swipe-hint"
                onClick={() => setFlipped(value => !value)}
              >
                <div className="fc-face fc-front" aria-hidden={flipped}>
                  {card?.guideTitle && <span className="c-meta">{card.guideTitle}</span>}
                  <CardPicture src={card?.front_image} dark={card?.front_image_dark} />
                  <p>{card?.front}</p>
                </div>
                <div className="fc-face fc-back" aria-hidden={!flipped}>
                  <p>{card?.back}</p>
                  <CardPicture src={card?.image} dark={card?.image_dark} />
                </div>
                {/* Leaning while dragged: green toward Got it, amber toward Still learning. */}
                <span className="fc-lean is-know" aria-hidden="true">Got it</span>
                <span className="fc-lean is-learning" aria-hidden="true">Still learning</span>
              </div>
            </div>
          </div>
          <p id="fc-swipe-hint" className="fc-swipe-hint c-meta">Swipe right if you know it, left to see it again</p>
          <div className="fc-actions" data-tip="keys">
            {flipped ? (
              <>
                <button type="button" className="c-btn c-btn--secondary c-btn--lg" onClick={() => answer(false)}>Still learning <kbd>1</kbd></button>
                <button type="button" className="c-btn c-btn--primary c-btn--lg" onClick={() => answer(true)}>Got it <kbd>2</kbd></button>
              </>
            ) : (
              <button type="button" className="c-btn c-btn--secondary c-btn--lg" onClick={() => setFlipped(true)}>Flip <kbd>Space</kbd></button>
            )}
          </div>
        </>
      )}
      <style jsx>{`
        .fc { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; width: min(760px, 100%); margin: 0 auto; min-width: 0; }
        .fc > * { min-width: 0; }
        .fc-bar { position: sticky; top: calc(var(--bar-h) + 12px); z-index: 20; display: flex; align-items: center; gap: 4px; padding: 6px; border-radius:var(--r-pill); }
        .fc-name { flex: 1; min-width: 0; padding: 0 8px; font:600 1.0625rem/1.15 var(--font-sans); }
        .fc-progress { display: flex; align-items: center; gap: 12px; }
        .fc-progress .c-bar { flex: 1; }
        .fc-count { display: inline-flex; align-items: center; gap: 8px; font: 500 var(--fs-13)/1 var(--font-sans); color: var(--muted); }
        .fc-count strong { min-width: 36px; height: 28px; padding: 0 10px; display: inline-grid; place-items: center; border-radius: var(--r-pill); font: 700 0.9375rem/1 var(--font-sans); font-variant-numeric: tabular-nums; }
        .fc-count.is-learning strong { color: var(--warning); background: var(--warning-bg); }
        .fc-count.is-know strong { color: var(--success); background: var(--success-bg); }
        .fc-results { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; width: 100%; text-align: left; }
        .fc-deck { position: relative; display: grid; margin-bottom: 14px; }
        .fc-deck > * { grid-area: 1 / 1; }
        .fc-top { position: relative; z-index: 2; touch-action: pan-y; }
        /* The next cards, under the one in front. */
        /* At rest only their lower edges show, so nothing of them comes through the glass. */
        .fc-under { z-index: 1; pointer-events: none; clip-path: inset(calc((1 - var(--peek, 0)) * (100% - 26px)) -60px -60px); }
        .fc-under p { opacity: 0; }
        .fc-under[data-rank='1'] p { opacity: var(--peek, 0); }
        .fc-top[data-tucked] .fc-face > :global(*) { opacity: 0; transition: opacity 120ms ease; }
        .fc-card::before { content: ''; position: absolute; z-index: -1; inset: 2px; transform: rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg)); border-radius: var(--r-card); pointer-events: none; opacity: min(1, var(--up, 0)); box-shadow: var(--sx, 0) calc(var(--up, 0) * 22px) calc(12px + var(--up, 0) * 30px) calc(var(--up, 0) * -6px) rgba(var(--cast-rgb), 0.24); }
        .fc-card { position: relative; min-height: 340px; perspective: 1400px; cursor: grab; border-radius:var(--r-card); user-select: none; -webkit-user-select: none; }
        .fc-card:active { cursor: grabbing; }
        /* A light sheen sweeps across the card as it turns. */
        .fc-face::after { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; background: linear-gradient(115deg, transparent 38%, var(--sheen) 50%, transparent 62%) no-repeat; background-size: 260% 100%; background-position: 130% 0; transition: background-position 700ms var(--ease); }
        .is-flipped .fc-face::after { background-position: -40% 0; }
        .fc-lean { position: absolute; top: 18px; z-index: 2; padding: 6px 12px; border-radius: var(--r-pill); font: 700 0.875rem/1 var(--font-sans); letter-spacing: 0.02em; pointer-events: none; opacity: 0; }
        .fc-lean.is-know { right: 18px; color: var(--success); background: var(--success-bg); box-shadow: inset 0 0 0 2px var(--success); }
        .fc-lean.is-learning { left: 18px; color: var(--warning); background: var(--warning-bg); box-shadow: inset 0 0 0 2px var(--warning); }
        .fc-swipe-hint { margin: 4px 0 -8px; text-align: center; }
        @media (hover: hover) and (pointer: fine) { .fc-swipe-hint { display: none; } }
        .fc-count strong.is-bumped { animation: fc-bump 380ms var(--ease); }
        @keyframes fc-bump { 0% { transform: scale(1); } 40% { transform: scale(1.35); } 100% { transform: scale(1); } }
        .fc-face { position: absolute; inset: 0; display: grid; align-content: center; justify-items: center; gap: 12px; padding: 32px; overflow: auto; border: 1px solid var(--line); border-radius:var(--r-card); background: var(--card); box-shadow: var(--shadow); backface-visibility: hidden; -webkit-backface-visibility: hidden; text-align: center; }
        .fc-face p { margin: 0; max-width: 34ch; font:500 1.25rem/1.15 var(--font-sans); color: var(--ink); }
        .fc-face :global(.card-pic) { max-width: 100%; }
        /* The turn itself is a spring (lib/physics/deck.mjs); these are where each side ends up. */
        .fc-back { transform: rotateY(180deg); visibility: hidden; }
        .is-flipped .fc-front { transform: rotateY(-180deg); visibility: hidden; }
        .is-flipped .fc-back { transform: rotateY(0); visibility: visible; }
        .fc-actions { display: flex; justify-content: center; gap: 12px; }
        .fc-actions :global(.c-btn) { min-width: 150px; }
        @media (max-width: 767px) {
          .fc-card { min-height: 300px; }
          .fc-actions :global(.c-btn) { flex: 1; min-width: 0; }
          .fc-count-label { display: none; }
          .fc-results { grid-template-columns: minmax(0, 1fr); }
        }
        @media (prefers-reduced-motion: reduce) {
          .fc-count strong.is-bumped { animation: none; }
          .fc-face::after { display: none; }
        }
      `}</style>
    </div>
  );
}

// Shuffle, Star, Edit and Ask about this card.
function SetTools({ shuffleOn, done, starred, onToggleStar, onEdit, onShuffle, onAsk }) {
  return (
    <>
      <button type="button" className="c-icon-btn" onClick={onShuffle} aria-label="Shuffle" aria-pressed={shuffleOn} title={shuffleOn ? 'Shuffle is on' : 'Shuffle is off'} disabled={done}><Shuffle size={20} strokeWidth={1.75} aria-hidden="true" /></button>
      {onToggleStar && (
        <button type="button" className={'c-icon-btn c-star' + (starred ? ' is-starred' : '')} onClick={onToggleStar} aria-pressed={Boolean(starred)} aria-label={starred ? 'Unstar' : 'Star'}>
          <LiquidIcon filled={Boolean(starred)} />
        </button>
      )}
      {onEdit && <button type="button" className="c-icon-btn" onClick={onEdit} aria-label="Edit"><Pencil size={20} strokeWidth={1.75} aria-hidden="true" /></button>}
      <button type="button" className="c-btn c-btn--quiet fc-ask" onClick={onAsk} disabled={done} aria-label="Ask about this card">
        <MessageCircle size={20} strokeWidth={1.75} aria-hidden="true" /><span className="fc-ask-label">Ask</span>
      </button>
      <style jsx>{`
        @media (max-width: 767px) {
          .fc-ask { padding: 0 10px; }
          .fc-ask-label { display: none; }
        }
      `}</style>
    </>
  );
}

// The cards in one tally on the finish screen, so the student sees exactly which ones.
function ResultList({ tone, label, cards }) {
  return (
    <details className={'c-card fc-result is-' + tone} open={tone === 'learning' && cards.length > 0}>
      <summary><strong>{cards.length}</strong>{label}</summary>
      {cards.length > 0 ? (
        <ul>
          {cards.map((card, index) => (
            <li key={index}><span className="fc-result-front">{card?.front}</span><span className="c-meta">{card?.back}</span></li>
          ))}
        </ul>
      ) : <p className="c-meta">None</p>}
      <style jsx>{`
        .fc-result { padding: 12px 16px; min-width: 0; }
        summary { display: flex; align-items: center; gap: 10px; cursor: pointer; font: 600 0.9375rem/1.2 var(--font-sans); list-style: none; }
        summary::-webkit-details-marker { display: none; }
        summary strong { min-width: 32px; height: 26px; padding: 0 8px; display: inline-grid; place-items: center; border-radius: var(--r-pill); font: 700 0.875rem/1 var(--font-sans); font-variant-numeric: tabular-nums; }
        .is-learning summary strong { color: var(--warning); background: var(--warning-bg); }
        .is-know summary strong { color: var(--success); background: var(--success-bg); }
        ul { margin: 10px 0 0; padding: 0; list-style: none; display: grid; gap: 8px; max-height: 280px; overflow: auto; }
        li { display: grid; gap: 2px; padding-top: 8px; border-top: 1px solid var(--hairline); min-width: 0; overflow-wrap: anywhere; }
        .fc-result-front { font: 600 0.875rem/1.3 var(--font-sans); color: var(--ink); }
        p { margin: 8px 0 0; }
      `}</style>
    </details>
  );
}
