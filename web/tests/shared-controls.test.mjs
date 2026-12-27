// The shared control rules: buttons take the app font, the switch thumb is glass, close buttons are glass
// circles, no click-time :focus outline on controls, and a selected control draws no accent bar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = file => readFileSync(join(web, file), 'utf8');
const bare = file => read(file).replace(/\/\*[\s\S]*?\*\//g, '');
const rules = css => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }));

test('a button takes the font around it, at no specificity, before the app family rule', () => {
  const css = bare('styles/refine.css');
  const font = css.indexOf(':where(button) { font: inherit; }');
  assert.ok(font >= 0);
  assert.ok(font < css.indexOf(':where(button, input, select, textarea'), 'font-family still wins over the shorthand');
});

test('the switch thumb is the glass of the segmented thumb, in a recessed track', () => {
  const glass = rules(bare('styles/glass-buttons.css'));
  const thumb = glass.find(r => r.selector.endsWith('.c-toggle-track > span') && !r.selector.includes(':checked'));
  const on = glass.find(r => r.selector.endsWith('input:checked + .c-toggle-track > span'));
  for (const token of ['--glass-sheen', '--seg-pill-base', '--gl-btn-shadow', '--gl-btn-rim']) assert.ok(thumb.body.includes(`var(${token})`), token);
  for (const token of ['--glass-sheen', '--sea-top', '--sea-bottom']) assert.ok(on.body.includes(`var(${token})`), token);
  assert.doesNotMatch(thumb.body + on.body, /--on-olive/);
  const system = bare('styles/system.css');
  assert.match(system, /input:checked \+ \.c-toggle-track \{ background: var\(--olive\)/);
  assert.match(system, /prefers-reduced-motion: reduce\) \{ \.c-toggle-track, \.c-toggle-track span \{ transition: none; \}/);
});

test('every close button is the glass icon button, with no flat look of its own', () => {
  const buttons = {
    'UpgradeModal': 'upgrade-close', 'FeedbackModal': 'feedback-close', 'StudyAidPanel': 'study-aid-close',
    'GuideJobIndicator': 'guide-job-dismiss', 'ToastHost': 'c-toast-dismiss', 'SearchModal': 'search-close',
  };
  assert.match(read('components/CursorPrompt.js'), /className="c-icon-btn" data-spot="tutor-close"/);
  for (const [component, name] of Object.entries(buttons)) {
    const source = read(`components/${component}.js`);
    assert.ok(source.includes(`className="c-icon-btn ${name}"`), name);
    // Its own rules place it; .c-icon-btn and glass-buttons.css draw it.
    for (const rule of rules(source).filter(r => new RegExp(`\\.${name}(?![\\w-])[^,]*$`).test(r.selector) && !r.selector.includes('::'))) {
      assert.doesNotMatch(rule.body, /background|border(?!-radius)/, `${component}: ${rule.selector}`);
    }
  }
});

test('controls in globals.css take a focus look from the keyboard only; text fields keep theirs on click', () => {
  const selectors = rules(bare('styles/globals.css')).flatMap(r => r.selector.split(',').map(s => s.trim()));
  const onClick = selectors.filter(s => /:focus(?![\w-])/.test(s));
  for (const selector of onClick) {
    if (selector.startsWith('a')) continue;  // the no-underline reset
    assert.match(selector, /(input|textarea)(:focus)$|\.create-(input|textarea):focus$/, selector);
  }
});

test('a selected control is a raised pane: no accent bar anywhere', () => {
  const glass = bare('styles/glass.css');
  assert.doesNotMatch(glass + bare('styles/tokens.css'), /--current-mark-(size|at)/);
  assert.doesNotMatch(glass, /var\(--current-mark\)/);
  const layer = rules(glass).find(r => r.selector.includes('.quiz-mode') && r.selector.endsWith('::after') && r.body.includes('content'));
  assert.match(layer.body, /background: var\(--current-sheen\), var\(--current-fill\);/);
  assert.match(layer.body, /box-shadow: var\(--current-shadow\)/);
});
