import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Box, ChevronRight, EyeOff, GalleryVerticalEnd, Layers, ListChecks, Sparkles, Tag, X } from 'lucide-react';
import BodyPortal from '../BodyPortal';
import { authOnlyHeaders } from '../../lib/api';
import { modelParts, partAsks, partGroups, partsNear, spotOf } from '../../lib/modelExplorer.mjs';
import { preparedModel } from '../../lib/preparedModels.mjs';
import { KINDS_ALL, cleanSpec } from '../../lib/visualSpec.mjs';

const ICONS = { cards: GalleryVerticalEnd, quiz: ListChecks, model: Box };

const Scene3D = dynamic(() => import('./Scene3D'), { ssr: false, loading: () => <div className="cv-3d cv-3d--fill" aria-hidden="true" /> });

// A 3D model on the whole screen: turn it, click a part (its label or the part itself) and a glass
// panel explains it, with Go deeper and, in the Tutor, flashcards, a quiz or a model of just that
// part. Escape or the close button brings the chat back.
export default function ModelExplorer({ spec: given, label, theme, request = '', start = '', onClose, onAsk = null }) {
  // Checked here as everywhere a renderer gets a spec (lib/visualSpec.mjs).
  const spec = useMemo(() => cleanSpec(given, KINDS_ALL), [given]);
  const parts = modelParts(spec?.scene);
  // A ready-made model with many parts lists them under headings, one open at a time, and says where it comes from.
  const groups = useMemo(() => partGroups(spec?.scene), [spec]);
  const ready = preparedModel(spec?.scene?.model?.id);
  const [open, setOpen] = useState('');
  const [part, setPart] = useState(start);
  // A one-piece scan (a statue) has named points, each with a checked fact, instead of parts.
  const spot = spotOf(spec?.scene, part);
  const word = ready?.spots ? 'detail' : 'part';
  // Picked from the list (or opened on from the card): the model turns to it. Clicked on the model: the view stays put.
  const [find, setFind] = useState(Boolean(start));
  const pick = (name, turn) => { setFind(turn); setPart(name); const home = groups?.find(group => group.parts.includes(name)); if (home) setOpen(home.name); };
  // Hide labels: the model on its own, clean. Held while the explorer is open (a part picked or Go deeper keeps it).
  const [bare, setBare] = useState(false);
  // Each part's explanations, kept while the explorer is open: { [part]: { short, deep, loading, error } }.
  const [notes, setNotes] = useState({});
  const closeRef = useRef(null);
  const panelRef = useRef(null);
  const rootRef = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const before = document.activeElement;
    closeRef.current?.focus();
    const onKey = event => {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return; }
      // Tab stays inside the explorer (it covers the page, so nothing behind it can be reached).
      if (event.key !== 'Tab' || !rootRef.current) return;
      const stops = [...rootRef.current.querySelectorAll('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')].filter(item => item.offsetParent !== null);
      if (!stops.length) return;
      const [first, last] = [stops[0], stops[stops.length - 1]];
      if (!rootRef.current.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);

  const explain = async (name, deeper = false) => {
    const key = deeper ? 'deep' : 'short';
    if (notes[name]?.[key] || notes[name]?.loading === key) return;
    setNotes(all => ({ ...all, [name]: { ...all[name], loading: key, error: '' } }));
    let text = '';
    let paused = false; // the month's AI limit: trying again won't help until it resets
    try {
      const response = await fetch('/api/visual-part', {
        method: 'POST',
        headers: { ...authOnlyHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: spec?.title, alt: [spotOf(spec?.scene, name)?.note, label].filter(Boolean).join(' '), request, part: name, parts: partsNear(spec?.scene, name), deeper }),
      });
      const data = await response.json();
      if (response.ok) text = data?.text || '';
      else paused = data?.detail?.feature === 'ai_budget';
    } catch { /* shown below */ }
    setNotes(all => ({ ...all, [name]: { ...all[name], loading: '', [key]: text, paused, error: text ? '' : paused ? "You've hit this month's AI limit. Explanations work again once it resets." : "Couldn't explain that part just now. Try again." } }));
  };

  useEffect(() => { if (part && !spotOf(spec?.scene, part)) explain(part); }, [part]); // eslint-disable-line react-hooks/exhaustive-deps
  // The button pressed goes away with the view it was in: focus moves to the new view's heading, not the page.
  const headingRef = useRef(null);
  const opened = useRef(false);
  useEffect(() => {
    panelRef.current?.scrollTo?.({ top: 0 });
    if (opened.current) headingRef.current?.focus({ preventScroll: true });
    opened.current = true;
  }, [part]);
  // The open part's label is lit in the model, so the student sees which one the panel is about.
  useEffect(() => {
    const light = () => document.querySelectorAll('.mx .cv-3d-label').forEach(tag => tag.classList.toggle('is-active', Boolean(part) && tag.dataset.part === part));
    light();
    // The model's labels may still be on their way (three.js loading, or the scene rebuilding): lit as they come.
    const again = setInterval(light, 500);
    return () => clearInterval(again);
  }, [part]);

  if (!spec || spec.kind !== 'scene3d') return null;
  const note = notes[part] || {};
  const asks = part ? partAsks(part, spec.title, spot?.note) : [];
  const paragraphs = text => String(text || '').split(/\n\s*\n/).map(item => item.trim()).filter(Boolean);

  return (
    <BodyPortal>
      <div className={'mx' + (bare ? ' is-bare' : '')} ref={rootRef} role="dialog" aria-modal="true" aria-label={`${spec.title || 'Model'}, full screen`}>
        <div className="mx-stage">
          <Scene3D scene={spec.scene} label={label} theme={theme} onPart={name => pick(name, false)} part={part} find={find} fill />
        </div>
        <header className="mx-top">
          <p className="mx-title">{spec.title || 'Model'}</p>
          <button type="button" className="c-chip mx-labels" onClick={() => setBare(on => !on)}>
            {bare ? <Tag size={16} strokeWidth={1.75} aria-hidden="true" /> : <EyeOff size={16} strokeWidth={1.75} aria-hidden="true" />}
            {/* Both words sit in one cell so the button keeps the wider one's width; the unseen one is out of the name too. */}
            <span className="mx-labels-text"><span className={bare ? 'is-off' : ''}>Hide labels</span><span className={bare ? '' : 'is-off'}>Show labels</span></span>
          </button>
          <button ref={closeRef} type="button" className="c-icon-btn mx-close" aria-label="Close full screen" title="Close (Esc)" onClick={onClose}>
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </header>
        <aside className={'mx-panel' + (part ? ' is-part' : '')}>
          <div className="mx-body" ref={panelRef} aria-live="polite">
            {!part ? (
              <>
                <p className="mx-kicker"><Layers size={14} strokeWidth={1.75} aria-hidden="true" />{parts.length} {word}{parts.length === 1 ? '' : 's'}</p>
                <p className="mx-lead" ref={headingRef} tabIndex={-1}>{ready?.spots ? 'Pick a detail or its label to learn about it.' : 'Pick a part or its label to learn what it does.'}</p>
                {groups ? groups.map((group, i) => (
                  <section key={group.name} className="mx-group">
                    <button type="button" className="mx-part mx-group-name" aria-expanded={open === group.name} aria-controls={`mx-group-${i}`} onClick={() => setOpen(now => (now === group.name ? '' : group.name))}>
                      <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />{group.name}<span className="mx-count">{group.parts.length}</span>
                    </button>
                    <ul className="mx-parts" id={`mx-group-${i}`} hidden={open !== group.name}>
                      {group.parts.map(name => <li key={name}><button type="button" className="mx-part" onClick={() => pick(name, true)}>{name}</button></li>)}
                    </ul>
                  </section>
                )) : (
                  <ul className="mx-parts">
                    {parts.map(name => <li key={name}><button type="button" className="mx-part" onClick={() => pick(name, true)}>{name}</button></li>)}
                  </ul>
                )}
                {ready?.work ? (
                  <dl className="mx-work">
                    {[['Artist', ready.work.artist], ['Date', ready.work.date], ['Material', ready.work.material], ['Location', ready.work.location], ['Scanned from', ready.work.scanOf]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
                  </dl>
                ) : null}
                {ready ? (
                  <div className="mx-about">
                    <p>{ready.simplified}</p>
                    <p>Model: <a href={ready.credit.sourceUrl} target="_blank" rel="noreferrer">{ready.credit.title}</a>{ready.work ? ', ' : ' by '}{ready.credit.author}, <a href={ready.credit.licenceUrl} target="_blank" rel="noreferrer">{ready.credit.licence}</a>. {ready.credit.changed}</p>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <button type="button" className="mx-back" onClick={() => setPart('')}><ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />{ready?.spots ? 'All details' : 'All parts'}</button>
                <h2 className="mx-name" ref={headingRef} tabIndex={-1}>{part}</h2>
                {note.loading === 'short' && !note.short ? <div className="mx-wait" aria-label="Explaining"><span /><span /><span /></div> : null}
                {spot ? (
                  <>
                    <p className="mx-text">{spot.note}</p>
                    <p className="mx-source">Source: {spot.noteSource.map((url, i) => <span key={url}>{i ? ', ' : ''}<a href={url} target="_blank" rel="noreferrer">{new URL(url).hostname.replace(/^www\./, '')}</a></span>)}</p>
                  </>
                ) : null}
                {paragraphs(note.short).map((text, i) => <p key={`s${i}`} className="mx-text">{text}</p>)}
                {note.deep ? <div className="mx-deep">{paragraphs(note.deep).map((text, i) => <p key={`d${i}`} className="mx-text">{text}</p>)}</div> : null}
                {note.loading === 'deep' ? <div className="mx-wait" aria-label="Going deeper"><span /><span /><span /></div> : null}
                {note.error ? <p className="mx-error" role="alert">{note.error}{!note.paused && <> <button type="button" className="mx-retry" onClick={() => explain(part, Boolean(note.short || spot))}>Try again</button></>}</p> : null}
                {(note.short || spot) && !note.deep && !note.paused ? (
                  <button type="button" className="c-btn c-btn--sm c-btn--primary mx-deeper" disabled={note.loading === 'deep'} onClick={() => explain(part, true)}><Sparkles aria-hidden="true" />Go deeper</button>
                ) : null}
              </>
            )}
          </div>
          {part && onAsk ? (
            <div className="mx-study">
              <p className="mx-kicker">Study this {word}</p>
              {asks.map(item => {
                const Icon = ICONS[item.key];
                return (
                  <button key={item.key} type="button" className="mx-part mx-ask" onClick={() => { onAsk(item.text, item.make ? { make: item.make } : undefined); onClose(); }}>
                    <Icon size={16} strokeWidth={1.75} aria-hidden="true" />{item.label}
                  </button>
                );
              })}
            </div>
          ) : null}
        </aside>
      </div>
      <style jsx global>{`
        .mx { position: fixed; inset: 0; z-index: 400; display: grid; grid-template-columns: minmax(0, 1fr) 360px; background: var(--glass-fill); -webkit-backdrop-filter: blur(48px) saturate(140%); backdrop-filter: blur(48px) saturate(140%); animation: mx-in 200ms var(--ease) both; }
        /* The page behind goes once the explorer is in: on sharp screens its text showed faintly through the frost. */
        body:has(> .mx) #__next, body:has(> * > .mx) #__next { visibility: hidden; transition: visibility 0s linear 200ms; }
        @keyframes mx-in { from { opacity: 0; } to { opacity: 1; } }
        .mx-stage { position: relative; min-width: 0; min-height: 0; display: grid; padding: 64px 16px 16px; }
        .cv-3d--fill { aspect-ratio: auto; max-height: none; height: 100%; border-radius: var(--r-panel); }
        .mx-top { position: absolute; left: 0; right: 360px; top: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px 0 28px; pointer-events: none; }
        .mx-title { margin: 0; color: var(--ink); font: 650 var(--fs-17, 1.0625rem)/1.3 var(--font-sans); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .mx-labels { pointer-events: auto; flex: none; margin-left: auto; min-height: 36px; display: inline-flex; align-items: center; gap: 6px; padding: 0 14px 0 12px; -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); font: 500 var(--fs-13)/1 var(--font-sans); }
        .mx-labels svg { flex: none; }
        .mx-labels-text { display: inline-grid; }
        .mx-labels-text > span { grid-area: 1 / 1; }
        .mx-labels-text > .is-off { visibility: hidden; }
        /* Hide labels: every name tag and its leader line go; a part still opens on a click, and turning, zoom and motion carry on. */
        /* A ready-made model zoomed past the frame, or its shadow, fades out at the edges instead of being cut off. */
        .cv-3d--fill[data-ready] .cv-3d-canvas { -webkit-mask: linear-gradient(transparent, black 28px, black calc(100% - 28px), transparent), linear-gradient(to right, transparent, black 28px, black calc(100% - 28px), transparent); -webkit-mask-composite: source-in; mask: linear-gradient(transparent, black 28px, black calc(100% - 28px), transparent), linear-gradient(to right, transparent, black 28px, black calc(100% - 28px), transparent); mask-composite: intersect; }
        .cv-3d--fill[data-ready] .cv-3d-canvas:focus-visible { -webkit-mask: none; mask: none; }
        .mx .cv-3d-labels { transition: opacity 160ms var(--ease), visibility 0s linear 0s; }
        .mx.is-bare .cv-3d-labels { opacity: 0; visibility: hidden; transition: opacity 160ms var(--ease), visibility 0s linear 160ms; }
        .mx-close { pointer-events: auto; background: var(--glass-fill-strong); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-shadow-rest); }
        .mx-panel { margin: 16px 16px 16px 0; padding: 20px; min-height: 0; overflow: hidden; border-radius: var(--r-panel); background: var(--glass-fill); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-shadow); display: flex; flex-direction: column; gap: 12px; }
        .mx-kicker { margin: 0; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font: 600 var(--fs-12, 0.75rem)/1.4 var(--font-sans); letter-spacing: .02em; text-transform: uppercase; }
        .mx-lead { margin: 0; color: var(--ink); font: 500 var(--fs-15, 0.9375rem)/1.5 var(--font-sans); }
        .mx-parts { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
        .mx-part { width: 100%; text-align: left; padding: 10px 12px; border: 0; border-radius: var(--r-row); background: transparent; color: var(--ink); font: 500 var(--fs-14, 0.875rem)/1.35 var(--font-sans); cursor: pointer; transition: background-color 120ms var(--ease); }
        .mx-part:hover, .mx-part:focus-visible { background: color-mix(in srgb, var(--olive) 12%, transparent); outline: none; }
        .mx-group { display: grid; gap: 2px; margin-bottom: -10px; }
        .mx-group .mx-parts[hidden] { display: none; }
        .mx-group .mx-parts { padding-left: 24px; }
        .mx-group-name { min-height: 40px; display: flex; align-items: center; gap: 8px; font-weight: 600; }
        .mx-group-name svg { flex: none; color: var(--muted); transition: transform 160ms var(--ease); }
        .mx-group-name[aria-expanded="true"] svg { transform: rotate(90deg); }
        .mx-count { margin-left: auto; color: var(--muted); font: 500 var(--fs-13)/1 var(--font-sans); font-variant-numeric: tabular-nums; }
        .mx-about { display: grid; gap: 6px; margin-top: 14px; color: var(--muted); font: 400 var(--fs-13)/1.5 var(--font-sans); }
        .mx-about p, .mx-source { margin: 0; }
        .mx-source { color: var(--muted); font: 400 var(--fs-13)/1.5 var(--font-sans); }
        .mx-work { display: grid; gap: 6px; margin: 14px 0 0; font: 400 var(--fs-14, 0.875rem)/1.45 var(--font-sans); }
        .mx-work div { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 12px; }
        .mx-work dt { color: var(--muted); }
        .mx-work dd { margin: 0; color: var(--ink); }
        .mx-about a, .mx-source a { color: var(--ink); font-weight: 500; text-decoration: none; white-space: nowrap; border-radius: 4px; transition: color 120ms var(--ease); }
        .mx-about a:focus-visible, .mx-source a:focus-visible { outline: 2px solid var(--focus-glow); outline-offset: 2px; }
        @media (hover: hover) { .mx-about a:hover, .mx-source a:hover { color: var(--olive); } }
        .mx-back { align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px 6px 8px; margin: -4px 0 0 -8px; border: 0; border-radius: var(--r-pill); background: transparent; color: var(--muted); font: 500 var(--fs-13)/1.3 var(--font-sans); cursor: pointer; }
        .mx-back:hover, .mx-back:focus-visible { color: var(--ink); background: color-mix(in srgb, var(--olive) 10%, transparent); outline: none; }
        .mx-name { margin: 0; color: var(--ink); font: 650 var(--fs-20, 1.25rem)/1.25 var(--font-sans); text-wrap: balance; }
        .mx-text { margin: 0; color: var(--ink); font: 400 var(--fs-15, 0.9375rem)/1.6 var(--font-sans); }
        .mx-name:focus, .mx-lead:focus { outline: none; }
        .mx-deep { display: grid; gap: 12px; padding-top: 12px; border-top: 1px solid var(--hairline); }
        .mx-wait { display: grid; gap: 8px; padding: 4px 0; }
        .mx-wait span { display: block; height: 12px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--ink) 8%, transparent); animation: mx-shine 1.2s ease-in-out infinite; }
        .mx-wait span:nth-child(2) { width: 88%; animation-delay: .1s; }
        .mx-wait span:nth-child(3) { width: 62%; animation-delay: .2s; }
        @keyframes mx-shine { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }
        .mx-error { margin: 0; color: var(--muted); font: 500 var(--fs-13)/1.4 var(--font-sans); }
        .mx-retry { padding: 0; border: 0; background: none; color: var(--ink); font: inherit; font-weight: 600; cursor: pointer; }
        .mx-deeper { align-self: flex-start; }
        .mx-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 12px; margin: -4px -8px; padding: 4px 8px; }
        .mx-study { flex: none; display: grid; gap: 2px; padding-top: 12px; border-top: 1px solid var(--hairline); }
        .mx-study .mx-kicker { padding: 0 12px 4px; }
        .mx-ask { display: flex; align-items: center; gap: 10px; }
        .mx-ask svg { color: var(--muted); flex: none; }
        .cv-3d-label.is-active { color: var(--ink); background: color-mix(in srgb, var(--olive) 26%, var(--glass-fill-strong)); box-shadow: var(--glass-shadow-rest), 0 0 0 2px color-mix(in srgb, var(--olive) 55%, transparent); }
        @media (max-width: 760px) {
          .mx { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1fr) auto; }
          .mx-stage { padding: 60px 8px 8px; }
          .mx-top { right: 0; padding: 12px 12px 0 20px; }
          .mx-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; line-height: 1.2; }
          .mx-panel { margin: 0 8px 8px; max-height: 50vh; padding: 16px; }
          .mx-study { grid-template-columns: repeat(auto-fit, minmax(88px, 1fr)); }
          .mx-study .mx-kicker { grid-column: 1 / -1; }
          .mx-ask { flex-direction: column; gap: 4px; padding: 8px 4px; text-align: center; font-size: var(--fs-13); }
          .mx-panel:not(.is-part) .mx-parts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 760px), (pointer: coarse) { .mx-labels { min-height: 40px; } }
        @media (pointer: coarse) { .mx-parts .mx-part, .mx-group-name { min-height: 44px; } }
        @media (prefers-reduced-motion: reduce) { .mx, .mx-wait span { animation: none; } .mx .cv-3d-labels, .mx.is-bare .cv-3d-labels, .mx-group-name svg { transition: none; } }
      `}</style>
    </BodyPortal>
  );
}
