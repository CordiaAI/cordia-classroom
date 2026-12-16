// Every stylesheet closes every rule it opens. One missing "}" in styles/tokens.css (a merge, 2026-12-13) nested
// the rest of the file under the light night sky with Clearer glass: the cloud photo, the Dusk, Paper and Meadow
// backgrounds, the Glass slider and the time-of-day sky were drawn only then, and every other student saw the flat
// canvas. CSS nesting makes that legal, so the build never complained.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const styles = join(fileURLToPath(import.meta.url), '..', '..', 'styles');

// The text with comments and strings blanked (same length, so offsets still line up).
function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, match => match.replace(/[^\n]/g, ' '));
}

// How deep each offset is: the number of rules open around it.
function depthAt(text, offset) {
  let depth = 0;
  for (let i = 0; i < offset; i += 1) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
  return depth;
}

test('every stylesheet closes every rule it opens, and never closes one it did not open', () => {
  for (const file of readdirSync(styles).filter(name => name.endsWith('.css'))) {
    const text = code(readFileSync(join(styles, file), 'utf8'));
    let depth = 0;
    for (let i = 0; i < text.length; i += 1) {
      depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
      assert.ok(depth >= 0, `${file}: a "}" with nothing open, line ${text.slice(0, i).split('\n').length}`);
    }
    assert.equal(depth, 0, `${file}: ${depth} rule(s) never closed`);
  }
});

test('the backdrop, the backgrounds, the glass slider and the sky are top-level rules in tokens.css', () => {
  const text = code(readFileSync(join(styles, 'tokens.css'), 'utf8'));
  for (const selector of ["body::before {", ":root[data-sky] .c-sky {", ":root[data-bg=", ":root:is([data-glass=", ".c-sky::before {"]) {
    const blanked = selector.replace(/'[^']*'/g, m => ' '.repeat(m.length));
    const at = text.indexOf(blanked);
    assert.ok(at > -1, `${selector} is in tokens.css`);
    assert.equal(depthAt(text, at), 0, `${selector} is not nested inside another rule`);
  }
});

test('the cloud photo always has the still clouds under it, so a failed load never shows a flat colour', () => {
  const text = readFileSync(join(styles, 'tokens.css'), 'utf8');
  assert.match(text, /--backdrop-sky: url\('\/classroom-clouds\.webp'\), var\(--backdrop-sky-still\);/);
  assert.match(text, /--backdrop-sky-still: url\('data:image\/webp;base64,[A-Za-z0-9+/=]{200,}'\);/);
  // Longhands, so size, place and no-repeat apply to both layers (the shorthand gives them to the last one only).
  const before = text.slice(text.indexOf('body::before {'), text.indexOf('}', text.indexOf('body::before {')));
  assert.match(before, /background-image: var\(--backdrop-sky\)/);
  assert.match(before, /background-size: cover/);
  assert.match(before, /background-repeat: no-repeat/);
  // The Clouds tile in Make it yours shows the clouds themselves, not a gradient.
  assert.match(text, /--swatch-bg-clouds: url\('\/classroom-clouds\.webp'\)/);
});
