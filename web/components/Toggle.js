import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion } from '../lib/motion';
import { glideFrames } from '../lib/motionMath.mjs';

const TRAVEL = 18; // styles/system.css, .c-toggle-track span
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// An on/off switch. The label is the accessible name; the visual track is olive when on.
// With a description it is a setting row: the label and what it does on the left, the switch on the
// right. The thumb stretches as it slides and lands with a small squash. The description is read as the switch's description, not as part of its name.
export default function Toggle({ checked, onChange, label, description, disabled = false, hideLabel = false, target }) {
  const id = useId();
  const thumb = useRef(null);
  const was = useRef(checked);
  const slide = useRef(null);
  useIsoLayoutEffect(() => {
    if (was.current === checked) return;
    was.current = checked;
    if (prefersReducedMotion() || !thumb.current?.animate) return;
    const now = new DOMMatrix(getComputedStyle(thumb.current).transform); // held, or halfway through the last slide
    slide.current?.cancel();
    slide.current = thumb.current.animate(glideFrames({ from: { x: now.e, sx: now.a || 1, sy: now.d || 1 }, to: checked ? TRAVEL : 0, width: 20, stretch: 0.28, squash: 0.14 }), 320);
  }, [checked]);
  return (
    <label className={'c-toggle' + (description ? ' c-toggle--row' : '') + (disabled ? ' is-disabled' : '')}>
      <span className="c-toggle-text">
        <span id={`${id}-label`} className={hideLabel ? 'sr-only' : 'c-toggle-label'}>{label}</span>
        {description && <span className="c-meta c-toggle-desc" id={`${id}-desc`}>{description}</span>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-labelledby={`${id}-label`} data-agent-target={target}
        aria-describedby={description ? `${id}-desc` : undefined} onChange={event => onChange(event.target.checked)} />
      <span className="c-toggle-track" aria-hidden="true"><span ref={thumb} /></span>
    </label>
  );
}
