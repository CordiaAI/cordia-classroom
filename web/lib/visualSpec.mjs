// The visuals Claude writes for /api/visual, checked before anything is stored or drawn. Used on the
// server (lib/server/claudeVisual.mjs) and again in the browser (components/visuals/*), so a spec
// that reaches a renderer always has this shape:
//   { kind: 'mermaid', code }                  flows, cycles, timelines, hierarchies, concept maps
//   { kind: 'svg', svg }                       labeled diagrams and infographics (colors by class)
//   { kind: 'chart', chart }                   numbers: bar, line or pie
//   { kind: 'stats', stats }                   a share card: a few headline figures, big
//   { kind: 'scene3d', scene }                 an interactive three.js scene built from shapes
// A molecule is given as atoms and bonds ({ kind: 'scene3d', scene: { molecule } }) and its shape is
// worked out here from real bond lengths and angles (lib/molecule.mjs); the stored spec holds the parts.
// Nothing in a spec is ever run as code: Mermaid draws with securityLevel 'strict', the SVG is
// rebuilt element by element from an allowlist, and charts and scenes are plain data.

import { ELEMENTS, layoutMolecule, moleculeParts, readMolecule } from './molecule.mjs';
import { GLOBES, globeScene } from './globe.mjs';
import { modelContents, modelFacts, readModel } from './preparedModels.mjs';

export const KINDS_2D = ['mermaid', 'svg', 'chart', 'stats'];
export const KINDS_ALL = [...KINDS_2D, 'scene3d'];

// Colors a spec may name. Each maps to a --draw-* token, so light and dark both stay readable.
export const COLOR_ROLES = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'ink', 'muted'];
// 3D only: real-object colors that stay the same in every theme (lib/visualPalette.mjs REAL_COLORS).
export const REAL_ROLES = ['black', 'white', 'grey', 'metal', 'brown', 'gold', 'ivory', 'tan', 'red', 'green', 'blue', 'yellow', 'orange'];

const MERMAID_START = /^(flowchart|graph|sequenceDiagram|timeline|mindmap|stateDiagram(-v2)?|classDiagram|erDiagram|journey|quadrantChart|block-beta)\b/;
const MAX_MERMAID = 6000;
const MAX_SVG = 60000;
const RISKY_SVG = /<\s*(script|foreignObject|image|use|iframe|object|embed|a|style|animate|set)\b|\son[a-z]+\s*=|javascript\s*:|(xlink:)?href\s*=|url\s*\(\s*['"]?\s*(https?|data|\/\/)/i;

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (value, min, max) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};
const vec = (value, limit = 12) => {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const out = value.map(v => num(v, -limit, limit));
  return out.every(v => v !== null) ? out : null;
};
// Element colors (el-O, el-H...) are fixed CPK colors, the same in light and dark.
const role = (value, fallback = 'c1') => (COLOR_ROLES.includes(value) || REAL_ROLES.includes(value) || (/^el-[A-Z][a-z]?$/.test(value) && ELEMENTS[value.slice(3)]) ? value : fallback);

export function cleanMermaid(code) {
  const lines = String(code || '').replace(/\r/g, '').split('\n')
    // No init directives (they restyle the diagram) and no click handlers (strict mode ignores them anyway).
    .filter(line => !/^\s*%%\{/.test(line) && !/^\s*click\s/i.test(line) && !/^\s*(style|classDef|linkStyle)\s/i.test(line));
  const source = lines.join('\n').trim().replace(/^```(?:mermaid)?\s*|\s*```$/g, '').trim();
  if (!source || source.length > MAX_MERMAID || !MERMAID_START.test(source)) return '';
  if (/^mindmap\b/.test(source)) return cleanMindmap(source);
  // Double quotes are label syntax only in flowcharts, ER and state names; a sequence diagram, timeline, journey or a
  // state or class arrow's words show them as typed ("Student"), so the pair around a name or a message comes off.
  if (/^(sequenceDiagram|timeline|journey|stateDiagram|classDiagram)\b/.test(source)) return source.replace(/(:[ \t]*|\bas[ \t]+)"([^"\n]*)"/g, '$1$2');
  return source;
}

// A mind map shows a quoted label with its quote marks, and a node with no shape sits on a bare line that reads as an
// underline. Every node below the root becomes a rounded box holding its label as a markdown string (any characters,
// no quote marks shown); the root keeps its own shape, its label unquoted the same way. Icons and classes stay.
const MIND_SHAPE = /^([A-Za-z0-9_-]*)(\(\(|\)\)|\(-|\{\{|\(|\[|\))(.*?)(\)\)|\(\(|-\)|\}\}|\)|\]|\()$/;
function cleanMindmap(source) {
  let count = 0;
  const label = words => `"\`${words.replace(/[`"]/g, "'")}\`"`;
  const unquote = words => { const w = words.trim(); return (/^"`([\s\S]*)`"$/.exec(w) || /^"([\s\S]*)"$/.exec(w) || [w, w])[1].trim(); };
  let rooted = false;
  return source.split('\n').map((line, at) => {
    const [, indent, body] = /^(\s*)(.*)$/.exec(line);
    if (!at || !body || /^(::icon\(|:::|%%)/.test(body)) return line;
    const shaped = MIND_SHAPE.exec(body);
    // The root is the first node (comments and blank lines aside); a later line at no indent is named root too, which Mermaid
    // refuses either way (one root only).
    const root = !rooted || !indent;
    rooted = true;
    if (shaped) {
      const words = unquote(shaped[3]);
      if (!words) return line;
      return root ? `${indent}${shaped[1] || 'root'}${shaped[2]}${label(words)}${shaped[4]}` : `${indent}${shaped[1] || `n${(count += 1)}`}(${label(words)})`;
    }
    const words = unquote(body);
    return words ? `${indent}${root ? 'root' : `n${(count += 1)}`}(${label(words)})` : line;
  }).filter(line => line.trim()).join('\n'); // a blank line stops Mermaid's mind map parser
}

// The SVG elements and attributes a visual may use. Anything else (scripts, links, images, styles,
// namespaced elements, event handlers) is dropped, not cleaned.
export const SVG_ELEMENTS = new Set(['svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'title', 'desc']);
export const SVG_ATTRIBUTES = new Set([
  'viewBox', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'd', 'points', 'transform',
  'text-anchor', 'dominant-baseline', 'font-size', 'font-weight', 'font-style', 'stroke-width', 'stroke-dasharray',
  'stroke-linecap', 'stroke-linejoin', 'opacity', 'dx', 'dy', 'class', 'letter-spacing',
]);
// Plain numbers, lengths, path data, transforms, class names and keywords; never a url(), an entity or markup.
export const SAFE_SVG_VALUE = /^[a-zA-Z0-9\s.,%()+\-]*$/;
export function safeSvgAttribute(name, value) {
  const limit = name === 'd' || name === 'points' ? 20000 : 300;
  return SVG_ATTRIBUTES.has(name) && value.length <= limit && SAFE_SVG_VALUE.test(value) && !/url\s*\(/i.test(value);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
  if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? '';
  const point = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
  return xmlChar(point) ? String.fromCodePoint(point) : '';
});
// Code points XML 1.0 forbids (controls, lone surrogates, U+FFFE/FFFF) would make the stored file unparseable.
const xmlChar = point => point === 0x9 || point === 0xa || point === 0xd || (point >= 0x20 && point < 0xd800) || (point > 0xdfff && point < 0xfffe) || (point > 0xffff && point < 0x110000);
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const escapeText = text => text.replace(NOT_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The SVG rewritten from scratch: allowed elements and attributes only, text re-escaped, every tag
// closed. Its output is what gets stored and drawn, so the model's own markup is never served.
export function rebuildSvg(source) {
  const out = [];
  const open = [];
  let rootSeen = false;
  const tags = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<(\/?)([a-zA-Z][\w:.-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)|</g;
  let skipDepth = 0;
  let match;
  while ((match = tags.exec(source))) {
    const [, cdata, closing, name, attrs = '', selfClosing, text] = match;
    if (text !== undefined || cdata !== undefined) {
      if (!skipDepth && open.length && ['text', 'tspan', 'title', 'desc'].includes(open[open.length - 1])) out.push(escapeText(decode(text ?? cdata)));
      continue;
    }
    if (!name) continue; // comments, doctypes, processing instructions, a stray '<'
    const allowed = SVG_ELEMENTS.has(name) && (name !== 'svg' || !rootSeen);
    if (closing) {
      if (skipDepth) { skipDepth -= 1; continue; }
      if (open.length && open[open.length - 1] === name) out.push(`</${open.pop()}>`);
      continue;
    }
    if (skipDepth || !allowed || (!open.length && name !== 'svg') || (open.length && name === 'svg')) {
      if (!selfClosing) skipDepth += 1;
      continue;
    }
    if (name === 'svg') rootSeen = true;
    const kept = [];
    for (const [, key, , double, single] of attrs.matchAll(/([^\s=]+)(\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      const value = decode(double ?? single ?? '');
      if (safeSvgAttribute(key, value)) kept.push(` ${key}="${value}"`);
    }
    if (name === 'svg') kept.unshift(' xmlns="http://www.w3.org/2000/svg"');
    out.push(`<${name}${kept.join('')}${selfClosing ? '/>' : '>'}`);
    if (!selfClosing) open.push(name);
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return rootSeen ? out.join('') : '';
}

// A sideways flowchart of more than 4 boxes in a narrow frame (a phone) is drawn top to bottom, so its words keep their
// size instead of shrinking to fit the width; a wide frame keeps the direction the diagram was written in.
export const NARROW_FRAME = 600;
export function fitFlow(code, width) {
  const head = /^(\s*(?:flowchart|graph)[ \t]+)(LR|RL)\b/.exec(String(code || ''));
  if (!head || !width || width >= NARROW_FRAME) return code;
  const ids = new Set();
  for (const [, id] of String(code).matchAll(/(?:^|[\s;&>-])([A-Za-z][\w]*)[ \t]*(?=[[({]|\s*(?:-->|---|-\.->|==>|&|$))/gm)) {
    if (!/^(flowchart|graph|subgraph|end|LR|RL|TD|TB|BT)$/.test(id)) ids.add(id);
  }
  return ids.size > 4 ? `${head[1]}TD${code.slice(head[0].length)}` : code;
}

// A mind map, or a flowchart drawn top to bottom, starts at its top or centre idea, so a frame too narrow for it opens
// scrolled to the middle; anything read left to right (a sideways flowchart, a sequence, a timeline) opens at its start.
export function opensOnCentre(code) {
  const head = String(code || '').trimStart().split('\n', 1)[0];
  return /^mindmap\b/.test(head) || /^(flowchart|graph)(\s+(TD|TB|BT))?\s*;?\s*$/.test(head);
}

export function cleanSvgSource(svg) {
  const source = String(svg || '').trim();
  if (!/^<svg[\s>]/i.test(source) || !/<\/svg>\s*$/i.test(source) || source.length > MAX_SVG) return '';
  if (RISKY_SVG.test(source) || /<\s*\/?\s*[\w.-]+:[\w.-]+/.test(source) || /\sxmlns:/i.test(source)) return '';
  return rebuildSvg(source);
}

export function cleanChart(chart) {
  if (!chart || typeof chart !== 'object') return null;
  const type = ['bar', 'line', 'pie'].includes(chart.type) ? chart.type : null;
  const labels = Array.isArray(chart.labels) ? chart.labels.slice(0, 24).map(label => text(label, 40)) : [];
  if (!type || labels.length < 2 || labels.some(label => !label)) return null;
  const series = (Array.isArray(chart.series) ? chart.series : []).slice(0, type === 'pie' ? 1 : 5).map(item => ({
    name: text(item?.name, 40),
    values: Array.isArray(item?.values) ? item.values.slice(0, labels.length).map(v => num(v, -1e12, 1e12)) : [],
  }));
  if (!series.length || series.some(item => item.values.length !== labels.length || item.values.some(v => v === null))) return null;
  if (type === 'pie' && series[0].values.some(v => v < 0)) return null;
  return { type, labels, series, x: text(chart.x, 40), y: text(chart.y, 40), unit: text(chart.unit, 8) };
}

// A share card: a headline and 2 to 6 figures, each a real number with what it counts. A figure
// without a number is not a figure, so it is dropped (no "consistent effort" filler).
export function cleanStats(stats) {
  if (!stats || typeof stats !== 'object' || !Array.isArray(stats.items)) return null;
  const items = stats.items.slice(0, 6).map(item => {
    const value = text(item?.value, 12);
    const label = text(item?.label, 40);
    return /\d/.test(value) && label ? { value, unit: text(item.unit, 12), label, ...(text(item.detail, 60) ? { detail: text(item.detail, 60) } : {}) } : null;
  }).filter(Boolean);
  if (items.length < 2) return null;
  return { headline: text(stats.headline, 60), items, ...(text(stats.note, 90) ? { note: text(stats.note, 90) } : {}) };
}

const SHAPES = ['sphere', 'box', 'cylinder', 'cone', 'torus', 'capsule', 'plane', 'tube', 'lathe', 'extrude', 'coil', 'gear'];
// How a surface looks: matte paint, satin plastic, gloss, metal or glass.
export const FINISHES = ['matte', 'satin', 'gloss', 'metal', 'glass'];

// Points for the shapes built from a path or an outline. Repeated neighbours are dropped; null when
// too few remain to make a shape.
const pathOf = (value, size, min, max, limit) => {
  if (!Array.isArray(value)) return null;
  const points = [];
  for (const point of value.slice(0, max)) {
    if (!Array.isArray(point) || point.length < size) return null;
    const read = point.slice(0, size).map(v => num(v, -limit, limit));
    if (read.some(v => v === null)) return null;
    const last = points[points.length - 1];
    if (!last || Math.hypot(...read.map((v, i) => v - last[i])) > 1e-3) points.push(read);
  }
  return points.length >= min ? points : null;
};

// Twice the signed area of a flat outline (zero: the outline encloses nothing).
export const outlineArea = points => points.reduce((sum, [x, y], i) => { const [nx, ny] = points[(i + 1) % points.length]; return sum + x * ny - nx * y; }, 0) / 2;

// A part that moves: spins about an axis through `about` (its own centre by default), or slides back
// and forth along `axis` by `distance`. `phase` (0 to 1) offsets parts that move together, so pistons
// and valves keep their timing.
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
// join: the part spans two other parts' centres (named by their "id") and follows them as they move:
// a rod between a crank and a piston, a lever, a cable, a tendon between two bones.
const idOf = value => String(value ?? '').trim().slice(0, 40);
const motionOf = value => {
  if (value && typeof value === 'object' && value.type === 'join') {
    const from = idOf(value.from);
    const to = idOf(value.to);
    return from && to && from !== to ? { type: 'join', from, to } : null;
  }
  if (!value || typeof value !== 'object' || !['spin', 'slide', 'swing'].includes(value.type)) return null;
  const axis = AXES[value.axis] || vec(value.axis, 1);
  if (!axis || Math.hypot(...axis) < 1e-3) return null;
  const seconds = num(value.seconds, 0.4, 60) ?? 2;
  const phase = num(value.phase, 0, 1) ?? 0;
  const about = vec(value.about);
  if (value.type === 'spin') return { type: 'spin', axis, seconds, phase, ...(about ? { about } : {}) };
  if (value.type === 'swing') return { type: 'swing', axis, seconds, phase, angle: num(value.angle, 1, 90) ?? 20, ...(about ? { about } : {}) };
  const distance = num(value.distance, 0.02, 6);
  return distance === null ? null : { type: 'slide', axis, seconds, phase, distance };
};

// A molecule's parts: { objects, links, tags, camera, facts } or { problem } (what a retry should fix).
// The same atoms and bonds always give the same model.
const built = new Map();
export function moleculeScene(raw) {
  const key = JSON.stringify(raw);
  if (built.has(key)) return built.get(key);
  const read = readMolecule(raw);
  const result = read.problem ? { problem: read.problem } : (() => {
    const layout = layoutMolecule(read);
    return { ...moleculeParts(layout), facts: layout.facts };
  })();
  if (built.size > 40) built.clear();
  built.set(key, result);
  return result;
}

// Rotations as quaternions [w, x, y, z], for the copies of a repeated part (three.js Euler order XYZ).
const quatAxis = (axis, degrees) => {
  const n = Math.hypot(...axis) || 1;
  const half = (degrees * Math.PI) / 360;
  const s = Math.sin(half) / n;
  return [Math.cos(half), axis[0] * s, axis[1] * s, axis[2] * s];
};
const quatMul = (a, b) => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
const quatInv = ([w, x, y, z]) => [w, -x, -y, -z];
const quatEuler = ([x, y, z]) => quatMul(quatMul(quatAxis([1, 0, 0], x), quatAxis([0, 1, 0], y)), quatAxis([0, 0, 1], z));
const eulerQuat = ([w, x, y, z]) => {
  const deg = 180 / Math.PI;
  const m11 = 1 - 2 * (y * y + z * z); const m12 = 2 * (x * y - w * z); const m13 = 2 * (x * z + w * y);
  const m22 = 1 - 2 * (x * x + z * z); const m23 = 2 * (y * z - w * x); const m32 = 2 * (y * z + w * x); const m33 = 1 - 2 * (x * x + y * y);
  const ry = Math.asin(Math.max(-1, Math.min(1, m13)));
  const [rx, rz] = Math.abs(m13) < 0.9999999 ? [Math.atan2(-m23, m33), Math.atan2(-m12, m11)] : [Math.atan2(m32, m22), 0];
  return [rx * deg, ry * deg, rz * deg].map(v => Math.round(v * 1000) / 1000);
};
const turn = (q, v) => {
  const p = quatMul(quatMul(q, [0, ...v]), [q[0], -q[1], -q[2], -q[3]]);
  return [p[1], p[2], p[3]];
};
const round3 = v => v.map(n => Math.round(n * 10000) / 10000);

// A part repeated around an axis ({"count", "axis", "about"}: fan blades, gear teeth, spokes, the
// rungs of a helix with "rise") or along a line ({"count", "step"}: cylinders in a row, ribs). The
// copies are ordinary parts (only the first keeps the label); a moving part's copies move with it.
// A detailed 3D model (planned, then built with every part: about 4 times a basic one's cost) uses this many of
// the month's visuals; a basic one uses 1.
export const DETAILED_UNITS = 4;

export const MAX_PARTS = 240;
const copyId = (id, i) => (i ? `${id}#${i + 1}` : id);
// A joined part with a repeat: copy n joins copy n of each end (one rod per piston and crank pin). Its own place
// comes from its ends, so only the count is read.
function repeatedJoin(item, raw) {
  const count = Array.isArray(raw?.at) && raw.at.length ? Math.min(64, raw.at.length + 1) : Math.round(num(raw?.count, 2, 64) ?? 0);
  if (!count) return [item];
  const { id: _id, ...copy } = item; // a joined part's own id names the first one only
  return Array.from({ length: count }, (_, i) => (i === 0 ? item : { ...copy, label: '', motion: { ...item.motion, from: copyId(item.motion.from, i), to: copyId(item.motion.to, i) } }));
}
// A row repeated along "step" can also be repeated in rows ({"rows": m, "row_step": [dx, dy, dz]}: a grid of tiles,
// keys, cells, seats), and "alternate" gives every other copy a second color (a checkered board, striped bands).
const MAX_COPIES = 100;
// The turn that takes +y to the unit vector v.
const quatUp = v => {
  const axis = [v[2], 0, -v[0]];
  if (Math.hypot(...axis) < 1e-6) return v[1] > 0 ? [1, 0, 0, 0] : [0, 1, 0, 0];
  return quatAxis(axis, (Math.acos(Math.max(-1, Math.min(1, v[1]))) * 180) / Math.PI);
};
const unit = v => { const n = Math.hypot(...v); return n > 1e-6 ? v.map(x => x / n) : null; };
// A copy of a part moved to `position` and turned by q about `centre` (q's turn is on top of the part's own): a moving
// copy turns about its own axle, the first one's moved and turned with it.
const movedMotion = (motion, q, centre, shift) => {
  if (!motion || motion.type === 'join') return motion;
  return { ...motion, ...(motion.axis ? { axis: round3(turn(q, motion.axis)) } : {}), ...(motion.about ? { about: round3(turn(q, motion.about.map((v, k) => v - centre[k])).map((v, k) => v + centre[k] + shift[k])) } : {}) };
};
// The copy of `item` at `position`, turned to `rotation` (its motion moved and turned with it).
export function copyAt(item, position, rotation = item.rotation) {
  const q = quatMul(quatEuler(rotation), quatInv(quatEuler(item.rotation)));
  const shift = position.map((v, k) => v - item.position[k]);
  const motion = movedMotion(item.motion, q, item.position, shift);
  return { ...item, position: round3(position), rotation, ...(motion ? { motion } : {}) };
}
// A set whose members stand at known places ({"at": [[x, y, z], ...]}: the pieces of a set on their squares, a pair on
// either side): the first stays at "position", each copy at the next place, so no step has to be worked out.
function placedAt(item, places) {
  const named = i => (item.id ? { id: copyId(item.id, i) } : {});
  // The first one's own place, given again, is not another copy.
  const others = places.filter(place => place.some((v, k) => Math.abs(v - item.position[k]) > 1e-3));
  return [item, ...others.slice(0, 63).map((place, n) => {
    const shift = place.map((v, k) => v - item.position[k]);
    const motion = item.motion ? { ...item.motion, ...(item.motion.about ? { about: round3(item.motion.about.map((v, k) => v + shift[k])) } : {}) } : null;
    return { ...item, ...named(n + 1), label: '', position: round3(place), ...(motion ? { motion } : {}) };
  })];
}
// Features spread over a round surface ({"count", "scatter": true, "about": the body's centre, "spread": degrees from
// the first one, 180 for the whole surface}: craters, spots, clouds, patches): each copy is the first turned about the
// centre to the next point of an even spiral, so it lies on the surface the first one lies on, facing out.
function scattered(item, count, raw) {
  const about = vec(raw.about) || [0, 0, 0];
  const base = quatEuler(item.rotation);
  const first = unit(item.position.map((v, k) => v - about[k])) || turn(base, [0, 1, 0]);
  const spread = num(raw.spread, 5, 180) ?? 180;
  const frame = quatUp(first);
  const back = [frame[0], -frame[1], -frame[2], -frame[3]];
  const low = Math.cos((spread * Math.PI) / 180);
  const named = i => (item.id ? { id: copyId(item.id, i) } : {});
  return Array.from({ length: count }, (_, i) => {
    if (i === 0) return item;
    const y = 1 - ((1 - low) * i) / (count - 1);
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.399963;
    const q = quatMul(quatMul(frame, quatUp([r * Math.cos(a), y, r * Math.sin(a)])), back);
    const motion = movedMotion(item.motion, q, about, [0, 0, 0]);
    return { ...item, ...named(i), label: '', position: round3(turn(q, item.position.map((v, k) => v - about[k])).map((v, k) => v + about[k])), rotation: eulerQuat(quatMul(q, base)), ...(motion ? { motion } : {}) };
  });
}
function repeated(item, raw) {
  const places = Array.isArray(raw?.at) ? raw.at.map(place => vec(place)).filter(Boolean) : [];
  if (places.length) return placedAt(item, places);
  const across = Math.round(num(raw?.count, 2, 64) ?? 0);
  if (!across) return [item];
  if (raw.scatter === true) return scattered(item, across, raw);
  const step = vec(raw.step, 6);
  const rowStep = step ? vec(raw.row_step ?? raw.rowStep, 6) : null;
  const rows = rowStep ? Math.round(num(raw.rows, 1, 64) ?? 1) : 1;
  const count = Math.min(MAX_COPIES, across * rows);
  const other = raw.alternate === undefined ? null : role(raw.alternate, null);
  const tint = i => (other && ((i % across) + Math.floor(i / across)) % 2 ? { color: other } : {});
  const axis = AXES[raw.axis] || vec(raw.axis, 1);
  if (!step && !(axis && Math.hypot(...axis) > 1e-3)) return [item];
  const about = vec(raw.about) || [0, 0, 0];
  const total = num(raw.angle, 1, 360) ?? 360;
  const rise = num(raw.rise, -4, 4) ?? 0;
  const phaseStep = num(raw.phase_step ?? raw.phaseStep, -1, 1) ?? 0;
  const base = quatEuler(item.rotation);
  // An id names each copy: the first keeps it, the next are id#2, id#3 (so a repeated rod can join copy n of each end).
  const named = i => (item.id ? { id: copyId(item.id, i) } : {});
  return Array.from({ length: count }, (_, i) => {
    if (i === 0) return item;
    const motion = item.motion ? { ...item.motion, phase: ((item.motion.phase + phaseStep * i) % 1 + 1) % 1 } : null;
    if (step) {
      const shift = step.map((v, k) => v * (i % across) + (rowStep ? rowStep[k] * Math.floor(i / across) : 0));
      return { ...item, ...named(i), label: '', ...tint(i), position: round3(item.position.map((v, k) => v + shift[k])), ...(motion ? { motion: { ...motion, ...(motion.about ? { about: round3(motion.about.map((v, k) => v + shift[k])) } : {}) } } : {}) };
    }
    const angle = total >= 360 ? (360 * i) / count : (total * i) / (count - 1);
    const q = quatAxis(axis, angle);
    const lift = axis.map(v => (v / Math.hypot(...axis)) * rise * i);
    const moved = (point, shiftToo = true) => round3(turn(q, point.map((v, k) => v - about[k])).map((v, k) => v + about[k] + (shiftToo ? lift[k] : 0)));
    return {
      ...item,
      ...named(i),
      label: '',
      ...tint(i),
      position: moved(item.position),
      rotation: eulerQuat(quatMul(q, base)),
      ...(motion ? { motion: { ...motion, axis: round3(turn(q, motion.axis)), ...(motion.about ? { about: moved(motion.about) } : {}) } } : {}),
    };
  });
}

// A real object is drawn in its real colors: when most of a model's parts have one (an engine in metal and grey), a part
// still in a theme color (a blue cylinder head, an orange crankcase) is a real part painted as a diagram, and takes the
// plain real color of its finish (metal, else grey). A model of an idea (mostly theme colors) and a molecule are kept.
// A patch written as the cap of a small sphere standing on a body's surface (a dark mare drawn as a dome sitting on
// the Moon) is moved onto the body: the cap of a sphere just over the body's, turned to face where it stood, as wide
// across as it was. Only bodies written before it count, so a model streamed in comes out the same as when whole.
// Layers of one body cut open alike share its centre: a layer set a little off it (a crust "thicker on the far side")
// would be cut on its own and its cut face would cover the layers inside.
function oneCentre(objects) {
  const anchors = []; // layers left where they were written: the first one near a layer is its body's centre
  const moves = new Map(); // a moved layer's old centre -> its new one, for the patches written on that old centre
  return objects.map(item => {
    if (item.shape === 'sphere' && item.cap && moves.has(item.position.join()) && !anchors.some(other => other.position.join() === item.position.join())) return { ...item, position: moves.get(item.position.join()) };
    if (item.shape !== 'sphere' || !item.cutaway) return item;
    const near = position => anchors.find(other => other.cutaway === item.cutaway
      && Math.hypot(...position.map((v, k) => v - other.position[k])) < Math.max(other.size[0], item.size[0]) * 0.05);
    let body = near(item.position);
    // Only a layer that stays drawn anchors others (an unnamed see-through skin may be left out by noHaze).
    if (!body) { if (item.label || item.opacity >= 0.85) anchors.push(item); return item; }
    // Followed to the first anchor its new centre is near, so a second clean finds it already there.
    for (let next = near(body.position); next && next !== body; next = near(body.position)) body = next;
    if (body.position.join() === item.position.join()) return item;
    if (!anchors.some(other => other.position.join() === item.position.join())) moves.set(item.position.join(), body.position);
    return { ...item, position: body.position };
  });
}
// A see-through sphere laid over a solid one of the same size (the Moon's surface drawn again as a 0.3 shell) shows no
// layer of its own and only greys the body and its cut: it is left out. An atmosphere stands clearly above its body.
function noHaze(objects) {
  // Only an unnamed one in the body's own color: a named or colored shell (an ocean, a membrane, clouds) is a layer.
  return objects.filter((item, i) => !(item.shape === 'sphere' && !item.cap && !item.label && item.opacity < 0.85 && objects.slice(0, i).some(other => other.shape === 'sphere'
    // The same color, or a theme color on either (a recolor makes it the body's own, so it counts as the same now).
    && (other.color === item.color || THEME.test(other.color) || THEME.test(item.color))
    && !other.cap && other.opacity >= 0.85 && Math.hypot(...item.position.map((v, k) => v - other.position[k])) < other.size[0] * 0.05
    && Math.abs(item.size[0] - other.size[0]) <= other.size[0] * 0.01 + 0.005)));
}
// A patch already on a body: a cap sphere centred on an earlier whole sphere, just over its radius.
export function bodyUnder(objects, item) {
  if (item.shape !== 'sphere' || !item.cap) return null;
  return objects.find(other => other !== item && other.shape === 'sphere' && !other.cap
    && Math.hypot(...item.position.map((v, k) => v - other.position[k])) < 1e-3
    && Math.abs(item.size[0] - other.size[0]) <= other.size[0] * 0.05 + 0.01) || null;
}
// The rotation that turns a cap's top (+y) to face along a direction.
export const facing = direction => {
  const length = Math.hypot(...direction);
  return length > 1e-6 ? eulerQuat(quatUp(direction.map(v => v / length))) : [0, 0, 0];
};
function onSurface(objects) {
  return objects.map((item, i) => {
    if (item.shape !== 'sphere' || !item.cap || bodyUnder(objects.slice(0, i), item)) return item;
    // Only a dome whose centre is near the surface of a clearly larger body (a bulge such as a cornea stands further out).
    const body = objects.slice(0, i).filter(other => other.shape === 'sphere' && !other.cap && other.size[0] > item.size[0] * 1.5).map(other => {
      const away = item.position.map((v, k) => v - other.position[k]);
      return { other, away, gap: Math.hypot(...away) };
    }).filter(({ other, gap }) => Math.abs(gap - other.size[0]) < other.size[0] * 0.15)
      .sort((a, b) => b.other.size[0] - a.other.size[0])[0];
    if (!body) return item;
    const radius = body.other.size[0];
    const across = item.size[0] * Math.sin((item.cap * Math.PI) / 180);
    const cap = Math.round(Math.min(90, Math.max(2, (Math.asin(Math.min(1, across / radius)) * 180) / Math.PI)) * 10) / 10;
    return { ...item, position: body.other.position, size: [Math.min(12, Math.round(radius * 1.01 * 1000) / 1000)], cap, rotation: facing(body.away) };
  });
}
// Only the colors of materials (metal, wood, ivory...) say it is a real object: a diagram may be drawn in red, green,
// blue and yellow too.
const THEME = /^c[1-6]$/;
const MATERIALS = ['black', 'white', 'grey', 'metal', 'brown', 'gold', 'ivory', 'tan'];
function realColored(objects) {
  if (!objects.some(item => THEME.test(item.color)) || objects.some(item => item.color.startsWith('el-'))) return objects;
  const material = objects.filter(item => MATERIALS.includes(item.color)).length;
  const real = objects.filter(item => REAL_ROLES.includes(item.color));
  const colored = objects.filter(item => THEME.test(item.color)).length + real.length;
  // A machine or a material object: its theme-colored parts are its plain material.
  if (material >= colored * 0.6) return objects.map(item => (THEME.test(item.color) ? { ...item, color: item.finish === 'metal' ? 'metal' : 'grey' } : item));
  // Most parts in real colors, some of them materials (a heart in red and blue with ivory valves): the rest take the
  // model's own commonest color, never one that changes with the theme. A diagram in a few colors has no materials.
  if (objects.filter(item => MATERIALS.includes(item.color) && !['grey', 'white', 'black'].includes(item.color)).length < 2 || real.length < colored * 0.6) return objects;
  const counts = real.reduce((all, item) => all.set(item.color, (all.get(item.color) || 0) + 1), new Map());
  const commonest = [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
  return objects.map(item => (THEME.test(item.color) ? { ...item, color: commonest } : item));
}
export function cleanScene(scene) {
  if (!scene || typeof scene !== 'object') return null;
  if (scene.molecule) {
    const made = moleculeScene(scene.molecule);
    if (made.problem) return null;
    return cleanScene({ objects: made.objects, links: made.links, tags: made.tags, camera: made.camera, spin: scene.spin, measured: true });
  }
  // A planet or moon is built by lib/globe.mjs from its real surface photo and measured layers, like a molecule.
  if (scene.globe) {
    const made = globeScene(scene.globe);
    if (made.problem) return null;
    return cleanScene({ objects: made.objects, links: made.links, tags: made.tags, camera: made.camera, spin: scene.spin, measured: true });
  }
  // A ready-made model (lib/preparedModels.mjs): only which one, which piece of it and which names; its parts are in its file.
  if (scene.model) {
    const model = readModel(scene.model);
    if (model.problem) return null;
    return { objects: [], links: [], model, camera: modelContents(model).camera, spin: false, measured: true };
  }
  // Up to MAX_PARTS entries: a spec cleaned once (repeats already expanded) is cleaned again in the page, and must come out the same.
  const drawn = (Array.isArray(scene.objects) ? scene.objects : []).slice(0, MAX_PARTS).map(item => {
    if (!SHAPES.includes(item?.shape)) return null;
    const position = vec(item.position) || [0, 0, 0];
    const rawSize = Array.isArray(item.size) ? item.size : [item.size ?? 1];
    const size = rawSize.slice(0, 3).map(v => num(v, 0.02, 12) ?? 1);
    const rotation = vec(item.rotation, 360) || [0, 0, 0];
    const orbit = item.orbit && typeof item.orbit === 'object' ? {
      center: vec(item.orbit.center) || [0, 0, 0],
      radius: num(item.orbit.radius, 0.1, 12) ?? 2,
      seconds: num(item.orbit.seconds, 2, 120) ?? 12,
      tilt: num(item.orbit.tilt, -90, 90) ?? 0,
    } : null;
    // Path and outline shapes: a tube follows points; a lathe turns a [radius, height] profile around
    // the y axis; an extrude gives a flat [x, y] outline its depth (size [depth]).
    const extra = {};
    if (item.shape === 'tube') {
      const points = pathOf(item.points, 3, 2, 64, 12);
      if (!points) return null;
      extra.points = points;
      if (item.closed === true && points.length >= 3) extra.closed = true;
    } else if (item.shape === 'lathe') {
      const profile = pathOf(item.profile, 2, 2, 48, 12);
      if (!profile || profile.some(([r]) => r < 0) || !profile.some(([r]) => r > 0.01)) return null;
      extra.profile = profile;
    } else if (item.shape === 'extrude') {
      const outline = pathOf(item.outline, 2, 3, 64, 12);
      if (!outline || Math.abs(outlineArea(outline)) < 0.005) return null;
      extra.outline = outline;
    } else if (item.shape === 'coil') {
      extra.turns = num(item.turns, 1, 40) ?? 6; // size [radius, wire radius, height]
    } else if (item.shape === 'gear') {
      extra.teeth = Math.round(num(item.teeth, 6, 80) ?? 20); // size [radius, depth]
      const hole = num(item.hole, 0.05, 0.7); // inside the tooth roots, however few the teeth
      if (hole !== null) extra.hole = hole;
    } else if (item.shape === 'sphere') {
      // A body shown inside: a wedge of "cutaway" degrees taken out, facing +z, so its layers show as bands on the cut.
      // A feature on a surface: only the "cap" of the sphere around +y (a patch, a crater floor, an ice cap).
      const cutaway = item.cutaway === true ? 90 : num(item.cutaway, 10, 180); // true: the usual quarter cut
      const cap = cutaway === null ? num(item.cap, 2, 90) : null;
      if (cutaway !== null) extra.cutaway = cutaway;
      if (cap !== null) extra.cap = cap;
      // A globe's surface photo (lib/globe.mjs), turned by "turn" degrees round its axis. Only the app's own photos.
      if (GLOBES.includes(item.surface) && cap === null) { extra.surface = item.surface; extra.turn = num(item.turn, -360, 360) ?? 0; }
    } else if (item.shape === 'cylinder') {
      const sides = Math.round(num(item.sides, 3, 12) ?? 0); // a prism: a hex nut, a triangular prism
      if (sides) extra.sides = sides;
    }
    const id = idOf(item.id); // never shown: names the part for a joined part's ends
    const finish = FINISHES.includes(item.finish) ? item.finish : null;
    const motion = motionOf(item.motion);
    const part = { shape: item.shape, position, size, rotation, color: role(item.color), opacity: num(item.opacity, 0.15, 1) ?? 1, label: text(item.label, 60), ...extra, ...(id ? { id } : {}), ...(finish ? { finish } : {}), ...(orbit ? { orbit } : {}), ...(motion && !orbit ? { motion } : {}) };
    if (orbit) return [part];
    return motion?.type === 'join' ? repeatedJoin(part, item.repeat) : repeated(part, item.repeat);
  }).filter(Boolean).flat().slice(0, MAX_PARTS) // a join whose ends never come is dropped once the model is done (visualCheck)
    // An id names one part: a later part with the same id (a written "rod#2" after the copies of "rod") loses it. Keeps the
    // first, so a streamed prefix and a second clean come out the same.
    .map((item, at, all) => (item.id && all.findIndex(other => other.id === item.id) !== at ? (({ id: _id, ...rest }) => rest)(item) : item));
  const objects = realColored(onSurface(noHaze(oneCentre(drawn))));
  const links = (Array.isArray(scene.links) ? scene.links : []).slice(0, 300).map(item => {
    const from = vec(item?.from);
    const to = vec(item?.to);
    if (!from || !to) return null;
    const radius = num(item.radius, 0.01, 0.4);
    const opacity = num(item.opacity, 0.15, 1);
    return { from, to, color: role(item.color || 'muted', 'muted'), arrow: Boolean(item.arrow), ...(item.dashed && !item.arrow ? { dashed: true } : {}), label: text(item.label, 60), ...(radius !== null ? { radius } : {}), ...(opacity !== null && opacity < 1 ? { opacity } : {}) };
  }).filter(Boolean);
  // Labels on their own (a bond angle, a direction): a point and a short text.
  const tags = (Array.isArray(scene.tags) ? scene.tags : []).slice(0, 20).map(item => {
    const position = vec(item?.position);
    const label = text(item?.text, 40);
    return position && label ? { position, text: label } : null;
  }).filter(Boolean);
  if (!objects.length && !links.length) return null;
  // measured: built by lib/molecule.mjs from measured chemistry (kept when a stored spec is cleaned again).
  return { objects, links, ...(tags.length ? { tags } : {}), camera: vec(scene.camera, 40) || [6, 4, 8], spin: scene.spin !== false, ...(scene.measured === true ? { measured: true } : {}) };
}

// One spec from Claude's JSON, or null. `kinds` is what this request may draw.
export function cleanSpec(raw, kinds = KINDS_2D) {
  if (!raw || typeof raw !== 'object' || !kinds.includes(raw.kind)) return null;
  const base = { kind: raw.kind, title: text(raw.title, 120), alt: text(raw.alt, 400) };
  if (raw.kind === 'mermaid') { const code = cleanMermaid(raw.mermaid ?? raw.code); return code ? { ...base, code } : null; }
  if (raw.kind === 'svg') { const svg = cleanSvgSource(raw.svg); return svg ? { ...base, svg } : null; }
  if (raw.kind === 'chart') { const chart = cleanChart(raw.chart); return chart ? { ...base, chart } : null; }
  if (raw.kind === 'stats') { const stats = cleanStats(raw.stats); return stats ? { ...base, stats } : null; }
  const scene = cleanScene(raw.scene);
  if (!scene) return null;
  // What the molecule shows, measured from the model itself, leads the alt text.
  const facts = raw.scene?.molecule ? moleculeScene(raw.scene.molecule).facts : raw.scene?.globe ? globeScene(raw.scene.globe).facts : scene.model ? modelFacts(scene.model).replace(/\.$/, '') : '';
  // A ready-made model stays as it was asked for in the stored spec, so its facts are already there the second time.
  return { ...base, ...(facts && !base.alt.startsWith(facts) ? { alt: text(`${facts}. ${base.alt}`, 400) } : {}), scene };
}

// Why a spec failed the check, in words a second try can act on ('' when it passed or the reason is unknown).
export function specProblem(raw) {
  if (raw?.kind === 'scene3d' && raw.scene?.molecule) return moleculeScene(raw.scene.molecule).problem || '';
  if (raw?.kind === 'scene3d' && raw.scene?.globe) return globeScene(raw.scene.globe).problem || '';
  if (raw?.kind === 'scene3d' && raw.scene?.model) return readModel(raw.scene.model).problem || '';
  return '';
}

// ---- SVG colors: classes Claude may use, turned into real colors ----
// box / box-cN: soft tinted shape with a colored edge; solid-cN: filled; line / line-cN: stroke only;
// arrow: a stroke with an arrowhead; dash: dashed stroke; atom-XX: an atom in its element color; ink / muted / label-cN: text.
// Words a model set inside a filled shape (an atom's letter, a box's name) are painted in whichever of ink or paper
// reads better on that fill, and no word is smaller than 18 units of an 800-wide drawing, about 11px on a phone.
export const MIN_SVG_TEXT = 18;
function rgb(color) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!hex) return null;
  const full = hex[1].length === 3 ? hex[1].replace(/./g, c => c + c) : hex[1];
  return [0, 2, 4].map(at => parseInt(full.slice(at, at + 2), 16) / 255);
}
function luminance(color) {
  const parts = rgb(color);
  return parts ? parts.map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, at) => sum + v * [0.2126, 0.7152, 0.0722][at], 0) : null;
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return x === null || y === null ? 0 : (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
// The better of two word colors on a fill; the first when neither color can be read.
export function readableOn(fill, first, second) {
  return contrast(second, fill) > contrast(first, fill) ? second : first;
}
// Whether a point sits inside a circle, ellipse or rect given by its SVG attributes (numbers; no transforms).
export function insideShape(tag, a, x, y) {
  const n = key => Number(a[key]) || 0;
  if (tag === 'circle') return (x - n('cx')) ** 2 + (y - n('cy')) ** 2 <= n('r') ** 2;
  if (tag === 'ellipse') return n('rx') > 0 && n('ry') > 0 && ((x - n('cx')) / n('rx')) ** 2 + ((y - n('cy')) / n('ry')) ** 2 <= 1;
  if (tag === 'rect') return x >= n('x') && x <= n('x') + n('width') && y >= n('y') && y <= n('y') + n('height');
  return false;
}

// The size and contrast pass on a cleaned SVG (rebuildSvg's output), used by the live drawing and the stored file
// alike: a text or tspan smaller than MIN_SVG_TEXT (scaled to the drawing's width; a size it inherits from a group
// counts) is raised to it, and a text whose anchor sits on a solid shape drawn before it (fill and opacity together at
// least 0.6, no transform) takes the class "ink" or "paper", whichever reads better on that shape's color.
export function readableSvg(clean, palette, sizes = null) {
  const source = String(clean || '');
  let smallest = Infinity;
  const width = Number((/<svg[^>]*\sviewBox="([^"]*)"/.exec(source)?.[1] || '').split(/[\s,]+/)[2]) || 800;
  const least = Math.round(MIN_SVG_TEXT * (width / 800));
  const stack = [{ size: 16, opacity: 1, moved: false }];
  const solids = [];
  const result = source.replace(/<(\/?)([a-z]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/gi, (tag, closing, name, attrText, selfClosing, offset) => {
    if (closing) { if (SIZED.has(name)) stack.pop(); return tag; }
    const attrs = Object.fromEntries([...attrText.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
    const parent = stack[stack.length - 1];
    const here = {
      size: fontSize(attrs['font-size'], parent.size),
      opacity: parent.opacity * (Number.isFinite(Number(attrs.opacity ?? 1)) ? Number(attrs.opacity ?? 1) : 1),
      moved: parent.moved || Boolean(attrs.transform),
    };
    let out = tag;
    const set = (key, value) => {
      out = new RegExp(`\\s${key}="[^"]*"`).test(out) ? out.replace(new RegExp(`(\\s${key}=")[^"]*"`), `$1${value}"`) : out.replace(/^<([a-z]+)/i, `<$1 ${key}="${value}"`);
    };
    // A closed shape with no paint of its own (its fill was a raw color, which cleaning drops) would draw solid
    // black; it becomes a soft box like every other diagram's boxes instead.
    if (CLOSED.has(name) && !svgPaint(attrs.class, palette).fill) {
      attrs.class = `${attrs.class ? `${attrs.class} ` : ''}box`;
      set('class', attrs.class);
    }
    if (['circle', 'ellipse', 'rect'].includes(name)) {
      const paint = svgPaint(attrs.class, palette);
      const solid = paint.fill && paint.fill !== 'none' && Number(paint['fill-opacity'] ?? 1) * here.opacity >= 0.6;
      if (solid && !here.moved) solids.push({ name, attrs, fill: paint.fill });
    }
    if (name === 'text' || name === 'tspan') {
      if (here.size < least) { set('font-size', String(least)); here.size = least; }
      if (!selfClosing && /\S/.test(textAfter(source, offset + tag.length))) smallest = Math.min(smallest, here.size);
      if (name === 'text' && !here.moved) {
        const x = Number(attrs.x) || 0;
        const y = (Number(attrs.y) || 0) - here.size * 0.35;
        const under = solids.filter(shape => insideShape(shape.name, shape.attrs, x, y)).pop();
        if (under) set('class', readableOn(under.fill, palette.ink, palette.paper) === palette.paper ? 'paper' : 'ink');
      }
    }
    if (SIZED.has(name) && !selfClosing) stack.push(here);
    return out;
  });
  if (sizes) sizes.smallest = Number.isFinite(smallest) ? smallest : least;
  return result;
}

// The words right after a tag, up to the next tag (a text's own words, not its children's).
const textAfter = (source, from) => {
  const end = source.indexOf('<', from);
  return source.slice(from, end < 0 ? source.length : end);
};

// (Not polygons: an unpainted one is as often a small arrowhead, which a faint box would hide.)
const CLOSED = new Set(['rect', 'circle', 'ellipse']);

// The narrowest a drawing may get before its smallest words fall under 11 px: a frame at least that wide shows it
// whole, fitted to the width; a narrower one (a phone) scrolls sideways instead of shrinking the words further.
export const READABLE_PX = 11;
export function fitWidth(natural, smallestText) {
  const width = Number(natural) || 0;
  const text = Number(smallestText) || 0;
  if (width <= 0 || text <= 0) return 0;
  return Math.min(width, Math.ceil(width * READABLE_PX / text));
}

// The height cap for the same drawing: 560 px, or taller where 560 would shrink its smallest words under 11 px (a long
// top-down chart). One fixed number for the drawing, so no resize can leave it wrong.
export const DRAWING_MAX_HEIGHT = 560;
export function fitHeight(natural, smallestText) {
  const height = Number(natural) || 0;
  const text = Number(smallestText) || 0;
  if (height <= 0 || text <= 0) return DRAWING_MAX_HEIGHT;
  return Math.max(DRAWING_MAX_HEIGHT, Math.ceil(height * READABLE_PX / text));
}

// The elements whose font-size and opacity their children inherit.
const SIZED = new Set(['svg', 'g', 'text', 'tspan']);

// A font-size in user units: plain or px as written, em and % of the inherited size; anything else is left inherited.
function fontSize(value, inherited) {
  const match = /^\s*([\d.]+)\s*(px|em|%)?\s*$/i.exec(String(value ?? ''));
  const number = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(number) || number <= 0) return inherited;
  const unit = (match[2] || '').toLowerCase();
  return unit === 'em' ? number * inherited : unit === '%' ? number * inherited / 100 : number;
}

export function svgPaint(classes, palette) {
  const list = String(classes || '').split(/\s+/).filter(Boolean);
  const color = name => palette[name] || palette.ink;
  const paint = {};
  for (const cls of list) {
    let match;
    if (cls === 'box') Object.assign(paint, { fill: palette.ink, 'fill-opacity': '0.05', stroke: palette.hairline, 'stroke-width': '1.5' });
    else if ((match = /^box-(c[1-6])$/.exec(cls))) Object.assign(paint, { fill: color(match[1]), 'fill-opacity': '0.16', stroke: color(match[1]), 'stroke-width': '1.5' });
    else if ((match = /^solid-(c[1-6]|ink|muted)$/.exec(cls))) Object.assign(paint, { fill: color(match[1]), stroke: 'none' });
    else if (cls === 'line') Object.assign(paint, { fill: 'none', stroke: palette.muted, 'stroke-width': paint['stroke-width'] || '1.75' });
    else if ((match = /^line-(c[1-6]|ink)$/.exec(cls))) Object.assign(paint, { fill: 'none', stroke: color(match[1]), 'stroke-width': paint['stroke-width'] || '1.75' });
    else if (cls === 'arrow') Object.assign(paint, { fill: 'none', stroke: paint.stroke || palette.muted, 'stroke-width': paint['stroke-width'] || '1.75', arrow: true });
    else if (cls === 'ink') paint.fill = palette.ink;
    else if (cls === 'muted') paint.fill = palette.muted;
    else if (cls === 'paper') paint.fill = palette.paper;
    else if ((match = /^label-(c[1-6])$/.exec(cls))) paint.fill = color(match[1]);
    // An atom in its element color (CPK, the same in every theme), with a thin edge so white hydrogen shows.
    else if ((match = /^atom-([A-Z][a-z]?)$/.exec(cls)) && ELEMENTS[match[1]]) Object.assign(paint, { fill: ELEMENTS[match[1]].color, stroke: palette.ink, 'stroke-opacity': '0.35', 'stroke-width': '1.5' });
    // A dashed stroke: hydrogen bonds and other attractions between molecules, hidden or projected edges.
    else if (cls === 'dash') paint['stroke-dasharray'] = '7 6';
  }
  return paint;
}
