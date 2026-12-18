import { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import LevelSlider from './LevelSlider';
import { WALL_LINK_EVENT, heldWallLink, holdWallLink, saveLook } from '../lib/theme';
import { toasts, UNDO_MS } from '../lib/toasts';
import { OWN_BG } from '../lib/wallpaper.mjs';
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
    try {
      const prepared = await prepareWallpaper(file);
      setPreview(prepared.image);
      const stored = await uploadWallpaper(prepared.image);
      holdWallLink(stored.path, stored.url, stored.expiresAt);
      commit({ ...latest.current, bg: OWN_BG, wallpaper: { path: stored.path, x: 50, y: 50, dim: 0 } });
      setStatus('Your photo is the background');
    } catch (error) {
      setStatus('');
      setNote(error?.message || "The photo didn't upload. Try again.");
    } finally {
      setBusy('');
      setPreview('');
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

// Under the tiles while the photo is the background: drag the preview (or use the arrow keys) to choose what stays
// in view, the Dim slider, Replace and Remove.
export function OwnPanel({ settings, upload, liveCommit }) {
  const { wallpaper } = settings;
  const link = useWallLink(wallpaper?.path);
  const frameRef = useRef(null);
  const drag = useRef(null);
  const [size, setSize] = useState(null); // the photo's own width and height, for how far a drag moves it
  const [ratio] = useState(() => (typeof window !== 'undefined' && window.innerHeight ? Math.min(2.2, Math.max(0.5, window.innerWidth / window.innerHeight)) : 16 / 10));
  const [said, setSaid] = useState('');

  useEffect(() => {
    if (!link) return undefined;
    let live = true;
    const image = new Image();
    image.onload = () => { if (live) setSize({ w: image.naturalWidth, h: image.naturalHeight }); };
    image.src = link;
    return () => { live = false; };
  }, [link]);

  const place = useCallback((x, y, announce) => {
    const next = { ...wallpaper, x: Math.round(Math.min(100, Math.max(0, x))), y: Math.round(Math.min(100, Math.max(0, y))) };
    liveCommit({ ...settings, wallpaper: next });
    if (drag.current) drag.current.last = next;
    if (announce) setSaid(where(next));
  }, [liveCommit, settings, wallpaper]);

  // How many pixels of the photo hang outside the frame on each axis at "cover": a drag of that many pixels runs
  // from one edge of the photo to the other.
  function overflow() {
    const box = frameRef.current?.getBoundingClientRect();
    if (!box || !size) return { x: 0, y: 0 };
    const scale = Math.max(box.width / size.w, box.height / size.h);
    return { x: size.w * scale - box.width, y: size.h * scale - box.height };
  }
  function onPointerDown(event) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { px: event.clientX, py: event.clientY, x: wallpaper.x, y: wallpaper.y, over: overflow() };
  }
  function onPointerMove(event) {
    const start = drag.current;
    if (!start) return;
    // The photo follows the finger: dragging right shows more of its left side.
    const x = start.over.x > 1 ? start.x - ((event.clientX - start.px) / start.over.x) * 100 : start.x;
    const y = start.over.y > 1 ? start.y - ((event.clientY - start.py) / start.over.y) * 100 : start.y;
    place(x, y, false);
  }
  function onPointerUp() {
    if (!drag.current) return;
    const last = drag.current.last;
    drag.current = null;
    if (last) setSaid(where(last));
  }
  function onKeyDown(event) {
    const moves = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] };
    if (event.key === 'Home') { event.preventDefault(); place(50, 50, true); return; }
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation(); // not the tile row's arrow keys
    place(wallpaper.x + move[0], wallpaper.y + move[1], true);
  }

  if (!wallpaper) return null;
  const working = Boolean(upload.busy);
  return (
    <div className="miy-own-panel">
      <div ref={frameRef} className="miy-own-frame" role="group" tabIndex={0} aria-roledescription="photo position"
        aria-label="What stays in view" aria-describedby="miy-own-how miy-own-keys"
        style={{ aspectRatio: String(ratio), backgroundImage: link ? `url("${link}"), ${CLOUDS}` : CLOUDS, backgroundPosition: `${wallpaper.x}% ${wallpaper.y}%, center` }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => place(50, 50, true)} onKeyDown={onKeyDown}>
        <span className="sr-only" role="status" aria-live="polite">{said}</span>
      </div>
      <div className="miy-own-side">
        <p id="miy-own-how" className="miy-hint">Drag to choose what stays in view.</p>
        <span id="miy-own-keys" className="sr-only">Arrow keys move it; Home centres it.</span>
        <div className="miy-own-dim" role="group" aria-labelledby="miy-l-dim">
          <div className="miy-own-dim-head">
            <span id="miy-l-dim" className="miy-own-dim-label">Dim</span>
            <span className="miy-own-dim-value" aria-hidden="true">{wallpaper.dim ? `${wallpaper.dim}%` : 'Off'}</span>
          </div>
          <LevelSlider className="miy-slider is-dim" labelledBy="miy-l-dim" min={0} max={100} step={5} pageStep={20}
            value={wallpaper.dim} valueText={value => (value ? `${value}%, dimmer and softer` : 'Off, the photo as it is')}
            onChange={value => liveCommit({ ...settings, wallpaper: { ...wallpaper, dim: value } })} />
        </div>
        <div className="miy-own-actions">
          <button type="button" className="c-btn c-btn--secondary" onClick={upload.choose} disabled={working}>Replace photo</button>
          <button type="button" className="c-btn c-btn--quiet" onClick={upload.remove} disabled={working}>Remove</button>
        </div>
      </div>
    </div>
  );
}
