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
const LONG_SAY = 'Moved to FILM 201 Cinema. Now private: share it with the class again from its menu if you want.';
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

async function session(browser, { width = 1440, height, reduced = false, theme = 'light', setup } = {}) {
  const context = await browser.newContext({ viewport: { width, height: height || (width < 768 ? 844 : 900) }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = seed();
  setup?.(state);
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

  // 1b. F3 review findings 1 to 3. From 768px the slot never covers the page's own header (its H1 and every control in
  // it: Library's New, the class page's Sharing, the guide page's Star, Guide actions and Study now), the Tutor panel
  // open too. On phones it stays inside the top bar for every message, and a name of about 20 characters shows whole
  // on the chip.
  const HEADER = '[data-toast-below] :is(h1, button, a, input, [role="button"]), [data-toast-below] h1';
  const headerHits = page => page.evaluate(sel => {
    const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const toasts = [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(el => el.getBoundingClientRect());
    const heads = [...document.querySelectorAll(sel)].filter(el => !el.closest('.tool-pane-slot') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    const hits = [];
    for (const t of toasts) for (const el of heads) if (over(t, el.getBoundingClientRect())) hits.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24)}"`);
    return { hits, toasts: toasts.length, heads: heads.length };
  }, HEADER);
  const headerPages = [['Library', '/library', 'Spare guide 0'], ['class page', `/folder/${MGT}`, 'Supply chains'], ['guide page', `/guide/${SUPPLY}`, 'Study now']];
  for (const [width, height] of [[1024, 768], [1440, 900]]) {
    await check(`${width}x${height}: the slot never covers the page's header (H1, New, Sharing, Star, Guide actions, Study now) on Library, the class page and the guide page, the Tutor panel open too`, async () => {
      const { context, page, problems } = await session(browser, { width, height });
      const report = [];
      for (const [name, url, ready] of headerPages) {
        await openAt(page, url, ready);
        await page.waitForTimeout(300);
        for (const tutor of name === 'Library' ? [false, true] : [false]) {
          if (tutor) { await page.click('.c-tutor-bubble'); await page.waitForSelector('.tutor-drawer-shell.is-open', { timeout: 15000 }); await page.waitForTimeout(700); }
          for (const [kind, source] of [['move', 'toasts.undo({ title: "Supply chains", verb: "moved", text: value, onUndo: () => {} });'], ['failure', 'toasts.problem("That guide wasn’t moved: Classroom didn’t answer. Check your connection and try again.");']]) {
            await hook(page, source, 'Supply chains moved to FILM 201 Cinema. Now private.');
            await page.waitForTimeout(400);
            const r = await headerHits(page);
            report.push(`${name}${tutor ? ' + Tutor' : ''} ${kind}: ${r.hits.length ? r.hits.join(', ') : 'clear'}`);
            expect(r.toasts && r.heads >= 2, `${name}: nothing to measure (${JSON.stringify(r)})`);
            expect(!r.hits.length, `${name}${tutor ? ' with the Tutor panel' : ''}, ${kind}: the slot covers ${r.hits.join(', ')}`);
            await shot(page, `header-${width}-${name.replace(/\W+/g, '-')}${tutor ? '-tutor' : ''}-${kind}`);
            await hook(page, 'const live = toasts.live(); if (live) toasts.withdraw(live.id); toasts.say(""); toasts.problem("");');
            await page.waitForTimeout(250);
          }
        }
      }
      console.log(`     ${report.join(' | ')}`);
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    });
  }
  await check('390x844: the slot stays inside the top bar for the move message and a failure, covers no page header, and shows "Undo <name>" whole for names up to about 20 characters', async () => {
    const { context, page, problems } = await session(browser, { width: 390, height: 844 });
    const report = [];
    for (const [name, url, ready] of headerPages) {
      await openAt(page, url, ready);
      await page.waitForTimeout(300);
      const cases = [['move', 'toasts.undo({ title: "Supply chains", verb: "moved", text: value, onUndo: () => {} });', 'Supply chains moved to FILM 201 Cinema. Now private.'],
        ['failure', 'toasts.problem(value);', 'That guide wasn’t moved: Classroom didn’t answer. Check your connection and try again, or move it from Library.'],
        ['delete, a 20-character name', 'toasts.undo({ title: value, onUndo: () => {} });', 'Cell Biology Basics!'],
        ['delete, 20 capitals', 'toasts.undo({ title: value, onUndo: () => {} });', 'ORGANIC CHEM EXAM 3B']];
      for (const [kind, source, value] of cases) {
        await hook(page, source, value);
        await page.waitForTimeout(450);
        const r = await page.evaluate(() => {
          const bar = document.querySelector('.c-topbar')?.getBoundingClientRect();
          const host = [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(el => el.getBoundingClientRect());
          const label = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving]) .c-toast-chip-label:not([data-leaving])');
          return { bar: bar ? Math.round(bar.bottom) : null, bottom: Math.round(Math.max(0, ...host.map(b => b.bottom))), shown: label ? (label.dataset.cut || label.textContent) : null, text: document.querySelector('.c-toast-host .c-toast-message:not([data-leaving]) .c-toast-text')?.textContent || '' };
        });
        const heads = await headerHits(page);
        report.push(`${name} ${kind}: bottom ${r.bottom} (bar ${r.bar})${r.shown ? `, "${r.shown}" beside "${r.text}"` : ''}`);
        expect(r.bar && r.bottom <= r.bar, `${name}, ${kind}: the slot reaches ${r.bottom}px, below the top bar (${r.bar}px)`);
        expect(!heads.hits.length, `${name}, ${kind}: covers ${heads.hits.join(', ')}`);
        if (kind.startsWith('delete')) expect(r.shown === `Undo ${value}` && r.text === 'Deleted', `${name}, ${kind}: the chip shows "${r.shown}" beside "${r.text}"`);
        if (kind === 'move') expect(r.shown === 'Undo Supply chains' && r.text === 'Moved to FILM 201 Cinema. Now private.', `${name}: "${r.shown}" beside "${r.text}"`);
        await shot(page, `phone-390-${name.replace(/\W+/g, '-')}-${kind.replace(/\W+/g, '-')}`);
        await hook(page, 'const live = toasts.live(); if (live) toasts.withdraw(live.id); toasts.say(""); toasts.problem("");');
        await page.waitForTimeout(250);
      }
    }
    console.log(`     ${report.join(' | ')}`);
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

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
      // From 768px the slot sits below the page's own header (finding 1), so a route change from Library (a header)
      // to Home (none) puts it in Home's place: at most two jumps (Library's place, then Home's, with any page in
      // between), each from one frame to the next, never a glide. On phones it never moves.
      const places = r.slot.map(row => row.slice(2).join(',')).filter((place, index, all) => index === 0 || place !== all[index - 1]);
      console.log(`     ${r.frames} frames; disclaimer on the page: ${disclaimer}; covered ${r.covers.length}; slot places ${places.length}: ${places.join(' > ')}`);
      expect(!r.covers.length, `covered: ${JSON.stringify(r.covers.slice(0, 3))}`);
      expect(width < 768 ? places.length === 1 : places.length <= 3, `the slot moved through ${places.length} places: ${places.join(' > ')}`);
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
    // Finding 6: three moves made through the row menus took up to 6.6s on a loaded machine, past the chip's 6s
    // window, so the chip had (rightly) gone before the check pressed it. The three messages now come from the
    // host itself, 300ms apart, well inside the window, and the check says so before it relies on it.
    await rowDelete(page, 'Supply chains');
    await page.waitForSelector(READY);
    const t0 = Date.now();
    await startRec(page);
    for (const index of [0, 1, 2]) { await label(page, `message ${index}`); await hook(page, 'toasts.say(value);', `Moved to ${index % 2 ? 'MGT 300 Operations' : 'FILM 201 Cinema'} (${index})`); await page.waitForTimeout(300); }
    expect(Date.now() - t0 < 4500, `the three messages took ${Date.now() - t0}ms: too close to the chip's window to prove anything`);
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

  // 5. Every message announced, in order (M-1): two lanes, so a failure is said at once, never behind messages; each
  // line held 450ms (lib/announcer.mjs SAY_HOLD_MS) with the region emptied between, so the same words twice are said
  // twice; none skipped.
  await check('announcements: five in one instant and one more are all said, in order; the failure at once; each line held 450ms, the same words twice said twice', async () => {
    const { context, page } = await session(browser);
    await openAt(page, '/library', 'Spare guide 0');
    const regions = await page.evaluate(() => ['status', 'alert'].map(role => { const region = document.querySelector(`[data-toast-said][role="${role}"]`); return region ? region.getAttribute('aria-live') : null; }));
    expect(regions[0] === 'polite' && regions[1] === 'assertive', `regions ${JSON.stringify(regions)}`);
    await startRec(page);
    await label(page, 'burst');
    await hook(page, 'toasts.say("Cover saved"); toasts.say("Cover saved"); toasts.say(value); toasts.problem("That didn’t save. Try again."); toasts.say("Moved to MGT 300 Operations");', LONG_SAY);
    await page.waitForTimeout(400);
    await label(page, 'one more');
    await hook(page, 'toasts.say("Card saved");');
    await page.waitForTimeout(4000);
    const r = await stopRec(page);
    const t0 = r.log.find(([, x]) => x === 'burst')[0];
    const lines = r.said.filter(([, , text]) => text);
    const polite = lines.filter(([, kind]) => kind === 'polite');
    const alert = lines.filter(([, kind]) => kind === 'alert');
    expect(JSON.stringify(polite.map(([, , text]) => text)) === JSON.stringify(['Cover saved', 'Cover saved', LONG_SAY, 'Moved to MGT 300 Operations', 'Card saved']), `polite: ${JSON.stringify(polite.map(x => x[2]))}`);
    expect(alert.length === 1 && alert[0][0] - t0 <= 150, `the failure was said ${alert[0] ? alert[0][0] - t0 : 'never'}ms after it (behind the messages?)`);
    for (let index = 0; index + 1 < polite.length; index += 1) {
      const gap = polite[index + 1][0] - polite[index][0];
      expect(gap >= 430 && gap <= 1200, `"${polite[index][2]}" was replaced after ${gap}ms`);
      const emptied = r.said.some(([at, kind, text]) => kind === 'polite' && !text && at > polite[index][0] && at <= polite[index + 1][0]);
      expect(emptied, `the region was not emptied between "${polite[index][2]}" and the next`);
    }
    console.log(`     polite at ${polite.map(line => line[0] - t0).join(', ')}ms; alert at ${alert.map(line => line[0] - t0).join(', ')}ms`);
    await context.close();
  });

  // 5b. The review's sequence (M-1), real actions in Library at 1440: a failed move, a plain move, a delete and a second
  // failed move within about 1.4s. The delete's line is said within 1s of the delete, while its chip shows; each
  // failure within 1s of its answer; every line said, in order.
  await check("announcements in the review's sequence (fail, move, delete, fail within 1.4s): the delete's line within 1s, each failure within 1s, none skipped", async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Spare guide 0');
    await startRec(page);
    await label(page, 'fail'); failMoves(state); await rowMove(page, 'Spare guide 13', 'FILM 201'); await page.waitForSelector('.c-toast-host [data-toast="problem"]'); failMoves(state, false);
    await label(page, 'plain'); await rowMove(page, 'Spare guide 12', 'FILM 201');
    await label(page, 'delete'); await rowDelete(page, 'Spare guide 0');
    await label(page, 'fail2'); failMoves(state); await rowMove(page, 'Spare guide 11', 'MGT 300');
    for (let waited = 0; waited < 5000 && !state.calls.includes(`PATCH /guides/${spareId(11)}/move`); waited += 20) await page.waitForTimeout(20);
    failMoves(state, false);
    await page.waitForTimeout(4000);
    const r = await stopRec(page);
    const at = name => r.log.find(([, x]) => x === name)[0];
    const lines = r.said.filter(([, , text]) => text);
    const first = (kind, re, after) => lines.find(([t, k, text]) => k === kind && re.test(text) && t >= after);
    const fail1 = first('alert', /wasn.t moved/, at('fail'));
    const plain = first('polite', /Spare guide 12|FILM 201/, at('plain'));
    const deleted = first('polite', /Spare guide 0 deleted/, at('delete'));
    const fail2 = first('alert', /wasn.t moved/, at('fail2'));
    const chipGone = r.chip.filter(row => row[9] === 'Undo Spare guide 0').at(-1)?.[0];
    console.log(`     span ${at('fail2') - at('fail')}ms; fail ${fail1 ? fail1[0] - at('fail') : '-'}ms, move ${plain ? plain[0] - at('plain') : '-'}ms, delete ${deleted ? deleted[0] - at('delete') : '-'}ms, fail2 ${fail2 ? fail2[0] - at('fail2') : '-'}ms after their actions`);
    expect(fail1 && plain && deleted && fail2, `a line was skipped: ${JSON.stringify(lines.map(([t, k, x]) => [t, k, x.slice(0, 40)]))}`);
    expect(fail1[0] - at('fail') <= 1000, `the first failure was said ${fail1[0] - at('fail')}ms after its action`);
    expect(deleted[0] - at('delete') <= 1000, `the delete was said ${deleted[0] - at('delete')}ms after it`);
    expect(fail2[0] - at('fail2') <= 1000, `the second failure was said ${fail2[0] - at('fail2')}ms after its action`);
    expect(chipGone == null || deleted[0] < chipGone, 'the delete was said after its chip had gone');
    expect(plain[0] < deleted[0], 'out of order');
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
  await check('keyboard: focus goes to the chip only once it is fully shown and pressable; Escape goes to the next row and Tab on through the list; Enter restores', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    // Where the Undo sends focus when its window ends (Library's focusAfter('expired')): the row after the deleted one.
    const nextRow = await page.evaluate(id => { const row = document.querySelector(`.library [data-row="guide:${id}"]`); return [row?.nextElementSibling, row?.previousElementSibling].find(item => item?.dataset?.row)?.dataset.row || ''; }, SUPPLY);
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
    // Finding 4: Escape hands focus to the Undo's own place (the next row), not the main area, so the next Tab goes on
    // from the list and not from the page's header.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.activeElement?.closest('.c-toast-host'), null, { timeout: 2000 });
    const afterEscape = await page.evaluate(() => ({ row: document.activeElement?.closest('[data-row]')?.dataset.row || '', id: document.activeElement?.id || document.activeElement?.tagName }));
    expect(nextRow && afterEscape.row === nextRow, `Escape put focus on ${JSON.stringify(afterEscape)}, not the next row (${nextRow})`);
    expect(await page.$(CHIP), 'Escape removed the Undo');
    await page.keyboard.press('Tab');
    const afterTab = await page.evaluate(() => { const el = document.activeElement; return { inList: Boolean(el?.closest('.library [data-row], .library .lib-mine')), inHead: Boolean(el?.closest('.c-page-head, .c-side, .c-topbar')), text: (el?.getAttribute('aria-label') || el?.textContent || '').trim().slice(0, 40) }; });
    console.log(`     Escape to ${afterEscape.row}; Tab to "${afterTab.text}"`);
    expect(afterTab.inList && !afterTab.inHead, `the Tab after Escape went to ${JSON.stringify(afterTab)}`);
    await page.focus(READY);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`.library [data-row^="guide:${SUPPLY}"]`, { timeout: 5000 });
    await page.waitForFunction(id => document.activeElement?.closest('[data-row]')?.dataset.row === `guide:${id}`, SUPPLY, { timeout: 3000 });
    expect(state.guides.some(guide => guide.id === SUPPLY), 'the guide was deleted');
    await context.close();
  });

  // 6b2. L-1: while the chip comes in, focus stays where it was (the menu's button, or the nearest row left), never the
  // page's top; a Tab in that gap goes on from the rows, and the chip then leaves focus where the Tab put it.
  // Finding 5: "the student moved focus" belongs to the action, so it holds when the move's Undo is made only after the
  // server answers (here 900ms after the Tab), and whatever happened to the hold meanwhile.
  const moveAct = async page => { await page.getByRole('menuitem', { name: /Move to class/ }).focus(); await page.keyboard.press('Enter'); await page.getByRole('menuitem', { name: /FILM 201/ }).focus(); await page.keyboard.press('Enter'); };
  for (const [what, act, delay] of [['delete', async page => { await page.getByRole('menuitem', { name: 'Delete' }).focus(); await page.keyboard.press('Enter'); }, 0],
    ['move', moveAct, 0], ['move (the server answers after 900ms)', moveAct, 900]]) {
    await check(`L-1 keyboard ${what} in Library: focus never falls to the page while the chip comes in; a Tab in the gap goes on from the rows`, async () => {
      // A move offers Undo only when it made a shared guide private: Spare guides 0 and 1 are in MGT 300 and shared there.
      const { context, page } = await session(browser, { setup: what.startsWith('move') ? state => { state.moveDelay = delay; for (const i of [0, 1]) { state.guides.find(g => g.id === spareId(i)).folder_id = MGT; state.sharedWith = { ...(state.sharedWith || {}), [spareId(i)]: 'MGT 300' }; } } : undefined });
      await openAt(page, '/library', 'Spare guide 0');
      const watchFocus = () => page.evaluate(() => {
        window.__focus = []; const t0 = performance.now();
        const desc = el => (!el || el === document.body ? 'body' : `${el.tagName.toLowerCase()} ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}`);
        let last = '';
        const tick = () => { const d = desc(document.activeElement); if (d !== last) { last = d; window.__focus.push([Math.round(performance.now() - t0), d, Boolean(document.activeElement?.closest('.c-toast-host'))]); } if (performance.now() - t0 < 6000) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      // a. No Tab: focus goes from the row's button to the chip, never through the page.
      await page.getByRole('button', { name: 'More for Spare guide 0', exact: true }).first().focus();
      await page.keyboard.press('Enter');
      await watchFocus();
      await act(page);
      await page.waitForFunction(() => Boolean(document.activeElement?.closest('.c-toast-host [data-toast="undo"]')), null, { timeout: 3000 + delay * 3 });
      await page.waitForTimeout(100);
      const timeline = await page.evaluate(() => window.__focus);
      console.log(`     ${what}: ${timeline.map(([t, d]) => `${t}ms ${d}`).join(' > ')}`);
      expect(!timeline.some(([, d]) => d === 'body'), `focus fell to the page: ${JSON.stringify(timeline)}`);
      // b. A Tab in the gap, before the chip is ready.
      await page.getByRole('button', { name: 'More for Spare guide 1', exact: true }).first().focus();
      await page.keyboard.press('Enter');
      // The page notes when the Tab lands and when the new chip is ready, so the order is read from the page itself.
      await page.evaluate(() => {
        window.__gap = { tab: 0, ready: 0 };
        const t0 = performance.now();
        document.addEventListener('keydown', e => { if (e.key === 'Tab' && !window.__gap.tab) window.__gap.tab = performance.now() - t0; }, { capture: true });
        const seen = () => { if (!window.__gap.ready && document.querySelector('.c-toast-host [data-toast="undo"][data-ready]:not([data-leaving]) [aria-label="Undo Spare guide 1"]')) window.__gap.ready = performance.now() - t0; };
        new MutationObserver(seen).observe(document.body, { subtree: true, childList: true, attributes: true });
      });
      await act(page);
      await page.keyboard.press('Tab');
      const gap = await page.evaluate(() => window.__gap);
      const readyAtTab = Boolean(gap.ready && gap.ready <= gap.tab);
      const afterTab = await page.evaluate(() => { const el = document.activeElement; return { text: (el?.getAttribute('aria-label') || el?.textContent || '').trim().slice(0, 40), inLibrary: Boolean(el?.closest('.library')), body: el === document.body }; });
      // The chip for Spare guide 1 is ready (made when the server answered), and a while after that.
      await page.waitForSelector('.c-toast-host [data-toast="undo"][data-ready]:not([data-leaving]) [aria-label="Undo Spare guide 1"]', { timeout: 5000 + delay * 3 });
      await page.waitForTimeout(600);
      const later = await page.evaluate(() => ({ onChip: Boolean(document.activeElement?.closest('.c-toast-host')), chip: Boolean(document.querySelector('.c-toast-host [data-toast="undo"][data-ready]')) }));
      console.log(`     ${what} + Tab in the gap (Tab at ${Math.round(gap.tab)}ms, chip ready at ${Math.round(gap.ready) || 'not yet'}ms): focus on "${afterTab.text}" (in Library: ${afterTab.inLibrary}); 600ms after the chip was ready, on the chip: ${later.onChip}`);
      expect(!readyAtTab, 'the chip was already ready when Tab was pressed (no gap tested)');
      expect(!afterTab.body && !/Skip to content/i.test(afterTab.text) && afterTab.inLibrary, `Tab went to ${JSON.stringify(afterTab)}`);
      expect(later.chip && !later.onChip, 'the chip took focus back after the student moved it');
      await context.close();
    });
  }

  // 6b3. M-3: the chip says which item it undoes. Two names that differ only in their last character look different
  // at 320, 390 and 1440 (cut in the middle on screen); the accessible name and title are whole; with the message
  // gone the chip has the slot's width.
  for (const width of [320, 390, 1440]) {
    await check(`${width}px: two Undos whose names differ only at the end look different; the name is whole in the accessible name and title`, async () => {
      const { context, page } = await session(browser, { width });
      await openAt(page, '/library', 'Spare guide 0');
      const read = () => page.evaluate(() => {
        const l = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving]) .c-toast-chip-label:not([data-leaving])');
        if (!l) return { missing: document.querySelector('.c-toast-host')?.outerHTML.slice(0, 1500) || 'no host' };
        const b = l.closest('button'); const chip = l.closest('.c-toast-chip'); const host = document.querySelector('.c-toast-host').getBoundingClientRect(); const c = chip.getBoundingClientRect();
        const full = l.querySelector('.c-toast-chip-full').textContent;
        return { shown: l.dataset.cut || full, full, aria: b.getAttribute('aria-label'), title: b.title, fits: l.scrollWidth <= l.clientWidth + 1, chipW: Math.round(c.width), inside: c.right <= host.right + 0.5 && c.left >= host.left - 0.5 };
      });
      const live = title => page.waitForFunction(t => document.querySelector('.c-toast-host [data-toast="undo"][data-ready]:not([data-leaving]) button')?.getAttribute('aria-label') === `Undo ${t}`, title, { timeout: 3000 });
      const seen = [];
      for (const title of ['3.9 Related rates and implicit derivatives, part A', '3.9 Related rates and implicit derivatives, part B', 'Spare guide 10', 'Spare guide 11']) {
        await hook(page, 'toasts.undo({ title: value, onUndo: () => {} });', title);
        await live(title);
        await page.waitForTimeout(200);
        const r = await read();
        if (r.missing) throw new Error(`no live chip label after "${title}": ${r.missing}`);
        seen.push({ title, ...r });
        expect(r.aria === `Undo ${title}` && r.title === `Undo ${title}` && r.full === `Undo ${title}`, `name cut: ${JSON.stringify(r)}`);
        expect(r.shown.endsWith(title.slice(-1)) && r.shown.startsWith('Undo ' + title.slice(0, 2)), `not cut in the middle: ${r.shown}`);
        expect(r.fits && r.inside, `the label does not fit its chip or the chip leaves the slot: ${JSON.stringify(r)}`);
      }
      expect(seen[0].shown !== seen[1].shown && seen[2].shown !== seen[3].shown, `look the same: ${JSON.stringify(seen.map(x => x.shown))}`);
      // The message gone (its 2.5s), the chip may use the slot's width.
      const withMessage = seen[1].chipW;
      // A short message (2.5s) beside a long name: once the message goes, the chip (6s) has the slot to itself.
      await hook(page, "toasts.undo({ title: value, text: 'Guide deleted', onUndo: () => {} });", '3.9 Related rates and implicit derivatives, part C');
      await live('3.9 Related rates and implicit derivatives, part C');
      await page.waitForTimeout(200);
      const before = await read();
      await page.waitForFunction(() => !document.querySelector('.c-toast-host > .c-toast-message'), null, { timeout: 8000 });
      await page.waitForTimeout(300);
      const after = await read();
      console.log(`     ${seen.map(x => `"${x.shown}"`).join(', ')}; long chip ${before.chipW}px ("${before.shown}") beside a short message, ${after.chipW}px alone ("${after.shown}")`);
      expect(after.chipW >= before.chipW && after.fits && after.inside, `without the message: ${JSON.stringify(after)} (before ${JSON.stringify(before)}, first ${withMessage})`);
      await context.close();
    });
  }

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
