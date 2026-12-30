// Cordia's cursor: the real executor (lib/cursorEngine.mjs) driven with stand-in elements. The browser runs the
// same executor in tests/qa/cursor-check.cjs on the real app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createExecutor, clickable, openOnFailure, typeable, waitHolder, WENT_STRAIGHT } from '../lib/cursorEngine.mjs';
import { stopNote, resolvePath, RECORD_DESTINATION } from '../lib/agentPaths.mjs';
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
  const result = await h.executor.walk({ steps: [{ target: 'sidebar.more', caption: 'Opening More' }], open: h.open, tool: 'record' });
  assert.equal(result.status, 'missed');
  assert.deepEqual(plain.events, [], 'unregistered: never clicked, not even hovered');
  assert.equal(h.log.opened, 1, 'it went straight there instead');
  assert.equal(clickable(plain, { target: 'sidebar.more' }), false);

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
  assert.equal(clickable(element({ 'data-agent-target': 'guide.tab.learn' }), { target: 'guide.tab.quiz' }), false);
});

test('a genuinely missing target: after the 10 second ceiling it goes straight there, says so, logs the miss and clicks nothing else', async () => {
  const other = element({ 'data-agent-target': 'guide.tab.quiz' });
  const h = harness([other]);
  const result = await h.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h.open, tool: 'learn' });
  assert.equal(result.status, 'missed');
  assert.equal(h.log.opened, 1);
  assert.deepEqual(h.log.misses, [{ target: 'guide.tab.learn', page: '/home', tool: 'learn', reason: 'not found' }]);
  assert.equal(h.log.captions.at(-1), WENT_STRAIGHT);
  assert.deepEqual(other.events, []);
  assert.equal(TIMING.waitForTarget, 10000, 'the ceiling is generous: a slow page is not a miss');
  assert.ok(h.env.now() >= TIMING.waitForTarget, 'it waited the whole ceiling');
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
  const target = element({ 'data-agent-target': 'guide.tab.learn' });
  h = harness([target], { duringMove: () => h.executor.stop('click') });
  const result = await h.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h.open });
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
  const target = element({ 'data-agent-target': 'guide.tab.learn' });
  const h = harness([target]);
  await h.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h.open, settings: { reduced: true } });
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
  const quiet = harness([element({ 'data-agent-target': 'guide.tab.learn' })]);
  await quiet.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: quiet.open, settings: { captions: false } });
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
  const field = element({ 'data-agent-target': 'composer.input' }, { tagName: 'TEXTAREA' });
  const h = harness([field]);
  await h.executor.walk({ steps: [{ target: 'composer.input', caption: 'Writing', text: 'cell biology' }], open: h.open });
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

// ---- TU4a fix round 2 (review of 592978e2) ----

// H1: a stop at ANY await of a multi-step walk (scroll, settle, glide, hover, press, typing, the turn watch, the
// arrival wait) ends it there: no open, no further event or caption, status 'stopped', and the stop note is written.
test('H1: a stop swept into every await point of a multi-step walk opens nothing and does nothing more', async () => {
  function run(stopAt) {
    let count = 0;
    let after = null;
    const els = [
      element({ 'data-agent-target': 'sidebar.class:c1' }, { rect: { left: 100, top: 2000, width: 40, height: 40 } }),
      element({ 'data-agent-target': 'class.tab.guides' }),
      element({ 'data-agent-target': 'composer.input' }, { tagName: 'TEXTAREA' }),
    ];
    const h = harness(els);
    const snapshot = () => JSON.stringify({ events: els.map(el => el.events.length), captions: h.log.captions.length, misses: h.log.misses.length, opened: h.log.opened, announced: h.log.announced.length });
    const point = () => { count += 1; if (count === stopAt) { h.executor.stop('click'); after = snapshot(); } };
    const { env } = h;
    const sleep = env.sleep;
    env.sleep = async ms => { point(); return sleep(ms); };
    env.settle = async () => { point(); };
    env.scrollIntoView = async () => { point(); };
    const move = env.view.move;
    env.view.move = async options => { point(); return move(options); };
    const steps = [
      { target: 'sidebar.class:c1', caption: 'Opening your class' },
      { target: 'class.tab.guides', caption: 'Opening Guides', turn: ['wait.record.mic'] },
      { target: 'composer.input', caption: 'Writing', text: 'hello' },
    ];
    return h.executor.walk({ steps, open: h.open, arrive: async () => { point(); return true; } }).then(result => ({ result, count, after, end: snapshot(), h }));
  }
  const full = await run(Infinity);
  assert.equal(full.result.status, 'done');
  assert.ok(full.count > 20, `${full.count} await points`);
  for (let at = 1; at <= full.count; at++) {
    const { result, after, end, h } = await run(at);
    assert.equal(result.status, 'stopped', `stop at await ${at}`);
    assert.equal(result.reason, 'click');
    assert.equal(h.log.opened, 0, `stop at await ${at}: nothing opened`);
    assert.equal(end, after, `stop at await ${at}: no event, caption or miss after the stop`);
    assert.ok(stopNote(result, { kind: 'class' }).startsWith('Stopped while '), 'the note is written');
    assert.equal(h.executor.running, false);
  }
});

test('H1: a stop during the arrival wait (probe P1), and a miss after a stop, open nothing', async () => {
  const target = element({ 'data-agent-target': 'sidebar.library' });
  const h = harness([target]);
  const result = await h.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h.open,
    arrive: async ({ stopped }) => { h.executor.stop('click'); assert.equal(stopped(), true, 'arrive is told'); return false; } });
  assert.equal(result.status, 'stopped');
  assert.equal(h.log.opened, 0);
  assert.deepEqual(h.log.misses, []);
  assert.notEqual(h.log.captions.at(-1), WENT_STRAIGHT);
  // Stopped while waiting for a target that never comes: no fallback open either.
  let h2;
  h2 = harness([], { find: () => { h2.executor.stop('esc'); return null; } });
  const missed = await h2.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h2.open });
  assert.equal(missed.status, 'stopped');
  assert.equal(h2.log.opened, 0);
});

// M1: something over the aim point (a dialog's scrim, the phone's full-screen Tutor) means not clickable.
test('M1: a covered target is never pressed; it waits up to 3s for the cover to go, then misses', async () => {
  const target = element({ 'data-agent-target': 'sidebar.library' });
  const h = harness([target]);
  h.env.hitTest = () => false; // a scrim over it, forever
  const result = await h.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h.open });
  assert.equal(result.status, 'missed');
  assert.deepEqual(target.events.filter(type => POINTER.test(type)), [], 'not one event through the cover');
  assert.equal(h.log.opened, 1);
  assert.ok(h.env.now() >= TIMING.waitUncovered);
  // The cover goes after a second: it clicks then.
  const later = element({ 'data-agent-target': 'sidebar.library' });
  const h2 = harness([later]);
  h2.env.hitTest = (el, point) => { assert.ok(point && el === later); return h2.env.now() >= 1000; };
  const clicked = await h2.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h2.open });
  assert.equal(clicked.status, 'done');
  assert.ok(later.events.includes('click'));
  // Covered between the press and the click: the click never comes.
  let pressed = false;
  const third = element({ 'data-agent-target': 'sidebar.library' }, { onEvent: event => { if (event.type === 'pointerdown') pressed = true; } });
  const h3 = harness([third]);
  h3.env.hitTest = () => !pressed;
  const covered = await h3.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h3.open });
  assert.equal(covered.status, 'missed');
  assert.ok(third.events.includes('pointerdown') && !third.events.includes('click'));
});

// M2: the caller (lib/agentCursor.js walkDestination) stops a running walk with 'superseded' before reply 2.
test('M2: a walk superseded by the next reply opens nothing and writes no note (probe P7 order)', async () => {
  const first = element({ 'data-agent-target': 'sidebar.class:c1' });
  const h = harness([first]);
  const opens = [];
  const walk1 = h.executor.walk({ steps: [{ target: 'sidebar.class:c1', caption: 'Opening your class' }, { target: 'class.tab.guides', caption: 'Opening Guides' }], open: () => opens.push('reply 1') });
  await Promise.resolve();
  assert.equal(h.executor.running, true);
  h.executor.stop('superseded'); // reply 2 arrives
  const r1 = await walk1;
  assert.equal(r1.status, 'stopped');
  assert.equal(stopNote(r1, { kind: 'class' }), null, 'no "stopped" note for a reply that took over');
  const calendar = element({ 'data-agent-target': 'sidebar.calendar' });
  h.show(calendar);
  const r2 = await h.executor.walk({ steps: [{ target: 'sidebar.calendar', caption: 'Opening Calendar' }], open: () => opens.push('reply 2') });
  assert.equal(r2.status, 'done');
  assert.deepEqual(opens, [], 'reply 1 never opened its place');
  assert.ok(calendar.events.includes('click'));
});

// M3: a failure (not a stop) still opens the place, exactly once; a stop never does.
test('M3: openOnFailure opens exactly once on a failure, never on a stop, never twice', async () => {
  let opened = 0;
  const open = () => { opened += 1; };
  const failed = await openOnFailure(async () => { throw new Error('boom'); }, open);
  assert.equal(failed.status, 'error');
  assert.equal(opened, 1);
  opened = 0;
  await openOnFailure(async openOnce => { openOnce(); throw new Error('after a miss'); }, open);
  assert.equal(opened, 1, 'the miss already opened it: not again');
  opened = 0;
  const stopped = await openOnFailure(async () => ({ status: 'stopped', reason: 'click' }), open);
  assert.equal(stopped.status, 'stopped');
  assert.equal(opened, 0);
  // The executor rethrows a real failure (so the guard opens), but a stop that came first wins over it.
  const target = element({ 'data-agent-target': 'guide.tab.learn' });
  const h = harness([target]);
  h.env.view.move = async () => { throw new Error('view broke'); };
  await assert.rejects(h.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h.open }), /view broke/);
  assert.equal(h.executor.running, false);
  const h2 = harness([element({ 'data-agent-target': 'guide.tab.learn' })]);
  h2.env.view.move = async () => { h2.executor.stop('click'); throw new Error('view broke'); };
  const result = await h2.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h2.open });
  assert.equal(result.status, 'stopped');
});

// L1: Esc, a key or a click elsewhere during "Your turn" is a stop with its note; the student's own press on the
// control is the turn (no note).
test('L1: a stop during the student\'s turn ends the walk stopped, with the note', async () => {
  for (const reason of ['esc', 'key', 'click']) {
    const wait = element({ 'data-agent-wait': 'wait.record.mic' });
    let h;
    h = harness([wait], { find: () => null });
    const sleep = h.env.sleep;
    h.env.sleep = async ms => { if (h.executor.studentsTurn) { assert.equal(h.executor.turnElement, wait); h.executor.stop(reason); } return sleep(ms); };
    const result = await h.executor.walk({ steps: [{ target: 'wait.record.mic', caption: 'Starting the recording' }], open: h.open });
    assert.equal(result.status, 'stopped', reason);
    assert.equal(result.reason, reason);
    assert.match(stopNote(result, { kind: 'record' }), /^Stopped while starting the recording\./);
    assert.deepEqual(wait.events, []);
  }
  const wait = element({ 'data-agent-wait': 'wait.record.mic' });
  let h;
  h = harness([wait]);
  const sleep = h.env.sleep;
  h.env.sleep = async ms => { if (h.executor.studentsTurn) h.executor.stop('turn'); return sleep(ms); };
  const own = await h.executor.walk({ steps: [{ target: 'wait.record.mic', caption: 'Starting the recording' }], open: h.open });
  assert.equal(own.status, 'turn');
  assert.equal(stopNote(own, { kind: 'record' }), null);
});

// L4 (probe P2): a control that turns point-only between the press and the click is the student's turn.
test('L4: a control that turns point-only between press and click becomes the student\'s turn, not a miss', async () => {
  const control = element({ 'data-agent-target': 'record.start' }, { onEvent: (event, el) => { if (event.type === 'mouseup') { el.removeAttribute('data-agent-target'); el.setAttribute('data-agent-wait', 'wait.record.mic'); } } });
  let h;
  h = harness([control]);
  const sleep = h.env.sleep;
  h.env.sleep = async ms => { if (h.executor.studentsTurn) control.removeAttribute('data-agent-wait'); return sleep(ms); };
  const result = await h.executor.walk({ steps: [{ target: 'record.start', caption: 'Starting the recording' }], open: h.open });
  assert.equal(result.status, 'turn');
  assert.ok(!control.events.includes('click'));
  assert.deepEqual(h.log.misses, []);
  assert.equal(h.log.opened, 0);
  assert.ok(h.log.captions.some(text => text.startsWith('~')), 'it said what to press');
});

// L5 (probe P4): replaced by a new node with the same id mid-move: found again by id and clicked.
test('L5: a target re-rendered mid-move is found again by its id and clicked', async () => {
  const old = element({ 'data-agent-target': 'sidebar.library' });
  const fresh = element({ 'data-agent-target': 'sidebar.library' }, { rect: { left: 300, top: 120, width: 40, height: 40 } });
  let h;
  h = harness([old], { duringMove: () => { old.isConnected = false; h.hide(old); h.show(fresh); } });
  const result = await h.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h.open });
  assert.equal(result.status, 'done');
  assert.deepEqual(old.events, []);
  assert.ok(fresh.events.includes('click'));
  assert.equal(h.log.opened, 0);
  // Replaced after the last frame: waits for it by id (within the 3s), glides on, clicks.
  const a = element({ 'data-agent-target': 'sidebar.library' });
  const b = element({ 'data-agent-target': 'sidebar.library' }, { rect: { left: 400, top: 300, width: 40, height: 40 } });
  let h2;
  let moves = 0;
  h2 = harness([a], { duringMove: () => { moves += 1; } });
  const move = h2.env.view.move;
  let pending = false;
  h2.env.view.move = async options => { const point = await move(options); if (moves === 1) { a.isConnected = false; h2.hide(a); pending = true; } return point; };
  const sleep2 = h2.env.sleep;
  h2.env.sleep = async ms => { if (pending) { pending = false; h2.show(b); } return sleep2(ms); }; // back after one wait
  const later = await h2.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h2.open });
  assert.equal(later.status, 'done');
  assert.ok(b.events.includes('click'));
  assert.equal(moves, 2, 'a short glide on to the new node');
});

// L6 (probe P3): a registered target inside a point-only control (an ancestor with data-agent-wait) is the
// student's: never clicked, never a single event.
test('L6: a target inside a data-agent-wait ancestor is not clickable and becomes the student\'s turn', async () => {
  for (const id of allWaitIds()) {
    const dialog = element({ 'data-agent-wait': id });
    const inner = element({ 'data-agent-target': 'sidebar.library' });
    inner.parent = { getAttribute: () => null, parent: dialog };
    assert.equal(waitHolder(inner), dialog);
    assert.equal(clickable(inner, { target: 'sidebar.library' }), false, id);
    let h;
    h = harness([inner]);
    const sleep = h.env.sleep;
    h.env.sleep = async ms => { if (h.executor.studentsTurn) h.executor.stop('turn'); return sleep(ms); };
    const result = await h.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h.open });
    assert.equal(result.status, 'turn', id);
    assert.deepEqual(inner.events.filter(type => POINTER.test(type)), [], id);
    assert.deepEqual(dialog.events, [], id);
  }
});

// L7 (probe P12): typing only into the registered input target, and only while it is editable.
test('L7: typing goes only into composer.input while it is editable; anything else is refused', async () => {
  const button = element({ 'data-agent-target': 'sidebar.library' });
  const h = harness([button]);
  await h.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library', text: 'hi' }], open: h.open });
  assert.equal(button.value, '');
  assert.ok(!button.events.includes('input'));
  assert.equal(h.log.misses.at(-1).refused, 'not an input target');
  const search = element({ 'data-agent-target': 'library.search' }, { tagName: 'INPUT' });
  assert.equal(typeable(search, { target: 'library.search' }), false, 'a field, but not an input target');
  const box = element({ 'data-agent-target': 'composer.input' }, { tagName: 'TEXTAREA' });
  assert.equal(typeable(box, { target: 'composer.input' }), true);
  box.readOnly = true;
  assert.equal(typeable(box, { target: 'composer.input' }), false, 'read-only');
  box.readOnly = false;
  box.disabled = true;
  assert.equal(typeable(box, { target: 'composer.input' }), false, 'disabled');
  const div = element({ 'data-agent-target': 'composer.input' }, { tagName: 'DIV' });
  assert.equal(typeable(div, { target: 'composer.input' }), false, 'not editable');
});

// Round 3, L2 (reviewer N2): after a stop nothing opens, whatever throws on the way out.
test('L2: a stop followed by view.finish throwing opens nothing; openOnFailure checks the stop before opening', async () => {
  const target = element({ 'data-agent-target': 'guide.tab.learn' });
  const h = harness([target]);
  h.env.view.move = async () => { h.executor.stop('click'); return { x: 0, y: 0 }; };
  h.env.view.finish = () => { throw new Error('view gone'); };
  const token = {};
  let opened = 0;
  const result = await openOnFailure(() => h.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h.open, token }), () => { opened += 1; }, { stopped: () => Boolean(token.run?.stopped) });
  assert.equal(result.status, 'stopped');
  assert.equal(opened, 0, 'the throw from finish did not open the place');
  assert.equal(h.log.opened, 0);
  assert.equal(h.executor.running, false);
  assert.deepEqual(target.events, [], 'nothing was pressed');
  // A raw throw after a stop (any other path): the guard sees the stop and still opens nothing.
  let raw = 0;
  const thrown = await openOnFailure(async () => { throw new Error('late'); }, () => { raw += 1; }, { stopped: () => true });
  assert.equal(thrown.status, 'stopped');
  assert.equal(raw, 0);
  // Without a stop a failure still opens once (M3 unchanged).
  const failed = await openOnFailure(async () => { throw new Error('boom'); }, () => { raw += 1; }, { stopped: () => false });
  assert.equal(failed.status, 'error');
  assert.equal(raw, 1);
});

test('L2: view.finish throwing after a normal walk does not escape or leave the executor running', async () => {
  const target = element({ 'data-agent-target': 'guide.tab.learn' });
  const h = harness([target]);
  h.env.view.finish = () => { throw new Error('view gone'); };
  const result = await h.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h.open });
  assert.equal(result.status, 'done');
  assert.equal(h.executor.running, false);
});

// L4: the press focuses through env.focus when given (lib/agentCursor.js focusQuietly), so a browser that ignores
// focusVisible:false still shows no ring (the root attribute covers it).
test('L4: the click focuses through env.focus when the page supplies one', async () => {
  const target = element({ 'data-agent-target': 'guide.tab.learn' });
  const h = harness([target]);
  const focused = [];
  h.env.focus = el => focused.push(el);
  await h.executor.walk({ steps: [{ target: 'guide.tab.learn', caption: 'Opening Learn' }], open: h.open });
  assert.deepEqual(focused, [target]);
  assert.ok(!target.events.includes('focus'), 'not focused a second way');
});


// ---- TU4a-fix8 (Jude, 2026-12-11): the walk clicks every step; it never skips ahead on a slow page ----

// A page of stand-in elements where each step's target shows only after the click on the one before it, the way the
// real app opens a class, then its Guides tab, then the guide's row, then the tool's tab. `slow` holds each page's
// target back that many ms after the click that opens it (a class page that loads for seconds).
function chain(targets, { slow = 0, h = harness() } = {}) {
  const order = [];
  const els = targets.map(target => element({ 'data-agent-target': target }));
  els.forEach((el, i) => {
    el.dispatchEvent = event => {
      el.events.push(event.type);
      if (event.type !== 'click') return true;
      order.push(targets[i]);
      const next = els[i + 1];
      if (next) { const at = h.env.now() + slow; h.env.find = id => (h.env.now() >= at || id !== targets[i + 1] ? [...h.shownNow()].find(x => x.getAttribute('data-agent-target') === id) : null); h.show(next); }
      return true;
    };
  });
  h.shownNow = () => els.filter((_, i) => i === 0 || order.includes(targets[i - 1]));
  h.show(els[0]);
  return { h, order, els };
}

test('fix8: a page that loads for 6 seconds is waited for: every step is clicked, "Loading…" shows while it waits, and it never goes straight there', async () => {
  for (const slow of [0, 2000, 3500, 6000, 9000]) {
    const targets = ['sidebar.class:c1', 'class.tab.guides', 'guide.row:g1', 'guide.tab.learn'];
    const { h, order } = chain(targets, { slow });
    const steps = targets.map(target => ({ target, caption: 'Opening ' + target }));
    const result = await h.executor.walk({ steps, open: h.open, tool: 'learn' });
    assert.equal(result.status, 'done', `slow ${slow}`);
    assert.deepEqual(order, targets, `slow ${slow}: every step clicked, in order`);
    assert.equal(h.log.opened, 0, `slow ${slow}: it never jumped`);
    assert.deepEqual(h.log.misses, [], `slow ${slow}: no miss`);
    assert.ok(!h.log.captions.includes(WENT_STRAIGHT), `slow ${slow}`);
    if (slow >= 2000) {
      assert.ok(h.log.captions.includes('~Loading…'), `slow ${slow}: a visible Loading… caption while the page loads`);
      // And the step's own caption comes back before its click.
      const loading = h.log.captions.lastIndexOf('~Loading…');
      assert.ok(h.log.captions.slice(loading + 1).some(text => text.startsWith('Opening ')), 'the step caption returns');
    } else assert.ok(!h.log.captions.includes('~Loading…'), 'no Loading… flash for a page that is already there');
  }
});

test('fix8: a page slower than the ceiling is the only miss: it goes straight there, says so, and reports target, page and tool', async () => {
  const targets = ['sidebar.class:c1', 'class.tab.guides'];
  const { h, order } = chain(targets, { slow: TIMING.waitForTarget + 2000 });
  const result = await h.executor.walk({ steps: targets.map(target => ({ target, caption: 'Opening ' + target })), open: h.open, tool: 'learn' });
  assert.equal(result.status, 'missed');
  assert.deepEqual(order, ['sidebar.class:c1']);
  assert.equal(h.log.opened, 1);
  assert.equal(h.log.captions.at(-1), WENT_STRAIGHT);
  assert.deepEqual(h.log.misses, [{ target: 'class.tab.guides', page: '/home', tool: 'learn', reason: 'not found' }]);
});

test('fix8: a target hidden in a closed group is revealed by a real click on the group\'s own control, then clicked', async () => {
  const h = harness();
  const row = element({ 'data-agent-target': 'library.row:guide:g1' });
  const toggle = element({ 'data-agent-target': 'library.class-toggle:none', 'aria-expanded': 'false' }, { onClick: el => { el.setAttribute('aria-expanded', 'true'); h.show(row); } });
  h.show(toggle);
  const step = { target: 'library.row:guide:g1', caption: 'Opening your guide', reveal: ['library.misc', 'library.class-toggle:none'] };
  const result = await h.executor.walk({ steps: [step], open: h.open, tool: 'learn' });
  assert.equal(result.status, 'done');
  assert.ok(toggle.events.includes('click'), 'the group was opened with a real click');
  assert.ok(row.events.includes('click'), 'then the row was clicked');
  assert.equal(h.log.opened, 0);
  assert.deepEqual(h.log.misses, []);
  assert.equal(result.done.length, 2, 'the reveal is a step of the walk, ticked like any other');
});

test('fix8: a reveal control is clicked only when the target is not there, only while it is closed, and never a point-only one', async () => {
  // Target already there: the control is left alone (a toggle clicked now would close the group).
  let h = harness();
  const row = element({ 'data-agent-target': 'library.row:guide:g1' });
  const open = element({ 'data-agent-target': 'library.class-toggle:none', 'aria-expanded': 'true' });
  h.show(row); h.show(open);
  await h.executor.walk({ steps: [{ target: 'library.row:guide:g1', caption: 'Opening your guide', reveal: ['library.class-toggle:none'] }], open: h.open });
  assert.deepEqual(open.events.filter(type => POINTER.test(type)), [], 'an open group is not toggled');
  assert.ok(row.events.includes('click'));
  // Target absent and the control already open (so the page is just slow): it waits, never toggles, and the row comes.
  h = harness();
  const late = element({ 'data-agent-target': 'library.row:guide:g1' });
  const stillOpen = element({ 'data-agent-target': 'library.class-toggle:none', 'aria-expanded': 'true' });
  h.show(stillOpen);
  h.env.find = (find => id => (id === 'library.row:guide:g1' ? (h.env.now() > 4000 ? late : null) : find(id)))(h.env.find);
  const result = await h.executor.walk({ steps: [{ target: 'library.row:guide:g1', caption: 'Opening your guide', reveal: ['library.class-toggle:none'] }], open: h.open });
  assert.equal(result.status, 'done');
  assert.deepEqual(stillOpen.events.filter(type => POINTER.test(type)), [], 'an open group is not toggled while the page loads');
  // A point-only control is never a reveal.
  h = harness();
  const wait = element({ 'data-agent-wait': 'wait.record.mic', 'aria-expanded': 'false' });
  h.show(wait);
  const missed = await h.executor.walk({ steps: [{ target: 'library.row:guide:g1', caption: 'Opening your guide', reveal: ['wait.record.mic'] }], open: h.open });
  assert.equal(missed.status, 'missed');
  assert.deepEqual(wait.events.filter(type => POINTER.test(type)), []);
});

test('fix8: the walk ends only when the page has arrived: a slow arrival is waited for with Loading…, and only a page that never arrives is a miss', async () => {
  const target = element({ 'data-agent-target': 'sidebar.library' });
  const h = harness([target]);
  let arrivedAt = null;
  const result = await h.executor.walk({
    steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h.open,
    arrive: async ({ stopped, loading }) => { while (h.env.now() < 7000 && !stopped()) { loading?.(); await h.env.sleep(100); } arrivedAt = h.env.now(); return true; },
  });
  assert.equal(result.status, 'done');
  assert.ok(arrivedAt >= 7000);
  assert.ok(h.log.captions.includes('~Loading…'));
  assert.equal(h.log.opened, 0);
  assert.deepEqual(h.log.misses, []);
});

// Every path in lib/agentPaths.mjs, from every starting place: each step's target shows only after the click before it
// (a page opens, then its tab, then the row, then the tool's tab), and the pages load for 1 to 4 seconds. The executor
// must click every step's target, in order, with no jump and no "Went straight there". Fails on any skipped step.
test('fix8: for every path in agentPaths the executor clicks every step in order and never goes straight there', async () => {
  const G = 'a0000000-0000-4000-8000-000000000001', C = 'f0000000-0000-4000-8000-000000000001', OTHER = 'f0000000-0000-4000-8000-000000000009';
  const destinations = [
    ...['learn', 'flashcards', 'quiz', 'practice'].flatMap(tool => [C, OTHER, ''].map(classId => ({ kind: 'tool', tool, guideId: G, classId }))),
    ...[C, OTHER, ''].map(classId => ({ kind: 'guide', guideId: G, classId })),
    { kind: 'class', classId: C }, { kind: 'class', classId: OTHER },
    ...['library', 'calendar', 'progress', 'dashboard', 'assistant', 'week'].map(page => ({ kind: 'page', page })),
    RECORD_DESTINATION,
  ];
  const base = { query: {}, sidebarClassIds: [C], folded: false, tutorOpen: false };
  const places = [
    { ...base, pathname: '/home', layout: 'shell' }, { ...base, pathname: '/progress', layout: 'shell', folded: true },
    { ...base, pathname: '/folder/[id]', query: { id: C }, layout: 'shell' }, { ...base, pathname: '/guide/[id]', query: { id: G }, layout: 'shell' },
    { ...base, pathname: '/library', layout: 'shell' }, { ...base, pathname: '/dashboard', layout: 'phone', sidebarClassIds: [] },
    { ...base, pathname: '/dashboard', layout: 'phone', sidebarClassIds: [], tutorOpen: true }, { ...base, pathname: '/dashboard', layout: 'legacy', sidebarClassIds: [] },
  ];
  let walks = 0, steps = 0;
  for (const destination of destinations) for (const place of places) {
    const plan = resolvePath(destination, place);
    if (plan.direct) continue;
    const targets = plan.steps.map(step => step.target);
    const slow = 1000 + (walks % 4) * 1000; // 1 to 4 seconds
    const { h, order } = chain(targets, { slow });
    const result = await h.executor.walk({ steps: plan.steps, open: h.open, tool: destination.tool || destination.page || destination.kind });
    const where = `${destination.kind} ${destination.tool || destination.page || ''} class "${destination.classId ?? ''}" from ${place.pathname} (${place.layout})`;
    assert.equal(result.status, 'done', where);
    assert.deepEqual(order, targets, `${where}: every step clicked, in order`);
    assert.equal(h.log.opened, 0, `${where}: no jump`);
    assert.deepEqual(h.log.misses, [], `${where}: no miss`);
    assert.ok(!h.log.captions.includes(WENT_STRAIGHT), where);
    walks += 1; steps += targets.length;
  }
  assert.ok(walks >= 90 && steps >= 200, `${walks} walks, ${steps} steps`);
});

test('fix8: "Loading…" shows after 700ms and, once shown, stays at least 500ms (a page that lands just after never flashes it)', async () => {
  const h = harness();
  let clickedAt = 0;
  const el = element({ 'data-agent-target': 'class.tab.guides' }, { onClick: () => { clickedAt = h.env.now(); } });
  h.env.find = id => (id === 'class.tab.guides' && h.env.now() >= 800 ? el : null);
  const result = await h.executor.walk({ steps: [{ target: 'class.tab.guides', caption: 'Opening Guides' }], open: h.open });
  assert.equal(result.status, 'done');
  assert.ok(h.log.captions.includes('~Loading…'));
  assert.ok(clickedAt >= TIMING.loadingAfter + TIMING.loadingHold, `clicked at ${clickedAt}`);
  // A page already there shows no Loading… at all.
  const quick = harness([element({ 'data-agent-target': 'sidebar.library' })]);
  await quick.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: quick.open });
  assert.ok(!quick.log.captions.includes('~Loading…'));
});

test('cursor engine: a control scrolled out of its own list is scrolled to before the aim, though it is inside the window', async () => {
  for (const clipped of [true, false]) {
    let scrolled = 0;
    const row = element({ 'data-agent-target': 'sidebar.class:c9' });
    const h = harness([row]);
    h.env.clipped = () => clipped;
    h.env.scrollIntoView = async () => { scrolled += 1; };
    await h.executor.walk({ steps: [{ target: 'sidebar.class:c9', caption: 'Opening your class' }], open: h.open, arrive: async () => true });
    assert.equal(scrolled, clipped ? 1 : 0);
    assert.ok(row.events.includes('click'));
  }
});

test('voice mode (loadFirst): a link is pressed only once its page has loaded; a stop meanwhile opens nothing, and a page that never loads is passed by', async () => {
  const walkWith = async (ready, { stopAt = Infinity, loadFirst = true } = {}) => {
    const h = harness();
    const link = element({ 'data-agent-target': 'sidebar.library' });
    h.show(link);
    let asked = 0;
    h.env.ready = () => { asked += 1; return ready(h); };
    const wait = h.env.sleep;
    h.env.sleep = async ms => { await wait(ms); if (h.env.now() >= stopAt) h.executor.stop('superseded'); };
    const result = await h.executor.walk({ steps: [{ target: 'sidebar.library', caption: 'Opening Library' }], open: h.open, loadFirst });
    return { opened: h.log.opened, asked, clicked: link.events.includes('click'), status: result.status, reason: result.status === 'stopped' ? result.reason : '' };
  };
  const loadsAfter = ms => async h => { for (let turns = 0; h.env.now() < ms && turns < 5000; turns += 1) await null; return true; };
  assert.deepEqual(await walkWith(loadsAfter(2000)), { opened: 0, asked: 1, clicked: true, status: 'done', reason: '' });
  assert.deepEqual(await walkWith(loadsAfter(2000), { stopAt: 1000 }), { opened: 0, asked: 1, clicked: false, status: 'stopped', reason: 'superseded' });
  assert.deepEqual(await walkWith(async () => false), { opened: 1, asked: 1, clicked: false, status: 'missed', reason: '' });
  assert.deepEqual(await walkWith(async () => { throw new Error('gone'); }), { opened: 1, asked: 1, clicked: false, status: 'missed', reason: '' });
  assert.deepEqual(await walkWith(async () => false, { loadFirst: false }), { opened: 0, asked: 0, clicked: true, status: 'done', reason: '' }, 'a typed message walks as before');
});
