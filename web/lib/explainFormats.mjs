// The format choices inside "How should I explain things?" (Settings › Tutor). The ids are the values
// already stored in learning_preferences.style, so an earlier choice carries over unchanged.
// Each hint must stay accurate: a format changes the Tutor's replies and which Explain view opens
// first. It never hides a view or a tool from anyone.
export const EXPLAIN_FORMATS = [
  { id: null, label: 'No preference', hint: 'The Tutor picks what fits the question.' },
  { id: 'visual', label: 'Diagrams', hint: 'The Tutor adds a small diagram when an idea has steps or parts. Explain opens on Diagram.' },
  { id: 'aural', label: 'Listen and talk', hint: 'The Tutor explains conversationally and asks you to say it back. Explain opens on Listen.' },
  { id: 'read_write', label: 'Written steps', hint: 'Steps, definitions and key points in writing. Explain opens on Notes.' },
  { id: 'kinesthetic', label: 'Practice by doing', hint: 'An everyday example, then a situation to try the idea on. Explain opens on Real life.' },
  { id: 'multimodal', label: 'A mix', hint: 'A short explanation with an example and a diagram. Explain opens on Diagram.' },
];

// A stored value as one of the choices above; anything unrecognized reads as "No preference".
export function explainFormat(value) {
  return EXPLAIN_FORMATS.find(format => format.id === value) || EXPLAIN_FORMATS[0];
}
