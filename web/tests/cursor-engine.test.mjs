// Cordia's cursor: the real executor (lib/cursorEngine.mjs) driven with stand-in elements. The browser runs the
// same executor in tests/qa/cursor-check.cjs on the real app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createExecutor, clickable, WENT_STRAIGHT } from '../lib/cursorEngine.mjs';
import { WAIT_TARGETS, WAIT_TARGET_PATTERNS, allWaitIds } from '../lib/agentTargets.mjs';
import { motionProfile, typingPlan, typingTotal, moveDuration, TIMING, pillPlacement, arcControl, overshootPoint, ease, distance } from '../lib/cursorMotion.mjs';

class FakeEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } }
const WIN = { MouseEvent: FakeEvent, PointerEvent: FakeEvent, InputEvent: FakeEvent, Event: FakeEvent };

function element(attrs = {}, { onClick, onEvent, tagName = 'BUTTON', rect = { left: 100, top: 100, width: 40, height: 40 } } = {}) {
  const el = {
    attrs: { ...attrs }, events: [], isConnected: true, disabled: false, tagName, value: '', rectValue: rect,
    getAttribute: name => (name in el.attrs ? el.attrs[name] : null),
    hasAttribute: name => name in el.attrs,
    setAttribute: (name, value) => { el.attrs[name] = value; },
    removeAttribute: name => { delete el.attrs[name]; },
    dispatchEvent(event) { el.events.push(event.type); onEvent?.(event, el); if (event.type === 'click') onClick?.(el); return true; },
    focus() { el.events.push('focus'); },
  };
  return el;
}

// A page of stand-in elements, a clock that moves only when the executor waits, and a view that records.
function harness(elements = [], options = {}) {
  let now = 0;
  const shown = new Set(elements);
  const log = { opened: 0, misses: [], captions: [], announced: [], moves: 0, jumps: 0, rings: 0, turns: 0, sounds: 0 };
  const env = {
    win: WIN,
    find: id => [...shown].find(el => el.getAttribute('data-agent-target') === id || el.getAttribute('data-agent-wait') === id) || (options.find ? options.find(id) : null),
    rect: el => { const r = el.rectValue; return { ...r, right: r.left + r.width, bottom: r.top + r.height }; },
    viewport: () => ({ width: 1440, height: 900 }),
    scrollIntoView: async () => {},
    sleep: async ms => { now += ms; await Promise.resolve(); },
    now: () => now,
    start: () => ({ x: 700, y: 850 }),
    page: () => '/home',
    announce: text => log.announced.push(text),
    sound: () => { log.sounds += 1; },
    logMiss: info => log.misses.push(info),
    view: {
      appear() {}, begin() {},
      move: async ({ to, measure }) => { log.moves += 1; options.duringMove?.(); return measure() || to; },
      jump: () => { log.jumps += 1; },
      caption: (text, { waiting }) => log.captions.push(waiting ? '~' + text : text),
      ripple() {}, ring: () => { log.rings += 1; }, press() {}, turn: on => { if (on) log.turns += 1; }, finish() {}, hide() {},
    },
  };
  return { env, log, show: el => shown.add(el), hide: el => shown.delete(el), executor: createExecutor(env), open: () => { log.opened += 1; } };
}

const CLICK = ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click'];
const POINTER = /^(pointer|mouse|click|focus)/;

test('cursor engine: walks every step on the real elements, in order, each with a full press and click', async () => {
  const order = [];
  const h = harness();
  const guide = element({ 'data-agent-target': 'guide.tab.learn' }, { onClick: () => order.push('learn') });
  const row = element({ 'data-agent-target': 'guide.row:g1' }, { onClick: () => { order.push('row'); h.show(guide); } });
  const tab = element({ 'data-agent-target': 'class.tab.guides' }, { onClick: () => { order.push('tab'); h.show(row); } });
  const cls = element({ 'data-agent-target': 'sidebar.class:c1' }, { onClick: () => { order.push('class'); h.show(tab); } });
  h.show(cls);
  const steps = [{ target: 'sidebar.class:c1', caption: 'Opening your class' }, { target: 'class.tab.guides', caption: 'Opening Guides' }, { target: 'guide.row:g1', caption: 'Opening your guide' }, { target: 'guide.tab.learn', caption: 'Opening Learn' }];
  const result = await h.executor.walk({ steps, open: h.open, tool: 'learn' });
  assert.equal(result.status, 'done');
  assert.deepEqual(order, ['class', 'tab', 'row', 'learn']);
  for (const el of [cls, tab, row, guide]) assert.deepEqual(el.events.filter(type => CLICK.includes(type)), CLICK, 'a press, focus, release and click');
  assert.ok(cls.events.indexOf('pointerover') < cls.events.indexOf('pointerdown'), 'it hovers before it presses');
  assert.equal(h.log.opened, 0, 'the app\'s own clicks opened it: no jump');
  assert.deepEqual(result.done, steps.map(step => step.caption));
  assert.deepEqual(h.log.announced, ['Cordia: opening your class', 'Cordia: opening Guides', 'Cordia: opening your guide', 'Cordia: opening Learn'], 'one polite line per caption');
  assert.equal(h.log.sounds, 4);
});

// Non-negotiable 2 (Jude): "a test drives the real executor at every WAIT_TARGETS id and asserts no click or pointer
// event is dispatched on it" (every fixed id and every pattern instance with keys, plus a sample id for the open ones).
function everyWaitId() {
  const ids = new Set(allWaitIds());
  for (const item of WAIT_TARGET_PATTERNS) if (!item.keys) ids.add(item.pattern.replace(/<[^>]+>$/, 'sample'));
  for (const item of WAIT_TARGETS) ids.add(item.id);
  return [...ids];
}

test('never the student\'s turn: at every WAIT_TARGETS id the executor dispatches no click and no pointer event', async () => {
  const ids = everyWaitId();
  assert.ok(ids.length >= 25, `${ids.length} ids`);
  for (const id of ids) {
    // Reached as a step (a path that leads there), and reached as a turn after a click (Record's consent and microphone).
    const wait = element({ 'data-agent-wait': id });
    const h = harness([wait]);
    const result = await h.executor.walk({ steps: [{ target: id, caption: 'Opening it' }], open: h.open });
    h.executor.stop();
    assert.equal(result.status, 'turn', id);
    assert.deepEqual(wait.events.filter(type => POINTER.test(type)), [], `${id}: no event on a point-only control`);
    assert.equal(h.log.opened, 0);
    assert.ok(h.log.turns >= 1 && h.log.captions.some(text => text.startsWith('~Your turn')), `${id}: it points and waits`);

    const after = element({ 'data-agent-wait': id });
    const start = element({ 'data-agent-target': 'record.start' });
    const h2 = harness([start, after]);
    const turn = await h2.executor.walk({ steps: [{ target: 'record.start', caption: 'Starting the recording', turn: [id] }], open: h2.open });
    assert.equal(turn.status, 'turn', id);
    assert.deepEqual(after.events, [], `${id}: no event after the click either`);
  }
});

test('never the student\'s turn: an element with both attributes, with neither, or that turns point-only between aim and click is never clicked', async () => {
  const both = element({ 'data-agent-target': 'record.start', 'data-agent-wait': 'wait.record.mic' });
  let h = harness([both]);
  assert.equal((await h.executor.walk({ steps: [{ target: 'record.start', caption: 'Starting the recording' }], open: h.open })).status, 'turn');
  assert.deepEqual(both.events, []);

  const plain = element({});
  h = harness([], { find: () => plain });
  const result = await h.executor.walk({ steps: [{ target: 'rail.more', caption: 'Opening More tools' }], open: h.open, tool: 'record' });
  assert.equal(result.status, 'missed');
  assert.deepEqual(plain.events, [], 'unregistered: never clicked, not even hovered');
  assert.equal(h.log.opened, 1, 'it went straight there instead');
  assert.equal(clickable(plain, { target: 'rail.more' }), false);

  // Gains data-agent-wait while the pointer is on its way.
  const turning = element({ 'data-agent-target': 'record.start' });
  h = harness([turning], { duringMove: () => { turning.removeAttribute('data-agent-target'); turning.setAttribute('data-agent-wait', 'wait.record.mic'); } });
  assert.equal((await h.executor.walk({ steps: [{ target: 'record.start', caption: 'Starting the recording' }], open: h.open })).status, 'turn');
  assert.deepEqual(turning.events.filter(type => POINTER.test(type)), []);

  // Gains it during the hover, after the aim: the press and the click never come.
  const late = element({ 'data-agent-target': 'record.start' }, { onEvent: (event, el) => { if (event.type === 'mousemove') el.setAttribute('data-agent-wait', 'wait.record.mic'); } });
  h = harness([late]);
  await h.executor.walk({ steps: [{ target: 'record.start', caption: 'Starting the recording' }], open: h.open });
  assert.ok(!late.events.includes('pointerdown') && !late.events.includes('click'), late.events.join(' '));

  // A control that would build (data-agent-builds) is not clicked by an open.
  const builds = element({ 'data-agent-target': 'guide.tab.quiz', 'data-agent-builds': '' });
  h = harness([builds]);
  assert.equal((await h.executor.walk({ steps: [{ target: 'guide.tab.quiz', caption: 'Opening Quiz' }], open: h.open })).status, 'missed');
  assert.ok(!builds.events.includes('click'));
  // Its id must be the step's own id: an element found for another id is not clicked.
  assert.equal(clickable(element({ 'data-agent-target': 'rail.learn' }), { target: 'rail.quiz' }), false);
});

test('a missing target: after 3 seconds it goes straight there, says so, logs the miss and clicks nothing else', async () => {
  const other = element({ 'data-agent-target': 'rail.quiz' });
  const h = harness([other]);
  const result = await h.executor.walk({ steps: [{ target: 'rail.learn', caption: 'Opening Learn' }], open: h.open, tool: 'learn' });
  assert.equal(result.status, 'missed');
  assert.equal(h.log.opened, 1);
  assert.deepEqual(h.log.misses, [{ target: 'rail.learn', page: '/home', tool: 'learn' }]);
  assert.equal(h.log.captions.at(-1), WENT_STRAIGHT);
  assert.deepEqual(other.events, []);
  assert.ok(h.env.now() >= TIMING.waitForTarget, 'it waited the 3 seconds');
});

test('stopping mid-run: nothing after the current step happens, and it says where it stopped and what was done', async () => {
  const h = harness();
  const second = element({ 'data-agent-target': 'class.tab.guides' });
  const first = element({ 'data-agent-target': 'sidebar.class:c1' }, { onClick: () => { h.show(second); h.executor.stop('key'); } });
  h.show(first);
  const result = await h.executor.walk({ steps: [{ target: 'sidebar.class:c1', caption: 'Opening your class' }, { target: 'class.tab.guides', caption: 'Opening Guides' }], open: h.open });
  assert.equal(result.status, 'stopped');
  assert.equal(result.reason, 'key');
  assert.deepEqual(result.done, ['Opening your class']);
  assert.deepEqual(second.events, [], 'the next step never ran');
  assert.equal(h.log.opened, 0, 'and nothing jumped there either');
  assert.equal(h.executor.running, false);
});

test('stopping during the move: the click never comes', async () => {
  let h;
  const target = element({ 'data-agent-target': 'rail.learn' });
  h = harness([target], { duringMove: () => h.executor.stop('click') });
  const result = await h.executor.walk({ steps: [{ target: 'rail.learn', caption: 'Opening Learn' }], open: h.open });
  assert.equal(result.status, 'stopped');
  assert.deepEqual(target.events, []);
});

test('Fast, Instant, demo and reduced motion', async () => {
  const normal = motionProfile();
  const fast = motionProfile({ speed: 'fast' });
  assert.equal(moveDuration(2000, fast), moveDuration(2000, normal) / 2);
  assert.equal(fast.hover, 80);
  assert.equal(fast.overshoot, false);
  assert.equal(fast.trail, false);
  assert.equal(motionProfile({ speed: 'instant' }).trail, false);
  const demo = motionProfile({ demo: true });
  assert.equal(moveDuration(500, demo), Math.round(moveDuration(500, normal) * 1.6));
  assert.equal(demo.overshoot, false);
  assert.equal(motionProfile({ touch: true }).hover, 0, 'phones skip the hover');
  const reduced = motionProfile({ reduced: true });
  assert.deepEqual([reduced.glide, reduced.trail, reduced.overshoot], [false, false, false]);
  // Reduced motion: it appears beside each target (no glide), the ring shows, then it clicks.
  const target = element({ 'data-agent-target': 'rail.learn' });
  const h = harness([target]);
  await h.executor.walk({ steps: [{ target: 'rail.learn', caption: 'Opening Learn' }], open: h.open, settings: { reduced: true } });
  assert.equal(h.log.moves, 0);
  assert.equal(h.log.jumps, 1);
  assert.equal(h.log.rings, 1);
  assert.ok(target.events.includes('click'));
  // Phones: a tap, no hover events.
  const tap = element({ 'data-agent-target': 'tabbar.library' });
  const p = harness([tap]);
  await p.executor.walk({ steps: [{ target: 'tabbar.library', caption: 'Opening Library' }], open: p.open, settings: { touch: true } });
  assert.ok(!tap.events.includes('pointerover') && tap.events.includes('click'));
  // Captions off: nothing is announced and the pill shows no caption, but the student's turn is still said.
  const quiet = harness([element({ 'data-agent-target': 'rail.learn' })]);
  await quiet.executor.walk({ steps: [{ target: 'rail.learn', caption: 'Opening Learn' }], open: quiet.open, settings: { captions: false } });
  assert.deepEqual(quiet.log.announced, []);
});

test('the motion numbers', () => {
  assert.equal(moveDuration(0), 350);
  assert.equal(moveDuration(5000), 700);
  assert.ok(moveDuration(400) > 350 && moveDuration(400) < 700);
  assert.ok(ease(0.25) > 0.6 && ease(0.5) > 0.9 && ease(0.5) < 1 && ease(0) === 0 && ease(1) === 1, "fast start, soft landing");
  const from = { x: 0, y: 0 }, to = { x: 400, y: 0 };
  const control = arcControl(from, to, 1, 0);
  assert.ok(Math.abs(control.y) >= 400 * 0.08 - 0.01 && Math.abs(control.y) <= 400 * 0.14 + 0.01, 'a gentle curve, never a straight line');
  assert.ok(Math.sign(arcControl(from, to, -1, 0).y) !== Math.sign(control.y), 'a fresh side each move');
  assert.ok(Math.abs(distance(overshootPoint(from, to, 5), to) - 5) < 1e-9);
  // The pill: 14px right and 18px below the tip; flipped at the right and bottom edges.
  assert.deepEqual(pillPlacement({ x: 100, y: 100 }, { width: 120, height: 28 }, { width: 1440, height: 900 }), { x: 114, y: 118, flipX: false, flipY: false });
  const edge = pillPlacement({ x: 1400, y: 890 }, { width: 120, height: 28 }, { width: 1440, height: 900 });
  assert.ok(edge.flipX && edge.flipY && edge.x + 120 <= 1400 && edge.y + 28 <= 890);
});

test('typing: 25ms a character up to 60, faster the longer it is, never more than about 2.5 seconds', async () => {
  assert.equal(typingTotal(typingPlan(60)), 60 * 25);
  assert.ok(typingPlan(60).every(tick => tick.chars === 1 && tick.delay === 25));
  let last = 25;
  for (const n of [61, 80, 120, 200, 375, 600, 1000, 5000]) {
    const plan = typingPlan(n);
    assert.equal(plan.reduce((sum, tick) => sum + tick.chars, 0), n);
    const perChar = typingTotal(plan) / n;
    assert.ok(perChar <= last + 1e-9, `${n}: ${perChar}ms a character`);
    assert.ok(typingTotal(plan) <= 2500 + 1e-6, `${n}: ${typingTotal(plan)}ms`);
    last = perChar;
  }
  assert.ok(typingPlan(1000)[0].chars > 1, 'several characters land per frame');
  // Through real input events, one per tick.
  const field = element({ 'data-agent-target': 'library.search' }, { tagName: 'INPUT' });
  const h = harness([field]);
  await h.executor.walk({ steps: [{ target: 'library.search', caption: 'Searching', text: 'cell biology' }], open: h.open });
  assert.equal(field.value, 'cell biology');
  assert.equal(field.events.filter(type => type === 'input').length, 12);
});

test('parking beside a build button: it waits, breathing, until released', async () => {
  const button = element({ 'data-agent-target': 'practice.generate' });
  const h = harness([button]);
  const parked = h.executor.park(button, 'Making practice problems');
  await Promise.resolve();
  assert.equal(h.executor.running, true);
  h.executor.release();
  await parked;
  assert.equal(h.executor.running, false);
  assert.deepEqual(button.events, [], 'parking never presses anything');
  assert.ok(h.log.captions.includes('~Making practice problems'));
});
