// The voice ribbon is the Cordia mark itself (lib/cordiaMark.mjs): measured from the logo, open at the left, exact at rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { END, LINE, START, markOutline } from '../lib/cordiaMark.mjs';

const points = path => [...path.matchAll(/(-?\d+) (-?\d+)/g)].map(([, x, y]) => [Number(x), Number(y)]);
const box = list => [Math.min(...list.map(p => p[0])), Math.min(...list.map(p => p[1])), Math.max(...list.map(p => p[0])), Math.max(...list.map(p => p[1]))];

test('at rest the outline fills the logo’s own bounds (the infinity shape in cordia-classroom-logo.svg)', () => {
  box(points(markOutline())).forEach((value, index) => assert.ok(Math.abs(value - [-1, 186, 1935, 1290][index]) <= 6, `${value}`));
  assert.equal(markOutline(() => 1), markOutline(), 'a width of 1 everywhere is the mark again');
});

test('the two ends stay open: a gap is left between them even when both are at their thickest', () => {
  const width = 1.25; // more than the ribbon ever gives an end
  const around = (offsets, [x, y]) => offsets.map(([dx, dy]) => [x + dx * width, y + dy * width]);
  const first = around(START, LINE[0]);
  const last = around(END, LINE.at(-1));
  const gap = Math.min(...first.flatMap(a => last.map(b => Math.hypot(a[0] - b[0], a[1] - b[1]))));
  assert.ok(gap > 30, `${gap}`);
});

test('the ribbon draws from the mark, and rests on it', () => {
  const ribbon = fs.readFileSync(new URL('../components/VoiceRibbon.js', import.meta.url), 'utf8');
  assert.match(ribbon, /markOutline\(widthFor\(seconds, talk, travel\)\)/);
  assert.match(ribbon, /off: \{ talk: 0, travel: 0 \}/);
});
