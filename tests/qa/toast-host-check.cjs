// The app's one toast slot in a real browser (feedback F3, web/components/ToastHost.js): ONE toast at a time in a
// fixed slot, the current message and the "Undo <item>" chip side by side (Jude, 2026-12-02), and Jude's three Undo
// rules (2026-12-05). Every check samples in the page, every frame (requestAnimationFrame):
//   1. The slot never covers a composer, the Tutor's disclaimer, the tab bar, the Tutor bubble or an open pane, at
//      14 widths from 320 to 1920, with a message and the chip both showing (and the tool pane split, over the chat,
//      and the Tutor panel open).
//   2. The slot's box does not move (0px) across a row menu opening, a message replaced, a message leaving, the chip
//      leaving; two opaque toasts never overlap (the review's S1 sequence), nothing covers the tab bar or the bubble
//      at 390 (S2), and nothing covers the disclaimer after a route change (S3).
//   3. A failure survives an ordinary message (which is still announced); a newer failure replaces it.
//   4. The chip outlives three replaced messages and still undoes.
//   5. Every message is announced, in order, one after the other (two in one render included).
//   6. The chip takes no press before it is fully shown (a click at its first frame; Enter), focus goes to it only
//      then, and presses 1, 51, 122 and 251ms after it changes to a newer item are ignored while one at 402ms undoes
//      the NEW item.
//   Kept from the fix round: M7 (a deleted guide never shows again), keyboard only (M5), contrast, reduced motion.
// Messages and Undos come from real actions (Library's row menu) and, to measure the slot on pages without one, from
// the development-only window.__cordiaToasts (lib/toasts.js). Run the app first:
//   npm run dev --prefix web -- -p 3105
//   BASE=http://localhost:3105 SHOTS=/some/dir node tests/qa/toast-host-check.cjs   (ONLY=regex runs some checks)
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3105';
const SHOTS = process.env.SHOTS || '';
const FILM = 'f0000000-0000-4000-8000-000000000002';
const MGT = 'f0000000-0000-4000-8000-000000000001';
const SUPPLY = 'a0000000-0000-4000-8000-000000000001';
const LIVE = 'd0000000-0000-4000-8000-000000000090';
const CHIP = '.c-toast-host [data-toast="undo"]:not([data-leaving])';
const READY = '.c-toast-host [data-toast="undo"][data-ready] button';
const SPARES = 14;
const spareId = index => `a0000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`;
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 900)}`); }
}

function seed() {
  const state = createState(true);
  state.folders = [{ id: MGT, name: 'MGT 300 Operations' }, { id: FILM, name: 'FILM 201 Cinema' }];
  state.guides[0].title = 'Supply chains';
  state.guides[0].folder_id = MGT;
  state.guides[1].folder_id = MGT;
  state.guides[2].folder_id = null;
  for (let index = 0; index < SPARES; index += 1) state.guides.push({ ...state.guides[2], id: spareId(index), title: `Spare guide ${index}`, folder_id: null });
  state.chatsApi = 'full';
  state.chats = [];
  state.tutor.messages = [{ role: 'user', text: 'Can I start my practice?' }, { role: 'ai', text: 'Exam 3 covers 3.9 through 4.4.' }];
  state.tutor.updated_at = new Date().toISOString();
  state.tutor.active_guide_id = state.guides[0].id;
  state.tutor.conversation_version = 4;
  state.liveId = LIVE;
  state.live = { class_id: null, created_at: new Date().toISOString() };
  state.newShell = true;
  return state;
}

// The in-page recorder: every frame, the slot's box, each toast in it (box, opacity), what it must never cover, and
// what the live regions say. window.__rec.start() / .label(text) / .stop().
const RECORDER = `(() => {
  const AVOID = { composer: 'form.composer', disclaimer: '.chat-home-note, [data-toast-clear]', tabbar: '.c-tabbar', bubble: '.c-tutor-bubble',
    pane: '.tool-pane-slot.is-split .tool-pane, .tool-pane-slot.is-over .tool-pane', drawer: '.tutor-drawer-shell.is-open .tutor-drawer' };
  const shown = el => { if (!el) return null; const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') return null; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight ? r : null; };
  const over = (a, b) => { const w = Math.min(a.right, b.right) - Math.max(a.left, b.left); const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); return w > 0.5 && h > 0.5 ? [Math.round(w), Math.round(h)] : null; };
  let on = false; let t0 = 0; let label = '';
  let R;
  const said = new MutationObserver(() => { for (const el of document.querySelectorAll('[data-toast-said]')) { const k = el.dataset.toastSaid; const text = el.textContent; const last = R.said.filter(x => x[1] === k).at(-1); if (!last || last[2] !== text) R.said.push([Math.round(performance.now() - t0), k, text]); } });
  function tick() {
    if (!on) return;
    const at = Math.round(performance.now() - t0);
    R.frames += 1;
    const host = document.querySelector('.c-toast-host');
    if (host) { const b = host.getBoundingClientRect(); R.slot.push([at, label, Math.round(b.left * 10) / 10, Math.round(b.top * 10) / 10, Math.round(b.width * 10) / 10]); }
    const items = host ? [...host.children].filter(c => c.dataset.toast).map(el => ({ el, kind: el.dataset.toast, leaving: Boolean(el.dataset.leaving), op: Number(getComputedStyle(el).opacity), box: el.getBoundingClientRect(), text: (el.querySelector('span')?.textContent || '').trim() })) : [];
    const visible = items.filter(i => i.op > 0.05);
    for (let a = 0; a < visible.length; a += 1) for (let b = a + 1; b < visible.length; b += 1) {
      const o = over(visible[a].box, visible[b].box);
      if (o && visible[a].op > 0.99 && visible[b].op > 0.99) R.opaqueOverlap.push({ at, label, a: visible[a].text.slice(0, 30), b: visible[b].text.slice(0, 30), o });
    }
    for (const [what, sel] of Object.entries(AVOID)) for (const el of document.querySelectorAll(sel)) { const r = shown(el); if (!r) continue; for (const i of visible) { const o = over(i.box, r); if (o) R.covers.push({ at, label, what, toast: i.text.slice(0, 30), o, op: Math.round(i.op * 100) / 100 }); } }
    const message = items.find(i => i.kind !== 'undo' && !i.leaving);
    if (message) R.message.push([at, label, message.text.slice(0, 40), Math.round(message.box.left * 10) / 10, Math.round(message.box.top * 10) / 10]);
    const chip = items.find(i => i.kind === 'undo' && !i.leaving);
    if (chip) {
      const button = chip.el.querySelector('button');
      R.chip.push([at, label, chip.el.dataset.toastId, Math.round(chip.box.right * 10) / 10, Math.round(chip.box.top * 10) / 10, chip.op, Boolean(chip.el.dataset.ready), button.getAttribute('aria-disabled') === 'true', document.activeElement === button, (chip.el.querySelector('.c-toast-chip-label:not([data-leaving])')?.textContent || '')]);
    }
    requestAnimationFrame(tick);
  }
  window.__rec = {
    start() { R = { frames: 0, slot: [], message: [], chip: [], opaqueOverlap: [], covers: [], said: [], log: [] }; on = true; t0 = performance.now(); said.observe(document.body, { subtree: true, childList: true, characterData: true }); requestAnimationFrame(tick); },
    label(x) { label = x; R.log.push([Math.round(performance.now() - t0), x]); },
    stop() { on = false; said.disconnect(); return R; },
  };
})();`;

async function session(browser, { width = 1440, height, reduced = false, theme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: { width, height: height || (width < 768 ? 844 : 900) }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = seed();
  await install(context, state);
  await context.addInitScript(RECORDER);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look); localStorage.removeItem('cordiaPaneWidth'); }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
async function settled(page) {
  await page.waitForFunction(() => {
    const root = document.querySelector('.library, .cls-v2, .cls-page');
    if (root && root.getAttribute('aria-busy') === 'true') return false;
    if (document.querySelector('.c-loader-area')) return false;
    return !document.getAnimations().some(animation => animation.playState === 'running' && animation.animationName === 'c-reveal');
  }, null, { timeout: 30000 });
}
async function openAt(page, url, text) {
  await page.goto(BASE + url);
  await page.waitForSelector(`text=${text}`, { timeout: 90000 });
  await settled(page);
  await frames(page);
}
async function rowMenu(page, title) {
  await frames(page);
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
}
async function rowMove(page, title, className) {
  await rowMenu(page, title);
  await page.getByRole('menuitem', { name: /Move to class/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(className) }).click();
}
async function rowDelete(page, title) {
  await rowMenu(page, title);
  await page.getByRole('menuitem', { name: 'Delete' }).click({ timeout: 3000 });
}
const failMoves = (state, on = true) => { state.failRoute = on ? (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined) : undefined; };
const label = (page, text) => page.evaluate(x => window.__rec.label(x), text);
const startRec = page => page.evaluate(() => window.__rec.start());
const stopRec = page => page.evaluate(() => window.__rec.stop());
const push = (page, href) => page.evaluate(to => window.next.router.push(to), href);
const hook = (page, source, arg) => page.evaluate(([body, value]) => new Function('toasts', 'value', body)(window.__cordiaToasts, value), [source, arg]);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
const empty = page => page.waitForFunction(() => !document.querySelector('.c-toast-host > .c-toast'), null, { timeout: 15000 });
// The biggest change in the slot's box, the message's place and the chip's right edge, over a recording (px).
function moved(r) {
  const spread = (rows, cols) => Math.max(0, ...cols.map(c => { const v = rows.map(row => row[c]); return v.length ? Math.max(...v) - Math.min(...v) : 0; }));
  const chips = r.chip.filter(row => row[5] > 0.99);
  return { slot: spread(r.slot, [2, 3, 4]), message: spread(r.message, [3, 4]), chip: spread(chips, [3, 4]) };
}
const slotNow = page => page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(el => [el.dataset.toast, (el.querySelector('.c-toast-text, .c-toast-chip-label:not([data-leaving])')?.textContent || '').trim()]));

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  // 1. Nothing the slot must leave clear, at 14 widths, with a message and the chip both showing.
  const WIDTHS = (process.env.WIDTHS || '320,375,390,430,600,767,768,1024,1099,1100,1280,1440,1680,1920').split(',').map(Number);
  const LONG = 'Moved to FILM 201 Cinema. Now private: share it with the class again from its menu.';
  for (const width of WIDTHS) {
    await check(`${width}px: the slot, with a message and the chip, covers no composer, disclaimer, tab bar, Tutor bubble or open pane`, async () => {
      const height = width < 768 ? (width < 400 ? 640 : 844) : width < 1100 ? 768 : 900;
      const { context, page, problems } = await session(browser, { width, height });
      const pages = width < 768 ? [['/home', 'form.composer'], ['/library', 'text=Spare guide 0']] : [['/home', 'form.composer'],['/chat/' + LIVE, '.chat-home.is-chat .composer-box'], ['/library', 'text=Spare guide 0']];
      const report = [];
      const look = async name => {
        await hook(page, 'toasts.undo({ title: "3.9 Related rates and implicit derivatives", onUndo: () => {} }); toasts.say(value);', LONG);
        await page.waitForTimeout(400);
        await startRec(page); await page.waitForTimeout(250); const r = await stopRec(page);
        const shownBoth = await page.evaluate(() => Boolean(document.querySelector('.c-toast-host > .c-toast-message:not([data-leaving])') && document.querySelector('.c-toast-host > .c-toast-chip:not([data-leaving])')));
        report.push(`${name}: ${r.covers.length ? JSON.stringify(r.covers.slice(0, 2)) : 'clear'}`);
        expect(shownBoth, `${name}: the message and the chip were not both showing`);
        expect(!r.covers.length, `${name} covers: ${JSON.stringify(r.covers.slice(0, 3))}`);
        await shot(page, `slot-${width}-${name.replace(/[^a-z0-9]+/gi, '-')}`);
        await hook(page, 'const live = toasts.live(); if (live) toasts.withdraw(live.id); toasts.say("");');
      };
      for (const [url, ready] of pages) {
        await page.goto(BASE + url);
        await page.waitForSelector(ready, { timeout: 90000 });
        await page.waitForTimeout(700);
        await look(url);
        if (url === '/chat/' + LIVE) {
          // A tool pane: beside the chat from 1100px, over it below (L-b: the slot is never on the pane).
          await page.click('.c-rail a[aria-label="Flashcards"]');
          await page.waitForSelector('.tool-pane-slot .tool-pane', { timeout: 20000 });
          await page.waitForFunction(() => document.querySelector('.tool-pane-slot')?.dataset.phase === 'open', null, { timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(500);
          const mode = await page.evaluate(() => document.querySelector('.tool-pane-slot').className);
          expect(mode.includes(width >= 1100 ? 'is-split' : 'is-over'), `pane mode at ${width}: ${mode}`);
          await look(`pane ${width >= 1100 ? 'split' : 'over'}`);
        }
      }
      // The Tutor panel open (from the bubble on Library; on phones the bubble opens the Tutor page, so the panel is
      // opened the way the app's Ask buttons do, with cordia:tutor-toggle, where it is full width below the slot).
      if (await page.locator('.c-tutor-bubble').isVisible().catch(() => false)) {
        if (width >= 768) await page.click('.c-tutor-bubble');
        else await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
        await page.waitForSelector('.tutor-drawer-shell.is-open', { timeout: 15000 });
        await page.waitForTimeout(700);
        await look('Tutor panel');
      }
      console.log(`     ${report.join(' | ')}`);
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    });
  }

  // 2. The slot's box does not move; the review's S1 and S2 sequences (Library), recorded every frame.
  for (const width of [1440, 390]) {
    await check(`${width}px Library: the slot moves 0px across a menu, a message replaced, a message leaving and the chip leaving; S1${width < 768 ? ' and S2' : ''} impossible`, async () => {
      const { context, page, state, problems } = await session(browser, { width });
      await openAt(page, '/library', 'Spare guide 0');
      await startRec(page);
      // S1, the review's sequence: fail a move, a plain move, delete twice, delete again, Undo.
      await label(page, 'fail'); failMoves(state); await rowMove(page, 'Spare guide 13', 'FILM 201'); await page.waitForSelector('.c-toast-host [data-toast="problem"]'); failMoves(state, false);
      await label(page, 'plain move'); await rowMove(page, 'Spare guide 12', 'FILM 201'); await page.waitForTimeout(200);
      await label(page, 'delete 1'); await rowDelete(page, 'Spare guide 0'); await page.waitForSelector(CHIP);
      await label(page, 'delete 2'); await rowDelete(page, 'Spare guide 1'); await page.waitForTimeout(150);
      await label(page, 'delete 3'); await rowDelete(page, 'Spare guide 2');
      await label(page, 'undo'); await page.waitForSelector(READY); await page.click(READY);
      await page.waitForSelector('.library [data-row^="guide:' + spareId(2) + '"]', { timeout: 5000 });
      // A row menu opening while the slot shows; a message replaced; a message leaving; the chip leaving.
      await label(page, 'delete 4'); await rowDelete(page, 'Spare guide 3'); await page.waitForSelector(READY);
      await label(page, 'menu'); await rowMenu(page, 'Spare guide 4'); await page.waitForTimeout(500); await page.keyboard.press('Escape');
      await label(page, 'replaced'); await rowMove(page, 'Spare guide 5', 'FILM 201'); await page.waitForTimeout(300);
      await label(page, 'message leaves'); await page.waitForFunction(() => !document.querySelector('.c-toast-host > .c-toast-message'), null, { timeout: 8000 });
      await label(page, 'chip leaves'); await empty(page); await page.waitForTimeout(300);
      const r = await stopRec(page);
      const m = moved(r);
      console.log(`     ${r.frames} frames; moved: slot ${m.slot}px, message ${m.message}px, chip ${m.chip}px; opaque overlaps ${r.opaqueOverlap.length}; covered ${r.covers.length}`);
      expect(r.frames > 200, `only ${r.frames} frames`);
      expect(m.slot === 0 && m.message === 0 && m.chip === 0, `moved: ${JSON.stringify(m)}`);
      expect(!r.opaqueOverlap.length, `two opaque toasts overlap in ${r.opaqueOverlap.length} frames: ${JSON.stringify(r.opaqueOverlap.slice(0, 2))}`);
      expect(!r.covers.length, `covered in ${r.covers.length} frames: ${JSON.stringify(r.covers.slice(0, 3))}`);
      expect(!state.calls.includes(`DELETE /guides/${spareId(2)}`), 'the undone delete was sent');
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    });
  }

  // S3: after a route change the disclaimer is never under the slot (the review saw 214-534ms of cover).
  for (const width of [320, 430, 768, 1440]) {
    await check(`${width}px: a route change to Home (the Tutor) with a message and the chip showing never covers the disclaimer (S3)`, async () => {
      const { context, page, problems } = await session(browser, { width });
      await openAt(page, '/library', 'Spare guide 0');
      await rowDelete(page, 'Spare guide 0');
      await page.waitForSelector(CHIP);
      await rowMove(page, 'Spare guide 1', 'FILM 201');
      await startRec(page);
      await push(page, '/home');
      await page.waitForSelector('form.composer', { timeout: 60000 });
      await page.waitForTimeout(1500);
      const r = await stopRec(page);
      const disclaimer = await page.evaluate(() => Boolean(document.querySelector('.chat-home-note')));
      console.log(`     ${r.frames} frames; disclaimer on the page: ${disclaimer}; covered ${r.covers.length}; slot moved ${moved(r).slot}px`);
      expect(!r.covers.length, `covered: ${JSON.stringify(r.covers.slice(0, 3))}`);
      expect(moved(r).slot === 0, 'the slot moved');
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    });
  }

  // 3. A failure survives an ordinary message (still announced); a newer failure replaces it.
  await check('a failure survives an ordinary message, which is still announced; a newer failure replaces it', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Spare guide 0');
    await startRec(page);
    failMoves(state); await rowMove(page, 'Spare guide 0', 'FILM 201'); await page.waitForSelector('.c-toast-host [data-toast="problem"]'); failMoves(state, false);
    const failure = (await page.textContent('.c-toast-host [data-toast="problem"] .c-toast-text')).trim();
    await rowMove(page, 'Spare guide 1', 'FILM 201');
    await page.waitForTimeout(1200);
    const still = await slotNow(page);
    expect(JSON.stringify(still) === JSON.stringify([['problem', failure]]), `after a plain move the slot shows ${JSON.stringify(still)}`);
    await hook(page, 'toasts.problem("The outline wasn’t written. Try again.");');
    await page.waitForTimeout(400);
    const now = await slotNow(page);
    expect(JSON.stringify(now) === JSON.stringify([['problem', 'The outline wasn’t written. Try again.']]), `a newer failure: ${JSON.stringify(now)}`);
    await page.waitForTimeout(5000);
    const r = await stopRec(page);
    const said = r.said.filter(([, , text]) => text).map(([, kind, text]) => `${kind}: ${text}`);
    expect(said.includes(`alert: ${failure}`) && said.some(line => /^polite: Moved to FILM 201/.test(line)) && said.includes('alert: The outline wasn’t written. Try again.'), `said: ${JSON.stringify(said)}`);
    await context.close();
  });

  // 4. The chip outlives three replaced messages and still undoes.
  await check('the chip outlives three replaced messages, keeps its place and name, and still undoes', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Spare guide 0');
    await rowDelete(page, 'Supply chains');
    await page.waitForSelector(READY);
    await startRec(page);
    for (const index of [0, 1, 2]) { await label(page, `message ${index}`); await rowMove(page, `Spare guide ${index}`, index % 2 ? 'MGT 300' : 'FILM 201'); await page.waitForTimeout(300); }
    await page.waitForSelector(READY);
    await label(page, 'press');
    await page.click(READY);
    await page.waitForSelector(`.library [data-row^="guide:${SUPPLY}"]`, { timeout: 5000 });
    const r = await stopRec(page);
    const labels = [...new Set(r.chip.map(row => row[9]))];
    const m = moved(r);
    expect(JSON.stringify(labels) === JSON.stringify(['Undo Supply chains']), `chip labels: ${JSON.stringify(labels)}`);
    expect(r.chip.filter(row => row[1] !== 'press').every(row => row[5] > 0.99), 'the chip faded while messages changed');
    expect(m.chip === 0 && m.slot === 0, `moved ${JSON.stringify(m)}`);
    const moves = r.said.filter(([, kind, text]) => kind === 'polite' && /^Moved to/.test(text)).length;
    console.log(`     chip label constant over ${r.chip.length} frames; ${moves} move messages said so far (the queue says each in turn)`);
    await page.waitForTimeout(7000);
    expect(!state.calls.includes(`DELETE /guides/${SUPPLY}`), 'the undone delete was sent');
    await context.close();
  });

  // 5. Every message announced, in order, one after the other: three in one render, then one more.
  await check('announcements: three toasts in one render are all said, in order, each for at least 1.5s', async () => {
    const { context, page } = await session(browser);
    await openAt(page, '/library', 'Spare guide 0');
    const regions = await page.evaluate(() => ['status', 'alert'].map(role => { const region = document.querySelector(`[data-toast-said][role="${role}"]`); return region ? region.getAttribute('aria-live') : null; }));
    expect(regions[0] === 'polite' && regions[1] === 'assertive', `regions ${JSON.stringify(regions)}`);
    await startRec(page);
    await hook(page, 'toasts.say("Cover saved"); toasts.say("Moved to FILM 201 Cinema"); toasts.problem("That didn’t save. Try again.");');
    await page.waitForTimeout(400);
    await hook(page, 'toasts.say("Cover saved");');
    await page.waitForTimeout(9000);
    const r = await stopRec(page);
    const lines = r.said.filter(([, , text]) => text);
    const order = lines.map(([, kind, text]) => `${kind}: ${text}`);
    expect(JSON.stringify(order) === JSON.stringify(['polite: Cover saved', 'polite: Moved to FILM 201 Cinema', 'alert: That didn’t save. Try again.', 'polite: Cover saved']), `said: ${JSON.stringify(order)}`);
    for (let index = 0; index + 1 < lines.length; index += 1) expect(lines[index + 1][0] - lines[index][0] >= 1500, `"${lines[index][2]}" was replaced after ${lines[index + 1][0] - lines[index][0]}ms`);
    console.log(`     said at ${lines.map(line => line[0]).join(', ')}ms`);
    await context.close();
  });

  // 6a. No press before the chip is fully shown: a click at its first frame (pointer) and Enter/Space (keyboard).
  for (const width of [1440, 390]) {
    await check(`${width}px: a click at the chip's first frame, and Enter before it is shown, undo nothing; then it works`, async () => {
      const { context, page, state } = await session(browser, { width });
      await openAt(page, '/library', 'Spare guide 0');
      // Click the chip's button the frame it first exists (pointer events at its centre, whatever is on top there).
      await page.evaluate(() => {
        window.__early = [];
        new MutationObserver((_, observer) => {
          const button = document.querySelector('.c-toast-host [data-toast="undo"] button');
          if (!button) return;
          observer.disconnect();
          requestAnimationFrame(() => {
            const chip = button.closest('.c-toast');
            const r = button.getBoundingClientRect();
            const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) || button;
            const opacity = Number(getComputedStyle(chip).opacity);
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
            window.__early.push({ opacity, ready: Boolean(chip.dataset.ready), disabled: button.getAttribute('aria-disabled') });
          });
        }).observe(document.querySelector('.c-toast-host'), { subtree: true, childList: true });
      });
      await rowDelete(page, 'Spare guide 0');
      await page.waitForFunction(() => window.__early.length === 1, null, { timeout: 3000 });
      const early = await page.evaluate(() => window.__early[0]);
      await page.waitForTimeout(800);
      expect(await page.$(CHIP), 'the early click took the chip away');
      expect(!(await page.$(`.library [data-row^="guide:${spareId(0)}"]`)), `the early click (${JSON.stringify(early)}) brought the row back`);
      // Keyboard: focus the button before it is shown and press Enter and Space.
      await page.evaluate(() => {
        window.__keyed = [];
        new MutationObserver(() => {
          const chip = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving])');
          const text = chip?.querySelector('.c-toast-chip-label:not([data-leaving])')?.textContent;
          if (!chip || text !== 'Undo Spare guide 1' || window.__keyed.length) return;
          const button = chip.querySelector('button');
          button.focus();
          window.__keyed.push({ opacity: Number(getComputedStyle(chip).opacity), ready: Boolean(chip.dataset.ready), focused: document.activeElement === button });
        }).observe(document.querySelector('.c-toast-host'), { subtree: true, childList: true, characterData: true });
      });
      await page.getByRole('button', { name: 'More for Spare guide 1' }).first().focus();
      await page.keyboard.press('Enter');
      await page.getByRole('menuitem', { name: 'Delete' }).focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.__keyed.length === 1, null, { timeout: 3000 });
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      const keyed = await page.evaluate(() => ({ ...window.__keyed[0], readyAtKeys: Boolean(document.querySelector('.c-toast-host [data-toast="undo"][data-ready]')) }));
      await page.waitForTimeout(500);
      expect(!keyed.readyAtKeys, `the chip was already shown when the keys were pressed: the check proves nothing (${JSON.stringify(keyed)})`);
      expect(!(await page.$(`.library [data-row^="guide:${spareId(1)}"]`)), `Enter before the chip was shown (${JSON.stringify(keyed)}) brought the row back`);
      // Once shown it works.
      await page.waitForSelector(READY);
      await page.click(READY);
      await page.waitForSelector(`.library [data-row^="guide:${spareId(1)}"]`, { timeout: 5000 });
      console.log(`     early click at opacity ${early.opacity} (ready ${early.ready}); keys at opacity ${keyed.opacity} (ready ${keyed.ready})`);
      expect(early.opacity < 1 && !early.ready, `the click was not early: ${JSON.stringify(early)}`);
      await page.waitForTimeout(500);
      expect(state.calls.includes(`DELETE /guides/${spareId(0)}`), 'the first delete was not sent when the second replaced it');
      await context.close();
    });
  }

  // 6b. Focus moves to the chip only once it is fully shown (an action made from the keyboard).
  await check('keyboard: focus goes to the chip only once it is fully shown and pressable; Escape, Tab back, Enter restores', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    await startRec(page);
    await page.getByRole('button', { name: 'More for Supply chains' }).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Delete' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('.c-toast-host [data-toast="undo"]')), null, { timeout: 3000 });
    const r = await stopRec(page);
    const focusedEarly = r.chip.filter(row => row[8] && (row[5] < 0.999 || !row[6] || row[7]));
    const firstFocus = r.chip.find(row => row[8]);
    console.log(`     chip in the DOM at ${r.chip[0]?.[0]}ms, focused at ${firstFocus?.[0]}ms (opacity ${firstFocus?.[5]})`);
    expect(!focusedEarly.length, `focused before shown: ${JSON.stringify(focusedEarly.slice(0, 2))}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.id === 'classroom-main', null, { timeout: 2000 });
    expect(await page.$(CHIP), 'Escape removed the Undo');
    await page.focus(READY);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`.library [data-row^="guide:${SUPPLY}"]`, { timeout: 5000 });
    await page.waitForFunction(id => document.activeElement?.closest('[data-row]')?.dataset.row === `guide:${id}`, SUPPLY, { timeout: 3000 });
    expect(state.guides.some(guide => guide.id === SUPPLY), 'the guide was deleted');
    await context.close();
  });

  // 6c. The review's timings: after the chip changes from A to B, presses at 1, 51, 122 and 251ms are ignored and one
  // at 402ms undoes B (never A).
  for (const width of [1440, 390]) {
    await check(`${width}px: presses 1, 51, 122, 251ms after the chip changes to a newer item undo nothing; 402ms undoes the new item`, async () => {
      const { context, page, state } = await session(browser, { width });
      await openAt(page, '/library', 'Spare guide 0');
      await rowDelete(page, 'Spare guide 0');
      await page.waitForSelector(READY);
      await page.evaluate(B => {
        window.__presses = [];
        let swapped = 0;
        new MutationObserver(() => {
          const chip = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving])');
          const text = chip?.querySelector('.c-toast-chip-label:not([data-leaving])')?.textContent;
          if (swapped || text !== 'Undo Spare guide 1') return;
          swapped = performance.now();
          for (const at of [1, 51, 122, 251, 402]) setTimeout(() => {
            const button = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving]) button');
            const live = button?.closest('.c-toast');
            // bBack: B's row is already back before this press (so an earlier press undid it).
            const before = { label: live?.querySelector('.c-toast-chip-label:not([data-leaving])')?.textContent, ready: Boolean(live?.dataset.ready), ring: Boolean(live?.dataset.replaced), bBack: Boolean(document.querySelector(`.library [data-row^="guide:${B}"]`)) };
            const r = button.getBoundingClientRect();
            const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) || button;
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
            window.__presses.push({ at, real: Math.round(performance.now() - swapped), ...before });
          }, at);
        }).observe(document.querySelector('.c-toast-host'), { subtree: true, childList: true, characterData: true });
      }, spareId(1));
      await rowDelete(page, 'Spare guide 1');
      await page.waitForFunction(() => window.__presses.length === 5, null, { timeout: 5000 });
      const presses = await page.evaluate(() => window.__presses);
      await page.waitForTimeout(800);
      console.log(`     ${presses.map(p => `${p.at}ms (real ${p.real}): ${p.ready ? 'ready' : 'held'}${p.ring ? ', ring' : ''}`).join('; ')}`);
      expect(presses.every(p => p.label === 'Undo Spare guide 1'), `labels: ${JSON.stringify(presses)}`);
      expect(presses.slice(0, 4).every(p => !p.ready && p.ring), `an early press found the chip ready, or without its ring: ${JSON.stringify(presses)}`);
      expect(presses.every(p => !p.bBack), `B came back before the 402ms press (an early press undid it): ${JSON.stringify(presses)}`);
      expect(presses[4].ready, `402ms: ${JSON.stringify(presses[4])}`);
      expect(await page.$(`.library [data-row^="guide:${spareId(1)}"]`), 'the 402ms press did not undo B');
      expect(!(await page.$(`.library [data-row^="guide:${spareId(0)}"]`)), 'A came back');
      expect(state.calls.includes(`DELETE /guides/${spareId(0)}`) && !state.calls.includes(`DELETE /guides/${spareId(1)}`), `deletes: ${state.calls.filter(c => c.startsWith('DELETE')).join(', ')}`);
      await context.close();
    });
  }

  // M7. A guide deleted in Library, then the class page opened before the delete went: it never shows again.
  await check('a guide deleted in Library never shows again on the class page opened before the delete went', async () => {
    const { context, page } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    await rowDelete(page, 'Supply chains');
    await page.waitForSelector(CHIP);
    await push(page, `/folder/${MGT}`);
    await page.waitForSelector('.cls-v2, .cls-page', { timeout: 30000 });
    await page.evaluate(() => {
      window.__seen = []; window.__seenOn = true; const t0 = performance.now();
      const tick = () => { if (!window.__seenOn) return; if ([...document.querySelectorAll('[data-row]')].some(row => /Supply chains/.test(row.textContent))) window.__seen.push(Math.round(performance.now() - t0)); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await page.waitForFunction(() => !document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving])'), null, { timeout: 9000 });
    await page.waitForTimeout(1500);
    const seen = await page.evaluate(() => { window.__seenOn = false; return window.__seen; });
    expect(!seen.length, `Supply chains showed on the class page in ${seen.length} frames (first at ${seen[0]}ms)`);
    await context.close();
  });

  // Contrast of the message and the chip, light and dark; and no motion with reduced motion.
  for (const theme of ['light', 'dark']) {
    await check(`contrast in ${theme}: message text and the chip at least 4.5:1`, async () => {
      const { context, page } = await session(browser, { theme });
      await openAt(page, '/library', 'Supply chains');
      await rowDelete(page, 'Supply chains');
      await page.waitForSelector(READY);
      const ratios = await page.evaluate(sel => {
        const parse = value => { const m = value.match(/rgba?\(([^)]+)\)/); const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
        const lum = ({ r, g, b }) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--surface-raised').trim();
        const probe = document.createElement('div'); probe.style.color = bg; document.body.append(probe); const surface = parse(getComputedStyle(probe).color); probe.remove();
        return { text: ratio(parse(getComputedStyle(document.querySelector('.c-toast-host .c-toast-text')).color), surface), chip: ratio(parse(getComputedStyle(document.querySelector(sel)).color), surface) };
      }, READY);
      expect(ratios.text >= 4.5 && ratios.chip >= 4.5, `contrast ${JSON.stringify(ratios)}`);
      console.log(`     ${theme}: text ${ratios.text.toFixed(2)}:1, chip ${ratios.chip.toFixed(2)}:1`);
      await shot(page, `contrast-${theme}`);
      await context.close();
    });
  }
  await check('reduced motion: a message and the chip appear, swap and leave with no animation, and the chip is still held until shown', async () => {
    const { context, page } = await session(browser, { reduced: true });
    await openAt(page, '/library', 'Supply chains');
    await rowDelete(page, 'Supply chains');
    await page.waitForSelector(CHIP);
    const running = await page.evaluate(() => [...document.querySelectorAll('.c-toast-host *, .c-toast-host')].flatMap(item => item.getAnimations()).length);
    expect(running === 0, `${running} animations in the slot`);
    await rowMove(page, 'Spare guide 0', 'FILM 201');
    await page.waitForTimeout(40);
    expect(!(await page.$('.c-toast-host [data-leaving]')), 'a toast lingers to fade');
    await page.waitForSelector(READY);
    await page.click(READY);
    await page.waitForTimeout(40);
    expect(!(await page.$('.c-toast-host [data-leaving]')), 'the chip lingers to fade');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(result => !result).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
