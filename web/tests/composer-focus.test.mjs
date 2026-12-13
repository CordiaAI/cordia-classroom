// The composer has no outline (feedback V4, replacing VISUAL-POLISH V1.2's softened ring): no rule draws an
// outline, ring, halo or edge change around the composer or the Tutor's message box when its text field is
// focused, and the softened-ring tokens are gone. The text fields stay out of the global keyboard ring, and
// the buttons inside keep it (they are ordinary buttons under the global :focus-visible rule).
// tests/qa/composer-outline-check.cjs checks the same in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = name => readFileSync(join(web, 'styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const styles = { 'system.css': read('system.css'), 'glass.css': read('glass.css'), 'tokens.css': read('tokens.css'), 'classroom.css': read('classroom.css') };

// Every rule whose selector reaches the composer or the Tutor's box through focus.
function focusRules(css) {
  const out = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // A mention inside :not() (the global keyboard ring leaving the text fields out) is not a match.
    const selector = match[1].trim().replace(/:not\([^()]*\)/g, '');
    if (/(\.composer|\.cordia-tutor-input)\b/.test(selector) && /:(focus|focus-within|focus-visible)\b/.test(selector)) out.push({ selector, body: match[2] });
  }
  return out;
}

test('no rule rings the composer or the Tutor box on focus', () => {
  for (const [name, css] of Object.entries(styles)) {
    for (const rule of focusRules(css)) {
      // Only a text field's own reset, or a button inside, may mention focus; the box itself never.
      for (const part of rule.selector.split(',')) {
        if (!/(\.composer|\.cordia-tutor-input)\b/.test(part) || !/focus/.test(part)) continue;
        assert.doesNotMatch(part.trim(), /^[^ ]*(\.composer|\.cordia-tutor-input)(:[\w-]+(\([^)]*\))?)*$/, `${name}: ${part.trim()} styles the box on focus`);
        assert.doesNotMatch(part, /(\.composer|\.cordia-tutor-input)(:has\([^)]*focus|:focus)/, `${name}: ${part.trim()} styles the box on focus`);
      }
      if (/(\.composer-box|textarea)/.test(rule.selector)) {
        assert.doesNotMatch(rule.body, /outline:(?!\s*none)[^;]+;/, `${name}: ${rule.selector} draws an outline`);
        assert.doesNotMatch(rule.body, /box-shadow:(?!\s*none)[^;]+;/, `${name}: ${rule.selector} draws a ring`);
      }
    }
  }
});

test('the softened-ring tokens are gone', () => {
  for (const [name, css] of Object.entries(styles)) assert.doesNotMatch(css, /--composer-focus|--focus-ring-rgb/, name);
});

test('the text fields stay out of the global ring; the buttons inside keep it', () => {
  const rule = styles['system.css'].match(/:focus-visible:not\(([^)]*)\)\s*\{([^}]+)\}/);
  assert.ok(rule, 'the global keyboard focus rule');
  assert.match(rule[1], /\.composer-box/);
  assert.match(rule[1], /\.cordia-tutor-input textarea/);
  assert.match(rule[2], /outline:\s*2px solid var\(--focus-ring\) !important/);
  for (const css of Object.values(styles)) assert.doesNotMatch(css, /\.composer-(icon|send)[^{]*:focus-visible[^{]*\{[^}]*outline:\s*none/);
});
