// Reads Claude's visual JSON while it is still being written, so a 3D model can be built piece by
// piece. Only whole pieces are passed on, each checked by the same rules as the finished spec.
import { cleanScene } from './visualSpec.mjs';

// Each complete {...} element of the JSON array that starts at `from` (just after its '[').
function wholeElements(text, from) {
  const found = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') { if (depth === 0) start = i; depth += 1; }
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) { found.push(text.slice(start, i + 1)); start = -1; }
      if (depth < 0) break;
    } else if (ch === ']' && depth === 0) break;
  }
  return found;
}

function arrayAfter(text, name) {
  const match = new RegExp(`"${name}"\\s*:\\s*\\[`).exec(text);
  return match ? wholeElements(text, match.index + match[0].length) : [];
}

const parse = raw => { try { return JSON.parse(raw); } catch { return null; } };

// The whole {...} that follows "name": once it is closed, else null.
function objectAfter(text, name) {
  const match = new RegExp(`"${name}"\\s*:\\s*\\{`).exec(text);
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) { if (ch === '\\') i += 1; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return parse(text.slice(start, i + 1)); }
  }
  return null;
}

// What can be read so far: { kind, title, camera, objects, links }, the pieces already checked.
export function readPartial(text) {
  const source = String(text || '');
  const kind = /"kind"\s*:\s*"([a-z0-9]+)"/.exec(source)?.[1] || '';
  const titleMatch = /"title"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(source);
  const title = titleMatch ? String(parse(titleMatch[1]) || '').slice(0, 120) : '';
  if (kind !== 'scene3d') return { kind, title, objects: [], links: [], tags: [], camera: null, spin: true };
  const camera = parse(/"camera"\s*:\s*(\[[^\]]*\])/.exec(source)?.[1] || 'null');
  const spin = /"spin"\s*:\s*false/.test(source) ? false : true;
  // A molecule is laid out from real geometry, so it appears whole once its atoms and bonds are written.
  const molecule = objectAfter(source, 'molecule');
  const scene = cleanScene(molecule ? { molecule, camera, spin } : {
    objects: arrayAfter(source, 'objects').map(parse).filter(Boolean),
    links: arrayAfter(source, 'links').map(parse).filter(Boolean),
    camera,
    spin,
  });
  return { kind, title, objects: scene?.objects || [], links: scene?.links || [], tags: scene?.tags || [], camera: Array.isArray(camera) || molecule ? scene?.camera || null : null, spin };
}

// Feeds text as it arrives and calls `emit` with what is new: { type: 'start', kind, title } once,
// then { type: 'part', objects, links, camera, spin } each time more of a 3D model is readable.
export function partialReader(emit) {
  let text = '';
  let started = false;
  let objects = 0;
  let links = 0;
  return {
    push(delta) {
      text += delta;
      const now = readPartial(text);
      // As soon as the kind is known (the title may come later, or not at all).
      if (!started && now.kind) { started = true; emit({ type: 'start', kind: now.kind, title: now.title }); }
      if (now.kind === 'scene3d' && (now.objects.length > objects || now.links.length > links)) {
        objects = now.objects.length;
        links = now.links.length;
        emit({ type: 'part', title: now.title, objects: now.objects, links: now.links, tags: now.tags, camera: now.camera, spin: now.spin });
      }
    },
    reset() { text = ''; started = false; objects = 0; links = 0; },
  };
}
