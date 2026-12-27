// The voice ribbon is the Cordia mark itself (lib/cordiaMark.mjs): measured from the logo, open at the left, exact at rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CROSSINGS, END, LINE, START, markOutline, widthFor } from '../lib/cordiaMark.mjs';

const points = path => [...path.matchAll(/(-?\d+) (-?\d+)/g)].map(([, x, y]) => [Number(x), Number(y)]);
const box = list => [Math.min(...list.map(p => p[0])), Math.min(...list.map(p => p[1])), Math.max(...list.map(p => p[0])), Math.max(...list.map(p => p[1]))];

test('at rest the outline fills the logo’s own bounds (its infinity shape)', () => {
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

const places = Array.from({ length: 101 }, (_, index) => index / 100);
const moments = Array.from({ length: 80 }, (_, index) => index * 0.13);

test('the ribbon’s width: the mark at rest, the logo’s own width where the strands cross, never thick at an open end', () => {
  for (const seconds of moments) {
    for (const place of places) assert.equal(widthFor(seconds, 0, 0)(place), 1);
    for (const [talk, travel] of [[1, 0], [0, 1], [0.6, 0.4]]) {
      const width = widthFor(seconds, talk, travel);
      for (const place of CROSSINGS) assert.ok(Math.abs(width(place) - 1) < 0.02, `crossing ${place}: ${width(place)}`);
      for (const place of [0, 1]) assert.ok(width(place) < 1.25, `end ${place}: ${width(place)}`);
      for (const place of places) assert.ok(width(place) > 0.5 && width(place) < 1.7, `${place}: ${width(place)}`);
    }
  }
  assert.ok(CROSSINGS[0] > 0.3 && CROSSINGS[0] < 0.45 && CROSSINGS[1] > 0.7 && CROSSINGS[1] < 0.9, `${CROSSINGS}`);
});

test('the ribbon rests on the mark, and its still drawings (reduced motion) show their state', () => {
  const ribbon = fs.readFileSync(new URL('../components/VoiceRibbon.js', import.meta.url), 'utf8');
  assert.match(ribbon, /AT_REST = markOutline\(\)/);
  const still = Object.fromEntries([...ribbon.matchAll(/(\w+): \{ talk: ([\d.]+), travel: ([\d.]+), seconds: ([\d.]+) \}/g)].map(([, name, ...values]) => [name, values.map(Number)]));
  const thickest = ([talk, travel, seconds]) => Math.max(...places.map(widthFor(seconds, talk, travel)));
  assert.deepEqual(Object.keys(still).sort(), ['hear', 'off', 'speak', 'think']);
  assert.equal(thickest(still.off), 1);
  assert.ok(thickest(still.think) > 1.35, `think: ${thickest(still.think)}`);
  assert.ok(thickest(still.speak) > thickest(still.hear) && thickest(still.hear) > 1.1);
});
