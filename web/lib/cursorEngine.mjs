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

import { INPUT_TARGETS, agentAction } from './agentTargets.mjs';
import { TURN_CAPTIONS, caption as cleanCaption } from './agentPaths.mjs';
import { TIMING, aimPoint, distance, moveDuration, motionProfile, offScreen, typingPlan } from './cursorMotion.mjs';

export const WENT_STRAIGHT = 'Went straight there';
export const LOADING = 'Loading…';

// The point-only control that holds this element: the element itself, or an ancestor with data-agent-wait (a
// registered button inside a confirm dialog that is the student's own). Walks parentElement in the browser and
// .parent on the test stand-ins.
export function waitHolder(element) {
  for (let node = element; node; node = node.parentElement ?? node.parent ?? null) {
    if (typeof node.getAttribute === 'function' && node.getAttribute('data-agent-wait')) return node;
  }
  return null;
}

// May the cursor click this element for this step? (Checked at aim time and again right before each event.)
export function clickable(element, step) {
  if (!element || element.isConnected === false) return false;
  if (agentAction(element) !== 'click') return false; // point-only (data-agent-wait) or unregistered: never
  if (waitHolder(element)) return false; // inside a point-only control: the student's, never the cursor's
  if (element.getAttribute('data-agent-target') !== step.target) return false;
  if (typeof element.hasAttribute === 'function' && element.hasAttribute('data-agent-builds') && !step.builds) return false;
  if (element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
  return true;
}

// Typing goes only into a registered input target that is an editable field (L7).
export function typeable(element, step) {
  if (!element || !INPUT_TARGETS.includes(step.target) || element.getAttribute?.('data-agent-target') !== step.target) return false;
  if (element.disabled || element.readOnly || element.getAttribute?.('aria-disabled') === 'true') return false;
  if (element.isContentEditable) return true;
  if (element.tagName === 'TEXTAREA') return true;
  return element.tagName === 'INPUT' && /^(text|search|)$/.test(String(element.type || '').toLowerCase());
}

class Stopped extends Error {}

// The caller's guard (M3): work(openOnce) may open the place itself; if it throws, the place opens anyway, and
// never twice. A stop never throws (walk returns 'stopped'), so a stopped run is never opened here.
// `stopped()` (optional) says whether the student stopped the run: then nothing opens, whatever threw (L2).
export async function openOnFailure(work, open, { stopped = () => false } = {}) {
  let opened = false;
  const openOnce = () => { if (opened) return; opened = true; open(); };
  try {
    return await work(openOnce);
  } catch (error) {
    if (stopped()) return { status: 'stopped', error };
    openOnce();
    return { status: 'error', error };
  }
}

// env: {
//   find(id) -> element | null       the registered element (data-agent-target or data-agent-wait equal to id), shown
//   rect(element) -> { left, top, width, height, right, bottom }
//   viewport() -> { width, height }
//   clipped(element) -> boolean      scrolled out of a list or pane that is itself on screen (optional)
//   scrollIntoView(element) -> Promise  smooth scroll; the view rides along (env.view.follow)
//   sleep(ms) -> Promise, now() -> ms
//   win: the window (for PointerEvent / MouseEvent / InputEvent constructors)
//   view: { appear(point), move({ from, to, measure, duration, overshoot }) -> Promise<point>, jump(point),
//           caption(text, { waiting }), ripple(point), ring(element), press(element, on), turn(on), finish(), hide() }
//   announce(text), sound(), logMiss({ target, page, tool, reason }), page() -> string
//   start() -> point                  where the pointer appears (the message box)
//   hitTest(element, point) -> bool   optional: is the point on this element, not on a layer over it (M1)
//   settle() -> Promise, mayFocus(element) -> bool, focus(element)   optional (lib/agentCursor.js)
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

  const usable = element => agentAction(element) === 'point' || (!element.disabled && element.getAttribute('aria-disabled') !== 'true');

  // A control that opens a collapsed place the target sits in (Library's closed class group, its Miscellaneous card):
  // registered, clickable, and reporting itself closed (aria-expanded="false"). One that is open, or not a plain
  // click target (point-only), is never a way in.
  function closedControl(ids) {
    for (const id of ids || []) {
      const control = env.find(id);
      if (control && agentAction(control) === 'click' && !waitHolder(control) && usable(control) && control.getAttribute('aria-expanded') === 'false') return control;
    }
    return null;
  }

  // Wait for the step's element to be there and enabled, across page loads and panes opening: up to TIMING.waitForTarget
  // (10s: a class page draws only after its guides, Canvas and chats have loaded). After TIMING.loadingAfter with nothing
  // yet, onLoading(true) says so ("Loading…"); onLoading(false) when it came. -> { element } | { reveal } | null.
  // `reveal` (the step's way in, ids): a closed control that has stood on the drawn page for TIMING.revealSettle with
  // the target still not there; the caller walks to it, clicks it, and waits again.
  async function waitFor(id, { ms = TIMING.waitForTarget, reveal = null, onLoading = null } = {}) {
    const started = env.now();
    const until = started + ms;
    let loading = false;
    let loadingAt = 0;
    // Once "Loading…" shows it stays at least TIMING.loadingHold, so a page that lands just after never flashes it (charles-ux-animation).
    const leave = async () => { if (!loading) return; const rest = loadingAt + TIMING.loadingHold - env.now(); if (rest > 0) await sleep(rest); onLoading?.(false); };
    let seen = null;
    let seenAt = 0;
    for (;;) {
      check();
      const element = env.find(id);
      if (element && usable(element)) { await leave(); return { element }; }
      if (reveal) {
        const control = closedControl(reveal);
        if (!control) seen = null;
        else if (control !== seen) { seen = control; seenAt = env.now(); } else if (env.now() - seenAt >= TIMING.revealSettle) { await leave(); return { reveal: control }; }
      }
      if (env.now() >= until) return null;
      if (onLoading && !loading && env.now() - started >= TIMING.loadingAfter) { loading = true; loadingAt = env.now(); onLoading(true); }
      await sleep(50);
    }
  }

  let at = null;
  let refusal = ''; // why the last click was refused (the miss's reason)
  // Move to the step's element. A target replaced by a new node with the same id (a re-render) is found again by
  // its id (L5): while gliding through measure(), and after the glide within the 3s wait, with a short glide on.
  // Returns { element, point } or null when it is gone.
  async function moveTo(id, element, profile) {
    let target = element;
    if (offScreen(env.rect(target), env.viewport()) || env.clipped?.(target)) await env.scrollIntoView(target);
    check();
    const measure = () => {
      if (target.isConnected === false) {
        const again = env.find(id);
        if (!again || again === target) return null;
        target = again;
      }
      return aimPoint(env.rect(target));
    };
    const to = measure();
    if (!to) return null;
    if (!at) { at = env.start ? env.start() : to; env.view.appear(at); }
    if (!profile.glide) {
      // Reduced motion: no glide, no trail, no overshoot; it appears beside the target with a short fade.
      env.view.jump(to);
      at = to;
      await sleep(TIMING.reducedFade);
      return { element: target, point: to };
    }
    const glide = async (from, end) => {
      at = await env.view.move({ from, to: end, measure, duration: moveDuration(distance(from, end), profile), overshoot: profile.overshoot, arcJitter: profile.arcJitter, trail: profile.trail });
      check();
    };
    await glide(at, to);
    if (target.isConnected === false) {
      const again = (await waitFor(id))?.element;
      if (!again) return null;
      target = again;
      const end = aimPoint(env.rect(target));
      if (distance(at, end) > 2) await glide(at, end);
    }
    return { element: target, point: at };
  }

  function say(text, waiting = false) {
    env.view.caption(text, { waiting });
    if (text) env.announce('Cordia: ' + text.charAt(0).toLowerCase() + text.slice(1));
  }

  // The student's turn on a point-only control (the element, or the dialog it sits in): move there, say what to
  // press, and wait until it is done (the control goes away or turns clickable) or the student acts. Never a single
  // event on it. The student's own press on it ends the turn (reason 'turn'); Esc, a key or a click elsewhere is a
  // stop like any other (lib/agentCursor.js onStudent), so the walk ends 'stopped' with its note.
  async function studentsTurn(element, profile) {
    const holder = waitHolder(element) || element;
    const id = holder.getAttribute('data-agent-wait') || '';
    say(cleanCaption(TURN_CAPTIONS[id] || 'Your turn'), true);
    const there = await moveTo(id, element, profile);
    const aim = there?.element || element;
    env.view.turn(true);
    run.turn = true; // the student's own click on it is their turn, not a stop
    run.turnElement = holder;
    const until = env.now() + 120000;
    while (env.now() < until && !run.stopped && aim.isConnected !== false && waitHolder(aim)) await env.sleep(100);
    env.view.turn(false);
    run.turn = false;
    run.turnElement = null;
    if (run.stopped && run.reason !== 'turn') throw new Stopped();
  }

  // Is the aim point on this element, not on something over it (a dialog's scrim, the phone's full-screen Tutor)?
  // Covered is not clickable: wait for it to clear, up to 3s, then it is a miss (M1). Without a hit test (the
  // unit stand-ins) it is always clear.
  async function uncovered(element, step, point) {
    if (!env.hitTest) return true;
    const until = env.now() + TIMING.waitUncovered;
    for (;;) {
      if (env.hitTest(element, point)) return true;
      if (env.now() >= until || !clickable(element, step)) return false;
      await sleep(50);
    }
  }

  // One click, as a person makes it: hover (where there is hover), press, release, click. The rule (and what is
  // under the pointer) is checked before the first event and again before the press and the click.
  // -> 'done' | 'miss' | 'turn' (it turned point-only on the way: the student's turn, L4).
  async function click(element, step, point, profile) {
    const gate = async () => {
      if (waitHolder(element)) return 'turn';
      if (!clickable(element, step)) { refusal = 'not clickable'; return 'miss'; }
      if (!(await uncovered(element, step, point))) { refusal = 'covered'; return 'miss'; }
      if (waitHolder(element)) return 'turn';
      if (clickable(element, step)) return '';
      refusal = 'not clickable';
      return 'miss';
    };
    let refused = await gate();
    if (refused) return refused;
    if (profile.hoverEvents) {
      for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) fire(element, type, point);
      await sleep(profile.hover);
      if ((refused = await gate())) return refused;
    }
    env.view.press(element, true);
    fire(element, 'pointerdown', point, profile);
    fire(element, 'mousedown', point, profile);
    // A mouse press focuses what it pressed (so a screen reader follows the clicks), but as a pointer, never a keyboard:
    // focusVisible false, so no :focus-visible ring. It never takes focus from a field the student is in, unless the
    // click's own target is a field (env.mayFocus; lib/agentCursor.js).
    if (!env.mayFocus || env.mayFocus(element)) {
      if (env.focus) env.focus(element);
      else try { element.focus?.({ preventScroll: true, focusVisible: false }); } catch { /* not focusable */ }
    }
    env.view.ripple(point);
    env.sound();
    try {
      await sleep(TIMING.press);
    } finally {
      env.view.press(element, false);
    }
    if (waitHolder(element)) return 'turn';
    if (!clickable(element, step)) { refusal = 'not clickable'; return 'miss'; }
    fire(element, 'pointerup', point, profile);
    fire(element, 'mouseup', point, profile);
    if ((refused = await gate())) return refused;
    fire(element, 'click', point, profile);
    if (profile.hoverEvents) for (const type of ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']) fire(element, type, point);
    return 'done';
  }

  // Typing (item 6): click the field first (a step), then each character through real input events. Only into a
  // registered input target that is editable (typeable()); a stop between characters ends it (sleep checks).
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

  // walk({ steps, open, tool, settings, arrive, loadFirst }) -> { status: 'done' | 'stopped' | 'missed' | 'turn', done, at, reason }
  // Every step is walked: the app's own navigation, one real click after another, however long a page takes to load
  // (up to TIMING.waitForTarget, with "Loading…" shown). A step may carry `reveal` (ids of a closed control that holds
  // its target) and `revealCaption`: if the target is not there but a closed control is, that control is clicked first.
  // A stop is checked after every await and before every open(): once the student stops it, nothing more happens
  // (no open, no event, no caption), and the status is 'stopped' (H1). arrive({ stopped, loading }) ends when the run
  // stops; it calls loading() when the destination is slow to arrive.
  // token (optional): token.run is this run, so the caller can ask afterwards whether the student stopped it.
  async function walk({ steps, open, tool = '', settings = {}, arrive, token, loadFirst = false }) {
    const profile = motionProfile(settings);
    const me = { stopped: false, reason: '', turn: false, turnElement: null };
    if (token) token.run = me;
    run = me;
    at = null;
    const done = [];
    let current = '';
    const captionsOn = settings.captions !== false;
    const show = (text, waiting) => say(captionsOn || waiting ? text : '', waiting);
    const MAX_REVEALS = 3;
    try {
      env.view.begin?.(profile);
      for (const step of steps) {
        check();
        const ended = await perform(step, false);
        if (ended) return ended;
      }
      if (arrive) {
        let loading = false;
        const there = await arrive({ stopped: () => me.stopped, loading: () => { if (!loading) { loading = true; show(LOADING, true); } } });
        check();
        if (!there) return miss({ target: '(arrival)' }, 'never arrived');
        if (loading) show(current);
      }
      return finish('done');
    } catch (error) {
      // A stop wins over anything that failed after it (M3: the caller opens the place only for a real failure).
      if (error instanceof Stopped || me.stopped) return { status: 'stopped', done, at: current, reason: me.reason };
      throw error;
    } finally {
      if (run === me) run = null;
      // The drawing failing to fade out never changes what the walk did, and never turns a stop into an open (L2).
      try { env.view.finish(me.stopped); } catch { /* the view is gone */ }
    }

    // One step: wait for its target (with "Loading…" past 700ms), open the closed place that holds it if need be,
    // move, click, type. -> null when it is done, or the walk's result when it ends here.
    async function perform(step, revealing) {
      current = step.caption;
      show(step.caption);
      const onLoading = on => (on ? show(LOADING, true) : show(step.caption));
      let found = null;
      for (let opened = 0; ; opened += 1) {
        const got = await waitFor(step.target, { reveal: !revealing && opened < MAX_REVEALS ? step.reveal : null, onLoading });
        if (!got) return miss(step, 'not found');
        if (got.element) { found = got.element; break; }
        // The page has drawn, the target is not there, and the way in is closed: open it with a real click, as a person would.
        const way = await perform({ target: got.reveal.getAttribute('data-agent-target'), caption: step.revealCaption || step.caption }, true);
        if (way) return way;
        current = step.caption;
        show(step.caption);
      }
      // A page that just opened is still drawing: the glide waits for a few calm frames (at most 600ms) so it never stutters.
      if (env.settle) { await env.settle(); check(); }
      if (waitHolder(found)) { await studentsTurn(found, profile); return finish('turn'); }
      if (!(await pageBehind(found))) return miss(step, 'page not loaded');
      const there = await moveTo(step.target, found, profile);
      if (!there) return miss(step, 'gone');
      const { element, point } = there;
      if (!profile.glide) { env.view.ring(element); await sleep(TIMING.ripple); }
      // Re-read at click time: an element that turned point-only (or went away) since the aim is never clicked.
      if (waitHolder(element)) { await studentsTurn(element, profile); return finish('turn'); }
      refusal = '';
      const clicked = await click(element, step, point, profile);
      if (clicked === 'done') done.push(step.caption); // it happened, even if the student stops right after
      check();
      if (clicked === 'turn') { await studentsTurn(element, profile); return finish('turn'); }
      if (clicked !== 'done') return miss(step, refusal || 'not clickable');
      if (step.text) {
        if (typeable(element, step)) await type(element, step.text);
        else env.logMiss({ target: step.target, page: env.page(), tool, reason: 'not an input target', refused: 'not an input target' });
      }
      if (step.turn) {
        const until = env.now() + TIMING.turnWatch;
        while (env.now() < until) {
          const waiting = step.turn.map(id => env.find(id)).find(found => found && waitHolder(found));
          if (waiting) { await studentsTurn(waiting, profile); return finish('turn'); }
          await sleep(100);
        }
      }
      return null;
    }

    // loadFirst: a link is pressed only once its page has loaded, so a stop is before the press or after the page is open, never
    // between the two (env.ready; lib/agentCursor.js pageReady). A page on the way that doesn't load is a miss: straight to the
    // destination, which walkTo has loaded.
    async function pageBehind(element) {
      if (!loadFirst || !env.ready) return true;
      let ready = null;
      env.ready(element).then(answer => { ready = answer; }, () => { ready = false; });
      await sleep(0);
      while (ready === null) await sleep(50);
      check();
      return ready;
    }

    // A target that never appears within the ceiling (or stays covered): straight to the destination, and the miss is
    // logged with its reason. Never something else instead, and never after a stop.
    function miss(step, reason) {
      check();
      env.logMiss({ target: step.target, page: env.page(), tool, reason });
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
      await moveTo(element.getAttribute?.('data-agent-target') || element.getAttribute?.('data-agent-wait') || '', element, profile);
      env.view.turn(true);
      while (!me.stopped && !me.released) await env.sleep(100);
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    } finally {
      env.view.turn(false);
      if (run === me) run = null;
      try { env.view.finish(me.stopped); } catch { /* the view is gone */ }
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
    // The point-only control the student is asked to press (their own press on it is their turn, not a stop).
    get turnElement() { return run?.turnElement || null; },
  };
}
