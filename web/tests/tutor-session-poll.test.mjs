import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONNECT_GRACE_MS, FAST_RETRIES, nextPollDelay, sessionPollPath, sessionUnchanged, showsConnecting } from '../lib/tutorSessionPoll.mjs';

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
  // Status still decides the pace (nextPollDelay): 3 s while a turn runs, 20 s idle, 3 s until the first session arrives.
  assert.match(hook, /nextPollDelay\(\{ loaded, status: sessionStatusRef\.current, misses \}\)/);
  assert.match(hook, /misses = loaded \? 0 : misses \+ 1;/);
});

test('poll pace: 20 s idle, 3 s while a turn runs, 3 s until the first session has loaded', () => {
  assert.equal(nextPollDelay({ loaded: true, status: 'idle' }), 20000);
  assert.equal(nextPollDelay({ loaded: true, status: undefined }), 20000);
  assert.equal(nextPollDelay({ loaded: true, status: 'running' }), 3000);
  // A failed first read (network blip, cold server) tries again in 3 s, not the idle 20 s.
  assert.equal(nextPollDelay({ loaded: false, status: 'idle' }), 3000);
  assert.equal(nextPollDelay({ loaded: false, status: 'idle', misses: FAST_RETRIES - 1 }), 3000);
  // A real outage: after FAST_RETRIES misses, back to 20 s so open tabs don't hit the server every 3 s.
  assert.equal(nextPollDelay({ loaded: false, status: 'idle', misses: FAST_RETRIES }), 20000);
  assert.equal(nextPollDelay({ loaded: false, misses: 40 }), 20000);
});

// Bug 12-16: "Connecting to the Tutor. If this stays, refresh the page." showed on every new chat and every refresh,
// because it showed whenever the session was not loaded yet, and the first GET /tutor/session takes about a second.
test('"Connecting to the Tutor" waits out the normal first load and shows only when it is really slow', () => {
  assert.ok(CONNECT_GRACE_MS >= 3000, 'longer than a normal first load (0.6 to 1.7 s live)');
  assert.equal(showsConnecting({ session: null, slow: false }), false); // the first second of every load
  assert.equal(showsConnecting({ session: null, slow: true }), true); // still nothing after the grace period
  assert.equal(showsConnecting({ session: { id: 's' }, slow: true }), false); // arrived: gone at once
  assert.equal(showsConnecting({ session: { id: 's' }, slow: false }), false);
});

test('the message boxes show the connecting note only from the hook\'s connecting flag', () => {
  const composer = readFileSync(new URL('../components/Composer.js', import.meta.url), 'utf8');
  const widget = readFileSync(new URL('../components/AIChatWidget.js', import.meta.url), 'utf8');
  assert.match(composer, /const hint = connecting \? 'Connecting to the Tutor/);
  assert.doesNotMatch(composer, /!session \? 'Connecting to the Tutor/);
  assert.match(widget, /&& \(session \|\| connecting\) &&/);
  // Send still waits for the session: nothing goes out before it (and the crisis screen) can run.
  assert.match(composer, /const cannotSend = extracting \|\| !session;/);
  assert.match(hook, /const connecting = showsConnecting\(\{ session, slow: connectSlow \}\);/);
});
