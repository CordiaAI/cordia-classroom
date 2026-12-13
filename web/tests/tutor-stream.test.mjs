import test from 'node:test';
import assert from 'node:assert/strict';
import { eventParser, readTutorStream } from '../lib/tutorStream.mjs';
import { nextShown } from '../lib/typedText.mjs';

// The Tutor's answer as it is written (backend services/tutor_stream.py): the events, and the reply read back as the
// same Response POST /chat would have sent.

const streamOf = (chunks, headers = {}) => new Response(new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
    controller.close();
  },
}), { headers: { 'content-type': 'text/event-stream', ...headers } });

test('events split across chunks are read whole; pings and broken events are skipped', () => {
  const seen = [];
  const push = eventParser(event => seen.push(event));
  push('event: delta\ndata: {"te');
  push('xt": "Hi"}\n\n: ping\n\nevent: delta\ndata: {broken\n\n');
  push('event: reset\r\ndata: {}\r\n\r\n');
  assert.deepEqual(seen, [{ event: 'delta', data: { text: 'Hi' } }, { event: 'reset', data: {} }]);
});

test('the text builds up, a reset starts it over, and done becomes the reply POST /chat would send', async () => {
  const texts = [];
  const response = await readTutorStream(streamOf([
    'event: delta\ndata: {"text": "Let me look."}\n\n',
    'event: reset\ndata: {}\n\n',
    'event: delta\ndata: {"text": "Osmosis is "}\n\n',
    'event: delta\ndata: {"text": "water moving."}\n\n',
    'event: done\ndata: {"status": 200, "body": {"answer": "Osmosis is water moving."}}\n\n',
  ]), { onText: text => texts.push(text) });
  assert.deepEqual(texts, ['Let me look.', '', 'Osmosis is ', 'Osmosis is water moving.']);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { answer: 'Osmosis is water moving.' });
});

test('an error event keeps its status, body and request id (a plan limit still opens the upgrade window)', async () => {
  const response = await readTutorStream(streamOf([
    'event: error\ndata: {"status": 402, "body": {"detail": {"code": "limit_reached"}}}\n\n',
  ], { 'X-Request-ID': 'abc123def456' }));
  assert.equal(response.status, 402);
  assert.equal(response.headers.get('X-Request-ID'), 'abc123def456');
  assert.deepEqual(await response.json(), { detail: { code: 'limit_reached' } });
});

test('a stream cut off before its reply is a 502 to try again, never a silent empty answer', async () => {
  const response = await readTutorStream(streamOf(['event: delta\ndata: {"text": "Half"}\n\n']));
  assert.equal(response.status, 502);
  assert.match((await response.json()).detail, /cut off/);
});

test('a stream that never finishes stops at its timeout as an AbortError', async () => {
  const stalled = new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(readTutorStream(stalled, { timeoutMs: 20 }), { name: 'AbortError' });
});

test('typing catches up faster the further behind it is and starts over on a shorter text', () => {
  assert.equal(nextShown(0, 10), 2);
  assert.equal(nextShown(0, 800), 100);
  assert.equal(nextShown(9, 10), 10);
  assert.equal(nextShown(12, 10), 10);
});
