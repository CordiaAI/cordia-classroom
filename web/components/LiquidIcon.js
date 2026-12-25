import { useId } from 'react';

// lucide's own outlines.
const SHAPES = {
  star: 'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z',
  heart: 'M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5',
};

// A favorite's icon that fills like a glass: the level rises with a wave on it, and drains when it is turned off. It
// is a picture only; the button around it says Star or Unstar.
export default function LiquidIcon({ filled, shape = 'star', size = 20 }) {
  const clip = useId();
  return (
    <svg className={'lucide' + (filled ? ' is-filled' : '')} width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <clipPath id={clip}><path d={SHAPES[shape]} /></clipPath>
      <g clipPath={`url(#${clip})`} stroke="none" fill="currentColor">
        <g className="liquid-level"><path className="liquid-wave" d="M-24 0q6-4 12 0t12 0 12 0 12 0 12 0 12 0V30H-24z" /></g>
      </g>
      <path d={SHAPES[shape]} />
    </svg>
  );
}
