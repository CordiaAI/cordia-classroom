// Drift guard: no NEW hand-written radius, padding, gap, font size or colour outside the tokens (styles/tokens.css),
// in web/styles or in a component's or page's <style> block. Today's raw values are listed in
// tests/style-drift.baseline.json and pass; each may appear in its file no more often than it did.
//
// A failure means: use a token (var(--space-*), var(--r-*), var(--fs-*), a colour token). If a raw value really is
// right, or a file was renamed, rewrite the list and let review see the diff:
//   UPDATE_STYLE_BASELINE=1 node --test tests/style-drift.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const BASELINE = join(web, 'tests', 'style-drift.baseline.json');

const SIZED = /^(border(-(top|bottom|start|end)-(left|right|start|end))?-radius|padding(-(top|right|bottom|left|inline|block)(-(start|end))?)?|(row-|column-|grid-)?gap|font-size|font)$/;
const LENGTH = /(?<![\w.-])-?(\d*\.)?\d+(px|rem|em|pt)\b/g;
const COLOUR = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(\s*[\d.]|(?<![\w-])(white|black)(?![\w-])/i;

// Values inside var() are tokens (their fallbacks too); url() and quoted text are not styling values.
function bare(value) {
  let text = value.replace(/url\((["']).*?\1\)|url\([^)]*\)|(["']).*?\2/g, ' ');
  for (let previous = ''; previous !== text;) { previous = text; text = text.replace(/var\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, ' '); }
  return text;
}

export function rawValues(css) {
  const found = [];
  for (const [, property, value] of css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/(?<=^|[;{}\s])(-{0,2}[a-z][\w-]*)\s*:\s*((?:url\((["']).*?\3\)|[^;{}])+?)\s*(?=;|\}|$)/gi)) {
    const rest = bare(value);
    const name = property.toLowerCase();
    // In the font shorthand only the size counts (the number after "/" is the line height).
    const sizes = name === 'font' ? rest.split('/')[0] : rest;
    const sized = SIZED.test(name) && (sizes.match(LENGTH) || []).some(length => parseFloat(length) !== 0);
    if (sized || COLOUR.test(rest)) found.push(`${name}: ${value.replace(/\s+/g, ' ')}`);
  }
  return found;
}

// A <style> block's text, a css`` literal, or a constant named ...CSS that one of them is given.
const styleBlocks = source => [...source.matchAll(/(?:<style\b[^>]*>\{|\bcss(?:\.global|\.resolve)?|\b\w*CSS\s*=\s*)`([\s\S]*?)`/g)].map(match => match[1]);

function scan() {
  const files = {};
  for (const folder of ['styles', 'components', 'pages']) {
    for (const entry of readdirSync(join(web, folder), { recursive: true })) {
      const name = `${folder}/${entry.split(sep).join('/')}`;
      if (name === 'styles/tokens.css' || !/\.(css|js)$/.test(name)) continue;
      const source = readFileSync(join(web, name), 'utf8');
      const values = (name.endsWith('.css') ? [source] : styleBlocks(source)).flatMap(rawValues);
      if (!values.length) continue;
      const counts = {};
      for (const value of values.sort()) counts[value] = (counts[value] || 0) + 1;
      files[name] = counts;
    }
  }
  return Object.fromEntries(Object.entries(files).sort());
}

test('it sees raw values and leaves tokens alone', () => {
  const raw = css => rawValues(css).length;
  for (const css of ['.a { padding: 7px 0; }', '.a{gap:0.5rem}', '.a { border-radius: 13px }', '.a { font-size: 11px; }', '.a { font: 600 0.9rem/1.2 var(--font-sans); }',
    '.a { color: #fff; }', '.a { background: rgba(0, 0, 0, 0.2); }', '.a { --tone: white; }']) assert.equal(raw(css), 1, css);
  for (const css of ['.a { padding: var(--space-2) 0; }', '.a { border-radius: 50%; }', '.a { gap: 0 }', '.a { font: 600 var(--fs-12)/1.2 var(--font-sans); }',
    '.a { color: var(--ink, #111); background: rgba(var(--accent-rgb), 0.2); }', '.a:hover { white-space: nowrap; }', '.a { width: 37px; }']) assert.equal(raw(css), 0, css);
});

test('no new raw radius, padding, gap, font size or colour outside the tokens', () => {
  const now = scan();
  if (process.env.UPDATE_STYLE_BASELINE) writeFileSync(BASELINE, JSON.stringify(now, null, 1) + '\n');
  const before = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const added = Object.entries(now).flatMap(([file, counts]) => Object.entries(counts)
    .filter(([value, count]) => count > (before[file]?.[value] || 0))
    .map(([value]) => `${file}  ${value}`));
  assert.deepEqual(added, [], [
    `${added.length} new raw style value(s) outside the tokens (listed below as file  property: value). To fix, either:`,
    '  1. use a token instead: var(--space-*) for padding and gap, var(--r-*) for radius, var(--fs-*) for font size, a colour token from styles/tokens.css; or',
    '  2. if the raw value is right (or you only moved or renamed it), record it and commit the list so review sees it:',
    '       cd web && UPDATE_STYLE_BASELINE=1 node --test tests/style-drift.test.mjs && git add tests/style-drift.baseline.json',
    'Option 2 only adds what your branch has; it never hides values from other branches.',
  ].join('\n'));
});
