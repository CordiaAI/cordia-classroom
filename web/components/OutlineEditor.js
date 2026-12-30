import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Heading2, ImageIcon, List, ListIndentIncrease, Mic, Pencil, Undo2 } from 'lucide-react';
import { useDeleteDialog } from './DeleteDialog';
import { apiFetch } from '../lib/api';
import { domToOutline, nestPoints, outlineToHtml, unnestPoints } from '../lib/outlineDoc';
import { prefersReducedMotion } from '../lib/motion';
import { lineForQuestion } from '../lib/outlineTopics.mjs';
import { finishTip } from '../lib/tips';
import useDictation from '../lib/useDictation';
import { walkthroughEvent } from '../lib/walkthrough';
import DictationLine from './DictationLine';
import { KeptVisual, OutlineSelectMenu, PendingVisual, findAnchorBlock, ownText, sectionTextOf, useGuideVisuals, useOutlineSelection } from './OutlineVisuals';

const SAVE_MS = 900;
const FOUND_MS = 4000;
const GAP = 12;
const MIN_FIT = 160;
// Saved versions kept for Undo, newest last.
const UNDO_LIMIT = 50;

// A guide's Outline, which is also where the student's own notes live: the AI's outline (if the
// guide has material) and anything the student types, saved to the guide's notes as they go.
// Highlight text for Visualize, Make card or Ask; a visual appears right beside the
// highlighted line, and the one kept stays there.
// It opens read-only; Edit shows the formatting buttons, Undo and the page's tools, and Done
// goes back to reading. Undo steps back one saved change at a time (a regenerated outline too).
// find: { question, answer } to bring the line that covers it into view and light it for a moment.
// tools: extra toolbar buttons from the page (Regenerate outline on a guide with material).
export default function OutlineEditor({ guide, version = 0, find = null, onSaved, onAction, tools = null, placeholder = 'Type your notes…', readTools = null, narrow = false }) {
  const [askDelete, deleteDialog] = useDeleteDialog();
  const pageRef = useRef(null);
  const gutterRef = useRef(null);
  const saved = useRef(guide.notes || '');
  const timer = useRef(0);
  const [saving, setSaving] = useState('');
  // Empty notes open ready to type; anything written opens for reading.
  const [editing, setEditing] = useState(() => !(guide.notes || '').trim());
  const history = useRef([]);
  const [canUndo, setCanUndo] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(null); // { key, text, section }
  const [selection, setSelection, dismissSelection] = useOutlineSelection(pageRef);
  const visuals = useGuideVisuals(guide.id);
  const hasSide = Boolean(pending || visuals.visuals.length);

  // The page is filled once per guide (and after the outline is rewritten); typing then owns it.
  useEffect(() => {
    if (!pageRef.current) return;
    if (spot.current) { spot.current = null; setHeard(''); stopMic(); } // the line being dictated into is going away
    // A rewritten outline (same guide) can be undone like any other change.
    if (version && saved.current !== (guide.notes || '')) remember(saved.current);
    pageRef.current.innerHTML = outlineToHtml(guide.notes || '');
    saved.current = guide.notes || '';
  }, [guide.id, version]);
  useEffect(() => { history.current = []; setCanUndo(false); }, [guide.id]);

  useEffect(() => {
    if (!find || !pageRef.current) return undefined;
    const all = lines();
    const line = all[lineForQuestion(all.map(ownText), find)];
    if (!line) return undefined;
    line.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    line.classList.add('oe-found');
    const done = setTimeout(() => line.classList.remove('oe-found'), FOUND_MS);
    return () => { clearTimeout(done); line.classList.remove('oe-found'); };
  }, [find?.at]);

  // The first highlight does what "Highlight to explain" teaches (lib/tips.js), so that tip closes for good.
  useEffect(() => { if (selection && !editing) { walkthroughEvent('selection'); finishTip('highlight'); } }, [selection, editing]);

  function remember(notes) {
    history.current = [...history.current, notes].slice(-UNDO_LIMIT);
    setCanUndo(true);
  }

  async function save() {
    const notes = domToOutline(pageRef.current);
    if (notes === saved.current) return;
    setSaving('Saving…');
    const data = await apiFetch(`/guides/${guide.id}`, { method: 'PATCH', body: JSON.stringify({ title: guide.title, notes }) });
    if (data?.guide) {
      remember(saved.current);
      saved.current = notes;
      setDirty(domToOutline(pageRef.current) !== notes);
      onSaved?.(notes);
      setSaving('Saved');
      walkthroughEvent('note-written');
    } else setSaving('Not saved. Keep typing to try again.');
  }

  // Dictation: the words go into one text node at the caret (lib/useDictation fills a plain text box, so `heard` is
  // that box). Typing while the mic is on stops it and keeps what was heard.
  const [heard, setHeard] = useState('');
  const spot = useRef(null); // { node, lead, tail }
  const { Recognition, listening, interim, error: micError, toggle: toggleMic, abort: stopMic } = useDictation({ text: heard, setText: setHeard });
  useLayoutEffect(() => {
    if (!spot.current || !heard) return;
    const { node, lead, tail } = spot.current;
    node.nodeValue = lead + heard + tail;
    changed();
  }, [heard]);
  useEffect(() => {
    if (listening || !spot.current) return;
    const { node, tail } = spot.current;
    spot.current = null;
    setHeard('');
    if (node.nodeValue && pageRef.current?.contains(node)) getSelection().collapse(node, node.nodeValue.length - tail.length);
    else node.remove();
  }, [listening]);

  function dictate() {
    if (listening) { toggleMic(); return; }
    const page = pageRef.current;
    const picked = getSelection();
    let range = picked.rangeCount ? picked.getRangeAt(0) : null;
    if (!range || !page.contains(range.commonAncestorContainer) || range.commonAncestorContainer === page) {
      // No caret in a line: at the end of the last one.
      range = document.createRange();
      range.selectNodeContents([...page.querySelectorAll('li, h2, p')].pop() || page);
      range.collapse(false);
    }
    page.focus({ preventScroll: true });
    if (!range.collapsed) { // after selected words, never over them: the mic may hear nothing
      const first = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement).closest('li, h2, p');
      if (!range.endOffset && first) { // a whole line ends at the next one's start
        const details = [...first.childNodes].findIndex(node => /^[UO]L$/.test(node.nodeName));
        range.setEnd(first, details < 0 ? first.childNodes.length : details);
      }
      range.collapse(false);
    }
    const start = range.startContainer;
    const line = (start.nodeType === 1 ? start : start.parentElement).closest('li, h2, p, div');
    const beside = (from, to) => { const part = document.createRange(); part.selectNodeContents(line); if (from) part.setStart(...from); if (to) part.setEnd(...to); return part.toString(); };
    const before = beside(null, [start, range.startOffset]);
    const after = beside([start, range.startOffset]);
    const node = document.createTextNode('');
    range.insertNode(node);
    spot.current = { node, lead: /\S$/.test(before) ? ' ' : '', tail: /^\S/.test(after) ? ' ' : '' };
    setHeard('');
    toggleMic({ start: 0, end: 0 });
  }

  // Tab nests a point under the one above it, Shift+Tab brings it back. Escape first lets Tab leave the page, so the
  // keyboard is never stuck in it.
  const tabLeaves = useRef(false);
  function onKeyDown(event) {
    if (event.key === 'Escape') { tabLeaves.current = true; return; }
    if (event.key === 'Shift') return;
    const leaving = tabLeaves.current;
    tabLeaves.current = false;
    if (event.key !== 'Tab' || leaving || event.ctrlKey || event.metaKey || event.altKey || !editing) return;
    const points = pickedPoints();
    if (!points.length) return; // a heading or a plain line: Tab moves on as usual
    event.preventDefault();
    nest(points, event.shiftKey);
  }

  // The points the caret or the selection is in, in page order. A point counts for its own line, not for its details.
  function pickedPoints() {
    const picked = getSelection();
    if (!picked.rangeCount || !pageRef.current?.contains(picked.getRangeAt(0).commonAncestorContainer)) return [];
    const range = picked.getRangeAt(0);
    const closest = node => (node.nodeType === 1 ? node : node.parentElement)?.closest('li');
    const ends = [closest(range.startContainer), closest(range.endContainer)];
    return [...pageRef.current.querySelectorAll('li')].filter(point => ends.includes(point) || (range.intersectsNode(point) && !ends.some(end => end && point.contains(end))));
  }

  // Moving a line's element drops the selection, so it is put back (a line that lost its details holds fewer places).
  function nest(points, out = false) {
    const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
    if (!(out ? unnestPoints(points) : nestPoints(points))) return;
    const place = (node, offset) => [node, Math.min(offset, node.nodeType === 1 ? node.childNodes.length : node.length)];
    getSelection().setBaseAndExtent(...place(anchorNode, anchorOffset), ...place(focusNode, focusOffset));
    onInput();
  }

  function onInput() {
    if (listening) { spot.current = null; setHeard(''); stopMic(); }
    changed();
  }

  function changed() {
    setDirty(true);
    setSaving('');
    clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_MS);
  }
  useEffect(() => () => { clearTimeout(timer.current); if (pageRef.current && domToOutline(pageRef.current) !== saved.current) save(); }, [guide.id]);

  // Undo: put back the version saved before the last change, and save that.
  async function undo() {
    stopMic();
    clearTimeout(timer.current);
    const current = domToOutline(pageRef.current);
    // Unsaved typing is the last change: undo goes back to what was last saved.
    const previous = current !== saved.current ? saved.current : history.current[history.current.length - 1];
    if (previous === undefined) return;
    if (current === saved.current) history.current = history.current.slice(0, -1);
    setCanUndo(history.current.length > 0);
    pageRef.current.innerHTML = outlineToHtml(previous);
    setSaving('Saving…');
    const data = await apiFetch(`/guides/${guide.id}`, { method: 'PATCH', body: JSON.stringify({ title: guide.title, notes: previous }) });
    setDirty(false);
    if (data?.guide) { saved.current = previous; onSaved?.(previous); setSaving('Undone'); }
    else setSaving('Not saved. Try again.');
  }

  function finishEditing() {
    stopMic();
    clearTimeout(timer.current);
    save();
    setEditing(false);
  }

  function format(kind) {
    pageRef.current?.focus();
    if (kind === 'heading') document.execCommand('formatBlock', false, 'h2');
    else if (kind === 'indent' && pickedPoints().length) { nest(pickedPoints()); return; }
    else document.execCommand('insertUnorderedList');
    onInput();
  }

  function onMenu(kind, picked) {
    setSelection(null);
    if (kind === 'visualize') setPending({ key: Date.now(), text: picked.text, section: picked.section });
    else onAction?.(kind, picked.text);
  }

  // The lines a visual can sit by, in page order.
  const lines = () => [...(pageRef.current?.querySelectorAll('li, h1, h2, h3, p') || [])].filter(el => ownText(el).trim());
  const anchorTo = block => ({ anchor: ownText(block).replace(/\s+/g, ' ').trim().slice(0, 600), section: sectionTextOf(block, pageRef.current).slice(0, 500) });

  // Up or down one line (the keyboard way to move a visual).
  function moveBy(visual, step) {
    const all = lines();
    const at = all.indexOf(findAnchorBlock(pageRef.current, visual.anchor));
    const target = all[Math.max(0, Math.min(all.length - 1, (at < 0 ? 0 : at) + step))];
    if (target && target !== all[at]) visuals.update(visual, anchorTo(target));
  }

  // Drag a visual by its grip: it follows the pointer, the line under the pointer lights up, and
  // on release the visual moves to that line.
  function startMove(visual, event) {
    event.preventDefault();
    const item = event.currentTarget.closest('.oe-side-item');
    const figure = item?.querySelector('.ov-kept');
    if (!item || !pageRef.current) return;
    const startY = event.clientY;
    const current = findAnchorBlock(pageRef.current, visual.anchor);
    let target = null;
    figure?.classList.add('is-moving');
    const mark = block => {
      if (target === block) return;
      target?.classList.remove('oe-drop-target');
      target = block;
      target?.classList.add('oe-drop-target');
    };
    const move = moveEvent => {
      item.style.transform = `translateY(${moveEvent.clientY - startY}px)`;
      // The line nearest the pointer, by height on the page.
      let best = null;
      let distance = Infinity;
      for (const block of lines()) {
        const box = block.getBoundingClientRect();
        const d = moveEvent.clientY < box.top ? box.top - moveEvent.clientY : moveEvent.clientY > box.bottom ? moveEvent.clientY - box.bottom : 0;
        if (d < distance) { best = block; distance = d; }
      }
      mark(best);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      item.style.transform = '';
      figure?.classList.remove('is-moving');
      const chosen = target;
      mark(null);
      if (chosen && chosen !== current) visuals.update(visual, anchorTo(chosen));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // Each visual sits by its line: beside it on wide screens (pushed down to the line, never over
  // the one above), and on narrow screens right under it, with room opened below the line.
  const items = [
    ...visuals.visuals.map(visual => ({ key: visual.id, anchor: visual.anchor, visual })),
    ...(pending ? [{ key: 'pending', anchor: pending.text, pending }] : []),
  ];
  function place() {
    const page = pageRef.current;
    const gutter = gutterRef.current;
    if (!page) return;
    for (const block of page.querySelectorAll('[data-oe-gap]')) { block.style.marginBottom = ''; block.removeAttribute('data-oe-gap'); }
    if (!gutter) return;
    const side = !narrow && window.matchMedia('(min-width: 1100px)').matches;
    const nodes = [...gutter.children].filter(node => node.dataset.anchor !== undefined);
    const blocks = nodes.map(node => findAnchorBlock(page, node.dataset.anchor));
    // Each visual fits the height of the lines it was made from (never under MIN_FIT, to stay readable).
    nodes.forEach((node, index) => {
      const first = blocks[index];
      const last = findAnchorBlock(page, node.dataset.anchor, { end: true });
      const top = first?.getBoundingClientRect().top;
      const bottom = Math.max(first?.getBoundingClientRect().bottom || 0, last?.getBoundingClientRect().bottom || 0);
      if (first) node.style.setProperty('--oe-fit', `${Math.max(MIN_FIT, Math.round(bottom - top))}px`);
      else node.style.removeProperty('--oe-fit');
    });
    // A visual whose line can't be found at all stays at the top, never pushed under the others.
    const order = nodes.map((node, index) => index).sort((x, y) => (blocks[x] && blocks[y] ? (blocks[x].compareDocumentPosition(blocks[y]) & 4 ? -1 : 1) : blocks[x] ? 1 : blocks[y] ? -1 : x - y));
    if (side) {
      const top = gutter.getBoundingClientRect().top;
      let floor = 0;
      for (const [position, index] of order.entries()) {
        const node = nodes[index];
        Object.assign(node.style, { position: '', top: '', order: String(position) });
        const wanted = blocks[index] ? blocks[index].getBoundingClientRect().top - top : floor;
        const want = Math.max(wanted, floor);
        node.style.marginTop = `${want - floor}px`;
        floor = want + node.offsetHeight + GAP;
      }
      return;
    }
    // Narrow: open a gap under each line and lay its visuals into it.
    const box = gutter.parentElement.getBoundingClientRect();
    const gaps = new Map();
    for (const index of order) {
      const block = blocks[index] || page.firstElementChild;
      if (!block) continue;
      const node = nodes[index];
      const before = gaps.get(block) || 0;
      gaps.set(block, before + node.offsetHeight + GAP);
      block.setAttribute('data-oe-gap', '');
      block.style.marginBottom = `${gaps.get(block) + GAP}px`;
      node.dataset.before = String(before);
    }
    for (const index of order) {
      const block = blocks[index] || page.firstElementChild;
      if (!block) continue;
      const node = nodes[index];
      Object.assign(node.style, { position: 'absolute', marginTop: '0', top: `${block.getBoundingClientRect().bottom - box.top + GAP + Number(node.dataset.before || 0)}px` });
    }
  }
  // Re-place when the page, or any visual (an image finishing loading), changes size.
  const observer = useRef(null);
  useLayoutEffect(() => {
    place();
    if (observer.current && gutterRef.current) for (const node of gutterRef.current.children) observer.current.observe(node);
  });
  useEffect(() => {
    if (!hasSide) return undefined;
    let frame = 0;
    observer.current = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); });
    if (pageRef.current) observer.current.observe(pageRef.current);
    if (gutterRef.current) for (const node of gutterRef.current.children) observer.current.observe(node);
    window.addEventListener('resize', place);
    return () => { cancelAnimationFrame(frame); observer.current.disconnect(); observer.current = null; window.removeEventListener('resize', place); if (pageRef.current) for (const block of pageRef.current.querySelectorAll('[data-oe-gap]')) { block.style.marginBottom = ''; block.removeAttribute('data-oe-gap'); } };
  }, [hasSide, narrow]);

  return (
    <div className={'oe' + (hasSide ? ' has-side' : '') + (narrow ? ' is-narrow' : '')}>
      {editing ? (
        <div className="oe-tools" role="toolbar" aria-label="Notes formatting">
          <button type="button" className="c-btn c-btn--quiet c-btn--sm" onMouseDown={event => event.preventDefault()} onClick={() => format('heading')}><Heading2 size={16} strokeWidth={1.75} aria-hidden="true" /><span className="oe-word">Heading</span></button>
          <button type="button" className="c-btn c-btn--quiet c-btn--sm" onMouseDown={event => event.preventDefault()} onClick={() => format('list')}><List size={16} strokeWidth={1.75} aria-hidden="true" /><span className="oe-word">Bullet</span></button>
          <button type="button" className="c-btn c-btn--quiet c-btn--sm" onMouseDown={event => event.preventDefault()} onClick={() => format('indent')}><ListIndentIncrease size={16} strokeWidth={1.75} aria-hidden="true" /><span className="oe-word">Detail</span></button>
          <button type="button" className="c-btn c-btn--quiet c-btn--sm" onMouseDown={event => event.preventDefault()} onClick={undo} disabled={!canUndo && !dirty} aria-label="Undo last change"><Undo2 size={16} strokeWidth={1.75} aria-hidden="true" /><span className="oe-word">Undo</span></button>
          {Recognition && <button type="button" className="c-btn c-btn--quiet c-btn--sm oe-mic" aria-pressed={listening} onMouseDown={event => event.preventDefault()} onClick={dictate}><Mic size={16} strokeWidth={1.75} aria-hidden="true" /><span className="oe-word">Dictate</span></button>}
          {tools}
          <span className="c-spacer" />
          <span className="c-meta oe-status" role="status">{saving}</span>
          <button type="button" className="c-btn c-btn--primary c-btn--sm" onMouseDown={event => event.preventDefault()} onClick={finishEditing}><Check size={16} strokeWidth={1.75} aria-hidden="true" />Done</button>
        </div>
      ) : (
        // With Source here too, the tip hangs under this row: above the page it would cover the buttons.
        <div className="oe-tools oe-tools--read" data-tip={readTools ? 'highlight' : undefined}>
          <span className="c-spacer" />
          <span className="c-meta oe-status" role="status">{saving}</span>
          {readTools}
          <button type="button" className="c-btn c-btn--secondary c-btn--sm" data-agent-target="guide.edit-outline" onClick={() => { setEditing(true); setSaving(''); requestAnimationFrame(() => pageRef.current?.focus()); }}><Pencil size={16} strokeWidth={1.75} aria-hidden="true" />Edit</button>
        </div>
      )}
      <div className="oe-main">
        {editing && <DictationLine available={Boolean(Recognition)} listening={listening} interim={interim} error={micError} />}
        <div
          ref={pageRef}
          className={'oe-page c-study' + (editing ? ' is-editing' : '')}
          contentEditable={editing}
          suppressContentEditableWarning
          role={editing ? 'textbox' : undefined}
          aria-multiline={editing ? 'true' : undefined}
          aria-label={editing ? 'Outline and notes' : undefined}
          data-placeholder={editing ? placeholder : 'No notes yet. Press Edit to write some.'}
          data-spot="note-new"
          data-tip={readTools && !editing ? undefined : 'highlight'}
          aria-description={editing ? 'Tab nests a point, Shift+Tab brings it back. Press Escape, then Tab, to leave.' : undefined}
          onInput={onInput}
          onKeyDown={onKeyDown}
          onBlur={() => { clearTimeout(timer.current); save(); }}
        />
      </div>
      {hasSide && (
        <aside ref={gutterRef} className="oe-side" aria-label="Visuals">
          {items.map(item => (
            <div key={item.key} data-anchor={item.anchor || ''} className="oe-side-item">
              {item.pending
                ? <PendingVisual pending={item.pending} title={guide.title} onCancel={() => setPending(null)} onKeep={async visual => { setPending(null); await visuals.keep(visual); }} />
                : <KeptVisual visual={item.visual} onRemove={visual => askDelete({ title: 'Delete this visual?', item: { icon: ImageIcon, name: visual.alt || 'Visual' }, message: "This can't be undone.", onConfirm: () => visuals.remove(visual) })} onMove={moveBy} onDragStart={startMove} onResize={(visual, width) => visuals.update(visual, { width })} />}
            </div>
          ))}
        </aside>
      )}
      {/* Not while writing: selecting there is for Heading, Bullet and Detail, and the menu would sit over them. */}
      <OutlineSelectMenu selection={editing ? null : selection} rootRef={pageRef} onAction={onMenu} onDismiss={dismissSelection} />
      {deleteDialog}
      <style jsx>{`
        .oe { position: relative; display: grid; gap: 12px 28px; align-items: start; }
        /* The Edit / formatting bar spans the outline and its visuals, so Edit and Done sit at the far right. */
        .oe-tools { grid-column: 1 / -1; }
        .oe.has-side { grid-template-columns: minmax(0, 1fr) minmax(320px, 46%); }
        .oe-main { display: grid; gap: 12px; min-width: 0; }
        .oe-tools { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin: -8px 0 0 -12px; }
        .oe-status { font-size: 0.8125rem; }
        .oe-tools :global(.oe-mic[aria-pressed='true']) { color: var(--olive-ink); background: var(--olive-tint); }
        .oe-tools--read { margin-top: -8px; }
        /* Writing: the box spans the card under the toolbar (reading keeps the 68ch measure). */
        .oe-page.is-editing { max-width: none; box-shadow: 0 0 0 1px var(--line); border-radius: var(--r-input); padding: 12px; margin: -12px; }
        .oe-side { position: relative; display: flex; flex-direction: column; min-width: 0; }
        .oe-side-item + .oe-side-item { margin-top: ${GAP}px; }
        /* One word longer than the column breaks inside it; without this it widens every line past the card (cut off on phones). */
        .oe-page { min-width: 0; overflow-wrap: anywhere; min-height: 240px; outline: none; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-content: start; }
        .oe-page:empty::before { content: attr(data-placeholder); color: var(--muted); }
        .oe-page :global(h2) { display: flex; gap: 12px; align-items: baseline; margin: 20px 0 0; font: 600 1.25rem/1.3 var(--font-sans); letter-spacing: 0; counter-increment: oe-section; }
        .oe-page :global(h2:first-child) { margin-top: 0; }
        .oe-page :global(h2) { scroll-margin-top: calc(var(--bar-h) + 24px); outline: none; }
        .oe-page :global(.oe-found) { border-radius: 8px; background: var(--olive-tint); box-shadow: 0 0 0 6px var(--olive-tint); }
        .oe-page :global(:is(li, p, h2)) { transition: background var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
        .oe-page :global(h2::before) { content: counter(oe-section); flex: none; display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--olive-tint); color: var(--olive-ink); font: 600 0.8125rem/1 var(--font-sans); user-select: none; }
        .oe-page { counter-reset: oe-section; }
        .oe-page :global(.oe-overview) { margin: 0; padding-bottom: 20px; border-bottom: 1px solid var(--line); font: 400 var(--fs-20, 1.25rem)/1.5 var(--font-sans); color: var(--ink); }
        .oe-page :global(ul) { margin: 0; padding-left: 22px; display: grid; gap: 8px; }
        .oe-page :global(ul ul) { margin-top: 6px; gap: 4px; list-style: circle; color: var(--muted-ink); }
        .oe-page :global(p), .oe-page :global(div) { margin: 0; }
        .oe-page :global(strong) { font-weight: 600; color: var(--ink); }
        /* Beside the Source view the column is as narrow as a phone's: visuals go under their lines there too. */
        .oe.is-narrow.has-side { grid-template-columns: minmax(0, 1fr); }
        .is-narrow .oe-side { position: absolute; inset: 0; pointer-events: none; }
        .is-narrow .oe-side-item { left: 0; right: 0; pointer-events: auto; }
        .is-narrow .oe-side-item + .oe-side-item { margin-top: 0; }
        .oe-main :global(.dictation-slot) { margin: 0 0 12px; }
        /* Phone: the writing buttons are their icons, so they stay on one row. */
        @media (max-width: 767px) {
          .oe-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
          .oe-tools :global(.c-btn:has(> .oe-word)) { width: 44px; padding: 0; gap: 0; }
          .oe-tools:not(.oe-tools--read) .oe-status { order: 1; flex: 1 0 100%; height: 1.25rem; line-height: 1.25rem; padding-left: 12px; } /* its own line, so saving never moves the page */
        }
        @media (max-width: 1099px) {
          .oe.has-side { grid-template-columns: minmax(0, 1fr); }
          .oe-side { position: absolute; inset: 0; pointer-events: none; }
          .oe-side-item { left: 0; right: 0; pointer-events: auto; }
          .oe-side-item + .oe-side-item { margin-top: 0; }
        }
      `}</style>
    </div>
  );
}
