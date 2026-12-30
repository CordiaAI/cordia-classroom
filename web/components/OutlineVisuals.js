import { useCallback, useEffect, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';
import HighlightMenu, { useTextSelection } from './HighlightMenu';
import { ArrowDown, ArrowUp, GripVertical, Layers, Maximize2, MessageCircle, Shapes, Trash2, X } from 'lucide-react';
import { apiErrorMessage, authOnlyHeaders } from '../lib/api';
import { toasts } from '../lib/toasts';
import { readUserValue, writeUserValue } from '../lib/userStore';
import { walkthroughEvent } from '../lib/walkthrough';
import NapkinVisual from './NapkinVisual';
import { visualContent } from '../lib/visualText';

// Visuals in a guide's Outline: highlight text, press Visualize, a Napkin visual appears right
// beside that line; the one the student keeps stays there. Kept visuals are saved through /api/guide-visuals, or in this browser until the
// guide_visuals table exists.

const localKey = guideId => `guideVisuals:${guideId}`;
// Widths the server can't keep yet (before the width column exists), by visual id.
const sizesKey = guideId => `guideVisualSizes:${guideId}`;
export const MIN_WIDTH = 30;

export function useGuideVisuals(guideId) {
  const [visuals, setVisuals] = useState([]);
  const [stored, setStored] = useState(true);
  const shownGuide = useRef(guideId);
  useEffect(() => { shownGuide.current = guideId; }, [guideId]);

  useEffect(() => {
    if (!guideId) return undefined;
    let active = true;
    setVisuals(readUserValue(localKey(guideId), []));
    fetch(`/api/guide-visuals?guideId=${encodeURIComponent(guideId)}`, { headers: authOnlyHeaders() })
      .then(response => response.json())
      .then(data => {
        if (!active) return;
        if (data?.stored && Array.isArray(data.visuals)) {
          setStored(true);
          const sizes = readUserValue(sizesKey(guideId), {});
          const withSizes = data.visuals.map(visual => (visual.width == null && sizes[visual.id] ? { ...visual, width: sizes[visual.id] } : visual));
          setVisuals([...withSizes, ...readUserValue(localKey(guideId), [])]);
        } else setStored(false);
      })
      .catch(() => { if (active) setStored(false); });
    return () => { active = false; };
  }, [guideId]);

  const saveLocal = useCallback(next => writeUserValue(localKey(guideId), next.filter(item => item.local)), [guideId]);

  const keep = useCallback(async visual => {
    let saved = null;
    if (stored) {
      const data = await fetch('/api/guide-visuals', {
        method: 'POST',
        headers: { ...authOnlyHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ guideId, ...visual }),
      }).then(response => response.json()).catch(() => null);
      if (data?.stored && data.visual) saved = data.visual;
    }
    if (!saved) saved = { ...visual, id: `local-${Date.now()}`, local: true };
    setVisuals(current => {
      const next = [...current, saved];
      saveLocal(next);
      return next;
    });
    walkthroughEvent('visual-added');
  }, [guideId, stored, saveLocal]);

  // Gone at once; if the server could not remove it, it comes back where it was and the student is told.
  const remove = useCallback(async visual => {
    let place = 0;
    setVisuals(current => {
      place = current.findIndex(item => item.id === visual.id);
      const next = current.filter(item => item.id !== visual.id);
      saveLocal(next);
      return next;
    });
    if (visual.local) return;
    const data = await fetch('/api/guide-visuals', {
      method: 'DELETE',
      keepalive: true,
      headers: { ...authOnlyHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ guideId, id: visual.id }),
    }).then(response => response.json()).catch(() => null);
    if (data?.removed) return;
    toasts.problem(apiErrorMessage(data?.detail, "That visual wasn't deleted. Check your connection, then try again."));
    if (shownGuide.current === guideId) setVisuals(current => (current.some(item => item.id === visual.id) ? current : [...current.slice(0, place), visual, ...current.slice(place)]));
  }, [guideId, saveLocal]);

  // Moves a visual to another line ({ anchor, section }) and/or resizes it ({ width }, % of the column).
  const update = useCallback(async (visual, changes) => {
    setVisuals(current => {
      const next = current.map(item => (item.id === visual.id ? { ...item, ...changes } : item));
      saveLocal(next);
      return next;
    });
    if (visual.local) return;
    const data = await fetch('/api/guide-visuals', {
      method: 'PATCH',
      headers: { ...authOnlyHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ guideId, id: visual.id, ...changes }),
    }).then(response => response.json()).catch(() => null);
    if ('width' in changes) {
      const sizes = readUserValue(sizesKey(guideId), {});
      if (data?.widthStored) delete sizes[visual.id];
      else if (changes.width == null) delete sizes[visual.id];
      else sizes[visual.id] = changes.width;
      writeUserValue(sizesKey(guideId), sizes);
    }
  }, [guideId, saveLocal]);

  return { visuals, keep, update, remove };
}

// The block (heading, point or line) a node sits in, inside the editable page.
export function blockOf(node, root) {
  let el = node?.nodeType === 1 ? node : node?.parentElement;
  while (el && el !== root) {
    if (/^(LI|H[1-6]|P)$/.test(el.tagName) || el.parentElement === root) return el;
    el = el.parentElement;
  }
  return null;
}

// The text of the section a block is in: its heading and everything up to the next heading.
export function sectionTextOf(block, root) {
  if (!block || !root) return '';
  let top = block;
  while (top.parentElement && top.parentElement !== root) top = top.parentElement;
  let start = top;
  while (start.previousElementSibling && !/^H[1-6]$/.test(start.tagName)) start = start.previousElementSibling;
  const parts = [];
  for (let el = start; el; el = el.nextElementSibling) {
    if (el !== start && /^H[1-6]$/.test(el.tagName)) break;
    parts.push(el.innerText || el.textContent || '');
  }
  return parts.join('\n').trim();
}

// The block whose own text holds the start of `anchor` (a point's text, not its sub-points'), so
// a kept visual finds its line again.
export const ownText = el => [...el.childNodes].filter(n => !(n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName))).map(n => n.textContent).join('');
const squash = text => String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
// A highlight across several lines starts (or ends) partway into one of them, so a line counts when
// the highlight starts with its text, or it holds the highlight's first words. A short line that
// merely appears somewhere inside the highlight ("Alpha Tau Omega" in an earlier list) doesn't.
export function findAnchorBlock(root, anchor, { end = false } = {}) {
  const all = squash(anchor);
  const want = end ? all.slice(-50) : all.slice(0, 60);
  if (!root || !want) return null;
  const blocks = [...root.querySelectorAll('li, h1, h2, h3, p')].map(el => ({ el, text: squash(ownText(el)) })).filter(b => b.text.length > 2);
  const edge = end ? all.slice(-20) : all.slice(0, 20);
  const found = blocks.find(b => b.text.includes(want))
    || blocks.find(b => b.text.length > 8 && (end ? all.endsWith(b.text) : all.startsWith(b.text)))
    || (edge.length >= 12 && blocks.find(b => b.text.includes(edge)));
  return found?.el || closestBlock(blocks.map(b => b.el), end ? all.slice(-160) : all.slice(0, 160)) || null;
}

// After the outline is rewritten the highlighted words may be gone: the line sharing the most
// distinctive words with them (at least two, and a third of the line's) is the visual's line now.
const words = text => new Set(squash(text).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(word => word.length >= 4));
function closestBlock(blocks, anchor) {
  const wanted = words(anchor);
  if (wanted.size < 2) return null;
  let best = null;
  let bestScore = 0;
  for (const el of blocks) {
    const own = words(ownText(el));
    if (!own.size) continue;
    const shared = [...own].filter(word => wanted.has(word)).length;
    const score = shared + shared / own.size;
    if (shared >= 2 && shared / own.size >= 1 / 3 && score > bestScore) { best = el; bestScore = score; }
  }
  return best;
}

// The highlight menu over the Outline (components/HighlightMenu.js, one glass bar): Visualize leads,
// because drawing a visual beside the line is what the Outline's highlight is for; then Make card and Ask (Ask
// covers what Explain did: both went to the Tutor).
export function useOutlineSelection(rootRef) {
  return useTextSelection(rootRef, { minLength: 3 });
}

const OUTLINE_ITEMS = [
  { kind: 'visualize', label: 'Visualize', Icon: Shapes, target: 'guide.highlight.visualize' },
  { kind: 'card', label: 'Make card', Icon: Layers, spot: 'make-card', target: 'guide.highlight.card' },
  { kind: 'ask', label: 'Ask', Icon: MessageCircle, spot: 'highlight-ask', target: 'guide.highlight.ask' },
];

// rootRef: the outline page (the reading column the menu stays inside). The section the highlight is in goes
// with it, for Visualize.
export function OutlineSelectMenu({ selection, rootRef, onAction, onDismiss }) {
  const act = kind => {
    const root = rootRef.current;
    const picked = { text: selection.text, section: sectionTextOf(blockOf(selection.anchorNode, root), root) };
    window.getSelection()?.removeAllRanges();
    onAction(kind, picked);
  };
  return <HighlightMenu selection={selection} items={OUTLINE_ITEMS} lead="visualize" onAction={act} onDismiss={onDismiss} columnRef={rootRef} />;
}

// The visual being drawn for a highlight: one Napkin version, redrawn up to 3 times to pick from.
export function PendingVisual({ pending, title, onKeep, onCancel }) {
  const text = visualContent(pending.text, pending.section);
  const keep = visual => onKeep({ anchor: pending.text, ...visual });
  return (
    <div className="ov-pending">
      <div className="ov-pending-head">
        <span className="c-meta ov-quote">“{pending.text.length > 90 ? pending.text.slice(0, 90) + '…' : pending.text}”</span>
        <button type="button" className="c-icon-btn" aria-label="Cancel visual" onClick={onCancel}><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
      </div>
      <NapkinVisual
        key={pending.key}
        text={text}
        context={title}
        auto
        useLabel="Keep this"
        name="outline-visual"
        onUse={visual => keep({ url: visual.url, alt: visual.alt || '', theme: visual.theme || 'light' })}
      />
      <OutlineVisualStyle />
    </div>
  );
}

// A visual the student kept: opens full size, moves to another line (drag the grip, or the
// up/down buttons) and resizes (drag the corner handle, or arrow keys on it).
export function KeptVisual({ visual, onRemove, onMove, onDragStart, onResize }) {
  const [enlarged, setEnlarged] = useState(false);
  const [width, setWidth] = useState(visual.width || null);
  const figureRef = useRef(null);
  useEffect(() => { setWidth(visual.width || null); }, [visual.width]);
  useEffect(() => {
    if (!enlarged) return undefined;
    const onKey = event => { if (event.key === 'Escape') setEnlarged(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enlarged]);

  const clampWidth = value => Math.round(Math.min(100, Math.max(MIN_WIDTH, value)));
  // Drag the corner: the width follows the pointer, as a % of the column, and is saved on release.
  function startResize(event) {
    event.preventDefault();
    event.stopPropagation();
    const figure = figureRef.current;
    const column = figure?.parentElement?.getBoundingClientRect().width || 1;
    const startX = event.clientX;
    const startPx = figure?.getBoundingClientRect().width || column;
    let latest = width || 100;
    const move = moveEvent => {
      latest = clampWidth(((startPx + moveEvent.clientX - startX) / column) * 100);
      setWidth(latest);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      onResize?.(visual, latest);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  function resizeKey(event) {
    const step = { ArrowLeft: -10, ArrowDown: -10, ArrowRight: 10, ArrowUp: 10 }[event.key];
    if (event.key === 'Home' || event.key === 'End' || step) {
      event.preventDefault();
      const next = event.key === 'Home' ? MIN_WIDTH : event.key === 'End' ? 100 : clampWidth((width || 100) + step);
      setWidth(next);
      onResize?.(visual, next);
    }
  }

  const art = <img className={`ov-img ov-${visual.theme === 'dark' ? 'dark' : 'light'}`} src={visual.url} alt={visual.alt || 'Visual'} loading="lazy" draggable={false} />;
  return (
    <figure ref={figureRef} className={'ov-kept' + (width ? ' is-sized' : '')} style={width ? { width: `${width}%` } : undefined}>
      <button type="button" className="ov-open" aria-label="Open visual full size" onClick={() => setEnlarged(true)}>{art}</button>
      <div className="ov-tools">
        {onDragStart && <button type="button" className="c-icon-btn ov-grip" aria-label="Drag to move this visual to another line" title="Drag to move" onPointerDown={event => onDragStart(visual, event)}><GripVertical size={16} strokeWidth={1.75} aria-hidden="true" /></button>}
        {onMove && <button type="button" className="c-icon-btn ov-step" aria-label="Move visual up a line" title="Move up a line" onClick={() => onMove(visual, -1)}><ArrowUp size={16} strokeWidth={1.75} aria-hidden="true" /></button>}
        {onMove && <button type="button" className="c-icon-btn ov-step" aria-label="Move visual down a line" title="Move down a line" onClick={() => onMove(visual, 1)}><ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" /></button>}
        <button type="button" className="c-icon-btn" aria-label="Open visual full size" title="Full size" onClick={() => setEnlarged(true)}><Maximize2 size={16} strokeWidth={1.75} aria-hidden="true" /></button>
        <button type="button" className="c-icon-btn" aria-label="Delete visual" title="Delete visual" onClick={() => onRemove(visual)}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" /></button>
      </div>
      {onResize && (
        <span
          className="ov-resize"
          role="slider"
          tabIndex={0}
          aria-label="Visual size"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={100}
          aria-valuenow={width || 100}
          aria-valuetext={`${width || 100}% wide`}
          title="Drag to resize"
          onPointerDown={startResize}
          onKeyDown={resizeKey}
          onDoubleClick={() => { setWidth(null); onResize?.(visual, null); }}
        />
      )}
      {enlarged && (
        <BodyPortal>
          <div className="c-scrim ov-zoom" onClick={() => setEnlarged(false)} role="dialog" aria-modal="true" aria-label="Visual">
            <div className="ov-zoom-art">{art}</div>
            <button type="button" className="c-icon-btn ov-zoom-close" aria-label="Close" onClick={() => setEnlarged(false)}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </div>
        </BodyPortal>
      )}
      <OutlineVisualStyle />
    </figure>
  );
}

function OutlineVisualStyle() {
  return (
    <style jsx global>{`
      .ov-pending { display: grid; gap: 8px; padding: 12px; border: 1px solid var(--line); border-radius: var(--r-row); background: var(--surface-card, var(--card)); box-shadow: var(--shadow-float); }
      .ov-pending-head { display: flex; align-items: flex-start; gap: 8px; }
      .ov-quote { flex: 1; min-width: 0; font-style: italic; }
      .ov-pending .nv-frame { aspect-ratio: auto; min-height: 260px; max-height: none; padding: 8px; }
      .ov-pending .nv-image { width: 100%; }
      .ov-kept { position: relative; margin: 0; padding: 8px; border: 1px solid var(--hairline, var(--line)); border-radius: var(--r-row); background: var(--surface-card, var(--card)); }
      .ov-img { display: block; width: 100%; height: auto; }
      /* Beside the outline a visual is no taller than the text it was made from (OutlineEditor sets --oe-fit). */
      .oe-side-item .ov-kept .ov-img { max-height: var(--oe-fit, none); object-fit: contain; }
      /* A visual the student sized keeps the size they chose, whatever the text beside it. */
      .oe-side-item .ov-kept.is-sized .ov-img { max-height: none; }
      .ov-kept.is-sized { max-width: 100%; }
      .ov-grip { cursor: grab; touch-action: none; }
      .ov-grip:active { cursor: grabbing; }
      .ov-resize { position: absolute; right: -1px; bottom: -1px; width: 22px; height: 22px; border-radius: 0 0 var(--r-row) 0; cursor: nwse-resize; touch-action: none; opacity: 0; transition: opacity .15s; background: linear-gradient(135deg, transparent 50%, var(--muted) 50%, var(--muted) 58%, transparent 58%, transparent 70%, var(--muted) 70%, var(--muted) 78%, transparent 78%); }
      .ov-kept:hover .ov-resize, .ov-resize:focus-visible { opacity: 1; }
      .ov-resize:focus-visible { outline: 2px solid var(--olive); outline-offset: 2px; }
      .ov-kept.is-moving { z-index: 5; box-shadow: var(--shadow-float); cursor: grabbing; }
      .oe-drop-target { border-radius: 8px; box-shadow: 0 0 0 2px var(--olive); background: var(--olive-tint); }
      .oe-side-item .ov-pending .nv-frame { min-height: 0; max-height: var(--oe-fit, none); }
      .oe-side-item .ov-pending .nv-image { max-height: calc(var(--oe-fit, 100vh) - 16px); object-fit: contain; }
      [data-theme='dark'] .ov-img.ov-light, :root:not([data-theme='dark']) .ov-img.ov-dark { filter: invert(1) hue-rotate(180deg); }
      .ov-open { display: block; width: 100%; padding: 0; border: 0; background: none; color: inherit; cursor: zoom-in; }
      .ov-tools { position: absolute; top: 6px; right: 6px; display: flex; gap: 4px; opacity: 0; transition: opacity .15s; }
      .ov-tools .c-icon-btn { background: var(--card); }
      .ov-kept:hover .ov-tools, .ov-tools:focus-within { opacity: 1; }
      @media (hover: none) { .ov-tools, .ov-resize { opacity: 1; } }
      .ov-zoom { display: grid; place-items: center; padding: 24px; cursor: zoom-out; }
      .ov-zoom-art { width: min(1200px, 100%); max-height: calc(100vh - 48px); overflow: auto; border-radius: var(--r-card); background: var(--paper); padding: 16px; box-shadow: var(--shadow-float); }
      .ov-zoom-art .ov-img { max-height: calc(100vh - 80px); object-fit: contain; }
      .ov-zoom-close { position: fixed; top: 16px; right: 16px; background: var(--card); }
    `}</style>
  );
}
