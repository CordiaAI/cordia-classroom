// Server-only: Claude writes one visual for /api/visual (replacing Napkin). Claude picks the kind that
// shows the idea best (Mermaid, labeled SVG, chart, or, where the request allows, a three.js scene)
// and returns it as data; lib/visualSpec.mjs checks it before it is cached or sent to the browser.
import { aiChat } from './aiChat.mjs';
import { chatProvider } from './aiProvider.mjs';
import { KINDS_2D, KINDS_ALL, cleanSpec, svgPaint } from '../visualSpec.mjs';
import { LIGHT_PALETTE } from '../visualPalette.mjs';
import { partialReader } from '../visualStream.mjs';

export { LIGHT_PALETTE };

const KIND_RULES = {
  mermaid: `- "mermaid": steps, cycles, sequences, timelines, hierarchies, decision paths, cause and effect, concept maps. Field "mermaid": Mermaid source starting with flowchart, sequenceDiagram, timeline, mindmap, stateDiagram-v2, classDiagram or erDiagram. Node labels of 6 words or fewer in double quotes, at most 14 nodes; use top-to-bottom (TD) when more than 4 nodes would sit in one row, so labels stay readable on a phone. No style, classDef, click or %%{init} lines.`,
  chart: `- "chart": numbers to compare, parts of a whole, or change over time, only when the MATERIAL or the request gives the numbers. Field "chart": {"type": "bar" | "line" | "pie", "labels": [...], "series": [{"name": "...", "values": [...]}], "x": "axis title", "y": "axis title", "unit": "%"}. Up to 5 series, each with one value per label. Use the numbers exactly as given; never invent data.`,
  svg: `- "svg": a labeled picture of parts and how they fit together: a structure, a layout, an annotated figure, a side-by-side comparison, an infographic. Field "svg": one <svg viewBox="0 0 800 500"> using only g, rect, circle, ellipse, line, polyline, polygon, path, text and tspan. Color only through class: "box" (neutral shape), "box-c1" to "box-c6" (tinted shape), "solid-c1" to "solid-c6", "line", "line-c1" to "line-c6", "arrow" (adds an arrowhead, e.g. class="arrow line-c2"), and for text "ink", "muted", "label-c1" to "label-c6". No fill, stroke, style or color attributes, no images, links, scripts or fonts. Text 20 to 28 units tall (it is read on phones too), at most 8 labels, with text-anchor where it helps; labels never overlap each other or cross a shape's edge, and everything stays inside the viewBox with 24 units of margin.`,
  scene3d: `- "scene3d": only when the idea is about shape, arrangement or motion in space (a solid, a structure, an arrangement of parts in space, vectors, an orbit) and a flat picture would lose that. Field "scene": {"camera": [x, y, z], "spin": true, "objects": [{"shape": "sphere" | "box" | "cylinder" | "cone" | "torus" | "capsule" | "plane", "position": [x, y, z], "size": [...], "rotation": [degrees x, y, z], "color": "c1" to "c6" | "ink" | "muted", "opacity": 0.15 to 1, "label": "short name", "orbit": {"center": [x, y, z], "radius": r, "seconds": s, "tilt": degrees}}], "links": [{"from": [x, y, z], "to": [x, y, z], "color": "muted", "arrow": false, "label": ""}]}. size: sphere [radius]; box [width, height, depth]; cylinder, cone and capsule [radius, height]; torus [radius, tube]; plane [width, depth]. Keep everything within -8 to 8, at most 40 objects; label only the parts that matter. orbit is for things that move around a center (leave it out otherwise). links draw lines or arrows between points (bonds, forces, directions).`,
};

// The student asked for 3D in so many words ("3d model", "in 3D", "rotate it"...): the 3D scene is
// then the first choice, not the model's call. A flat diagram is only the fallback when it fails.
export const ASKS_3D = /(?<!\b2\s*-?\s*d\s*(?:vs\.?|versus|or|and)\s*)(?<!\b(?:question|step|part|section|problem|exercise|q)\s*)\b(?:3\s*-?\s*d(?:imension\w*)?|three[\s-]*dimension\w*|3\s+dimension\w*)\b(?![\s-]*print)(?!\s*(?:vs\.?|versus|or|and)\s*2\s*-?\s*d\b)|\b(?:rotate|spin) (?:it|this|the model)\b(?!\s+(?:into|in|off|to|by|\d))|\b(?:rotatable|interactive model|from (?:every|all) angles?)\b/i;

export function visualPrompt(kinds) {
  return `You turn study material into one visual for a student. Reply with only a JSON object:
{"kind": "...", "title": "3 to 8 words naming what it shows", "alt": "one or two sentences saying what the visual shows, for someone who can't see it", ...the field for that kind}

${kinds.length === 1 && kinds[0] === 'scene3d' ? 'The student asked for a 3D model: the kind is "scene3d". Model the real shape and arrangement, accurately proportioned.' : 'Pick the kind that makes the idea clearest:'}
${kinds.map(kind => KIND_RULES[kind]).join('\n')}

Content:
- Show what the TEXT asks for. Keep names, numbers, dates and terms exactly as the TEXT and MATERIAL write them; add only accurate general knowledge needed to connect them.
- Every label is short and specific; no filler labels, no decorative elements.
- No preamble, no markdown, nothing outside the JSON object.`;
}

export function visualRequest({ text, context = '', request = '' }) {
  return [
    request ? `STUDENT ASKED FOR:\n${String(request).slice(0, 400)}` : '',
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

// One spec, or { fallback } with a reason the page can show.
// One attempt: { spec } or { fallback, why } (why is for the logs and the page's note).
async function attempt(provider, { text, context, request, kinds, timeoutMs, fetchImpl, onEvent, signal, now = Date.now }) {
  const reader = onEvent ? partialReader(onEvent) : null;
  const began = now();
  const reply = await aiChat(provider, {
    system: visualPrompt(kinds),
    user: visualRequest({ text, context, request }),
    maxTokens: 6000,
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
  if (!spec) return { fallback: 'model_error', why: `failed the check (kind ${String(parsed?.kind || '?').slice(0, 20)})`, kind: parsed?.kind };
  return { spec };
}

// Claude writes the visual; a failed answer gets one more try within the time left. When a 3D model
// was allowed, the second try is a flat diagram, which builds far more reliably than a second 3D scene.
// onEvent (optional) streams progress: { type: 'start' | 'part' | 'retry', ... } (lib/visualStream.mjs).
export async function writeVisual({ text, context = '', request = '', kinds = KINDS_2D, env = process.env, fetch: fetchImpl = globalThis.fetch, timeoutMs = 50000, budgetMs = 0, signal = null, onEvent = null, now = Date.now }) {
  const provider = chatProvider(env);
  if (!provider.key) return { fallback: 'not_configured' };
  const allowed = kinds.filter(kind => KINDS_ALL.includes(kind));
  const started = now();
  const first = await attempt(provider, { text, context, request, kinds: allowed, timeoutMs, fetchImpl, onEvent, signal, now });
  if (first.spec) return first;
  console.warn('[visual] Claude visual failed:', first.why);
  // A second try only where the route allowed time for it (budgetMs; /api/visual does, note covers don't),
  // and not after the student left.
  const left = budgetMs - (now() - started);
  if (left < 20000 || signal?.aborted) return first;
  const flat = allowed.includes('scene3d') ? (allowed.length === 1 ? [...KINDS_2D] : allowed.filter(kind => kind !== 'scene3d')) : allowed;
  onEvent?.({ type: 'retry', flat: allowed.includes('scene3d') });
  const second = await attempt(provider, { text, context, request, kinds: flat.length ? flat : allowed, timeoutMs: Math.min(timeoutMs, left - 5000), fetchImpl, onEvent, signal, now });
  if (!second.spec) console.warn('[visual] Claude visual failed again:', second.why);
  return second;
}
