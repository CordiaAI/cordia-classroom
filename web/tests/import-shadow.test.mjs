// A function inside a component with the same name as something the file imports replaces it there. "Disconnect Canvas"
// called itself that way, not the server, until the page crashed. Such a function needs a name of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const files = ['components', 'lib', 'pages'].flatMap(dir => readdirSync(new URL(dir, root), { recursive: true })
  .filter(name => /\.m?js$/.test(name)).map(name => `${dir}/${name}`));

function importedNames(source) {
  const names = [];
  for (const [, clause] of source.matchAll(/^import\s+([^;'"]+?)\s+from\s/gm)) {
    const [, braces = ''] = /\{([^}]*)\}/.exec(clause) || [];
    names.push(...braces.split(',').map(part => part.trim().split(/\s+as\s+/).pop()), ...clause.replace(/\{[^}]*\}/, '').split(',').map(part => part.trim().replace(/^\*\s+as\s+/, '')));
  }
  return names.filter(name => /^[\w$]+$/.test(name));
}

function shadowed(source) {
  const inner = new Set([...source.matchAll(/^\s+(?:async\s+)?(?:function\*?|const|let|var)\s+([\w$]+)/gm)].map(match => match[1]));
  return importedNames(source).filter(name => inner.has(name));
}

test('a function or variable declared on its own line does not take the name of something the file imports', () => {
  assert.deepEqual(shadowed("import React, { a, b as c } from 'x';\nexport default function Page() {\n  async function a() { await a(); }\n  const c = 1;\n  const b = 2;\n}"), ['a', 'c']);
  assert.ok(files.length > 100, 'the files were not found');
  const found = files.flatMap(file => shadowed(readFileSync(new URL(file, root), 'utf8')).map(name => `${file}: ${name}`));
  assert.deepEqual(found, [], 'give the inner one a name of its own: ' + found.join(', '));
});
