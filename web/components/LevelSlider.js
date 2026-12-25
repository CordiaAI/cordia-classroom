import { useCallback, useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../lib/motion';
import { rubberBand } from '../lib/motionMath.mjs';

const PULL_MOST = 12; // px the lens gives past either end of the track

// One slider for Make it yours' Glass and Text size (V5 Parts B and E): a sunken track, a glass lens for a thumb,
// and labelled stops under the track. Every look is a token in styles/tokens.css (--slider-*).
//
//   value, min, max     the position (numbers)
//   step, pageStep      arrow keys move `step`, Page Up / Page Down `pageStep`; Home and End go to the ends
//   steps               optional list of allowed values: the thumb snaps to them (Text size); none = continuous
//   stops               [{ value, label }] shown under the track (Glass: Solid, Frosted, Clear)
//   valueText(value)    what a screen reader says, and the word shown under the thumb when `showValue`
//   onChange(value)     every move (live; the caller applies it to the page), onCommit(value) when the drag ends
//   start, end          small adornments at the ends of the track (Text size: a small and a large "A")
//
// A real slider: role="slider" with aria-valuemin/max/now/valuetext and aria-labelledby, keyboard as above, a 44px
// thumb target. A press on the track jumps there (snapping to a stop within `snapWithin`); a drag is 1:1 with the
// pointer and keeps going outside the track; pulled past an end, the lens gives a little, like elastic, and springs back. A keyboard change shows on the next frame; a click glides to its place
// over --dur; with reduced motion the thumb snaps without easing.
export default function LevelSlider({
  value, min = 0, max = 100, step = 1, pageStep = 10, steps = null, stops = [], valueText = v => String(v),
  onChange, onCommit, labelledBy, describedBy, disabled = false, start = null, end = null, showValue = false,
  snapWithin = 0, className = '', id,
}) {
  const trackRef = useRef(null);
  const dragging = useRef(false);
  const moved = useRef(false);
  const [glide, setGlide] = useState(false); // a click (not a drag or a key): the thumb eases to its place
  const [pull, setPull] = useState(0); // px past an end, already eased
  const [active, setActive] = useState(false); // pressed or dragging: the lens grows a little
  const latest = useRef(value);
  // The track's box when the press began. Text size rescales the whole sheet, track included, as it changes: reading
  // a fresh box on every move would map the same pointer to the other size and back, so the thumb flickered between
  // two sizes. A drag reads the box it started on.
  const dragBox = useRef(null);
  const sentAt = useRef(0);
  // The last value this slider sent; props catch up a frame later (the caller applies once per frame), so a render in
  // between must not pull it back while the pointer is down or just after a key.
  if (!dragging.current && (value === latest.current || Date.now() - sentAt.current > 200)) latest.current = value;

  const clamp = useCallback(v => Math.min(max, Math.max(min, v)), [min, max]);
  // The pointer is continuous (whole numbers) unless the slider has steps; the keyboard moves by `step`.
  const snap = useCallback(v => {
    if (steps && steps.length) return steps.reduce((best, s) => (Math.abs(s - v) < Math.abs(best - v) ? s : best), steps[0]);
    return clamp(Math.round(v));
  }, [steps, clamp]);

  const fromPointer = useCallback(event => {
    const box = dragBox.current || trackRef.current.getBoundingClientRect();
    const ratio = box.width ? (event.clientX - box.left) / box.width : 0;
    return clamp(min + Math.min(1, Math.max(0, ratio)) * (max - min));
  }, [clamp, min, max]);

  function pullOf(event) {
    const box = dragBox.current;
    if (!box || prefersReducedMotion()) return 0;
    if (event.clientX > box.right) return rubberBand(event.clientX - box.right, PULL_MOST);
    return event.clientX < box.left ? -rubberBand(box.left - event.clientX, PULL_MOST) : 0;
  }

  function emit(next, commit) {
    if (next === latest.current && !commit) return;
    latest.current = next;
    sentAt.current = Date.now();
    onChange?.(next);
    if (commit) onCommit?.(next);
  }

  function onPointerDown(event) {
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.querySelector('[role="slider"]')?.focus({ preventScroll: true });
    dragging.current = true;
    dragBox.current = trackRef.current.getBoundingClientRect();
    moved.current = false;
    setActive(true);
    let next = snap(fromPointer(event));
    // A press near a labelled stop lands on it (clicks assist; drags stay exact).
    if (snapWithin) for (const stop of stops) if (Math.abs(stop.value - next) <= snapWithin) next = stop.value;
    setGlide(true);
    emit(next, false);
  }
  function onPointerMove(event) {
    if (!dragging.current) return;
    moved.current = true;
    setGlide(false);
    setPull(pullOf(event));
    emit(snap(fromPointer(event)), false);
  }
  function onPointerUp() {
    if (!dragging.current) return;
    dragging.current = false;
    dragBox.current = null;
    setActive(false);
    setPull(0);
    onCommit?.(latest.current);
  }

  function onKeyDown(event) {
    if (disabled) return;
    let next = null;
    const at = latest.current;
    if (steps && steps.length) {
      const index = steps.indexOf(snap(at));
      const to = { ArrowRight: index + 1, ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1, PageUp: index + 1, PageDown: index - 1, Home: 0, End: steps.length - 1 }[event.key];
      if (to !== undefined) next = steps[Math.min(steps.length - 1, Math.max(0, to))];
    } else {
      const to = { ArrowRight: at + step, ArrowUp: at + step, ArrowLeft: at - step, ArrowDown: at - step, PageUp: at + pageStep, PageDown: at - pageStep, Home: min, End: max }[event.key];
      if (to !== undefined) next = clamp(to);
    }
    if (next === null) return;
    event.preventDefault();
    setGlide(false);
    emit(next, true);
  }

  useEffect(() => { if (!glide) return undefined; const t = setTimeout(() => setGlide(false), 260); return () => clearTimeout(t); }, [glide, value]);

  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  const text = valueText(value);
  return (
    <div className={'c-slider' + (disabled ? ' is-disabled' : '') + (glide ? ' is-gliding' : '') + (active ? ' is-active' : '') + (start || end ? ' has-ends' : '') + (className ? ' ' + className : '')}
      style={{ '--slider-at': `${pct}%`, '--slider-pull': `${pull}px`, '--slider-give': Math.abs(pull) / 100 }}>
      {start && <span className="c-slider-end is-start" aria-hidden="true">{start}</span>}
      <div className="c-slider-body" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <div className="c-slider-track" ref={trackRef}>
          <span className="c-slider-fill" aria-hidden="true" />
          {steps && steps.map(s => <span key={s} className="c-slider-tick" style={{ left: `${((s - min) / (max - min)) * 100}%` }} aria-hidden="true" />)}
          <span id={id} className="c-slider-thumb" role="slider" tabIndex={disabled ? -1 : 0}
            aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={text}
            aria-labelledby={labelledBy} aria-describedby={describedBy} aria-disabled={disabled || undefined} aria-orientation="horizontal"
            onKeyDown={onKeyDown}>
            <span className="c-slider-lens" aria-hidden="true" />
          </span>
        </div>
        {(stops.length > 0 || showValue) && (
          <div className="c-slider-stops" aria-hidden="true">
            {stops.map(stop => (
              <span key={stop.value} className={'c-slider-stop' + (stop.value === value ? ' is-here' : '')} style={{ left: `${((stop.value - min) / (max - min)) * 100}%` }}>{stop.label}</span>
            ))}
            {showValue && <span className="c-slider-value">{text}</span>}
          </div>
        )}
      </div>
      {end && <span className="c-slider-end is-end" aria-hidden="true">{end}</span>}
      <style jsx>{`
        /* The track is sunken like the segmented control's; the thumb is a small lens of the current glass. */
        .c-slider { display: flex; align-items: flex-start; gap: 12px; width: min(100%, 22rem); touch-action: none; user-select: none; -webkit-user-select: none; }
        .c-slider-body { position: relative; flex: 1; min-width: 0; padding: 12px 0 0; cursor: pointer; }
        .c-slider.is-disabled .c-slider-body { cursor: not-allowed; opacity: .6; }
        .c-slider-track { position: relative; height: var(--slider-track-h); margin: 0 calc(var(--slider-lens) / 2); border-radius: var(--r-pill); background: var(--slider-track); box-shadow: var(--seg-track-shadow); }
        .c-slider-fill { position: absolute; left: 0; top: 0; bottom: 0; width: var(--slider-at); border-radius: inherit; background: var(--slider-fill); }
        .c-slider-tick { position: absolute; top: 50%; width: var(--slider-tick-w); height: var(--slider-tick-h); border-radius: var(--r-pill); background: var(--slider-tick); transform: translate(-50%, -50%); }
        /* The thumb's target is 44px; what shows is the lens inside it. */
        .c-slider-thumb { position: absolute; top: 50%; left: var(--slider-at); width: 44px; height: 44px; margin: -22px 0 0 -22px; display: grid; place-items: center; border-radius: 50%; outline: none; cursor: grab; }
        .c-slider.is-gliding .c-slider-thumb, .c-slider.is-gliding .c-slider-fill { transition: left var(--dur) var(--ease), width var(--dur) var(--ease); }
        .c-slider-lens {
          position: relative; width: var(--slider-lens); height: var(--slider-lens); border-radius: 50%;
          background: var(--slider-lens-fill); -webkit-backdrop-filter: var(--slider-lens-blur); backdrop-filter: var(--slider-lens-blur);
          box-shadow: inset 0 0 0 1px var(--slider-lens-edge), var(--slider-lens-shadow);
          transition: transform var(--dur) var(--ease);
        }
        .c-slider-lens::after { content: ''; position: absolute; inset: 0; border-radius: inherit; padding: 1px; background: var(--glass-rim); -webkit-mask: var(--glass-rim-mask-webkit); -webkit-mask-composite: xor; mask: var(--glass-rim-mask); pointer-events: none; }
        .c-slider-lens { transform: translateX(var(--slider-pull)); transition-duration: 380ms; transition-timing-function: cubic-bezier(0.34, 1.32, 0.64, 1); }
        .c-slider.is-active .c-slider-lens { transform: translateX(var(--slider-pull)) scale(calc(1.12 + var(--slider-give)), calc(1.12 - var(--slider-give))); transition: transform 60ms linear; }
        .c-slider-thumb:focus-visible .c-slider-lens { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
        .c-slider-stops { position: relative; height: 1.25rem; margin: 18px calc(var(--slider-lens) / 2) 0; font: 600 0.8125rem/1.25 var(--font-sans); color: var(--muted); }
        .c-slider-stop { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; transition: color var(--dur) var(--ease); }
        .c-slider-stop:first-child { transform: translateX(calc(var(--slider-lens) / -2)); }
        .c-slider-stop:last-of-type:not(:first-child) { transform: translateX(calc(-100% + var(--slider-lens) / 2)); }
        .c-slider-stop.is-here { color: var(--ink); }
        .c-slider-value { position: absolute; top: 0; left: var(--slider-at); transform: translateX(-50%); white-space: nowrap; color: var(--ink); }
        .c-slider.is-gliding .c-slider-value { transition: left var(--dur) var(--ease); }
        .c-slider-end { flex: none; display: grid; place-items: center; height: calc(var(--slider-track-h) + 24px); color: var(--muted); font-family: var(--font-sans); font-weight: 600; line-height: 1; }
        @media (prefers-reduced-motion: reduce) {
          .c-slider.is-gliding .c-slider-thumb, .c-slider.is-gliding .c-slider-fill, .c-slider.is-gliding .c-slider-value, .c-slider-lens, .c-slider-stop { transition: none; }
          .c-slider.is-active .c-slider-lens { transform: none; transition: none; }
        }
      `}</style>
    </div>
  );
}
