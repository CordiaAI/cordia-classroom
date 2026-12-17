// Server-only: Claude writes one visual for /api/visual (replacing Napkin). Claude picks the kind that
// shows the idea best (Mermaid, labeled SVG, chart, or, where the request allows, a three.js scene)
// and returns it as data; lib/visualSpec.mjs checks it before it is cached or sent to the browser.
import { aiChat } from './aiChat.mjs';
import { chatProvider } from './aiProvider.mjs';
import { KINDS_2D, KINDS_ALL, cleanSpec, svgPaint } from '../visualSpec.mjs';
import { LIGHT_PALETTE } from '../visualPalette.mjs';

export { LIGHT_PALETTE };

const KIND_RULES = {
  mermaid: `- "mermaid": steps, cycles, sequences, timelines, hierarchies, decision paths, cause and effect, concept maps. Field "mermaid": Mermaid source starting with flowchart, sequenceDiagram, timeline, mindmap, stateDiagram-v2, classDiagram or erDiagram. Node labels of 6 words or fewer in double quotes, at most 14 nodes; use top-to-bottom (TD) when more than 4 nodes would sit in one row, so labels stay readable on a phone. No style, classDef, click or %%{init} lines.`,
  chart: `- "chart": numbers to compare, parts of a whole, or change over time, only when the MATERIAL or the request gives the numbers. Field "chart": {"type": "bar" | "line" | "pie", "labels": [...], "series": [{"name": "...", "values": [...]}], "x": "axis title", "y": "axis title", "unit": "%"}. Up to 5 series, each with one value per label. Use the numbers exactly as given; never invent data.`,
  svg: `- "svg": a labeled picture of parts and how they fit together: a structure, a layout, an annotated figure, a side-by-side comparison, an infographic. Field "svg": one <svg viewBox="0 0 800 500"> using only g, rect, circle, ellipse, line, polyline, polygon, path, text and tspan. Color only through class: "box" (neutral shape), "box-c1" to "box-c6" (tinted shape), "solid-c1" to "solid-c6", "line", "line-c1" to "line-c6", "arrow" (adds an arrowhead, e.g. class="arrow line-c2"), and for text "ink", "muted", "label-c1" to "label-c6". No fill, stroke, style or color attributes, no images, links, scripts or fonts. Text 20 to 28 units tall (it is read on phones too), at most 8 labels, with text-anchor where it helps; labels never overlap each other or cross a shape's edge, and everything stays inside the viewBox with 24 units of margin.`,
  scene3d: `- "scene3d": only when the idea is about shape, arrangement or motion in space (a solid, a structure, an arrangement of parts in space, vectors, an orbit) and a flat picture would lose that. Field "scene": {"camera": [x, y, z], "spin": true, "objects": [{"shape": "sphere" | "box" | "cylinder" | "cone" | "torus" | "capsule" | "plane", "position": [x, y, z], "size": [...], "rotation": [degrees x, y, z], "color": "c1" to "c6" | "ink" | "muted", "opacity": 0.15 to 1, "label": "short name", "orbit": {"center": [x, y, z], "radius": r, "seconds": s, "tilt": degrees}}], "links": [{"from": [x, y, z], "to": [x, y, z], "color": "muted", "arrow": false, "label": ""}]}. size: sphere [radius]; box [width, height, depth]; cylinder, cone and capsule [radius, height]; torus [radius, tube]; plane [width, depth]. Keep everything within -8 to 8, at most 40 objects; label only the parts that matter. orbit is for things that move around a center (leave it out otherwise). links draw lines or arrows between points (bonds, forces, directions).`,
};

export function visualPrompt(kinds) {
  return `You turn study material into one visual for a student. Reply with only a JSON object:
{"kind": "...", "title": "3 to 8 words naming what it shows", "alt": "one or two sentences saying what the visual shows, for someone who can't see it", ...the field for that kind}

Pick the kind that makes the idea clearest:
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
export async function writeVisual({ text, context = '', request = '', kinds = KINDS_2D, env = process.env, fetch: fetchImpl = globalThis.fetch, timeoutMs = 50000 }) {
  const provider = chatProvider(env);
  if (!provider.key) return { fallback: 'not_configured' };
  const allowed = kinds.filter(kind => KINDS_ALL.includes(kind));
  const reply = await aiChat(provider, {
    system: visualPrompt(allowed),
    user: visualRequest({ text, context, request }),
    maxTokens: 6000,
    json: true,
    timeoutMs,
    retries: 0,
    fetchImpl,
  });
  if (!reply?.text) return { fallback: 'model_error' };
  if (reply.cutOff) { console.warn('[visual] Claude visual was cut off'); return { fallback: 'model_error' }; }
  let parsed;
  try { parsed = JSON.parse(reply.text); } catch { console.warn('[visual] Claude visual was not JSON', reply.text.slice(0, 200)); return { fallback: 'model_error' }; }
  const spec = cleanSpec(parsed, allowed);
  if (!spec) { console.warn('[visual] Claude visual failed the check', String(parsed?.kind || '').slice(0, 20)); return { fallback: 'model_error' }; }
  return { spec };
}
