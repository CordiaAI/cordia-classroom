import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Maximize2, MousePointer2, X } from 'lucide-react';
import AIChatWidget from './AIChatWidget';
import { walkthroughEvent } from '../lib/walkthrough';
import { cursorRunning, useCursorState } from '../lib/agentCursor';
import { closesAfterWalk, isSummonKey, summonLabel } from '../lib/cursorPrompt.mjs';
import { crisisMark } from '../lib/crisisStay.mjs';
import { hasOpenDialog } from '../lib/dialogFocus.mjs';
import { deviceSet, onStudentReset } from '../lib/browserStore.mjs';
import { dropKeptTutorChat, keepTutorChat } from '../lib/tutorKept.mjs';
import { getUserId } from '../lib/api';
import { phoneTutorHref } from '../lib/chats';
import { pageGuideId } from '../lib/shellTools.mjs';
import { shellOnPhone } from '../lib/useNewShell';

// Cordia's cursor, summoned (GLASS.md "The Tutor drawer goes away"): ⌘/ (Ctrl+/ on Windows), or the small glass button,
// opens a small glass prompt on any page. It asks through the same Tutor as the chat home (lib/useTutorChat.js: one crisis
// screen, one queue, one set of limits), and the cursor (lib/agentCursor.js) walks to whatever a reply opens.
// owned: this page has a message box of its own (the chat home, a chat, a class page, the Tutor page). It is the same
// Tutor, so ⌘/ puts the student in that box and there is no button and no second prompt.
// Phones keep the full-screen Tutor: the button opens /tutor, and "Ask why" opens this panel full screen.
const MIN_WIDTH = 320;
const MAX_WIDTH = 520;
const PHONE = '(max-width: 767px)';
const isPhone = () => window.matchMedia(PHONE).matches;

// Any dialog, not only the ones that stack (Search keeps itself off that list).
const dialogOpen = () => hasOpenDialog() || [...document.querySelectorAll('[aria-modal="true"]')].some(element => element.getClientRects().length > 0);

function focusOwnBox() {
  const box = [...document.querySelectorAll('[data-agent-target="composer.input"]')]
    .find(element => element.getClientRects().length > 0 && !element.disabled && !element.closest('[inert]'));
  box?.focus();
}

export default function CursorPrompt({ owned = false, preferredGuideId = '', preferredNoteId = '' }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(400);
  const [keys, setKeys] = useState('');
  const [instant, setInstant] = useState(false); // summoned by the keys: there on the next frame, no motion
  const [focusBox, setFocusBox] = useState(0); // each summon asks the message box for focus once it can take it
  const { running, note } = useCursorState();
  const buttonRef = useRef(null);
  const openerRef = useRef(null);
  const keptRef = useRef(false);
  const shellRef = useRef(null);
  const walkedRef = useRef(null); // crisisMark() when the walk began with the prompt open; null when there was none
  const expectingRef = useRef(false);
  const walkingRef = useRef(false);
  const walkEndedRef = useRef(0);

  useEffect(() => {
    const saved = Number(localStorage.getItem('cordiaTutorWidth'));
    if (saved >= MIN_WIDTH && saved <= MAX_WIDTH) setWidth(saved);
    setKeys(summonLabel(navigator.platform));
  }, []);

  // A page with its own box takes over: the prompt goes, and is closed when the student leaves that page again.
  // That is the app moving on (often the cursor's own walk), not the student closing it: the same chat, and a message they
  // had begun, are there when it is next opened.
  const boxRef = useRef(null);
  const [draft, setDraft] = useState('');
  useEffect(() => { if (!owned) boxRef.current = shellRef.current?.querySelector('textarea') || null; });
  useEffect(() => {
    if (!owned) return;
    setDraft(boxRef.current?.value || ''); // also when it was closed: words wait in a closed prompt too
    if (!open) return;
    keptRef.current = true;
    setOpen(false);
  }, [owned]);
  useEffect(() => onStudentReset(() => { keptRef.current = false; boxRef.current = null; setDraft(''); }), []);

  function summon(byKeys = false) {
    walkthroughEvent('ask');
    // Phones: the chat home on this page's guide (the full Tutor page with the new shell's switch off).
    if (isPhone()) { if (shellOnPhone()) phoneTutorHref(pageGuideId(router.pathname, router.query)).then(href => router.push(href)); else router.push('/tutor'); return; }
    changeOpen(true, { byKeys });
    setFocusBox(count => count + 1);
  }

  useEffect(() => {
    const onKey = event => {
      if (!isSummonKey(event) || event.defaultPrevented) return;
      event.preventDefault(); // Safari's own ⌘/ shows its status bar
      if (dialogOpen()) return; // the dialog has the keyboard, as for every other shortcut (components/Sidebar.js)
      if (owned) { focusOwnBox(); return; }
      if (!open) summon(true);
      else if (running) setFocusBox(count => count + 1); // the key stopped the walk, so the prompt is back: their next words go in it
      else if (shellRef.current?.contains(document.activeElement)) changeOpen(false, { byKeys: true });
      else setFocusBox(count => count + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, owned, running]);

  // The app's own Ask buttons (Ask why, Explain, a study plan's step, files dropped on the page) open it with their message.
  // Focus stays on the button that was pressed.
  useEffect(() => {
    if (owned) return undefined;
    const reveal = () => changeOpen(true);
    const toggle = () => { if (open) changeOpen(false); else { changeOpen(true); setFocusBox(count => count + 1); } };
    window.addEventListener('cordia:tutor-prompt', reveal);
    window.addEventListener('cordia:tutor-toggle', toggle);
    return () => {
      window.removeEventListener('cordia:tutor-prompt', reveal);
      window.removeEventListener('cordia:tutor-toggle', toggle);
    };
  }, [open, owned]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnEscape = event => {
      // An Escape something in front of the prompt already used (a menu closing) is not for the prompt.
      if (event.key !== 'Escape' || event.defaultPrevented || dialogOpen()) return;
      changeOpen(false, { byKeys: true });
    };
    // Clicking empty space closes it; clicking anything you can use keeps it open, so you can work beside it.
    const closeOnEmptyClick = event => {
      const target = event.target;
      if (!(target instanceof Element) || shellRef.current?.contains(target) || dialogOpen()) return;
      if (walkingRef.current || event.timeStamp <= walkEndedRef.current) return; // the click that stopped a walk brings the prompt back
      if (target.closest('button, a, input, textarea, select, label, canvas, [contenteditable="true"], [role="button"], [role="tab"], [role="option"], [role="listbox"], [role="menuitem"], [role="dialog"], [role="separator"], .practice-token')) return;
      changeOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    document.addEventListener('pointerdown', closeOnEmptyClick);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('pointerdown', closeOnEmptyClick);
    };
  }, [open]);

  // While the cursor walks, the prompt is out of its way (is-walking: unseen and takes no clicks, so it can never cover
  // the control the cursor is about to press). Then it closes, keeping the chat, or comes back if the student stopped it, is writing in it,
  // or has an answer to read there: one still on its way, or the 988 reply that ended the walk.
  useEffect(() => {
    if (walkingRef.current && !running) walkEndedRef.current = performance.now();
    walkingRef.current = running;
    if (running) { walkedRef.current = open && !isPhone() ? crisisMark() : null; return; }
    const began = walkedRef.current;
    walkedRef.current = null;
    if (began === null || !open) return;
    const reading = { expecting: expectingRef.current, crisis: crisisMark() !== began };
    if (closesAfterWalk(note, shellRef.current?.querySelector('textarea')?.value, reading)) changeOpen(false, { byCursor: true });
  }, [running]);

  // byCursor: the cursor closed it to show the page (after a walk, or a phone's full-screen panel before one). That is not
  // the student closing it: the same chat, and any draft, is there when it is next opened, the walkthrough does not count
  // it, and focus is left to the walk (lib/agentCursor.js settleArrival).
  function changeOpen(next, { byCursor = false, byKeys = false } = {}) {
    setInstant(byKeys);
    if (next && !open) openerRef.current = document.activeElement;
    if (!next && open && !byCursor) {
      const opener = openerRef.current;
      // The button is hidden while the prompt is open, so it takes focus once it is back.
      setTimeout(() => (opener && opener !== document.body && opener.isConnected ? opener : buttonRef.current)?.focus?.({ preventScroll: true }), 0);
    }
    setOpen(next);
    if (!next && !byCursor) walkthroughEvent('tutor-closed');
    if (!next) keptRef.current = byCursor;
    const keep = next && keptRef.current;
    if (next) keptRef.current = false;
    // One source of truth (M-a): the chat the cursor closed stays the current chat wherever the Tutor next opens: here
    // (keep, above) or the full Tutor page, which reads these. Any other close or open clears them, so a student's own
    // close still starts fresh. Kept for this account only, for an hour at most (lib/tutorKept.mjs).
    if (!next && byCursor) keepTutorChat(getUserId(), shellRef.current?.querySelector('textarea')?.value || '');
    else if (next !== open) dropKeptTutorChat();
    // Told only when it changes: an Ask button pressed while the prompt is open carries on the chat it shows.
    window.dispatchEvent(new CustomEvent('cordia:tutor-visibility', { detail: { open: next, keep: keep || (next && open) } }));
  }

  // The full-size Tutor: its page, or on a phone this conversation on the chat page. The chat and a message begun go with it.
  function openFull(event) {
    changeOpen(false, { byCursor: true });
    keepTutorChat(getUserId(), shellRef.current?.querySelector('textarea')?.value || '');
    if (!shellOnPhone()) return;
    event.preventDefault();
    phoneTutorHref().then(href => router.push(href));
  }

  function changeWidth(next) {
    const clamped = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, next));
    setWidth(clamped);
    deviceSet('local', 'cordiaTutorWidth', String(clamped));
  }

  function startResize(event) {
    event.preventDefault();
    const right = shellRef.current.getBoundingClientRect().right;
    const at = pointerEvent => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, right - pointerEvent.clientX));
    const move = pointerEvent => setWidth(at(pointerEvent));
    const stop = pointerEvent => {
      changeWidth(at(pointerEvent));
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  function resizeWithKeyboard(event) {
    const step = event.shiftKey ? 40 : 10;
    // The handle is on the left edge, so Left makes it wider, as dragging it left does.
    const next = event.key === 'Home' ? MIN_WIDTH
      : event.key === 'End' ? MAX_WIDTH
        : event.key === 'ArrowLeft' ? width + step
          : event.key === 'ArrowRight' ? width - step : null;
    if (next === null) return;
    event.preventDefault();
    changeWidth(next);
  }

  if (owned) return null;
  return (
    <>
      <button ref={buttonRef} type="button" className="c-cordia-btn" hidden={open} onClick={() => summon()} aria-label="Ask Tutor"
        aria-expanded={open} aria-controls="cordia-prompt" aria-keyshortcuts="Meta+/ Control+/" data-spot="nav-tutor">
        <MousePointer2 size={18} strokeWidth={1.75} aria-hidden="true" />
        <span className="c-cordia-btn-label">Tutor</span>
        {keys && <kbd className="c-cordia-btn-keys" aria-hidden="true">{keys}</kbd>}
      </button>
      <div ref={shellRef} className={`cordia-prompt-shell${open ? ' is-open' : ''}${open && running ? ' is-walking' : ''}${instant ? ' is-instant' : ''}`} style={{ '--prompt-width': `${width}px` }}>
        <aside id="cordia-prompt" className="cordia-prompt c-glass" aria-label="Tutor" aria-hidden={!open} inert={!open}>
          <AIChatWidget preferredGuideId={preferredGuideId} preferredNoteId={preferredNoteId} initialPrompt={draft} prompt focusBox={focusBox} onExpecting={yes => { expectingRef.current = yes; }}
            bar={<>
              <Link href="/tutor" className="c-icon-btn" aria-label="Open full page" title="Open full page" onClick={openFull}>
                <Maximize2 size={18} strokeWidth={1.75} aria-hidden="true" />
              </Link>
              <button type="button" className="c-icon-btn" data-spot="tutor-close" data-agent-target="tutor.close" aria-label="Close Tutor" title="Close (Esc)"
                onClick={event => changeOpen(false, { byCursor: !event.nativeEvent.isTrusted && cursorRunning() })}>
                <X size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </>} />
          <div className="cordia-prompt-resize" role="separator" aria-label="Resize" aria-orientation="vertical" aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} aria-valuenow={width} tabIndex={0} onKeyDown={resizeWithKeyboard} onPointerDown={startResize} />
        </aside>
      </div>
    </>
  );
}
