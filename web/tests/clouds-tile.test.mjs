// Dark Clouds has no photo: its tile in Make it yours is the same two grey pools over charcoal as the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
const flat = text => text.replace(/\s+/g, ' ').trim();

test('the dark Clouds tile is the dark page background', () => {
  const [, tile] = css.match(/--swatch-bg-clouds: (radial-gradient[^;]+#131314);/);
  const [, page] = css.match(/--backdrop-sky: none;\s*--backdrop-field:([^;]+);/);
  assert.equal(flat(tile), flat(page));
});
