// The Tutor's answer as it is written (backend services/tutor_stream.py). POST /chat answers with a stream only when the
// server's switch is on and only once there are words to show; every other reply (the crisis reply, a limit, an error, a button) is
// the plain JSON it has always been. Events: `delta` (more words), `reset` (those words were not the answer), `whole` (this
// answer is never cut: no Stop), `machine` (the server writing it, for Stop), then `done` with { status, body }, exactly what the plain answer would have been. Pure JS (node tests).

export const STREAM_ACCEPT = 'text/event-stream';
export const isEventStream = response => (response.headers.get('content-type') || '').includes(STREAM_ACCEPT);
export const QUIET_MS = 25000; // the server sends something at least every 10 s: nothing for this long is a lost connection

// What the page draws while the answer comes in: one immutable snapshot at a time (useSyncExternalStore).
const EMPTY = { text: '', whole: false, stopped: false };
export function createLiveAnswer() {
  let state = EMPTY;
  let received = '';
  let turn = 0;
  const listeners = new Set();
  const set = next => { state = { ...state, ...next }; listeners.forEach(listener => listener()); };
  return {
    shown: 0, // how many characters are drawn so far (components/StreamingReply.js)
    following: true, // the student is reading along at the end of the chat
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    snapshot: () => state,
    machine: '',
    step: 0, // how many times the words gave way to new ones
    question: '', // what it answers: it is drawn under that message only
    begin(question = '') { turn += 1; received = ''; Object.assign(this, { machine: '', step: 0, question }); if (state !== EMPTY) { state = EMPTY; listeners.forEach(listener => listener()); } },
    // What one answer's stream writes with. After the next begin() (a new message, another account) it writes nothing.
    writer() {
      const mine = turn;
      const only = write => value => { if (mine === turn) write(value); };
      return { add: only(text => this.add(text)), reset: only(() => this.reset()), whole: only(() => this.whole()), from: only(id => { this.machine = id; }) };
    },
    add(text) { received += text; if (!state.stopped) set({ text: received }); },
    reset() { received = ''; this.step += 1; if (!state.stopped) set({ text: '' }); },
    whole() { this.following = true; set({ whole: true, stopped: false, text: received }); },
    // What is on screen stays as it is. Returns its length (in characters as the server counts them), 0 when there is nothing to stop.
    stop() {
      if (!state.text || state.whole || state.stopped) return 0;
      const text = state.text.slice(0, this.shown || undefined);
      set({ stopped: true, text });
      return [...text].length;
    },
    resume() { if (state.stopped) set({ stopped: false, text: received }); },
    // What to keep when the rest never comes. Never part of an answer that must stay whole.
    arrived: () => (state.whole ? '' : state.text),
  };
}

// Feeds text in and calls onEvent(name, data) for each complete event; comments (": ping") are skipped.
export function eventParser(onEvent) {
  let buffer = '';
  return chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const lines = buffer.slice(0, end).split('\n');
      buffer = buffer.slice(end + 2);
      const name = lines.find(line => line.startsWith('event: '))?.slice(7);
      const data = lines.find(line => line.startsWith('data: '))?.slice(6);
      if (name && data) onEvent(name, JSON.parse(data));
    }
  };
}

// Reads the stream to its end. Resolves to the answer as a plain JSON Response, or null when the connection was lost first.
export async function readTutorStream(response, live, { quietMs = QUIET_MS } = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let final = null;
  const parse = eventParser((name, data) => {
    if (name === 'delta') live.add(data.text);
    else if (name === 'reset') live.reset();
    else if (name === 'whole') live.whole();
    else if (name === 'machine') live.from(data.id);
    else if (name === 'done') final = data;
  });
  let timer;
  try {
    while (!final) {
      const quiet = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('quiet')), quietMs); });
      const { value, done } = await Promise.race([reader.read(), quiet]);
      clearTimeout(timer);
      if (done) break;
      parse(decoder.decode(value, { stream: true }));
    }
  } catch { /* the connection was lost */ } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => {});
  }
  if (!final) return null;
  const requestId = response.headers.get('X-Request-ID');
  return new Response(JSON.stringify(final.body), {
    status: final.status, headers: { 'content-type': 'application/json', ...(requestId ? { 'X-Request-ID': requestId } : {}) },
  });
}

// What lib/api.js answers for a stream that was lost.
export const cutOff = () => ({ failed: 'network', detail: "Couldn't reach Classroom. Check your connection and try again." });

// A half-written answer, drawn as it will look: a diagram waits for the saved reply, and an open code block, bold run or link
// is closed or held back, so no marks show for a moment.
export function drawable(text) {
  let shown = String(text || '').replace(/```mermaid[\s\S]*?(?:```|$)/g, '').replace(/\n[ \t]*`{1,3}[a-z]*$/, '');
  if ((shown.match(/^\s*```/gm) || []).length % 2) return `${shown}\n\`\`\``;
  shown = shown.replace(/\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$/, '').replace(/\n\|[^\n]*$/, '').replace(/(^|[^*])\*$/, '$1');
  const line = shown.slice(shown.lastIndexOf('\n') + 1);
  if ((line.match(/\*\*/g) || []).length % 2) shown = /\*\*\s*$/.test(line) ? shown.replace(/\*\*\s*$/, '') : `${shown.trimEnd()}**`;
  return shown;
}

// How many characters to show on the next frame: it catches up faster the further behind it is, so it never trails by more than
// a few frames.
export function nextShown(shown, target) {
  return Math.min(target, shown + Math.max(2, Math.ceil((target - shown) / 8)));
}

// `length` moved back to the end of the last whole word, so no word shows half written.
export function wholeWords(text, length) {
  if (length >= text.length || /\s/.test(text[length])) return length;
  return text.slice(0, length).search(/\S*$/);
}
