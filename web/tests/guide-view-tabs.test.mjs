// The guide's second view lists questions ("1 of 20"), so its tab says Questions, not By page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const page = readFileSync(join(fileURLToPath(import.meta.url), '..', '..', 'pages/guide/[id].js'), 'utf8');
test('the guide view switch reads Outline / Questions', () => {
  assert.match(page, /data-agent-target="guide\.view\.pages">Questions<\/button>/);
  assert.match(page, /data-agent-target="guide\.view\.outline">Outline<\/button>/);
  assert.doesNotMatch(page, />By page</);
});
