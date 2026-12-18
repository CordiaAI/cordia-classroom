// Server-only: Claude writes one visual for /api/visual (replacing Napkin). Claude picks the kind that
// shows the idea best (Mermaid, labeled SVG, chart, or, where the request allows, a three.js scene)
// and returns it as data; lib/visualSpec.mjs checks it before it is cached or sent to the browser.
import { aiChat } from './aiChat.mjs';
import { chatProvider } from './aiProvider.mjs';
import { KINDS_2D, KINDS_ALL, cleanSpec, specProblem, svgPaint } from '../visualSpec.mjs';
import { checkVisual, factCheck } from './visualCheck.mjs';
import { LIGHT_PALETTE } from '../visualPalette.mjs';
import { partialReader } from '../visualStream.mjs';

export { LIGHT_PALETTE };

const KIND_RULES = {
  mermaid: `- "mermaid": steps, cycles, sequences, timelines, hierarchies, decision paths, cause and effect, concept maps. Field "mermaid": Mermaid source starting with flowchart, sequenceDiagram, timeline, mindmap, stateDiagram-v2, classDiagram or erDiagram. Node labels of 6 words or fewer in double quotes, at most 14 nodes; use top-to-bottom (TD) when more than 4 nodes would sit in one row, so labels stay readable on a phone. No style, classDef, click or %%{init} lines.`,
  chart: `- "chart": numbers to compare, parts of a whole, or change over time, only when the MATERIAL or the request gives the numbers. Field "chart": {"type": "bar" | "line" | "pie", "labels": [...], "series": [{"name": "...", "values": [...]}], "x": "axis title", "y": "axis title", "unit": "%"}. Up to 5 series, each with one value per label. Use the numbers exactly as given; never invent data.`,
  svg: `- "svg": a labeled picture of parts and how they fit together: a structure, a layout, an annotated figure, a side-by-side comparison, an infographic. Field "svg": one <svg viewBox="0 0 800 500"> using only g, rect, circle, ellipse, line, polyline, polygon, path, text and tspan. Color only through class: "box" (neutral shape), "box-c1" to "box-c6" (tinted shape), "solid-c1" to "solid-c6", "line", "line-c1" to "line-c6", "arrow" (adds an arrowhead, e.g. class="arrow line-c2"), "dash" (dashed, e.g. class="line dash"), "atom-H", "atom-C", "atom-O", "atom-N" and any element symbol (an atom in its standard element color), and for text "ink", "muted", "label-c1" to "label-c6". No fill, stroke, style or color attributes, no images, links, scripts or fonts. Text 20 to 28 units tall (it is read on phones too), at most 8 labels, with text-anchor where it helps; labels never overlap each other or cross a shape's edge, and everything stays inside the viewBox with 24 units of margin.`,
  scene3d: `- "scene3d": only when the idea is about shape, arrangement or motion in space (a molecule, a solid, a structure, an arrangement of parts in space, vectors, an orbit) and a flat picture would lose that. Field "scene", one of two forms:
  A molecule or polyatomic ion: {"spin": true, "molecule": {"atoms": [{"el": "O", "label": "Oxygen", "charge": 0}, {"el": "H"}, {"el": "H"}], "bonds": [[0, 1, 1], [0, 2, 1]]}}. List every atom, every hydrogen included, by element symbol; each bond once as [atom index, atom index, order] with order 1, 2, 3, or 1.5 for aromatic and resonance bonds; "charge" only on charged atoms. Give no positions, sizes or colors: the shape, bond lengths, angles and element colors are worked out from measured chemistry. Label at most one atom of each element plus what the question is about, 1 to 3 words each. Use this for every molecule, never spheres placed by hand. Keep it under 80 atoms (for a big molecule show the part that matters).
  Anything else: {"camera": [x, y, z], "spin": true, "objects": [{"shape": "sphere" | "box" | "cylinder" | "cone" | "torus" | "capsule" | "plane" | "tube" | "lathe" | "extrude", "position": [x, y, z], "size": [...], "rotation": [degrees x, y, z], "color": "c1" to "c6" | "ink" | "muted" | "black" | "white" | "grey" | "metal" | "brown" | "gold", "finish": "matte" | "satin" | "gloss" | "metal" | "glass", "opacity": 0.15 to 1, "label": "short name", "orbit": {"center": [x, y, z], "radius": r, "seconds": s, "tilt": degrees}, "motion": {"type": "spin" | "slide" | "swing", "axis": "x" | "y" | "z", "seconds": s, "phase": 0 to 1, "about": [x, y, z], "distance": d, "angle": degrees}}], "links": [{"from": [x, y, z], "to": [x, y, z], "color": "muted", "arrow": false, "dashed": false, "label": ""}]}. size: sphere [radius]; box [width, height, depth]; cylinder [radius, height] or [top radius, height, bottom radius]; cone and capsule [radius, height]; torus [radius, tube]; plane [width, depth]; tube [radius] with "points": [[x, y, z], ...] (a smooth tube through them, relative to position: a DNA backbone, a pipe, a wire, a vessel); lathe with "profile": [[radius, height], ...] from bottom to top, turned around the y axis (a round turned part: a piston, a bottle, a bowl, a cell's outline); extrude [depth] with "outline": [[x, y], ...] (a flat outline given depth, facing z: a gear, a lid, a bracket). Build each real part from the shape that matches it, so the model looks like the object, and give a detailed object as many parts as it needs (up to 60). finish is how the surface looks (metal for steel and aluminium, glass for a clear part, gloss for paint or plastic shells, matte for rubber and tissue). Keep everything within -8 to 8. Parts that touch or attach in reality touch in the model; parts inside another (organelles in a cell, a core in a planet) sit fully inside it and show through a lower opacity on the outer part. Keep real proportions where they matter and say in the alt text what is not to scale. Join parts with links from centre to centre, never with cylinders placed by hand; dashed true for an attraction rather than a bond (a hydrogen bond from an H to the O, N or F of the next molecule). Atoms in a picture of many molecules use the element colors el-H, el-O, el-C, el-N (and so on), the same as a molecule model. c1 to c6, ink and muted follow the page theme (ink turns light in dark mode); a part whose real color is a fact (black tyres, white bone, steel, a wooden frame, gold) uses black, white, grey, metal, brown or gold, which stay the same in every theme. Label only the parts that matter, each part once, 1 to 3 words. orbit is for things that move around a center (leave it out otherwise). motion is for parts that move in reality, when the student asks to see it work or the idea is how it moves: spin turns a part about an axis through "about" (a crankshaft, a gear, a wheel); slide moves it back and forth by "distance" along the axis (a piston, a valve); swing rocks it by "angle" (a pendulum, a rocker arm). Parts that move together share seconds, and phase keeps their timing (the pistons of an engine fire in order). Leave motion out otherwise. Links also draw forces and directions (arrow true).`,
};

export function visualPrompt(kinds) {
  return `You turn study material into one visual for a student. Reply with only a JSON object:
{"kind": "...", "title": "3 to 8 words naming what it shows", "alt": "one or two sentences saying what the visual shows, for someone who can't see it", ...the field for that kind}

Pick the kind that makes the idea clearest.${kinds.includes('scene3d') ? ' Follow what the student asked for: when they ask for something in 3D, a model they can turn, or the shape of a molecule or object, the kind is "scene3d", built with the real shape and proportions. 3D is for things that have a shape in space. When the subject has none (code, a process, an argument, a timeline), a 3D model would only be blocks standing in for words: draw the clearest 2D kind and say in the alt text that it has no physical shape.' : ''}
${kinds.map(kind => KIND_RULES[kind]).join('\n')}

Content:
- Show what the TEXT asks for. Keep names, numbers, dates and terms exactly as the TEXT and MATERIAL write them; add only accurate general knowledge needed to connect them.
- Everything shown must be scientifically correct: right parts, right names, right numbers, right structure. Leave out anything you are unsure of rather than guess.
- Draw by each field's standard conventions, as a textbook would. Where a picture shows these, they apply:
  - Atoms: each element always in its element color (atom- classes), the same everywhere in the picture. Covalent bonds are solid lines from atom to atom. Hydrogen bonds and other attractions between molecules are dashed and run from the hydrogen of one molecule to the O, N or F of the next, never solid and never heavy atom to heavy atom.
  - Forces: each arrow starts on the object it acts on and points the way it acts, with length showing size. Balanced forces are equal and opposite; unbalanced ones show the net force. Label each force by what exerts it.
  - Many particles (a liquid, a gas, a crowd of cells) sit in a natural, uneven arrangement, not a rigid grid, unless the material is a crystal or lattice.
  - Show a quantity by what defines it (a pressure as force per area, an energy as a cost or difference), not by a picture that suggests a different quantity.
  - Standard notation: chemical formulas with subscripts (H₂O), charges and partial charges as superscripts or δ+ and δ−, units in SI with their symbols, → for a reaction and ⇌ for an equilibrium.
- Every label is short and specific; no filler labels, no decorative elements.
- No preamble, no markdown, nothing outside the JSON object.`;
}

export function visualRequest({ text, context = '', request = '', fix = [] }) {
  return [
    fix.length ? `A CHECK OF YOUR LAST VISUAL FOUND THESE PROBLEMS. Write it again with them fixed:\n${fix.map(item => `- ${item}`).join('\n')}` : '',
    request ? `STUDENT ASKED FOR:\n${String(request).slice(0, 3000)}` : '',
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
async function attempt(provider, { text, context, request, kinds, fix = [], timeoutMs, fetchImpl, onEvent, signal, now = Date.now }) {
  const reader = onEvent ? partialReader(onEvent) : null;
  const began = now();
  const reply = await aiChat(provider, {
    system: visualPrompt(kinds),
    user: visualRequest({ text, context, request, fix }),
    maxTokens: kinds.includes('scene3d') ? 8000 : 6000, // a detailed 3D model is long
    json: true,
    timeoutMs,
    retries: 0,
    fetchImpl,
    onText: reader ? delta => reader.push(delta) : null,
    signal,
  });
  if (!reply?.text) {
    const late = now() - began >= timeoutMs - 1000;
    return late ? { fallback: 'timeout', why: `no answer within ${Math.round(timeoutMs / 1000)} s` } : { fallback: 'model_error', why: 'no answer (API error, see "Claude call failed" above)' };
  }
  if (reply.cutOff) return { fallback: 'model_error', why: 'answer was cut off' };
  let parsed;
  try { parsed = JSON.parse(reply.text); } catch { return { fallback: 'model_error', why: `not JSON: ${reply.text.slice(0, 120)}` }; }
  const spec = cleanSpec(parsed, kinds);
  if (!spec) {
    const problem = kinds.includes(parsed?.kind) ? specProblem(parsed) : '';
    return { fallback: 'model_error', why: `failed the check (kind ${String(parsed?.kind || '?').slice(0, 20)}${problem ? `: ${problem}` : ''})`, kind: parsed?.kind, problem };
  }
  return { spec };
}

// Claude writes the visual, then it is checked: what can be fixed in place is (lib/server/visualCheck.mjs),
// and anything wrong (atoms placed by hand, labels on top of each other, a factual error a quick second
// model finds) sends it back for one more try with the problems listed. A 3D model that fails outright
// is tried again as a flat diagram, which builds far more reliably; one whose molecule had a fixable
// mistake (a missing hydrogen) stays 3D. onEvent (optional) streams progress: { type: 'start' | 'part' |
// 'check' | 'retry', ... } (lib/visualStream.mjs).
export async function writeVisual({ text, context = '', request = '', kinds = KINDS_2D, env = process.env, fetch: fetchImpl = globalThis.fetch, timeoutMs = 50000, budgetMs = 0, signal = null, onEvent = null, now = Date.now }) {
  const provider = chatProvider(env);
  if (!provider.key) return { fallback: 'not_configured' };
  const allowed = kinds.filter(kind => KINDS_ALL.includes(kind));
  const started = now();
  const left = () => budgetMs - (now() - started);
  // A second try only where the route allowed time for it (budgetMs; /api/visual does, note covers don't),
  // and not after the student left.
  const canRetry = () => left() >= 20000 && !signal?.aborted;
  const ask = { text, context, request, fetchImpl, onEvent, signal, now };
  const first = await attempt(provider, { ...ask, kinds: allowed, timeoutMs });
  if (!first.spec) {
    console.warn('[visual] Claude visual failed:', first.why);
    if (!canRetry()) return first;
    const keep3d = Boolean(first.problem);
    const flat = !keep3d && allowed.includes('scene3d') ? (allowed.length === 1 ? [...KINDS_2D] : allowed.filter(kind => kind !== 'scene3d')) : allowed;
    onEvent?.({ type: 'retry', flat: !keep3d && allowed.includes('scene3d'), fix: keep3d });
    const second = await attempt(provider, { ...ask, kinds: flat.length ? flat : allowed, fix: first.problem ? [first.problem] : [], timeoutMs: Math.min(timeoutMs, left() - 5000) });
    if (!second.spec) { console.warn('[visual] Claude visual failed again:', second.why); return second; }
    return { spec: checkVisual(second.spec).spec };
  }
  const checked = checkVisual(first.spec);
  let problems = checked.problems;
  // The fact check runs only where a second try could follow it.
  if (!problems.length && canRetry()) {
    onEvent?.({ type: 'check' });
    const facts = await factCheck({ spec: checked.spec, request, text, env, fetch: fetchImpl, signal, timeoutMs: Math.min(12000, Math.max(3000, left() - 25000)) });
    problems = facts.problems;
  }
  if (!problems.length) return { spec: checked.spec };
  console.warn('[visual] check found:', problems.join(' | '));
  if (!canRetry()) return { spec: checked.spec };
  onEvent?.({ type: 'retry', flat: false, fix: true });
  const second = await attempt(provider, { ...ask, kinds: allowed, fix: problems, timeoutMs: Math.min(timeoutMs, left() - 5000) });
  if (!second.spec) {
    // The first version, with what could be fixed fixed, beats no visual.
    console.warn('[visual] fix attempt failed:', second.why);
    return { spec: checked.spec };
  }
  return { spec: checkVisual(second.spec).spec };
}
