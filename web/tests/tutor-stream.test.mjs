import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLiveAnswer, drawable, isEventStream, nextShown, readTutorStream, wholeWords } from '../lib/tutorStream.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const DONE = event('done', { status: 200, body: { answer: 'Water moves.' } });

function streamed(chunks, { end = true } = {}) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) { chunks.forEach(chunk => controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)); if (end) controller.close(); },
  }), { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'X-Request-ID': 'r1' } });
}

test('the words show as they come and the answer is read as the plain one was', async () => {
  const live = createLiveAnswer();
  const seen = [];
  live.subscribe(() => seen.push(live.snapshot().text));
  const bytes = new TextEncoder().encode(event('delta', { text: 'é moves' })); // split inside a character and inside an event
  const response = streamed([event('delta', { text: 'Let me look. ' }), event('reset', {}), ': ping\n\n', bytes.slice(0, 30), bytes.slice(30), DONE]);
  assert.equal(isEventStream(response), true);
  const answer = await readTutorStream(response, live.writer());
  assert.deepEqual([answer.status, answer.headers.get('X-Request-ID'), await answer.json()], [200, 'r1', { answer: 'Water moves.' }]);
  assert.deepEqual(seen, ['Let me look. ', '', 'é moves']);
});

test('a refusal inside the stream keeps its status', async () => {
  const answer = await readTutorStream(streamed([event('done', { status: 504, body: { detail: 'Too long' } })]), createLiveAnswer());
  assert.equal(answer.status, 504);
});

test('a lost connection, or one gone quiet, keeps what arrived', async () => {
  for (const response of [streamed([event('delta', { text: 'Water moves ' })]), streamed([event('delta', { text: 'Water moves ' })], { end: false })]) {
    const live = createLiveAnswer();
    assert.equal(await readTutorStream(response, live.writer(), { quietMs: 30 }), null);
    assert.equal(live.arrived(), 'Water moves ');
  }
});

test('Stop keeps what is on screen; an answer that must stay whole has no Stop, takes a Stop back and is never kept in part', () => {
  const live = createLiveAnswer();
  assert.equal(live.stop(), 0);
  live.add('Water moves toward salt. ');
  live.shown = 12;
  assert.equal(live.stop(), 12);
  live.add('More. ');
  assert.equal(live.snapshot().text, 'Water moves ');
  live.resume();
  assert.equal(live.snapshot().text, 'Water moves toward salt. More. ');
  live.stop();
  live.whole();
  assert.deepEqual(live.snapshot(), { text: 'Water moves toward salt. More. ', whole: true, stopped: false });
  assert.deepEqual([live.stop(), live.arrived()], [0, '']);
  live.begin();
  assert.deepEqual(live.snapshot(), { text: '', whole: false, stopped: false });
  // Another account or message has begun: what the old stream still brings is dropped.
  const old = live.writer();
  old.from('m1');
  live.begin();
  for (const write of [old.add, old.whole, old.from]) write('Old words ');
  assert.deepEqual([live.snapshot().text, live.snapshot().whole, live.machine], ['', false, '']);
  live.add('😀😀 yes');
  live.shown = 5;
  assert.equal(live.stop(), 3); // the server counts characters, not UTF-16 units
});

test('half-written formatting never shows its marks', () => {
  assert.equal(drawable('Use **osmo'), 'Use **osmo**');
  assert.equal(drawable('Use **'), 'Use ');
  assert.equal(drawable('Use *'), 'Use ');
  assert.equal(drawable('**Done** and more'), '**Done** and more');
  assert.equal(drawable('See [the pa'), 'See ');
  assert.equal(drawable('See [the page](https://a.b'), 'See ');
  assert.equal(drawable('See [the page](https://a.b) now'), 'See [the page](https://a.b) now');
  assert.equal(drawable('Look:\n```mermaid\ngraph'), 'Look:\n');
  assert.equal(drawable('**Key '), '**Key**');
  assert.equal(drawable('Look:\n```mermaid\ngraph\n```\nThen'), 'Look:\n\nThen');
  assert.equal(drawable('Look:\n```mer'), 'Look:');
  assert.equal(drawable('Run:\n```python\nx = [1'), 'Run:\n```python\nx = [1\n```');
  assert.equal(drawable('| a | b |\n|---|---|\n| 1 |'), '| a | b |\n|---|---|');
});

test('the writing catches up and stops at the end', () => {
  let shown = 0;
  let frames = 0;
  while (shown < 400) { shown = nextShown(shown, 400); frames += 1; }
  assert.ok(frames < 40);
  assert.equal(nextShown(400, 400), 400);
  assert.deepEqual([3, 5, 8, 11].map(length => wholeWords('Water moves', length)), [0, 5, 6, 11]);
});

test('only typed messages ask for it, and a cut answer never puts the question back in the box or in the queue twice', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /\.\.\.\(voice \? \{\} : \{ live: live\.current\.writer\(\) \}\)/);
  const cut = hook.slice(hook.indexOf('const arrived = live.current.arrived()'), hook.indexOf("if (data?.action === 'created_guide' && !providedGuides)"));
  assert.match(cut, /interrupted: true/);
  assert.match(cut, /data\?\.failed \|\| data\?\.httpStatus === 504/, 'a refusal keeps its own message');
  assert.doesNotMatch(cut, /giveBack|screened/, 'the question is still screened like any that got no answer');
  assert.ok(hook.indexOf('if (isUnsavedCrisisReply(data))') < hook.indexOf('const arrived = live.current.arrived()'), 'a crisis reply comes first');
  assert.match(hook, /if \(result\?\.ok \|\| result\?\.interrupted\) \{ if \(result\.crisis\) setRefused\(current => nextRefused\(current, \{ type: 'answered', asOf \}\)\); return \{ ok: true \}; \}/);
  assert.match(read('components/TutorMessages.js'), /<StreamingReply [^>]*hidden=\{showsStandingReply\(/);
});
