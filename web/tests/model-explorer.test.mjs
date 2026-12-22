// The full-screen model explorer (components/visuals/ModelExplorer.js): a finished 3D model opens full screen from
// Explore or a click on a part; a part's explanation comes from /api/visual-part (lib/server/partExplain.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { modelParts, partAsks } from '../lib/modelExplorer.mjs';
import { partRequest } from '../lib/server/partExplain.mjs';

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a model lists each named part once, shapes then links', () => {
  const scene = { objects: [{ label: 'Fan' }, { label: '' }, { label: 'Combustor' }, { label: 'Fan' }], links: [{ label: 'Air in' }] };
  assert.deepEqual(modelParts(scene), ['Fan', 'Combustor', 'Air in']);
  assert.deepEqual(modelParts(null), []);
});

test('the study asks are ordinary Tutor messages; Model this part asks for a plain model (1 visual), not a detailed one', () => {
  const asks = partAsks('Combustor', 'Jet engine');
  assert.deepEqual(asks.map(item => item.key), ['cards', 'quiz', 'model']);
  assert.match(asks[0].text, /flashcards on the Combustor, from the “Jet engine” model/);
  assert.doesNotMatch(asks[2].text, /detailed/i, 'a detailed model counts as 4 visuals: only More detail, with its cost shown, asks for one');
});

test('a part request takes strings only', () => {
  assert.match(partRequest({ title: { toString: 1 }, part: 'Fan' }), /MODEL: \(untitled\)/);
  assert.match(partRequest({ title: 'Jet', part: 'Fan', parts: [{}, 'Core'] }), /ITS PARTS: Core/);
});

test('the part request carries the model, the part and the length; Go deeper asks for more', () => {
  const short = partRequest({ title: 'Jet engine', part: 'Combustor', parts: ['Fan', 'Combustor'] });
  assert.match(short, /MODEL: Jet engine/);
  assert.match(short, /EXPLAIN THIS PART: Combustor/);
  assert.match(short, /70 to 120 words/);
  assert.match(partRequest({ title: 'Jet engine', part: 'Combustor', deeper: true }), /180 to 280 words/);
});

test('the explorer is wired: a part click or Explore opens it, Escape closes, Tab stays inside, the Tutor gets the asks', () => {
  const visual = source('components/NapkinVisual.js');
  assert.match(visual, /onPart=\{!building && spec\.kind === 'scene3d' \? part => setExplore\(\{ part \}\) : null\}/);
  assert.match(visual, /<Maximize2 aria-hidden="true" \/>Explore/);
  const explorer = source('components/visuals/ModelExplorer.js');
  assert.match(explorer, /role="dialog" aria-modal="true"/);
  assert.match(explorer, /event\.key === 'Escape'/);
  assert.match(explorer, /Tab stays inside the explorer/);
  assert.match(source('components/TutorMessages.js'), /onAsk=\{tutor\.ask\}/);
  // The explorer's panels are frosted glass, never plain white.
  assert.match(source('styles/globals.css'), /\.cv-3d\.is-drawn\[data-explorable\] \.cv-3d-label:not\(\.is-measure\) \{ pointer-events: auto/, 'labels open parts on the chat card too, not only in the explorer');
  assert.match(explorer, /\.mx-panel \{[^}]*background: var\(--glass-fill\)[^}]*backdrop-filter/);
  const scene = source('components/visuals/Scene3D.js');
  assert.match(scene, /data-explorable=\{onPart \? '' : undefined\}/, 'not a class: a className change would wipe is-drawn and hide every label');
  assert.match(scene, /holder\.children\.forEach\(piece => \{ piece\.userData\.part = link\.label/, 'a link opens like a shape');
  assert.match(scene, /\(found\.object\.material\?\.opacity \?\? 1\) >= 0\.5/, 'a see-through shell does not take the click');
  assert.match(source('lib/useTutorChat.js'), /if \(!voice && !fromQueue\) \{ if \(!button\) setInput\(''\);/, "a button's ask leaves the student's draft alone");
  assert.match(scene, /Math\.hypot\(event\.clientX - pressed\.x, event\.clientY - pressed\.y\) > 5/, 'a drag to turn the model is not a click');
});

test('Hide labels: one toggle in Explore hides every label and leader, held while Explore is open', () => {
  const explorer = source('components/visuals/ModelExplorer.js');
  assert.match(explorer, /const \[bare, setBare\] = useState\(false\);/, 'labels start on');
  // The words say what a press does (Hide labels, then Show labels); no aria-pressed, so the two never disagree.
  assert.match(explorer, /className="c-chip mx-labels" onClick=\{\(\) => setBare\(on => !on\)\}>/);
  assert.doesNotMatch(explorer, /mx-labels" aria-pressed/);
  assert.match(explorer, /<span className=\{bare \? 'is-off' : ''\}>Hide labels<\/span><span className=\{bare \? '' : 'is-off'\}>Show labels<\/span>/);
  // Both words share one grid cell, so the button keeps one width (no shift); the unseen one leaves the name.
  assert.match(explorer, /\.mx-labels-text > span \{ grid-area: 1 \/ 1; \}/);
  assert.match(explorer, /\.mx-labels-text > \.is-off \{ visibility: hidden; \}/);
  assert.match(explorer, /className=\{'mx' \+ \(bare \? ' is-bare' : ''\)\}/);
  // The leaders are drawn inside .cv-3d-labels (Scene3D), so hiding the layer takes the lines and dots with it.
  assert.match(source('components/visuals/Scene3D.js'), /cv-3d-labels/);
  assert.match(explorer, /\.mx\.is-bare \.cv-3d-labels \{ opacity: 0; visibility: hidden;/);
  // Picking a part or Go deeper never sets it back: only the button changes it.
  assert.equal((explorer.match(/setBare\(/g) || []).length, 1);
  assert.match(explorer, /@media \(max-width: 760px\), \(pointer: coarse\) \{ \.mx-labels \{ min-height: 40px; \} \}/, 'a phone-size tap target');
});

test('Explore is frosted glass the page shows through, never a near-solid white sheet', () => {
  const explorer = source('components/visuals/ModelExplorer.js');
  assert.match(explorer, /\.mx \{[^}]*background: var\(--glass-fill\);/);
  assert.match(explorer, /\.mx-panel \{[^}]*background: var\(--glass-fill\);/);
});
