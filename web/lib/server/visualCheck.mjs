// Server-only: checks a visual Claude wrote before it is cached or shown (lib/server/claudeVisual.mjs).
// Two kinds of check:
//   checkVisual(spec)  fixes what can be fixed in place (a hand-placed bond snapped to the atoms it
//                      joins, a repeated label) and lists what can't (atoms placed by hand instead of a
//                      molecule, a stick that joins nothing, SVG labels on top of each other).
//   factCheck(...)     a quick second model reads the labels, title and alt against the request and
//                      flags clear factual errors.
// Anything listed goes back to Claude for one more try (writeVisual).
import { aiChat } from './aiChat.mjs';
import { smallChatProvider } from './aiProvider.mjs';
import { ELEMENTS } from '../molecule.mjs';

const ELEMENT_NAME = new RegExp(`^(?:${Object.values(ELEMENTS).map(el => el.name).join('|')}|aluminium|sulphur)(?:\\s+atom)?\\b`, 'i');
const ELEMENT_SYMBOL = new RegExp(`^(?:${Object.keys(ELEMENTS).join('|')})\\d*[+-]?(?:\\s*\\([^)]*\\))?$`);
const looksLikeAtom = label => ELEMENT_NAME.test(label) || ELEMENT_SYMBOL.test(label);
const CONNECTOR = /\b(bond|link|connect|stick)/i;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const length = a => Math.hypot(a[0], a[1], a[2]);

// The radius of the smallest sphere around a part (good enough to tell "touches" from "floats").
function reach({ shape, size: [a = 1, b = a, c = a], points, profile, outline }) {
  if (shape === 'sphere') return a;
  if (shape === 'tube') return Math.max(...points.map(p => length(p))) + a;
  if (shape === 'lathe') return Math.max(...profile.map(([r, y]) => Math.hypot(r, y)));
  if (shape === 'extrude') return Math.max(...outline.map(([x, y]) => Math.hypot(x, y, a / 2)));
  if (shape === 'box') return Math.hypot(a, b, c) / 2;
  if (shape === 'torus') return a + b;
  if (shape === 'coil') return Math.hypot(a + b, c / 2);
  if (shape === 'plane') return Math.hypot(a, b) / 2;
  return Math.hypot(a, b / 2); // cylinder, cone, capsule: radius, height
}

// A cylinder's axis runs along y, turned by its rotation (degrees, three.js 'XYZ' order).
function axisOf(rotation) {
  const [x, y, z] = rotation.map(d => (d * Math.PI) / 180);
  // Rotation matrix R = Rx * Ry * Rz applied to (0, 1, 0).
  const v = [0, 1, 0];
  const rz = [v[0] * Math.cos(z) - v[1] * Math.sin(z), v[0] * Math.sin(z) + v[1] * Math.cos(z), v[2]];
  const ry = [rz[0] * Math.cos(y) + rz[2] * Math.sin(y), rz[1], -rz[0] * Math.sin(y) + rz[2] * Math.cos(y)];
  return [ry[0], ry[1] * Math.cos(x) - ry[2] * Math.sin(x), ry[1] * Math.sin(x) + ry[2] * Math.cos(x)];
}

// The part (not `skip`) whose surface is nearest `point`, if within `slack` of it. Parts much bigger
// than the connector (`span` long) are containers, not ends: a stick inside a cell joins nothing to it.
function touching(objects, point, skip, slack, span) {
  let best = null;
  objects.forEach((item, i) => {
    if (skip.includes(i) || item.shape === 'plane' || reach(item) > Math.max(1.5, span * 1.5)) return;
    const gap = length(sub(point, item.position)) - reach(item);
    if (gap <= slack && (!best || gap < best.gap)) best = { i, gap };
  });
  return best;
}

function checkScene(scene) {
  // A ready-made model (lib/preparedModels.mjs) has nothing placed by hand to check.
  if (scene.model) return { scene, problems: [] };
  const problems = [];
  let objects = scene.objects.map(item => ({ ...item }));
  let links = scene.links.map(link => ({ ...link }));
  const molecule = scene.measured === true;
  // One molecule drawn as hand-placed balls goes through the builder instead. A picture of many molecules
  // (with dashed attractions between them) is drawn by hand on purpose.
  if (!molecule && !links.some(link => link.dashed)) {
    const atoms = objects.filter(item => item.shape === 'sphere' && looksLikeAtom(String(item.label || '').trim()));
    if (atoms.length >= 2) problems.push('This shows atoms placed by hand. Give the molecule as "molecule" (atoms and bonds) so its real shape, bond lengths and angles are used.');
  }
  // Thin cylinders placed by hand as connectors: snapped to the two parts they join, or flagged.
  const drop = new Set();
  objects.forEach((item, i) => {
    if (!['cylinder', 'capsule'].includes(item.shape) || item.motion?.type === 'join') return; // a joined part follows its own ends
    const [radius, height = radius] = item.size;
    if (radius > height * 0.3) return; // a real cylindrical part, not a stick
    const axis = axisOf(item.rotation);
    const ends = [add(item.position, scale(axis, height / 2)), add(item.position, scale(axis, -height / 2))];
    const first = touching(objects, ends[0], [i], 0.6, height);
    const second = first && touching(objects, ends[1], [i, first.i], 0.6, height);
    // Only a stick between two balls (atoms, nodes) is a connector; an axle between wheels is a real part.
    const balls = first && second && objects[first.i].shape === 'sphere' && objects[second.i].shape === 'sphere'
      && (!item.label || CONNECTOR.test(item.label)) && length(sub(objects[first.i].position, objects[second.i].position)) > 0.05;
    if (balls) {
      links.push({ from: objects[first.i].position, to: objects[second.i].position, color: item.color, arrow: false, label: item.label, radius: Math.min(0.3, Math.max(0.03, radius)) });
      drop.add(i);
    } else if (CONNECTOR.test(item.label || '') && !(first && second)) {
      problems.push(`"${item.label}" doesn't reach both parts it joins. Join parts with a link from centre to centre.`);
    }
  });
  objects = objects.filter((_, i) => !drop.has(i));
  // Links that stop short of, or overshoot, a ball they obviously join: snapped to its centre.
  // A molecule's sticks and angle arc are built from measured geometry (lib/molecule.mjs): its half
  // bonds end between two atoms on purpose, so they are never snapped.
  if (!molecule) links = links.map(link => {
    if (link.arrow) return link; // a force or direction can start on a surface
    const fixed = { ...link };
    for (const end of ['from', 'to']) {
      const hit = touching(objects.map(item => (item.shape === 'sphere' ? item : { ...item, shape: 'plane' })), link[end], [], 0.5, length(sub(link.to, link.from)));
      if (hit && length(sub(link[end], objects[hit.i].position)) > 1e-3) fixed[end] = objects[hit.i].position;
    }
    // Never fold a link onto one point: a link whose two ends met the same ball stays as drawn.
    return length(sub(fixed.to, fixed.from)) > 0.05 ? fixed : link;
  });
  // A joined part whose ends aren't both in the finished model would float where it was put: it is left out. (Only here,
  // on the finished spec: while a model streams in, its ends may still be coming, and the renderer hides it until then.)
  objects = objects.filter(item => item.motion?.type !== 'join'
    || [item.motion.from, item.motion.to].every(id => objects.some(other => other.id === id && other.motion?.type !== 'join')));
  // Something must be drawn: at least one part with a size, or a link with a length.
  const drawn = objects.filter(item => item.size.some(v => v > 0.01)).length + links.filter(link => length(sub(link.to, link.from)) > 0.05).length;
  if (!drawn) problems.push('Nothing in this scene is visible: every part has no size and every link has no length.');
  // A label repeated on several parts is shown once (the first).
  const seen = new Set();
  objects = objects.map(item => {
    const key = String(item.label || '').toLowerCase();
    if (!key) return item;
    if (seen.has(key)) return { ...item, label: '' };
    seen.add(key);
    return item;
  });
  // The same part twice in one place.
  const unique = [];
  objects.forEach(item => {
    // A named part (another is joined to it) or a joined part (drawn between its ends, wherever it was put) is never a copy.
    if (item.id || item.motion?.type === 'join') { unique.push(item); return; }
    // A patch (cap), or a layer just over a body in its own color or see-through (an ocean over the crust), is its own part.
    if (!unique.some(other => other.shape === item.shape && other.color === item.color && other.opacity === item.opacity && (other.cap || 0) === (item.cap || 0) && (other.cutaway || 0) === (item.cutaway || 0) && length(sub(other.position, item.position)) < 0.05 && Math.abs(other.size[0] - item.size[0]) < 0.05
      && other.rotation.every((v, k) => Math.abs(v - item.rotation[k]) < 0.5)
      // Paths and outlines are the part's shape: two tubes at the origin along different paths are two parts.
      && JSON.stringify([other.points, other.profile, other.outline]) === JSON.stringify([item.points, item.profile, item.outline]))) unique.push(item);
  });
  // A model must read as solid: when nearly every part is see-through (a jet engine drawn all in glass
  // showed only its labels), the inner parts are made solid and only the biggest shell stays clear.
  const clear = item => item.opacity < 0.5 || item.finish === 'glass';
  if (!molecule && unique.length >= 3 && unique.filter(item => !clear(item)).length < unique.length * 0.3) {
    const volume = item => item.size.reduce((a, b) => a * Math.max(b, 0.05), 1);
    const shell = unique.reduce((best, item, i) => (volume(item) > volume(unique[best]) ? i : best), 0);
    unique.forEach((item, i) => {
      if (i === shell || !clear(item)) return;
      unique[i] = { ...item, opacity: 1, ...(item.finish === 'glass' ? { finish: 'satin' } : {}) };
    });
  }
  return { scene: { ...scene, objects: unique, links }, problems };
}

// The characters a reader sees in a text element: everything outside tags, each entity as one
// character. Only measured and quoted in a problem note, never put back into markup.
function visibleText(markup) {
  let out = '';
  let inTag = false;
  for (const ch of markup) {
    if (ch === '<') inTag = true;
    else if (ch === '>') inTag = false;
    else if (!inTag) out += ch;
  }
  return out.replace(/&[a-z#0-9]+;/gi, 'x').trim();
}

// SVG text boxes, estimated from position, size and anchor (no layout engine on the server).
function svgLabels(svg) {
  if (/\stransform\s*=/.test(svg)) return null; // moved or scaled groups: can't place their text reliably
  const view = /viewBox="([\d.\s-]+)"/.exec(svg)?.[1]?.trim().split(/\s+/).map(Number) || [0, 0, 800, 500];
  const boxes = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
    if (/<tspan/.test(match[2])) continue;
    const attr = name => new RegExp(`\\s${name}="([^"]*)"`).exec(match[1])?.[1];
    const words = visibleText(match[2]);
    const x = Number(attr('x'));
    const y = Number(attr('y'));
    if (!words || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const size = Number(attr('font-size')) || 16;
    const width = words.length * size * 0.55;
    const anchor = attr('text-anchor') || 'start';
    const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
    boxes.push({ words, left, right: left + width, top: y - size * 0.8, bottom: y + size * 0.2 });
  }
  return { boxes, view };
}

function checkSvg(svg) {
  const read = svgLabels(svg);
  if (!read) return [];
  const { boxes, view: [vx, vy, vw, vh] } = read;
  const problems = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (overlapX > 4 && overlapY > 3) problems.push(`The labels "${a.words.slice(0, 30)}" and "${b.words.slice(0, 30)}" overlap; move them apart.`);
    }
    const box = boxes[i];
    if (box.left < vx - 2 || box.right > vx + vw + 2 || box.top < vy - 2 || box.bottom > vy + vh + 2) problems.push(`The label "${box.words.slice(0, 30)}" runs outside the picture.`);
  }
  return problems.slice(0, 4);
}

// The checks that need no model: returns { spec (fixed), problems }.
export function checkVisual(spec) {
  if (spec?.kind === 'scene3d') {
    const { scene, problems } = checkScene(spec.scene);
    return { spec: { ...spec, scene }, problems };
  }
  if (spec?.kind === 'svg') return { spec, problems: checkSvg(spec.svg) };
  return { spec, problems: [] };
}

// What a visual says, in plain lines, for the fact check.
// The part a 3D point sits on or nearest to, by label (for describing arrows).
function nearestPart(objects, point) {
  let best = null;
  objects.forEach((item, i) => {
    const gap = length(sub(point, item.position)) - reach(item);
    if (!best || gap < best.gap) best = { gap, name: item.label || `${item.shape} ${i + 1}` };
  });
  return best ? `${best.name}${best.gap > 0.5 ? ' (not touching it)' : ''}` : 'empty space';
}

function svgView(svg) {
  return /viewBox="([\d.\s-]+)"/.exec(svg)?.[1]?.trim().split(/\s+/).map(Number) || [0, 0, 800, 500];
}

// The drawn shapes of an SVG in words, for the fact check: where each atom, line and arrow is and how
// it is styled, so conventions (dashed hydrogen bonds, where force arrows start) can be checked.
function svgShapes(svg) {
  const out = [];
  const num = (attrs, name) => { const value = Number(new RegExp(`\\s${name}="([-\\d.]+)"`).exec(attrs)?.[1]); return Number.isFinite(value) ? Math.round(value) : null; };
  const cls = attrs => /\sclass="([^"]*)"/.exec(attrs)?.[1] || 'unstyled';
  for (const match of svg.matchAll(/<(circle|ellipse|line|rect|polyline|polygon|path)\b([^>]*)>/g)) {
    const [, tag, attrs] = match;
    if (tag === 'circle' || tag === 'ellipse') out.push(`${tag} [${cls(attrs)}] at ${num(attrs, 'cx')},${num(attrs, 'cy')} r ${num(attrs, 'r') ?? num(attrs, 'rx')}`);
    else if (tag === 'line') out.push(`line [${cls(attrs)}] ${num(attrs, 'x1')},${num(attrs, 'y1')} to ${num(attrs, 'x2')},${num(attrs, 'y2')}`);
    else if (tag === 'rect') out.push(`rect [${cls(attrs)}] at ${num(attrs, 'x')},${num(attrs, 'y')} size ${num(attrs, 'width')}x${num(attrs, 'height')}`);
    else {
      const points = (/\s(?:points|d)="([^"]*)"/.exec(attrs)?.[1] || '').match(/-?\d+(?:\.\d+)?/g) || [];
      if (points.length >= 4) out.push(`${tag} [${cls(attrs)}] from ${Math.round(points[0])},${Math.round(points[1])} to ${Math.round(points[points.length - 2])},${Math.round(points[points.length - 1])}`);
    }
    if (out.length >= 60) break;
  }
  return out;
}

export function describeVisual(spec) {
  const lines = [`Kind: ${spec.kind}`, `Title: ${spec.title}`, `Alt text: ${spec.alt}`];
  if (spec.kind === 'scene3d') {
    const labels = spec.scene.objects.map(item => item.label).filter(Boolean);
    if (labels.length) lines.push(`Labels on parts: ${labels.join('; ')}`);
    const tags = (spec.scene.tags || []).map(tag => tag.text);
    if (tags.length) lines.push(`Other labels: ${tags.join('; ')}`);
    const counts = {};
    spec.scene.objects.forEach(item => { if (String(item.color).startsWith('el-')) counts[item.color.slice(3)] = (counts[item.color.slice(3)] || 0) + 1; });
    if (Object.keys(counts).length) lines.push(`Atoms drawn: ${Object.entries(counts).map(([el, n]) => `${n} ${el}`).join(', ')}${spec.scene.measured ? ' (shape and geometry computed from measured chemistry)' : ' (placed by hand)'}`);
    const dashed = spec.scene.links.filter(link => link.dashed).map(link => `${nearestPart(spec.scene.objects, link.from)} to ${nearestPart(spec.scene.objects, link.to)}`);
    if (dashed.length) lines.push(`Dashed links (attractions): ${dashed.slice(0, 10).join('; ')}`);
    const linkLabels = spec.scene.links.map(link => link.label).filter(Boolean);
    if (linkLabels.length) lines.push(`Labels on links: ${linkLabels.join('; ')}`);
    const moving = spec.scene.objects.filter(item => item.motion).map(item => `${item.label || item.shape} ${item.motion.type === 'slide' ? `slides ${item.motion.distance} along` : item.motion.type === 'spin' ? 'spins about' : 'swings about'} [${item.motion.axis.join(', ')}] every ${item.motion.seconds}s${item.motion.phase ? ` (phase ${item.motion.phase})` : ''}`);
    if (moving.length) lines.push(`Moving parts: ${moving.slice(0, 12).join('; ')}`);
    const arrows = spec.scene.links.filter(link => link.arrow).map(link => `arrow from ${nearestPart(spec.scene.objects, link.from)} towards ${nearestPart(spec.scene.objects, link.to)}${link.label ? ` ("${link.label}")` : ''}`);
    if (arrows.length) lines.push(`Arrows: ${arrows.slice(0, 12).join('; ')}`);
  } else if (spec.kind === 'svg') {
    const words = [...spec.svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => visibleText(m[1]).replace(/\s+/g, ' ')).filter(Boolean);
    lines.push(`Text in the picture: ${words.join('; ')}`);
    const shapes = svgShapes(spec.svg);
    if (shapes.length) lines.push(`Shapes (x, y in a ${svgView(spec.svg).slice(2).join(' by ')} picture; class says color and style):\n${shapes.join('\n')}`);
  } else if (spec.kind === 'mermaid') {
    lines.push(`Mermaid source:\n${spec.code}`);
  } else if (spec.kind === 'stats') {
    lines.push(`Share card "${spec.stats.headline}": ${spec.stats.items.map(item => `${item.label} ${item.value}${item.unit ? ` ${item.unit}` : ''}${item.detail ? ` (${item.detail})` : ''}`).join('; ')}${spec.stats.note ? `. Note: ${spec.stats.note}` : ''}`);
  } else if (spec.kind === 'chart') {
    lines.push(`Chart (${spec.chart.type}): labels ${spec.chart.labels.join(', ')}; ${spec.chart.series.map(series => `${series.name}: ${series.values.join(', ')}`).join(' | ')}; axes ${spec.chart.x} / ${spec.chart.y} ${spec.chart.unit}`);
  }
  return lines.join('\n').slice(0, 3000);
}

const CHECK_PROMPT = `You check a study visual for factual errors before a student sees it. Reply with only a JSON object: {"ok": true} or {"ok": false, "problems": ["..."]}.
Flag only clear errors a teacher would mark wrong: a wrong name or label, a wrong number, a wrong part or structure, a part the request needs that is missing, a caption that contradicts the drawing, or a broken convention of the field: a hydrogen bond or other attraction between molecules drawn solid or between two heavy atoms instead of dashed from H to O, N or F; one element in different colors; a force arrow that does not start on the object it acts on, or forces that should balance but don't; a quantity shown as something else (a pressure drawn as one single force); wrong notation or units. Do not flag style, simplification, layout or wording choices. Each problem is one short sentence saying what to change.`;

// { ok, problems } from a quick model; any failure counts as ok (the check never blocks a visual).
export async function factCheck({ spec, request = '', text = '', env = process.env, fetch: fetchImpl = globalThis.fetch, timeoutMs = 12000, signal = null }) {
  const provider = smallChatProvider(env);
  if (!provider.key) return { ok: true, problems: [] };
  const reply = await aiChat(provider, {
    system: CHECK_PROMPT,
    user: [request ? `STUDENT ASKED FOR:\n${String(request).slice(0, 400)}` : '', `STUDY TEXT:\n${String(text).slice(0, 1500)}`, `THE VISUAL:\n${describeVisual(spec)}`].filter(Boolean).join('\n\n'),
    maxTokens: 600,
    json: true,
    timeoutMs,
    retries: 0,
    fetchImpl,
    signal,
  });
  try {
    const parsed = JSON.parse(reply?.text || '');
    const problems = Array.isArray(parsed?.problems) ? parsed.problems.map(item => String(item).slice(0, 200)).filter(Boolean).slice(0, 4) : [];
    return parsed?.ok === false && problems.length ? { ok: false, problems } : { ok: true, problems: [] };
  } catch {
    return { ok: true, problems: [] };
  }
}
