import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// A component used without an import builds fine and only fails when a student opens that part of the page.
const files = ['components', 'pages', 'lib'].flatMap(dir => readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true }).filter(name => /\.jsx?$/.test(name)).map(name => `${dir}/${name}`));

test('every component a file draws is imported or made in that file', () => {
  const missing = [];
  for (const file of files) {
    const code = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split('\n').filter(line => !/^\s*(\/\/|\/?\*|\{\/\*)/.test(line)).join('\n');
    const used = new Set([...code.matchAll(/(?<![\w)\]])<([A-Z]\w*)[\s/>.]/g)].map(match => match[1]));
    for (const name of used) {
      const rest = code.replace(new RegExp(`</?${name}\\b`, 'g'), '');
      if (!new RegExp(`\\b${name}\\b`).test(rest)) missing.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(missing, []);
});
