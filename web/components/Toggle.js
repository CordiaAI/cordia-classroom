import { useEffect, useId, useRef } from 'react';
import { swallowClick, track } from '../lib/physics/engine.mjs';
import { ToggleMotion } from '../lib/physics/toggle.mjs';
import useMover, { useIsoLayoutEffect } from '../lib/physics/useMover';

// An on/off switch. The label is the accessible name; the visual track is olive when on.
// With a description it is a setting row: the label and what it does on the left, the switch on the
// right. The thumb stretches as it goes, lands squashed, and can be dragged (lib/physics/toggle.mjs). The description is
// read as the switch's description, not as part of its name.
export default function Toggle({ checked, onChange, label, description, disabled = false, hideLabel = false, target }) {
  const id = useId();
  const root = useRef(null);
  const input = useRef(null);
  const rail = useRef(null);
  const was = useRef(checked); // what the thumb shows
  const motion = useMover(() => new ToggleMotion(rail.current, rail.current.firstChild, was.current));
  useIsoLayoutEffect(() => {
    if (was.current === checked) return;
    const moving = motion(); // made just now, it starts from where the thumb was
    was.current = checked;
    moving.set(checked);
  }, [checked, motion]);

  useEffect(() => {
    if (disabled) return undefined;
    let dragged = false;
    let left = null; // the track's left edge, when it was the track that was pressed
    return track(root.current, {
      onDown({ event }) { dragged = false; left = rail.current.contains(event.target) ? rail.current.getBoundingClientRect().left : null; motion().press(); },
      onMove({ event, dx, vx }) {
        if (left === null || (!dragged && Math.abs(dx) < (event.pointerType === 'mouse' ? 3 : 8))) return;
        dragged = true;
        motion().drag(event.clientX - left, vx);
      },
      onUp({ ok, vx }) {
        const to = motion().release(ok ? vx : 0);
        if (!dragged || !ok) return;
        if (to !== input.current.checked) input.current.click();
        swallowClick();
      },
    });
  }, [disabled, motion]);

  return (
    <label ref={root} className={'c-toggle' + (description ? ' c-toggle--row' : '') + (disabled ? ' is-disabled' : '')}>
      <span className="c-toggle-text">
        <span id={`${id}-label`} className={hideLabel ? 'sr-only' : 'c-toggle-label'}>{label}</span>
        {description && <span className="c-meta c-toggle-desc" id={`${id}-desc`}>{description}</span>}
      </span>
      <input ref={input} type="checkbox" role="switch" checked={checked} disabled={disabled} aria-labelledby={`${id}-label`} data-agent-target={target}
        aria-describedby={description ? `${id}-desc` : undefined} onChange={event => onChange(event.target.checked)} />
      <span ref={rail} className="c-toggle-track" aria-hidden="true"><span /></span>
    </label>
  );
}
