import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../lib/motion';

const HOLD_MS = 700; // styles/controls-motion.css, .hold-btn
const ASK_AFTER = 500; // a second press counts only once the button has been asking for it this long
const ASK_FOR = 5000;

// A destructive button that is held, not tapped: it fills while it is pressed, and letting go early empties it and
// does nothing. Nobody has to be able to hold: a short press changes the button to "Press again to …", and a second press
// then does it. The keyboard's Enter and Space, a screen reader's press (a click with no pointer behind it) and
// reduced motion press it like any other button.
export default function HoldButton({ label, onConfirm, className, ...rest }) {
  const [holding, setHolding] = useState(false);
  const [asking, setAsking] = useState(false);
  const timer = useRef(null);
  const askedAt = useRef(0);
  const pointerAt = useRef(-Infinity); // when a finger or mouse last went down or up on it
  const fired = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!asking) return undefined;
    askedAt.current = performance.now(); // now that the new words are on the button
    const over = setTimeout(() => setAsking(false), ASK_FOR);
    return () => clearTimeout(over);
  }, [asking]);

  function confirm() {
    if (fired.current) return;
    fired.current = true;
    onConfirm();
    setTimeout(() => { fired.current = false; }, 400); // the click that ends the hold; and a failed delete can be tried again
  }
  function press(event) {
    if (event.button !== 0 || prefersReducedMotion()) return;
    pointerAt.current = performance.now();
    setHolding(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { setHolding(false); confirm(); }, HOLD_MS);
  }
  function letGo() { clearTimeout(timer.current); setHolding(false); }
  // A finger that slides off the button lets go of it too (the browser keeps sending its moves here).
  function slide(event) {
    if (!holding) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) letGo();
  }
  function click() {
    const pointer = performance.now() - pointerAt.current < 1000;
    if (!pointer || prefersReducedMotion()) { confirm(); return; }
    if (fired.current) return;
    if (!asking) setAsking(true);
    else if (performance.now() - askedAt.current >= ASK_AFTER) confirm();
  }
  const words = `${asking ? 'Press again' : 'Hold'} to ${label.toLowerCase()}`;
  return (
    <button {...rest} type="button" className={`${className} hold-btn${holding ? ' is-holding' : ''}`}
      onPointerDown={press} onPointerMove={slide} onPointerUp={() => { pointerAt.current = performance.now(); letGo(); }} onPointerLeave={letGo} onPointerCancel={letGo}
      onContextMenu={event => { if (holding) event.preventDefault(); }} onClick={click}>
      <span className="hold-btn-fill" aria-hidden="true" />
      <span className="hold-btn-label"><span className="hold-btn-words">{words}<span className="sr-only">, or press Enter</span></span><span className="hold-btn-plain">{label}</span></span>
      <span className="sr-only" role="status">{asking ? words : ''}</span>
    </button>
  );
}
