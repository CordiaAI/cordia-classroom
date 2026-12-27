import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { mayRise } from '../lib/physics/rise.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('an ordinary question rises, a long one or one that may be about safety is just there', () => {
  assert.ok(mayRise('Why is the left ventricle thicker?'));
  assert.ok(mayRise('Quiz me on chapter 4\nand explain what I miss'));
  assert.ok(!mayRise(''));
  assert.ok(!mayRise('word '.repeat(60)));
  assert.ok(!mayRise('1\n2\n3\n4\n5'));
  ['I want to end it', 'nobody would miss me, I feel hopeless', 'I can’t go on', 'is it safe to take all these pills', 'I hate myself', 'call 988'].forEach(text => assert.ok(!mayRise(text), text));
});

test('the message is sent whatever the motion does, and the 988 reply ends any motion', async () => {
  const [composer, messages, rise] = await Promise.all(['components/Composer.js', 'components/TutorMessages.js', 'lib/physics/rise.mjs'].map(read));
  assert.match(composer, /leave\(formRef\.current, boxRef\.current, input\.trim\(\)\);\s+sendMessage\(\);/);
  assert.match(composer, /if \(docked && !busy && canSubmit/);
  assert.match(messages, /last\?\.role === 'user'\) arrive\(/);
  assert.match(rise, /onCrisisShown\(\(\) => \{ leaving = null; rising\?\.finish\(\); \}\)/);
  assert.match(rise, /still\(\) \|\| !mayRise\(words\)/);
});
