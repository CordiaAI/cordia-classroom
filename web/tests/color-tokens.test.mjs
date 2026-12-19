// Colors live only in styles/tokens.css. Any hex or rgb() literal elsewhere fails this test.
// Exceptions: the <meta name="theme-color"> in pages/_document.js (browsers need a literal), and
// lib/visualPalette.mjs, the light --draw-* colors baked into stored SVG files, checked below to match tokens.css,
// and lib/molecule.mjs, the CPK element colors of 3D molecules (a chemistry convention, the same in every theme).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const LITERAL = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b(?![-\w])|rgba?\(\s*\d/g;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.next', 'public', 'tests'].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(css|js|mjs)$/.test(name)) yield path;
  }
}

const offenders = [];
for (const path of files(web)) {
  const rel = relative(web, path);
  if (rel === join('styles', 'tokens.css') || rel.endsWith('.config.js') || rel === join('lib', 'visualPalette.mjs') || rel === join('lib', 'molecule.mjs')) continue;
  readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
    if (rel === join('pages', '_document.js') && line.includes('name="theme-color"')) return;
    // Hash links and ids in JS strings (e.g. "#grove") are not colors.
    const matches = [...line.matchAll(LITERAL)].filter(match => !/#[0-9a-fA-F]{3,4}$/.test(match[0]) || !/['"`]#[a-z-]+/.test(line));
    if (matches.length) offenders.push(`${rel}:${index + 1}: ${line.trim().slice(0, 100)}`);
  });
}
assert.deepEqual(offenders, [], `Color literals outside styles/tokens.css:\n${offenders.join('\n')}`);

// The baked visual palette is the light theme's --draw-* tokens, value for value.
const { LIGHT_PALETTE } = await import('../lib/visualPalette.mjs');
const light = readFileSync(join(web, 'styles', 'tokens.css'), 'utf8').split(/\[data-theme='dark'\]\s*\{/)[0];
const token = name => (new RegExp(`--${name}:\\s*([^;]+);`).exec(light) || [])[1]?.trim();
const TOKENS = { c1: 'draw-blue', c2: 'draw-orange', c3: 'draw-teal', c4: 'draw-purple', c5: 'draw-olive', c6: 'draw-red', ink: 'draw-ink', muted: 'draw-graphite', paper: 'draw-paper', hairline: 'draw-hairline' };
for (const [key, name] of Object.entries(TOKENS)) assert.equal(LIGHT_PALETTE[key], token(name), `visualPalette ${key} should equal --${name}`);
// And the dark palette (a card's visual is baked in both) is the dark theme's, value for value.
const { DARK_PALETTE } = await import('../lib/visualPalette.mjs');
const darkBlock = readFileSync(join(web, 'styles', 'tokens.css'), 'utf8').split(/\[data-theme='dark'\]\s*\{/)[1] || '';
const darkToken = name => (new RegExp(`--${name}:\\s*([^;]+);`).exec(darkBlock) || [])[1]?.trim();
for (const [key, name] of Object.entries(TOKENS)) assert.equal(DARK_PALETTE[key], darkToken(name), `visualPalette dark ${key} should equal dark --${name}`);

// Real-object colors are fixed: the same value in tokens.css, never redefined for dark.
const { REAL_COLORS } = await import('../lib/visualPalette.mjs');
const allTokens = readFileSync(join(web, 'styles', 'tokens.css'), 'utf8');
for (const [key, value] of Object.entries(REAL_COLORS)) {
  assert.equal(token(`real-${key}`), value, `REAL_COLORS ${key} should equal --real-${key}`);
  assert.equal(allTokens.split(`--real-${key}:`).length, 2, `--real-${key} is defined once, so it never changes with the theme`);
}
console.log('Color tokens test passed');
