// How long a Tutor message may be, what the composer does with a paste over it, and what a message that
// failed to send says (L1, Jude 2026-12-10).
//
// MAX_MESSAGE_CHARS is the server's number: services/tutor_limits.py MAX_MESSAGE_CHARS (ChatRequest.question,
// the earlier turns, /tutor/status, and what the crisis screen reads whole). tests/test_tutor_limits.py fails if the
// two differ, so change both together. The extension's own box (extension/popup.html) keeps its 2,000.

export const MAX_MESSAGE_CHARS = 20_000;
export const PASTE_TITLE = 'Pasted text';

export const tooLongMessage = () => `That message is too long (the limit is ${MAX_MESSAGE_CHARS.toLocaleString('en-US')} characters). Attach it as a file instead.`;

// A paste turns into an attached "Pasted text" file when the text it would leave in the box is over the limit:
// the pasted text on its own, or the typed text with it (the selection it replaces taken out). `value` is the
// box's text and `start`/`end` its selection when the paste happened.
export function pasteBecomesFile({ value = '', start, end, pasted = '' } = {}) {
  const text = String(pasted || '');
  if (!text) return false;
  const from = Number.isInteger(start) ? start : String(value).length;
  const to = Number.isInteger(end) ? end : from;
  return String(value).length - Math.max(0, to - from) + text.length > MAX_MESSAGE_CHARS;
}

// "Pasted text", then "Pasted text 2", "Pasted text 3"... for what is already attached.
export function pastedTitle(attached = []) {
  const used = new Set((attached || []).map(file => String(file?.title || '')));
  if (!used.has(PASTE_TITLE)) return PASTE_TITLE;
  for (let number = 2; ; number += 1) {
    const title = `${PASTE_TITLE} ${number}`;
    if (!used.has(title)) return title;
  }
}

// What a message box does with a paste (its onPaste): true when it took the paste (the box gets nothing), false when
// the text belongs in the box as usual. A paste that would take the message over the limit becomes an attached file
// named "Pasted text": `attach(file, title)` sends it up like any file (useTutorChat attachFiles, POST
// /extract-file-text), and the student's own message still sends with it. When it can't be attached right now (a file is
// still being read, or the most files are already attached) the paste is held back and `say` tells the student why:
// their words in the box are never lost, and nothing over the limit lands in it.
// `heldBack(text, problem)` gets a paste that was not taken: nothing else will read it, so it is screened for a crisis.
export function takeLongPaste({ event, value = '', attachments = [], extracting = false, maxAttachments = 5, attach, say, heldBack = () => {} }) {
  const pasted = event?.clipboardData?.getData?.('text/plain') || '';
  const box = event?.currentTarget;
  if (!pasteBecomesFile({ value, start: box?.selectionStart, end: box?.selectionEnd, pasted })) return false;
  event.preventDefault();
  const problem = extracting ? 'Wait for the file to finish reading, then paste again.'
    : attachments.length >= maxAttachments ? `The Tutor can hold up to ${maxAttachments} files at a time. Remove one, then paste again.` : '';
  if (problem) { say(problem); heldBack(pasted, problem); return true; }
  const title = pastedTitle(attachments);
  attach(new File([pasted], `${title}.txt`, { type: 'text/plain' }), title);
  return true;
}

// The /chat field that carries the student's own pasted chips (ChatRequest.pasted_text), whole: {} when none is attached.
// A chip is pasted only when pasteLongText made it (attachFiles sets `pasted`); the server screens these like a typed message.
export function pastedTextField(files) {
  const texts = (files || []).filter(file => file.pasted && file.content).map(file => file.content);
  return texts.length ? { pasted_text: texts } : {};
}

// L1b (Jude 2026-12-10): after a send the "Pasted text" chips it carried clear from the composer, the same as the typed
// text does, so a crisis paste never makes every later message get the 988 reply. Typed text is cleared when the message
// is sent and put back when the send FAILED; the chips do the same: they go only when the server ANSWERED (a 2xx with an
// answer, which includes the unsaved crisis reply) and stay when it did not, so the student can send again.
// Uploaded files are not touched: they stay attached after a send, as they always have (the typed text clears and the
// files do not clear with it, so there is nothing for them to match).
export const sentPasteIds = files => (files || []).filter(file => file.pasted && file.content).map(file => file.id);

export function sendAnswered(data) {
  const status = Number(data?.httpStatus);
  return status >= 200 && status < 300 && typeof data?.answer === 'string';
}

export const withoutSentPastes = (files, ids) => {
  const gone = new Set(ids || []);
  return (files || []).filter(file => !gone.has(file.id));
};

// A message can never go over the limit: said before anything is sent. '' when it fits.
export function messageProblem(text) {
  return String(text || '').length > MAX_MESSAGE_CHARS ? tooLongMessage() : '';
}

const GENERIC = 'Something went wrong. Please try again.';

// What a message that didn't go through says, from how it failed (hooks/useTutorChat send, POST /chat):
//   status      the HTTP status ('' or 0 when none came back)
//   detail      the server's own words (a string; lib/api.js responseJson)
//   validation  a 422's list of errors, as FastAPI sends it (responseJson keeps it, since `detail` becomes text)
//   failed      'timeout' or 'network' (apiFetch's reportFailure)
// Never the generic message: every case says what happened and what to do.
export function chatFailureMessage({ status = 0, detail = '', validation = null, failed = '', limit = null } = {}) {
  const code = Number(status) || 0;
  const said = typeof detail === 'string' && detail.trim() && detail.trim() !== GENERIC ? detail.trim() : '';
  if (failed === 'timeout') return 'Cordia took too long to answer. Try again in a moment.';
  if (failed === 'network') return "Couldn't reach Cordia. Check your connection and try again.";
  if (code === 422) {
    const errors = Array.isArray(validation) ? validation : [];
    if (errors.some(error => error?.type === 'string_too_long' && String(error?.loc?.at?.(-1) || '') === 'question')) return tooLongMessage();
    if (errors.some(error => String(error?.loc?.at?.(-1) || '') === 'question')) return 'Write a message first, then send it.';
    return "Cordia couldn't read that message. Change it a little and try again.";
  }
  if (code === 413) {
    if (/context_window_full/.test(said)) return 'This chat has gotten too long to keep reading. Start a new chat from the sidebar.';
    return 'That is too large to send as a message. Attach it as a file instead.';
  }
  if (code === 429) return "You're sending messages too quickly. Wait a moment, then try again.";
  if (code === 402) return String(limit?.message || said || "You've reached your plan's Tutor limit.");
  if (code === 504) return said || 'Cordia took too long to answer. Please try again.';
  if (code >= 500) return code === 502 || code === 503 ? (said || "Cordia's AI is busy right now. Try again in a minute.") : 'Cordia hit a temporary problem. Try again in a moment.';
  if (code >= 400 && said) return said;
  return said || "Cordia couldn't answer that. Try again in a moment.";
}
