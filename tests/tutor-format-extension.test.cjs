// FB2-5: the extension side panel renders Tutor answers by the same rules as web/lib/tutorFormat.mjs, as elements and
// text nodes only. Loads extension/tutor-chat.js with a small fake DOM (no browser needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'extension', 'tutor-chat.js'), 'utf8');

class FakeNode {
  constructor(tag, text) {
    this.tagName = tag;
    this.children = [];
    this.text = text ?? '';
    this.className = '';
    this.attributes = {};
  }
  appendChild(node) { this.children.push(node); return node; }
  append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  set textContent(value) { this.children = []; this.text = String(value); }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  set innerHTML(_value) { throw new Error('innerHTML was used'); }
}

function load() {
  const document = {
    createElement: tag => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createTextNode: text => new FakeNode('#text', text),
  };
  const window = {};
  vm.runInNewContext(SOURCE, { window, document, URL, console });
  return window.CordiaTutorChat;
}

const CORPUS = [
  'Right: **Psalm 24** opens with *"The earth is the Lord\'s."*\n\n1. Verses 1-2\n2. Verses 3-6\n\nNext: _which psalm_?',
  '- Fruit\n  - apple\n  1. one\n- Veg\n\n1. **Start**\n   - read\n   2. sub\n> a note\nwork line',
  'Code:\n```python\ndef f(n):\n    return n * 2  # **x** \\times\n```\nand `inline_code(*a)` here',
  '[Wikipedia](https://en.wikipedia.org/wiki/Psalm_24), [paypal.com](https://evil.example/x), [me](mailto:a@b.edu), [x](javascript:alert(1))',
  '![cat](https://example.com/cat.png) <script>alert(1)</script> <img src=x onerror=alert(1)>',
  '[a@b.edu](mailto:a@b.edu?bcc=evil@x.com&subject=hi), [a@b.edu](mailto:a@b.edu,evil@x.com), [a@b.edu](mailto:a@b.edu)',
  '2*3*4, snake_case, a lone *, **unclosed, `lone, ```js\nno close',
  '\\(x^2 \\times 3\\) and `$keep \\times$`',
  '**the *Allegro* movement** and ***both***',
  '# Causes\n### Trade ##\n- [ ] Read\n- [x] ~~Outline~~\n---\n1. Step\n| a \\| b | `x|y` |\n|:--|--:|\n| **1** | \\(x^2\\) | 3 |\n\n- a\n  - b\n    - c\n      - d',
  '#1 reason, _____\nP(A | B)\n|x| = 3\n| a | b |\n|---|',
];

test('the extension parses every answer exactly as the web formatter does', async () => {
  const web = await import(path.join(ROOT, 'web', 'lib', 'tutorFormat.mjs'));
  const chat = load();
  const plain = value => JSON.parse(JSON.stringify(value));
  for (const text of CORPUS) {
    assert.deepEqual(plain(chat.parseAnswer(text)), plain(web.parseTutorAnswer(text)), text);
    for (const line of text.split('\n')) assert.deepEqual(plain(chat.inlineParts(line)), plain(web.inlineParts(line)), line);
  }
});

function find(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  node.children.forEach(child => find(child, predicate, found));
  return found;
}

test('the side panel builds links, code and lists as elements, never HTML', () => {
  const chat = load();
  const container = new FakeNode('div');
  chat.renderAnswer(container, CORPUS.join('\n\n'));
  const links = find(container, node => node.tagName === 'a');
  assert.deepEqual(links.map(link => [link.href, link.target, link.rel, link.textContent]), [
    ['https://en.wikipedia.org/wiki/Psalm_24', '_blank', 'noopener noreferrer', 'Wikipedia'],
    ['https://evil.example/x', '_blank', 'noopener noreferrer', 'paypal.com'],
    ['mailto:a@b.edu', '_blank', 'noopener noreferrer', 'me'],
    ['mailto:a@b.edu?bcc=evil@x.com&subject=hi', '_blank', 'noopener noreferrer', 'a@b.edu'],
    ['mailto:a@b.edu,evil@x.com', '_blank', 'noopener noreferrer', 'a@b.edu'],
    ['mailto:a@b.edu', '_blank', 'noopener noreferrer', 'a@b.edu'],
  ]);
  const hosts = find(container, node => node.className === 'tutor-link-host').map(node => node.textContent);
  assert.deepEqual(hosts, [' (en.wikipedia.org)', ' (evil.example)', ' (a@b.edu)',
    ' (a@b.edu?bcc=evil@x.com&subject=hi)', ' (a@b.edu,evil@x.com)']);
  // B-L1: a mailto with a query or a second address shows its whole target, even when the label is the first address.
  const mailto = new FakeNode('div');
  chat.renderAnswer(mailto, '[a@b.edu](mailto:a@b.edu?bcc=evil@x.com), [a@b.edu](mailto:a@b.edu,evil@x.com), [a@b.edu](mailto:a@b.edu)');
  assert.deepEqual(find(mailto, node => node.className === 'tutor-link-host').map(node => node.textContent),
    [' (a@b.edu?bcc=evil@x.com)', ' (a@b.edu,evil@x.com)']);
  assert.equal(find(container, node => ['img', 'script', 'iframe'].includes(node.tagName)).length, 0);
  const text = container.textContent;
  assert.ok(text.includes('<script>alert(1)</script>') && text.includes('<img src=x onerror=alert(1)>'), 'raw HTML shows as text');
  assert.ok(text.includes('[x](javascript:alert(1))'), 'a javascript: link stays as typed');
  assert.ok(text.includes('![cat](https://example.com/cat.png)'), 'an image stays as typed');
  const code = find(container, node => node.tagName === 'pre')[0];
  assert.equal(code.textContent, 'def f(n):\n    return n * 2  # **x** \\times');
  assert.equal(find(container, node => node.className === 'tutor-inline-code')[0].textContent, 'inline_code(*a)');
  assert.ok(find(container, node => node.className === 'tutor-bullet tutor-depth-1').length >= 2, 'nested bullets');
  assert.ok(find(container, node => node.className === 'tutor-numbered tutor-depth-1').length >= 2, 'nested numbers');
});

test('the side panel stays fast on markers nested 5,000 deep', () => {
  const chat = load();
  for (const input of ['*'.repeat(5000) + 'x' + '*'.repeat(5000), '**a *'.repeat(5000), '['.repeat(5000) + 'x' + ']'.repeat(5000)]) {
    const started = performance.now();
    chat.renderAnswer(new FakeNode('div'), input);
    assert.ok(performance.now() - started < 250, input.slice(0, 12));
  }
});

test('no Tutor renderer assigns innerHTML', () => {
  assert.doesNotMatch(SOURCE, /innerHTML|insertAdjacentHTML|outerHTML/);
  const component = fs.readFileSync(path.join(ROOT, 'web', 'components', 'TutorMessages.js'), 'utf8');
  assert.doesNotMatch(component, /dangerouslySetInnerHTML/);
});

// MD1 (#329): a quote inside a list item is a note without the ">". Each rendered line as "className:text" ("" className =
// plain paragraph); steps as their title then their children.
function render(text) {
  const root = new FakeNode('div');
  load().renderAnswer(root, text);
  const out = [];
  const walk = node => node.children.forEach(child => {
    if (child.className === 'tutor-step') { walk(child.children[1]); return; }
    out.push(`${child.className}:${child.textContent}`);
  });
  walk(root);
  return out;
}

test('a quote inside a list item is a note without the ">"', () => {
  assert.deepEqual(render('- > RuBisCO attaches CO₂\n* > star\n  - > nested\n• > dot'),
    ['tutor-note:RuBisCO attaches CO₂', 'tutor-note:star', 'tutor-note:nested', 'tutor-note:dot']);
  assert.deepEqual(render('1. > t'), ['tutor-step-title:t']);
});

test('a ">" that is content stays literal', () => {
  assert.deepEqual(render('- x > 5\n- a -> b\n- -> start\n- >5\n- a > b > c'),
    ['tutor-bullet:x > 5', 'tutor-bullet:a -> b', 'tutor-bullet:-> start', 'tutor-bullet:>5', 'tutor-bullet:a > b > c']);
  assert.deepEqual(render('- >'), ['tutor-bullet:>']);
});

test('a top-level quote is unchanged and markup stays text', () => {
  assert.deepEqual(render('> top quote\nplain'), ['tutor-note:top quote', ':plain']);
  assert.deepEqual(render('- > <img src=x onerror=alert(1)>'), ['tutor-note:<img src=x onerror=alert(1)>']);
});

test('the side panel builds headings, tables, rules and checklists as elements (FB2-11)', () => {
  const chat = load();
  const container = new FakeNode('div');
  chat.renderAnswer(container, '## Plan\n| Term | Count |\n|---|--:|\n| **Lied** | <b>2</b> |\n\n---\n- [x] Read\n- [ ] ~~Skip~~');
  assert.deepEqual(container.children.map(node => node.tagName), ['h3', 'div', 'hr', 'p', 'p']);
  assert.deepEqual(find(container, node => ['th', 'td'].includes(node.tagName)).map(node => [node.className, node.textContent]),
    [['is-left', 'Term'], ['is-right', 'Count'], ['is-left', 'Lied'], ['is-right', '<b>2</b>']]);
  assert.deepEqual(container.children.slice(3).map(node => [node.className, node.attributes['aria-label']]),
    [['tutor-bullet tutor-task is-done', 'Done: Read'], ['tutor-bullet tutor-task', 'To do: Skip']]);
  assert.equal(find(container, node => node.tagName === 'del').length, 1);
});
