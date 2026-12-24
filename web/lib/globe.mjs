// Planets and moons for 3D visuals, drawn by the app instead of from shapes the model places by hand.
// Claude names the body and what to show (which layers, which places by latitude and longitude, which lines); this
// file builds the parts: the body's real surface photo, its layers at their measured sizes in fixed colours, one clean
// cut, a marker on each place and the lines drawn on the surface. The same request always gives the same model.
// Used by lib/visualSpec.mjs (cleanScene), on the server and again in the browser.
//
// Surface photos (web/public/visuals/globes/, public domain, see README.md there):
//   earth.jpg  NASA Blue Marble (NASA Earth Observatory / Visible Earth)
//   moon.jpg   NASA Scientific Visualization Studio CGI Moon Kit, LRO LROC colour mosaic

// Layer outer radii in km, from the centre out; colours are real-object colours (lib/visualPalette.mjs REAL_COLORS).
//   Earth: PREM (Dziewonski & Anderson 1981): inner core 1221 km, core-mantle boundary 3480 km, 660 km discontinuity.
//   Moon: Weber et al. 2011 (Apollo seismic data): inner core 240 km, fluid outer core 330 km, partial melt to 480 km;
//         crust about 40 km thick (GRAIL, Wieczorek et al. 2013).
export const BODIES = {
  earth: {
    name: 'Earth', km: 6371,
    layers: [
      { id: 'inner core', name: 'Inner core', km: 1221, color: 'yellow' },
      { id: 'outer core', name: 'Outer core', km: 3480, color: 'orange' },
      { id: 'lower mantle', name: 'Lower mantle', km: 5711, color: 'red' },
      { id: 'upper mantle', name: 'Upper mantle', km: 6336, color: 'tan' },
      { id: 'crust', name: 'Crust', km: 6371, color: 'brown' },
    ],
    // A whole layer that the finer ones split: shown only when none of them is asked for.
    merged: { mantle: { name: 'Mantle', km: 6336, color: 'red', parts: ['lower mantle', 'upper mantle'] }, core: { name: 'Core', km: 3480, color: 'orange', parts: ['inner core', 'outer core'] } },
    lines: true,
  },
  moon: {
    name: 'Moon', km: 1737.4,
    layers: [
      { id: 'inner core', name: 'Inner core', km: 240, color: 'yellow' },
      { id: 'outer core', name: 'Outer core', km: 330, color: 'orange' },
      { id: 'partial melt', name: 'Partial melt', km: 480, color: 'red' },
      { id: 'mantle', name: 'Mantle', km: 1697, color: 'tan' },
      { id: 'crust', name: 'Crust', km: 1737.4, color: 'grey' },
    ],
    merged: { core: { name: 'Core', km: 330, color: 'orange', parts: ['inner core', 'outer core'] } },
    lines: false,
  },
};
export const GLOBES = Object.keys(BODIES);

// Lines on the surface: a latitude (a circle round the axis) or the prime meridian (a circle through the poles).
const TILT = 23.44; // Earth's axial tilt, which places the tropics and polar circles
const LINES = {
  equator: [{ name: 'Equator', lat: 0 }],
  tropics: [{ name: 'Tropic of Cancer', lat: TILT }, { name: 'Tropic of Capricorn', lat: -TILT }],
  'polar circles': [{ name: 'Arctic Circle', lat: 90 - TILT }, { name: 'Antarctic Circle', lat: -(90 - TILT) }],
  'prime meridian': [{ name: 'Prime meridian', lon: 0 }],
};
export const GLOBE_LINES = Object.keys(LINES);

const RADIUS = 5; // the body in model units
const CUT = 90; // the wedge taken out, in degrees
const CUT_AT = 40; // where the cut faces, in degrees round from straight ahead (to the camera's right, both faces in view)
const FACE_AT = -40; // where the places shown face (to the camera's left, beside the cut)
const THINNEST = 0.1; // a layer thinner than this (Earth's crust is 0.03) is drawn this thick, and the alt says so
const MAX_PLACES = 16;

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (value, min, max) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const round = value => Math.round(value * 1000) / 1000;
const rad = degrees => (degrees * Math.PI) / 180;
const wrap = degrees => ((((degrees + 180) % 360) + 360) % 360) - 180;

// The model's globe read: { body, cut, layers, places, lines, axis } or { problem } (what a retry should fix).
export function readGlobe(raw) {
  const id = String(raw?.body ?? '').toLowerCase().trim();
  const body = BODIES[id];
  if (!body) return { problem: `"globe" draws only ${GLOBES.join(' or ')}; build any other body from shapes.` };
  const asked = new Set((Array.isArray(raw.layers) ? raw.layers : []).map(value => String(value).toLowerCase().trim()));
  const merged = body.merged || {};
  const layers = body.layers.filter(layer => asked.has(layer.id))
    // A whole layer ("mantle") stands for its parts only when none of them was asked for.
    .concat(Object.entries(merged).filter(([key, layer]) => asked.has(key) && !layer.parts.some(part => asked.has(part))).map(([, layer]) => layer))
    .sort((a, b) => a.km - b.km);
  const cut = raw.cut !== false && layers.length > 0;
  const places = (Array.isArray(raw.features) ? raw.features : []).map(item => {
    const label = text(item?.label, 40);
    const lat = num(item?.lat, -90, 90);
    const lon = num(item?.lon, -180, 180);
    return label && lat !== null && lon !== null ? { label, lat, lon } : null;
  }).filter(Boolean).slice(0, MAX_PLACES);
  const lines = body.lines ? [...new Set((Array.isArray(raw.lines) ? raw.lines : []).map(value => String(value).toLowerCase().trim()))].filter(value => LINES[value]) : [];
  return { body: id, cut, layers, places, lines, axis: raw.axis === true };
}

// Where a place faces round the axis, given where longitude 0 faces (degrees round from the camera, +z toward +x).
const placeAt = (lat, azimuth, radius) => [radius * Math.cos(rad(lat)) * Math.sin(rad(azimuth)), radius * Math.sin(rad(lat)), radius * Math.cos(rad(lat)) * Math.cos(rad(azimuth))];
// The longitude the places centre on (their circular mean), 0 with none.
const middle = places => (places.length ? (Math.atan2(places.reduce((s, p) => s + Math.sin(rad(p.lon)), 0), places.reduce((s, p) => s + Math.cos(rad(p.lon)), 0)) * 180) / Math.PI : 0);

// The parts of a globe: { objects, links, tags, camera, facts }. Longitude L faces azimuth zero + L, where zero puts the
// places (or the body's prime meridian) beside the cut, facing the camera.
export function globeParts(globe) {
  const body = BODIES[globe.body];
  // A whole globe turns its places toward the camera; a cut one puts them beside the cut.
  const zero = wrap((globe.cut ? FACE_AT : 10) - middle(globe.places));
  const scale = RADIUS / body.km;
  const objects = [];
  const notes = [];
  // The surface: the outermost layer carries the photo. Turned so the cut faces CUT_AT; the photo is turned back by
  // the same amount plus zero, so longitude 0 still faces azimuth zero (three.js puts the photo's middle on +x).
  const turn = wrap(zero - CUT_AT - 90);
  // A cut body always shows its outermost layer as the band at the edge, asked for or not.
  const shell = globe.cut ? body.layers.at(-1) : null;
  const inside = globe.layers.filter(layer => layer.km < body.km - 1);
  objects.push({
    shape: 'sphere', position: [0, 0, 0], size: [RADIUS], rotation: [0, CUT_AT, 0], color: shell?.color || 'white', opacity: 1,
    label: shell ? shell.name : '', surface: globe.body, turn, ...(globe.cut ? { cutaway: CUT } : {}),
  });
  if (globe.cut) {
    // Each layer as its own sphere cut alike, from the outside in (each one's band runs from the next one in to its edge).
    let below = RADIUS;
    [...inside].reverse().forEach(layer => {
      const radius = Math.min(layer.km * scale, below - THINNEST);
      if (radius <= 0.05) return;
      objects.push({ shape: 'sphere', position: [0, 0, 0], size: [round(radius)], rotation: [0, CUT_AT, 0], color: layer.color, opacity: 1, label: layer.name, cutaway: CUT });
      below = radius;
    });
    // The outer band is as thick as the layer just inside lets it be: thickened when the real one is thinner.
    if ((shell.km - (inside.at(-1)?.km ?? 0)) * scale < THINNEST) notes.unshift(shell.name.toLowerCase());
  }
  // Places: a small marker on the surface, named. One inside the cut is clipped with the surface by the page.
  globe.places.forEach(place => {
    objects.push({ shape: 'sphere', position: placeAt(place.lat, zero + place.lon, RADIUS).map(round), size: [0.09], rotation: [0, 0, 0], color: 'red', opacity: 1, label: place.label, finish: 'matte' });
  });
  // Lines on the surface, just above it, each a run of points that stops at the cut (never a ring across the opening).
  const lift = RADIUS * 1.006;
  const open = azimuth => globe.cut && Math.abs(wrap(azimuth - CUT_AT)) < CUT / 2 + 2;
  globe.lines.flatMap(key => LINES[key]).forEach(line => {
    // A latitude runs from the cut's left edge round the back to its right edge (all the way round on a whole globe), in
    // two pieces: the one facing the camera first, centred where the places face, so its name sits on the side in view.
    const edge = globe.cut ? CUT_AT - CUT / 2 - 2 : FACE_AT + 180;
    const span = globe.cut ? 360 - CUT - 4 : 360;
    const front = Math.min(span, 2 * (edge - FACE_AT));
    const circle = steps => Array.from({ length: steps + 1 }, (_, i) => i);
    const runs = line.lat !== undefined
      ? [circle(24).map(i => edge - (i * front) / 24), ...(span > front ? [circle(36).map(i => edge - front - (i * (span - front)) / 36)] : [])].map(run => run.map(azimuth => placeAt(line.lat, azimuth, lift)))
      : [0, 180].map(side => circle(30).map(i => -90 + i * 6).map(lat => (open(zero + line.lon + side) && Math.abs(lat) < 88 ? null : placeAt(lat, zero + line.lon + side, lift))));
    runs.flatMap(run => run.reduce((pieces, point) => { if (!point) pieces.push([]); else pieces.at(-1).push(point.map(round)); return pieces; }, [[]]))
      .filter(run => run.length >= 2)
      .forEach((run, i) => objects.push({ shape: 'tube', position: [0, 0, 0], size: [0.03], rotation: [0, 0, 0], color: 'white', opacity: 1, label: i ? '' : line.name, points: run }));
  });
  if (globe.axis) objects.push({ shape: 'cylinder', position: [0, 0, 0], size: [0.05, RADIUS * 2.3], rotation: [0, 0, 0], color: 'grey', opacity: 1, label: 'Rotation axis', finish: 'metal' });
  const facts = [
    `${body.name}, radius ${Math.round(body.km).toLocaleString('en-US')} km`,
    ...(globe.cut ? [`layers drawn to scale${notes.length ? ` except the ${notes.join(' and ')}, thickened to be seen` : ''}`] : []),
  ].join('; ');
  return { objects, links: [], tags: [], camera: [2.2, 5.5, 12.5], facts };
}

// The globe's parts, or { problem }. Cached like molecules: the same globe always gives the same parts.
const built = new Map();
export function globeScene(raw) {
  const key = JSON.stringify(raw);
  if (built.has(key)) return built.get(key);
  const read = readGlobe(raw);
  const result = read.problem ? { problem: read.problem } : globeParts(read);
  if (built.size > 40) built.clear();
  built.set(key, result);
  return result;
}
