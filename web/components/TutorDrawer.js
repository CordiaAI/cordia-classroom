import { useEffect, useRef, useState } from 'react';
import AIChatWidget from './AIChatWidget';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Maximize2, X } from 'lucide-react';
import { walkthroughEvent } from '../lib/walkthrough';
import { cursorRunning } from '../lib/agentCursor';
import { LOAD_MS, replyLeaving } from '../lib/crisisCard.mjs';
import { deviceSet, studentSet } from '../lib/browserStore.mjs';
import { dropKeptTutorChat, keepTutorChat } from '../lib/tutorKept.mjs';
import { getUserId } from '../lib/api';
import { phoneTutorHref } from '../lib/chats';
import { shellOnPhone } from '../lib/useNewShell';

const MIN_WIDTH = 300;
const MAX_WIDTH = 520;
const OPEN_KEY = 'cordiaTutorOpen';

export default function TutorDrawer({ preferredGuideId = '', preferredNoteId = '' }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(360);
  const toggleRef = useRef(null);
  const openerRef = useRef(null);
  const keptRef = useRef(false);
  const shellRef = useRef(null);

  useEffect(() => {
    const saved = Number(localStorage.getItem('cordiaTutorWidth'));
    if (saved >= MIN_WIDTH && saved <= MAX_WIDTH) setWidth(saved);
    // Phones open the Tutor full-screen, so it never reopens by itself there.
    setOpen(localStorage.getItem(OPEN_KEY) === 'true' && window.matchMedia('(min-width: 768px)').matches);
  }, []);

  useEffect(() => {
    const reveal = () => changeOpen(true);
    window.addEventListener('cordia:tutor-prompt', reveal);
    return () => window.removeEventListener('cordia:tutor-prompt', reveal);
  }, []);

  useEffect(() => {
    // The top bar's Tutor button.
    const toggle = () => changeOpen(!open);
    window.addEventListener('cordia:tutor-toggle', toggle);
    return () => window.removeEventListener('cordia:tutor-toggle', toggle);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = event => {
      // An Escape something in front of the drawer already used (a menu closing) is not for the drawer.
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      changeOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [open]);

  // Reserve space beside the reading window on wide screens.
  useEffect(() => {
    const body = document.body;
    body.classList.toggle('tutor-open', open);
    body.style.setProperty('--tutor-offset', `${width}px`);
    return () => body.classList.remove('tutor-open');
  }, [open, width]);

  // Clicking empty space closes the Tutor; clicking anything you can use (buttons,
  // fields, the drawing board, links) keeps it open so you can work beside it.
  useEffect(() => {
    if (!open) return;
    const closeOnEmptyClick = event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (shellRef.current?.contains(target) || toggleRef.current?.contains(target)) return;
      if (target.closest('button, a, input, textarea, select, label, canvas, [contenteditable="true"], [role="button"], [role="tab"], [role="menuitem"], [role="dialog"], [role="separator"], .practice-token')) return;
      changeOpen(false);
    };
    document.addEventListener('pointerdown', closeOnEmptyClick);
    return () => document.removeEventListener('pointerdown', closeOnEmptyClick);
  }, [open]);

  // byCursor: Cordia's cursor pressed Close Tutor on a phone to show the page (M1). That is not the student closing
  // the Tutor: the same chat (the reply that started the walk, any draft) is there when it is next opened, the
  // walkthrough does not count it, and focus is left to the walk (lib/agentCursor.js settleArrival).
  function changeOpen(next, { byCursor = false } = {}) {
    if (next && !open) openerRef.current = document.activeElement;
    if (!next && open && !byCursor) setTimeout(() => openerRef.current?.focus?.(), 0);
    setOpen(next);
    if (!next && !byCursor) walkthroughEvent('tutor-closed');
    if (!next) keptRef.current = byCursor;
    const keep = next && keptRef.current;
    if (next) keptRef.current = false;
    // One source of truth (M-a): the chat the cursor closed stays the current chat wherever the Tutor next opens:
    // this drawer (keep, above) or the full Tutor page a phone's Tutor bubble opens, which reads these. Any other
    // close or open clears them, so a student's own close still starts fresh.
    // Kept for this account only, for an hour at most (lib/tutorKept.mjs); sign-out clears it.
    if (!next && byCursor) keepTutorChat(getUserId(), shellRef.current?.querySelector('textarea')?.value || '');
    else dropKeptTutorChat();
    studentSet('local', OPEN_KEY, String(next));
    window.dispatchEvent(new CustomEvent('cordia:tutor-visibility', { detail: { open: next, keep } }));
  }

  // The full-size Tutor: its page, or on a phone this conversation on the chat page.
  function openFull(event) {
    replyLeaving({ delay: LOAD_MS }); // a 988 reply that was never saved isn't on that page: it follows them (lib/crisisCard.mjs)
    changeOpen(false);
    keepTutorChat(getUserId());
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
    const move = pointerEvent => {
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - pointerEvent.clientX - 20));
      setWidth(next);
    };
    const stop = pointerEvent => {
      changeWidth(window.innerWidth - pointerEvent.clientX - 20);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  function resizeWithKeyboard(event) {
    const step = event.shiftKey ? 40 : 10;
    const next = event.key === 'Home' ? MIN_WIDTH
      : event.key === 'End' ? MAX_WIDTH
        : event.key === 'ArrowLeft' ? width - step
          : event.key === 'ArrowRight' ? width + step : null;
    if (next === null) return;
    event.preventDefault();
    changeWidth(next);
  }


  return (
    <>
      {open && <button type="button" className="tutor-backdrop" aria-label="Close Tutor" tabIndex={-1} onClick={() => changeOpen(false)} />}
      <div ref={shellRef} className={`tutor-drawer-shell${open ? ' is-open' : ''}`} style={{ '--tutor-width': `${width}px` }}>
      <aside id="cordia-tutor-drawer" className="tutor-drawer c-glass" aria-label="Tutor" aria-hidden={!open} inert={!open}>
        <Link href="/tutor" className="c-icon-btn tutor-expand" aria-label="Open Tutor full page" onClick={openFull}><Maximize2 size={18} strokeWidth={1.75} aria-hidden="true" /></Link>
        <button ref={toggleRef} type="button" className="c-icon-btn tutor-close" data-spot="tutor-close" data-agent-target="tutor.close" aria-label="Close Tutor" onClick={event => changeOpen(false, { byCursor: !event.nativeEvent.isTrusted && cursorRunning() })}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        <AIChatWidget preferredGuideId={preferredGuideId} preferredNoteId={preferredNoteId} />
        <div className="tutor-resize-handle" role="separator" aria-label="Resize Tutor" aria-orientation="vertical" aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} aria-valuenow={width} tabIndex="0" onKeyDown={resizeWithKeyboard} onPointerDown={startResize} />
      </aside>
      </div>
    </>
  );
}
