// GL-BORDER (Jude, 2026-12-17): no text box is ever outlined. Fields are set into the glass by their inner shade;
// focus shows as a soft glow and the caret, never a line round the box. The Library search is a pill.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const styles = join(fileURLToPath(import.meta.url), '..', '..', 'styles');
const read = name => readFileSync(join(styles, name), 'utf8');
const last = read('glass-buttons.css');

test('the field edge is transparent in the base theme', () => {
  const root = read('tokens.css').match(/:root\s*\{[\s\S]*?--field-edge:\s*([^;]+);/);
  assert.ok(root, '--field-edge is defined on :root');
  assert.equal(root[1].trim(), 'transparent');
});

test('the last stylesheet clears every text box border at rest, on hover and focused', () => {
  const rule = last.slice(last.indexOf('GL-BORDER: no text box is ever outlined'));
  assert.ok(rule.length > 40, 'the GL-BORDER block is in glass-buttons.css');
  for (const part of ['textarea', '.c-input', '.login-input-row', '.cordia-tutor-input', ':focus-within', ':hover']) {
    assert.ok(rule.includes(part), `GL-BORDER covers ${part}`);
  }
  assert.match(rule, /border-color: transparent !important;/);
  assert.match(rule, /outline: 2px solid transparent !important;/);
});

test('glass.css and glass-buttons.css never paint a field edge on focus', () => {
  for (const name of ['glass.css', 'glass-buttons.css']) {
    assert.doesNotMatch(read(name), /border-color:\s*var\(--focus-ring\)/, `${name} outlines a focused field`);
  }
});

test('glass-buttons.css is the last stylesheet that draws controls', () => {
  const app = readFileSync(join(styles, '..', 'pages', '_app.js'), 'utf8');
  const order = [...app.matchAll(/import '\.\.\/styles\/([^']+)'/g)].map(match => match[1]);
  const after = order.slice(order.indexOf('glass-buttons.css') + 1);
  for (const name of after) assert.doesNotMatch(read(name), /(input|textarea|\.c-input)[^{]*\{[^}]*border(-color)?\s*:\s*(?!0|none|transparent)/, `${name} outlines a text box after GL-BORDER`);
});

test('the Library search is a pill', () => {
  assert.match(last, /\.c-search \.c-input \{ border-radius: var\(--r-pill\);/);
});

test('a field that loses its outline still shows focus: plain inputs and text areas take the soft glow', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../styles/glass-buttons.css', import.meta.url), 'utf8');
  assert.match(css, /textarea\):not\(\.c-input, \.composer-box, \.cordia-tutor-input, \.cordia-tutor-input textarea, \[class\*='composer'\]\):focus-visible \{\n  box-shadow: var\(--field-focus-halo\)/);
});

test('keyboard focus on a text box stays easy to find: the halo has a solid spread, not only a faint blur', () => {
  const tokens = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  const m = tokens.match(/--field-focus-halo: 0 0 0 (\d+)px [^;]*?, 0 0 (\d+)px (\d+)px var\(--focus-glow\);/);
  assert.ok(m, 'halo token present');
  assert.ok(Number(m[1]) >= 3 && Number(m[3]) >= 3, 'spread of at least 3px');
});
