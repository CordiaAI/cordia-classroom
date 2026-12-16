// Nothing in Cordia is ever underlined like a hyperlink, in any state (hover, focus, active included): links and text
// buttons read by colour and weight, and keyboard focus keeps its ring. Strike-through for finished items is not an
// underline and stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');

function files(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(css|js|jsx|mjs)$/.test(name) ? [path] : [];
  });
}

test('no stylesheet or component underlines text', () => {
  const found = [];
  for (const dir of ['styles', 'components', 'pages', 'lib']) {
    for (const path of files(join(web, dir))) {
      readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
        if (/text-decoration(-line)?\s*:\s*[^;}]*underline|textDecoration(Line)?\s*:\s*['"][^'"]*underline|text-underline-offset/.test(line)) {
          found.push(`${relative(web, path)}:${index + 1}`);
        }
      });
    }
  }
  assert.deepEqual(found, [], `underlines found:\n${found.join('\n')}`);
});

test('links, <u> and <ins> are never underlined, even by the browser default', () => {
  const css = readFileSync(join(web, 'styles', 'globals.css'), 'utf8');
  assert.match(css, /a, a:hover, a:focus, a:active, u, ins \{ text-decoration: none; \}/);
});
