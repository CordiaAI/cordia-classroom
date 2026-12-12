import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sessionPollPath, sessionUnchanged } from '../lib/tutorSessionPoll.mjs';

const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');

test('the poll asks with the version of the session on screen, and for the whole session when it has none', () => {
  assert.equal(sessionPollPath({ id: 's', poll_version: 'abc123' }), '/tutor/session?since_version=abc123');
  assert.equal(sessionPollPath({ id: 's' }), '/tutor/session');
  assert.equal(sessionPollPath(null), '/tutor/session');
  assert.equal(sessionPollPath(undefined), '/tutor/session');
  assert.equal(sessionPollPath({ poll_version: 'a b&c' }), '/tutor/session?since_version=a%20b%26c');
});

test('only the short unchanged answer keeps the session as it is', () => {
  assert.equal(sessionUnchanged({ id: 's', unchanged: true, poll_version: 'abc' }), true);
  assert.equal(sessionUnchanged({ id: 's', messages: [], poll_version: 'abc' }), false);
  assert.equal(sessionUnchanged({ id: 's', unchanged: false }), false);
  assert.equal(sessionUnchanged(null), false);
  assert.equal(sessionUnchanged(undefined), false);
});

test('the background poll uses the version; sends and recoveries still read the whole session', () => {
  assert.match(hook, /apiFetch\(sessionPollPath\(sessionRef\.current\)\)/);
  // An unchanged answer is never put on screen, and a turn of this tab (sendingRef) still blocks a poll's answer.
  assert.match(hook, /next\?\.id && !sessionUnchanged\(next\) && !sendingRef\.current/);
  // The reads after a failed send or a failed start are not conditional: the whole session, as before. (C2: a third,
  // after the supportive reply came back unsaved: the whole session again, so the saved turn shows with it.)
  assert.equal((hook.match(/apiFetch\('\/tutor\/session'\)/g) || []).length, 3);
  // Status still decides the pace: 3 s while a turn runs, 20 s idle.
  assert.match(hook, /sessionStatusRef\.current === 'idle' \? 20000 : 3000/);
});
