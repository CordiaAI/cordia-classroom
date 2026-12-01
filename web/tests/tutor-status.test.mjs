// The Tutor's thinking lines (T4b): lib/tutorStatus.mjs, components/TutorThinking.js, how lib/useTutorChat.js
// starts them. The browser behaviour (2.2 s cross-fade, gone on the answer, reduced motion) is in tests/qa/thinking-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FALLBACK_LINE, firstLine, isConfirmLine, LINE_MS, nextLine, pollSteps, requestStatusLines } from '../lib/tutorStatus.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const LINES = ['Tracing the Krebs cycle', 'Linking ATP to cell work', 'Mapping electron carriers'];

test('the line is "Reading your question" until something better arrives, and a real step shows first when there is one', () => {
  assert.equal(FALLBACK_LINE, 'Reading your question');
  assert.equal(firstLine([]), FALLBACK_LINE);
  assert.equal(firstLine(['Reading Cells']), 'Reading Cells');
  assert.equal(firstLine(['Reading Cells', 'Drawing a diagram']), 'Drawing a diagram');
  assert.equal(LINE_MS, 2200);
});

test('the lines go in order every time: fallback, then the question\'s lines round and round; steps are not shown again', () => {
  assert.equal(nextLine({ current: FALLBACK_LINE, steps: [], lines: LINES }), LINES[0]);
  assert.equal(nextLine({ current: LINES[0], steps: [], lines: LINES }), LINES[1]);
  assert.equal(nextLine({ current: LINES[2], steps: [], lines: LINES }), LINES[0]);
  assert.equal(nextLine({ current: FALLBACK_LINE, steps: [], lines: [] }), FALLBACK_LINE, 'nothing to move to: it stays');
  assert.equal(nextLine({ current: 'Reading Cells', steps: ['Reading Cells'], lines: [] }), 'Reading Cells', 'a real step stays while it is all there is');
  assert.equal(nextLine({ current: 'Reading Cells', steps: ['Reading Cells'], lines: LINES }), LINES[0], 'after a step, the question\'s lines');
  assert.equal(nextLine({ current: 'Reading Cells', steps: ['Reading Cells', 'Drawing a diagram'], lines: LINES }), 'Drawing a diagram');
  assert.equal(nextLine({ current: 'Drawing a diagram', steps: ['Reading Cells', 'Drawing a diagram'], lines: LINES }), LINES[0]);
  assert.equal(nextLine({ current: 'gone', steps: [], lines: LINES }), LINES[0]);
});

test('blank or non-text lines are ignored', () => {
  assert.equal(firstLine(['', '  ', null, 4]), FALLBACK_LINE);
  assert.equal(nextLine({ current: FALLBACK_LINE, steps: null, lines: ['', 'Tracing a proof'] }), 'Tracing a proof');
});

test('the status request carries the message, the guide and the class, and gives the lines when they arrive', async () => {
  const calls = [];
  const got = [];
  requestStatusLines({
    call: async (path, init) => { calls.push([path, init]); return { lines: LINES }; },
    question: 'Explain the Krebs cycle', title: 'Cell Biology Basics', className: 'Biology 101', onLines: lines => got.push(lines),
  });
  await wait(10);
  assert.equal(calls[0][0], '/tutor/status');
  assert.equal(calls[0][1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0][1].body), { question: 'Explain the Krebs cycle', title: 'Cell Biology Basics', class_name: 'Biology 101' });
  assert.deepEqual(got, [LINES]);
});

test('lines that arrive after the answer (cancel) are never shown, and a failed or empty call gives nothing', async () => {
  const got = [];
  const cancel = requestStatusLines({ call: async () => { await wait(30); return { lines: LINES }; }, question: 'q', onLines: lines => got.push(lines) });
  cancel();
  requestStatusLines({ call: async () => { throw new Error('offline'); }, question: 'q', onLines: lines => got.push(lines) });
  requestStatusLines({ call: async () => null, question: 'q', onLines: lines => got.push(lines) });
  requestStatusLines({ call: async () => ({ lines: [] }), question: 'q', onLines: lines => got.push(lines) });
  requestStatusLines({ call: async () => ({ detail: 'Too many requests' }), question: 'q', onLines: lines => got.push(lines) });
  await wait(80);
  assert.deepEqual(got, []);
});

test('steps are read for the session while the answer is pending, every one so far, until cancel', async () => {
  const asked = [];
  const got = [];
  let n = 0;
  const cancel = pollSteps({
    call: async path => { asked.push(path); n += 1; return { steps: n < 2 ? [] : ['Reading Cells', ...(n > 2 ? ['Drawing a diagram'] : [])] }; },
    sessionId: 'a b', onSteps: steps => got.push(steps), everyMs: 20,
  });
  await wait(120);
  cancel();
  const seen = asked.length;
  await wait(60);
  assert.equal(asked.length, seen, 'no more polls after the answer');
  assert.equal(asked[0], '/tutor/steps?session_id=a%20b');
  assert.deepEqual(got[0], ['Reading Cells']);
  assert.deepEqual(got.at(-1), ['Reading Cells', 'Drawing a diagram']);
});

test('a missed poll does not stop the next one', async () => {
  let n = 0;
  const got = [];
  const cancel = pollSteps({ call: async () => { n += 1; if (n === 1) throw new Error('offline'); return { steps: ['Drawing a diagram'] }; }, sessionId: 's', onSteps: steps => got.push(steps), everyMs: 20 });
  await wait(100);
  cancel();
  assert.ok(got.length >= 1);
});

test('the Tutor starts the lines beside the answer: not awaited, and the old "Explaining material…" is gone', () => {
  const hook = read('lib/useTutorChat.js');
  assert.ok(!hook.includes('Explaining material'));
  assert.ok(!hook.includes('progressLabel'));
  assert.match(hook, /stopStatus\.current\.push\(requestStatusLines\(/);
  assert.match(hook, /stopStatus\.current\.push\(pollSteps\(/);
  assert.ok(!/await\s+requestStatusLines|await\s+pollSteps/.test(hook), 'the answer never waits for the status');
  // They stop when the answer is in or the send is given up.
  assert.ok((hook.match(/endStatus\(\);/g) || []).length >= 3);
  const messages = read('components/TutorMessages.js');
  assert.ok(!messages.includes('Explaining material') && !messages.includes('progressLabel'));
  assert.match(messages, /<TutorThinking /);
});

test('TutorThinking: one mark that does not announce, one line, the first line alone is live, reduced motion is plain', () => {
  const source = read('components/TutorThinking.js');
  assert.equal((source.match(/<CordiaLoader /g) || []).length, 2, 'one mark in either place: beside the line, or as the avatar');
  assert.ok(!/<(img|svg)\b/.test(source) && !/lucide/.test(source), 'no second icon');
  assert.equal((source.match(/aria-live="polite"/g) || []).length, 1);
  assert.match(source, /aria-hidden="true">\s*\n\s*\{\/\*/, 'the changing lines are hidden from readers');
  assert.match(source, /setAnnounced\(view\.text\);\s*\}, \[\]\)/, 'the live region is set once, on the first line');
  assert.match(source, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(source, /\.tutor-line\.is-out \{ display: none; \}/);
  assert.match(source, /LINE_MS/);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(source), 'tokens only, no raw colours');
});

// ---- Contrast: the line sweeps between --muted-strong and --ink, so both read 4.5:1 on what the line sits on ----

const css = read('styles/tokens.css');
const block = (start, from = 0) => { const at = css.indexOf(start, from); assert.ok(at >= 0, start); return css.slice(at, css.indexOf('}', at)); };
const token = (text, name) => text.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
const rgb = value => {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  return hex ? [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16)) : value.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number);
};
const over = ([r, g, b, a = 1], under) => [r, g, b].map((channel, i) => channel * a + under[i] * (1 - a));
const luminance = color => { const [r, g, b] = color.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('the shimmer line reads 4.5:1 in light, dark and Paper & Clay (light and dark), on the canvas and on the card', () => {
  const light = block(':root {');
  const dark = block("[data-theme='dark'] {");
  const paper = block(":root[data-look='paper-clay'] {");
  const paperDark = block("[data-theme='dark'][data-look='paper-clay'] {");
  const lightCanvas = rgb(token(light, '--canvas'));
  const darkCanvas = rgb(token(dark, '--canvas'));
  const cases = {
    light: [light, lightCanvas, over(rgb(token(light, '--glass-fill')), lightCanvas)],
    dark: [dark, darkCanvas, over(rgb(token(dark, '--glass-fill')), darkCanvas)],
    'paper & clay': [paper, rgb('#FAF9F5'), rgb(token(paper, '--glass-solid'))],
    'paper & clay dark': [paperDark, rgb('#262624'), rgb(token(paperDark, '--glass-solid'))],
  };
  for (const [name, [tokens, canvas, card]] of Object.entries(cases)) {
    for (const [surfaceName, surface] of [['canvas', canvas], ['card', card]]) {
      for (const text of ['--muted-strong', '--ink']) {
        const colour = rgb(token(tokens, text) || token(css.slice(css.indexOf(':root {')), text));
        assert.ok(ratio(over(colour, surface), surface) >= 4.5, `${name}: ${text} on the ${surfaceName}: ${ratio(over(colour, surface), surface).toFixed(2)}`);
      }
    }
  }
});

// ---- Review fixes: hold between changes, a clean swap, a quiet poll that backs off ----

import { holdFor, MIN_HOLD_MS, nextPollDelay, pendingSteps, STEP_POLL_MAX_MS, STEP_POLL_MS } from '../lib/tutorStatus.mjs';

test('a real step waits until the line has had 1.2 s, and steps that were waiting are never dropped', () => {
  assert.equal(MIN_HOLD_MS, 1200);
  assert.equal(holdFor({ changedAt: 1000, now: 1000 }), 1200, 'a step the moment the line changed waits the full hold');
  assert.equal(holdFor({ changedAt: 1000, now: 1900 }), 300);
  assert.equal(holdFor({ changedAt: 1000, now: 2200 }), 0, 'exactly 1.2 s after: now');
  assert.equal(holdFor({ changedAt: 1000, now: 5000 }), 0);
  // Two steps land while the first line is still held: both are still to be shown, in order.
  assert.deepEqual(pendingSteps({ steps: ['Reading Cells', 'Drawing a diagram'], shown: [] }), ['Reading Cells', 'Drawing a diagram']);
  assert.deepEqual(pendingSteps({ steps: ['Reading Cells', 'Drawing a diagram'], shown: ['Reading Cells'] }), ['Drawing a diagram']);
  assert.deepEqual(pendingSteps({ steps: ['Reading Cells'], shown: ['Reading Cells', 'Drawing a diagram'] }), [], 'a shorter list than was shown: nothing pending');
  assert.deepEqual(pendingSteps({ steps: ['', 'Reading Cells'], shown: [] }), ['Reading Cells']);
  assert.deepEqual(pendingSteps({ steps: ['Drawing a diagram', 'Reading Cells', 'Drawing a diagram'], shown: ['Drawing a diagram'] }), ['Reading Cells', 'Drawing a diagram'], 'a text shown once is matched once');
});

// Review fix 3: the server takes a step back (retract_step: a diagram that was never drawn), so its list can shrink.
test('a step noted after a retracted diagram is shown, and a retracted step on screen gives way at the next change', () => {
  // On screen: "Drawing a diagram". The server takes it back, then notes the next step: same length, different text.
  const shown = ['Drawing a diagram'];
  assert.deepEqual(pendingSteps({ steps: [], shown }), [], 'taken back: nothing new to show');
  assert.deepEqual(pendingSteps({ steps: ['Reading Cells'], shown }), ['Reading Cells'], 'the step after it is still shown');
  assert.deepEqual(pendingSteps({ steps: ['Reading Krebs.pdf', 'Reading Cells'], shown: ['Reading Krebs.pdf', 'Drawing a diagram'] }), ['Reading Cells']);
  // With no newer step, the retracted one is replaced at the next change: by the question's lines, the newest true step, or the fallback.
  assert.equal(nextLine({ current: 'Drawing a diagram', steps: [], lines: LINES }), LINES[0]);
  assert.equal(nextLine({ current: 'Drawing a diagram', steps: ['Reading Krebs.pdf'], lines: [] }), 'Reading Krebs.pdf');
  assert.equal(nextLine({ current: 'Drawing a diagram', steps: [], lines: [] }), FALLBACK_LINE);
  assert.equal(nextLine({ current: FALLBACK_LINE, steps: [], lines: [] }), FALLBACK_LINE, 'the fallback itself stays');
  // The component waits on the steps' text, not their count, and remembers every step text it has shown.
  const source = read('components/TutorThinking.js');
  assert.match(source, /const stepKey = \(Array\.isArray\(steps\) \? steps : \[\]\)\.join\('\\n'\);/);
  assert.match(source, /\}, \[stepKey\]\);/);
  assert.ok(!/consumed/.test(source), 'no position count that assumes the list only grows');
});

test('TutorThinking holds each step for MIN_HOLD_MS and shows the waiting ones in order, with or without motion', () => {
  const source = read('components/TutorThinking.js');
  assert.match(source, /holdFor\(\{ changedAt: changedAt\.current, now: performance\.now\(\) \}\)/);
  assert.match(source, /pendingSteps\(\{ steps: latest\.current\.steps, shown: shownSteps\.current \}\)/);
  assert.match(source, /shownSteps\.current\.push\(next\);\s*show\(next\);\s*tick\(\);/, 'each waiting step is shown in turn');
  assert.ok(!/matchMedia|prefers-reduced-motion/.test(source.split('<style')[0]), 'the hold does not depend on motion settings: under reduced motion the swap is instant and steps still queue');
});

// The two lines of a swap are never both near half opacity: evaluate the real keyframes and timing from the files.
const bezier = (x1, y1, x2, y2) => t => {
  let lo = 0; let hi = 1;
  for (let i = 0; i < 50; i += 1) { const s = (lo + hi) / 2; const x = 3 * (1 - s) ** 2 * s * x1 + 3 * (1 - s) * s * s * x2 + s ** 3; if (x < t) lo = s; else hi = s; }
  const s = (lo + hi) / 2;
  return 3 * (1 - s) ** 2 * s * y1 + 3 * (1 - s) * s * s * y2 + s ** 3;
};
const timing = name => bezier(...css.match(new RegExp(`--${name}:\\s*cubic-bezier\\(([^)]+)\\)`))[1].split(',').map(Number));
const ms = name => Number(css.match(new RegExp(`--${name}:\\s*(\\d+)ms`))[1]);

test('during a line change the outgoing and incoming text are never both near half opacity', () => {
  const component = read('components/TutorThinking.js');
  assert.match(component, /\.tutor-line\.is-out \{ animation: tutor-line-out var\(--dur-swap\) var\(--ease-exit\)/, 'the old line leaves in --dur-swap');
  assert.match(component, /\.tutor-line\.is-in \{ animation: tutor-line-in var\(--dur-enter\) var\(--ease\) var\(--dur-swap\) both/, 'the new one starts when it has gone');
  const leave = ms('dur-swap');
  const delay = ms('dur-swap');
  const arrive = ms('dur-enter');
  assert.ok(leave <= 120, 'the outgoing line fades in about 120 ms');
  const easeIn = timing('ease');
  const easeOut = timing('ease-exit');
  let worst = 0;
  for (let t = 0; t <= leave + delay + arrive; t += 1) {
    const out = 1 - easeOut(Math.min(1, t / leave));
    const incoming = t < delay ? 0 : easeIn(Math.min(1, (t - delay) / arrive));
    worst = Math.max(worst, Math.min(out, incoming));
  }
  assert.ok(worst < 0.3, `at its worst the dimmer of the two is at ${worst.toFixed(2)}`);
});

test('a failed step poll backs off, is never logged, and a good one goes back to the normal pace', async () => {
  assert.equal(nextPollDelay({ failures: 0 }), STEP_POLL_MS);
  assert.equal(nextPollDelay({ failures: 1 }), 2 * STEP_POLL_MS);
  assert.equal(nextPollDelay({ failures: 2 }), 4 * STEP_POLL_MS);
  assert.equal(nextPollDelay({ failures: 30 }), STEP_POLL_MAX_MS, 'capped');
  assert.equal(nextPollDelay({ failures: 3, everyMs: 20 }), 160);

  // Polls at about 14, then waits grow 40, 80 ms after failures; a success resets to 20 ms.
  const at = [];
  const started = Date.now();
  const outcomes = [null, { detail: 'Too many requests. Wait a moment and try again.' }, { steps: ['Reading Cells'] }, { steps: ['Reading Cells'] }];
  const options = [];
  const cancel = pollSteps({
    call: async (path, init) => { at.push(Date.now() - started); options.push(init); return outcomes[Math.min(at.length - 1, outcomes.length - 1)]; },
    sessionId: 's', onSteps: () => {}, everyMs: 20,
  });
  await wait(260);
  cancel();
  const gaps = at.slice(1).map((time, i) => time - at[i]);
  assert.ok(gaps[0] >= 38, `after one failure the wait doubles (${gaps[0]} ms)`);
  assert.ok(gaps[1] >= 78, `after two it doubles again (${gaps[1]} ms)`);
  assert.ok(gaps[2] < 70, `after a good poll it is back to the normal pace (${gaps[2]} ms)`);
  assert.ok(options.every(init => init.quiet === true && init.quietLimit === true), 'every poll asks to stay quiet');
});

test('a 429 on the poll or the status call is silent: nothing is shown and nothing is thrown', async () => {
  const got = [];
  requestStatusLines({ call: async () => ({ detail: 'Too many requests. Wait a moment and try again.' }), question: 'q', onLines: lines => got.push(lines) });
  const cancel = pollSteps({ call: async () => ({ detail: 'Too many requests. Wait a moment and try again.' }), sessionId: 's', onSteps: steps => got.push(steps), everyMs: 10 });
  await wait(80);
  cancel();
  assert.deepEqual(got, []);
});

test('apiFetch with quiet does not log a failed request; without it, it still does', async () => {
  const logged = [];
  const realError = console.error;
  const realWindow = globalThis.window;
  const realStorage = globalThis.localStorage;
  const realFetch = globalThis.fetch;
  console.error = (...args) => logged.push(args);
  globalThis.window = { dispatchEvent() {}, location: {} };
  globalThis.localStorage = { getItem: key => (key === 'authToken' ? 'token' : null), setItem() {}, removeItem() {} };
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    const { apiFetch } = await import('../lib/api.js');
    assert.equal(await apiFetch('/tutor/steps?session_id=s', { quiet: true }), null);
    assert.deepEqual(logged, [], 'quiet: nothing logged');
    assert.equal(await apiFetch('/something-else'), null);
    assert.equal(logged.length, 1, 'not quiet: logged as before');
  } finally {
    console.error = realError;
    globalThis.window = realWindow;
    globalThis.localStorage = realStorage;
    globalThis.fetch = realFetch;
    if (realWindow === undefined) delete globalThis.window;
    if (realStorage === undefined) delete globalThis.localStorage;
  }
});

test('a build\'s confirm line is shown whole on any width, its size copy too, so "Starting now." is never cut off (review F6b-2)', () => {
  assert.equal(isConfirmLine('Making practice problems from Cardiac notes, focused on heart failure, digoxin and diuretics. Starting now.'), true);
  assert.equal(isConfirmLine('Making a Learn set from Romantic poets lecture. Starting now.'), true);
  assert.equal(isConfirmLine('Making practice problems from Week 7 notes, focused on heart failure, digoxin, beta… Starting now.'), true, 'a cut focus');
  assert.equal(isConfirmLine('Reading Class notes'), false);
  assert.equal(isConfirmLine('Making sense of the Krebs cycle'), false, 'a question\'s line is still kept to two lines');
  const source = read('components/TutorThinking.js');
  assert.match(source, /\.tutor-line-stack > span\.is-whole \{ display: block; -webkit-line-clamp: none; \}/);
  for (const kind of ['tutor-line-size', 'tutor-line is-out', 'tutor-line ${view.n']) {
    assert.ok(source.includes(`className={\`${kind}`) && source.split(`className={\`${kind}`)[1].split('}>')[0].includes('whole('), kind);
  }
  // The backend's step store keeps the whole line (routers/chat.confirm_line: 178 characters at most).
  assert.match(readFileSync(new URL('../../backend/services/tutor_status.py', import.meta.url), 'utf8'), /MAX_STEP_CHARS = 180/);
});
