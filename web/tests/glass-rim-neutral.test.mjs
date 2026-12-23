// Panes have no bright white rim (2026-12-23): the edge is a soft neutral grey in light and dark. Every
// declaration of the four edge tokens in tokens.css (base themes and the Glass slider) is checked, so a
// white stop can't come back through one of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'styles', 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// The most opaque a white alpha can get: a number, or calc(a + b * var(--gl-*)) with the var at 1.
const strongest = alpha => (alpha.startsWith('calc(') ? alpha.slice(5).split('+') : [alpha])
  .reduce((sum, term) => sum + parseFloat(term), 0);

for (const token of ['--glass-rim', '--glass-rim-border', '--lg-border', '--glass-shadow-edge']) {
  test(`${token} holds no near-white value`, () => {
    const values = [...css.matchAll(new RegExp(`(?<![\\w-])${token}\\s*:\\s*([^;]+);`, 'g'))].map(match => match[1]);
    assert.ok(values.length >= 2, 'declared for light and for dark');
    for (const value of values) {
      assert.doesNotMatch(value, /\bwhite\b|#fff(f|fff)?\b/i);
      for (const [, alpha] of value.matchAll(/rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(calc\((?:[^()]|var\([^)]*\))*\)|[\d.]+)\s*\)/g)) {
        assert.ok(strongest(alpha) <= 0.3, `${token}: white at ${alpha}`);
      }
    }
  });
}
