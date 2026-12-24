import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SHOWN_CLAIMS, inlineParts, isCrisisReply, parseTutorAnswer, readableMath, scopeLabel, sourceChip, uncheckedLine } from '../lib/tutorFormat.mjs';

test('LaTeX math becomes symbols a student can read', () => {
  assert.equal(readableMath('\\(x^2 \\times 3 \\leq \\frac{a}{b}\\)'), 'x² × 3 ≤ (a)/(b)');
  assert.equal(readableMath('7 \\equiv 1 \\pmod{3}'), '7 ≡ 1 (mod 3)');
});

test('bold is split into parts and never parsed as HTML', () => {
  assert.deepEqual(inlineParts('**Key term** and <b>x</b>'), [
    { text: 'Key term', bold: true, italic: false },
    { text: ' and <b>x</b>', bold: false, italic: false },
  ]);
});

test('answers become paragraphs, bullets, numbered steps with work, and notes', () => {
  const blocks = parseTutorAnswer([
    'The inverse of 5 mod 26 is **21**.',
    '',
    '1. **Use the extended Euclidean algorithm**',
    '26 = 5 × 5 + 1',
    '> Divide and keep the remainder.',
    '2. **Check the answer**',
    '- 5 × 21 = 105',
    '',
    'Want to try 7 mod 26?',
  ].join('\n'));
  assert.deepEqual(blocks.map(block => block.type), ['paragraph', 'step', 'step', 'paragraph']);
  assert.deepEqual(blocks[1].children, [{ type: 'work', text: '26 = 5 × 5 + 1' }, { type: 'note', text: 'Divide and keep the remainder.' }]);
  assert.deepEqual(blocks[2].children, [{ type: 'bullet', text: '5 × 21 = 105' }]);
});

test('the unchecked line shows only when the check found claims, and names them', () => {
  assert.equal(uncheckedLine([]), null);
  assert.equal(uncheckedLine(undefined), null);
  assert.equal(uncheckedLine(['', '  ', 7, null]), null);
  const one = uncheckedLine(['Ra']);
  assert.deepEqual(one.claims, ['Ra']);
  assert.equal(one.offer, undefined, 'no "pick a guide" offer under the line');
  const many = uncheckedLine(['Rembrandt', '1642', '“The Night Watch”']);
  assert.deepEqual(many.claims, ['Rembrandt', '1642', '“The Night Watch”']);
  assert.ok(!JSON.stringify(many).match(/pick a guide/i));
  assert.equal(uncheckedLine(Array.from({ length: 20 }, (_, n) => `claim ${n}`)).claims.length, MAX_SHOWN_CLAIMS);
});

test('italics (TU2 final round): *x* and _x_ render as emphasis, and bold, lists, a lone asterisk, multiplication, snake_case and math stay as they were', () => {
  const parts = text => inlineParts(text).map(part => [part.text, part.bold, part.italic]);
  assert.deepEqual(parts('*Pierrot lunaire* by Schoenberg'), [['Pierrot lunaire', false, true], [' by Schoenberg', false, false]]);
  assert.deepEqual(parts('_Psalm 24_ is a setting'), [['Psalm 24', false, true], [' is a setting', false, false]]);
  assert.deepEqual(parts('**Step 1** then *why*'), [['Step 1', true, false], [' then ', false, false], ['why', false, true]]);
  assert.deepEqual(parts('***both***'), [['both', true, true]]);
  for (const kept of ['2 * 3 * 4', 'a*b*c', 'x = a * b', '* a lone asterisk', 'snake_case_word', 'my_var_name = 3', '5 * x^2 * y', 'n_items']) {
    assert.deepEqual(parts(kept), [[kept, false, false]], kept);
  }
  // A list item keeps its marker for the block parser; its italic word is emphasis.
  assert.deepEqual(parseTutorAnswer('- the *allegro* movement').map(block => block.type), ['bullet']);
  assert.deepEqual(parts('the *allegro* movement').map(([text, , italic]) => [text, italic]), [['the ', false], ['allegro', true], [' movement', false]]);
});

test('the general-knowledge label follows the claims check (TU2 round 15)', () => {
  const general = { type: 'general', title: 'General knowledge, not your study material' };
  // The check ran and found a factual claim: the label shows.
  assert.equal(sourceChip({ source: general, unchecked: ['1642'] }), 'general', 'a factual claim found');
  assert.equal(sourceChip({ source: general, unchecked: ['', '1642'] }), 'general');
  // The check ran and found no claims (a greeting, a mood reply, small talk): the label is hidden.
  assert.equal(sourceChip({ source: general, unchecked: [] }), null, 'no claims');
  assert.equal(sourceChip({ source: general, unchecked: ['', ' '] }), null, 'no claims, only blanks');
  // The check did not run or failed (no result on the message): the label stays, the safe default.
  assert.equal(sourceChip({ source: general }), 'general', 'never ran');
  assert.equal(sourceChip({ source: general, unchecked: undefined }), 'general', 'failed: no result kept');
  assert.equal(sourceChip({ source: general, unchecked: null }), 'general', 'failed: a null result');
  // While the check is in flight the label is held back, so it never appears and vanishes.
  assert.equal(sourceChip({ source: general, checking: true }), null, 'checking');
  assert.equal(sourceChip({ source: general, checking: true, unchecked: ['1642'] }), null, 'checking');
  assert.equal(sourceChip({ source: { type: 'guide', title: 'Cardiac Pharmacology' } }), 'material');
  assert.equal(sourceChip({ source: { type: 'guide', title: 'Cardiac Pharmacology' }, checking: true }), 'material');
  assert.equal(sourceChip({ text: 'Hey!' }), null, 'small talk carries no source');
  assert.equal(sourceChip({ source: null }), null);
  assert.equal(sourceChip(null), null);
});

// FB2-5: safe markdown. Each element, each non-markdown case, the Psalm 24 reply, and hostile input.
const flat = text => inlineParts(text).map(part => {
  const out = [part.text];
  if (part.bold) out.push('b');
  if (part.italic) out.push('i');
  if (part.code) out.push('code');
  if (part.href) out.push(part.href);
  if (part.host) out.push(`(${part.host})`);
  return out.join('|');
});

test('bold, italics and bold with italics inside', () => {
  assert.deepEqual(flat('**Key** point'), ['Key|b', ' point']);
  assert.deepEqual(flat('*one* and _two_'), ['one|i', ' and ', 'two|i']);
  assert.deepEqual(flat('**the *Allegro* movement**'), ['the |b', 'Allegro|b|i', ' movement|b']);
  assert.deepEqual(flat('***both***'), ['both|b|i']);
});

test('inline code is shown exactly, never parsed or turned into math', () => {
  assert.deepEqual(flat('call `my_func(*args)` now'), ['call ', 'my_func(*args)|code', ' now']);
  assert.deepEqual(flat('`**not bold**`'), ['**not bold**|code']);
  const [block] = parseTutorAnswer('cost is `$x \\times y$` here, and \\times outside');
  assert.equal(block.text, 'cost is `$x \\times y$` here, and × outside');
});

test('links: http, https and mailto only, with the host when the label names another', () => {
  const [link, rest] = inlineParts('[Wikipedia](https://en.wikipedia.org/wiki/Psalm_24) more');
  assert.deepEqual(link, { text: 'Wikipedia', bold: false, italic: false, href: 'https://en.wikipedia.org/wiki/Psalm_24', host: 'en.wikipedia.org' });
  assert.equal(rest.text, ' more');
  assert.equal(inlineParts('[example.com](https://www.example.com/a)')[0].host, undefined, 'the label is the host');
  assert.equal(inlineParts('[paypal.com](https://evil.example/login)')[0].host, 'evil.example', 'a label naming another host');
  assert.deepEqual(flat('[mail me](mailto:prof@school.edu)'), ['mail me|mailto:prof@school.edu|(prof@school.edu)']);
  assert.deepEqual(flat('[a](http://x.org)'), ['a|http://x.org/|(x.org)']);
  // A query or a second address rides into the draft, so the note is the whole target, even when the label is the address
  // (review 10, B-L1).
  assert.deepEqual(flat('[a@b.edu](mailto:a@b.edu?bcc=evil@x.com)'), ['a@b.edu|mailto:a@b.edu?bcc=evil@x.com|(a@b.edu?bcc=evil@x.com)']);
  assert.equal(inlineParts('[a@b.edu](mailto:a@b.edu?bcc=evil@x.com&subject=hi)')[0].host, 'a@b.edu?bcc=evil@x.com&subject=hi');
  for (const target of ['a@b.edu?cc=c@d.org', 'a@b.edu?subject=Hello', 'a@b.edu?body=hi', 'a@b.edu,evil@x.com', 'a@b.edu%2Cevil@x.com',
    'a@b.edu;evil@x.com', 'a@b.edu?BCC=evil@x.com']) {
    const part = inlineParts(`[a@b.edu](mailto:${target})`)[0];
    assert.ok(part.host && part.host !== 'a@b.edu' && /evil|c@d|Hello|hi/.test(part.host), `${target} -> ${part.host}`);
  }
  assert.equal(inlineParts('[a@b.edu](mailto:a@b.edu)')[0].host, undefined, 'one plain address named by its label: no note');
  for (const kept of ['[click](javascript:alert(1))', '[click](javascript:alert)', '[x](data:text/html,hi)', '[x](/relative/path)',
    '[x](ftp://files.example)', '[x](vbscript:msgbox)', '[x]( https://spaced.example )']) {
    assert.deepEqual(flat(kept), [kept], kept);
  }
});

test('no images and no raw HTML: both stay as typed', () => {
  assert.deepEqual(flat('![cat](https://example.com/cat.png)'), ['![cat](https://example.com/cat.png)']);
  for (const html of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<b>x</b>']) {
    assert.deepEqual(flat(html), [html], html);
    assert.deepEqual(parseTutorAnswer(html), [{ type: 'paragraph', text: html }]);
  }
});

test('not markdown: multiplication, snake_case, a lone asterisk, and unclosed markers stay as typed', () => {
  for (const kept of ['2*3*4', '2 * 3 * 4', 'snake_case_word', 'a lone * here', '**unclosed bold', '*unclosed', '_unclosed',
    'a `lone backtick', '[unclosed](https://x.org', '[label without url]', '```']) {
    assert.deepEqual(flat(kept), [kept], kept);
  }
  assert.deepEqual(parseTutorAnswer('```js\nno closing fence'), [{ type: 'paragraph', text: '```js' }, { type: 'paragraph', text: 'no closing fence' }]);
});

test('ordered and unordered lists, nested one level', () => {
  const blocks = parseTutorAnswer(['- Fruit', '  - apple', '  - pear', '- Veg', '  1. carrot', '  2. leek', '', '1. **Start**',
    '   - read the prompt', '   1. underline the verbs', '2. Finish'].join('\n'));
  assert.deepEqual(blocks.slice(0, 6), [
    { type: 'bullet', text: 'Fruit' }, { type: 'bullet', text: 'apple', depth: 1 }, { type: 'bullet', text: 'pear', depth: 1 },
    { type: 'bullet', text: 'Veg' }, { type: 'numbered', number: '1', text: 'carrot', depth: 1 },
    { type: 'numbered', number: '2', text: 'leek', depth: 1 }]);
  assert.deepEqual(blocks[6], { type: 'step', number: '1', title: '**Start**', children: [
    { type: 'bullet', text: 'read the prompt', depth: 1 }, { type: 'numbered', number: '1', text: 'underline the verbs', depth: 1 }] });
  assert.equal(blocks[7].type, 'step');
});

test('fenced code blocks keep their text exactly, math and markers included', () => {
  const code = 'def f(n):\n    return n * 2  # **not bold** \\times';
  assert.deepEqual(parseTutorAnswer(`Here:\n\`\`\`python\n${code}\n\`\`\`\nDone.`), [
    { type: 'paragraph', text: 'Here:' }, { type: 'code', lang: 'python', text: code }, { type: 'paragraph', text: 'Done.' }]);
});

test('the Psalm 24 reply renders as it reads', () => {
  const reply = 'Right: **Psalm 24** opens with *"The earth is the Lord\'s, and the fulness thereof."*\n\n'
    + 'It has three parts:\n1. The earth is the Lord\'s (verses 1-2)\n2. Who may ascend (verses 3-6)\n3. The King of glory enters (verses 7-10)\n\n'
    + 'Next: which psalm begins _"The Lord is my shepherd"_?';
  const blocks = parseTutorAnswer(reply);
  assert.deepEqual(blocks.map(block => block.type), ['paragraph', 'paragraph', 'step', 'step', 'step', 'paragraph']);
  assert.deepEqual(flat(blocks[0].text), ['Right: ', 'Psalm 24|b', ' opens with ', '"The earth is the Lord\'s, and the fulness thereof."|i']);
  assert.deepEqual(flat(blocks[5].text), ['Next: which psalm begins ', '"The Lord is my shepherd"|i', '?']);
});

test('hostile input: markers nested 5,000 deep render as text without slowing down', () => {
  const inputs = [
    '*'.repeat(5000) + 'x' + '*'.repeat(5000), '**'.repeat(5000) + 'x', '_'.repeat(10000), '`'.repeat(10000),
    '['.repeat(5000) + 'x' + ']'.repeat(5000) + '(https://x.org)', '**a *'.repeat(5000), '(*a '.repeat(5000),
    '- '.repeat(5000) + 'x', '```\n'.repeat(5000), '> '.repeat(5000) + 'x', '[a](' + 'h'.repeat(5000),
  ];
  for (const input of inputs) {
    const started = performance.now();
    const blocks = parseTutorAnswer(input);
    blocks.forEach(block => inlineParts(block.text ?? block.title ?? ''));
    const took = performance.now() - started;
    assert.ok(took < 250, `${input.slice(0, 20)}... took ${took.toFixed(0)} ms`);
  }
  // Four times the input costs about four times the time, never the square (16 times). Each size keeps its fastest of ten
  // runs, taken in turns: a busy CI machine only adds time, and one slow run used to fail this check (main, b4615faf).
  const time = size => {
    const text = '**a *'.repeat(size);
    const started = performance.now();
    inlineParts(text);
    return performance.now() - started;
  };
  time(2000);
  let small = Infinity;
  let large = Infinity;
  for (let n = 0; n < 10; n += 1) {
    small = Math.min(small, time(4000));
    large = Math.min(large, time(16000));
  }
  assert.ok(large / small < 8, `16,000 vs 4,000: ${(large / small).toFixed(2)}x`);
});

test('a crisis reply shows no "Based on" label, saved or reloaded, and any other reply keeps its label', () => {
  const source = { type: 'study_guide', id: 'g1', title: 'Music Appreciation Final \u2014 120 Key Flashcards' };
  // As saved in the chat (backend complete_tutor_turn marks it) and read again when the chat is reopened.
  assert.equal(isCrisisReply({ role: 'ai', text: 'I\u2019m really glad you told me.', crisis: true }), true);
  assert.equal(scopeLabel({ role: 'ai', text: 'x', crisis: true }), null);
  // Even if a source were stored with it, the label is not shown.
  assert.equal(scopeLabel({ role: 'ai', text: 'x', crisis: true, source }), null);
  assert.equal(scopeLabel({ role: 'ai', text: 'x', crisis: true, source: { type: 'general', title: 'General' } }), null);
  // Other replies are as before.
  assert.deepEqual(scopeLabel({ role: 'ai', text: 'x', source }), source);
  assert.equal(scopeLabel({ role: 'ai', text: 'x' }), null);
  assert.equal(isCrisisReply({ role: 'ai', text: 'x', source }), false);
  for (const nothing of [null, undefined, {}, { crisis: 'yes' }, { crisis: 1 }]) assert.equal(isCrisisReply(nothing), false);
  assert.equal(scopeLabel(null), null);
  // The general-knowledge chip follows the same rule (TU2 round 15 merged with the crisis rule): none on a crisis reply.
  assert.equal(sourceChip({ role: 'ai', text: 'x', crisis: true, source }), null);
  assert.equal(sourceChip({ role: 'ai', text: 'x', crisis: true, source: { type: 'general', title: 'General' } }), null);
  assert.equal(sourceChip({ role: 'ai', text: 'x', source }), 'material');
});

test('a quote inside a list item shows as a note without the ">"; a ">" in the content stays', () => {
  const text = (blocks) => blocks.map(b => `${b.type}:${b.text ?? b.title}`);
  assert.deepEqual(text(parseTutorAnswer('- > RuBisCO attaches CO₂\n* > star\n  - > nested\n• > dot')),
    ['note:RuBisCO attaches CO₂', 'note:star', 'note:nested', 'note:dot']);
  assert.deepEqual(parseTutorAnswer('1. > Quoted title\n- > under a step'),
    [{ type: 'step', number: '1', title: 'Quoted title', children: [{ type: 'note', text: 'under a step' }] }]);
  assert.deepEqual(text(parseTutorAnswer('- x > 5\n- a -> b\n- -> start\n- >5\n- a > b > c')),
    ['bullet:x > 5', 'bullet:a -> b', 'bullet:-> start', 'bullet:>5', 'bullet:a > b > c']);
  assert.deepEqual(text(parseTutorAnswer('> top quote\nplain')), ['note:top quote', 'paragraph:plain']);
  assert.deepEqual(text(parseTutorAnswer('- > <img src=x onerror=alert(1)>')), ['note:<img src=x onerror=alert(1)>']);
});

test('headings, rules and checklists (FB2-11)', () => {
  assert.deepEqual(parseTutorAnswer('# Causes\n### Trade ##\n- [ ] Read *ch. 2*\n- [x] Outline\n---\n* * *\nDone'), [
    { type: 'heading', level: 1, text: 'Causes' },
    { type: 'heading', level: 2, text: 'Trade' },
    { type: 'bullet', text: 'Read *ch. 2*', done: false },
    { type: 'bullet', text: 'Outline', done: true },
    { type: 'rule' }, { type: 'rule' },
    { type: 'paragraph', text: 'Done' },
  ]);
  // Not headings, rules or checklists: a tag, C#, a blank to fill in, a citation.
  assert.deepEqual(parseTutorAnswer('#1 reason\nC# is typed\n_____\n- [1] Smith').map(block => [block.type, block.text]), [
    ['paragraph', '#1 reason'], ['paragraph', 'C# is typed'], ['paragraph', '_____'], ['bullet', '[1] Smith'],
  ]);
  // A heading closes the step above it, so what follows is not that step's work.
  assert.deepEqual(parseTutorAnswer('1. First\n## Next\ntext').map(block => block.type), ['step', 'heading', 'paragraph']);
});

test('tables: header, alignment, short and long rows, escaped and code pipes (FB2-11)', () => {
  const [table, after] = parseTutorAnswer('| Term | Count | Note |\n|:---|---:|:-:|\n| **Lied** | 2 |\n| a \\| b | `x|y` | \\(x^2\\) | extra |\n\nAfter');
  assert.deepEqual(table, {
    type: 'table', align: ['left', 'right', 'center'], header: ['Term', 'Count', 'Note'],
    rows: [['**Lied**', '2', ''], ['a | b', '`x|y`', 'x² | extra']],
  });
  assert.deepEqual(after, { type: 'paragraph', text: 'After' });
  assert.equal(parseTutorAnswer('Plan | Cost\n--- | ---\nA | 3')[0].type, 'table'); // outer pipes are optional
  assert.equal(parseTutorAnswer('1. Compare\n| a | b |\n|---|---|\n| 1 | 2 |')[0].children[0].type, 'table');
  assert.deepEqual(parseTutorAnswer('| a | b |\n|---|---|\n| 1 | 2 |\nThe value |x| is 3.').map(block => block.type), ['table', 'paragraph']);
  // Not a table: no row of dashes, or one with another number of cells.
  assert.deepEqual(parseTutorAnswer('P(A | B)\n|x| = 3').map(block => block.type), ['paragraph', 'paragraph']);
  assert.ok(parseTutorAnswer('| a | b |\n|---|\n| 1 | 2 |').every(block => block.type !== 'table'));
  assert.equal(parseTutorAnswer('```\n| a |\n|---|\n```')[0].type, 'code');
});

test('strikethrough and lists three levels deep (FB2-11)', () => {
  assert.deepEqual(inlineParts('~~old~~ **~~both~~** ~5 a~~b'), [
    { text: 'old', bold: false, italic: false, strike: true }, { text: ' ', bold: false, italic: false },
    { text: 'both', bold: true, italic: false, strike: true }, { text: ' ~5 a~~b', bold: false, italic: false },
  ]);
  const depths = text => parseTutorAnswer(text).map(block => block.depth || 0);
  assert.deepEqual(depths('- a\n  - b\n    - c\n      - d\n        - e\n  - f\n- g'), [0, 1, 2, 3, 3, 1, 0]);
  assert.deepEqual(depths('- a\n    - b\n        1. c\n    - d'), [0, 1, 2, 1]);
});

test('hostile tables, rules and headings take time in line with their length (FB2-11)', () => {
  const start = Date.now();
  for (const text of ['|'.repeat(50000), '| a '.repeat(12000) + '\n' + '|---'.repeat(12000), '`|'.repeat(25000), '- '.repeat(25000) + 'x', '#'.repeat(50000), `## ${' #'.repeat(25000)}x`, '~~a'.repeat(15000), 'a|b\n'.repeat(12000)]) parseTutorAnswer(text).forEach(block => inlineParts(block.text));
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});
