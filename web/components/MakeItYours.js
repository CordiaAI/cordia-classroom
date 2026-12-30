import { useCallback, useEffect, useRef, useState } from 'react';
import { Pipette, X } from 'lucide-react';
import BodyPortal from './BodyPortal';
import SegmentedControl from './SegmentedControl';
import LevelSlider from './LevelSlider';
import { toasts } from '../lib/toasts';
import { defaultLook, lookSettings, saveLook } from '../lib/theme';
import { cssVar } from '../lib/cssVar';
import { isTopDialog } from '../lib/dialogFocus.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import { ACCENTS, BACKGROUNDS, FONTS, SIZES, applyPreset, validateSettings, withCustomAccent } from '../lib/themeSettings.mjs';
import {
  ACCENT_NAMES, APPEARANCE_NAMES, BACKGROUND_NAMES, FONT_NAMES, GLASS_NAMES, MAKE_IT_YOURS_EVENT, SIZE_NAMES, UNDO_MS,
  customAccentAdjusted, pickGlassLevel, sameSettings, shownGlassLevel, themeTiles,
} from '../lib/makeItYours.mjs';
import { GLASS_PAGE, GLASS_STEP, GLASS_STOPS, GLASS_TRACK_LABELS, glassValueText } from '../lib/glassLevel.mjs';
import { OWN_BG } from '../lib/wallpaper.mjs';
import { OwnPanel, OwnTile, useWallLink, useWallpaperUpload } from './WallpaperControls';

const OPEN_MS = 260;
const CLOSE_MS = 200;
const REDUCED_TRANSPARENCY = '(prefers-reduced-transparency: reduce)';

function matches(query) {
  try { return typeof window !== 'undefined' && Boolean(window.matchMedia) && window.matchMedia(query).matches; } catch { return false; }
}

// The host: mounted once in the signed-in Layout (both shells, every width), so the sheet opens from the
// account menus, Settings and Search alike (lib/makeItYours.mjs openMakeItYours). Reset's Undo goes through the
// app's one toast host (lib/toasts.js), so it outlives the sheet when the student closes it straight after Reset.
export default function MakeItYoursHost() {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState('closed'); // opening | open | closing | closed
  const returnTo = useRef(null);
  const timer = useRef(null);
  // The sheet's Tab loop takes in the host's toasts (Reset's Undo shows there while the sheet is open).
  const toastRef = useRef(null);
  useEffect(() => { toastRef.current = document.querySelector('.c-toast-host'); });

  useEffect(() => {
    function onOpen(event) {
      const target = event.detail?.returnTo;
      returnTo.current = target instanceof HTMLElement ? target : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      clearTimeout(timer.current);
      setOpen(true);
      setPhase('opening');
      timer.current = setTimeout(() => setPhase('open'), OPEN_MS);
    }
    window.addEventListener(MAKE_IT_YOURS_EVENT, onOpen);
    return () => { window.removeEventListener(MAKE_IT_YOURS_EVENT, onOpen); clearTimeout(timer.current); };
  }, []);

  const close = useCallback(() => {
    clearTimeout(timer.current);
    setPhase('closing');
    timer.current = setTimeout(() => { setOpen(false); setPhase('closed'); }, matches('(prefers-reduced-motion: reduce)') ? 0 : CLOSE_MS);
    // Focus goes back to whatever opened it: the account row, the Settings row, or what Search was opened from.
    const back = returnTo.current;
    requestAnimationFrame(() => {
      if (back && back.isConnected) back.focus({ preventScroll: true });
      else document.querySelector('.c-side-account, .c-avatar')?.focus({ preventScroll: true });
    });
  }, []);

  // Reset's named Undo, in the host: the host keeps it clear of the sheet's footer (Reset and Done), on every width.
  const showUndo = useCallback(previous => {
    toasts.undo({
      title: 'Your look', verb: 'reset', text: 'Your look reset to Cordia’s default', ms: UNDO_MS,
      onUndo: () => { saveLook(previous); window.dispatchEvent(new CustomEvent('cordia:make-it-yours-restored')); },
    });
  }, []);

  return (
    <>
      {open && <MakeItYoursSheet phase={phase} onClose={close} onReset={showUndo} toastRef={toastRef} />}
      <style jsx global>{`
        :root { --miy-foot-h: 70px; }
      `}</style>
    </>
  );
}

// Arrow keys move along a row of tiles or swatches and pick as they go, like native radio buttons (and show
// on the next frame: the sheet drops its transitions while the keyboard drives it). The custom colour is the
// Accent row's ninth choice: arrows only move to it, since picking it opens the colour picker (Enter or Space).
function onRadioKeys(event, setKeyed) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (!step && event.key !== 'Home' && event.key !== 'End') return;
  const radios = [...event.currentTarget.querySelectorAll('[role="radio"]:not([disabled])')];
  const at = radios.indexOf(document.activeElement);
  if (at < 0) return;
  event.preventDefault();
  const next = step ? radios[(at + step + radios.length) % radios.length] : radios[event.key === 'Home' ? 0 : radios.length - 1];
  setKeyed(true);
  next.focus();
  if (!next.hasAttribute('data-opens-picker')) next.click();
}

function MakeItYoursSheet({ phase, onClose, onReset, toastRef }) {
  const [settings, setSettings] = useState(() => lookSettings());
  const [reduceGlass] = useState(() => matches(REDUCED_TRANSPARENCY));
  const [keyed, setKeyed] = useState(false);
  const sheetRef = useRef(null);
  const resetRef = useRef(null);
  const pending = useRef(null);
  const frame = useRef(0);
  const pickerRef = useRef(null);

  // Every pick applies to the whole app at once and saves (the device at once, the account quietly).
  const commit = useCallback(next => {
    const saved = saveLook(next);
    setSettings(saved);
    return saved;
  }, []);

  // Undo puts back exactly what was there; the sheet shows it too.
  useEffect(() => {
    const onRestored = () => setSettings(lookSettings());
    window.addEventListener('cordia:make-it-yours-restored', onRestored);
    return () => window.removeEventListener('cordia:make-it-yours-restored', onRestored);
  }, []);

  // On the dialog stack (lib/useDialogFocus): focus moves to the heading on open (so the title is read first), Tab
  // stays inside the sheet (and the Undo toast while it shows), Escape closes, and only while it is the topmost
  // dialog (the upgrade window can open over it). It leaves the stack as it starts to close. The host puts focus back.
  useDialogFocus(sheetRef, onClose, phase !== 'closing', { alsoRef: toastRef, returnFocus: false });
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const look = settings.look !== 'none';
  // Reset is about the look: an uploaded photo stays available on its tile (Remove deletes it).
  const resetTo = () => ({ ...defaultLook(), wallpaper: settings.wallpaper });
  const atDefault = sameSettings(settings, resetTo());
  const upload = useWallpaperUpload(settings, commit);
  // The Custom theme tile while the photo is the background: the photo itself, clouds under it.
  const ownLink = useWallLink(settings.wallpaper?.path);
  const ownArt = `${ownLink ? `url("${ownLink}") ${settings.wallpaper.x}% ${settings.wallpaper.y}% / cover no-repeat, ` : ''}var(--swatch-bg-clouds)`;
  const adjusted = customAccentAdjusted(settings);
  const glass = shownGlassLevel(settings, reduceGlass);
  const sizeIndex = Math.max(0, SIZES.indexOf(settings.size));

  // The sliders apply live as they move, once per frame (the whole app restyles behind the sheet).
  const live = useRef({ frame: 0, next: null });
  const liveCommit = useCallback(next => {
    live.current.next = next;
    if (live.current.frame) return;
    live.current.frame = requestAnimationFrame(() => { live.current.frame = 0; if (live.current.next) commit(live.current.next); });
  }, [commit]);
  useEffect(() => () => cancelAnimationFrame(live.current.frame), []);
  const swatchAccent = accent => (accent === 'custom' ? settings.customAccent : `var(--swatch-accent-${accent})`);

  // The colour picker fires on every move; apply once per frame.
  function onCustom(event) {
    pending.current = event.target.value;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const { settings: next } = withCustomAccent(settings, pending.current);
      commit(next);
    });
  }
  const pickerValue = (settings.accent === 'custom' && settings.customAccent) || cssVar(`--swatch-accent-${ACCENTS.includes(settings.accent) ? settings.accent : 'olive'}`, '') || undefined;
  // The ninth Accent choice opens the browser's colour picker (it is a radio for arrows and screen readers; the
  // colour input itself is out of the tab order and hidden from them).
  function openPicker() {
    const input = pickerRef.current;
    if (!input) return;
    try { if (typeof input.showPicker === 'function') { input.showPicker(); return; } } catch { /* not allowed here: fall back */ }
    input.click();
  }
  const customChosen = settings.accent === 'custom';

  function reset() {
    if (atDefault) return;
    const previous = validateSettings(settings);
    commit(resetTo());
    onReset(previous, resetRef.current);
  }

  const radioProps = (chosen, onPick) => ({
    type: 'button', role: 'radio', 'aria-checked': chosen, tabIndex: chosen ? 0 : -1, onClick: onPick,
  });
  // A row whose current value is none of its tiles (a font after Paper & Clay) still needs one tab stop.
  const firstTabStop = (ids, current) => (ids.includes(current) ? null : ids[0]);
  const fontStop = firstTabStop(FONTS, settings.font);
  const accentStop = customChosen ? null : firstTabStop(ACCENTS, settings.accent);

  return (
    <BodyPortal>
      <div className={`miy-scrim is-${phase}`} onPointerDown={event => { if (event.target === event.currentTarget && isTopDialog(sheetRef.current)) onClose(); }}>
        <section ref={sheetRef} className={'miy-sheet' + (keyed ? ' is-keyed' : '')} role="dialog" aria-modal="true" aria-labelledby="miy-title" aria-describedby="miy-sub"
          onPointerDown={() => keyed && setKeyed(false)}>
          <header className="miy-head">
            <div className="miy-head-text">
              <h2 id="miy-title" tabIndex={-1} data-dialog-start>Make it yours</h2>
              <p id="miy-sub">Changes show up everywhere as you pick them, on every device you sign in to.</p>
            </div>
            <button type="button" className="c-icon-btn miy-close" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          </header>

          <div className="miy-body">
            <div className="miy-row" role="group" aria-labelledby="miy-l-theme">
              <div className="miy-label"><span id="miy-l-theme">Theme</span><span className="miy-hint">A starting point. Change anything below.</span></div>
              <div className="miy-themes" role="radiogroup" aria-labelledby="miy-l-theme" onKeyDown={event => onRadioKeys(event, setKeyed)}>
                {themeTiles(settings).map(tile => (
                  <button key={tile.id} className="miy-tile miy-theme" {...radioProps(tile.chosen, () => { if (tile.id !== 'custom') commit(applyPreset(settings, tile.id)); })}>
                    {tile.id === 'paper-clay' ? (
                      <span className="miy-art miy-art-look" aria-hidden="true"><span className="miy-look-aa">Aa</span><span className="miy-look-dot" /></span>
                    ) : (
                      <span className="miy-art" aria-hidden="true" style={{ background: tile.id === 'custom' && settings.bg === OWN_BG ? ownArt : `var(--swatch-bg-${tile.id === 'custom' ? settings.bg : tile.bg})` }}>
                        <span className="miy-art-side" />
                        <span className="miy-art-dot" style={{ background: tile.id === 'custom' ? (settings.accent === 'paperclay' ? 'var(--swatch-accent-paperclay)' : swatchAccent(settings.accent)) : `var(--swatch-accent-${tile.accent})` }} />
                        <span className="miy-art-line" />
                      </span>
                    )}
                    <span className="miy-name">{tile.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="miy-row" role="group" aria-labelledby="miy-l-accent">
              <div className="miy-label"><span id="miy-l-accent">Accent</span><span className="miy-hint">Custom colours are adjusted so text stays readable.</span></div>
              <div className="miy-controls">
                <div className="miy-accents">
                  <div className="miy-dots" role="radiogroup" aria-labelledby="miy-l-accent" onKeyDown={event => onRadioKeys(event, setKeyed)}>
                    {ACCENTS.map(accent => (
                      <button key={accent} className="miy-dot" aria-label={ACCENT_NAMES[accent]} {...radioProps(settings.accent === accent, () => commit({ ...settings, accent, customAccent: null }))}
                        tabIndex={settings.accent === accent || accentStop === accent ? 0 : -1}>
                        <span className="miy-dot-fill" style={{ background: `var(--swatch-accent-${accent})` }} aria-hidden="true" />
                      </button>
                    ))}
                    <span className="miy-custom-slot">
                      <button className={'miy-dot miy-custom' + (customChosen ? ' is-chosen' : '')} data-opens-picker="" title="Custom colour" aria-describedby="miy-custom-hint"
                        aria-label={customChosen ? `Custom colour, ${settings.customAccent}` : 'Custom colour'} {...radioProps(customChosen, openPicker)}>
                        <span className="miy-dot-fill" style={customChosen ? { background: settings.customAccent } : undefined} aria-hidden="true">
                          {!customChosen && <Pipette size={16} strokeWidth={2} />}
                        </span>
                      </button>
                      <span id="miy-custom-hint" className="sr-only">Opens a colour picker</span>
                      <input ref={pickerRef} type="color" className="miy-picker" tabIndex={-1} aria-hidden="true"
                        value={(pickerValue || '').toLowerCase()} onChange={onCustom} />
                    </span>
                  </div>
                </div>
                <p className="miy-note" role="status" aria-live="polite">{adjusted ? 'Adjusted so text stays readable' : ''}</p>
              </div>
            </div>

            <div className="miy-row" role="group" aria-labelledby="miy-l-bg">
              <div className="miy-label"><span id="miy-l-bg">Background</span></div>
              <div className="miy-controls miy-bg-controls">
                <div className="miy-tiles" role="radiogroup" aria-labelledby="miy-l-bg" onKeyDown={event => onRadioKeys(event, setKeyed)}>
                  <OwnTile settings={settings} radioProps={radioProps} upload={upload} commit={commit} tabStop={false} />
                  {BACKGROUNDS.map(bg => (
                    <button key={bg} className="miy-tile miy-small" {...radioProps(settings.bg === bg, () => commit({ ...settings, bg }))}>
                      <span className="miy-art miy-art-bg" style={{ background: `var(--swatch-bg-${bg})` }} aria-hidden="true" />
                      <span className="miy-name">{BACKGROUND_NAMES[bg]}</span>
                    </button>
                  ))}
                </div>
                {upload.input}
                {upload.live}
                <p className="miy-note miy-own-note" role="alert">{upload.note}</p>
                {settings.bg === OWN_BG && <OwnPanel settings={settings} upload={upload} liveCommit={liveCommit} commit={commit} radioProps={radioProps} onRadioKeys={event => onRadioKeys(event, setKeyed)} />}
              </div>
            </div>

            <div className="miy-row" role="group" aria-labelledby="miy-l-font">
              <div className="miy-label"><span id="miy-l-font">Font</span><span className="miy-hint" id="miy-readable">Readable is built for dyslexia and low vision.</span></div>
              <div className="miy-tiles" role="radiogroup" aria-labelledby="miy-l-font" onKeyDown={event => onRadioKeys(event, setKeyed)}>
                {FONTS.map(font => (
                  <button key={font} className="miy-tile miy-small miy-font" {...radioProps(settings.font === font, () => commit({ ...settings, font }))}
                    tabIndex={settings.font === font || fontStop === font ? 0 : -1} aria-describedby={font === 'readable' ? 'miy-readable' : undefined}>
                    <span className="miy-font-aa" style={{ fontFamily: `var(--font-${font}-display)` }} aria-hidden="true">Aa</span>
                    <span className="miy-font-name" style={{ fontFamily: `var(--font-${font}-ui)` }}>{FONT_NAMES[font]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="miy-row" role="group" aria-labelledby="miy-l-size">
              <div className="miy-label"><span id="miy-l-size">Text size</span></div>
              <LevelSlider className="miy-slider is-size" labelledBy="miy-l-size" min={0} max={SIZES.length - 1} steps={SIZES.map((_, i) => i)}
                value={sizeIndex} valueText={i => SIZE_NAMES[SIZES[i]]} showValue
                start={<span className="miy-size-a is-small">A</span>} end={<span className="miy-size-a is-large">A</span>}
                onChange={i => liveCommit({ ...settings, size: SIZES[i] })} />
            </div>

            <div className="miy-row" role="group" aria-labelledby="miy-l-appearance">
              <div className="miy-label"><span id="miy-l-appearance">Appearance</span></div>
              <SegmentedControl kind="radio" labelledBy="miy-l-appearance" className="miy-seg">
                {['light', 'dark', 'system'].map(appearance => (
                  <button key={appearance} type="button" role="radio" aria-checked={settings.appearance === appearance} onClick={() => commit({ ...settings, appearance })}>{APPEARANCE_NAMES[appearance]}</button>
                ))}
              </SegmentedControl>
            </div>

            <div className="miy-row" role="group" aria-labelledby="miy-l-glass">
              <div className="miy-label"><span id="miy-l-glass">Glass</span><span className="miy-hint" id="miy-glass-hint">{look ? 'Paper & Clay is always solid.' : reduceGlass ? 'Your device asks for less transparency, so glass past Frosted stays solid.' : 'Solid is easier to read on busy backgrounds.'}</span></div>
              <LevelSlider className="miy-slider is-glass" labelledBy="miy-l-glass" describedBy="miy-glass-hint" min={0} max={100} step={GLASS_STEP} pageStep={GLASS_PAGE}
                value={glass} valueText={glassValueText} disabled={look} snapWithin={4}
                stops={GLASS_TRACK_LABELS.map(name => ({ value: GLASS_STOPS[name], label: GLASS_NAMES[name] }))}
                onChange={position => liveCommit(pickGlassLevel(settings, position, reduceGlass))} />
            </div>
          </div>

          <footer className="miy-foot">
            <button ref={resetRef} type="button" className="c-btn c-btn--quiet miy-reset" onClick={reset} aria-disabled={atDefault || undefined}>Reset to Cordia</button>
            <button type="button" className="c-btn c-btn--primary miy-done" onClick={onClose}>Done</button>
          </footer>
        </section>
      </div>
      <style jsx global>{`
        /* DESIGN-SPEC 3.5 and 4.6: an 880px sheet of solid menu glass, 28px corners, over a 22% ink scrim with a
           3px blur; a full-height sheet on phones. Every value is a token. */
        .miy-scrim {
          position: fixed; inset: 0; z-index: 200; display: grid; place-items: center; padding: 16px;
          background: var(--scrim-sheet); -webkit-backdrop-filter: var(--scrim-sheet-blur); backdrop-filter: var(--scrim-sheet-blur);
          animation: miy-fade ${OPEN_MS}ms var(--ease) both;
        }
        .miy-scrim.is-closing { animation: miy-fade-out ${CLOSE_MS}ms var(--ease-exit) both; pointer-events: none; }
        .miy-sheet {
          position: relative; display: flex; flex-direction: column; width: min(880px, 100%); max-height: calc(100dvh - 32px);
          border-radius: var(--r-panel); border: 1px solid; border-color: var(--glass-rim-border);
          background: var(--lg-menu); color: var(--ink);
          box-shadow: var(--glass-shadow-edge), var(--lg-depth-float);
          animation: miy-rise ${OPEN_MS}ms var(--ease) both;
        }
        /* On Cordia's glass the edge is light (--glass-shadow-edge), never a stroked white rim (GLASS.md 1.3); the
           frost and fill are the form dialogs' (styles/glass.css). */
        :root:not([data-look]) .miy-sheet { border-width: 0; }
        .miy-scrim.is-closing .miy-sheet { animation: miy-sink ${CLOSE_MS}ms var(--ease-exit) both; }
        @keyframes miy-fade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes miy-fade-out { from { opacity: 1; } to { opacity: 0; } }
        @keyframes miy-rise { from { opacity: 0; transform: translateY(12px) scale(.98); } to { opacity: 1; transform: none; } }
        @keyframes miy-sink { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(8px) scale(.98); } }

        .miy-head { display: flex; align-items: flex-start; gap: 12px; padding: 24px 28px 8px; }
        .miy-head-text { display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 0; }
        .miy-head h2 { margin: 0; font: 600 1.875rem/1.15 var(--font-display); letter-spacing: var(--track-title); color: var(--ink); outline: none; }
        /* Focus lands on the title so it is read first; it is not a control, so it shows no ring. */
        .miy-sheet .miy-head h2:focus-visible { outline: none !important; }
        .miy-head p { margin: 0; font: 500 0.9375rem/1.4 var(--font-sans); color: var(--muted); }
        .miy-close.miy-close { width: 40px; height: 40px; flex: none; color: var(--muted); }

        .miy-body { flex: 1; min-height: 0; overflow: auto; padding: 4px 28px 0; overscroll-behavior: contain; }
        .miy-row { display: grid; grid-template-columns: 184px minmax(0, 1fr); gap: 20px; align-items: start; padding: 12px 0; border-top: 1px solid var(--hairline); }
        .miy-row:first-child { border-top: 0; }
        .miy-label { display: flex; flex-direction: column; gap: 4px; padding-top: 6px; }
        .miy-label > span:first-child { font: 700 0.9375rem/1.3 var(--font-sans); color: var(--ink); }
        .miy-hint { font: 500 0.8125rem/1.4 var(--font-sans); color: var(--muted); }
        /* Glass says why it is locked in two lines or one; it always keeps two, so Reset (which changes the look, and
           with it this hint) never makes the sheet taller or shorter under the pointer. */
        #miy-glass-hint { min-height: calc(2 * 1.4em); }

        /* Tiles: theme windows, backgrounds and fonts. Chosen: the 2px accent ring with its 5px halo. Hover lifts an
           unchosen tile 1px (pointer only); nothing changes colour. */
        /* Every theme tile on one row (seven, or eight with Custom), so none sits alone on a second row. */
        .miy-themes { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 8px; }
        .miy-tiles { display: flex; flex-wrap: wrap; gap: 10px; }
        .miy-tile {
          display: flex; flex-direction: column; align-items: stretch; gap: 6px; padding: 5px 5px 11px; margin: 0;
          border: 0; border-radius: var(--r-row); background: var(--glass-inner); color: var(--ink);
          box-shadow: var(--glass-inner-shadow); cursor: pointer; text-align: center;
          transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
        }
        /* The chosen tile is lit, not ringed (styles/glass.css, "Where you are, on glass"); the accent dots keep their gap ring. */
        .miy-tile[aria-checked='true'] { cursor: default; }
        .miy-small { width: 92px; }
        .miy-art { position: relative; display: block; height: 44px; border-radius: var(--r-input); overflow: hidden; box-shadow: var(--swatch-dot-edge); }
        .miy-art-bg { height: 52px; }
        .miy-art-side { position: absolute; left: 6px; top: 5px; bottom: 5px; width: 16px; border-radius: 5px; background: var(--swatch-tile-side); }
        .miy-art-dot { position: absolute; left: 28px; top: 8px; width: 22px; height: 8px; border-radius: var(--r-pill); }
        .miy-art-line { position: absolute; left: 28px; right: 8px; bottom: 8px; height: 10px; border-radius: 6px; background: var(--swatch-tile-line); }
        .miy-art-look { display: grid; place-items: center; background: var(--swatch-look-paper-clay); box-shadow: inset 0 0 0 1px var(--swatch-look-paper-clay-edge); }
        .miy-look-aa { font: 600 1.375rem/1 var(--swatch-look-paper-clay-font); color: var(--swatch-look-paper-clay-ink); }
        .miy-look-dot { position: absolute; right: 8px; bottom: 8px; width: 8px; height: 8px; border-radius: 50%; background: var(--swatch-look-paper-clay-dot); }
        .miy-name { font: 600 0.8125rem/1.25 var(--font-sans); color: var(--ink); text-wrap: balance; }
        .miy-font { height: 70px; align-items: center; justify-content: center; gap: 4px; }
        .miy-font-aa { font-size: 1.625rem; font-weight: 600; line-height: 1; color: var(--ink); }
        .miy-font-name { font-size: 0.8125rem; font-weight: 600; line-height: 1.25; color: var(--muted); }

        /* Accent dots: 32px, inside a 44px target. The current one has a 2px gap ring. */
        .miy-controls { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
        .miy-accents, .miy-dots { display: flex; flex-wrap: wrap; align-items: center; gap: 0; }
        .miy-dot { position: relative; display: grid; place-items: center; width: 44px; height: 44px; margin: 0; padding: 0; border: 0; border-radius: 50%; background: transparent; cursor: pointer; }
        .miy-dot-fill {
          display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; box-shadow: var(--swatch-dot-edge);
          transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
        }
        .miy-dot[aria-checked='true'] .miy-dot-fill, .miy-custom.is-chosen .miy-dot-fill { box-shadow: var(--dot-ring); }
        .miy-custom-slot { position: relative; display: inline-grid; }
        .miy-custom .miy-dot-fill { background: var(--swatch-custom-wheel); color: var(--swatch-custom-icon); }
        .miy-custom .miy-dot-fill svg { filter: var(--swatch-custom-icon-shadow); }
        .miy-custom.is-chosen .miy-dot-fill { color: transparent; }
        /* The colour input sits under its radio, so the browser opens the picker there; the radio takes every click. */
        .miy-picker { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; opacity: 0; pointer-events: none; }
        .miy-note { margin: 0; min-height: 1.25rem; font: 600 0.8125rem/1.4 var(--font-sans); color: var(--muted); }

        @media (hover: hover) {
          .miy-tile:not([aria-checked='true']):hover { transform: translateY(-1px); }
          .miy-dot:not([aria-checked='true']):hover .miy-dot-fill { transform: translateY(-1px); }
        }
        .miy-tile:not([aria-checked='true']):active { transform: var(--press); }
        /* As specific as the hover lift, and after it, so a press under the pointer settles instead of staying lifted. */
        .miy-dot:not([aria-checked='true']):active .miy-dot-fill, .miy-dot[aria-checked='true']:active .miy-dot-fill { transform: var(--press); }
        .miy-tile:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 7px; }
        .miy-dot:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 0; }
        .miy-sheet.is-keyed :is(.miy-tile, .miy-dot-fill) { transition: none; }

        .miy-bg-controls { gap: 10px; }
        /* "Your own" (components/WallpaperControls.js): the first background tile, its note and, while it is the
           background, the position preview beside the Dim slider, Replace and Remove. */
        .miy-file { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
        .miy-own .miy-art { background-size: cover; background-repeat: no-repeat; }
        .miy-own .miy-art.is-empty { display: grid; place-items: center; background: var(--glass-inner); color: var(--muted); box-shadow: inset 0 0 0 1px var(--hairline); }
        .miy-own-spin { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--hairline); border-top-color: var(--muted); opacity: 0; animation: miy-spin-show 0s 300ms forwards, miy-spin 0.8s linear infinite; }
        /* The spinner only shows if reading the photo takes longer than 300 ms; usually the photo itself is there first. */
        @keyframes miy-spin-show { to { opacity: 1; } }
        @keyframes miy-spin { to { transform: rotate(360deg); } }
        .miy-own-note:empty { display: none; }
        .miy-own-note { color: var(--error); }
        .miy-own .miy-art.is-pending { opacity: .6; transition: opacity var(--dur) var(--ease); }
        .miy-own-panel { display: grid; grid-template-columns: minmax(0, 220px) minmax(0, 1fr); gap: 16px; align-items: start; max-width: calc(5 * 92px + 4 * 10px); }
        .miy-own-frame {
          position: relative; overflow: hidden; isolation: isolate;
          width: 100%; border-radius: var(--r-input);
          box-shadow: var(--swatch-dot-edge); cursor: grab; touch-action: none; user-select: none;
        }
        /* The photo inside the frame, zoomed about the point kept in view, as on the page (tokens.css own block). */
        .miy-own-photo {
          position: absolute; inset: -8px; z-index: -1; pointer-events: none; /* past the edges, so Dim's blur never shows one */
          background-size: cover; background-repeat: no-repeat;
        }
        .miy-own-frame:active { cursor: grabbing; }
        .miy-own-frame:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
        .miy-own-side { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
        .miy-own-side .miy-hint { margin: 0; text-wrap: pretty; }
        /* Dim: the label and its value on one line, the track under them, so the thumb never meets the word. */
        .miy-own-dim { display: grid; gap: 2px; }
        /* Zoom above Dim: the Zoom lens (and its focus ring) clears the word "Dim" under it. */
        .miy-own-zoom + .miy-own-dimrow { margin-top: 10px; }
        .miy-own-dim-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; width: min(100%, 22rem); }
        .miy-own-dim-label { font: 600 0.8125rem/1.25 var(--font-sans); color: var(--ink); }
        .miy-own-dim-value { font: 600 0.8125rem/1.25 var(--font-sans); color: var(--muted); font-variant-numeric: tabular-nums; }
        .miy-own-dim .c-slider .c-slider-body { padding-top: 18px; } /* the 28 px lens clears the label by 6 px */
        /* Colours from the photo: the button, then up to three dots like the Accent row's, and Undo. */
        .miy-match { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); min-height: 44px; }
        .miy-match-dots { display: flex; }
        .miy-match-picks { display: flex; align-items: center; gap: var(--space-3); animation: miy-dots-in 200ms var(--ease) both; }
        @keyframes miy-dots-in { from { opacity: 0; transform: scale(.97); } to { opacity: 1; transform: none; } }
        /* Both labels share one cell, so the button keeps its width while it reads. */
        .miy-match-label { display: grid; justify-items: center; }
        .miy-match-label > span { grid-area: 1 / 1; }
        .miy-match-label > [data-off] { visibility: hidden; }
        .miy-match-note { flex-basis: 100%; margin: 0; }
        .miy-own-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }

        .miy-row > .miy-seg { justify-self: start; max-width: 100%; }
        /* The sliders (components/LevelSlider.js): Glass runs dense to clear; Text size has a small and a large A. */
        .miy-row > .miy-slider { justify-self: start; }
        .miy-sheet .miy-slider.is-glass { --slider-track: var(--slider-track-glass); --slider-fill: transparent; }
        .miy-size-a { color: var(--muted); font-family: var(--font-sans); font-weight: 600; }
        .miy-size-a.is-small { font-size: 0.8125rem; }
        .miy-size-a.is-large { font-size: 1.375rem; }
        .miy-seg.is-locked { opacity: .6; }
        .miy-seg.is-locked > button { cursor: not-allowed; }

        .miy-foot { display: flex; align-items: center; gap: 12px; padding: 16px 28px 22px; margin-top: 6px; border-top: 1px solid var(--hairline); }
        .miy-reset.miy-reset { color: var(--ink); }
        .miy-reset[aria-disabled='true'] { color: var(--muted); cursor: default; }
        @media (hover: hover) { .miy-reset[aria-disabled='true']:hover { background: transparent !important; } }
        .miy-done { margin-left: auto; min-width: 96px; }

        /* Phones: a full-height sheet; labels above their controls; every target at least 44px. */
        @media (max-width: 767px) {
          .miy-scrim { padding: 0; place-items: stretch; }
          .miy-sheet { position: fixed; inset: 0; width: auto; height: auto; max-height: none; border-radius: 0; border-width: 0; }
          @keyframes miy-rise { from { opacity: 0; transform: translateY(24px); } to { opacity: 1; transform: none; } }
          @keyframes miy-sink { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(24px); } }
          .miy-head { padding: calc(16px + env(safe-area-inset-top)) 16px 8px; }
          .miy-head h2 { font-size: 1.75rem; }
          .miy-close.miy-close { width: 44px; height: 44px; }
          .miy-body { padding: 4px 16px 0; }
          .miy-row { grid-template-columns: minmax(0, 1fr); gap: 10px; }
          .miy-label { padding-top: 0; }
          .miy-themes { grid-auto-flow: row; grid-template-columns: repeat(4, minmax(0, 1fr)); grid-auto-rows: 1fr; }
          .miy-small { width: calc((100% - 20px) / 3); min-width: 92px; }
          /* The preview is the phone's own shape, upright, beside its controls. */
          .miy-own-panel { grid-template-columns: auto minmax(0, 1fr); gap: 14px; max-width: none; }
          .miy-own-frame { width: auto; height: 200px; }
          .miy-match-picks { flex-basis: 100%; }
          /* Nine 44px choices are wider than a phone: five and four, not eight and a lone custom colour. */
          .miy-dots { display: grid; grid-template-columns: repeat(5, 44px); }
          .miy-seg { max-width: 100%; }
          .miy-seg > button { min-height: 44px; }
          .miy-foot { box-sizing: border-box; min-height: calc(var(--miy-foot-h) + env(safe-area-inset-bottom)); padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); }
        }
        /* Less motion: the sheet and its scrim appear and go with no movement and no fade. */
        @media (prefers-reduced-motion: reduce) {
          .miy-scrim, .miy-sheet, .miy-scrim.is-closing, .miy-scrim.is-closing .miy-sheet { animation: none; }
          .miy-tile, .miy-dot-fill { transition: none; }
          .miy-match-picks { animation: none; }
          .miy-own-spin { animation-duration: 0s, 2.4s; }
          .miy-tile:hover, .miy-tile:active, .miy-dot .miy-dot-fill { transform: none !important; }
        }
      `}</style>
    </BodyPortal>
  );
}
