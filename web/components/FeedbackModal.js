import { useEffect, useRef, useState } from 'react';
import { Check, ImagePlus, Monitor, X } from 'lucide-react';
import BodyPortal from './BodyPortal';
import { useRouter } from 'next/router';
import { apiFetch } from '../lib/api';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import { discardFeedbackImage, uploadFeedbackImage } from '../lib/cardImages';

const MAX_SHOTS = 3;

const categories = [
  ['bug', 'Bug'],
  ['suggestion', 'Suggestion'],
  ['incorrect_content', 'Incorrect study content'],
  ['account_payment', 'Account or payment'],
  ['other', 'Other'],
];

function currentPageContext(router) {
  const value = candidate => Array.isArray(candidate) ? candidate[0] : candidate;
  const guideRoute = ['/guide/[id]', '/practice/[guideId]', '/quiz/[guideId]', '/flashcards/study'].includes(router.pathname);
  return {
    page_path: (router.asPath || '/').split('?', 1)[0].split('#', 1)[0],
    context: {
      guide_id: guideRoute ? value(router.query.guideId || router.query.id) || null : null,
      question_id: value(router.query.questionId) || null,
    },
  };
}

// Background layers split at top-level commas (gradients have commas inside them).
function backgroundLayers(value) {
  const layers = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '(') depth += 1;
    else if (value[i] === ')') depth -= 1;
    else if (value[i] === ',' && depth === 0) { layers.push(value.slice(start, i).trim()); start = i + 1; }
  }
  layers.push(value.slice(start).trim());
  return layers.filter(Boolean);
}

// The glass grain is an inline SVG texture that comes out solid black in a captured picture, so
// it's left off the page while the picture is taken (it's under the panel's scrim) and put back.
function hideGrain() {
  const changed = [];
  for (const el of [document.documentElement, document.body, ...document.body.querySelectorAll('*')]) {
    if (el.closest('[data-feedback-skip]')) continue;
    const image = getComputedStyle(el).backgroundImage;
    if (!image || !image.includes('url("data:image/svg')) continue;
    changed.push([el, el.style.getPropertyValue('background-image'), el.style.getPropertyPriority('background-image')]);
    // Important, so it wins over the glass styles that are themselves !important.
    el.style.setProperty('background-image', backgroundLayers(image).filter(layer => !layer.startsWith('url(')).join(', ') || 'none', 'important');
  }
  return () => changed.forEach(([el, value, priority]) => {
    if (value) el.style.setProperty('background-image', value, priority);
    else el.style.removeProperty('background-image');
  });
}

// The page's backdrop is drawn by <html> and by ::before and ::after layers. A picture of <body> leaves <html> out, so
// it came out see-through, which shows as black, and photos on ::before layers are never loaded into it. While the
// picture is taken, real elements with the same look stand in for those layers.
const BACKDROP_LOOK = ['top', 'right', 'bottom', 'left', 'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'filter', 'opacity', 'transform'];

function standInBackdrop() {
  const layers = [[document.documentElement, '::before'], [document.body, '::before'], [document.body, '::after']];
  const copies = layers.map(([owner, layer]) => {
    const look = getComputedStyle(owner, layer);
    if (look.content === 'none') return null;
    const copy = document.createElement('div');
    for (const name of BACKDROP_LOOK) copy.style.setProperty(name, look.getPropertyValue(name));
    copy.style.position = 'fixed';
    copy.style.zIndex = '-2';
    copy.style.pointerEvents = 'none';
    copy.setAttribute('aria-hidden', 'true');
    return copy;
  }).filter(Boolean);
  const hide = document.createElement('style');
  hide.textContent = 'html::before, body::before, body::after { content: none !important; }';
  document.head.append(hide);
  document.body.prepend(...copies);
  return {
    color: getComputedStyle(document.documentElement).backgroundColor,
    remove: () => { hide.remove(); copies.forEach(copy => copy.remove()); },
  };
}

// A picture of the page behind the panel, as it is on screen. The feedback panel is left out
// (it carries data-feedback-skip). Gives up after 10 seconds.
async function capturePage() {
  const { toBlob } = await import('html-to-image');
  const width = window.innerWidth;
  const height = window.innerHeight;
  const backdrop = standInBackdrop();
  let restore = null;
  try {
    restore = hideGrain();
    const capture = toBlob(document.body, {
      width,
      height,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      backgroundColor: backdrop.color,
      // Everything as it looks now: a copied animation starts over, and the picture would catch its first frame.
      includeStyleProperties: [...getComputedStyle(document.documentElement)].filter(name => !/^(animation|transition)/.test(name)),
      style: { transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)`, transformOrigin: 'top left' },
      filter: node => !(node instanceof HTMLElement && node.dataset.feedbackSkip !== undefined),
    });
    const timeout = new Promise((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 10000));
    const blob = await Promise.race([capture, timeout]);
    if (!blob) throw new Error('empty');
    return new File([blob], 'page.png', { type: 'image/png' });
  } finally {
    restore?.();
    backdrop.remove();
  }
}

// initialCategory / initialMessage: a starting point (e.g. reporting a profile), still editable.
export default function FeedbackModal({ onClose, initialCategory = 'bug', initialMessage = '' }) {
  const router = useRouter();
  const dialogRef = useRef(null);
  const submittingRef = useRef(false);
  const requestIdRef = useRef(null);
  const [message, setMessage] = useState(initialMessage);
  const [category, setCategory] = useState(initialCategory);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  // Screenshots: { id, preview, path, status: 'uploading' | 'ready' | 'failed' }
  const [shots, setShots] = useState([]);
  const [shotError, setShotError] = useState('');
  const fileRef = useRef(null);
  // Uploads must never outlive the draft (feedback 13: three uploaded, one attached, two left in
  // storage). Removed shots, ones removed mid-upload, and every shot of a draft closed unsent are
  // deleted from storage.
  const removedRef = useRef(new Set());
  const shotsRef = useRef(shots);
  shotsRef.current = shots;
  const sentRef = useRef(false);
  useEffect(() => () => {
    if (!sentRef.current) shotsRef.current.forEach(shot => discardFeedbackImage(shot.path));
  }, []);

  const [capturing, setCapturing] = useState(false);

  async function addPageCapture() {
    if (capturing || shots.length >= MAX_SHOTS) return;
    setCapturing(true);
    setShotError('');
    try {
      await addShots([await capturePage()]);
    } catch {
      setShotError("This page couldn't be captured. Add a screenshot instead.");
    } finally {
      setCapturing(false);
    }
  }

  async function addShots(files) {
    const images = [...files].filter(file => file?.type?.startsWith('image/')).slice(0, MAX_SHOTS - shots.length);
    if (!images.length) return;
    setShotError('');
    const added = images.map(file => ({ id: crypto.randomUUID(), preview: URL.createObjectURL(file), path: '', status: 'uploading' }));
    setShots(current => [...current, ...added]);
    await Promise.all(images.map(async (file, index) => {
      const id = added[index].id;
      try {
        const path = await uploadFeedbackImage(file);
        if (removedRef.current.has(id)) { discardFeedbackImage(path); return; }
        setShots(current => current.map(shot => (shot.id === id ? { ...shot, path, status: 'ready' } : shot)));
      } catch (caught) {
        setShots(current => current.filter(shot => shot.id !== id));
        setShotError(caught.message);
      }
    }));
  }

  function removeShot(id) {
    setShots(current => {
      const gone = current.find(shot => shot.id === id);
      removedRef.current.add(id);
      if (gone) { URL.revokeObjectURL(gone.preview); discardFeedbackImage(gone.path); }
      return current.filter(shot => shot.id !== id);
    });
  }

  // Paste a screenshot straight in (Cmd/Ctrl+V) anywhere in the dialog.
  function onPaste(event) {
    const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); addShots(files); }
  }

  // On the dialog stack (lib/useDialogFocus): focus moves in, Tab stays inside, Escape closes, focus goes back to the
  // opener, and only while it is the topmost dialog (the upgrade window can open over it on a plan limit).
  useDialogFocus(dialogRef, onClose);

  async function handleSubmit(event) {
    event.preventDefault();
    const normalizedMessage = message.trim();
    if (!normalizedMessage || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    if (!requestIdRef.current) requestIdRef.current = crypto.randomUUID();

    const data = await apiFetch('/feedback', {
      method: 'POST',
      body: JSON.stringify({
        message: normalizedMessage,
        category,
        ...currentPageContext(router),
        app_version: process.env.NEXT_PUBLIC_APP_VERSION || null,
        client_request_id: requestIdRef.current,
        attachments: shots.filter(shot => shot.status === 'ready').map(shot => shot.path),
      }),
    });

    if (data?.submitted) {
      sentRef.current = true;
      setSubmitted(true);
      window.setTimeout(onClose, 1500);
    } else {
      setError(data?.detail || 'Feedback was not sent. Your draft is still here—please try again.');
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <BodyPortal>
    <div className="feedback-overlay" data-feedback-skip="" onMouseDown={event => {
      if (event.target === event.currentTarget && isTopDialog(dialogRef.current)) onClose();
    }}>
      <section
        ref={dialogRef}
        className="feedback-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        aria-describedby="feedback-description"
        tabIndex={-1}
      >
        {submitted ? (
          <div className="feedback-success" role="status">
            <Check aria-hidden="true" />
            <h2>Feedback sent</h2>
            <p>Thank you for helping improve Cordia Classroom.</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} onPaste={onPaste} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); addShots(event.dataTransfer?.files || []); }}>
            <div className="feedback-heading">
              <div>
                <p className="feedback-kicker">BETA FEEDBACK</p>
                <h2 id="feedback-title">Tell us what you noticed</h2>
                <p id="feedback-description">Short and specific is perfect.</p>
              </div>
              <button type="button" className="c-icon-btn feedback-close" onClick={onClose} aria-label="Close feedback form"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
            </div>

            <label htmlFor="feedback-category">Category</label>
            <select id="feedback-category" className="c-select feedback-select" value={category} onChange={event => setCategory(event.target.value)}>
              {categories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>

            <div className="feedback-message-label">
              <label htmlFor="feedback-message">Message</label>
              <span>{message.length}/2000</span>
            </div>
            <textarea
              id="feedback-message"
              value={message}
              onChange={event => setMessage(event.target.value)}
              placeholder="What happened, or what would make this better?"
              rows={6}
              maxLength={2000}
              required
            />
            <div className="feedback-shots">
              {shots.map(shot => (
                <div key={shot.id} className={'feedback-shot' + (shot.status === 'uploading' ? ' is-uploading' : '')}>
                  {/* A local preview of the file being attached (blob: URL), never a remote address. */}
                  <img src={shot.preview} alt="Attached screenshot" />
                  <button type="button" className="feedback-shot-remove" onClick={() => removeShot(shot.id)} aria-label="Remove screenshot"><X size={14} strokeWidth={2} aria-hidden="true" /></button>
                </div>
              ))}
              {shots.length < MAX_SHOTS && (
                <>
                  <button type="button" className="c-btn c-btn--secondary c-btn--sm feedback-add-shot" onClick={addPageCapture} disabled={capturing} aria-busy={capturing}>
                    <Monitor size={16} strokeWidth={1.75} aria-hidden="true" />{capturing ? 'Capturing…' : 'Capture this page'}
                  </button>
                  <button type="button" className="c-btn c-btn--secondary c-btn--sm feedback-add-shot" onClick={() => fileRef.current?.click()}>
                    <ImagePlus size={16} strokeWidth={1.75} aria-hidden="true" />Add screenshot
                  </button>
                </>
              )}
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={event => { addShots(event.target.files || []); event.target.value = ''; }} />
            </div>
            <p className="feedback-context">Capture this page attaches a picture of the screen behind this panel, without the panel. You can also paste or drop a screenshot. The page's address is included; query details and private tokens are not.</p>
            {shotError && <p className="feedback-error" role="alert">{shotError}</p>}
            {error && <p className="feedback-error" role="alert">{error}</p>}
            <div className="feedback-actions">
              <button type="button" className="c-btn c-btn--secondary feedback-cancel" onClick={onClose}>Cancel</button>
              <button type="submit" className="c-btn c-btn--primary feedback-submit" disabled={submitting || capturing || !message.trim() || shots.some(shot => shot.status === 'uploading')}>
                {submitting ? 'Sending…' : 'Send feedback'}
              </button>
            </div>
          </form>
        )}
      </section>

      <style jsx>{`
        .feedback-overlay { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 20px; background: var(--scrim); }
        .feedback-modal { width: min(540px, 100%); max-height: calc(100vh - 40px); overflow-y: auto; padding: 30px; border: 1px solid var(--line); border-radius:20px; background: var(--lg-panel); -webkit-backdrop-filter: var(--lg-filter); backdrop-filter: var(--lg-filter); border-color: var(--lg-edge); color: var(--ink); box-shadow: var(--lg-highlight), var(--lg-shadow); }
        .feedback-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; margin-bottom: 24px; }
        .feedback-kicker { margin: 0 0 8px; color: var(--olive-ink); font-size: 0.8125rem; font-weight:600; letter-spacing:0; }
        h2 { margin: 0; color: var(--ink); font-size: max(0.8125rem, clamp(1.65rem, 4vw, 2.15rem)); line-height:1.15; letter-spacing:-0.015em; }
        .feedback-heading p:last-child { margin: 9px 0 0; color: var(--text-secondary); font-size:0.9375rem; }
        label { display: block; margin-bottom: 8px; color: var(--ink); font-size: 0.8125rem; font-weight:600; }
        textarea { width: 100%; border: 1px solid var(--line); border-radius:12px; background: var(--surface); color: var(--ink); font: inherit; }
        /* The dropdown is the app's own (c-select): its chevron sits 14px in from the edge. */
        .feedback-select { width: 100%; min-height: 48px; margin-bottom: 20px; }
        textarea { padding: 14px; resize: none; line-height:1.5; }
        textarea::placeholder { color: var(--muted); opacity: 1; }
        .feedback-select:focus-visible, textarea:focus, button:focus-visible { outline: 2px solid var(--olive); outline-offset: 2px; }
        .feedback-shots { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 12px; }
        .feedback-shot { position: relative; width: 72px; height: 72px; border-radius: 12px; overflow: hidden; border: 1px solid var(--line); }
        .feedback-shot img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .feedback-shot.is-uploading img { opacity: .45; }
        .feedback-shot-remove { position: absolute; top: 4px; right: 4px; display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%; background: var(--lg-menu); color: var(--ink); cursor: pointer; }
        .feedback-message-label { display: flex; align-items: center; justify-content: space-between; }
        .feedback-message-label span { color: var(--muted-ink); font-size: 0.8125rem; }
        .feedback-context { margin: 9px 0 0; color: var(--muted-ink); font-size: 0.8125rem; line-height:1.5; }
        .feedback-error { margin: 13px 0 0; color: var(--error); font-size:0.8125rem; font-weight:600; line-height:1.5; }
        .feedback-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 24px; }
        /* Cancel and Send are the app's own secondary and primary buttons, the same height. */
        .feedback-cancel { min-height: 46px; }
        /* The app's primary button: its disabled state keeps a readable label (this one had white
           text on a white fill in dark mode). */
        .feedback-submit { min-height: 46px; }
        .feedback-success { display: grid; justify-items: center; padding: 24px 8px; text-align: center; }
        .feedback-success span { width: 50px; height: 50px; display: grid; place-items: center; border-radius:50%; background: var(--accent-glow); color: var(--olive-ink); font-size:1.25rem; font-weight:600; }
        .feedback-success h2 { margin-top: 16px; }
        .feedback-success p { margin: 9px 0 0; color: var(--text-secondary); }
        @media (max-width: 560px) {
          .feedback-overlay { align-items: end; padding: 0; }
          .feedback-modal { max-height: 92vh; padding: 24px 19px max(24px, env(safe-area-inset-bottom)); border-radius:20px 20px 0 0; }
          .feedback-actions { display: grid; grid-template-columns: 1fr 1fr; }
        }
        @media (prefers-reduced-motion: reduce) { .feedback-overlay, .feedback-modal { animation: none; transition: none; } }
      `}</style>
    </div>
    </BodyPortal>
  );
}
