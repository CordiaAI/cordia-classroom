import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanMermaid, cleanSvgSource, contrast, fitFlow, insideShape, readableOn, readableSvg } from '../lib/visualSpec.mjs';
import { bakeSvg } from '../lib/server/claudeVisual.mjs';

test('quotes come off names and messages where Mermaid would show them, and stay where they are syntax', () => {
  assert.equal(cleanMermaid('sequenceDiagram\n  participant S as "Student"\n  S->>T: "Hands in the essay"'), 'sequenceDiagram\n  participant S as Student\n  S->>T: Hands in the essay');
  assert.equal(cleanMermaid('stateDiagram-v2\n  state "Long name" as A\n  A --> B : "go"'), 'stateDiagram-v2\n  state "Long name" as A\n  A --> B : go');
  assert.equal(cleanMermaid('timeline\n  1400s : "Renaissance"'), 'timeline\n  1400s : Renaissance');
  // Flowchart and ER labels keep theirs.
  assert.equal(cleanMermaid('flowchart TD\n  A["Read: the case"] --> B'), 'flowchart TD\n  A["Read: the case"] --> B');
  assert.equal(cleanMermaid('erDiagram\n  A ||--o{ B : "has"'), 'erDiagram\n  A ||--o{ B : "has"');
  // The prompt asks for quotes only on flowchart nodes.
  const prompt = readFileSync(new URL('../lib/server/claudeVisual.mjs', import.meta.url), 'utf8');
  assert.match(prompt, /Flowchart node labels of 6 words or fewer in double quotes \(in other kinds, plain words\)/);
});

test('a long sideways flowchart turns top to bottom only in a narrow frame', () => {
  const five = 'flowchart LR\n  n1["a"]\n  n2["b"]\n  n3["c"]\n  n4["d"]\n  n5["e"]\n  n1 --> n2\n  n2 -->|"x"| n3';
  assert.match(fitFlow(five, 390), /^flowchart TD\n/);
  assert.equal(fitFlow(five, 900), five);
  assert.equal(fitFlow('flowchart LR\n  A["x"] --> B["y"]', 390), 'flowchart LR\n  A["x"] --> B["y"]');
  assert.match(fitFlow('graph RL\n  A-->B\n  B-->C\n  C-->D\n  D-->E', 300), /^graph TD\n/);
  assert.equal(fitFlow('sequenceDiagram\n  A->>B: x', 300), 'sequenceDiagram\n  A->>B: x');
  const page = readFileSync(new URL('../components/MermaidDiagram.js', import.meta.url), 'utf8');
  assert.match(page, /narrow \? fitFlow\(code, 1\) : code/);
});

test('a word on a filled shape takes whichever of ink or paper reads better on it', () => {
  assert.ok(insideShape('circle', { cx: 400, cy: 150, r: 80 }, 400, 155));
  assert.ok(!insideShape('circle', { cx: 400, cy: 150, r: 80 }, 400, 260));
  assert.ok(insideShape('rect', { x: 10, y: 10, width: 100, height: 40 }, 50, 30));
  assert.ok(insideShape('ellipse', { cx: 0, cy: 0, rx: 10, ry: 5 }, 9, 0));
  // Light theme blue fill: paper wins; dark theme light blue fill: ink (near black) wins.
  assert.equal(readableOn('#2F5FA8', '#2B2A33', '#FBFCFB'), '#FBFCFB');
  assert.equal(readableOn('#8DB1EA', '#1E1E20', '#ECEFE8'), '#1E1E20');
  assert.equal(readableOn('not-a-color', '#000000', '#ffffff'), '#000000');
  assert.ok(contrast('#000000', '#ffffff') > 20);
  const svg = readFileSync(new URL('../components/visuals/SvgVisual.js', import.meta.url), 'utf8');
  assert.match(svg, /readableSvg\(cleanSvgSource\(source\), palette\)/);
});

const LIGHT = { ink: '#2B2A33', paper: '#FBFCFB', c1: '#2F5FA8', muted: '#62606B', hairline: '#D8D8D8' };
const DARK = { ink: '#ECEFE8', paper: '#1E1E20', c1: '#8DB1EA', muted: '#A8A8A8', hairline: '#3A3A3C' };
const WATER = cleanSvgSource('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><circle class="solid-c1" cx="400" cy="150" r="80"/>'
  + '<text class="ink" x="400" y="160" font-size="15">O</text><g font-size="24"><text x="10" y="20">big</text><text x="10" y="60"><tspan font-size="12">t</tspan></text></g>'
  + '<circle class="solid-c1" opacity="0.3" cx="100" cy="300" r="50"/><text x="100" y="305" font-size="20">faint</text><text x="400" y="400" font-size="24">C</text><circle class="solid-c1" cx="400" cy="392" r="30"/></svg>');

test('the size and contrast pass: small words grow, words on a solid shape read on it, faint or later shapes count for nothing', () => {
  const out = readableSvg(WATER, LIGHT);
  assert.match(out, /<text class="paper" x="400" y="160" font-size="18">O<\/text>/); // on the blue atom, raised from 15
  assert.match(out, /<text x="10" y="20">big<\/text>/); // inherits 24 from its group: left alone
  assert.match(out, /<tspan font-size="18">t<\/tspan>/);
  assert.match(out, /<text x="100" y="305" font-size="20">faint<\/text>/); // the shape under it is at 0.3
  assert.match(out, /<text x="400" y="400" font-size="24">C<\/text>/); // the shape is drawn after it
  // In dark the atom is light blue and paper is the dark color, so paper again reads best.
  assert.match(readableSvg(WATER, DARK), /<text class="paper" x="400" y="160" font-size="18">O<\/text>/);
  // A stored file gets the same pass in its own colors, and the class rule beats the default text fill.
  const baked = bakeSvg(WATER, DARK);
  assert.match(baked, /<text class="paper" x="400" y="160" font-size="18">O<\/text>/);
  assert.match(baked, /\.paper\{fill:#1E1E20\}/);
  assert.match(bakeSvg(WATER, LIGHT), /\.paper\{fill:#FBFCFB\}/);
});

test('sizes set on the drawing itself, or in em and %, count as the text size', () => {
  const big = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" font-size="28"><text x="10" y="40">Hi</text></svg>';
  assert.equal(readableSvg(big, LIGHT), big);
  assert.match(readableSvg(big.replace('<text', '<text font-size="2em"'), LIGHT), /font-size="2em"/);
  assert.match(readableSvg(big.replace('<text', '<text font-size="50%"'), LIGHT), /<text font-size="18"/);
});

