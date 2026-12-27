// A wait longer than three seconds says what it is doing, without moving anything when the line appears.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadModule, mountComponent } from './helpers/component.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Just enough of React to run one hook.
function hook() {
  let state;
  let deps;
  let off;
  let effect;
  const react = {
    useState(initial) { state ??= initial; return [state, next => { state = next; }]; },
    useEffect(run, next) { if (!deps || next.some((value, i) => value !== deps[i])) effect = run; deps = next; },
  };
  const useAfter = loadModule('../lib/useAfter.js', { modules: { react } }).default;
  return (active, ms) => {
    const value = useAfter(active, ms);
    if (effect) { off?.(); off = effect(); effect = null; }
    return value;
  };
}

test('useAfter is false before the time is up, true after, and false once the wait ends', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const after = hook();
  assert.equal(after(true, 3000), false);
  t.mock.timers.tick(2999);
  assert.equal(after(true, 3000), false);
  t.mock.timers.tick(1);
  assert.equal(after(true, 3000), true);
  assert.equal(after(false, 3000), false);
  assert.equal(after(true, 3000), false, 'a new wait starts over');
});

test('the line has its space from the start and is announced politely', () => {
  for (const late of [false, true]) {
    const line = mountComponent('StepLine.js', { modules: { '../lib/useAfter': { __esModule: true, default: () => late } }, props: { text: 'Reading your files.' } });
    const nodes = line.all();
    const size = nodes.find(node => node.props.className === 'step-line-size');
    assert.deepEqual(size.children, ['Reading your files.'], 'the hidden copy holds the space');
    const live = nodes.find(node => node.props['aria-live'] === 'polite');
    assert.deepEqual(live.children, [late ? 'Reading your files.' : '']);
  }
  const source = read('components/StepLine.js');
  assert.match(source, /STEP_AFTER = 3000/);
  assert.match(source, /prefers-reduced-motion: reduce/);
});

test('the shared loaders carry the line, and the course file list uses them', () => {
  const loader = read('components/CordiaLoader.js');
  assert.match(loader, /step = `\$\{label\}…` \}/);
  assert.match(loader, /<StepLine text=\{step\} \/>/);
  const canvas = read('components/CanvasClasses.js');
  assert.match(canvas, /<SectionLoader height=\{120\}[^>]*step="/);
  assert.doesNotMatch(canvas, /function useAfter/);
});
