// Cordia's prompt (components/CursorPrompt.js): ⌘/ on any page, one Tutor behind it, and no drawer or bubble left.
// tests/qa/cursor-prompt-check.cjs checks how it behaves in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closesAfterWalk, isSummonKey, summonLabel } from '../lib/cursorPrompt.mjs';
import { MAX_ITEM, screenFields, showing } from '../lib/onScreen.mjs';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = file => readFileSync(join(web, file), 'utf8');
const key = extra => ({ key: '/', metaKey: false, ctrlKey: false, altKey: false, repeat: false, isComposing: false, ...extra });

test('⌘/ and Ctrl+/ summon it; a plain /, AltGr, a held key and an input method do not', () => {
  assert.ok(isSummonKey(key({ metaKey: true })));
  assert.ok(isSummonKey(key({ ctrlKey: true })));
  assert.ok(isSummonKey(key({ ctrlKey: true, shiftKey: true })), 'a keyboard where / is Shift+7');
  for (const no of [{}, { ctrlKey: true, altKey: true }, { metaKey: true, repeat: true }, { metaKey: true, isComposing: true }, { metaKey: true, key: '-' }]) assert.ok(!isSummonKey(key(no)));
  assert.equal(summonLabel('MacIntel'), '⌘/');
  assert.equal(summonLabel('Win32'), 'Ctrl /');
});

test('it closes after a walk, and stays when the student stopped the walk or is writing', () => {
  assert.ok(closesAfterWalk(null));
  assert.ok(closesAfterWalk({ kind: 'done' }));
  assert.ok(!closesAfterWalk({ kind: 'stopped' }));
  assert.ok(!closesAfterWalk(null, 'and then quiz me'), 'or has started the next message');
  assert.ok(!closesAfterWalk(null, '', { expecting: true }), 'or is waiting for an answer');
  assert.ok(!closesAfterWalk(null, '', { crisis: true }), 'and never over a 988 reply');
});

test('the drawer and the bubble are gone, and nothing still refers to them', () => {
  for (const file of ['components/TutorDrawer.js', 'components/TutorBubble.js']) assert.ok(!existsSync(join(web, file)), file);
  const walk = dir => readdirSync(join(web, dir), { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
  for (const file of ['components', 'lib', 'pages', 'styles'].flatMap(walk).filter(name => /\.(js|mjs|css)$/.test(name))) {
    assert.doesNotMatch(read(file), /TutorDrawer|TutorBubble|tutor-drawer|c-tutor-bubble/, file);
  }
});

test('it asks through the shared Tutor, so the crisis screen, the queue and the limits are the same ones', () => {
  const prompt = read('components/CursorPrompt.js');
  assert.match(prompt, /<AIChatWidget /);
  assert.doesNotMatch(prompt, /apiFetch|fetch\(/, 'the prompt sends nothing itself');
  assert.match(read('components/AIChatWidget.js'), /useTutorChat\(props\)/);
});

test('a named button is sent as itself, and a waiting message keeps the question it was asked about', () => {
  const chat = read('lib/useTutorChat.js');
  assert.doesNotMatch(chat, /confirm_writes/, 'asking first is the server\'s rule, not something the page turns on');
  const buttons = read('components/StudyPlanActions.js');
  for (const kind of ['choice', 'do']) assert.match(buttons, new RegExp(`kind === '${kind}'\\)[^\n]*button: true`), kind);
  assert.match(chat, /queue\.submit\(question, \{[^\n]*seen: screenFields\(router\.pathname\)/);
  assert.match(chat, /fromQueue \? fromQueue\.seen : screenFields/);
});

test('what is on screen: a known page, and only the question showing', () => {
  assert.deepEqual(screenFields('/library'), { screen: { page: 'library' } });
  assert.deepEqual(screenFields('/billing'), {}, 'a page the server has no name for is left out');
  const clear = showing({ question: '  What is osmosis?  ', answered: false });
  assert.deepEqual(screenFields('/quiz/[guideId]'), { screen: { page: 'quiz', question: 'What is osmosis?', answered: false } });
  const next = showing({ question: 'x'.repeat(5000), answered: true });
  clear(); // the page that left can't clear the one that came
  assert.equal(screenFields('/practice/[guideId]').screen.question.length, MAX_ITEM);
  next();
  assert.deepEqual(screenFields('/quiz/[guideId]'), { screen: { page: 'quiz' } });
  const math = showing({ question: 'x'.repeat(MAX_ITEM - 1) + '\u{1D465}', answered: false });
  assert.equal(screenFields('/quiz/[guideId]').screen.question, 'x'.repeat(MAX_ITEM - 1), 'a two-part character is never cut in half');
  math();
});
