import { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import LevelSlider from './LevelSlider';
import { heldWallLink, holdWallLink } from '../lib/theme';
import { OWN_BG } from '../lib/wallpaper.mjs';
import { prepareWallpaper, removeWallpaper, uploadWallpaper } from '../lib/wallpaperUpload.js';

// "Your own" background in Make it yours (W1): the tile that adds or picks the photo, and under the tiles while it is
// the background, where it sits (drag it, or arrow keys), how dim it is, Replace and Remove. lib/wallpaper.mjs holds
// the rules; lib/wallpaperUpload.js shrinks and sends the photo; lib/theme.js keeps its signed link on the device.

export const WALLPAPER_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif';
const NUDGE = 5;
// Under the photo in the tile and the preview, as on the page: the clouds, if the link can't be read.
const CLOUDS = "url('/classroom-clouds.webp')";

// The file picker, the upload and its state, shared by the tile and the panel.
export function useWallpaperUpload(settings, commit) {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(''); // 'adding' | 'removing' | ''
  const [note, setNote] = useState('');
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
    setNote('Adding your photo…');
    try {
      const prepared = await prepareWallpaper(file);
      const stored = await uploadWallpaper(prepared.image);
      holdWallLink(stored.path, stored.url, stored.expiresAt);
      commit({ ...latest.current, bg: OWN_BG, wallpaper: { path: stored.path, x: 50, y: 50, dim: 0, al: prepared.al, ad: prepared.ad } });
      setNote(''); // the lit tile and the page itself say it worked
    } catch (error) {
      setNote(error?.message || "The photo didn't upload. Try again.");
    } finally {
      setBusy('');
    }
  }, [commit]);

  const remove = useCallback(async () => {
    if (busy) return;
    setBusy('removing');
    setNote('');
    try {
      await removeWallpaper();
      const current = latest.current;
      commit({ ...current, wallpaper: null, bg: current.bg === OWN_BG ? 'clouds' : current.bg });
      setNote('Photo removed. Clouds is the background');
    } catch (error) {
      setNote(error?.message || "The photo couldn't be removed. Try again.");
    } finally {
      setBusy('');
    }
  }, [busy, commit]);

  const input = (
    <input ref={inputRef} type="file" accept={WALLPAPER_ACCEPT} className="miy-file" tabIndex={-1} aria-hidden="true" onChange={onFile} />
  );
  return { choose, remove, busy, note, input };
}

// The first Background tile. With no photo yet it opens the file picker (like the custom colour, a radio that
// opens a picker); with one, picking it makes the photo the background.
export function OwnTile({ settings, radioProps, upload, commit, tabStop }) {
  const { wallpaper } = settings;
  const chosen = settings.bg === OWN_BG;
  const link = wallpaper ? heldWallLink(wallpaper.path) : null;
  const adding = upload.busy === 'adding';
  const onPick = () => {
    if (!wallpaper) upload.choose();
    else if (!chosen) commit({ ...settings, bg: OWN_BG });
  };
  return (
    <button className={'miy-tile miy-small miy-own' + (adding ? ' is-busy' : '')} {...radioProps(chosen, onPick)}
      tabIndex={chosen || tabStop ? 0 : -1} aria-busy={adding || undefined}
      aria-label={wallpaper ? 'Your own photo' : 'Your own, add a photo'} {...(wallpaper ? {} : { 'data-opens-picker': '' })}>
      <span className={'miy-art miy-art-bg' + (wallpaper ? '' : ' is-empty')} aria-hidden="true"
        style={wallpaper ? { backgroundImage: link ? `url("${link}"), ${CLOUDS}` : CLOUDS, backgroundPosition: `${wallpaper.x}% ${wallpaper.y}%` } : undefined}>
        {!wallpaper && (adding ? <span className="miy-own-spin" /> : <ImagePlus size={20} strokeWidth={1.75} />)}
      </span>
      <span className="miy-name">Your own</span>
    </button>
  );
}

// Under the tiles while the photo is the background: drag the preview (or use the arrow keys) to choose what stays
// in view, the Dim slider, Replace and Remove.
export function OwnPanel({ settings, upload, liveCommit }) {
  const { wallpaper } = settings;
  const link = wallpaper ? heldWallLink(wallpaper.path) : null;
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
    if (announce) setSaid(next.x === 50 && next.y === 50 ? 'Centred' : `${next.x}% across, ${next.y}% down`);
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
    drag.current = null;
    setSaid(wallpaper.x === 50 && wallpaper.y === 50 ? 'Centred' : `${wallpaper.x}% across, ${wallpaper.y}% down`);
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
        aria-label="What stays in view" aria-describedby="miy-own-how"
        style={{ aspectRatio: String(ratio), backgroundImage: link ? `url("${link}"), ${CLOUDS}` : CLOUDS, backgroundPosition: `${wallpaper.x}% ${wallpaper.y}%, center` }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => place(50, 50, true)} onKeyDown={onKeyDown}>
        <span className="sr-only" role="status" aria-live="polite">{said}</span>
      </div>
      <div className="miy-own-side">
        <p id="miy-own-how" className="miy-hint">Drag to choose what stays in view. Arrow keys move it; Home centres it.</p>
        <div className="miy-own-dim" role="group" aria-labelledby="miy-l-dim">
          <span id="miy-l-dim" className="miy-own-dim-label">Dim</span>
          <LevelSlider className="miy-slider is-dim" labelledBy="miy-l-dim" describedBy="miy-dim-hint" min={0} max={100} step={5} pageStep={20}
            value={wallpaper.dim} valueText={value => (value ? `${value}% dimmer` : 'Just enough to read')}
            onChange={value => liveCommit({ ...settings, wallpaper: { ...wallpaper, dim: value } })} />
          <span id="miy-dim-hint" className="sr-only">Text always stays readable. This dims the photo further.</span>
        </div>
        <div className="miy-own-actions">
          <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={upload.choose} disabled={working}>Replace photo</button>
          <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={upload.remove} disabled={working}>{upload.busy === 'removing' ? 'Removing…' : 'Remove'}</button>
        </div>
      </div>
    </div>
  );
}
