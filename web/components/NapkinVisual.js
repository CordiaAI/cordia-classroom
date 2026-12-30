import { useEffect, useRef, useState } from 'react';
import SpecVisual from './visuals/SpecVisual';
import { Download, Layers, Maximize2, RefreshCw, Sparkles } from 'lucide-react';
import { DETAILED_UNITS, KINDS_2D, cleanSpec } from '../lib/visualSpec.mjs';
import { modelParts, spotOf } from '../lib/modelExplorer.mjs';
import ModelExplorer from './visuals/ModelExplorer';
import { authOnlyHeaders, openUpgrade } from '../lib/api';
import CrisisReply from './CrisisReply';
import CordiaLoader from './CordiaLoader';
import { crisisShown, whileScreening } from '../lib/crisisStay.mjs';
import { cardAccount, crisisArrived } from '../lib/crisisCard.mjs';
import { onStudentReset } from '../lib/browserStore.mjs';
import { currentTheme } from './MermaidDiagram';

export const VISUAL_ERROR = "Couldn't make a visual. Try again.";
// New drawings a student can ask for after the first (the server holds the same cap).
const MAX_REDRAWS = 3;
// Why a visual didn't draw, in words a student can act on.
const REASONS = {
  not_configured: "Visuals aren't set up yet.",
  rate_limited: 'Visuals are busy. Try again in a minute.',
  timeout: 'That took too long. Try again.',
  napkin_error: 'Napkin turned this one down. Try again.',
  model_error: "That one didn't come out right. Try again.",
  stream_cut: 'The connection dropped while drawing. Try again.',
  render_error: "That one didn't draw. Try again.",
  ai_saver: "You're near this month's AI limit, so this is a simpler visual instead of a detailed model.",
  ai_paused: "You've hit this month's AI limit, so this is a simple diagram.",
  no_credits: "Visuals are paused for now. We're on it.",
  no_visuals: "There wasn't enough here to draw. Try a longer passage.",
  download_failed: "That one didn't come through. Try again.",
  downgraded: `A detailed model uses ${DETAILED_UNITS} visuals and you have fewer left this month, so this is the basic one.`,
  partial: 'This model ran out of time, so some parts are missing. Regenerate to build it again.',
};

// "3 atoms" for a molecule (its sticks and angle arc aren't parts a student counts), else "12 parts".
function partCount(scene) {
  if (scene.model) { const names = modelParts(scene); return `${names.length} ${spotOf(scene, names[0]) ? 'detail' : 'part'}${names.length === 1 ? '' : 's'}`; }
  const atoms = scene.objects.length && scene.objects.every(item => String(item.color).startsWith('el-'));
  const count = atoms ? scene.objects.length : scene.objects.length + scene.links.length;
  return `${count} ${atoms ? 'atom' : 'part'}${count === 1 ? '' : 's'}`;
}

// While a model is built: the part going on now, and how many are up.
function buildingLine(live) {
  const named = [...live.objects].reverse().find(item => item.label)?.label || '';
  return `Building the 3D model · ${partCount(live)}${named ? ` · ${named}` : ''}`;
}

// Visuals left this month, shared by every NapkinVisual on the page.
let usageCache = null;
let usagePromise = null;
const usageListeners = new Set();
// Visuals left belong to the account: gone on sign-out and on an account change (L-4).
onStudentReset(() => { usageCache = null; usagePromise = null; usageListeners.forEach(listener => listener(null)); });
export const napkinUsageSnapshot = () => usageCache; // tests (tests/qa/privacy-check.cjs)
function setUsage(next) {
  usageCache = next;
  usageListeners.forEach(listener => listener(next));
}
function loadUsage() {
  if (!usagePromise) {
    usagePromise = fetch('/api/visual', { headers: authOnlyHeaders() })
      .then(response => (response.ok ? response.json() : null))
      .catch(() => null)
      .then(data => { setUsage(data); return data; });
  }
  return usagePromise;
}
export { loadUsage as loadVisualUsage }; // tests (tests/qa/privacy-check.cjs)
export function useVisualUsage() {
  const [usage, setLocal] = useState(usageCache);
  useEffect(() => {
    usageListeners.add(setLocal);
    loadUsage();
    return () => usageListeners.delete(setLocal);
  }, []);
  return usage;
}

// One visual from /api/visual. A slow (Napkin) drawing answers "pending"; keep asking with its
// ticket (the server stops at 3 minutes). Keeps the shared "visuals left" count current.
// onEvent gets a Claude visual's progress while it is written ({ type: 'start' | 'part' | 'retry' });
// the answer then ends like any other.
export async function requestVisual({ text, context = '', theme = 'light', redraw = 0, request = '', detail = 'basic', allow3d = false, onSlow, onEvent, signal }) {
  const ask = resume => fetch('/api/visual', {
    method: 'POST',
    signal,
    headers: { ...authOnlyHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, context, theme, stream: true, ...(request ? { request } : {}), ...(detail === 'detailed' ? { detail } : {}), ...(allow3d ? { allow3d } : {}), ...(redraw ? { redraw } : {}), ...(resume ? { resume } : {}) }),
  });
  const read = async response => {
    if (!/ndjson/.test(response.headers.get('content-type') || '') || !response.body) {
      return { status: response.status, data: await response.json().catch(() => ({})) };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = null;
    const take = line => {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'done') done = event;
      else onEvent?.(event);
    };
    for (;;) {
      const { value, done: ended } = await reader.read();
      if (ended) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(take);
    }
    take(buffer + decoder.decode());
    if (!done) return { status: 200, data: { status: 'fallback', reason: 'stream_cut' } };
    const { type, httpStatus, ...data } = done;
    return { status: httpStatus || 200, data };
  };
  // The student's own words are screened by the server before it answers at all: no page opens until then, or once it says crisis.
  const cardAt = cardAccount();
  const first = async () => {
    const response = await ask();
    if (request && !/ndjson/.test(response.headers.get('content-type') || '')) {
      if ((await response.clone().json().catch(() => null))?.status === 'crisis') { crisisShown(); crisisArrived(cardAt); }
    }
    return response;
  };
  let { status, data } = await read(await (request ? whileScreening(first()) : first()));
  for (let round = 0; data?.status === 'pending' && data.resume && round < 12; round += 1) {
    onSlow?.();
    ({ status, data } = await read(await ask(data.resume)));
  }
  if (status === 402) setUsage({ ...(usageCache || {}), left: 0, limit: data?.detail?.limit });
  else if (typeof data?.left === 'number') setUsage({ ...(usageCache || {}), left: data.left, limit: data.limit });
  return { status, data };
}

function useTheme() {
  const [theme, setTheme] = useState('light');
  useEffect(() => {
    setTheme(currentTheme());
    const observer = new MutationObserver(() => setTheme(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

export function visualsLeftLabel(usage) {
  if (!usage || typeof usage.left !== 'number') return '';
  return `${usage.left} visual${usage.left === 1 ? '' : 's'} left`;
}

async function saveFile(blob, name) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

async function download(visual, format, name, drawn = '') {
  const svg = drawn || await (await fetch(visual.url)).text();
  const svgBlob = new Blob([svg], { type: 'image/svg+xml' });
  if (format === 'svg') return saveFile(svgBlob, `${name}.svg`);
  const href = URL.createObjectURL(svgBlob);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = href;
    });
    const scale = 2;
    // A drawn visual sizes itself by its viewBox; a stored one by its file.
    const box = (/viewBox="[\d.\-]+[\s,]+[\d.\-]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/.exec(svg) || []).slice(1).map(Number);
    const width = (box[0] || visual.width || image.naturalWidth || 1200) * scale;
    const height = (box[1] || visual.height || image.naturalHeight || 800) * scale;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(image, 0, 0, width, height);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (png) await saveFile(png, `${name}.png`);
  } finally {
    URL.revokeObjectURL(href);
  }
}

// A visual for a piece of study text: Claude's spec drawn in the page (components/visuals), or an
// image (Napkin, or one kept earlier). `fallback()` renders the page's own themed diagram whenever
// there is no visual (not set up, timed out, rate limited, failed).
// auto: start at once (Notes' "Make diagram"); otherwise a "Make visual" button shows.
// request: the student's own words, when they asked for it; allow3d: an interactive 3D scene may be picked;
// detail: 'detailed' when the student asked for more detail (the Tutor model decides), else 'basic'.
// onAsk(text): sends a message to the Tutor (the model explorer's Make flashcards, Quiz me, Model this part).
// spec: a visual the server already built (the Tutor's progress share card, built from the student's own figures with no
// model): shown as it is, with nothing to draw, regenerate or charge.
export default function NapkinVisual({ text, context = '', request = '', detail = 'basic', allow3d = false, fallback, auto = false, onUse, useLabel = 'Use this', name = 'cordia-visual', onAsk = null, spec: given = null, onPhase = null }) {
  // The full-screen model explorer: null, or { part } (the part it opens on; '' for the parts list).
  const [explore, setExplore] = useState(null);
  const usage = useVisualUsage();
  const theme = useTheme();
  const built = given ? cleanSpec(given, KINDS_2D) : null;
  const [state, setState] = useState(() => (built ? { phase: 'ready', fixed: true, visuals: [{ key: 'card-0', spec: built, detail: 'basic' }], alt: built.alt, redraws: 0 } : { phase: 'idle' })); // idle | loading | ready | fallback | limit
  const [index, setIndex] = useState(0);
  // Tells the page where the visual is (the Tutor shows its "Here's a visual" line only once it is drawn).
  useEffect(() => { onPhase?.(state.phase); }, [state.phase]);
  const [used, setUsed] = useState(false);
  const disabled = usage?.enabled === false;
  const autoStarted = useRef('');
  const drawn = useRef(null);
  // Leaving the page (or this message) stops a visual still being drawn, so nobody pays for it.
  const inFlight = useRef(null);
  useEffect(() => () => {
    if (!inFlight.current || inFlight.current.signal.aborted) return;
    inFlight.current.abort();
    autoStarted.current = ''; // mounted again (React's dev double mount): start over
  }, []);

  // The level later drawings keep: More detail moves a model up to 'detailed' for good.
  const level = useRef(detail === 'detailed' ? 'detailed' : 'basic');
  // redraw 0 is the first drawing; 1-3 ask Napkin for a new one, added beside the earlier ones. more:
  // the same model again in detail (planned, then built), added beside the basic one; no redraw is spent.
  async function make(redraw = 0, more = false) {
    const before = level.current;
    if (more) level.current = 'detailed';
    const earlier = (redraw > 0 || more) && state.phase === 'ready' ? state : null;
    // A failed redraw goes back to the versions already made, with the reason under them. A failed More detail
    // also goes back to the basic level, so Regenerate never spends a detailed model's visuals unasked.
    const giveUp = fallbackState => {
      if (more) level.current = before;
      return earlier ? setState({ ...earlier, note: fallbackState.reason || 'error', detail: fallbackState.detail }) : setState(fallbackState);
    };
    setState({ phase: 'loading', redraw });
    if (!earlier) setIndex(0);
    setUsed(false);
    try {
      // A Claude visual reports its progress while it is written; a 3D model is shown as it is built.
      const onEvent = event => setState(current => {
        if (current.phase !== 'loading') return current;
        // Planned (and checked) first, out of sight; then built in front of the student from that plan.
        if (event.type === 'plan') return { ...current, live: { planning: true } };
        if (event.type === 'planned') return { ...current, live: { planned: { kind: event.kind || '', title: event.title || '', parts: event.parts || [] } } };
        if (event.type === 'start') return { ...current, live: { planned: current.live?.planned || null, kind: event.kind, title: event.title, objects: [], links: [], camera: null } };
        if (event.type === 'part' && current.live?.kind === 'scene3d') return { ...current, live: { ...current.live, title: event.title || current.live.title || '', objects: event.objects || [], links: event.links || [], tags: event.tags || [], camera: event.camera, spin: event.spin !== false } };
        if (event.type === 'check') return { ...current, live: { ...current.live, checking: true } };
        if (event.type === 'retry') return { ...current, live: { retry: true, flat: Boolean(event.flat), fix: Boolean(event.fix) } };
        return current;
      });
      inFlight.current?.abort();
      const mine = new AbortController();
      inFlight.current = mine;
      const asked = level.current; // the item keys follow the level asked for, like the frame drawn while it streams
      const { status, data } = await requestVisual({ text, context, request, detail: asked, allow3d, theme: currentTheme(), redraw, onEvent, signal: mine.signal, onSlow: () => setState(current => ({ ...current, phase: 'loading', redraw, slow: true })) });
      if (mine.signal.aborted) return; // a newer request (or leaving) replaced this one
      if (status === 402) {
        const detail = data?.detail || {};
        // Free and Pro students can move up; Academic Weapon is the top, so it just says so.
        if (detail.tier !== 'weapon' && (detail.plan === 'free' || detail.tier)) openUpgrade({ feature: 'visual' });
        if (earlier) giveUp({ reason: 'limit' });
        else setState({ phase: 'limit', pro: detail.plan !== 'free' });
        return;
      }
      // The server screens the student's own typed request (pages/api/visual.js) and answers a crisis with the supportive reply.
      if (data?.status === 'crisis' && data.reply) { setState({ phase: 'crisis', reply: data.reply }); return; }
      if (data?.status === 'ok' && data.visuals?.length) {
        // Fewer visuals left than a detailed model uses: the server drew the basic one (data.downgraded). Asked from
        // More detail, that basic one is already shown when it came from the cache: keep the versions as they were and just say why.
        // A detailed ask that came out flat, or a molecule, is a basic visual (charged 1): Regenerate stays basic.
        if (data.downgraded || data.detail === 'basic') level.current = 'basic';
        if (data.downgraded && data.cached && more && earlier) { setState({ ...earlier, note: data.saver ? 'ai_saver' : 'downgraded' }); return; }
        const made = data.detail === 'detailed' || data.detail === 'basic' ? data.detail : level.current;
        const shown = new Set((earlier?.visuals || []).map(item => item.key));
        // Keys stay unique even when a cached round comes back again (a version is never listed twice under one key).
        const keyOf = at => { const base = `${asked === 'detailed' ? 'd' : ''}${redraw}-${at}`; return shown.has(base) ? `${base}-${shown.size}` : base; };
        const visuals = [...(earlier?.visuals || []), ...data.visuals.map((item, at) => ({ ...item, key: keyOf(at), detail: made }))];
        setState({ phase: 'ready', visuals, alt: data.alt, rendered: data.theme, redraws: redraw, ...(data.partial ? { note: 'partial' } : data.saver ? { note: 'ai_saver' } : data.downgraded ? { note: 'downgraded' } : {}) });
        setIndex(visuals.length - data.visuals.length);
        return;
      }
      giveUp({ phase: 'fallback', reason: data?.reason, detail: typeof data?.detail === 'string' ? data.detail : '', quiet: data?.reason === 'not_configured' && Boolean(fallback) });
    } catch (error) {
      if (error?.name === 'AbortError') return; // stopped on purpose (left the page, or a newer request)
      giveUp({ phase: 'fallback' });
    }
  }

  useEffect(() => {
    if (!auto || !text || state.fixed) return;
    if (disabled) { setState({ phase: 'fallback', reason: 'not_configured', quiet: Boolean(fallback) }); return; }
    // Start drawing at once, once per text (each request is a paid Napkin drawing); the server
    // says if visuals aren't set up or none are left.
    if (autoStarted.current === text) return;
    autoStarted.current = text;
    make();
  }, [auto, text, disabled]);

  // A version that won't draw is dropped; the others stay. With none left it falls back, and
  // Try again asks for a new round (never a cached round that already failed).
  function dropBroken(broken) {
    setState(current => {
      if (current.phase !== 'ready') return current;
      const visuals = current.visuals.filter((_, at) => at !== broken);
      if (!visuals.length) return { phase: 'fallback', reason: 'render_error', retry: (current.redraws || 0) + 1, quiet: false };
      return { ...current, visuals, note: 'render_error' };
    });
    setIndex(at => Math.max(0, at >= broken ? at - 1 : at));
  }

  const left = visualsLeftLabel(usage);
  // More detail needs DETAILED_UNITS of the month's visuals; with fewer left it stays, greyed, saying why.
  const detailFits = typeof usage?.left !== 'number' || usage.left >= DETAILED_UNITS;
  const visual = state.visuals?.[index];

  // While a 3D model is being written its parts are drawn as they come, in the same frame (same key)
  // the finished model then keeps, so it never flashes or jumps.
  const live = state.phase === 'loading' ? state.live : null;
  const building = live?.kind === 'scene3d' && (live.objects.length || live.links.length) ? {
    key: `${level.current === 'detailed' ? 'd' : ''}${state.redraw || 0}-0`,
    spec: { kind: 'scene3d', title: live.title, alt: '', scene: { objects: live.objects, links: live.links, tags: live.tags || [], camera: live.camera || [6, 4, 8], spin: live.spin !== false } },
  } : null;
  // One line above the visual says what is happening, so it is seen first.
  const statusText = state.phase !== 'loading' ? '' : live?.retry
    ? (live.flat ? "The 3D model didn't come together. Drawing a flat diagram instead…" : live.fix ? 'Fixing something the accuracy check found…' : 'Trying that again…')
    : live?.checking ? 'Checking it for accuracy…'
    : live?.planning ? 'Planning the model…'
    : live?.kind === 'scene3d' ? (building ? buildingLine(live) : `Building ${live.title || live.planned?.title || 'the 3D model'}…`)
    : live?.planned && !live.kind ? (live.planned.kind === 'scene3d' ? `Building ${live.planned.title || 'the 3D model'}…` : 'Drawing it…')
    : live?.kind === 'chart' ? 'Drawing the chart…'
    : live?.kind ? 'Drawing the diagram…'
    : state.slow ? 'Still drawing. Detailed visuals can take a minute.'
    : state.redraw ? 'Drawing a new version…'
    : context && onPhase ? `Making ${context}…`
    : allow3d ? 'Working out the best way to show this…' : 'Drawing your visual…';
  // A finished 3D model keeps the line (still, no pulse), so the model doesn't jump up when it's done.
  const readyModel = state.phase === 'ready' && visual?.spec?.kind === 'scene3d' ? visual.spec.scene : null;
  const status = readyModel ? (
    <p className="nv-status is-done"><span className="nv-status-dot" aria-hidden="true" />3D model · {partCount(readyModel)}</p>
  ) : statusText ? (
    <p className="nv-status" role="status" aria-live="polite"><span className="nv-status-dot" aria-hidden="true" />{statusText}</p>
  ) : null;

  if (state.phase === 'crisis') return <CrisisReply text={state.reply} />;

  if (state.phase === 'loading' && !building) {
    return (
      <div className="nv">
        {status}
        <div className="nv-frame nv-frame--loading">
          <div className="nv-wait"><CordiaLoader label="Making a visual" /></div>
        </div>
        <VisualStyle />
      </div>
    );
  }

  const shown = building || (state.phase === 'ready' ? visual : null);
  if (shown) {
    // Never a light visual on a dark page: if the theme changed since it was made, recolour it.
    const inverted = state.rendered && state.rendered !== theme;
    const spec = shown.spec;
    const flat = !spec || spec.kind !== 'scene3d';
    // Kept in an Outline as an image: the stored file, or the drawing as it looks now.
    const keep = () => {
      if (!spec || shown.url) return { ...shown, alt: state.alt, theme: spec ? 'light' : state.rendered };
      const svg = drawn.current?.toSvg?.() || '';
      return svg ? { url: `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`, alt: state.alt, theme } : null;
    };
    return (
      <div className="nv">
        {status}
        <figure className={'nv-frame' + (spec ? ` nv-frame--spec nv-frame--${spec.kind}` : '')}>
          {spec
            // A visual that won't draw falls back like any failed one; Try again asks for a new version.
            ? <SpecVisual key={shown.url || shown.key || index} ref={drawn} spec={spec} alt={state.alt || spec.title} onError={() => (building ? null : dropBroken(index))} onPart={!building && spec.kind === 'scene3d' ? part => setExplore({ part }) : null} />
            : <img className={'nv-image' + (inverted ? ' is-inverted' : '')} src={shown.url} alt={state.alt || 'Diagram'} width={shown.width || undefined} height={shown.height || undefined} />}
        </figure>
        {!building && (<div className="nv-bar">
          {!used && onUse && flat && (
            <button type="button" className="c-btn c-btn--sm c-btn--primary" onClick={() => { const kept = keep(); if (!kept) return; setUsed(true); onUse?.(kept); }}>{useLabel}</button>
          )}
          {state.visuals.length > 1 && !used && (
            <div className="nv-dots" role="group" aria-label="Versions">
              {state.visuals.map((item, dot) => (
                <button key={item.url || item.key || dot} type="button" className={'nv-dot' + (dot === index ? ' is-on' : '')} aria-label={`Version ${dot + 1} of ${state.visuals.length}`} aria-pressed={dot === index} onClick={() => setIndex(dot)} />
              ))}
            </div>
          )}
          <div className="nv-actions">
            {/* A finished 3D model can be built again in detail: planned first, every part, moving. Not a molecule:
                its atoms come from measured geometry, so there is no more detail to add. */}
            {!used && spec?.kind === 'scene3d' && !spec.scene?.measured && !state.visuals.some(item => item.detail === 'detailed' || item.key?.startsWith('d')) && (
              <button type="button" className="c-btn c-btn--sm c-btn--quiet" onClick={() => make(state.redraws || 0, true)} disabled={!detailFits} title={detailFits ? 'Build this model again with every part' : `A detailed model uses ${DETAILED_UNITS} visuals. You have ${usage.left} left this month.`}><Layers aria-hidden="true" />More detail<span className="nv-cost">{detailFits ? ` · uses ${DETAILED_UNITS}` : ` · needs ${DETAILED_UNITS}, ${usage.left} left`}</span></button>
            )}
            {!used && !state.fixed && (state.redraws || 0) < MAX_REDRAWS && (
              <button type="button" className="c-btn c-btn--sm c-btn--quiet" onClick={() => make((state.redraws || 0) + 1)} title={`${MAX_REDRAWS - (state.redraws || 0)} redraw${MAX_REDRAWS - (state.redraws || 0) === 1 ? '' : 's'} left`}><RefreshCw aria-hidden="true" />Regenerate{level.current === 'detailed' && <span className="nv-cost"> · uses {DETAILED_UNITS}</span>}</button>
            )}
            {!flat && spec && <button type="button" className="c-btn c-btn--sm c-btn--quiet" onClick={() => setExplore({ part: '' })}><Maximize2 aria-hidden="true" />Explore</button>}
            {flat && <button type="button" className="c-icon-btn" aria-label="Download SVG" title="Download SVG" onClick={() => download(visual, 'svg', name, spec ? drawn.current?.toSvg?.() : '')}><Download size={18} strokeWidth={1.75} aria-hidden="true" /></button>}
            {flat && <button type="button" className="c-btn c-btn--sm c-btn--quiet" onClick={() => download(visual, 'png', name, spec ? drawn.current?.toSvg?.() : '')}>PNG</button>}
          </div>
        </div>)}
        {explore && spec?.kind === 'scene3d' && (
          <ModelExplorer spec={spec} label={state.alt || spec.title} theme={theme} request={request} start={explore.part} onAsk={onAsk} onClose={() => setExplore(null)} />
        )}
        {!building && state.note && (
          <p className="nv-error" role="alert">
            {state.note === 'limit' ? "You've used this month's visuals." : state.note === 'ai_paused' ? "You've hit this month's AI limit, so nothing new was drawn." : REASONS[state.note] || VISUAL_ERROR}
          </p>
        )}
        <VisualStyle />
      </div>
    );
  }

  return (
    <div className="nv">
      {fallback?.()}
      {state.phase === 'fallback' && !state.quiet && (
        <p className="nv-error" role="alert">
          {state.retry > MAX_REDRAWS ? "That one didn't draw, and there are no redraws left for it." : REASONS[state.reason] || VISUAL_ERROR}
          {state.reason === 'not_configured' && usage?.missing?.length ? ` Missing on the server: ${usage.missing.join(', ')}.` : ''}
        </p>
      )}
      {state.phase === 'limit' && state.pro && <p className="nv-error" role="alert">Limit reached</p>}
      {!disabled && state.phase !== 'limit' && !(auto && state.phase === 'idle') && !(state.retry > MAX_REDRAWS) && (
        <div className="nv-bar">
          <button type="button" className="c-btn c-btn--sm c-btn--secondary" onClick={() => make(state.retry || 0)} disabled={!text}><Sparkles aria-hidden="true" />{state.phase === 'fallback' ? 'Try again' : 'Make visual'}</button>
          {left && <span className="c-meta">{left}</span>}
        </div>
      )}
      <VisualStyle />
    </div>
  );
}

function VisualStyle() {
  return (
    <style jsx global>{`
      .nv { display: grid; gap: 8px; min-width: 0; }
      .nv-frame { margin: 0; display: grid; place-items: center; width: 100%; aspect-ratio: 16 / 10; max-height: 480px; padding: 16px; border: 1px solid var(--hairline); border-radius: var(--r-row); background: var(--surface-card); overflow: hidden; }
      /* Claude's visuals sit on frosted glass (docs/GLASS.md): no white card, no border. */
      .nv-frame--spec { aspect-ratio: auto; max-height: none; min-height: 200px; place-items: stretch; align-content: center; border: 0; background: var(--glass-fill); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-shadow-rest); }
      .nv-frame--scene3d { padding: 0; }
      .nv-frame--loading { border: 0; background: var(--glass-fill); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-shadow-rest); }
      /* What is happening right now, above the visual so it is read first. */
      .nv-status { margin: 0; display: flex; align-items: center; gap: 8px; min-height: 24px; color: var(--ink); font: 500 var(--fs-13)/var(--lh-body) var(--font-sans); font-variant-numeric: tabular-nums; }
      .nv-status-dot { flex: none; width: 8px; height: 8px; border-radius: var(--r-pill); background: var(--olive); animation: nv-pulse 1.4s cubic-bezier(.45, 0, .55, 1) infinite; }
      @keyframes nv-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.75); } }
      .nv-status.is-done { color: var(--muted); }
      .nv-status.is-done .nv-status-dot { animation: none; opacity: .55; }
      @media (prefers-reduced-motion: reduce) { .nv-status-dot { animation: none; } }
      .nv-wait { display: grid; justify-items: center; gap: 12px; text-align: center; }
      .nv-image { display: block; max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; }
      .nv-image.is-inverted { filter: invert(1) hue-rotate(180deg); }
      .nv-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
      .nv-dots { display: inline-flex; gap: 8px; }
      .nv-dot { width: 24px; height: 24px; padding: 0; border: 0; border-radius: var(--r-pill); background: transparent; cursor: pointer; display: grid; place-items: center; }
      .nv-dot::before { content: ''; width: 8px; height: 8px; border-radius: var(--r-pill); background: var(--muted); opacity: .5; }
      .nv-dot.is-on::before { background: var(--olive); opacity: 1; }
      .nv-actions { display: inline-flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
      .nv-cost { color: var(--muted); font-variant-numeric: tabular-nums; }
      .nv-error { margin: 0; color: var(--muted); font: 500 var(--fs-13)/var(--lh-body) var(--font-sans); }
      img.nv-inline { display: block; max-width: 100%; height: auto; margin: 16px 0; border-radius: var(--r-row); }
      [data-theme='dark'] img.nv-inline.nv-light, :root:not([data-theme='dark']) img.nv-inline.nv-dark { filter: invert(1) hue-rotate(180deg); }
    `}</style>
  );
}
