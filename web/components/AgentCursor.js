import { useEffect, useRef, useState } from 'react';
import { installCursorTestHook, readDemoFlag, registerCursorView, clearCursorNote, setCursorTurn, stopCursor, useCursorState } from '../lib/agentCursor';
import { TIMING, arcControl, distance, ease, overshootPoint, overshootPx, pillPlacement, quadratic } from '../lib/cursorMotion.mjs';

// Cordia's cursor, drawn (docs/redesign/AGENT-CURSOR.md, "The look"): mounted once at the app root (pages/_app.js),
// so it survives route changes. The pointer, its trail, the caption pill, the click ripple and the highlight ring are
// one fixed layer that never takes a click (aria-hidden: the clicks it makes on the real app are what a screen
// reader follows, and each caption is announced once in the polite live region). The top pill "Cordia is working ·
// Esc to stop" with its Stop button is the one part the student can press.
//
// Moves write transform only, straight to the DOM each frame (one compositor layer, no React render per frame).
// Colours come from the cursor tokens in styles/tokens.css; styles/cursor.css lays it out.

// The classic arrow, 24 CSS px from the tip (2, 1.5) to the bottom of its tail, in px so no text-size setting scales it.
const ARROW = 'M2 1.5 L2 22.82 L7.58 17.57 L11.27 25.5 L14.95 23.94 L11.38 16.24 L18.74 16.24 Z';
// The trail: one streak from the tip back to where the tip was this long ago, so it is gone ~150ms after the tip passes.
const STREAK_MS = 120;
const STREAK_BASE = 100; // the streak element's width in px (styles/cursor.css); scaled to the length
const STREAK_MAX = 48; // never longer than this, so it reads as a short streak, not a line
const TIP = { x: 2, y: 1.5 };
const DOT = 28;

function Pointer({ touch }) {
  if (touch) return <span className="agent-cursor-dot" />;
  return (
    <span className="agent-cursor-arrow">
      {/* The shadow is its own layer beside the glass, never on a parent (re-review 5, L-2): a filter on the parent
          made it the glass's backdrop root, and the arrow never blurred the page. */}
      <svg className="agent-cursor-arrow-shadow" width="52" height="59" viewBox="-16 -16 52 59" aria-hidden="true" focusable="false">
        <path d={ARROW} />
      </svg>
      <span className="agent-cursor-arrow-glass" />
      <svg className="agent-cursor-arrow-edge" width="20" height="27" viewBox="0 0 20 27" aria-hidden="true" focusable="false">
        <path d={ARROW} />
      </svg>
    </span>
  );
}

export default function AgentCursor() {
  const { running, turn, note, hosts } = useCursorState();
  const layerRef = useRef(null);
  const pointerRef = useRef(null);
  const pillRef = useRef(null);
  const trailRef = useRef(null);
  const rippleRef = useRef(null);
  const ringRef = useRef(null);
  const [caption, setCaption] = useState({ text: '', key: 0, waiting: false });
  const [announce, setAnnounce] = useState('');
  const [mode, setMode] = useState({ touch: false, captions: true, reduced: false });
  const [shown, setShown] = useState(false);

  useEffect(() => { readDemoFlag(); }, []);
  useEffect(() => { installCursorTestHook(); }, []);

  useEffect(() => {
    let pos = { x: 0, y: 0 };
    let side = 1;
    let frame = 0;
    let cancelMove = null;
    let fadeTimer = null;
    let settings = { sound: true, captions: true };
    let touch = false;
    let reducedNow = false;
    let trailOn = true;
    let history = [];
    let audio = null;
    const pillSize = { width: 80, height: 28 };

    const tipOffset = () => (touch ? { x: DOT / 2, y: DOT / 2 } : TIP);
    function place(point, { trail = false } = {}) {
      pos = point;
      const tip = tipOffset();
      if (pointerRef.current) pointerRef.current.style.transform = `translate3d(${point.x - tip.x}px, ${point.y - tip.y}px, 0)`;
      const pill = pillRef.current;
      if (pill) {
        const at = pillPlacement(touch ? { x: point.x + 6, y: point.y - 4 } : point, pillSize, { width: window.innerWidth, height: window.innerHeight });
        pill.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
      }
      history.push({ ...point, t: performance.now() });
      if (history.length > 24) history = history.slice(-24);
      const streak = trailRef.current;
      if (!streak) return;
      const now = history.at(-1).t;
      const tail = history.find(sample => sample.t >= now - STREAK_MS) || history[0];
      const length = distance(point, tail);
      const speed = length / Math.max(1, now - tail.t);
      if (trail && trailOn && length > 6 && speed > TIMING.trailMinSpeed) {
        const angle = Math.atan2(point.y - tail.y, point.x - tail.x);
        streak.style.transform = `translate3d(${point.x - STREAK_BASE}px, ${point.y - 3}px, 0) rotate(${angle}rad) scaleX(${Math.min(length, STREAK_MAX) / STREAK_BASE})`;
        streak.style.opacity = '1';
      } else streak.style.opacity = '0';
    }
    // The streak fades out over 120ms (styles/cursor.css) once the tip stops.
    function clearTrail() { history = []; if (trailRef.current) trailRef.current.style.opacity = '0'; }
    // The pill grows by a clip, never by an animated width: the new width is laid out at once, and the clip opens
    // from the old width to the new one over 200ms (a caption change crossfades in styles/cursor.css).
    function measurePill() {
      const pill = pillRef.current;
      if (!pill) return;
      const before = pillSize.width;
      pillSize.width = pill.offsetWidth || pillSize.width;
      pillSize.height = pill.offsetHeight || pillSize.height;
      if (pillSize.width > before + 1 && !reducedNow) {
        pill.style.transition = 'none';
        pill.style.clipPath = `inset(0 ${pillSize.width - before}px 0 0 round 999px)`;
        void pill.offsetWidth;
        pill.style.transition = '';
        pill.style.clipPath = 'inset(0 0 0 0 round 999px)';
      }
    }

    function animate(duration, step) {
      return new Promise(resolve => {
        const start = performance.now();
        let done = false;
        // While it glides the glass is solid accent (no backdrop blur to redraw every frame); at rest it is glass again.
        layerRef.current?.setAttribute('data-moving', '');
        const finish = () => {
          if (done) return;
          done = true; cancelAnimationFrame(frame); cancelMove = null;
          layerRef.current?.removeAttribute('data-moving');
          // Each glide is a performance measure, so a trace can read its frames (tests/qa/cursor-check.cjs).
          try { performance.measure('cordia-cursor-move', { start }); } catch { /* old browsers */ }
          resolve();
        };
        cancelMove = finish;
        const tick = now => {
          const t = Math.min(1, (now - start) / Math.max(1, duration));
          step(t, now);
          if (t >= 1) finish(); else frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      });
    }

    const view = {
      configure({ settings: next, demo, reduced, touch: phone }) {
        settings = next;
        touch = phone;
        reducedNow = reduced;
        trailOn = !reduced && next.speed !== 'fast' && !demo;
        setMode({ touch: phone, captions: next.captions !== false, reduced });
      },
      begin() {},
      appear(point) {
        clearTimeout(fadeTimer);
        clearTrail();
        place(point);
        setShown(true);
        layerRef.current?.setAttribute('data-phase', 'in');
      },
      jump(point) {
        // Reduced motion: a short fade beside the target, no glide.
        const layer = layerRef.current;
        layer?.setAttribute('data-phase', 'blink');
        requestAnimationFrame(() => { place(point); layer?.setAttribute('data-phase', 'in'); });
      },
      async move({ from, to, measure, duration, overshoot, arcJitter }) {
        side = -side;
        let end = to;
        let control = arcControl(from, end, side, arcJitter ? Math.random() : 0.5);
        const extra = overshoot ? overshootPx(Math.random()) : 0;
        let aimed = false;
        let start = from;
        let target = overshoot ? overshootPoint(from, end, extra) : end;
        let base = 0; // the time already spent before a re-aim
        await animate(duration, t => {
          // Re-aim at 80% of the move: a layout that shifted (a pane opening, a page loading) bends the rest of the path.
          if (!aimed && t >= 0.8) {
            aimed = true;
            const fresh = measure();
            if (fresh && distance(fresh, end) > 1.5) {
              start = { ...pos };
              base = t;
              end = fresh;
              target = overshoot ? overshootPoint(start, end, extra) : end;
              control = { x: (start.x + target.x) / 2, y: (start.y + target.y) / 2 };
            }
          }
          const local = base ? (t - base) / (1 - base) : t;
          place(quadratic(start, control, target, base ? local : ease(local)), { trail: true });
        });
        if (overshoot) {
          const from2 = { ...pos };
          await animate(TIMING.settle, t => place({ x: from2.x + (end.x - from2.x) * ease(t), y: from2.y + (end.y - from2.y) * ease(t) }, { trail: false }));
        }
        clearTrail();
        return { ...end };
      },
      ride(dy) { if (dy) place({ x: pos.x, y: Math.min(window.innerHeight - 8, Math.max(8, pos.y + dy)) }); },
      caption(text, { waiting = false } = {}) {
        setCaption(current => ({ text, waiting, key: current.text === text ? current.key : current.key + 1 }));
        requestAnimationFrame(() => { measurePill(); place(pos); });
      },
      announce(text) { setAnnounce(text); },
      ripple(point) {
        const ring = rippleRef.current;
        if (!ring) return;
        ring.style.transform = `translate3d(${point.x}px, ${point.y}px, 0)`;
        ring.classList.remove('is-on');
        void ring.offsetWidth; // restart the one-shot
        ring.classList.add('is-on');
      },
      ring(element, ms = TIMING.ripple) {
        const ring = ringRef.current;
        if (!ring || !element) return;
        const rect = element.getBoundingClientRect();
        ring.style.transform = `translate3d(${rect.left - 4}px, ${rect.top - 4}px, 0)`;
        ring.style.width = rect.width + 8 + 'px';
        ring.style.height = rect.height + 8 + 'px';
        ring.style.setProperty('--ring-ms', ms + 'ms');
        ring.classList.remove('is-on');
        void ring.offsetWidth;
        ring.classList.add('is-on');
      },
      press(element, on) {
        // The real element's own pressed look (the 0.97 press), since a dispatched press can't set :active.
        if (on) element.setAttribute('data-agent-pressed', '');
        else element.removeAttribute('data-agent-pressed');
      },
      turn(on) { layerRef.current?.toggleAttribute('data-waiting', on); setCursorTurn(on); },
      sound() {
        if (!settings.sound) return;
        try {
          // A soft click, synthesised: about 45ms, quiet.
          audio = audio || new (window.AudioContext || window.webkitAudioContext)();
          const now = audio.currentTime;
          const osc = audio.createOscillator();
          const gain = audio.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(1500, now);
          osc.frequency.exponentialRampToValueAtTime(600, now + 0.04);
          gain.gain.setValueAtTime(0.0001, now);
          gain.gain.exponentialRampToValueAtTime(0.05, now + 0.004);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
          osc.connect(gain).connect(audio.destination);
          osc.start(now);
          osc.stop(now + 0.05);
        } catch { /* no audio here */ }
      },
      halt() { cancelMove?.(); },
      async finish(stopped) {
        layerRef.current?.removeAttribute('data-waiting');
        clearTrail();
        if (stopped) {
          layerRef.current?.setAttribute('data-phase', 'out-fast');
          fadeTimer = setTimeout(() => setShown(false), 200);
          return;
        }
        // Back to the message box, then gone 1.5 seconds after the last step.
        const started = performance.now();
        const box = document.querySelector('[data-agent-target="composer.input"]');
        if (box && !reducedNow) {
          const rect = box.getBoundingClientRect();
          const home = { x: rect.left + Math.min(56, rect.width / 3), y: rect.top + Math.min(28, rect.height / 2) };
          if (rect.width > 0 && distance(pos, home) > 4) {
            const from = { ...pos };
            const control = arcControl(from, home, side, 0.5);
            await animate(Math.min(700, 350 + distance(from, home) / 3), t => place(quadratic(from, control, home, ease(t))));
          }
        }
        fadeTimer = setTimeout(() => {
          layerRef.current?.setAttribute('data-phase', 'out');
          fadeTimer = setTimeout(() => setShown(false), 260);
        }, Math.max(0, TIMING.fadeOut - (performance.now() - started)));
      },
      hide() { setShown(false); },
    };
    const unregister = registerCursorView(view);
    return () => { unregister(); cancelAnimationFrame(frame); clearTimeout(fadeTimer); };
  }, []);

  const label = caption.text;
  return (
    <>
      <div ref={layerRef} className={'agent-cursor-layer' + (shown ? ' is-shown' : '') + (mode.touch ? ' is-touch' : '')} aria-hidden="true" data-phase="in">
        <span ref={trailRef} className="agent-cursor-trail" />
        <span ref={rippleRef} className="agent-cursor-ripple" />
        <span ref={ringRef} className="agent-cursor-ring" />
        <span ref={pointerRef} className="agent-cursor-pointer"><Pointer touch={mode.touch} /></span>
        {/* The action only ("Opening Learn"); the live region below still says who is acting ("Cordia: opening Learn"). */}
        <span ref={pillRef} className={'agent-cursor-pill' + (label && (mode.captions || caption.waiting) ? ' is-working' : ' is-empty')}>
          {caption.waiting && <span className="agent-cursor-mark" aria-hidden="true" />}
          {label && (mode.captions || caption.waiting) && <span key={caption.key} className="agent-cursor-caption" data-text={label}>{label}</span>}
        </span>
        {/* The caption's bed (styles/cursor.css): the copy under the letters dilated 2px, rounded and cut back to solid,
            then a soft 2px fade outside it. Integer radius: browsers round it to whole device pixels. */}
        <svg className="agent-cursor-defs" width="0" height="0" focusable="false">
          <filter id="cordia-glyph-bed" x="-20%" y="-60%" width="140%" height="220%" colorInterpolationFilters="sRGB">
            <feMorphology in="SourceGraphic" operator="dilate" radius="2" result="grown" />
            <feGaussianBlur in="grown" stdDeviation="0.8" result="soft" />
            <feComponentTransfer in="soft" result="bed"><feFuncA type="linear" slope="6" intercept="-1.5" /></feComponentTransfer>
            <feGaussianBlur in="bed" stdDeviation="2" result="fade" />
            <feMerge><feMergeNode in="fade" /><feMergeNode in="bed" /></feMerge>
          </filter>
        </svg>
      </div>
      {running && !turn && (
        <div className="agent-cursor-top" role="group" aria-label="Cordia is working">
          {/* Phones have no Esc: one short line there (L8), with Stop. */}
          <span className="agent-cursor-top-wide">Cordia is working · Esc to stop</span>
          <span className="agent-cursor-top-phone">Cordia is working</span>
          <button type="button" className="agent-cursor-stop" onClick={() => stopCursor('stop')}>Stop</button>
        </div>
      )}
      {note && !hosts && (
        <div className="cordia-cursor-note is-floating" role="status">
          <span>{note.text}</span>
          <button type="button" className="agent-cursor-stop" onClick={clearCursorNote}>OK</button>
        </div>
      )}
      <div className="sr-only agent-cursor-live" aria-live="polite" aria-atomic="true">{announce}</div>
    </>
  );
}
