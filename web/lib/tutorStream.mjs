// The Tutor's answer as it is written (POST /chat with Accept: text/event-stream, backend services/tutor_stream.py).
// The server sends `delta` (a piece of text), `reset` (that text was not the answer: the model turned to a tool),
// then one `done` or `error` with { status, body }: what POST /chat would have answered. readTutorStream turns that last
// event back into a Response, so lib/api.js reads it exactly as it reads POST /chat's JSON (limits, 422s, request ids).

export const STREAM_ACCEPT = 'text/event-stream';

export const isEventStream = response => (response.headers.get('content-type') || '').includes(STREAM_ACCEPT);

// Feeds text in, calls onEvent({ event, data }) for each complete event (comments such as ": ping" are skipped).
export function eventParser(onEvent) {
  let buffer = '';
  return chunk => {
    buffer += chunk.replace(/\r\n/g, '\n');
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = 'message';
      const data = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) continue;
      try { onEvent({ event, data: JSON.parse(data.join('\n')) }); } catch { /* a broken event is skipped */ }
    }
  };
}

// Reads the stream to its end. onText(text) gets the answer so far ('' after a reset). Resolves to a Response with the
// final event's status and JSON body; a stream that ends without one is a 502 the student can try again from.
// timeoutMs bounds the whole read: past it the read stops and an AbortError is thrown (lib/api.js says "took too long").
export async function readTutorStream(response, { onText = () => {}, timeoutMs = 75000 } = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let final = null;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; reader.cancel().catch(() => {}); }, timeoutMs);
  const parse = eventParser(({ event, data }) => {
    if (event === 'delta' && typeof data?.text === 'string') onText((text += data.text));
    else if (event === 'reset') onText((text = ''));
    else if (event === 'done' || event === 'error') final = data;
  });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parse(decoder.decode(value, { stream: true }));
      if (final) break;
    }
  } finally {
    clearTimeout(timer);
  }
  if (timedOut && !final) {
    const error = new Error('The Tutor stream took too long');
    error.name = 'AbortError';
    throw error;
  }
  if (final) reader.cancel().catch(() => {});
  const status = Number(final?.status) || 502;
  const body = final ? final.body : { detail: 'The answer was cut off. Please try again.' };
  const requestId = response.headers.get('X-Request-ID');
  return new Response(JSON.stringify(body ?? {}), {
    status,
    headers: { 'content-type': 'application/json', ...(requestId ? { 'X-Request-ID': requestId } : {}) },
  });
}
