// Cordia's cursor: the executor (docs/redesign/AGENT-CURSOR.md, "It really clicks through the app" and "The student
// stays in charge"). It walks a path from lib/agentPaths.mjs through the real app: for each step it waits for the
// registered element, moves the pointer there, hovers, and dispatches real pointer and click events ON THAT
// ELEMENT, so the app's own handlers, state, saving, limits and focus rules run as they do for a person.
//
// The click rule (non-negotiable 2) lives in clickable() below and is checked again immediately before every
// pointerdown and every click: only an element with data-agent-target equal to the step's id, no data-agent-wait,
// no data-agent-builds, still in the page and enabled. A data-agent-wait element is only pointed at: no pointer,
// mouse or click event is ever dispatched on it. An element with neither attribute is never clicked.
//
// It never finds anything by CSS selector or text: env.find(id) looks up the registered id only.
//
// The DOM, timers and the drawing are injected (env), so web/tests/cursor-engine.test.mjs drives this same executor
// with stand-in elements and lib/agentCursor.js drives it in the browser.

import { agentAction } from './agentTargets.mjs';
import { TURN_CAPTIONS, caption as cleanCaption } from './agentPaths.mjs';
import { TIMING, aimPoint, distance, moveDuration, motionProfile, offScreen, typingPlan } from './cursorMotion.mjs';

export const WENT_STRAIGHT = 'Went straight there';

// May the cursor click this element for this step? (Checked at aim time and again right before each event.)
export function clickable(element, step) {
  if (!element || element.isConnected === false) return false;
  if (agentAction(element) !== 'click') return false; // point-only (data-agent-wait) or unregistered: never
  if (element.getAttribute('data-agent-target') !== step.target) return false;
  if (typeof element.hasAttribute === 'function' && element.hasAttribute('data-agent-builds') && !step.builds) return false;
  if (element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
  return true;
}

class Stopped extends Error {}

// env: {
//   find(id) -> element | null       the registered element (data-agent-target or data-agent-wait equal to id), shown
//   rect(element) -> { left, top, width, height, right, bottom }
//   viewport() -> { width, height }
//   scrollIntoView(element) -> Promise  smooth scroll; the view rides along (env.view.follow)
//   sleep(ms) -> Promise, now() -> ms
//   win: the window (for PointerEvent / MouseEvent / InputEvent constructors)
//   view: { appear(point), move({ from, to, measure, duration, overshoot }) -> Promise<point>, jump(point),
//           caption(text, { waiting }), ripple(point), ring(element), press(element, on), turn(on), finish(), hide() }
//   announce(text), sound(), logMiss({ target, page, tool }), page() -> string
//   start() -> point                  where the pointer appears (the message box)
// }
export function createExecutor(env) {
  let run = null; // { stopped, reason }

  const check = () => { if (run?.stopped) throw new Stopped(); };
  const sleep = async ms => { if (ms > 0) await env.sleep(ms); check(); };

  function fire(element, type, point, { touch = false } = {}) {
    const win = env.win || {};
    const pointer = type.startsWith('pointer');
    const Ctor = (pointer ? win.PointerEvent || win.MouseEvent : win.MouseEvent) || win.Event;
    const down = type === 'pointerdown' || type === 'mousedown';
    element.dispatchEvent(new Ctor(type, {
      bubbles: !/enter$|leave$/.test(type), cancelable: true, composed: true, view: win.window || undefined,
      clientX: point.x, clientY: point.y, screenX: point.x, screenY: point.y, button: 0, buttons: down ? 1 : 0,
      detail: type === 'click' || down || type === 'mouseup' || type === 'pointerup' ? 1 : 0,
      pointerId: 1, pointerType: touch ? 'touch' : 'mouse', isPrimary: true, width: 1, height: 1, pressure: down ? 0.5 : 0,
    }));
  }

  // Wait for the step's element to be there and enabled (up to 3s), across page loads and panes opening.
  async function waitFor(id, ms = TIMING.waitForTarget) {
    const until = env.now() + ms;
    for (;;) {
      check();
      const element = env.find(id);
      if (element && (agentAction(element) === 'point' || (!element.disabled && element.getAttribute('aria-disabled') !== 'true'))) return element;
      if (env.now() >= until) return null;
      await sleep(50);
    }
  }

  let at = null;
  async function moveTo(element, profile) {
    if (offScreen(env.rect(element), env.viewport())) await env.scrollIntoView(element);
    check();
    const measure = () => (element.isConnected === false ? null : aimPoint(env.rect(element)));
    const to = measure();
    if (!to) return null;
    if (!at) { at = env.start ? env.start() : to; env.view.appear(at); }
    if (!profile.glide) {
      // Reduced motion: no glide, no trail, no overshoot; it appears beside the target with a short fade.
      env.view.jump(to);
      at = to;
      await sleep(TIMING.reducedFade);
      return to;
    }
    const duration = moveDuration(distance(at, to), profile);
    at = await env.view.move({ from: at, to, measure, duration, overshoot: profile.overshoot, arcJitter: profile.arcJitter, trail: profile.trail });
    check();
    return at;
  }

  function say(text, waiting = false) {
    env.view.caption(text, { waiting });
    if (text) env.announce('Cordia: ' + text.charAt(0).toLowerCase() + text.slice(1));
  }

  // The student's turn on a point-only control: move there, say what to press, and wait until it is done (the
  // control goes away or turns clickable) or the student acts. Never a single event on it.
  async function studentsTurn(element, id, profile) {
    say(cleanCaption(TURN_CAPTIONS[id] || 'Your turn'), true);
    await moveTo(element, profile);
    env.view.turn(true);
    run.turn = true; // the student's own click here is their turn, not a stop
    const until = env.now() + 120000;
    while (env.now() < until && !run.stopped && element.isConnected !== false && agentAction(element) === 'point') await env.sleep(100);
    env.view.turn(false);
  }

  // One click, as a person makes it: hover (where there is hover), press, release, click. The rule is checked
  // before the first event and again before the press and the click.
  async function click(element, step, point, profile) {
    if (!clickable(element, step)) return false;
    if (profile.hoverEvents) {
      for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) fire(element, type, point);
      await sleep(profile.hover);
    }
    if (!clickable(element, step)) return false;
    env.view.press(element, true);
    fire(element, 'pointerdown', point, profile);
    fire(element, 'mousedown', point, profile);
    // A mouse press focuses what it pressed (so a screen reader follows the clicks), but as a pointer, never a keyboard:
    // focusVisible false, so no :focus-visible ring. It never takes focus from a field the student is in, unless the
    // click's own target is a field (env.mayFocus; lib/agentCursor.js).
    if (!env.mayFocus || env.mayFocus(element)) {
      try { element.focus?.({ preventScroll: true, focusVisible: false }); } catch { /* not focusable */ }
    }
    env.view.ripple(point);
    env.sound();
    await sleep(TIMING.press);
    env.view.press(element, false);
    if (!clickable(element, step)) return false;
    fire(element, 'pointerup', point, profile);
    fire(element, 'mouseup', point, profile);
    if (!clickable(element, step)) return false;
    fire(element, 'click', point, profile);
    if (profile.hoverEvents) for (const type of ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']) fire(element, type, point);
    return true;
  }

  // Typing (item 6): click the field first (a step), then each character through real input events.
  async function type(element, text) {
    const win = env.win || {};
    const proto = element.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement?.prototype : win.HTMLInputElement?.prototype;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
    let written = 0;
    for (const tick of typingPlan(text.length)) {
      await sleep(tick.delay);
      const chars = text.slice(written, written + tick.chars);
      written += tick.chars;
      const next = (element.value || '') + chars;
      if (setter) setter.call(element, next); else element.value = next;
      const Input = win.InputEvent || win.Event;
      element.dispatchEvent(new Input('input', { bubbles: true, inputType: 'insertText', data: chars }));
    }
  }

  // run({ steps, open, tool, profile, captions }) -> { status: 'done' | 'stopped' | 'missed' | 'turn', done, at }
  async function walk({ steps, open, tool = '', settings = {}, arrive }) {
    const profile = motionProfile(settings);
    const me = { stopped: false, reason: '', turn: false };
    run = me;
    at = null;
    const done = [];
    let current = '';
    const captionsOn = settings.captions !== false;
    const show = (text, waiting) => say(captionsOn || waiting ? text : '', waiting);
    try {
      env.view.begin?.(profile);
      for (const step of steps) {
        current = step.caption;
        show(step.caption);
        const element = await waitFor(step.target);
        if (!element) return miss(step);
        // A page that just opened is still drawing: the glide waits for a few calm frames (at most 600ms) so it never stutters.
        if (env.settle) await env.settle();
        if (agentAction(element) === 'point') { await studentsTurn(element, step.target, profile); return finish('turn'); }
        const point = await moveTo(element, profile);
        if (!point) return miss(step);
        if (!profile.glide) { env.view.ring(element); await sleep(TIMING.ripple); }
        // Re-read at click time: an element that turned point-only (or went away) since the aim is never clicked.
        if (agentAction(element) === 'point') { await studentsTurn(element, step.target, profile); return finish('turn'); }
        if (!(await click(element, step, point, profile))) return miss(step);
        done.push(step.caption);
        if (step.text) await type(element, step.text);
        if (step.turn) {
          const until = env.now() + TIMING.turnWatch;
          while (env.now() < until) {
            const waiting = step.turn.map(id => [id, env.find(id)]).find(([, found]) => found && agentAction(found) === 'point');
            if (waiting) { await studentsTurn(waiting[1], waiting[0], profile); return finish('turn'); }
            await sleep(100);
          }
        }
      }
      if (arrive && !(await arrive())) { open(); show(WENT_STRAIGHT); env.logMiss({ target: '(arrival)', page: env.page(), tool }); return finish('missed'); }
      return finish('done');
    } catch (error) {
      if (error instanceof Stopped) return { status: 'stopped', done, at: current, reason: me.reason };
      throw error;
    } finally {
      if (run === me) run = null;
      env.view.finish(me.stopped);
    }

    // A target that never appears: straight to the destination, and the miss is logged. Never something else instead.
    function miss(step) {
      env.logMiss({ target: step.target, page: env.page(), tool });
      open();
      show(WENT_STRAIGHT);
      return finish('missed');
    }
    function finish(status) { return { status, done, at: current }; }
  }

  // Parked beside the button that started a build, breathing, until release() (item 7).
  async function park(element, text, profile = motionProfile()) {
    const me = { stopped: false, reason: '', released: false };
    run = me;
    at = null;
    try {
      say(cleanCaption(text), true);
      await moveTo(element, profile);
      env.view.turn(true);
      while (!me.stopped && !me.released) await env.sleep(100);
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    } finally {
      env.view.turn(false);
      if (run === me) run = null;
      env.view.finish(me.stopped);
    }
  }

  return {
    walk,
    park,
    // Any click, key press or Esc by the student (or Stop): nothing after the current step happens.
    stop(reason = 'stopped') { if (run && !run.stopped) { run.stopped = true; run.reason = reason; return true; } return false; },
    release() { if (run && 'released' in run) run.released = true; },
    get running() { return Boolean(run); },
    get studentsTurn() { return Boolean(run?.turn); },
  };
}
