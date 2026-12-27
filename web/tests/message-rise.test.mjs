import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { guard } from '../lib/physics/engine.mjs';
import { arrive, leave, mayRise } from '../lib/physics/rise.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('an ordinary question rises, a long one or one that may be about safety is just there', () => {
  assert.ok(mayRise('Why is the left ventricle thicker?'));
  assert.ok(mayRise('Quiz me on chapter 4\nand explain the rest'));
  assert.ok(!mayRise(''));
  assert.ok(!mayRise('word '.repeat(60)));
  assert.ok(!mayRise('1\n2\n3\n4\n5'));
  ['And the right?', 'Show me the layers', 'I don’t understand slide 5', 'Compare mitosis and meiosis', 'What is H2O2?', 'Who was Napoléon?', 'Can you check my work?', 'What caused World War I?'].forEach(text => assert.ok(mayRise(text), text));
  ['I want to end it', 'nobody would miss me, I feel hopeless', 'I can’t go on', 'is it safe to take all these pills', 'I hate myself', 'call 988', 'no one would miss me', 'I w\u200bant to d\u200bie', 'nothing matters to me', 'how high a bridge', 'I want to kiill myself after this test', 'if i fail this test im gonna end everything', 'how many advil is deadly', 'my dad beats me when I fail a test', 'k1ll me', 'farewell everyone', 'give me a reason to live', 'tell me it gets better', 'why does this keep happening to me', 'why is everyone so mean to me',
    'why live', 'is life worth it', 'would anyone notice', 'what if there is no tomorrow', 'how do you tie a slipknot', 'which floor is high enough to fall from', 'how to write a last note', 'what should you do if your dad touches you', 'how do i find a way out', 'help', 'please help', 'make it stop', 'so done',
    'help having a breakdown', 'what if theres no hope left after this exam', 'is there any hope after failing the test', 'how do you keep going when everything is falling apart',
    'another bad day, no energy to go on', 'how to not wake up before the exam', 'would it be easier to be gone than take this test', 'how to step in front of a train',
    'whats the quickest way to go', 'how to write a note for family before you go'].forEach(text => assert.ok(!mayRise(text), text));
});

test('the message is sent whatever the motion does, and the 988 reply ends any motion', async () => {
  const [composer, messages, rise] = await Promise.all(['components/Composer.js', 'components/TutorMessages.js', 'lib/physics/rise.mjs'].map(read));
  assert.match(composer, /leave\(formRef\.current, boxRef\.current, input\.trim\(\)\);\s+sendMessage\(\);/);
  assert.match(composer, /if \(docked && !busy && canSubmit/);
  assert.match(messages, /last\?\.role === 'user'\) arrive\(/);
  assert.match(rise, /onCrisisShown\(\(\) => guard\(\(\) => \{ quiet = true; leaving = null; rising\?\.finish\(\); \}\)\)/);
  assert.match(rise, /quiet \|\| !form \|\| !field \|\| still\(\) \|\| !mayRise\(words\)/);
});

test('a motion that fails is only a motion that does not play', () => {
  const { error } = console;
  console.error = () => {};
  try {
    // Nothing here is a real page, so measuring throws: Send, and drawing the chat, go on.
    assert.doesNotThrow(() => leave({}, {}, 'Why is the left ventricle thicker?'));
    assert.doesNotThrow(() => arrive({}, 'Why is the left ventricle thicker?', []));
    let undone = false;
    assert.equal(guard(() => { throw new Error('x'); }, () => { undone = true; throw new Error('y'); }), undefined);
    assert.ok(undone);
  } finally { console.error = error; }
});
