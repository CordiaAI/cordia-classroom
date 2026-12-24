// Server-only: Claude writes one visual for /api/visual (replacing Napkin). Claude picks the kind that
// shows the idea best (Mermaid, labeled SVG, chart, or, where the request allows, a three.js scene)
// and returns it as data; lib/visualSpec.mjs checks it before it is cached or sent to the browser.
import { aiChat } from './aiChat.mjs';
import { chatProvider, smallChatProvider } from './aiProvider.mjs';
import { KINDS_2D, KINDS_ALL, MAX_PARTS, REAL_ROLES, bodyUnder, cleanSpec, copyAt, facing, specProblem, svgPaint } from '../visualSpec.mjs';
import { checkVisual, factCheck } from './visualCheck.mjs';
import { LIGHT_PALETTE } from '../visualPalette.mjs';
import { partialReader, readPartial } from '../visualStream.mjs';

export { LIGHT_PALETTE };

const KIND_RULES = {
  mermaid: `- "mermaid": steps, cycles, sequences, timelines, hierarchies, decision paths, cause and effect, concept maps. Field "mermaid": Mermaid source starting with flowchart, sequenceDiagram, timeline, mindmap, stateDiagram-v2, classDiagram or erDiagram. Node labels of 6 words or fewer in double quotes, at most 14 nodes; use top-to-bottom (TD) when more than 4 nodes would sit in one row, so labels stay readable on a phone. No style, classDef, click or %%{init} lines.`,
  chart: `- "chart": numbers to compare, parts of a whole, or change over time, only when the MATERIAL or the request gives the numbers. Every value is drawn and labeled on the chart, so give them all; put grades, scores and percentages on one axis with their unit. Field "chart": {"type": "bar" | "line" | "pie", "labels": [...], "series": [{"name": "...", "values": [...]}], "x": "axis title", "y": "axis title", "unit": "%"}. Up to 5 series, each with one value per label. Use the numbers exactly as given; never invent data.`,
  stats: `- "stats": a share card of a few headline figures (a student's own progress to show friends, a summary of key numbers), only with figures the TEXT or MATERIAL gives. Field "stats": {"headline": "up to 8 words", "items": [{"value": "14", "unit": "days", "label": "Study streak", "detail": "best 21 days"}], "note": "what period the figures cover"}. 2 to 6 items; each value is a real number from the material, exactly as given; leave out anything without a number.`,
  svg: `- "svg": a labeled picture of parts and how they fit together: a structure, a layout, an annotated figure, a side-by-side comparison, an infographic. Field "svg": one <svg viewBox="0 0 800 500"> using only g, rect, circle, ellipse, line, polyline, polygon, path, text and tspan. Color only through class: "box" (neutral shape), "box-c1" to "box-c6" (tinted shape), "solid-c1" to "solid-c6", "line", "line-c1" to "line-c6", "arrow" (adds an arrowhead, e.g. class="arrow line-c2"), "dash" (dashed, e.g. class="line dash"), "atom-H", "atom-C", "atom-O", "atom-N" and any element symbol (an atom in its standard element color), and for text "ink", "muted", "label-c1" to "label-c6". No fill, stroke, style or color attributes, no images, links, scripts or fonts. Text 20 to 28 units tall (it is read on phones too), at most 8 labels, with text-anchor where it helps; labels never overlap each other or cross a shape's edge, and everything stays inside the viewBox with 24 units of margin.`,
  scene3d: `- "scene3d": only when the idea is about shape, arrangement or motion in space (a molecule, a solid, a structure, an arrangement of parts in space, vectors, an orbit) and a flat picture would lose that. Field "scene", one of two forms:
  A molecule or polyatomic ion: {"spin": true, "molecule": {"atoms": [{"el": "O", "label": "Oxygen", "charge": 0}, {"el": "H"}, {"el": "H"}], "bonds": [[0, 1, 1], [0, 2, 1]]}}. List every atom, every hydrogen included, by element symbol; each bond once as [atom index, atom index, order] with order 1, 2, 3, or 1.5 for aromatic and resonance bonds; "charge" only on charged atoms. Give no positions, sizes or colors: the shape, bond lengths, angles and element colors are worked out from measured chemistry. Label at most one atom of each element plus what the question is about, 1 to 3 words each. Use this for every molecule, never spheres placed by hand. Keep it under 80 atoms (for a big molecule show the part that matters).
  Anything else: {"camera": [x, y, z], "spin": true, "objects": [{"shape": "sphere" | "box" | "cylinder" | "cone" | "torus" | "capsule" | "plane" | "tube" | "lathe" | "extrude" | "coil" | "gear", "position": [x, y, z], "size": [...], "rotation": [degrees x, y, z], "color": "c1" to "c6" | "ink" | "muted" | "black" | "white" | "grey" | "metal" | "brown" | "gold" | "ivory" | "tan" | "red" | "green" | "blue" | "yellow", "finish": "matte" | "satin" | "gloss" | "metal" | "glass", "opacity": 0.15 to 1, "label": "short name", "orbit": {"center": [x, y, z], "radius": r, "seconds": s, "tilt": degrees}, "motion": {"type": "spin" | "slide" | "swing", "axis": "x" | "y" | "z", "seconds": s, "phase": 0 to 1, "about": [x, y, z], "distance": d, "angle": degrees}}], "links": [{"from": [x, y, z], "to": [x, y, z], "color": "muted", "arrow": false, "dashed": false, "label": ""}]}. size: sphere [radius], with "cutaway": degrees (a wedge taken out, opening toward +z, to show the layers inside; give each layer its own sphere with the same cutaway) or "cap": degrees (only the patch of the sphere's surface around +y: a dark patch, a crater floor, an ice cap, a continent; centred where the body it lies on is centred, its radius just over that body's, turned by rotation so the patch faces its spot); box [width, height, depth]; cylinder [radius, height] or [top radius, height, bottom radius], with "sides": 3 to 12 for a part with flat faces (a hex nut, a prism); cone and capsule [radius, height]; torus [radius, tube]; plane [width, depth]; tube [radius] with "points": [[x, y, z], ...] (a smooth tube through them, relative to position: a DNA backbone, a pipe, a wire, a vessel); lathe with "profile": [[radius, height], ...] from bottom to top, turned around the y axis (a part that is round all the way around: a piston, a bottle, a bowl, a cell's outline); extrude [depth] with "outline": [[x, y], ...] (a flat outline given depth, facing z: a lid, a bracket, a blade, and any part known by its outline from the side, such as a horse's head, a leaf or a tooth; turn it to stand upright); coil [radius, wire radius, height] with "turns" (a spring, a coiled wire, a spiral), its axis along y; gear [radius, depth] with "teeth" and "hole" (0.05 to 0.7 of the radius, optional), facing z (a gear, a sprocket, a toothed wheel). "id": a short name, never shown, for a part another part is joined to. Build each major part from the sub-shapes that give it its real outline and features (a shaft with its offsets and collars, a housing with its flanges and fixings, an organ with its chambers and vessels), never one primitive standing in for it. Build each real part from the shape that matches it, so the model looks like the object (a curved or shaped part is never a plain box), and give a detailed object as many parts as it needs (up to 120). "repeat" copies one part: {"count": 2 to 64, "axis": "x" | "y" | "z", "about": [x, y, z]} around an axis (fan or turbine blades, gear teeth, spokes, bolts in a ring; add "angle" for less than a full turn and "rise" to climb the axis like a helix), or {"count": 2 to 64, "step": [dx, dy, dz]} along a line (cylinders in a row, ribs, rungs), with "rows": m and "row_step": [dx, dy, dz] for a grid (tiles, keys, cells) and "alternate": a second color for every other copy (a checkered board, striped bands); or {"at": [[x, y, z], ...]}, each copy's own place, for members that stand at known places (pieces on their starting squares, a pair on either side): copy the places, never work out a step for them; or {"count": n, "scatter": true, "about": the body's centre, "spread": degrees from the first one (180 for the whole surface)} for features spread over a round surface (craters, spots, clouds), each copy turned about the centre so it lies on the surface facing out; "phase_step" offsets each copy's motion. Use it for every set of identical parts and every grid, so the whole object is there: a fan has all its blades, a board all its squares, a set all its pieces in their real places. A simple model uses simpler shapes, never fewer of them. A repeated part with an "id" names its copies id#2, id#3 and so on, and a joined part with a repeat ({"count": n}) joins copy n of each end: four pistons, four crank pins and four rods are three parts, not twelve. For example, a jet engine's fan: {"shape": "lathe", "profile": [[0, 0], [0.45, 0.25], [0.8, 0.8]], "position": [0, 0, 2.6], "rotation": [-90, 0, 0], "color": "metal", "finish": "metal", "label": "Spinner", "motion": {"type": "spin", "axis": "z", "about": [0, 0, 0], "seconds": 1.2}} and {"shape": "box", "size": [0.32, 1.4, 0.04], "position": [0, 1.15, 2.4], "rotation": [0, 28, 0], "color": "metal", "finish": "metal", "label": "Fan blades", "repeat": {"count": 22, "axis": "z", "about": [0, 0, 0]}, "motion": {"type": "spin", "axis": "z", "about": [0, 0, 0], "seconds": 1.2}}. finish is how the surface looks (metal for steel and aluminium, glass for a clear part, gloss for paint or plastic shells, matte for rubber and tissue). Keep everything within -8 to 8. Parts that touch or attach in reality touch in the model; parts inside another (organelles in a cell) sit fully inside it and show through a lower opacity on the outer part; a body made of layers (a planet, an eye, a cable) is cut open with cutaway instead, every layer opaque and its own color, so each shows as a band on the cut. A feature on a surface (a patch, a crater, a continent) lies on that surface, never a whole sphere or ring standing off it, and on the side the camera sees when the subject allows. Label only what shows from the starting view (the camera looks toward the origin from "camera"). Keep real proportions where they matter and say in the alt text what is not to scale. Show a fixed connection (a bond, a line between nodes) with a link from centre to centre, never a cylinder placed by hand (a real part that moves with two others, such as a rod or a lever, is joined instead); dashed true for an attraction rather than a bond (a hydrogen bond from an H to the O, N or F of the next molecule). Atoms in a picture of many molecules use the element colors el-H, el-O, el-C, el-N (and so on), the same as a molecule model. c1 to c6, ink and muted follow the page theme (ink turns light in dark mode); a part whose real color is a fact (black tyres, white bone, steel, a wooden frame, gold, a light wood or ivory surface, a red apple, green leaves) uses black, white, grey, metal, brown, gold, ivory, tan, red, green, blue or yellow, which stay the same in every theme; a real object is drawn in its real colors, never in c1 to c6. Label only the parts that matter, each part once, 1 to 3 words. orbit is for things that move around a center (leave it out otherwise). motion is for parts that move in reality: a machine or living mechanism (an engine, a turbine, gears, a pump, a heart) is shown running, every moving part moving, unless the student asks for it still; it is also for anything whose idea is how it moves: spin turns a part about an axis through "about" (a crankshaft, a gear, a wheel); slide moves it back and forth by "distance" along the axis (a piston, a valve); swing rocks it by "angle" (a pendulum, a rocker arm); join {"type": "join", "from": id, "to": id} makes the part (its length along y) span the centres of those two parts and follow them as they move (a rod between a turning crank and a sliding piston, a lever, a cable, a tendon between two bones). Parts that move together share seconds, and phase keeps their timing (the pistons of an engine fire in order). Leave motion out otherwise. Links also draw forces and directions (arrow true).`,
};

export function visualPrompt(kinds) {
  return `You turn study material into one visual for a student. Reply with only a JSON object:
{"kind": "...", "title": "3 to 8 words naming what it shows", "alt": "one or two sentences saying what the visual shows, for someone who can't see it", ...the field for that kind}

Pick the kind that makes the idea clearest.${kinds.includes('scene3d') ? ' Follow what the student asked for: when they ask for something in 3D, a model they can turn, or the shape of a molecule or object, the kind is "scene3d", built with the real shape and proportions. 3D is for things that have a shape in space. When the subject has none (code, a process, an argument, a timeline), a 3D model would only be blocks standing in for words: draw the clearest 2D kind and say in the alt text that it has no physical shape.' : ''}
${kinds.map(kind => KIND_RULES[kind]).join('\n')}

Content:
- Show what the TEXT asks for, and only that: when it asks for just one part of something bigger (just the Earth from a solar system, just one organ), the rest is left out and that part fills the model. Keep names, numbers, dates and terms exactly as the TEXT and MATERIAL write them; add only accurate general knowledge needed to connect them.
- Everything shown must be scientifically correct: right parts, right names, right numbers, right structure. Leave out anything you are unsure of rather than guess.
- Draw by each field's standard conventions, as a textbook would. Where a picture shows these, they apply:
  - Atoms: each element always in its element color (atom- classes), the same everywhere in the picture. Covalent bonds are solid lines from atom to atom. Hydrogen bonds and other attractions between molecules are dashed and run from the hydrogen of one molecule to the O, N or F of the next, never solid and never heavy atom to heavy atom.
  - Forces: each arrow starts on the object it acts on and points the way it acts, with length showing size. Balanced forces are equal and opposite; unbalanced ones show the net force. Label each force by what exerts it.
  - Many particles (a liquid, a gas, a crowd of cells) sit in a natural, uneven arrangement, not a rigid grid, unless the material is a crystal or lattice.
  - Show a quantity by what defines it (a pressure as force per area, an energy as a cost or difference), not by a picture that suggests a different quantity.
  - Standard notation: chemical formulas with subscripts (H₂O), charges and partial charges as superscripts or δ+ and δ−, units in SI with their symbols, → for a reaction and ⇌ for an equilibrium.
- Figures about the student (grades, study time, streaks, scores, counts) come only from the TEXT and MATERIAL, exactly as given. Never invent one, never round it into a vague phrase, and never fill a space with a line that has no figure; when a figure the request wants isn't given, leave it out and say so in the alt text.
- Every label is short and specific; no filler labels, no decorative elements.
- No preamble, no markdown, nothing outside the JSON object.`;
}

export function visualRequest({ text, context = '', request = '', fix = [], plan = null }) {
  return [
    fix.length ? `A CHECK OF YOUR LAST VISUAL FOUND THESE PROBLEMS. Write it again with them fixed:\n${fix.map(item => `- ${item}`).join('\n')}` : '',
    request ? `STUDENT ASKED FOR:\n${String(request).slice(0, 3000)}` : '',
    plan ? `PLAN (already checked; build exactly this: every part, in this order, with these shapes, places, sizes and motions, and these facts):\n${planText(plan)}` : '',
    `TEXT:\n${String(text).slice(0, 2000)}`,
    context ? `MATERIAL AROUND IT (context only):\n${String(context).slice(0, 1500)}` : '',
  ].filter(Boolean).join('\n\n');
}

// A stored SVG file is shown through <img>, so its colors are baked in as one style sheet.
export function bakeSvg(svg, palette = LIGHT_PALETTE) {
  const classes = new Set();
  String(svg).replace(/\sclass\s*=\s*"([^"]*)"/g, (_, value) => { classes.add(value.trim()); return ''; });
  const rules = [...classes].filter(Boolean).map(value => {
    const paint = svgPaint(value, palette);
    const css = Object.entries(paint).filter(([key]) => key !== 'arrow').map(([key, val]) => `${key}:${val}`).join(';');
    const selector = value.split(/\s+/).map(cls => `.${cls.replace(/[^a-z0-9-]/gi, '')}`).join('');
    return css && selector !== '.' ? `${selector}{${css}${paint.arrow ? ';marker-end:url(#cv-arrow)' : ''}}` : '';
  }).filter(Boolean).join('');
  const defs = `<defs><marker id="cv-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${palette.muted}"/></marker></defs>`;
  const style = `<style>text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;fill:${palette.ink}}${rules}</style>`;
  return String(svg).replace(/^<svg([^>]*)>/i, (open, attrs) => `<svg${/xmlns=/.test(attrs) ? attrs : ` xmlns="http://www.w3.org/2000/svg"${attrs}`}>${style}${defs}`);
}

// One attempt: { spec } or { fallback, why, problem } (why is for the logs and the page's note; problem,
// when there is one, says what a second try should fix).
// A 3D model that runs out of time (or room) keeps the parts it finished, which the student already watched
// appear, when there are at least this many: a usable model instead of nothing.
const KEEP_PARTS = 8;

async function attempt(provider, { text, context, request, kinds, fix = [], plan = null, detailed = false, effort = 'low', timeoutMs, fetchImpl, onEvent, signal, now = Date.now, trace = null }) {
  const reader = onEvent ? partialReader(onEvent) : null;
  const began = now();
  let written = '';
  const reply = await aiChat(provider, {
    system: visualPrompt(kinds),
    user: visualRequest({ text, context, request, fix, plan }),
    // A 3D model is long; a detailed build writes from a checked plan that already says each part's shape, place and
    // size (worked out at medium effort while planning), so the build itself writes at low effort. At medium it spent
    // 70 to 95 s thinking before its first part and ran out of time (car engine, 12-22); the plan carries that thinking.
    maxTokens: kinds.includes('scene3d') ? (detailed ? 16000 : 8000) : 6000,
    effort,
    json: true,
    timeoutMs,
    retries: 0,
    fetchImpl,
    onText: delta => { written += delta; reader?.push(delta); },
    signal,
  });
  trace?.({ stage: detailed ? 'build' : 'attempt', ms: now() - began, chars: written.length, ...(reply?.usage ? { usage: reply.usage } : {}), ...(reply?.cutOff ? { cutOff: true } : {}) });
  if (!reply?.text || reply.cutOff) {
    const kept = signal?.aborted ? null : keptParts(written, kinds);
    if (kept) { console.warn(`[visual] kept ${kept.scene.objects.length} finished parts of a model that ${reply?.cutOff ? 'was cut off' : 'ran out of time'}`); return { spec: kept, partial: true }; }
    if (reply?.cutOff) return { fallback: 'model_error', why: 'answer was cut off' };
    const late = now() - began >= timeoutMs - 1000;
    return late ? { fallback: 'timeout', why: `no answer within ${Math.round(timeoutMs / 1000)} s` } : { fallback: 'model_error', why: 'no answer (API error, see "Claude call failed" above)' };
  }
  let parsed;
  try { parsed = JSON.parse(reply.text); } catch { return { fallback: 'model_error', why: `not JSON: ${reply.text.slice(0, 120)}` }; }
  const spec = cleanSpec(parsed, kinds);
  if (!spec) {
    const problem = kinds.includes(parsed?.kind) ? specProblem(parsed) : '';
    return { fallback: 'model_error', why: `failed the check (kind ${String(parsed?.kind || '?').slice(0, 20)}${problem ? `: ${problem}` : ''})`, kind: parsed?.kind, problem };
  }
  return { spec };
}

// The finished parts of a 3D answer that stopped early, as a spec (null with fewer than KEEP_PARTS).
export function keptParts(written, kinds) {
  // A molecule appears whole or not at all: a cut-off one is never kept.
  if (!kinds.includes('scene3d') || /"molecule"\s*:/.test(written)) return null;
  const now = readPartial(written);
  if (now.kind !== 'scene3d' || now.objects.length < KEEP_PARTS) return null;
  const title = now.title || 'Model';
  // readPartial's parts are already checked (cleanScene); cleaning them again would cut repeated sets at 120 entries.
  return { kind: 'scene3d', title, alt: `${title}, partly built: it ran out of time before every part was added.`, scene: { objects: now.objects, links: now.links, ...(now.tags.length ? { tags: now.tags } : {}), camera: now.camera || [6, 4, 8], spin: now.spin } };
}

// The plan a visual is built from: { kind, title, parts: [{ name, build, count, moves }], facts }.
const PLAN_PROMPT = kinds => `You plan one visual for a student before it is drawn. Nothing is drawn from this plan until it has been checked, so get it right here. Reply with only a JSON object:
{"kind": ${kinds.map(kind => `"${kind}"`).join(' | ')}, "title": "3 to 8 words", "molecule": false, "parts": [{"name": "1 to 3 words", "build": "how it is drawn", "where": "", "count": 1, "moves": ""}], "facts": ["..."]}
- kind: the kind that makes the idea clearest.${kinds.includes('scene3d') ? ' When the student asks for something in 3D or a model they can turn, it is "scene3d", if the subject has a shape in space; a subject with no physical shape (code, a process, an argument) gets the clearest 2D kind.' : ''}
- parts, for a 3D object (not a molecule): the real parts a good textbook cutaway shows, in the order they are built (the main body first, then what sits on it or inside it), as many as the detail asked for needs: about 12 to 20 for a plain request; when they ask for detail, 40 to 120 in all, each major part split into the sub-parts that give it its real outline and features (never one shape standing in for a whole part), written as 20 to 35 entries. A set of identical parts (blades, teeth, cylinders, spokes, valves, tiles, and the rods or levers joined to them) is one entry with its count, never listed one by one, and every real one is counted (a fan has all its blades, a grid all its cells); the count is how many copies of the one shape its build draws, so a part drawn as a ring holding three flaps is two entries, the ring and the flaps ×3. When the members of an object stand in a known arrangement or order (pieces on their starting squares, keys on a keyboard, bones in a hand, planets from the sun), where gives each one's place in that order: the model is built in the time it takes to write each entry once. build says which shape draws it, how, and its color (a real part in its real color: metal, grey, black, white, brown...), choosing the shape that looks like the real part: lathe (a profile turned round an axis: a spinner, a nozzle, a casing, a piston), extrude (a flat outline given depth: a blade, a gear, a bracket, a part known by its side outline), tube (a smooth path: a pipe, a manifold, a shaft line), coil (a spring, a coiled wire), gear (a toothed wheel), a cylinder with sides (a part with flat faces), tapered cylinder, cone, torus, sphere (with cutaway for a body shown in its layers, cap for a patch on a surface), capsule, box only for a part that really is a block. A part that links two moving parts (a rod, a lever, a cable) is joined to them, so it follows them. A soft or living part (an organ, a chamber, a vessel, tissue) keeps its rounded form: sphere, capsule, lathe or tube, never flat plates or blocks. For a 3D object, where gives the part's place and size in the model's units (-8 to 8, y up), such as "centre [0, 1.2, 0], 3.6 wide, 1 tall" (for a set, the first one's place and how the rest follow: a step, an axis to turn about, every one's own place when they stand at known places, or spread over a surface), worked out so the parts fit together as in the real object (what sits on what, what turns about which axis); the build copies these, so get the layout right here. A machine or living mechanism is shown running: moves says how each moving part moves (spins, slides, swings) and their timing; empty when it doesn't move.
- molecule: true only for a single molecule or ion (it is then built from measured chemistry). parts, for a molecule: its atoms and bonds. For a 2D kind: the nodes, labels, bars or shapes it shows.
- facts: the names, numbers, proportions and relationships the visual must get right, each short.
- Everything must be correct: right parts, names, numbers and structure. Leave out what you are unsure of.`;

const PLAN_CHECK_PROMPT = `You check the plan for a study visual before it is built. Reply with only a JSON object: {"ok": true} or {"ok": false, "problems": ["..."]}.
Flag only: a factual error (a wrong part, name, number, structure or order); a part the request clearly needs that is missing; a plan too simple for what was asked (a detailed model planned as a handful of parts, a set with the wrong count, order or arrangement); a machine or mechanism planned with nothing moving; a curved or shaped part planned as a plain box. Do not flag style or wording. Each problem is one short sentence saying what to change.`;

export function planText(plan) {
  const lines = (plan?.parts || []).map(part => `- ${part.name}${part.count > 1 ? ` ×${part.count}` : ''}: ${part.build}${part.where ? `; at ${part.where}` : ''}${part.moves ? `; moves: ${part.moves}` : ''}`);
  const facts = (plan?.facts || []).map(fact => `- ${fact}`);
  const form = plan?.molecule ? ['Build it as scene.molecule (atoms and bonds only; the app places them). Never place atoms by hand.'] : [];
  // The facts come first, so a long plan never loses them to the cut.
  return [`Kind: ${plan?.kind}. Title: ${plan?.title}`, ...form, ...(facts.length ? ['Facts:', ...facts] : []), 'Parts:', ...lines].join('\n'); // bounded by MAX_ENTRIES and the clipped fields, so the build sees every part listed
}

// A plan read from the model's JSON, or null.
export function readPlan(raw, kinds) {
  if (!raw || typeof raw !== 'object' || !kinds.includes(raw.kind)) return null;
  // A long field is cut at the end of its last whole clause or word, never mid-word (the plan check read a cut word as
  // a mistake in the plan and planned it again, 13 to 35 s).
  const clip = (value, size) => {
    const whole = String(value && typeof value === 'object' ? JSON.stringify(value) : value ?? '').replace(/\s+/g, ' ').trim();
    if (whole.length <= size) return whole;
    const cut = whole.slice(0, size);
    const at = Math.max(cut.lastIndexOf('; '), cut.lastIndexOf(', '), cut.lastIndexOf('. '));
    const space = cut.lastIndexOf(' ');
    return (at > size * 0.6 ? cut.slice(0, at) : space > size * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;.(]+$/, '');
  };
  const parts = (Array.isArray(raw.parts) ? raw.parts : []).slice(0, 80).map(part => ({
    name: clip(part?.name, 60),
    build: clip(part?.build, 260),
    where: clip(part?.where, 240),
    count: Math.max(1, Math.min(64, Math.round(Number(part?.count) || 1))),
    moves: clip(part?.moves, 160),
  })).filter(part => part.name);
  if (!parts.length) return null;
  return { kind: raw.kind, title: clip(raw.title, 80), molecule: raw.molecule === true, parts, facts: (Array.isArray(raw.facts) ? raw.facts : []).map(fact => clip(fact, 200)).filter(Boolean).slice(0, 20) };
}

// What the plan itself says is too thin, before any model check (a 3D object, not a molecule, needs real detail).
// A plan is only made for a detailed model, so it is held to one: enough distinct parts, and each built
// from a shape that looks like it (a plain block or a plain round rod standing in for a part is what made
// a detailed engine look like grey bricks). Reads only the plan's own shape words, never the subject.
// The most plan entries a detailed build writes in its time (the plan asks for 20 to 35).
const MAX_ENTRIES = 40;
const PLAIN = /^\s*(?:an?\s+)?(?:plain\s+|simple\s+)?(box|cylinder)\b(?![^.;]*\b(?:sides|tapered|joined)\b)/i;
export function planProblems(plan) {
  if (plan.kind !== 'scene3d' || plan.molecule) return [];
  const total = plan.parts.reduce((sum, part) => sum + part.count, 0);
  const problems = [];
  if (plan.parts.length < 20) problems.push(`Only ${plan.parts.length} distinct parts for a detailed model: split each major part into the sub-parts that give it its real outline and features (20 or more distinct parts).`);
  else if (total < 30) problems.push('Too few parts in all: count every real one (all the blades, teeth, cylinders).');
  if (plan.parts.length > MAX_ENTRIES) problems.push(`${plan.parts.length} entries is more than the build can write in time: make each set of identical parts one entry with its count (35 entries at most).`);
  const plain = plan.parts.filter(part => PLAIN.test(part.build));
  if (plain.length > plan.parts.length * 0.4) problems.push(`${plain.length} of ${plan.parts.length} parts are planned as a plain box or rod (${plain.slice(0, 4).map(part => part.name).join(', ')}): build each from the shape that looks like it (lathe, extrude, tube, coil, gear, a cylinder with sides, or several sub-shapes).`);
  return problems;
}

// Each counted set in the plan against the built model: a named part and the unnamed copies of it that follow (its
// repeat, or the same shape written out again). A set the model named but built short ("Bishops: 1 of 2") is
// reported; a set it named some other way can't be matched and is left out. Reads only the plan and the model.
const setKey = value => String(value).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/(\w)s\b/g, '$1').replace(/\s+/g, ' ').trim();
const shapeOf = part => JSON.stringify([part.shape, part.size, part.profile, part.outline, part.points, part.teeth, part.sides, part.cutaway, part.cap]);
// A patch on a body (its sphere and size): unnamed patches of any extent after a named one on that body are its copies
// (five maria of different sizes are one set).
const patchOf = part => (part.cap ? JSON.stringify([part.shape, part.size]) : null);
// Which named part each unnamed part is a copy of: the nearest named part before it of its shape, or of its body for a patch.
const copiesOf = objects => {
  const byShape = new Map();
  const byPatch = new Map();
  return objects.map(part => {
    if (part.label) { byShape.set(shapeOf(part), part); if (patchOf(part)) byPatch.set(patchOf(part), part); return null; }
    return byShape.get(shapeOf(part)) || (patchOf(part) && byPatch.get(patchOf(part))) || null;
  });
};
// An unnamed part is a copy of the nearest named part before it with the same shape, wherever it stands (as the page
// groups them, see Scene3D): inlet and exhaust valves of one shape stay two sets, and the copies a repair adds at the end
// of the model count for the set whose shape no other named part has.
const builtSets = objects => {
  const owners = copiesOf(objects);
  const built = new Map();
  objects.forEach((part, i) => {
    if (part.label) {
      const key = setKey(part.label);
      // A named tube owns no copies by shape (each runs its own path): it counts the unnamed tubes of its width written
      // right after it (a vessel's branches, the veins of a pair).
      if (part.shape === 'tube') {
        let more = 0;
        while (objects[i + 1 + more] && !objects[i + 1 + more].label && objects[i + 1 + more].shape === 'tube' && objects[i + 1 + more].size[0] === part.size[0]) more += 1;
        built.set(key, (built.get(key) || 0) + 1 + more);
        return;
      }
      built.set(key, (built.get(key) || 0) + 1);
      return;
    }
    const key = owners[i] && owners[i].shape !== 'tube' ? setKey(owners[i].label) : null;
    if (key) built.set(key, built.get(key) + 1);
  });
  return built;
};
const shortSets = (plan, spec) => {
  if (!plan || spec?.kind !== 'scene3d') return [];
  const objects = spec.scene.objects;
  const built = builtSets(objects);
  return plan.parts.filter(part => part.count > 1).flatMap(part => {
    // Built under its own name, or under the one word it ends in ("Craters" for "Large craters ×8").
    const last = setKey(part.name).split(' ').at(-1);
    const alone = plan.parts.filter(other => setKey(other.name).split(' ').at(-1) === last).length === 1;
    const key = built.has(setKey(part.name)) || !alone || !built.has(last) ? setKey(part.name) : last;
    const have = built.get(key);
    const template = objects.find(item => item.label && setKey(item.label) === key);
    // Only a set whose shape is its own can be repaired: copies of a shared shape would count for another set.
    const own = template && template.shape !== 'tube' && !objects.some(item => item.label && setKey(item.label) !== key && shapeOf(item) === shapeOf(template));
    return have !== undefined && have < part.count ? [{ part, have, template: own ? template : null }] : [];
  });
};
// Plan entries the build left out altogether: a whole set of continents, the maria. A built name (a part's, a link's
// or a tag's) that holds the entry's words, or whose words the entry holds, counts as the entry ("Partial melt" for
// "Partial melt layer"). A part's one-word name stands for an entry that ends in it ("Maria" for "Near-side maria",
// "Mantle" for "Lower mantle", but "Tycho" is not "Tycho rays"); a one-word tag only for a one-word entry (a tag "Moon" is not "Moon craters"). The build
// labels only the parts that matter, so a left-out entry may still be drawn unnamed: entries are missing only when the
// model has fewer unnamed pieces of their own (not copies of a named part) than they have parts.
const wordsOf = value => setKey(value).split(' ').map(word => word.replace(/ie$/, 'y'));
export function missingEntries(plan, spec) {
  // A measured molecule is placed by its own rules, never by hand.
  if (!plan || spec?.kind !== 'scene3d' || plan.molecule || spec.scene.measured) return [];
  const { objects, links = [], tags = [] } = spec.scene;
  const names = [...objects, ...links].filter(item => item.label).map(item => ({ words: wordsOf(item.label), tag: false }))
    .concat(tags.map(item => ({ words: wordsOf(item.text), tag: true })));
  // The last word stands for an entry only when no other entry ends in it ("Core" is neither "Inner core" nor "Outer core").
  const ends = new Map();
  plan.parts.forEach(part => { const end = wordsOf(part.name).at(-1); ends.set(end, (ends.get(end) || 0) + 1); });
  const within = (name, words) => name.words.length > 1 ? name.words.every(word => words.includes(word))
    : words.length === 1 ? words[0] === name.words[0] : !name.tag && words.at(-1) === name.words[0] && ends.get(name.words[0]) === 1;
  const missing = plan.parts.filter(part => {
    const words = wordsOf(part.name);
    return !names.some(name => within(name, words) || words.every(word => name.words.includes(word)));
  });
  const named = new Set(objects.filter(item => item.label).map(shapeOf));
  const owners = copiesOf(objects);
  // Each unnamed set (one shape) may stand for one entry: enough pieces and enough sets.
  const loose = objects.filter((item, i) => !item.label && !named.has(shapeOf(item)) && !owners[i]);
  const bare = links.filter(item => !item.label).length;
  const sets = new Set(loose.map(shapeOf)).size + bare;
  const enough = loose.length + bare >= missing.reduce((sum, part) => sum + (part.count || 1), 0) && sets >= missing.length;
  return enough ? [] : missing;
}
export function countProblems(plan, spec) {
  return shortSets(plan, spec).map(({ part, have }) => `${part.name}: ${have} of ${part.count} built`);
}

// A model built short of its plan (1 of 14 craters, 2 of 4 veins) gets the missing copies of each short set, written
// as places only: every copy is the set's first part moved and turned there, so it is the same part and the page
// groups it with the rest. Added at the end, so a model already shown only grows. One short call; the model as it was
// when the call fails.
const REPAIR_PROMPT = `You place the missing copies of parts in a 3D study model that was built short of its plan. Reply with only a JSON object:
{"add": [{"set": "name as given", "places": [{"position": [x, y, z], "rotation": [degrees x, y, z]}]}]}
Each place is where one more copy of that part goes, as the plan says (its known arrangement, its spacing, spread over its surface, facing outward), never on top of a copy already there. rotation turns the copy as the first one is turned to face its own spot; leave it out when the copy is turned the same way. Give exactly as many places as each set is missing. Keep everything within -8 to 8.`;
// The answer's shape, held by the API (structured output): the places can't come back as prose. A place's position may
// be left out (a patch on a body is only turned).
const POINT = { type: 'array', items: { type: 'number' } };
export const REPAIR_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['add'],
  properties: { add: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['set', 'places'],
    properties: { set: { type: 'string' }, places: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { position: POINT, rotation: POINT } } } },
  } } },
};
// The repair's JSON from its reply: the whole reply, or else its last {"add": ...} object (a provider without structured
// output may still write its working first).
export function repairJson(text) {
  const tries = [text, text.slice(Math.max(0, text.lastIndexOf('{"add"')))];
  for (const attempt of tries) { try { const parsed = JSON.parse(attempt.trim()); if (Array.isArray(parsed?.add)) return parsed; } catch { /* the next try */ } }
  return null;
}
// Parts written for plan entries the build left out, in the build's own object format, held to a schema.
// Every field is required and nothing is nested past a list of places: structured output compiles each optional field
// and union into its grammar, and a schema with many of them is refused as "too complex" (it was, at 23 optional fields).
const ADD_PROMPT = `You add the parts a 3D study model left out of its plan. The model so far, the plan and the entries it is missing follow. Write the parts of each missing entry, as the plan says (its shape, place, size, color and count), fitted to the model as it stands: the same scale and centre, touching what they touch in reality. Name the first part of each entry with the entry's name; leave out an entry that is not a part of its own (a cut, a label, a view) and anything already built. Reply with only {"parts": [...]}, every part with all of these fields:
{"shape": "sphere" | "box" | "cylinder" | "cone" | "torus" | "capsule" | "tube", "label": the entry's name on its first part, else "", "color": one of ${REAL_ROLES.join(', ')}, "opacity": 0.15 to 1, "position": [x, y, z], "size": sphere [radius]; box [width, height, depth]; cylinder, cone and capsule [radius, height]; torus [radius, tube]; tube [radius], "rotation": [degrees x, y, z], "cap": 0, or degrees for only the patch of a sphere's surface around +y (a patch, a crater floor, an ice cap, a continent: centred where the body it lies on is centred, its radius just over that body's, turned by rotation so the patch faces its spot, on the side the camera sees when the subject allows), "points": a tube's path [[x, y, z], ...] or [], "at": [[x, y, z], ...] the places of more identical copies (a set of the same part), or []}`;
const NUMBERS = { type: 'array', items: { type: 'number' } };
const PLACES = { type: 'array', items: NUMBERS };
// Colours as a list of names: a name the page doesn't know ("dark grey") would be drawn in the theme's blue.
const ADD_FIELDS = { shape: { type: 'string' }, label: { type: 'string' }, color: { type: 'string', enum: REAL_ROLES }, opacity: { type: 'number' }, position: NUMBERS, size: NUMBERS, rotation: NUMBERS, cap: { type: 'number' }, points: PLACES, at: PLACES };
export const ADD_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['parts'],
  properties: { parts: { type: 'array', items: { type: 'object', additionalProperties: false, required: Object.keys(ADD_FIELDS), properties: ADD_FIELDS } } },
};
// The add call's JSON from its reply: the whole reply, or else its last {"parts": ...} object (the call without its
// schema, after a refused one, may still write its working first).
export function partsJson(text) {
  const tries = [text, text.slice(Math.max(0, text.lastIndexOf('{"parts"')))];
  for (const attempt of tries) { try { const parsed = JSON.parse(attempt.trim()); if (Array.isArray(parsed?.parts)) return parsed; } catch { /* the next try */ } }
  return null;
}
// One flat part as the model format has it: empty fields left out, its copies a repeat.
const fromFlat = part => {
  if (!part || typeof part !== 'object') return [];
  const { label, cap, points, at, ...rest } = part;
  // Patches stay centred on their body and turn to face each place (a copy moved there would float off the surface).
  if (Number(cap) > 0 && rest.shape === 'sphere') {
    const centre = Array.isArray(rest.position) && rest.position.length === 3 ? rest.position : [0, 0, 0];
    // A place at the centre has no side to face: left out.
    const places = (Array.isArray(at) ? at : []).filter(place => Array.isArray(place) && place.length === 3 && Math.hypot(...place.map((value, k) => value - centre[k])) > (Number(rest.size?.[0]) || 0) * 0.2);
    return [{ ...rest, ...(label ? { label } : {}), cap }, ...places.map(place => ({ ...rest, cap, rotation: facing(place.map((value, k) => value - centre[k])) }))];
  }
  return [{ ...rest, ...(label ? { label } : {}), ...(Number(cap) > 0 ? { cap } : {}), ...(Array.isArray(points) && points.length ? { points } : {}), ...(Array.isArray(at) && at.length ? { repeat: { at } } : {}) }];
};
// The same body twice: one shape, centre and size (within 3%); a sphere whatever its cut, anything else turned the same
// way too (an equator and a prime meridian share a centre and size). A patch, a path or an outline is never compared.
const sameTurn = (a, b) => [0, 1, 2].every(k => Math.abs((((a.rotation?.[k] || 0) - (b.rotation?.[k] || 0)) % 360 + 540) % 360 - 180) <= 2);
const sameBody = (built, part) => !part.cap && !built.cap && built.shape === part.shape && !['tube', 'lathe', 'extrude'].includes(part.shape)
  && (part.shape === 'sphere' || sameTurn(built, part))
  && Math.hypot(...built.position.map((value, k) => value - part.position[k])) <= 0.05 * Math.max(...built.size)
  && built.size.length === part.size.length && built.size.every((value, k) => Math.abs(value - part.size[k]) <= 0.03 * Math.abs(value) + 0.01);
// The add call's reply as model parts, cleaned as the model is (repeats expanded): only whole, drawable parts.
export function addMissingParts(text) {
  const parsed = partsJson(text || '');
  return parsed ? cleanSpec({ kind: 'scene3d', title: 't', alt: 't', scene: { objects: parsed.parts.flatMap(fromFlat) } }, ['scene3d'])?.scene.objects || [] : [];
}
// Returns { parts, why }. Small and quick on purpose (low effort, a short answer, its own time limit): it only fills gaps.
async function addMissing({ provider, plan, spec, entries, room, timeoutMs, fetchImpl, signal }) {
  const brief = item => JSON.stringify({ ...(item.label ? { label: item.label } : {}), shape: item.shape, position: item.position, size: item.size, ...(item.cutaway ? { cutaway: item.cutaway } : {}), ...(item.cap ? { cap: item.cap } : {}) });
  const named = spec.scene.objects.filter(item => item.label).map(brief);
  // Unnamed parts too (an axis, a ring drawn without a name), so none is drawn twice; copies of a set are left out.
  const shapes = new Set(spec.scene.objects.filter(item => item.label).map(shapeOf));
  const unnamed = spec.scene.objects.filter(item => !item.label && !shapes.has(shapeOf(item))).slice(0, 30).map(brief);
  const reply = await aiChat(provider, {
    system: ADD_PROMPT,
    user: [`THE PLAN:\n${planText(plan)}`, `THE MODEL SO FAR (camera ${JSON.stringify(spec.scene.camera || [0, 0, 10])}), its named parts:\n${named.join('\n')}${unnamed.length ? `\nIts unnamed parts:\n${unnamed.join('\n')}` : ''}`, `MISSING ENTRIES:\n${entries.map(part => `- ${part.name}${part.count > 1 ? ` ×${part.count}` : ''}`).join('\n')}`].join('\n\n'),
    maxTokens: 2500, json: true, schema: ADD_SCHEMA, timeoutMs, retries: 0, fetchImpl, signal, effort: 'low',
  }).catch(() => null);
  if (!partsJson(reply?.text || '')) return { parts: [], why: reply?.text ? `not JSON: ${reply.text.slice(0, 200)}` : 'no answer' };
  // A part drawn again over one the model has (a whole crust over the cut-open crust, a second equator) is left out.
  const parts = addMissingParts(reply.text).filter(part => !spec.scene.objects.some(built => sameBody(built, part))).slice(0, Math.max(0, room));
  return { parts, why: parts.length ? '' : `no parts: ${String(reply?.text || '').slice(0, 200)}` };
}
// Returns { copies, why }: why says what was left as it was (a set that can't be copied, an answer with no places).
async function repairShort({ provider, plan, spec, room, timeoutMs, fetchImpl, signal }) {
  const short = shortSets(plan, spec);
  const sets = short.filter(({ template }) => template && template.motion?.type !== 'join').slice(0, 6);
  if (!sets.length) return { copies: [], why: `no set can be copied (${short.map(({ part }) => part.name).join(', ')}: a path, a joined part, or a shape another named part shares)` };
  const where = item => JSON.stringify({ position: item.position, rotation: item.rotation });
  const owners = copiesOf(spec.scene.objects);
  const brief = sets.map(({ part, have, template }) => {
    // Its copies by shape and, for a patch, the patches of other extents that follow it on its body.
    const copies = spec.scene.objects.filter((item, i) => item === template || owners[i] === template || shapeOf(item) === shapeOf(template)).slice(0, 24);
    return `- "${part.name}": ${part.count - have} missing (${have} of ${part.count} built). The first one: ${JSON.stringify({ shape: template.shape, size: template.size, ...(template.cap ? { cap: template.cap } : {}), position: template.position, rotation: template.rotation })}. Already at: ${copies.map(where).join(', ')}`;
  });
  const reply = await aiChat(provider, {
    system: REPAIR_PROMPT,
    user: [`THE PLAN:\n${planText(plan)}`, `SHORT SETS:\n${brief.join('\n')}`].join('\n\n'),
    maxTokens: 4000, json: true, schema: REPAIR_SCHEMA, timeoutMs, retries: 0, fetchImpl, signal, effort: 'low',
  }).catch(() => null);
  const parsed = repairJson(reply?.text || '');
  if (!parsed) return { copies: [], why: reply?.text ? `not JSON: ${reply.text.slice(0, 200)}` : 'no answer' };
  const added = [];
  const point = value => Array.isArray(value) && value.length === 3 && value.every(v => typeof v === 'number' && Number.isFinite(v));
  for (const { part, have, template } of sets) {
    const asked = (Array.isArray(parsed?.add) ? parsed.add : []).find(item => setKey(item?.set) === setKey(part.name));
    const places = (Array.isArray(asked?.places) ? asked.places : []).slice(0, part.count - have);
    const { id: _id, label: _label, ...copy } = template;
    // A patch on a body stays centred on the body: a place there only turns it, toward its position on the surface or, given
    // as the centre or left out, by its rotation.
    const body = bodyUnder(spec.scene.objects, template);
    const turn = place => {
      const out = point(place?.position) ? place.position.map((v, k) => v - body.position[k]) : [0, 0, 0];
      return Math.hypot(...out) > body.size[0] * 0.2 ? facing(out) : point(place?.rotation) ? place.rotation : null;
    };
    const at = place => body
      ? turn(place) && [body.position, turn(place)]
      : point(place?.position) && [place.position, point(place.rotation) ? place.rotation : template.rotation];
    places.map(at).filter(Boolean).forEach(([position, rotation]) => {
      // A moving copy turns about its own axle: the first one's, moved and turned with it.
      const moved = cleanSpec({ kind: 'scene3d', title: 't', alt: 't', scene: { objects: [{ ...copyAt(copy, position, rotation), ...(body && copy.motion ? { motion: copy.motion } : {}) }] } }, ['scene3d'])?.scene.objects[0];
      if (moved) added.push({ ...moved, label: '' });
    });
  }
  const copies = added.slice(0, Math.max(0, room));
  return { copies, why: copies.length ? '' : `no usable places: ${String(reply?.text || '').slice(0, 200)}` };
}

async function planVisual(provider, { text, context, request, kinds, fix = [], timeoutMs, fetchImpl, signal }) {
  const reply = await aiChat(provider, {
    system: PLAN_PROMPT(kinds),
    user: [fix.length ? `A CHECK OF YOUR LAST PLAN FOUND THESE PROBLEMS. Plan it again with them fixed:\n${fix.map(item => `- ${item}`).join('\n')}` : '', visualRequest({ text, context, request })].filter(Boolean).join('\n\n'),
    maxTokens: 7000, // up to 40 planned entries, each with how it is built and where it goes
    json: true,
    timeoutMs,
    retries: 0, // one try: a second would eat the time the build needs
    fetchImpl,
    signal,
    effort: 'medium',
  });
  try { return readPlan(JSON.parse(reply?.text || ''), kinds); } catch { return null; }
}

async function checkPlan({ plan, request, text, env, fetchImpl, signal, timeoutMs }) {
  const own = planProblems(plan);
  const provider = smallChatProvider(env);
  if (!provider.key) return own;
  const reply = await aiChat(provider, {
    system: PLAN_CHECK_PROMPT,
    user: [request ? `STUDENT ASKED FOR:\n${String(request).slice(0, 1500)}` : '', `STUDY TEXT:\n${String(text).slice(0, 1500)}`, `THE PLAN:\n${planText(plan)}`].filter(Boolean).join('\n\n'),
    maxTokens: 600, json: true, timeoutMs, retries: 0, fetchImpl, signal,
  }).catch(() => null);
  try {
    const parsed = JSON.parse(reply?.text || '');
    const found = parsed?.ok === false && Array.isArray(parsed.problems) ? parsed.problems.map(item => String(item).slice(0, 200)).filter(Boolean).slice(0, 4) : [];
    return [...own, ...found];
  } catch {
    return own;
  }
}

// Two levels. detail 'basic' (the default): one build. A 3D model is fixed in place by the checks
// (lib/server/visualCheck.mjs), never shown and then replaced; a flat visual (nothing shown until
// done) is checked and, when the check finds a problem, written once more before it is shown.
// detail 'detailed' (the student asked for more detail, in their words or with More detail): the
// visual is planned, the plan checked (and fixed, once, out of sight), and only then built in front
// of the student, part by part, from the checked plan. Either way only a build that fails outright
// is tried again (as a flat diagram for 3D). The Tutor model picks the level (make_visual's detail),
// never a word list.
// onEvent (optional) streams progress: { type: 'plan' | 'planned' | 'start' | 'part' | 'check' |
// 'retry', ... } (lib/visualStream.mjs).
// trace (optional, for scripts/visual-eval.mjs): gets { stage, ms, ... } after each model call.
export async function writeVisual({ text, context = '', request = '', detail = 'basic', kinds = KINDS_2D, env = process.env, fetch: fetchImpl = globalThis.fetch, timeoutMs = 50000, budgetMs = 0, signal = null, onEvent = null, now = Date.now, trace = null }) {
  const provider = chatProvider(env);
  if (!provider.key) return { fallback: 'not_configured' };
  const allowed = kinds.filter(kind => KINDS_ALL.includes(kind));
  const started = now();
  const left = () => budgetMs - (now() - started);
  const canRetry = () => left() >= 20000 && !signal?.aborted;
  const ask = { text, context, request, fetchImpl, onEvent, signal, now, trace };
  if (detail === 'detailed' && allowed.includes('scene3d') && budgetMs) return planned({ provider, ask, allowed, env, left, canRetry, timeoutMs });

  const first = await attempt(provider, { ...ask, kinds: allowed, timeoutMs });
  if (!first.spec) {
    console.warn('[visual] Claude visual failed:', first.why);
    if (!canRetry()) return first;
    // A mistake the check can name (a molecule missing a hydrogen) is fixed in the same kind; any other
    // failed 3D model becomes a flat diagram, which builds far more reliably.
    const keep3d = Boolean(first.problem);
    const flat = !keep3d && allowed.includes('scene3d') ? (allowed.length === 1 ? [...KINDS_2D] : allowed.filter(kind => kind !== 'scene3d')) : allowed;
    onEvent?.({ type: 'retry', flat: !keep3d && allowed.includes('scene3d'), fix: keep3d });
    const second = await attempt(provider, { ...ask, kinds: flat.length ? flat : allowed, fix: first.problem ? [first.problem] : [], timeoutMs: Math.min(timeoutMs, left() - 5000) });
    if (!second.spec) { console.warn('[visual] Claude visual failed again:', second.why); return second; }
    return { spec: checkVisual(second.spec).spec, ...(second.partial ? { partial: true } : {}) };
  }
  const checked = checkVisual(first.spec);
  // A 3D model was shown part by part as it was built: it is fixed in place, not built again.
  if (checked.spec.kind === 'scene3d') return { spec: checked.spec, ...(first.partial ? { partial: true } : {}) };
  let problems = checked.problems;
  if (!problems.length && canRetry()) {
    onEvent?.({ type: 'check' });
    const facts = await factCheck({ spec: checked.spec, request, text, env, fetch: fetchImpl, signal, timeoutMs: Math.min(12000, Math.max(3000, left() - 25000)) });
    problems = facts.problems;
  }
  if (!problems.length || !canRetry()) return { spec: checked.spec };
  console.warn('[visual] check found:', problems.join(' | '));
  const second = await attempt(provider, { ...ask, kinds: allowed, fix: problems, timeoutMs: Math.min(timeoutMs, left() - 5000) });
  if (!second.spec) { console.warn('[visual] fix attempt failed:', second.why); return { spec: checked.spec }; }
  return { spec: checkVisual(second.spec).spec, ...(second.partial ? { partial: true } : {}) };
}

// The build of a detailed model writes every planned part: planning, checking and planning again only use the
// time left over after this much is kept for it, so a slow plan never leaves the build too little. A low-effort build
// from a laid-out plan writes about 5k to 8k tokens in 25 to 45 s.
const BUILD_MS = 70000;

async function planned({ provider, ask, allowed, env, left, canRetry, timeoutMs }) {
  const { text, request, fetchImpl, onEvent, signal, now, trace } = ask;
  const spare = () => left() - BUILD_MS - 5000;
  const timed = async (stage, work) => { const began = now(); const result = await work(); trace?.({ stage, ms: now() - began, ...(Array.isArray(result) ? { problems: result } : result ? { plan: planText(result) } : {}) }); return result; };
  onEvent?.({ type: 'plan' });
  let plan = await timed('plan', () => planVisual(provider, { ...ask, kinds: allowed, timeoutMs: Math.max(10000, Math.min(50000, spare())) }));
  if (plan) {
    // The plan's own problems cost no model call; the model check only runs with time to spare. With no time to plan
    // again, a plan too long to build is cut to the entries the build can write (the main body comes first).
    const own = planProblems(plan);
    const problems = spare() > 15000 ? await timed('plan check', () => checkPlan({ plan, request, text, env, fetchImpl, signal, timeoutMs: Math.min(10000, spare()) })) : own;
    if (problems.length) {
      console.warn('[visual] plan check found:', problems.join(' | '));
      const again = spare() > 30000 ? await timed('plan again', () => planVisual(provider, { ...ask, kinds: allowed, fix: problems, timeoutMs: Math.min(35000, spare()) })) : null;
      if (again) plan = again;
    }
    if (plan.parts.length > MAX_ENTRIES) plan = { ...plan, parts: plan.parts.slice(0, MAX_ENTRIES) };
  }
  if (signal?.aborted) return { fallback: 'aborted', why: 'the student left while it was planned' };
  if (!plan) console.warn('[visual] no plan: building without one');
  const kinds = plan ? [plan.kind] : allowed;
  onEvent?.({ type: 'planned', kind: plan?.kind || '', title: plan?.title || '', parts: (plan?.parts || []).map(part => part.name) });
  // With no plan, the build does its own thinking at medium effort, but only when the plan failed fast and there is time
  // for it (a medium build thought 70 to 95 s before its first part); after a plan that used its time, it writes at low.
  const effort = !plan && left() >= 115000 ? 'medium' : 'low';
  const built = await attempt(provider, { ...ask, kinds, plan, detailed: true, effort, timeoutMs: Math.max(20000, Math.min(110000, left() - 5000)) });
  if (built.spec) {
    let { spec } = checkVisual(built.spec);
    const short = countProblems(plan, spec);
    const missing = missingEntries(plan, spec).slice(0, 10);
    trace?.({ stage: 'count check', ms: 0, counts: short, ...(missing.length ? { missing: missing.map(part => part.name) } : {}) });
    // Sets built short get their missing copies; entries left out get their parts. Both at once, each in its own short
    // time limit, so a model with gaps waits at most about 25 s more (and costs a few cents more), never past the route's.
    const fixShort = short.length && !built.partial && left() > 15000 && !signal?.aborted;
    const fixMissing = missing.length && !built.partial && left() > 20000 && !signal?.aborted;
    if (fixShort || fixMissing) {
      if (fixShort) console.warn('[visual] built short of the plan:', short.join(' | '));
      if (fixMissing) console.warn('[visual] left out of the plan:', missing.map(part => part.name).join(' | '));
      const began = now();
      const room = MAX_PARTS - built.spec.scene.objects.length;
      const [repaired, filled] = await Promise.all([
        fixShort ? repairShort({ provider, plan, spec, room, timeoutMs: Math.min(25000, left() - 5000), fetchImpl, signal }) : null,
        fixMissing ? addMissing({ provider, plan, spec, entries: missing, room, timeoutMs: Math.min(25000, left() - 5000), fetchImpl, signal }) : null,
      ]);
      const copies = repaired?.copies || [];
      const parts = (filled?.parts || []).slice(0, Math.max(0, room - copies.length));
      const extra = [...copies, ...parts];
      if (extra.length) {
        spec = checkVisual({ ...spec, scene: { ...spec.scene, objects: [...spec.scene.objects, ...extra] } }).spec;
        // The page holds the model as it was streamed (not yet checked): the new parts follow that, so they are added in order.
        const { objects, links, tags, camera, spin } = built.spec.scene;
        onEvent?.({ type: 'part', title: built.spec.title, objects: [...objects, ...extra], links, tags: tags || [], camera, spin });
      }
      if (repaired?.why) console.warn('[visual] repair added nothing:', repaired.why);
      if (filled?.why) console.warn('[visual] no parts added for the left-out entries:', filled.why);
      if (fixShort) trace?.({ stage: 'repair', ms: now() - began, added: copies.length, left: countProblems(plan, spec), ...(repaired.why ? { why: repaired.why } : {}) });
      if (fixMissing) trace?.({ stage: 'add missing', ms: now() - began, added: parts.length, still: missingEntries(plan, spec).map(part => part.name), ...(filled.why ? { why: filled.why } : {}) });
    }
    return { spec, ...(built.partial ? { partial: true } : {}) };
  }
  console.warn('[visual] Claude visual failed:', built.why);
  if (!canRetry()) return built;
  // A molecule with a mistake (a missing hydrogen) is refused whole, before any of it is shown, so it
  // is built again in 3D with the mistake named.
  if (built.problem && kinds.includes('scene3d')) {
    onEvent?.({ type: 'retry', flat: false, fix: true });
    const fixed = await attempt(provider, { ...ask, kinds, plan, detailed: true, effort, fix: [built.problem], timeoutMs: Math.min(timeoutMs, left() - 5000) });
    if (fixed.spec) return { spec: checkVisual(fixed.spec).spec, ...(fixed.partial ? { partial: true } : {}) };
    console.warn('[visual] fix attempt failed:', fixed.why);
    if (!canRetry()) return fixed;
  }
  // Otherwise only a build that failed outright is tried again; a 3D model becomes a flat diagram, which builds far more reliably.
  const flat = kinds.includes('scene3d') ? [...KINDS_2D] : kinds;
  onEvent?.({ type: 'retry', flat: kinds.includes('scene3d'), fix: false });
  const second = await attempt(provider, { ...ask, kinds: flat, timeoutMs: Math.min(timeoutMs, left() - 5000) });
  if (!second.spec) { console.warn('[visual] Claude visual failed again:', second.why); return second; }
  return { spec: checkVisual(second.spec).spec };
}
