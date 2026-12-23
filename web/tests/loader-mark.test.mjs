// The loading mark (public/loader/): the liquid-glass loop in both themes, a still for reduced motion, and the one component that shows them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('each theme has an animated SVG under 100 KB and a still PNG', () => {
  for (const theme of ['light', 'dark']) {
    const svg = `public/loader/cordia-loader-${theme}.svg`;
    assert.ok(statSync(new URL(`../${svg}`, import.meta.url)).size < 100000, `${svg} is under 100 KB`);
    assert.match(read(svg), /<animate(Transform)? /, `${svg} animates`);
    assert.match(read(svg), /prefers-reduced-motion/, `${svg} has its own reduced-motion rule`);
    assert.ok(existsSync(new URL(`../public/loader/cordia-loader-${theme}-still.png`, import.meta.url)));
  }
});

test('CordiaLoader shows the SVG per theme and the still when motion is reduced', () => {
  const loader = read('components/CordiaLoader.js');
  assert.match(loader, /\(prefers-reduced-motion: reduce\)/);
  assert.match(loader, /cordia-loader-\$\{theme\}-still\.png/);
  assert.match(loader, /cordia-loader-\$\{theme\}\.svg/);
  assert.doesNotMatch(loader, /academic-butterfly-open-book|c-breathe/, 'the old breathing PNG is gone');
});

test("the thinking row's mark has no disc, ring or padding behind it", () => {
  assert.match(read('components/TutorThinking.js'), /className="cordia-tutor-avatar is-bare"/);
  assert.match(read('styles/system.css'), /\.cordia-tutor-avatar\.is-bare \{ background: none; box-shadow: none; padding: 0; \}/);
});

test("in dark mode the Tutor's answer avatar shows the light-glass mark, so it is not dark on dark", () => {
  assert.match(read('styles/system.css'), /\[data-theme='dark'\] \.cordia-tutor-avatar:not\(\.is-bare\) img \{ content: url\('\/loader\/cordia-loader-dark-still\.png'\); \}/);
  assert.ok(existsSync(new URL('../public/loader/cordia-loader-dark-still.png', import.meta.url)));
});
