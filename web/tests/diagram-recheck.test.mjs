import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanMermaid, contrast, fitFlow, insideShape, readableOn } from '../lib/visualSpec.mjs';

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
  assert.match(svg, /readableWords\(svg, palette\);/);
});
