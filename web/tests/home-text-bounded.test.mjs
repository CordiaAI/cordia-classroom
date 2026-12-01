// A calendar feed can send an event title close to the 2 MB feed limit. The Plan label on the chat
// home must format it in a blink, not hang the tab (security review of main, finding C).
import test from 'node:test';
import assert from 'node:assert/strict';
import { classShort, planLabel, planTitle, withoutTrailingBracket } from '../lib/homeText.mjs';

const MB2 = 2 * 1024 * 1024;
const hostile = {
  'open parentheses': '('.repeat(MB2),
  'open brackets': '['.repeat(MB2),
  'brackets then a close': '['.repeat(MB2) + ']',
  'mixed brackets and parentheses': '[('.repeat(MB2 / 2),
  'mixed, ending in a bracket': 'Quiz ' + '[('.repeat(MB2 / 2) + ']',
  'nested brackets': '['.repeat(MB2 / 2) + ']'.repeat(MB2 / 2),
  'close brackets': ']'.repeat(MB2),
  'spaces': 'Quiz' + ' '.repeat(MB2) + '[A05]',
  'spaces and hashes': ' #'.repeat(MB2 / 2),
  'letters then a mark': 'a'.repeat(MB2) + '!',
  'dashes and spaces': ' - '.repeat(MB2 / 3),
  'one long word': 'Discussion'.repeat(MB2 / 10),
};

const took = fn => {
  const start = performance.now();
  const result = fn();
  return { ms: performance.now() - start, result };
};

test('a 2 MB malformed event title is formatted in under 50 ms', () => {
  for (const [label, title] of Object.entries(hostile)) {
    assert.ok(title.length >= MB2 - 2, label);
    for (const [name, run] of [['planTitle', () => planTitle(title)], ['planLabel', () => planLabel({ title, course: 'NUR-210-01' })]]) {
      const { ms, result } = took(run);
      assert.ok(ms < 50, `${name}(${label}) took ${ms.toFixed(1)} ms`);
      assert.equal(typeof result, 'string', `${name}(${label})`);
    }
  }
});

test('a 2 MB malformed class name is read in under 50 ms', () => {
  for (const [label, course] of Object.entries(hostile)) {
    const { ms, result } = took(() => classShort(course));
    assert.ok(ms < 50, `classShort(${label}) took ${ms.toFixed(1)} ms`);
    assert.equal(typeof result, 'string', label);
  }
});

test('a hostile title still gives a label of the normal shape: short, with the class', () => {
  const label = planLabel({ title: '(' .repeat(MB2), course: 'EH-101-136' });
  assert.match(label, /^Plan EH 101's /);
  assert.ok(label.length < 80, label);
});

test('the trailing [bracket] still goes, and only a closed one at the end', () => {
  assert.equal(planTitle('NUR-210-01 Quiz 4 [A05]'), 'Quiz 4');
  assert.equal(planTitle('Quiz 4 [A05]  '), 'Quiz 4');
  assert.equal(planTitle('Lab [old] Report [A05]'), 'Lab [old] Report');
  assert.equal(planTitle('Quiz 2 [[A05]'), 'Quiz 2');
  assert.equal(planTitle('Exam [3] review'), 'Exam [3] review');
  assert.equal(planTitle('NUR-210-01 [A05]'), '');
});

test('the one-pass bracket strip matches the pattern it replaced on any short text', () => {
  const old = text => text.replace(/\s*\[[^\]]*\]\s*$/, '');
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const alphabet = ['a', 'B', ' ', '[', ']', '(', ')', '1', '\n'];
  for (let i = 0; i < 20000; i += 1) {
    let text = '';
    for (let n = Math.floor(next() * 14); n > 0; n -= 1) text += alphabet[Math.floor(next() * alphabet.length)];
    assert.equal(withoutTrailingBracket(text), old(text), JSON.stringify(text));
  }
});
