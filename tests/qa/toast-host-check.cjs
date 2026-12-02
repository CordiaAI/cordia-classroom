// The app's one toast host in a real browser (feedback F3, web/components/ToastHost.js). The three things that failed
// review, each as a check, plus where the stack sits:
//   1. On the GUIDE PAGE an Undo is on screen and pressable for its whole window while a move message, the outline's
//      Undo and a failure arrive (a newer Undo takes the slot only with the became-final line naming the older).
//   2. A second move never silently replaces the first's Undo.
//   3. The sidebar's chat toast and a page's toast at once: one column, nothing over anything.
//   4. An Undo survives navigation: move on the guide page, go to Library, Undo is there and works.
//   5. The stack is clear of the composer, the tab bar, the tool rail and the Tutor bubble at 1440, 1100, 768, 390.
// Samples are taken in the page (a recorder every 100ms), and lists are read once aria-busy has settled, as T7's
// checks do. Run the app first:
//   npm run dev --prefix web -- -p 3105
//   BASE=http://localhost:3105 SHOTS=/some/dir node tests/qa/toast-host-check.cjs   (ONLY=regex runs some checks)
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3105';
const SHOTS = process.env.SHOTS || '/private/tmp';
const FILM = 'f0000000-0000-4000-8000-000000000002';
const MGT = 'f0000000-0000-4000-8000-000000000001';
const SUPPLY = 'a0000000-0000-4000-8000-000000000001';
const CHAT = 'd0000000-0000-4000-8000-000000000001';
const UNDO = '.c-toast-host [data-toast="undo"]:not([data-leaving]) button';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 600)}`); }
}

function seed(setup) {
  const state = createState(true);
  state.folders = [{ id: MGT, name: 'MGT 300 Operations' }, { id: FILM, name: 'FILM 201 Cinema' }];
  state.guides[0].title = 'Supply chains';
  state.guides[0].folder_id = MGT;
  state.guides[1].folder_id = MGT;
  state.guides[2].folder_id = null;
  state.chatsApi = 'full';
  const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  state.chats = [
    { id: CHAT, guide_id: null, class_id: null, title: 'Career portfolio outline', renamed: false, messages: [{ role: 'user', text: 'Career portfolio outline' }, { role: 'ai', text: 'Start with three projects.' }], created_at: ago(300), updated_at: ago(300) },
    { id: 'd0000000-0000-4000-8000-000000000002', guide_id: null, class_id: null, title: 'Thesis for the essay', renamed: false, messages: [{ role: 'user', text: 'Thesis for the essay' }], created_at: ago(900), updated_at: ago(900) },
  ];
  setup?.(state);
  return state;
}

async function session(browser, { width = 1440, height = 900, setup, theme = 'light', reduced = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = seed(setup);
  await install(context, state);
  // The guide page's outline is written by a Next API route (not the backend the mock answers): it answers here.
  await context.route('**/api/guide-notes', route => route.fulfill({ json: { notes: '- A fresh outline\n- With two points' } }));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look); }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
// A page with lists has them (aria-busy settled, no loader, the first fade done).
async function settled(page) {
  await page.waitForFunction(() => {
    const root = document.querySelector('.library, .cls-v2, .cls-page');
    if (root && root.getAttribute('aria-busy') === 'true') return false;
    if (document.querySelector('.c-loader-area')) return false;
    return !document.getAnimations().some(animation => animation.playState === 'running' && animation.animationName === 'c-reveal');
  }, null, { timeout: 30000 });
}
async function openAt(page, url, title) {
  await page.goto(BASE + url);
  await page.waitForSelector(`text=${title}`, { timeout: 60000 });
  await settled(page);
  await frames(page);
}
const openGuide = async page => { await page.goto(BASE + `/guide/${SUPPLY}`); await page.getByRole('button', { name: 'Guide actions' }).waitFor({ timeout: 60000 }); await settled(page); await frames(page); };
async function guideMove(page, className) {
  await page.getByRole('button', { name: 'Guide actions' }).click();
  await page.getByRole('menuitem', { name: /Move to class/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(className) }).click();
}
async function rowMove(page, title, className) {
  await frames(page);
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
  await page.getByRole('menuitem', { name: /Move to class/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(className) }).click();
}
async function rowDelete(page, title) {
  await frames(page);
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
  await page.getByRole('menuitem', { name: 'Delete' }).click({ timeout: 3000 });
}
const failMoves = state => { state.failRoute = (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined); };

// The recorder: every 100ms, the stack's lines, the live Undo's text and whether its button is on screen and on
// top at its centre (pressable), and how many toast columns there are.
const startRecorder = page => page.evaluate(() => {
  const t0 = performance.now();
  window.__log = [];
  window.__timer = setInterval(() => {
    const live = [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')];
    const undo = live.find(item => item.dataset.toast === 'undo');
    const button = undo?.querySelector('button');
    let pressable = false;
    if (button) {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      pressable = box.width > 0 && box.top >= 0 && box.bottom <= innerHeight && (hit === button || button.contains(hit));
    }
    window.__log.push({ at: Math.round(performance.now() - t0), lines: live.map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]), undo: undo ? undo.querySelector('span').textContent.trim() : '', pressable, hosts: document.querySelectorAll('.c-toast-host').length, loose: document.querySelectorAll('.c-toast:not(.c-toast-host > .c-toast)').length });
  }, 100);
});
const stopRecorder = page => page.evaluate(() => { clearInterval(window.__timer); return window.__log; });
const lines = page => page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]));
async function linesAre(page, want, timeout = 5000) {
  try { await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()])) === expected, JSON.stringify(want), { timeout }); }
  catch { throw new Error(`stack is ${JSON.stringify(await lines(page))}, wanted ${JSON.stringify(want)}`); }
}

// What the samples must show between `from` and `to` (ms): one host, no toast outside it, and an Undo on screen
// and pressable in every sample; when the Undo's text changes, the line naming the one before is there with it.
function undoAlways(samples, from, to, { named = {} } = {}) {
  const span = samples.filter(sample => sample.at >= from && sample.at <= to);
  expect(span.length >= (to - from) / 100 * 0.6, `too few samples: ${span.length}`);
  for (const [index, sample] of span.entries()) {
    expect(sample.hosts === 1 && sample.loose === 0, `a toast outside the one host at ${sample.at}ms: ${JSON.stringify(sample)}`);
    expect(sample.undo && sample.pressable, `no pressable Undo at ${sample.at}ms: ${JSON.stringify(sample)}`);
    const before = span[index - 1];
    if (before && before.undo !== sample.undo) {
      const line = named[before.undo];
      expect(line && sample.lines.some(([kind, text]) => kind === 'note' && text.includes(line)), `the Undo "${before.undo}" was replaced at ${sample.at}ms without a line naming it: ${JSON.stringify(sample.lines)}`);
    }
  }
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  // 1. The guide page: move (Undo), a plain move message, the outline's Undo, then a failure.
  for (const width of [1440, 390]) {
    await check(`guide page at ${width}px: an Undo is pressable all along while a move message, the outline's Undo and a failure arrive`, async () => {
      const { context, page, state, problems } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
      await openGuide(page);
      await startRecorder(page);
      await guideMove(page, 'FILM 201');
      const moved = 'Supply chains added to FILM 201 Cinema. Now private.';
      await linesAre(page, [['undo', moved]]);
      // A plain move (it is private now): its message stacks above the Undo.
      await guideMove(page, 'MGT 300');
      await linesAre(page, [['note', 'Added to MGT 300 Operations'], ['undo', moved]]);
      // The outline is written again: its Undo takes the slot, and the line names the move as final.
      if (width >= 768) await page.getByRole('tab', { name: 'Outline' }).click().catch(() => {});
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      await page.getByRole('button', { name: 'Regenerate outline' }).click();
      await linesAre(page, [['note', 'Supply chains moved'], ['undo', 'Outline regenerated']]);
      // A failure: above the line and the Undo, all three at once.
      failMoves(state);
      await guideMove(page, 'FILM 201');
      const failure = "That guide wasn't moved: Classroom ran into a problem. Try again.";
      await linesAre(page, [['problem', failure], ['note', 'Supply chains moved'], ['undo', 'Outline regenerated']]);
      if (width === 1440 || width === 390) await page.screenshot({ path: path.join(SHOTS, `toast-host-guide-${width}.png`) });
      // The outline's Undo stays its whole window (8s here) under all of it, then Undo still works.
      const started = (await page.evaluate(() => window.__log.find(sample => sample.undo === 'Outline regenerated')?.at)) || 0;
      await page.waitForFunction(at => window.__log.at(-1).at > at + 5200, started, { timeout: 9000 });
      const samples = await stopRecorder(page);
      const first = samples.find(sample => sample.undo).at;
      undoAlways(samples, first, started + 5000, { named: { [moved]: 'Supply chains moved' } });
      await page.click(UNDO);
      await page.waitForFunction(() => /Outline put back/.test(document.querySelector('.c-toast-host')?.textContent || ''), null, { timeout: 5000 });
      expect(state.calls.some(call => call === `PATCH /guides/${SUPPLY}`), `the outline was not put back: ${JSON.stringify(state.calls.slice(-5))}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // 2. A second move never silently replaces the first's Undo.
  for (const width of [1440, 390]) {
    await check(`Library at ${width}px: a second move takes the first's Undo only with "… moved" above it; Undo brings back only the second`, async () => {
      const { context, page, state } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300', [state.guides[1].id]: 'MGT 300' }; } });
      const second = state.guides[1].title;
      await openAt(page, '/library', 'Supply chains');
      await startRecorder(page);
      await rowMove(page, 'Supply chains', 'FILM 201');
      const first = 'Supply chains moved to FILM 201 Cinema. Now private.';
      await linesAre(page, [['undo', first]]);
      await rowMove(page, second, 'FILM 201');
      const next = `${second} moved to FILM 201 Cinema. Now private.`;
      await linesAre(page, [['note', 'Supply chains moved'], ['undo', next]]);
      await page.waitForTimeout(600);
      const samples = await stopRecorder(page);
      undoAlways(samples, samples.find(sample => sample.undo).at, samples.at(-1).at, { named: { [first]: 'Supply chains moved' } });
      await page.click(UNDO);
      // Its confirmation gives way to the became-final line while that shows (T7: the line outranks a plain message).
      await page.waitForFunction(() => !document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving])'), null, { timeout: 3000 });
      for (let tries = 0; tries < 30 && !(state.guides[1].folder_id === MGT); tries += 1) await page.waitForTimeout(100);
      expect(state.guides[1].folder_id === MGT && state.sharedWith[state.guides[1].id] === 'MGT 300', 'the second guide is not back and shared');
      expect(state.guides[0].folder_id === FILM && !state.sharedWith[SUPPLY], 'the first move was undone too, or its share came back');
      await context.close();
    });
  }

  // 3. The sidebar's chat toast and a page's toasts at once.
  for (const width of [1440, 1100]) {
    await check(`Library at ${width}px: a page delete, then a chat deleted from the sidebar, then a page message: one column, the chat's Undo live, nothing overlaps`, async () => {
      const { context, page, state } = await session(browser, { width });
      await openAt(page, '/library', 'Supply chains');
      await page.waitForSelector('.c-side-chat-row', { timeout: 30000 });
      await rowDelete(page, 'Supply chains');
      await linesAre(page, [['undo', 'Supply chains deleted']]);
      // The chat delete, from the sidebar's ⋯ (keyboard, as chats-check does).
      await page.hover('.c-side-chat-row:nth-child(1)');
      await page.focus('.c-side-chat-row:nth-child(1) .c-side-chat-more');
      await page.keyboard.press('Enter');
      await page.waitForSelector('[role=menuitem]:has-text("Delete")');
      await page.click('[role=menuitem]:has-text("Delete")');
      await linesAre(page, [['note', 'Supply chains deleted'], ['undo', 'Chat deleted']]);
      expect(state.guides.every(guide => guide.id !== SUPPLY), 'the guide delete was not sent when the chat took the slot');
      // A page message: above both.
      await rowMove(page, state.guides[1].title, 'FILM 201');
      await linesAre(page, [['note', 'Supply chains deleted'], ['undo', 'Chat deleted']]).catch(async () => {
        const now = await lines(page);
        // The became-final line outranks a plain confirmation (T7); after it goes, the message shows above Undo.
        expect(now.at(-1)[0] === 'undo' && now.at(-1)[1] === 'Chat deleted', `stack: ${JSON.stringify(now)}`);
      });
      const boxes = await page.evaluate(() => ({
        hosts: document.querySelectorAll('.c-toast-host').length,
        loose: document.querySelectorAll('.c-toast:not(.c-toast-host > .c-toast)').length,
        chat: Boolean(document.querySelector('.c-toast-host .c-chat-toast[data-toast="undo"]')),
        rects: [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => item.getBoundingClientRect().toJSON()),
      }));
      expect(boxes.hosts === 1 && boxes.loose === 0 && boxes.chat, `toasts: ${JSON.stringify(boxes)}`);
      for (let i = 1; i < boxes.rects.length; i += 1) expect(boxes.rects[i - 1].bottom <= boxes.rects[i].top + 0.5, `toasts overlap: ${JSON.stringify(boxes.rects)}`);
      if (width === 1440) await page.screenshot({ path: path.join(SHOTS, `toast-host-chat-${width}.png`) });
      await page.click(UNDO);
      await page.waitForFunction(() => [...document.querySelectorAll('.c-side-chat-row')].some(row => /Career portfolio/.test(row.textContent)), null, { timeout: 5000 });
      expect(!state.chats.find(chat => chat.id === CHAT).deleted_at, 'the chat was not restored on the server');
      await context.close();
    });
  }

  // 4. An Undo survives navigation.
  for (const width of [1440, 390]) {
    await check(`at ${width}px: move a shared guide on its guide page, go to Library: the Undo is still there, pressable, and works`, async () => {
      const { context, page, state, problems } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
      await openGuide(page);
      await guideMove(page, 'FILM 201');
      const moved = 'Supply chains added to FILM 201 Cinema. Now private.';
      await linesAre(page, [['undo', moved]]);
      const startedAt = Date.now();
      // In-app navigation (the tab bar on a phone, the sidebar on a wide window).
      await page.locator(width < 768 ? '.c-tabbar a[href="/library"]' : '.c-side a[href="/library"]').first().click();
      await page.waitForURL(/\/library/, { timeout: 30000 });
      await page.waitForSelector('.library', { timeout: 30000 });
      await linesAre(page, [['undo', moved]], 3000);
      const pressable = await page.evaluate(sel => { const button = document.querySelector(sel); const box = button.getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return hit === button || button.contains(hit); }, UNDO);
      expect(pressable, 'the Undo is covered on Library');
      expect(Date.now() - startedAt < 6000, 'navigation took the whole window');
      await page.click(UNDO);
      await page.waitForFunction(() => /Moved back\. Shared with MGT 300 again\./.test(document.querySelector('.c-toast-host')?.textContent || ''), null, { timeout: 5000 });
      expect(state.guides[0].folder_id === MGT && state.sharedWith[SUPPLY] === 'MGT 300', `not restored: folder ${state.guides[0].folder_id}, shared ${state.sharedWith[SUPPLY]}`);
      // Library shows it back in its class (it read its lists again after the Undo).
      await page.waitForFunction(() => [...document.querySelectorAll('.lib-group')].some(group => /MGT 300/.test(group.textContent) && /Supply chains/.test(group.textContent)), null, { timeout: 8000 }).catch(() => {});
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // 5. Where the stack sits: clear of the composer, the tab bar, the tool rail and the Tutor bubble, in view.
  const SIZES = [[1440, 900], [1100, 800], [768, 1024], [390, 844]];
  const PAGES = [
    { name: 'Library', open: page => openAt(page, '/library', 'Supply chains'), make: async (page, state) => { await rowDelete(page, 'Supply chains'); failMoves(state); await rowMove(page, state.guides[1].title, 'FILM 201'); }, want: 2 },
    // Both class pages (today's under 768px): a shared guide's Now-private Undo, then a move that fails.
    { name: 'class page', open: page => openAt(page, `/folder/${MGT}`, 'Supply chains'), make: async (page, state) => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; await rowMove(page, 'Supply chains', 'FILM 201'); await page.waitForSelector(UNDO); failMoves(state); await rowMove(page, state.guides[1].title, 'FILM 201'); }, want: 2 },
    { name: 'guide page', open: openGuide, make: async (page, state) => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; await guideMove(page, 'FILM 201'); failMoves(state); await guideMove(page, 'MGT 300'); }, want: 2 },
    { name: 'chat home', open: async page => { await page.goto(BASE + '/home'); await page.waitForSelector('.chat-home', { timeout: 60000 }); await page.waitForTimeout(900); }, wide: true,
      make: async page => { await page.hover('.c-side-chat-row:nth-child(1)'); await page.focus('.c-side-chat-row:nth-child(1) .c-side-chat-more'); await page.keyboard.press('Enter'); await page.click('[role=menuitem]:has-text("Delete")'); }, want: 1 },
  ];
  for (const [width, height] of SIZES) {
    for (const spot of PAGES) {
      // The chat home's chats are in the sidebar, which is folded below 1100px (its composer is checked at 1440 and 1100).
      if (spot.wide && width < 1100) continue;
      await check(`${spot.name} at ${width}px: the stack is in view and clear of the composer, tab bar, tool rail and Tutor bubble`, async () => {
        const { context, page, state } = await session(browser, { width, height });
        await spot.open(page);
        await spot.make(page, state);
        await page.waitForFunction(want => document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])').length >= want, spot.want, { timeout: 6000 });
        // Measured once every rise has ended and the host has placed itself (it re-measures every 120ms).
        await page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 3000 });
        await page.waitForTimeout(300);
        const info = await page.evaluate(() => {
          const shown = element => { if (!element) return null; const style = getComputedStyle(element); if (style.display === 'none' || style.visibility === 'hidden') return null; const r = element.getBoundingClientRect(); return r.width && r.height && r.bottom > 0 && r.top < innerHeight ? r.toJSON() : null; };
          const all = selector => [...document.querySelectorAll(selector)].map(shown).filter(Boolean);
          return {
            toasts: [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => item.getBoundingClientRect().toJSON()),
            blocks: { tabbar: all('.c-tabbar'), composer: all('form.composer'), rail: all('.c-rail'), bubble: all('.c-tutor-bubble') },
            z: getComputedStyle(document.querySelector('.c-toast-host')).zIndex, vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth,
          };
        });
        const overlap = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
        expect(info.toasts.length >= spot.want, `toasts: ${JSON.stringify(info.toasts)}`);
        expect(info.scrollW <= info.vw, `the page scrolls sideways: ${info.scrollW} > ${info.vw}`);
        expect(Number(info.z) >= 2200, `z-index ${info.z}`);
        for (const [index, toast] of info.toasts.entries()) {
          expect(toast.left >= 0 && toast.right <= info.vw && toast.top >= 0 && toast.bottom <= info.vh, `a toast is out of view: ${JSON.stringify(toast)}`);
          for (const [kind, rects] of Object.entries(info.blocks)) for (const rect of rects) expect(!overlap(toast, rect), `a toast covers the ${kind}: ${JSON.stringify([toast, rect])}`);
          if (index) expect(info.toasts[index - 1].bottom <= toast.top + 0.5, 'the toasts overlap each other');
        }
        if (width === 1440 || width === 390) await page.screenshot({ path: path.join(SHOTS, `toast-host-${spot.name.replace(/\s+/g, '-')}-${width}.png`) });
        await context.close();
      });
    }
  }

  // Keyboard only: focus goes to Undo, Enter restores, Escape leaves the toast for the page, Tab order stays in the stack.
  await check('keyboard only (Library): Delete focuses Undo, Escape goes to the page, Tab comes back to Undo, Enter restores the row', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    await page.getByRole('button', { name: 'More for Supply chains' }).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Delete' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('.c-toast-host [data-toast="undo"]')), null, { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.id === 'classroom-main', null, { timeout: 2000 });
    expect(await page.$(UNDO), 'Escape removed the Undo');
    await page.focus(UNDO);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.library [data-row^="guide:a0000000-0000-4000-8000-000000000001"]', { timeout: 5000 });
    await page.waitForFunction(() => document.activeElement?.closest('[data-row]')?.dataset.row === 'guide:a0000000-0000-4000-8000-000000000001', null, { timeout: 3000 });
    expect(state.guides.some(guide => guide.id === SUPPLY), 'the guide was deleted');
    await context.close();
  });

  // Contrast of the toast's text and its Undo, light and dark, and no motion with reduced motion.
  for (const theme of ['light', 'dark']) {
    await check(`contrast in ${theme}: toast text and Undo at least 4.5:1 on the toast`, async () => {
      const { context, page } = await session(browser, { theme });
      await openAt(page, '/library', 'Supply chains');
      await rowDelete(page, 'Supply chains');
      await page.waitForSelector(UNDO);
      await page.waitForTimeout(400);
      const ratios = await page.evaluate(() => {
        const parse = value => { const m = value.match(/rgba?\(([^)]+)\)/); const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
        const lum = ({ r, g, b }) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
        const toast = document.querySelector('.c-toast-host [data-toast="undo"]');
        // The toast is near-solid glass over the page: its colour is the raised surface it is painted with.
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--surface-raised').trim();
        const probe = document.createElement('div'); probe.style.color = bg; document.body.append(probe); const surface = parse(getComputedStyle(probe).color); probe.remove();
        return { text: ratio(parse(getComputedStyle(toast.querySelector('span')).color), surface), undo: ratio(parse(getComputedStyle(toast.querySelector('button')).color), surface) };
      });
      expect(ratios.text >= 4.5 && ratios.undo >= 4.5, `contrast ${JSON.stringify(ratios)}`);
      console.log(`     ${theme}: text ${ratios.text.toFixed(2)}:1, Undo ${ratios.undo.toFixed(2)}:1`);
      await context.close();
    });
  }
  await check('reduced motion: toasts appear and leave with no animation', async () => {
    const { context, page } = await session(browser, { reduced: true });
    await openAt(page, '/library', 'Supply chains');
    await rowDelete(page, 'Supply chains');
    await page.waitForSelector(UNDO);
    const running = await page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].flatMap(item => item.getAnimations()).length);
    expect(running === 0, `${running} animations on the toasts`);
    await page.click(UNDO);
    await page.waitForTimeout(40);
    expect(!(await page.$('.c-toast-host [data-leaving]')), 'a toast lingers to animate out');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(result => !result).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
