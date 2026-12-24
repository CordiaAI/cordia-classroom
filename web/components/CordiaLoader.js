import { useEffect, useRef, useState } from 'react';
import StepLine from './StepLine';

const SHOW_AFTER = 200; // never flash a loader for fast loads
const MIN_VISIBLE = 400; // once shown, keep it long enough to read as intentional

// The Cordia mark as a liquid-glass loop (public/loader/*.svg): a soft sheen travels the infinity path once every 2 s
// while the glass breathes about 2%. The only loading indicator in the app. Two themes of the same animation: dark
// glass on light surfaces, white glass on dark ones and inside filled buttons. With reduced motion the still frame shows.
// silent: no announcement of its own, for a mark beside text that says what is happening (the Tutor's thinking line).
export default function CordiaLoader({ size = 48, label = 'Loading', className = '', silent = false }) {
  return (
    <span className={`c-loader ${className}`} {...(silent ? { 'aria-hidden': 'true' } : { role: 'status', 'aria-label': label })} style={{ '--loader-size': `${size}px` }}>
      {['light', 'dark'].map(theme => (
        <picture key={theme} className={`c-loader-mark c-loader-mark--${theme}`}>
          <source media="(prefers-reduced-motion: reduce)" srcSet={`/loader/cordia-loader-${theme}-still.png`} />
          <img src={`/loader/cordia-loader-${theme}.svg`} width="426" height="274" alt="" decoding="async" />
        </picture>
      ))}
      <style jsx global>{`
        .c-loader { display: inline-grid; place-items: center; width: var(--loader-size); height: var(--loader-size); flex: 0 0 auto; }
        .c-loader-mark { display: block; width: 100%; }
        .c-loader-mark img { display: block; width: 100%; height: auto; }
        .c-loader-mark--dark { display: none; }
        [data-theme='dark'] .c-loader-mark--light, :root[data-look] :is(.c-btn--primary, .btn) .c-loader-mark--light, :is(.confirm-danger, .delete-confirm, .asst-delete-confirm) .c-loader-mark--light { display: none; }
        [data-theme='dark'] .c-loader-mark--dark, :root[data-look] :is(.c-btn--primary, .btn) .c-loader-mark--dark, :is(.confirm-danger, .delete-confirm, .asst-delete-confirm) .c-loader-mark--dark { display: block; }
        /* White glass over a light photo (dark mode with "Your own" wallpaper and no dim) would vanish: a soft charcoal halo, the glyph lift in dark, keeps it readable and is invisible over a dark photo. */
        [data-theme='dark'][data-bg='own'] .c-loader-mark--dark img { filter: drop-shadow(0 0 5px var(--photo-text-halo-mid)) drop-shadow(0 1px 2px var(--photo-text-halo-near)); }
      `}</style>
    </span>
  );
}

// Whole-page gate: nothing renders piece by piece. If data takes over 200 ms the mark shows,
// centered in the content area (never over the nav), for at least 400 ms; then everything
// appears at once in one 200 ms fade. Pages that are already cached render instantly.
export function useLoadGate(ready) {
  const [phase, setPhase] = useState(ready ? 'instant' : 'waiting'); // waiting | loader | shown | instant
  const shownAt = useRef(0);
  useEffect(() => {
    if (phase === 'shown' || phase === 'instant') return undefined;
    if (ready) {
      const wait = phase === 'loader' ? Math.max(0, MIN_VISIBLE - (Date.now() - shownAt.current)) : 0;
      const timer = setTimeout(() => setPhase('shown'), wait);
      return () => clearTimeout(timer);
    }
    if (phase === 'waiting') {
      const timer = setTimeout(() => { shownAt.current = Date.now(); setPhase('loader'); }, SHOW_AFTER);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [ready, phase]);
  return phase;
}

// A button's working mark: shown only after 300 ms (a quick answer never flashes it) and, once shown, kept
// at least 500 ms (a slow one never flickers). Timers, not animation delays, so it still shows when the
// device asks for reduced motion.
const MARK_AFTER = 300;
const MARK_HOLD = 500;
export function useWorkingMark(active) {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    if (active && !shown) {
      const timer = setTimeout(() => { shownAt.current = Date.now(); setShown(true); }, MARK_AFTER);
      return () => clearTimeout(timer);
    }
    if (!active && shown) {
      const timer = setTimeout(() => setShown(false), Math.max(0, MARK_HOLD - (Date.now() - shownAt.current)));
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [active, shown]);
  return shown;
}

export function LoadGate({ ready, children, label = 'Loading', step }) {
  const phase = useLoadGate(ready);
  if (phase === 'instant' || phase === 'shown') {
    const content = typeof children === 'function' ? children() : children;
    return phase === 'instant' ? content : <div className="c-reveal">{content}<RevealStyle /></div>;
  }
  return <LoadingArea phase={phase} label={label} step={step} />;
}

// The empty content area while waiting; the mark appears only in the 'loader' phase, and a line under it after 3 s
// (`step`, or the label). The line sits outside aria-busy so screen readers are told.
export function LoadingArea({ phase = 'loader', label = 'Loading', step = `${label}…` }) {
  return (
    <div className="c-loader-area">
      <span className="c-loader-busy" aria-busy="true">{phase === 'loader' && <CordiaLoader size={96} label={label} />}</span>
      <StepLine text={step} />
      <RevealStyle />
    </div>
  );
}

// Wraps a page's content so it fades in once when it arrives after a wait.
export function Reveal({ phase, children }) {
  if (phase !== 'shown') return children;
  return <div className="c-reveal">{children}<RevealStyle /></div>;
}

// A section whose source is slow: a 20 px mark inside fixed-height space, so nothing moves when it fills.
// `step` (only where the height has room for it) says after 3 s what is being waited for.
export function SectionLoader({ height, label = 'Loading', step }) {
  return (
    <div className="c-section-loader" style={{ height }}>
      <span aria-busy="true"><CordiaLoader size={20} label={label} /></span>
      {step && <StepLine text={step} />}
      <style jsx>{`.c-section-loader { display: grid; place-content: center; justify-items: center; gap: 8px; }`}</style>
    </div>
  );
}

function RevealStyle() {
  return (
    <style jsx global>{`
      .c-loader-busy { display: grid; }
      .c-loader-area { display: grid; justify-items: center; align-content: center; gap: 12px; padding: 0 16px; min-height: calc(100vh - var(--bar-h) - 160px); }
      .c-reveal { animation: c-reveal 200ms var(--ease) both; }
      .c-reveal > * { min-width: 0; }
      @keyframes c-reveal { from { opacity: 0; } to { opacity: 1; } }
      @media (prefers-reduced-motion: reduce) { .c-reveal { animation: none; } }
    `}</style>
  );
}
