// The Tutor's own line for a visual it made ("Here's a visual: X.") says it is there only once it is: hidden while the
// visual is made (its status line says what is happening), and "I couldn't make that visual." when it couldn't be made.
// Only that line changes, the last one in the reply (the Tutor's own words may start the same way, and come before it),
// even when it ends a sentence of theirs; a note after it stays as written.
const LINE = /(^|[ \t])Here's a visual(?:: [^\n]*)?\.[ \t]*$/gm;
export function visualLine(message, phase) {
  const text = message.text || '';
  const last = [...text.matchAll(LINE)].pop();
  if (!message.visual?.text || !last || phase === 'ready') return message.text;
  const failed = phase === 'fallback' || phase === 'limit';
  const at = last.index + last[1].length;
  const swapped = `${text.slice(0, at)}${failed ? "I couldn't make that visual." : ''}${text.slice(last.index + last[0].length)}`;
  return swapped.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
