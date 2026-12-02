// The Glass slider (V5 Part B; DESIGN-SPEC 3.5): one continuous level from Solid, through Frosted, to Clear.
// Plain JS, no DOM. The level is a position 0..100; styles/tokens.css turns it into every glass token through one
// custom property, --glass-level (0..1), so the slider moves fill, frost, sheen and rim continuously.
//
// The four named places on the track keep exactly the looks they had as presets (a saved choice never changes):
//   Solid 0   Frosted 50 (today's default)   Clearer 75   Clear 100
// A level that lands on one of them is saved by its name, so builds that only know the names read it the same;
// any other level is saved as the number. 'auto' (nothing saved) is Frosted, or Solid when the device asks for
// less transparency.

export const GLASS_STOPS = Object.freeze({ solid: 0, frosted: 50, clearer: 75, clear: 100 });
export const GLASS_STOP_NAMES = Object.freeze({ solid: 'Solid', frosted: 'Frosted', clearer: 'Clearer', clear: 'Clear' });
// The labelled stops under the track (Clearer is a named level, said by screen readers, not a label).
export const GLASS_TRACK_LABELS = Object.freeze(['solid', 'frosted', 'clear']);
export const GLASS_MIN = 0;
export const GLASS_MAX = 100;
export const GLASS_STEP = 5;       // arrow keys
export const GLASS_PAGE = 25;      // Page Up / Page Down: one named place to the next

const NAMES = Object.keys(GLASS_STOPS);

// A saved glass value (a name, 'auto', or a number) to a clean one: a name, 'auto', or an integer 0..100 that
// is not a named place. Anything else is null (the caller falls back).
export function cleanGlassValue(value) {
  if (value === 'auto' || NAMES.includes(value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const level = Math.round(Math.min(GLASS_MAX, Math.max(GLASS_MIN, value)));
    const named = NAMES.find(name => GLASS_STOPS[name] === level);
    return named || level;
  }
  return null;
}

// The slider's position for a saved value.
export function glassPosition(value, deviceReducesTransparency = false) {
  const clean = cleanGlassValue(value);
  if (clean === null || clean === 'auto') return deviceReducesTransparency ? GLASS_STOPS.solid : GLASS_STOPS.frosted;
  return typeof clean === 'number' ? clean : GLASS_STOPS[clean];
}

// What a slider position saves: the device's own default is 'auto' (nothing written, so it keeps following the
// device and Reset has nothing to undo); a named place is its name; anything else the number.
export function glassValueAt(position, deviceReducesTransparency = false) {
  const clean = cleanGlassValue(Number(position));
  if (clean === null) return 'auto';
  const level = typeof clean === 'number' ? clean : GLASS_STOPS[clean];
  if (level === (deviceReducesTransparency ? GLASS_STOPS.solid : GLASS_STOPS.frosted)) return 'auto';
  return clean;
}

// The word a screen reader says (and the slider shows): the nearest named place. Ties go to the clearer one.
export function glassValueText(position) {
  const level = Math.min(GLASS_MAX, Math.max(GLASS_MIN, Number(position) || 0));
  let best = NAMES[0];
  for (const name of NAMES) if (Math.abs(GLASS_STOPS[name] - level) <= Math.abs(GLASS_STOPS[best] - level)) best = name;
  return GLASS_STOP_NAMES[best];
}

// The keyboard: arrows move GLASS_STEP, Page Up / Page Down GLASS_PAGE, Home / End the ends. null = not a slider key.
export function glassKeyStep(key, position) {
  const at = Number(position) || 0;
  const to = {
    ArrowRight: at + GLASS_STEP, ArrowUp: at + GLASS_STEP, ArrowLeft: at - GLASS_STEP, ArrowDown: at - GLASS_STEP,
    PageUp: at + GLASS_PAGE, PageDown: at - GLASS_PAGE, Home: GLASS_MIN, End: GLASS_MAX,
  }[key];
  return to === undefined ? null : Math.min(GLASS_MAX, Math.max(GLASS_MIN, to));
}

// <html data-glass> and the --glass-level variable for a saved value. Named places keep their own attribute (their
// token blocks are the presets as they were); a number writes data-glass="level" and the variable.
export function glassAttribute(value) {
  const clean = cleanGlassValue(value);
  if (clean === null || clean === 'auto') return null;
  return typeof clean === 'number' ? 'level' : clean;
}
export function glassVariables(value) {
  const clean = cleanGlassValue(value);
  return typeof clean === 'number' ? { '--glass-level': (clean / 100).toFixed(2) } : {};
}

// ---------- The level as numbers (what tokens.css computes, so tests can check it) ----------
// Three segments of the track, each 0..1: solid to frosted, frosted to clearer, clearer to clear.
export function segments(level01) {
  const clamp = v => Math.min(1, Math.max(0, v));
  return { a: clamp(level01 * 2), b: clamp((level01 - 0.5) * 4), c: clamp((level01 - 0.75) * 4) };
}
// A value at a level, from its value at Frosted, Clearer and Clear (above Frosted), or blended with the solid
// twin below it.
export function valueAt(level01, { frosted, clearer, clear }) {
  const { b, c } = segments(level01);
  return frosted + b * (clearer - frosted) + c * (clear - clearer);
}
