import { useEffect, useRef } from 'react';
import { track } from '../lib/physics/engine.mjs';
import { Liquid } from '../lib/physics/liquid.mjs';
import useMover, { useIsoLayoutEffect } from '../lib/physics/useMover';

// lucide's own outline.
const STAR = 'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z';

// A favorite's star, which fills like a glass and drains when it is turned off (lib/physics/liquid.mjs). It is a
// picture only: the button around it says Star or Unstar, and pressing that button is what moves it. At rest it is a
// plain star, so a long list of them costs nothing.
export default function LiquidIcon({ filled, size = 20 }) {
  const svg = useRef(null);
  const before = useRef(filled); // what it last showed
  const tappedAt = useRef(12); // where the button was pressed, in the icon's own units
  const motion = useMover(() => new Liquid(svg.current, STAR, before.current));
  useEffect(() => {
    const button = svg.current.closest('button');
    if (!button) return undefined;
    const unit = 24 / size;
    return track(button, {
      onDown: press => { tappedAt.current = 12 + (press.x - button.offsetWidth / 2) * unit * 0.5; motion().press(); },
      onMove: press => motion().tilt(press.dx * unit, press.vx * unit),
      onUp: () => motion().let(),
    });
  }, [motion, size]);
  useIsoLayoutEffect(() => {
    if (before.current === filled) return;
    before.current = filled;
    motion().turn(filled, tappedAt.current);
    tappedAt.current = 12;
  }, [filled, motion]);
  return (
    <svg ref={svg} className={'lucide liquid' + (filled ? ' is-filled' : '')} width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path className="liquid-rest" d={STAR} />
    </svg>
  );
}
