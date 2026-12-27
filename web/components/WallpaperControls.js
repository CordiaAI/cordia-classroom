import { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import LevelSlider from './LevelSlider';
import { WALL_LINK_EVENT, heldWallLink, holdWallLink, lookSettings, saveLook } from '../lib/theme';
import { toasts, UNDO_MS } from '../lib/toasts';
import { MAX_ZOOM, OWN_BG, wallBlur } from '../lib/wallpaper.mjs';
import { measurePhoto } from '../lib/photoFrost.mjs';
import { colorName, photoKeeper, wallpaperColors } from '../lib/photoColors.mjs';
import { prepareWallpaper, removeWallpaper, uploadWallpaper } from '../lib/wallpaperUpload.js';

// "Your own" background in Make it yours (W1): the tile that adds or picks the photo, and under the tiles while it is
// the background, where it sits (drag it, or arrow keys), how dim it is, Replace and Remove. lib/wallpaper.mjs holds
// the rules; lib/wallpaperUpload.js shrinks and sends the photo; lib/theme.js keeps its signed link on the device.

// image/* rather than a list naming HEIC: an iPhone then hands over its HEIC photos as JPEG (it converts them when
// the page doesn't ask for HEIC by name), and a Mac's Safari can still open a HEIC file itself. Anything else that
// is an image (GIF, SVG) gets a message from lib/wallpaperUpload.js before anything is read.
export const WALLPAPER_ACCEPT = 'image/*';
const NUDGE = 5;
const where = ({ x, y }) => (x === 50 && y === 50 ? 'Centred' : `${x}% across, ${y}% down`);
// Under the photo in the tile and the preview, as on the page: the clouds, if the link can't be read.
const CLOUDS = "url('/classroom-clouds.webp')";

// The link this device holds for the photo, kept fresh: lib/theme.js says when a new one arrives.
export function useWallLink(path) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onLink = () => setTick(tick => tick + 1);
    window.addEventListener(WALL_LINK_EVENT, onLink);
    return () => window.removeEventListener(WALL_LINK_EVENT, onLink);
  }, []);
  return path ? heldWallLink(path) : null;
}

// The file picker, the upload and its state, shared by the tile and the panel.
export function useWallpaperUpload(settings, commit) {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(''); // 'adding' | ''
  const [note, setNote] = useState(''); // an error, shown under the tiles
  const [status, setStatus] = useState(''); // progress, for screen readers only (the tile shows it)
  const [preview, setPreview] = useState(''); // the shrunk photo, shown on the tile while it uploads
  const latest = useRef(settings);
  latest.current = settings;

  const choose = useCallback(() => {
    if (busy) return;
    setNote('');
    inputRef.current?.click();
  }, [busy]);

  const onFile = useCallback(async event => {
    const file = event.target.files?.[0];
    event.target.value = ''; // the same photo can be picked again after an error
    if (!file) return;
    setBusy('adding');
    setNote('');
    setStatus('Adding your photo');
    let objectUrl = '';
    const keepPhoto = photoKeeper();
    try {
      const prepared = await prepareWallpaper(file);
      objectUrl = URL.createObjectURL(prepared.blob);
      setPreview(objectUrl);
      const stats = await measurePhoto(prepared.blob); // here, so the panes are right the moment the photo shows
      const stored = await uploadWallpaper(prepared.blob, latest.current.wallpaper?.path || '');
      holdWallLink(stored.path, stored.url, stored.expiresAt);
      await keepPhoto(stored.path, prepared.blob).catch(() => { /* read from its link when it is asked for */ });
      commit({ ...latest.current, bg: OWN_BG, wallpaper: { path: stored.path, x: 50, y: 50, dim: 0, z: 1, ...stats } });
      setStatus('Your photo is the background');
    } catch (error) {
      setStatus('');
      setNote(error?.message || "The photo didn't upload. Try again.");
    } finally {
      setBusy('');
      setPreview('');
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }, [commit]);

  // Remove takes the photo off at once and offers Undo, like Reset; the file is deleted from storage when the Undo
  // window closes (a newer upload or account deletion removes it too, if the tab closes first).
  const remove = useCallback(() => {
    if (busy) return;
    setNote('');
    const previous = latest.current;
    commit({ ...previous, wallpaper: null, bg: previous.bg === OWN_BG ? 'clouds' : previous.bg });
    setStatus('Photo removed. Clouds is the background');
    toasts.undo({
      title: 'Your photo', verb: 'removed', text: 'Your photo removed', ms: UNDO_MS,
      onUndo: () => { saveLook(previous); window.dispatchEvent(new CustomEvent('cordia:make-it-yours-restored')); },
      onFinal: () => { removeWallpaper().catch(() => toasts.problem("Your photo wasn't deleted from storage. Remove it again to retry.")); },
    });
  }, [busy, commit]);

  const input = (
    <input ref={inputRef} type="file" accept={WALLPAPER_ACCEPT} className="miy-file" tabIndex={-1} aria-hidden="true" onChange={onFile} />
  );
  const live = <span className="sr-only" role="status" aria-live="polite">{status}</span>;
  return { choose, remove, busy, note, input, live, preview };
}

// The first Background tile. With no photo yet it opens the file picker (like the custom colour, a radio that
// opens a picker); with one, picking it makes the photo the background.
export function OwnTile({ settings, radioProps, upload, commit, tabStop }) {
  const { wallpaper } = settings;
  const chosen = settings.bg === OWN_BG;
  const link = useWallLink(wallpaper?.path);
  const adding = upload.busy === 'adding';
  // While it uploads, the shrunk photo is already on the tile (dimmed until it is stored).
  const shown = upload.preview || link;
  const onPick = () => {
    if (!wallpaper) upload.choose();
    else if (!chosen) commit({ ...settings, bg: OWN_BG });
  };
  return (
    <button className={'miy-tile miy-small miy-own' + (adding ? ' is-busy' : '')} {...radioProps(chosen, onPick)}
      tabIndex={chosen || tabStop ? 0 : -1} aria-busy={adding || undefined}
      aria-label={wallpaper ? 'Your own photo' : 'Your own, add a photo'} {...(wallpaper ? {} : { 'data-opens-picker': '' })}>
      <span className={'miy-art miy-art-bg' + (wallpaper || upload.preview ? '' : ' is-empty') + (upload.preview ? ' is-pending' : '')} aria-hidden="true"
        style={wallpaper || upload.preview ? { backgroundImage: shown ? `url("${shown}"), ${CLOUDS}` : CLOUDS, backgroundPosition: upload.preview || !wallpaper ? 'center' : `${wallpaper.x}% ${wallpaper.y}%` } : undefined}>
        {!wallpaper && !upload.preview && (adding ? <span className="miy-own-spin" /> : <ImagePlus size={20} strokeWidth={1.75} />)}
      </span>
      <span className="miy-name">Your own</span>
    </button>
  );
}

// "Match my photo" (Roadmap W2): the accent, and every colour Cordia draws from it, picked from what is in view of the
// photo (lib/photoColors.mjs, on this device). The best colour applies at once, the others stand beside it, and Undo
// puts back the accent from before. Only the accent changes, laid over the look as saved right now, so a choice made
// meanwhile in another tab stays.
const READING_SHOWS_MS = 300;
function MatchPhoto({ settings, link, commit, radioProps, onRadioKeys }) {
  const [choices, setChoices] = useState([]);
  const [reading, setReading] = useState(false);
  const [slow, setSlow] = useState(false); // reading says so only once it takes a moment, so a quick one doesn't flash
  const [problem, setProblem] = useState('');
  const [said, setSaid] = useState('');
  const before = useRef(null); // the accent the first match replaced
  const buttonRef = useRef(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const chosen = settings.accent === 'custom' ? choices.indexOf(settings.customAccent) : -1;

  function apply(color) {
    const now = lookSettings();
    // Going from one of these colours to another keeps the accent from before all of them.
    if (!before.current || now.accent !== 'custom' || !choices.includes(now.customAccent)) before.current = { accent: now.accent, customAccent: now.customAccent };
    commit({ ...now, accent: 'custom', customAccent: color });
    setSaid(`${colorName(color)} from your photo is the accent`);
  }
  async function match() {
    if (reading) return;
    setReading(true);
    setProblem('');
    const wait = setTimeout(() => { if (live.current) setSlow(true); }, READING_SHOWS_MS);
    try {
      const { path } = settings.wallpaper;
      const colors = await wallpaperColors(settings.wallpaper, link);
      const now = lookSettings();
      if (!live.current || now.bg !== OWN_BG || now.wallpaper?.path !== path) return;
      setChoices(colors);
      apply(colors[0]);
    } catch {
      if (live.current) setProblem("Your photo couldn't be read. Try again.");
    } finally {
      clearTimeout(wait);
      if (live.current) { setReading(false); setSlow(false); }
    }
  }
  function undo() {
    commit({ ...lookSettings(), ...before.current });
    before.current = null;
    setSaid('Your accent is back');
    buttonRef.current?.focus({ preventScroll: true });
  }

  return (
    <div className="miy-match" role="group" aria-label="Colours from your photo">
      <button ref={buttonRef} type="button" className="c-btn c-btn--secondary" onClick={match} aria-busy={reading || undefined}>
        <span className="miy-match-label"><span aria-hidden={slow || undefined} data-off={slow || undefined}>Match my photo</span><span aria-hidden={!slow || undefined} data-off={!slow || undefined}>Reading photo</span></span>
      </button>
      {choices.length > 0 && (
        <div className="miy-match-picks">
          <div className="miy-match-dots" role="radiogroup" aria-label="Accent from your photo" onKeyDown={onRadioKeys}>
            {choices.map((color, i) => (
              <button key={color} className="miy-dot" aria-label={colorName(color)} {...radioProps(i === chosen, () => { if (i !== chosen) apply(color); })}
                tabIndex={i === Math.max(0, chosen) ? 0 : -1}>
                <span className="miy-dot-fill" style={{ background: color }} aria-hidden="true" />
              </button>
            ))}
          </div>
          {chosen >= 0 && before.current && before.current.customAccent !== settings.customAccent && <button type="button" className="c-btn c-btn--quiet" onClick={undo}>Undo</button>}
        </div>
      )}
      {!choices.length && !problem && <span className="miy-hint">Picks an accent from its colours.</span>}
      {problem && <p className="miy-note miy-own-note miy-match-note" role="alert">{problem}</p>}
      <span className="sr-only" role="status" aria-live="polite">{said}</span>
    </div>
  );
}

// Under the tiles while the photo is the background: drag the preview (or use the arrow keys) to choose what stays
// in view, zoom in to crop it (the Zoom slider, a pinch, or + and -), the Dim slider, Replace and Remove.
const ZOOM_STEP = 10; // percent, for + and - and the slider
const zoomText = z => (z > 1 ? `${Math.round(z * 100)}%` : 'Fit');
export function OwnPanel({ settings, upload, liveCommit, commit, radioProps, onRadioKeys }) {
  const { wallpaper } = settings;
  const link = useWallLink(wallpaper?.path);
  const frameRef = useRef(null);
  const drag = useRef(null);
  const pointers = useRef(new Map()); // the fingers on the frame, for a pinch
  const [size, setSize] = useState(null); // the photo's own width and height, for how far a drag moves it
  const [ratio] = useState(() => (typeof window !== 'undefined' && window.innerHeight ? Math.min(2.2, Math.max(0.5, window.innerWidth / window.innerHeight)) : 16 / 10));
  const [said, setSaid] = useState('');
  const latest = useRef({ settings, wallpaper });
  latest.current = { settings, wallpaper };

  useEffect(() => {
    if (!link) return undefined;
    let live = true;
    const image = new Image();
    image.onload = () => { if (live) setSize({ w: image.naturalWidth, h: image.naturalHeight }); };
    image.src = link;
    return () => { live = false; };
  }, [link]);

  const change = useCallback((patch, announce) => {
    const { settings: now, wallpaper: current } = latest.current;
    const next = { ...current, ...patch };
    next.x = Math.round(Math.min(100, Math.max(0, next.x)));
    next.y = Math.round(Math.min(100, Math.max(0, next.y)));
    next.z = Math.round(Math.min(MAX_ZOOM, Math.max(1, next.z || 1)) * 100) / 100;
    latest.current = { settings: { ...now, wallpaper: next }, wallpaper: next };
    liveCommit({ ...now, wallpaper: next });
    if (drag.current) drag.current.last = next;
    if (announce) setSaid(announce === 'zoom' ? `Zoom ${zoomText(next.z)}` : where(next));
  }, [liveCommit]);
  const place = (x, y, announce) => change({ x, y }, announce);
  const zoom = (z, announce) => change({ z }, announce ? 'zoom' : false);

  // How many pixels of the photo hang outside the frame on each axis at "cover" times the zoom: a drag of that many
  // pixels runs from one edge of the photo to the other.
  function overflow() {
    const box = frameRef.current?.getBoundingClientRect();
    if (!box || !size) return { x: 0, y: 0 };
    const scale = Math.max(box.width / size.w, box.height / size.h) * (latest.current.wallpaper.z || 1);
    return { x: size.w * scale - box.width, y: size.h * scale - box.height };
  }
  const spread = () => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const current = latest.current.wallpaper;
    if (pointers.current.size === 2) { drag.current = { pinch: spread(), z: current.z || 1, last: drag.current?.last }; return; }
    if (pointers.current.size > 2) return;
    drag.current = { px: event.clientX, py: event.clientY, x: current.x, y: current.y, over: overflow() };
  }
  function onPointerMove(event) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const start = drag.current;
    if (!start) return;
    if (start.pinch) {
      const now = spread();
      if (now && start.pinch) zoom(start.z * (now / start.pinch), false);
      return;
    }
    // The photo follows the finger: dragging right shows more of its left side.
    const x = start.over.x > 1 ? start.x - ((event.clientX - start.px) / start.over.x) * 100 : start.x;
    const y = start.over.y > 1 ? start.y - ((event.clientY - start.py) / start.over.y) * 100 : start.y;
    place(x, y, false);
  }
  function onPointerUp(event) {
    pointers.current.delete(event.pointerId);
    const start = drag.current;
    if (!start) return;
    drag.current = null;
    if (start.pinch) {
      if (start.last) setSaid(`Zoom ${zoomText(start.last.z)}`);
      // One finger still down: it carries on as a drag from where the photo is now.
      const [rest] = [...pointers.current.values()];
      const current = latest.current.wallpaper;
      if (rest) drag.current = { px: rest.x, py: rest.y, x: current.x, y: current.y, over: overflow() };
      return;
    }
    if (start.last) setSaid(where(start.last));
  }
  // A trackpad pinch arrives as a wheel with Ctrl held; a plain wheel still scrolls the sheet.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const onWheel = event => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const current = latest.current.wallpaper;
      change({ z: (current.z || 1) * Math.exp(-event.deltaY / 200) }, false);
    };
    frame.addEventListener('wheel', onWheel, { passive: false });
    return () => frame.removeEventListener('wheel', onWheel);
  }, [change, wallpaper ? 1 : 0]);
  function onKeyDown(event) {
    const current = latest.current.wallpaper;
    const moves = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] };
    // Every key handled here stops at the frame: the tile row around it also uses arrows and Home.
    if (event.key === 'Home') { event.preventDefault(); event.stopPropagation(); change({ x: 50, y: 50, z: 1 }, 'place'); return; }
    if (event.key === '+' || event.key === '=' || event.key === '-' || event.key === '_') {
      event.preventDefault();
      event.stopPropagation();
      const up = event.key === '+' || event.key === '=';
      zoom((Math.round((current.z || 1) * 100) + (up ? ZOOM_STEP : -ZOOM_STEP)) / 100, true);
      return;
    }
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    place(current.x + move[0], current.y + move[1], true);
  }

  if (!wallpaper) return null;
  const working = Boolean(upload.busy);
  const z = wallpaper.z || 1;
  // Dim's blur, scaled down to the frame so the preview looks as soft as the page does.
  const frameShare = frameRef.current && typeof window !== 'undefined' ? frameRef.current.clientWidth / Math.max(1, window.innerWidth) : 0.3;
  const blur = Math.round(wallBlur(wallpaper.dim) * frameShare * 10) / 10;
  return (
    <div className="miy-own-panel">
      <div ref={frameRef} className="miy-own-frame" role="group" tabIndex={0} aria-roledescription="photo position"
        aria-label="What stays in view" aria-describedby="miy-own-how miy-own-keys" style={{ aspectRatio: String(ratio) }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => change({ x: 50, y: 50, z: 1 }, 'place')} onKeyDown={onKeyDown}>
        <span className="miy-own-photo" aria-hidden="true"
          style={{ backgroundImage: link ? `url("${link}"), ${CLOUDS}` : CLOUDS, backgroundPosition: `${wallpaper.x}% ${wallpaper.y}%, center`,
            transform: z > 1 ? `scale(${z})` : undefined, transformOrigin: `${wallpaper.x}% ${wallpaper.y}%`, filter: blur ? `blur(${blur}px)` : undefined }} />
        <span className="sr-only" role="status" aria-live="polite">{said}</span>
      </div>
      <div className="miy-own-side">
        <p id="miy-own-how" className="miy-hint">Drag to choose what stays in view. Zoom in to crop.</p>
        <span id="miy-own-keys" className="sr-only">Arrow keys move it, plus and minus zoom, Home resets both.</span>
        <div className="miy-own-dim miy-own-zoom" role="group" aria-labelledby="miy-l-zoom">
          <div className="miy-own-dim-head">
            <span id="miy-l-zoom" className="miy-own-dim-label">Zoom</span>
            <span className="miy-own-dim-value" aria-hidden="true">{zoomText(z)}</span>
          </div>
          <LevelSlider className="miy-slider is-zoom" labelledBy="miy-l-zoom" min={100} max={MAX_ZOOM * 100} step={ZOOM_STEP} pageStep={50}
            value={Math.round(z * 100)} valueText={value => (value > 100 ? `${value}%, cropped` : 'Fit, the whole screen filled')}
            onChange={value => zoom(value / 100, false)} />
        </div>
        <div className="miy-own-dim miy-own-dimrow" role="group" aria-labelledby="miy-l-dim">
          <div className="miy-own-dim-head">
            <span id="miy-l-dim" className="miy-own-dim-label">Dim</span>
            <span className="miy-own-dim-value" aria-hidden="true">{wallpaper.dim ? `${wallpaper.dim}%` : 'Off'}</span>
          </div>
          <LevelSlider className="miy-slider is-dim" labelledBy="miy-l-dim" min={0} max={100} step={5} pageStep={20}
            value={wallpaper.dim} valueText={value => (value ? `${value}% dimmer and softer` : 'Off, the photo as it is')}
            onChange={value => change({ dim: value }, false)} />
        </div>
        <div className="miy-own-actions">
          <button type="button" className="c-btn c-btn--secondary" onClick={upload.choose} disabled={working}>Replace photo</button>
          <button type="button" className="c-btn c-btn--quiet" onClick={upload.remove} disabled={working}>Remove</button>
        </div>
      </div>
      <MatchPhoto key={wallpaper.path} settings={settings} link={link} commit={commit} radioProps={radioProps} onRadioKeys={onRadioKeys} />
    </div>
  );
}
