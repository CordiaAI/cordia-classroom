// The Tutor's own line for a visual it made ("Here's a visual: X.") says it is there only once it is: hidden while the
// visual is made (its status line says what is happening), and plain when it couldn't be made. Any other text is as written.
export function visualLine(message, phase) {
  if (!message.visual?.text || !/^Here's a visual\b/.test(message.text || '')) return message.text;
  if (phase === 'ready') return message.text;
  if (phase === 'fallback' || phase === 'limit') return "I couldn't make that visual.";
  return '';
}
