// The public header's "Features" goes to the list of features, not the top of the mission text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = file => readFileSync(join(web, file), 'utf8');

test('the header link points at the features anchor, which exists, clear of the sticky header', () => {
  assert.match(read('components/PublicPage.js'), /<Link href="\/mission#features">Features<\/Link>/);
  assert.match(read('pages/mission.js'), /<div id="features" style=\{\{[^}]*scrollMarginTop: 80/);
});

test('the footer keeps Mission at the top of the page', () => {
  assert.match(read('components/PublicPage.js'), /<Link href="\/mission">Mission<\/Link>/);
});

test('phones keep Features, Pricing and Sign in: no width hides a header link', () => {
  const css = read('components/PublicPage.js');
  assert.doesNotMatch(css, /\.public-nav nav[^{]*\{[^}]*display: none/);
  assert.match(css, /max-width: 600px\)[^\n]*\.public-nav nav a \{ height: 44px/);
});

test('a wrong address signed out is a public page, with public places to go', () => {
  assert.match(read('pages/_app.js'), /router\.pathname === '\/404' && !signedIn/);
  const page = read('pages/404.js');
  assert.match(page, /if \(signedIn\) return body;/);
  assert.match(page, /<PublicPage path="\/404"/);
});
