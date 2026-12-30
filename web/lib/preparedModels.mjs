// Ready-made 3D models: real objects shown as they are instead of built from shapes. Claude picks one by its id from what
// each covers (scene.model); this file says what is in it, and Scene3D loads its file the first time a student opens it.
// Anything no model here covers is still built from shapes. Add a model as data in lib/models/ (public/visuals/models/README.md).
import human from './models/human.mjs';
import statues from './models/statues.mjs';

export const MODELS = [...human, ...statues];
export const MODEL_IDS = MODELS.map(model => model.id);
// Named at the start, at most; every part is named in the explorer and on a click.
const MAX_KEYS = 17;
const MAX_LABELS = 12; // asked for by name (the visual prompt says so)

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const NTH = ['1st', '2nd', '3rd', ...Array.from({ length: 9 }, (_, i) => `${i + 4}th`)];
const clean = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\b[a-z]+(?:st|nd|rd|th)\b/g, word => NTH[ORDINALS.indexOf(word)] || word); // "First rib" is the 1st rib
const list = value => (Array.isArray(value) ? value : value ? [value] : []).slice(0, 250).map(clean).filter(Boolean);
const byId = new Map(MODELS.map(model => [model.id, model]));
export const preparedModel = id => byId.get(id) || null;

const inView = (model, view) => model.parts.filter(part => (view.groups || []).includes(part.group) || (view.nodes || []).includes(part.node));
const sideless = part => part.name.replace(/^(Left|Right) /, '');

// One from each list, then a second from each, so no list takes all the places.
const turns = lists => Array.from({ length: Math.max(0, ...lists.map(items => items.length)) }, (_, i) => lists.map(items => items[i]).filter(Boolean)).flat();

// The parts to name for a label: of many ("Skull", "Axial skeleton"), the best known first; asked for without a side
// ("Hand", "Scaphoid"), one of each pair, on the side another label names (the other one is named when only it can be seen).
const SIDE = /^(left|right) /;
function toName(model, wanted, parts, side) {
  const ranked = byRank(model, parts);
  if (SIDE.test(wanted)) return ranked;
  const one = new Map(); // by its name without a side
  ranked.forEach(part => { if (!one.has(sideless(part))) one.set(sideless(part), ranked.find(item => side && clean(item.name) === side + clean(sideless(part))) || part); });
  return [...one.values()];
}
function byRank(model, parts) {
  if (parts.length < 3) return parts;
  const known = [model.keys, ...[...(model.regions || []), ...(model.views || [])].map(view => view.keys)].flat();
  const rank = part => (known.indexOf(part.node) + 1) || known.length + 1;
  return [...parts].sort((a, b) => rank(a) - rank(b));
}

// Visuals saved before names were shared out can hold a list cut off at 17, all from the skull, which comes first ("Axial
// skeleton" named nothing else): nobody asked for those, so the usual names are shown.
const cutOff = labels => Array.isArray(labels) && labels.length === MAX_KEYS && labels[0] === 'Frontal bone';

// The parts a name stands for: the whole model, one part, both sides of a pair ("Femur"), a named piece of the model ("Left
// hand"), or another usual name for some of its parts ("Cervical vertebrae", "Left kneecap": the model's own list).
function named(model, wanted) {
  if ([model.name, ...(model.whole || [])].some(name => clean(name) === wanted)) return model.parts;
  const exact = model.parts.filter(part => clean(part.name) === wanted || clean(part.node) === wanted);
  if (exact.length) return exact;
  const view = (model.views || []).find(item => clean(item.name) === wanted);
  if (view) return inView(model, view);
  const group = model.parts.filter(part => clean(part.group) === wanted);
  if (group.length) return group;
  // Both sides: a pair's name without its side, one or many ("femur", "scaphoids", "hand").
  const one = wanted.replace(/s$/, '');
  const pair = model.parts.filter(part => ['left', 'right'].some(side => [`${side} ${wanted}`, `${side} ${one}`].includes(clean(part.name))));
  if (pair.length) return pair;
  const views = (model.views || []).filter(item => ['left', 'right'].some(side => [`${side} ${wanted}`, `${side} ${one}`].includes(clean(item.name))));
  if (views.length) return views.flatMap(item => named(model, clean(item.name)));
  const [, side, bare] = wanted.match(/^(?:(left|right) )?(.*)$/);
  const known = (model.also || []).find(item => item.names.some(name => [bare, bare.replace(/s$/, '')].includes(clean(name))));
  return known ? model.parts.filter(part => known.nodes.test(part.node) && (!side || part.node.endsWith(`-${side[0]}`))) : [];
}

// The pieces of a model by name: its views and the headings its parts are listed under.
const pieces = model => [...new Set([...(model.views || []).map(view => view.name), ...model.parts.map(part => part.group), ...(model.spots || []).map(spot => spot.name)])].filter(Boolean);

// What the scene asks for: { id, only, labels } with names the model has, or { problem } (what a retry should fix).
export function readModel(raw) {
  const model = preparedModel(String(raw?.id ?? '').trim());
  if (!model) return { problem: `"model" shows only ${MODEL_IDS.join(' or ')}; build anything else from shapes.` };
  // A named point of a one-piece scan can't be shown alone: the whole is shown, with that point named first.
  const points = [...list(raw.only), ...list(raw.labels)].flatMap(name => (model.spots || []).filter(spot => clean(spot.name) === name)).map(spot => spot.name);
  const wanted = list(raw.only).filter(name => !(model.spots || []).some(spot => clean(spot.name) === name));
  const only = wanted.flatMap(name => named(model, name));
  // Asked for a piece this model doesn't have (a muscle, a feature within a bone): not shown as if that were all of it.
  const missing = wanted.filter(name => !named(model, name).length);
  if (missing.length) return { problem: `"${model.id}" has no part called ${missing.map(name => `"${name}"`).join(', ')}. If that is another name for something it has, use its name here: ${pieces(model).join(', ')}, or one part by its usual anatomical name. If not, build the whole picture from shapes.` };
  const names = parts => [...new Set(parts.map(part => part.name))];
  // A whole named piece keeps its name (short in storage, and it brings its own view); all of it is the model itself.
  const chosen = new Set(only);
  const all = chosen.size === model.parts.length;
  const whole = (model.views || []).find(view => { const parts = named(model, clean(view.name)); return parts.length === chosen.size && parts.every(part => chosen.has(part)); });
  const shown = only.length ? only : model.parts;
  const asked = list(raw.labels);
  const side = asked.map(name => name.match(SIDE)?.[0]).find(Boolean) || '';
  const labels = model.spots ? [...new Set(points)] : cutOff(raw.labels) ? []
    : names(turns(asked.map(name => toName(model, name, named(model, name).filter(part => shown.includes(part)), side)))).slice(0, MAX_LABELS);
  return { id: model.id, only: all ? [] : whole ? [whole.name] : names(only), labels };
}

// The small region of a whole model that holds every part asked for, or the same part of the other side (both hands: it
// opens on the first one named). Three names or more on a skull a few dozen pixels high can't be told apart, so the view
// opens on that region, the rest of the body still around it.
function regionOf(model, asked) {
  if (new Set(asked.map(sideless)).size < 3) return null;
  return [...(model.regions || []), ...(model.views || [])].filter(view => view.close).find(view => {
    const own = inView(model, view);
    const here = new Set(asked.filter(part => own.includes(part)).map(sideless));
    return own.includes(asked[0]) && asked.every(part => here.has(sideless(part)));
  }) || null;
}

// The parts to draw, the ones named at the start (most wanted first), and where it is seen from. close: the names of the
// parts the view opens on, when that is one region of a whole model.
export function modelContents(scene) {
  const model = preparedModel(scene?.id);
  if (!model) return null;
  const nodes = new Set((scene.only || []).flatMap(name => named(model, clean(name))).map(part => part.node));
  const parts = nodes.size ? model.parts.filter(part => nodes.has(part.node)) : model.parts;
  const view = scene.only?.length === 1 ? (model.views || []).find(item => item.name === scene.only[0]) : null;
  const has = new Map(parts.map(part => [part.node, part]));
  const asked = (cutOff(scene.labels) ? [] : scene.labels || []).map(name => parts.find(part => part.name === name)).filter(Boolean);
  if (model.spots) {
    const first = name => (scene.labels || []).includes(name);
    return { model, parts, keys: [], camera: model.camera, spots: [...model.spots.filter(spot => first(spot.name)), ...model.spots.filter(spot => !first(spot.name))] };
  }
  const region = nodes.size ? null : regionOf(model, asked);
  const close = region && inView(model, region);
  // Named over the whole body: the regions take turns, so the few names a small frame has room for are spread over it.
  const places = new Map();
  if (!nodes.size && !region) asked.forEach(part => { const place = String(part.group).replace(/^(Left|Right) /, ''); places.set(place, [...(places.get(place) || []), part]); });
  const usual = (view?.keys || model.keys || []).map(node => has.get(node)).filter(Boolean);
  const keys = [...new Set(asked.length ? (close ? asked.filter(part => close.includes(part)) : places.size ? turns([...places.values()]) : asked) : usual.length ? usual : parts)].slice(0, MAX_KEYS);
  return { model, parts, keys, camera: (region || view)?.camera || model.camera, spots: [], ...(close ? { close: close.map(part => part.name) } : {}) };
}

// What the picture is, for its alt text.
export function modelFacts(scene) {
  const { model, parts } = modelContents(scene);
  const piece = scene.only?.length ? `, showing ${scene.only.length > 3 ? `${parts.length} of its parts` : scene.only.join(', ')}` : '';
  return `${model.name}${piece}, a ready-made model. ${model.work ? `${workLine(model.work)} ` : ''}${model.simplified}`;
}

// An artwork in one line: who made it, when, of what, and what the scan was made from.
export const workLine = ({ artist, date, material, scanOf }) => `${artist}. ${date}. ${material}. Scanned from: ${scanOf[0].toLowerCase()}${scanOf.slice(1)}.`;

// The lines the visual prompt lists the models with (lib/server/claudeVisual.mjs).
export const modelLines = () => MODELS.map(model => `"${model.id}": ${model.covers.replace(/\.$/, '')}.${model.notice ? ' Only when the student asks for this very work or a topic it belongs to, never as an example of your own choosing.' : ''}${model.views?.length ? ` Pieces it can show alone: ${model.views.map(view => view.name).join(', ')}.` : ''}`).join(' ');
