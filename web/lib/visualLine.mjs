// The Tutor's own line for a visual it made ("Here's a visual: X.") says it is there only once it is: hidden while the
// visual is made (its status line says what is happening), and "I couldn't make that visual." when it couldn't be made.
// Only that line changes: the Tutor's own words before it and any note after it stay as written.
const LINE = /^Here's a visual\b[^\n]*$/m;
export function visualLine(message, phase) {
  const text = message.text || '';
  if (!message.visual?.text || !LINE.test(text) || phase === 'ready') return message.text;
  const failed = phase === 'fallback' || phase === 'limit';
  return text.replace(LINE, failed ? "I couldn't make that visual." : '').replace(/\n{3,}/g, '\n\n').trim();
}
