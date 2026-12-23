// The model explorer's pure parts (components/visuals/ModelExplorer.js).

// A model's named parts, once each, in the order the spec gives them (shapes, then links).
export function modelParts(scene) {
  const names = [...(scene?.objects || []), ...(scene?.links || [])].map(item => String(item?.label || '').trim()).filter(Boolean);
  return [...new Set(names)].slice(0, 60);
}

// What the student can ask the Tutor about one part. Each is an ordinary message: the Tutor decides
// what to do with it, as with anything typed. Model this part asks for a plain model (1 visual); More
// detail on it is the student's own choice, with its cost shown.
export function partAsks(part, title = '') {
  const whole = String(title || '').trim();
  const of = whole ? `, from the “${whole}” model` : '';
  return [
    { key: 'cards', label: 'Make flashcards', text: `Make flashcards on the ${part}${of}.` },
    { key: 'quiz', label: 'Quiz me', text: `Quiz me on the ${part}${of}.` },
    // make: the press draws this exact message (the server never leaves it to the model, which once answered
    // "Here's a visual" with none drawn).
    { key: 'model', label: 'Model this part', text: `Make a 3D model of just the ${part}${of}, with its own parts labeled.`, make: 'visual' },
  ];
}
