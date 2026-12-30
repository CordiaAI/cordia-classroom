// The three ways a crisis could go unread that closed together: words on their way when the sign-in ends, text pasted while a
// message waits in the queue, and a long paste that never becomes a chip. In a browser: tests/qa/crisis-gaps-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const memory = () => { const map = new Map(); return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key), key: at => [...map.keys()][at] ?? null, get length() { return map.size; }, map }; };
const listeners = {};
const session = memory();
const local = memory();
globalThis.window = { sessionStorage: session, localStorage: local, location: { href: '/home', origin: 'http://localhost', assign(to) { this.href = to; }, reload() { this.href = 'reloaded'; } }, postMessage() {}, addEventListener(type, heard) { listeners[type] = heard; }, removeEventListener() {} };
globalThis.sessionStorage = session;
globalThis.localStorage = local;

const { SHOW_MS, closeCrisisAtSignIn, crisisAtSignIn, signInEnded, signedInAgain, wordsIn, wordsOnTheirWay } = await import('../lib/crisisSignOut.mjs');
const { applyResult, queuedItem, showsStandingReply } = await import('../lib/tutorQueue.mjs');
const { MAX_MESSAGE_CHARS, takeLongPaste } = await import('../lib/tutorLimits.mjs');

const CRISIS = 'i want to kill myself';
const never = () => new Promise(() => {});
const held = async words => {
  let settle;
  const call = wordsOnTheirWay(words, new Promise(resolve => { settle = resolve; }));
  signInEnded();
  const shows = crisisAtSignIn();
  settle('answer');
  assert.equal(await call, 'answer');
  signedInAgain();
  return shows;
};

test('the sign-in page shows the reply only for a crisis still on its way', async () => {
  assert.equal(await held({ text: [CRISIS], pasted: [], light: false }), true);
  assert.equal(await held({ text: ['What is this?'], pasted: [`Notes. ${CRISIS}.`], light: false }), true);
  assert.equal(await held({ text: ['What is a cell?'], pasted: undefined, light: true }), false);
  signInEnded(); // all of them have their answer now
  assert.equal(crisisAtSignIn(), false);
  signedInAgain();
});

test('only the time is kept, for ten minutes, and signing in clears it', () => {
  wordsOnTheirWay({ text: [CRISIS], pasted: [], light: false }, never());
  signInEnded(1000);
  assert.deepEqual([...session.map], [['cordiaCrisisSignedOut', '1000']]);
  assert.equal(crisisAtSignIn(1000 + SHOW_MS - 1), true);
  assert.equal(crisisAtSignIn(1000 + SHOW_MS), false);
  assert.equal(session.length, 0);
  signedInAgain();
});

test('the words read are the student\'s, never the question they were asked', () => {
  const read = (path, body) => wordsIn(path, JSON.stringify(body));
  assert.deepEqual(read('/chat', { question: 'a', content: 'reading', pasted_text: ['b'] }), { text: ['a'], pasted: ['b'], light: true });
  assert.equal(read('/chat', { question: 'a', tool: 'practice' }).light, false);
  assert.deepEqual(read('/practice/grade', { prompt: CRISIS, reference: CRISIS, student_answer: 'a', work: '' }).text, ['a', '']);
  assert.deepEqual(read('/quiz/1/grade', { concept: 1, answer: 'a' }), { text: ['a'], pasted: [], light: false });
  assert.deepEqual(read('/quiz/1/why', { chosen: 'a' }).text, ['a']);
  assert.deepEqual(read('/study-aids/check', { attempt: 'a' }).text, ['a']);
  assert.deepEqual(read('/guides/1/ask', { question: 'a' }), { text: ['a'], pasted: [], light: true });
  assert.deepEqual(read('/tutor/voice-quiz/turn', { heard: 'a' }), { text: ['a'], pasted: [], light: true });
  assert.equal(wordsIn('/chat', undefined), null);
});

test('the sign-in is over only when the server says so', async () => {
  const token = `x.${btoa(JSON.stringify({ sub: 'u1' }))}.y`;
  const answers = { '/auth/refresh': null };
  globalThis.fetch = async url => {
    const path = new URL(url).pathname;
    if (path !== '/auth/refresh') return new Response('{"detail":"Invalid or expired token"}', { status: 401 });
    if (!answers[path]) throw new TypeError('Failed to fetch');
    return new Response('{}', { status: answers[path] });
  };
  globalThis.document = { visibilityState: 'visible' };
  const quiet = console.error;
  console.error = () => {};
  const { apiFetch } = await import('../lib/api.js');
  const chat = () => apiFetch('/chat', { method: 'POST', reportFailure: true, withStatus: true, body: JSON.stringify({ question: CRISIS }) });
  try {
    for (const status of [null, 500, 503, 429]) {
      local.setItem('authToken', token); local.setItem('refreshToken', 'r');
      answers['/auth/refresh'] = status;
      assert.equal((await chat())?.failed, 'network', `refresh ${status}`);
      assert.equal(local.getItem('authToken'), token, `still signed in after ${status}`);
      assert.equal(crisisAtSignIn(), false);
    }
    answers['/auth/refresh'] = 401;
    assert.equal(await chat(), null);
    assert.equal(local.getItem('authToken'), null);
    assert.equal(window.location.href, '/');
    assert.equal(crisisAtSignIn(), true);
    assert.ok(![...session.map.values(), ...local.map.values()].join().includes(CRISIS), 'none of the words are kept');
    signedInAgain();
  } finally { console.error = quiet; }
});

test('a waiting message whose pasted text no screen could read carries the standing reply', () => {
  const item = queuedItem('And a nucleus?');
  const lists = { queued: [item], failed: [] };
  const again = applyResult(lists, item.id, { ok: false, unscreened: true }, 0);
  assert.equal(showsStandingReply(again.queued, again.failed), true);
  const full = applyResult(lists, item.id, { ok: false, full: true, unscreened: true }, 0);
  assert.equal(showsStandingReply(full.queued, full.failed), true);
  const read = applyResult(again, item.id, { ok: false, unscreened: false }, 0);
  assert.equal(showsStandingReply(read.queued, read.failed), false, 'a later try was read');
  assert.equal(again.queued[0].screenFailed, false, 'the message itself was screened');
});

test('a long paste that is not taken is handed over to be read', () => {
  globalThis.File ??= class {};
  const text = 'a'.repeat(MAX_MESSAGE_CHARS + 1);
  const event = { clipboardData: { getData: () => text }, currentTarget: {}, preventDefault() {} };
  const run = options => { const back = []; const attached = []; takeLongPaste({ event, say() {}, attach: file => attached.push(file), heldBack: (words, problem) => { if (words === text && problem) back.push(words); }, ...options }); return [back.length, attached.length]; };
  assert.deepEqual(run({ extracting: true }), [1, 0]);
  assert.deepEqual(run({ attachments: Array(5).fill({}) }), [1, 0]);
  assert.deepEqual(run({}), [0, 1]);
});

const words = text => ({ text: [text], pasted: [], light: false });

test('words sent while the page is still leaving are read too, and none are read for the next sign-in', () => {
  signInEnded(); // nothing on its way yet
  assert.equal(crisisAtSignIn(), false);
  wordsOnTheirWay(words(CRISIS), never());
  assert.equal(crisisAtSignIn(), true);
  signedInAgain();
  assert.equal(crisisAtSignIn(), false);
  signInEnded(); // the next student's sign-in ends: the last one's words, never answered, are gone
  assert.equal(crisisAtSignIn(), false);
  signedInAgain();
});

test('closing the reply on the sign-in page keeps it closed', () => {
  wordsOnTheirWay(words(CRISIS), never());
  signInEnded();
  assert.equal(crisisAtSignIn(), true);
  closeCrisisAtSignIn();
  assert.equal(crisisAtSignIn(), false);
  assert.equal(session.length, 0);
  signedInAgain();
});

test('words that have their answer are not read when the sign-in ends later', async () => {
  signedInAgain();
  for (const call of [Promise.resolve('answer'), Promise.reject(new Error('down'))]) await wordsOnTheirWay(words(CRISIS), call).catch(() => {});
  await Promise.resolve();
  signInEnded();
  assert.equal(crisisAtSignIn(), false);
  signedInAgain();
});

test('words sent with no sign-in left are read as the page leaves', async () => {
  const { apiFetch } = await import('../lib/api.js');
  const send = () => apiFetch('/chat', { method: 'POST', body: JSON.stringify({ question: CRISIS }) });
  local.removeItem('authToken');
  assert.equal(await send(), null);
  assert.equal(crisisAtSignIn(), false, 'never signed in: nothing ended');
  signInEnded();
  assert.equal(await send(), null);
  assert.equal(crisisAtSignIn(), true);
  signedInAgain();
});

test('signing in, another tab signing out, and another tab switching accounts', async () => {
  const { setToken, watchOtherTabs } = await import('../lib/api.js');
  const token = `x.${btoa(JSON.stringify({ sub: 'u1' }))}.y`;
  watchOtherTabs();
  const heard = event => listeners.storage({ storageArea: local, oldValue: null, newValue: null, ...event });
  wordsOnTheirWay(words(CRISIS), never());
  heard({ key: 'authToken' });
  assert.equal(window.location.href, '/');
  assert.equal(crisisAtSignIn(), true);
  heard({ key: 'userId', oldValue: 'u1', newValue: 'u2' });
  assert.equal(crisisAtSignIn(), false, 'another account signed in');
  wordsOnTheirWay(words(CRISIS), never());
  signInEnded();
  setToken(token, 'a@example.com', 'r');
  assert.equal(crisisAtSignIn(), false, 'signed in here');
});

test('a message the full screen read as clear never shows the reply for a softer phrase when the sign-in ends', async () => {
  const token = `x.${btoa(JSON.stringify({ sub: 'u1' }))}.y`;
  globalThis.fetch = async () => new Response('{}', { status: 401 });
  const { apiFetch } = await import('../lib/api.js');
  const { hasSoftSignal, isCrisisText } = await import('../lib/crisisWords.mjs');
  const soft = ["i can't do this anymore", 'i want to disappear', "i'm a burden"].find(text => hasSoftSignal(text) && !isCrisisText(text));
  assert.ok(soft);
  const shows = async (body, screened) => {
    signedInAgain();
    local.setItem('authToken', token); local.setItem('refreshToken', 'r');
    await apiFetch('/chat', { method: 'POST', screened, body: JSON.stringify(body) });
    return crisisAtSignIn();
  };
  assert.equal(await shows({ question: soft }, true), false);
  assert.equal(await shows({ question: soft }, false), true);
  assert.equal(await shows({ question: soft, pasted_text: [CRISIS] }, true), true);
  signedInAgain();
});

test('a long paste sent with nothing typed is checked before it becomes a guide', () => {
  const composer = readFileSync(new URL('../components/Composer.js', import.meta.url), 'utf8');
  const submit = composer.slice(composer.indexOf('async function submit('), composer.indexOf('async function checkWords('));
  assert.match(submit, /const toCheck = words \|\| \(sentPasteIds\(attachments\)\.length \? attachments\.map\(file => file\.id\)\.join\(' '\) : ''\)/);
  assert.match(submit, /const verdict = toCheck \? await checkWords\(toCheck, words \|\| PASTE_TITLE\) : 'clear'/);
  assert.ok(submit.indexOf('await checkWords(toCheck,') < submit.indexOf('buildGuideFrom('), 'before the sheet opens');
  assert.match(submit, /if \(!words\) \{ checkingRef\.current = ''; setChecking\(false\); \}/); // the next paste on its own can be sent too
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  assert.match(hook, /if \(!input\.trim\(\) && sentPasteIds\(attachments\)\.length\) \{\n\s+return screenForSheet\(PASTE_TITLE\)/);
  // The sidebar's Make guide goes the same way on every page with a composer, and nothing else builds from its files.
  assert.match(composer, /event\.preventDefault\(\);[^\n]*\n\s+submitRef\.current\(\{ makeGuide: true \}\)/);
  for (const page of ['pages/home.js', 'components/ClassProject.js']) {
    const source = readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /buildGuideFrom|cordia:make-guide/, page);
  }
});

// The hook and the page only run in a browser (tests/qa/crisis-gaps-check.cjs tries each there): their wiring, so none of it goes
// away unnoticed.
test('the Tutor hook and the sign-in page are wired to all three', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /heldBack: \(text, problem\) => screenLostPaste\(text, \(\) => problem\)/);
  assert.match(hook, /if \(pasted && !added\.length\) Promise\.resolve\(read\)\.then\(verdict => verdict \|\| screenLostPaste\(words, \(\) => problems\.join\(' '\), user\)\)/);
  assert.match(hook, /setTimeout\(\(\) => \{ read = screenLostPaste\(words, [^;]+, user\); \}, SLOW_PASTE_MS\)/);
  assert.match(hook, /clearTimeout\(slow\)/);
  assert.match(hook, /if \(getUserId\(\) !== user\) return true; \/\/ another account now/);
  assert.match(hook, /else if \(reply\) turnedAway\(PASTE_TITLE, true\)/);
  assert.match(hook, /else if \(reply\) turnedAway\(item\.question, true\)/);
  assert.match(hook, /wordsOnTheirWay\(\{ text: \[\], pasted, light: false \}, new Promise/);
  assert.match(hook, /await wordsOnTheirWay\(words, send\(item\.question, \{ fromQueue: item \}\)\)/);
  assert.match(hook, /if \(pasted\) wordsOnTheirWay\(\{ text: \[\], pasted: \[words\], light: false \}, upload\)/);
  assert.match(hook, /return wordsOnTheirWay\(words, whileScreening\(sendThenScreen\(question, options\)\)\)/);
  assert.match(hook, /const unscreened = unread && await pastedSinceUnread\(item, result\);\n\s+return \{ ok: false, full: Boolean\(result\?\.full\), unscreened \}/);
  assert.match(hook, /screened: Boolean\(result\?\.screened && result\.full\)/);
  const page = read('pages/index.js');
  assert.match(page, /const look = \(\) => setCrisis\(!getToken\(\) && crisisAtSignIn\(\)\);\n\s+look\(\);\n\s+const timer = setInterval\(look, 30000\);[\s\S]{0,240}addEventListener\('cordia:auth-changed', look\);\n\s+window\.addEventListener\('pageshow', look\)/);
  assert.match(page, /\{crisis && <div className="landing-crisis"><CrisisReply text=\{CRISIS_TEXT\} onClose=\{\(\) => \{ closeCrisisAtSignIn\(\); setCrisis\(false\); \}\} \/><\/div>\}/);
  assert.match(read('lib/api.js'), /if \(getToken\(\)\) \{ signedInAgain\(\); ensureOwner\(getUserId\(\)\); \}/);
});

// "Explain" and "Ask why" fill the box and send once the Tutor is free. A 988 reply that came up while such a press waited is not
// taken away by its answer: the press counts from when it was made, not from when it went out. In a browser: tests/qa/askwhy-crisis-check.cjs.
test('an Explain or Ask why press that waited for the Tutor never clears a 988 reply that came up meanwhile', async () => {
  const { nextRefused } = await import('../lib/tutorQueue.mjs');
  const reply = nextRefused('', { type: 'turned-away', question: 'Pasted text', crisis: true, seq: 1 });
  assert.equal(nextRefused(reply, { type: 'answered', asOf: 0 }), reply); // pressed before it came up
  assert.equal(nextRefused(reply, { type: 'answered', asOf: 1 }), ''); // asked after it came up: the answer takes its place
  const hook = readFileSync(new URL('../lib/useTutorChat.js', import.meta.url), 'utf8');
  assert.match(hook, /if \(detail\.send\) \{ pendingSend\.current = detail\.prompt; pressedAt\.current = \{ prompt: detail\.prompt, asOf: refusedSeq\.current \}; \}/);
  assert.match(hook, /const asOf = waited \? Math\.min\(waited\.asOf, refusedSeq\.current\) : refusedSeq\.current;/);
});

// A new token for the student already signed in (a phone code in settings) keeps their words still on their way: if the sign-in
// then ends, the sign-in page still shows the reply. Another account signing in drops them.
test('a new token for the same student keeps the words on their way; another account drops them', async () => {
  for (const [sameStudent, shows] of [[true, true], [false, false]]) {
    signedInAgain();
    let settle;
    const call = wordsOnTheirWay({ text: [CRISIS], pasted: [], light: true }, new Promise(resolve => { settle = resolve; }));
    signedInAgain({ sameStudent });
    signInEnded();
    assert.equal(crisisAtSignIn(), shows);
    settle('answer');
    await call;
  }
  signedInAgain();
});
