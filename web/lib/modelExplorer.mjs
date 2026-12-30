// The model explorer's pure parts (components/visuals/ModelExplorer.js).

import { modelContents } from './preparedModels.mjs';

// A model's named parts, once each, in the order the spec gives them (shapes, then links).
export function modelParts(scene) {
  const ready = modelContents(scene?.model);
  if (ready) return (ready.spots.length ? ready.spots : ready.parts).map(part => part.name); // a one-piece scan has points to look at, not parts
  const names = [...(scene?.objects || []), ...(scene?.links || [])].map(item => String(item?.label || '').trim()).filter(Boolean);
  return [...new Set(names)].slice(0, 60);
}

// A ready-made model's parts under their headings ([{ name, parts }]), or null when they need none (a built model, or a few parts).
export function partGroups(scene) {
  const ready = modelContents(scene?.model);
  if (!ready || ready.parts.length < 9) return null;
  const groups = new Map();
  ready.parts.forEach(part => groups.set(part.group, [...(groups.get(part.group) || []), part.name]));
  return groups.size > 1 ? [...groups].map(([name, parts]) => ({ name, parts })) : null;
}

// The parts told to the explainer beside the one asked about: the ones round it in a model with hundreds.
export function partsNear(scene, part) {
  const group = partGroups(scene)?.find(item => item.parts.includes(part));
  return (group?.parts || modelParts(scene)).slice(0, 60);
}

// A named point of a one-piece scan with its checked fact ({ note, noteSource }), or null.
export const spotOf = (scene, name) => modelContents(scene?.model)?.spots.find(spot => spot.name === name) || null;

// What the student can ask the Tutor about one part. Each is an ordinary message: the Tutor decides
// what to do with it, as with anything typed. Model this part asks for a plain model (1 visual); More
// detail on it is the student's own choice, with its cost shown.
export function partAsks(part, title = '', fact = '') {
  const whole = String(title || '').trim();
  const of = whole ? `, from the “${whole}” model` : '';
  const known = fact ? ` What it says there: ${fact}` : ''; // a point on a statue goes with its checked fact
  return [
    { key: 'cards', label: 'Make flashcards', text: `Make flashcards on the ${part}${of}.${known}` },
    { key: 'quiz', label: 'Quiz me', text: `Quiz me on the ${part}${of}.${known}` },
    // make: the press draws this exact message (the server never leaves it to the model, which once answered
    // "Here's a visual" with none drawn).
    { key: 'model', label: 'Model this part', text: `Make a 3D model of just the ${part}${of}, with its own parts labeled.`, make: 'visual' },
  ].filter(item => !fact || item.key !== 'model'); // a point on a scan has nothing of its own to model
}
