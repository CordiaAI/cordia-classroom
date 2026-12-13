// TU4a round 6 (re-review 5 and Jude's calls): A's unsent learning events never go out with B's token (M-1), the
// sign-out flush waits 2 s at most, the unsent-recordings prompt's words, and the pre-walk stop (the first-run line is
// not spent when the student stops during the wait).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOwnedQueue, flushWithin } from '../lib/learningEvents.mjs';
import { keepLabel, unsentLine, uploadedLine } from '../lib/recordingPrompt.mjs';
import { firstRunDue } from '../lib/firstRun.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const A = 'user-a';
const B = 'user-b';

// One browser: who is signed in, the token sent with each request, and what is kept under each key.
function browser() {
  const world = { user: A, token: 'token-of-A', sent: [], stored: {} };
  world.makeQueue = (owner = world.user, { respond = () => ({ status: 200, data: {} }) } = {}) => createOwnedQueue({
    owner,
    currentUser: () => world.user,
    send: async body => { world.sent.push({ token: world.token, body }); return respond(body); },
    load: () => world.stored[`cordiaLearningQueue:${owner}`] || [],
    save: items => { world.stored[`cordiaLearningQueue:${owner}`] = items; },
  });
  world.signInAs = (user, token) => { world.user = user; world.token = token; };
  return world;
}

test('M-1: A\'s queued events are never sent with B\'s token (B signs in on the same tab, the queue still in memory)', async () => {
  const world = browser();
  const queue = world.makeQueue();
  queue.event({ guide_id: 'g-A', outcome: 'correct' });
  queue.decision({ id: 'd-A' });
  // A signs out without a flush (an expired token, another tab), B signs in. Nothing reset the queue yet.
  world.signInAs(B, 'token-of-B');
  await queue.flush();
  await queue.flush();
  assert.deepEqual(world.sent, [], 'nothing sent while B is signed in');
  assert.equal(world.stored[`cordiaLearningQueue:${B}`], undefined, 'nothing written where B\'s are kept');
  // And dropped (onStudentReset): even A signing back in on this queue sends nothing of it.
  queue.drop();
  world.signInAs(A, 'token-of-A');
  await queue.flush();
  assert.deepEqual(world.sent, []);
});

test('M-1: a click sign-out sends A\'s events with A\'s token first, then B\'s queue holds only B\'s', async () => {
  const world = browser();
  const queueA = world.makeQueue();
  queueA.event({ guide_id: 'g-A' });
  const flushed = await flushWithin(queueA, 2000);
  assert.deepEqual(flushed, { sent: 1, left: 0 });
  assert.deepEqual(world.sent.map(item => item.token), ['token-of-A']);
  queueA.drop();
  world.signInAs(B, 'token-of-B');
  const queueB = world.makeQueue();
  assert.equal(queueB.pending(), 0, 'B starts with nothing of A\'s');
  queueB.event({ guide_id: 'g-B' });
  await queueB.flush();
  assert.deepEqual(world.sent.map(item => [item.token, item.body.events[0]?.guide_id]), [['token-of-A', 'g-A'], ['token-of-B', 'g-B']]);
});

test('M-1: the sign-out flush gives up at 2 s (a server that never answers does not hold the sign-out)', async () => {
  const world = browser();
  const queue = createOwnedQueue({ owner: A, currentUser: () => world.user, send: () => new Promise(() => {}) });
  queue.event({ guide_id: 'g-A' });
  let waited = 0;
  const result = await flushWithin(queue, 2000, { wait: ms => { waited = ms; return Promise.resolve(); } });
  assert.equal(waited, 2000);
  assert.deepEqual(result, { sent: 0, left: 1 });
});

test('M-1: more than one batch is sent within the 2 s', async () => {
  const world = browser();
  const queue = world.makeQueue();
  for (let i = 0; i < 120; i += 1) queue.event({ guide_id: `g${i}` });
  const result = await flushWithin(queue, 2000);
  assert.equal(result.left, 0);
  assert.ok(world.sent.length >= 2, `batches sent: ${world.sent.length}`);
  assert.ok(world.sent.every(item => item.token === 'token-of-A'));
});

test('M-1 wiring: the queue is owned, dropped on every reset, and a click sign-out flushes before clearAuth', () => {
  const events = readFileSync(join(web, 'lib/learningEvents.js'), 'utf8');
  assert.match(events, /createOwnedQueue\(\{\s*owner,/);
  assert.match(events, /onStudentReset\(dropQueue\)/);
  assert.match(events, /if \(queue && queue\.owner !== owner\) dropQueue\(\);/);
  const signOut = readFileSync(join(web, 'lib/signOut.js'), 'utf8');
  assert.ok(signOut.indexOf('flushLearningEvents(2000)') < signOut.indexOf('clearAuth()'), 'flush first, then clear');
  for (const file of ['components/Sidebar.js', 'components/LegacySidebar.js', 'pages/settings.js', 'pages/oauth/consent.js']) {
    assert.match(readFileSync(join(web, file), 'utf8'), /await signOutCarefully\(\)/, `${file}: a click sign-out goes through lib/signOut.js`);
  }
});

test('recordings prompt: Jude\'s words, singular and plural', () => {
  assert.equal(unsentLine(1), "You have 1 recording that hasn't uploaded.");
  assert.equal(unsentLine(3), "You have 3 recordings that haven't uploaded.");
  assert.equal(keepLabel(1), 'Keep it for next time I sign in');
  assert.equal(keepLabel(2), 'Keep them for next time I sign in');
  assert.equal(uploadedLine({ saved: 1, uploaded: 1 }), 'Uploaded. Your lecture is in Lectures.');
  assert.match(uploadedLine({ missing: 2 }), /stays saved here/);
});

test('recordings: the sign-in prompt is asked only of the owner, once per sign-in, and Later keeps them', () => {
  const prompt = readFileSync(join(web, 'components/RecordingsPrompt.js'), 'utf8');
  assert.match(prompt, /countUnsent\(owner\)/);
  assert.match(prompt, /getUserId\(\) === owner/);
  assert.match(prompt, /'Later'/);
  assert.match(prompt, /studentSet\('session', ASKED, current\.owner\)/, 'Later is remembered for this sign-in only (cleared at sign-out)');
  const resume = readFileSync(join(web, 'lib/lectureResume.js'), 'utf8');
  assert.match(resume, /\/api\/lectures\/chunk/);
  assert.match(resume, /saveLecture\(/);
  assert.match(resume, /if \(!owner \|\| getUserId\(\) !== owner\) return result;/);
});

test('pre-walk: a stop during the account wait does not spend the first-run line', async () => {
  let clock = 0;
  let stopped = false;
  let read = false;
  const marked = [];
  const deps = {
    userId: () => A, seenOnDevice: () => false, markSeenOnDevice: id => marked.push(`device:${id}`),
    load: () => {}, read: () => read, used: () => [], markUsed: () => marked.push('account'),
    // The account answers at 1.2 s; the student pressed Esc at 0.4 s.
    sleep: async ms => { clock += ms; if (clock >= 400) stopped = true; if (clock >= 1200) read = true; },
    now: () => clock, stopped: () => stopped,
  };
  assert.equal(await firstRunDue(deps, { wait: 1500 }), false);
  assert.deepEqual(marked, [], 'not written to the account or the device');
  // Without a stop the same wait shows it, once.
  clock = 0; stopped = false; read = false;
  deps.sleep = async ms => { clock += ms; if (clock >= 1200) read = true; };
  assert.equal(await firstRunDue(deps, { wait: 1500 }), true);
});
