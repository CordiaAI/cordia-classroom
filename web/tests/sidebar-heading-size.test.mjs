// The sidebar's section headings (Classes, Recent chats) are 12px from the type scale, not a hand-set 13px/700.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const styles = join(fileURLToPath(import.meta.url), '..', '..', 'styles');
const read = name => readFileSync(join(styles, name), 'utf8');

test('--fs-12 is 12px and follows the text size', () => {
  assert.match(read('tokens.css'), /--fs-12: calc\(12px \* var\(--text-scale\)\);/);
});

test('the sidebar heading uses it', () => {
  const rule = read('system.css').match(/\.c-side-heading \{([^}]*)\}/)[1];
  assert.match(rule, /font: 600 var\(--fs-12\)\/1 var\(--font-sans\)/);
  assert.doesNotMatch(rule, /0\.8125rem|700/);
});

test('the legacy sidebar heading is the same size', () => {
  const rule = read('legacy-shell.css').match(/\.c-side-heading \{([^}]*)\}/)[1];
  assert.match(rule, /font: 600 var\(--fs-12\)\/1\.6 var\(--font-sans\)/);
});
